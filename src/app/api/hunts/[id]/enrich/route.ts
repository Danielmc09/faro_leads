import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { hunts } from "@/db/schema";
import { z } from "zod";
import { apifyLastStep, EnrichInputError, enrichHunt } from "@/features/enrichment";
import { UUID } from "@/features/hunts/http";
import { getApify } from "@/integrations/apify";
import { getWebSearch } from "@/integrations/web-search";
import { getWebsiteFetch } from "@/integrations/website-fetch";
import { requireAppAccess } from "@/lib/app-access";
import { getEnv } from "@/lib/env";
import { withDb } from "@/lib/with-db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Query = z.object({
  cursor: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  /** `apify`: the last step, only for companies still without contact (spends the Apify credit). */
  phase: z.enum(["free", "apify"]).optional(),
  apify: z.enum(["0", "1", "true", "false"]).optional(),
});

/** Time budget inside the 60 s function limit (the client loops with `nextCursor` until `done`). */
const BUDGET_MS = 52_000;

/** POST /api/hunts/[id]/enrich?cursor=N&apify=1: one batch of website enrichment; returns the summary plus `nextCursor` and `done`. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireAppAccess(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  const q = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!UUID.test(id) || !q.success) return NextResponse.json({ error: "Solicitud invalida" }, { status: 400 });
  const useApify = q.data.apify === "1" || q.data.apify === "true";
  return withDb(async (db) => {
    try {
      if (q.data.phase === "apify") {
        const apify = getApify();
        if (apify.isMock) return NextResponse.json({ error: "Apify no está activo: pon APIFY_MODE=real y APIFY_TOKEN en .env.docker" }, { status: 409 });
        return NextResponse.json(await apifyLastStep(db, id, { apify, fetch: getWebsiteFetch(), maxUsd: getEnv().APIFY_MAX_USD_PER_HUNT, budgetMs: BUDGET_MS }));
      }
      const summary = await enrichHunt(db, id, {
        useApify,
        cursor: q.data.cursor,
        limit: q.data.limit ?? (useApify ? 25 : 20),
        budgetMs: BUDGET_MS,
        fetch: getWebsiteFetch(),
        apify: getApify(),
        search: getWebSearch(),
        searchMonthlyLimit: getEnv().WEB_SEARCH_MONTHLY_LIMIT,
      });
      if (summary.done) {
        // Remembered so an automatic enrichment (chosen at creation) never runs twice for the same hunt.
        const [h] = await db.select({ progress: hunts.progress }).from(hunts).where(eq(hunts.id, id)).limit(1);
        if (h) await db.update(hunts).set({ progress: { ...(h.progress ?? {}), enrichedAt: new Date().toISOString() } }).where(eq(hunts.id, id));
      }
      return NextResponse.json(summary);
    } catch (e) {
      if (e instanceof EnrichInputError) return NextResponse.json({ error: e.message }, { status: e.status });
      throw e;
    }
  });
}
