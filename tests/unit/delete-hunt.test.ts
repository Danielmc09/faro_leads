import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { apiCalls, companies, costEntries, hunts, icpProfiles, leads, messages, suppression } from "@/db/schema";
import type { AppDb } from "@/db/types";
import { deleteHunt } from "@/features/hunts/delete";
import { createHunt, runBatch } from "@/features/hunts/service";
import type { SourceDeps } from "@/features/hunts/sources";
import { ICP_EXAMPLES } from "@/features/icp/presets";
import { createMockSocrata } from "@/integrations/socrata";
import { createTestDb } from "../helpers/test-db";

let conn: Awaited<ReturnType<typeof createTestDb>>;
let db: AppDb;
beforeAll(async () => {
  conn = await createTestDb();
  db = conn.db as unknown as AppDb;
});
afterAll(() => conn.close());

const hunt = async () => (await createHunt(db, { prompt: "x", criteria: ICP_EXAMPLES[0].criteria })).huntId;
const lead = async (huntId: string, companyId: string) => (await db.insert(leads).values({ huntId, companyId, primarySource: "rues", slug: Math.random().toString(36).slice(2) }).returning())[0].id;
const company = async (name: string) => (await db.insert(companies).values({ name, normalizedName: name.toLowerCase() } as typeof companies.$inferInsert).returning())[0].id;

describe("delete a search", () => {
  it("removes what is only its own and keeps what others need", async () => {
    const [a, b] = [await hunt(), await hunt()];
    const [own, shared, contacted, practised] = [await company("Propia"), await company("Compartida"), await company("Contactada"), await company("Simulada")];
    const ownLead = await lead(a, own);
    await lead(a, shared);
    const other = await lead(b, shared);
    const sentLead = await lead(a, contacted);
    const practiceLead = await lead(a, practised);
    const msg = { contactChannel: "email" as const, body: "hola" };
    await db.insert(messages).values([{ ...msg, leadId: sentLead, status: "sent" }, { ...msg, leadId: sentLead, status: "queued" }, { ...msg, leadId: ownLead, status: "queued" }, { ...msg, leadId: practiceLead, status: "simulated" }]);
    await db.insert(costEntries).values([{ leadId: ownLead, huntId: a, category: "ai", unit: "call", usd: 0.02 }, { leadId: ownLead, huntId: a, category: "data", unit: "record", usd: 0 }]);
    await db.insert(apiCalls).values({ service: "brave", endpoint: "search", huntId: a } as typeof apiCalls.$inferInsert);
    await db.insert(suppression).values({ kind: "email", value: "no@acme.co", reason: "opt_out" });

    expect(await deleteHunt(db, a)).toEqual({ deletedLeads: 3, keptLeads: 1, deletedCompanies: 2 });

    expect((await db.select().from(companies)).map((c) => c.name).sort()).toEqual(["Compartida", "Contactada"]);
    expect((await db.select().from(leads)).map((l) => [l.id, l.huntId]).sort()).toEqual([[other, b], [sentLead, null]].sort());
    expect((await db.select().from(messages)).map((m) => m.status)).toEqual(["sent"]);
    expect((await db.select().from(costEntries)).map((c) => c.usd)).toEqual([0.02]);
    expect(await db.select().from(apiCalls)).toHaveLength(1);
    expect(await db.select().from(suppression)).toHaveLength(1);
    expect((await db.select().from(hunts)).map((h) => h.id)).toEqual([b]);
    expect(await db.select().from(icpProfiles)).toHaveLength(1);
    await expect(deleteHunt(db, a)).rejects.toMatchObject({ status: 404 });
  });

  it("a search deleted while it runs leaves nothing behind", async () => {
    const id = await hunt();
    const before = (await db.select().from(companies)).length;
    const socrata = createMockSocrata();
    const deps: SourceDeps = {
      overpass: {
        search: async () => {
          await deleteHunt(db, id);
          return { places: [], latencyMs: 1, endpoint: "fake", fromCache: false, isMock: false, companies: [{ name: "Tardía Dental", city: "Bogota", externalId: "osm:node/1", sourceUrl: "https://x.co", license: "x", sourceChannel: "osm" as const, isMock: false, raw: {} }] };
        },
      },
      socrata,
    };
    await expect(runBatch(db, id, "osm", undefined, deps)).rejects.toThrow();
    expect(await db.select().from(companies)).toHaveLength(before);
    expect(await db.select().from(leads).where(eq(leads.huntId, id))).toHaveLength(0);
    await expect(runBatch(db, id, "osm", undefined, deps)).rejects.toMatchObject({ status: 404 });
  });

  it("does not delete the demo", async () => {
    const id = await hunt();
    await db.update(hunts).set({ progress: { isDemo: true } }).where(eq(hunts.id, id));
    await expect(deleteHunt(db, id)).rejects.toMatchObject({ status: 409 });
  });
});
