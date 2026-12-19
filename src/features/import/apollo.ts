import { randomBytes } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  companies,
  companySources,
  contactPoints,
  hunts,
  icpProfiles,
  leads,
  workspaces,
} from "@/db/schema";
import type { AppDb } from "@/db/types";
import {
  FREE_MAIL_DOMAINS,
  isGenericEmail,
  isPlaceholderEmail,
} from "@/features/compliance/email";
import { normalizeName } from "@/features/dedupe";

/**
 * F60 · Imports named business contacts revealed in the team's Apollo.io account (US small businesses) as leads.
 * One hunt per sector so Trazalo's offer segments apply; the hunt carries `country: "US"` (CAN-SPAM, no RNE).
 */
export const apolloContactSchema = z.object({
  sector: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  title: z.string().max(200).default(""),
  company: z.string().min(1).max(200),
  city: z.string().max(80).default(""),
  employees: z.string().max(10).default(""),
  email: z.email(),
  linkedin: z.string().max(300).default(""),
});
export type ApolloContact = z.infer<typeof apolloContactSchema>;

export interface ApolloImportResult {
  hunts: Record<string, string>;
  created: number;
  skipped: { reason: "correo_repetido" | "correo_invalido"; company: string }[];
}

const slugOf = () =>
  randomBytes(6)
    .toString("base64url")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "x");
const firstName = (full: string) => full.trim().split(/\s+/)[0] ?? "";

/** Website from the contact's own email domain (none for free mailboxes). */
function websiteFromEmail(email: string): string | null {
  const host = email.split("@")[1]?.trim().toLowerCase() ?? "";
  return host && !FREE_MAIL_DOMAINS.includes(host) ? `https://${host}` : null;
}

async function huntFor(
  db: AppDb,
  workspaceId: string,
  sector: string,
  city: string,
): Promise<string> {
  const prompt = `${sector} en ${city} (contactos de Apollo, EE. UU.)`;
  const [found] = await db
    .select({ id: hunts.id })
    .from(hunts)
    .innerJoin(icpProfiles, eq(icpProfiles.id, hunts.icpProfileId))
    .where(
      and(
        eq(icpProfiles.workspaceId, workspaceId),
        eq(icpProfiles.prompt, prompt),
      ),
    )
    .limit(1);
  if (found) return found.id;
  const [icp] = await db
    .insert(icpProfiles)
    .values({
      workspaceId,
      prompt,
      criteria: { sector, ciudad: city, country: "US", source: "apollo" },
      threshold: 60,
    })
    .returning({ id: icpProfiles.id });
  const now = new Date();
  const [h] = await db
    .insert(hunts)
    .values({
      icpProfileId: icp!.id,
      status: "completed",
      startedAt: now,
      finishedAt: now,
      progress: { source: "apollo" },
    })
    .returning({ id: hunts.id });
  return h!.id;
}

export async function importApolloContacts(
  db: AppDb,
  input: unknown[],
  opts: { workspaceId?: string } = {},
): Promise<ApolloImportResult> {
  const workspaceId =
    opts.workspaceId ??
    (await db.select({ id: workspaces.id }).from(workspaces).limit(1))[0]?.id;
  if (!workspaceId) throw new Error("No hay workspace para importar");
  const result: ApolloImportResult = { hunts: {}, created: 0, skipped: [] };
  const rows = input.map((r) => apolloContactSchema.safeParse(r));
  const emails = rows.flatMap((r) =>
    r.success ? [r.data.email.trim().toLowerCase()] : [],
  );
  const existing = new Set(
    emails.length
      ? (
          await db
            .select({ v: contactPoints.value })
            .from(contactPoints)
            .where(
              and(
                eq(contactPoints.type, "email"),
                inArray(sql`lower(${contactPoints.value})`, emails),
              ),
            )
        ).map((r) => r.v.toLowerCase())
      : [],
  );
  for (const r of rows) {
    if (!r.success) {
      result.skipped.push({
        reason: "correo_invalido",
        company: String(
          (r as { data?: { company?: string } }).data?.company ?? "",
        ),
      });
      continue;
    }
    const c = r.data;
    const email = c.email.trim().toLowerCase();
    if (isPlaceholderEmail(email)) {
      result.skipped.push({ reason: "correo_invalido", company: c.company });
      continue;
    }
    if (existing.has(email)) {
      result.skipped.push({ reason: "correo_repetido", company: c.company });
      continue;
    }
    existing.add(email);
    const city = c.city.split(",")[0]?.trim() || "Miami";
    const huntId = (result.hunts[c.sector] ??= await huntFor(
      db,
      workspaceId,
      c.sector,
      city,
    ));
    // One transaction per contact: a failure never leaves a company without its lead.
    await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as AppDb;
      const [co] = await tx
        .insert(companies)
        .values({
          name: c.company,
          normalizedName: normalizeName(c.company),
          city,
          website: websiteFromEmail(email),
          isLegalEntity: true,
        })
        .returning({ id: companies.id });
      await tx.insert(companySources).values({
        companyId: co!.id,
        sourceChannel: "apollo",
        externalId: email,
        raw: {
          contact_name: c.name,
          contact_first_name: firstName(c.name),
          title: c.title,
          employees: c.employees,
          linkedin: c.linkedin,
          country: "US",
        },
        sourceUrl: c.linkedin || null,
        license: "Apollo.io (cuenta de Quolix)",
      });
      await tx
        .insert(contactPoints)
        .values({
          companyId: co!.id,
          type: "email",
          value: email,
          isGeneric: isGenericEmail(email),
          sourceChannel: "apollo",
        });
      await tx
        .insert(leads)
        .values({
          companyId: co!.id,
          huntId,
          status: "fit",
          primarySource: "apollo",
          fitScore: 75,
          slug: slugOf(),
        });
    });
    result.created++;
  }
  return result;
}
