import { and, eq, exists, gt, inArray, isNotNull, not, notInArray, or, sql } from "drizzle-orm";
import { companies, costEntries, events, hunts, icpProfiles, leads, messages, metricsSnapshots, qualifications, waConversations } from "@/db/schema";
import type { AppDb } from "@/db/types";
import { HuntError } from "./service";

/** Messages that left (or may have left) the building. */
const LEFT = ["sending", "sent", "delivered", "failed"] as const;

export interface DeleteHuntResult {
  deletedLeads: number;
  /** Already contacted: they leave the search but stay in the records, so nobody is written to twice. */
  keptLeads: number;
  deletedCompanies: number;
}

/**
 * Deletes a search for good. What other parts still need stays: companies of other searches, leads already contacted
 * with their history, money really spent, usage counts (monthly limits) and the do-not-contact list.
 */
export async function deleteHunt(db: AppDb, huntId: string): Promise<DeleteHuntResult> {
  return db.transaction(async (t) => {
    const tx = t as unknown as AppDb;
    // Same lock as the batches: one in flight finishes first, and the next one finds no hunt.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${huntId}))`);
    const [hunt] = await tx.select().from(hunts).where(eq(hunts.id, huntId)).limit(1);
    if (!hunt) throw new HuntError("Búsqueda no encontrada", 404);
    if ((hunt.progress as { isDemo?: boolean }).isDemo) throw new HuntError("La búsqueda de demostración no se elimina", 409);

    const ofHunt = eq(leads.huntId, huntId);
    const contacted = or(
      exists(tx.select({ x: sql`1` }).from(messages).where(and(eq(messages.leadId, leads.id), inArray(messages.status, [...LEFT])))),
      exists(tx.select({ x: sql`1` }).from(events).where(and(eq(events.leadId, leads.id), notInArray(events.type, ["click", "widget_open", "sent", "delivered"])))),
      exists(tx.select({ x: sql`1` }).from(qualifications).where(eq(qualifications.leadId, leads.id))),
      exists(tx.select({ x: sql`1` }).from(waConversations).where(eq(waConversations.leadId, leads.id))),
    )!;
    const kept = await tx.select({ id: leads.id }).from(leads).where(and(ofHunt, contacted));
    // Nothing of a deleted search may still go out.
    if (kept.length) {
      await tx.delete(messages).where(and(inArray(messages.leadId, kept.map((l) => l.id)), inArray(messages.status, ["draft", "queued"])));
      await tx.update(leads).set({ huntId: null }).where(inArray(leads.id, kept.map((l) => l.id)));
    }

    const ids = tx.select({ id: leads.id }).from(leads).where(ofHunt);
    await tx.update(costEntries).set({ leadId: null }).where(and(isNotNull(costEntries.leadId), gt(costEntries.usd, 0), inArray(costEntries.leadId, ids)));
    const gone = await tx.delete(leads).where(ofHunt).returning({ companyId: leads.companyId });

    let deletedCompanies = 0;
    const companyIds = [...new Set(gone.map((l) => l.companyId))];
    for (let i = 0; i < companyIds.length; i += 5000) {
      const r = await tx
        .delete(companies)
        .where(and(inArray(companies.id, companyIds.slice(i, i + 5000)), not(exists(tx.select({ x: sql`1` }).from(leads).where(eq(leads.companyId, companies.id))))))
        .returning({ id: companies.id });
      deletedCompanies += r.length;
    }

    await tx.delete(hunts).where(eq(hunts.id, huntId));
    await tx.delete(icpProfiles).where(and(eq(icpProfiles.id, hunt.icpProfileId), not(exists(tx.select({ x: sql`1` }).from(hunts).where(eq(hunts.icpProfileId, icpProfiles.id))))));
    // Cached totals of the dashboard.
    await tx.delete(metricsSnapshots);
    return { deletedLeads: gone.length, keptLeads: kept.length, deletedCompanies };
  });
}
