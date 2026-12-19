import { and, gte, like, sql } from "drizzle-orm";
import { apiCalls } from "@/db/schema";
import type { AppDb } from "@/db/types";

/** Max web searches per calendar month: discovery and completion share it. */
export const monthlyCap = (limit?: number) => Math.max(0, Math.trunc(limit ?? 900));

/** Searches left this calendar month (UTC), counted from api_calls. */
export async function searchQuota(db: AppDb, limit: number | undefined, at: number): Promise<number> {
  const d = new Date(at);
  const monthStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(apiCalls)
    .where(and(like(apiCalls.service, "web_search_%"), gte(apiCalls.at, monthStart)));
  return Math.max(0, monthlyCap(limit) - Number(row?.n ?? 0));
}
