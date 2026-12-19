import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  companySources,
  contactPoints,
  icpProfiles,
  leads,
  workspaces,
} from "@/db/schema";
import { seedCostRates } from "@/db/seed";
import type { AppDb } from "@/db/types";
import { importApolloContacts } from "@/features/import/apollo";
import {
  contactFirstName,
  loadLeadContext,
  previewOutreach,
} from "@/features/outreach/service";
import { createMockAnthropic } from "@/integrations/anthropic";
import { createMockEmail } from "@/integrations/email";
import { parseEnv } from "@/lib/env";
import { createTestDb } from "../helpers/test-db";

process.env.OPTOUT_SECRET = "f60-test-secret";
const env = parseEnv({
  NEXT_PUBLIC_APP_URL: "https://faro.test",
  EMAIL_FROM: "Quolix <equipo@mokub.test>",
  EMAIL_REPLY_TO: "equipo@mokub.test",
  SENDER_ADDRESS: "Calle 1 # 2-3, Bogota",
  SENDER_LEGAL_NAME: "Quolix SAS",
  SEND_ENABLED: "false",
});

let conn: Awaited<ReturnType<typeof createTestDb>>;
let db: AppDb;
beforeAll(async () => {
  conn = await createTestDb();
  db = conn.db as unknown as AppDb;
  await seedCostRates(db);
  await db
    .insert(workspaces)
    .values({
      name: "Quolix",
      offerDescription: "Agentes de IA",
      country: "CO",
    });
});
afterAll(async () => {
  await conn.close();
});

const row = (o: Partial<Record<string, string>> = {}) => ({
  sector: "Firmas de contabilidad e impuestos",
  name: "Ana Paredes",
  title: "Owner",
  company: "ABP Accounting",
  city: "Miami, Florida",
  employees: "2",
  email: "ana@abp-accounting.test",
  linkedin: "https://www.linkedin.com/in/ana-test",
  ...o,
});

describe("F60 · Apollo contacts (US)", () => {
  it("creates one US hunt per sector, a fit lead, the email and the owner's first name", async () => {
    const r = await importApolloContacts(db, [
      row(),
      row({
        name: "Luis Diaz",
        company: "Miami Tax Expert",
        email: "Luis@MiamiTax.test",
        linkedin: "",
      }),
      row({
        sector: "Clínicas y consultorios médicos",
        name: "Juan Diaz",
        company: "Absolute Medical Center",
        email: "juan@absolute.test",
      }),
    ]);
    expect(r.created).toBe(3);
    expect(Object.keys(r.hunts)).toHaveLength(2);
    const icps = await db.select().from(icpProfiles);
    expect(
      icps.every(
        (i) => (i.criteria as Record<string, unknown>).country === "US",
      ),
    ).toBe(true);
    const [cp] = await db
      .select()
      .from(contactPoints)
      .where(eq(contactPoints.value, "luis@miamitax.test"));
    expect(cp).toBeTruthy();
    const lead = (
      await db.select().from(leads).where(eq(leads.companyId, cp!.companyId))
    )[0]!;
    expect(lead).toMatchObject({ status: "fit", primarySource: "apollo" });
    const ctx = await loadLeadContext(db, lead.id);
    expect(ctx.country).toBe("US");
    expect(contactFirstName(ctx)).toBe("Luis");
    expect(ctx.company.website).toBe("https://miamitax.test");
  });

  it("skips an email that already exists and an invalid one", async () => {
    const r = await importApolloContacts(db, [
      row({ email: "ANA@abp-accounting.test" }),
      row({ email: "no-es-correo" }),
      row({ email: "info@misitio.com", company: "Plantilla" }),
    ]);
    expect(r.created).toBe(0);
    expect(r.skipped.map((s) => s.reason).sort()).toEqual([
      "correo_invalido",
      "correo_invalido",
      "correo_repetido",
    ]);
  });

  it("the general email greets the owner by first name and names Apollo as the source", async () => {
    const [cp] = await db
      .select()
      .from(contactPoints)
      .where(eq(contactPoints.value, "juan@absolute.test"));
    const lead = (
      await db.select().from(leads).where(eq(leads.companyId, cp!.companyId))
    )[0]!;
    const p = await previewOutreach(
      db,
      { leadId: lead.id, channel: "email" },
      { ai: createMockAnthropic(), email: createMockEmail(), env },
      new Date("2026-12-07T15:00:00Z"),
    );
    expect(p.message?.text).toMatch(/^Hola, Juan:/);
    expect(p.message?.text).toMatch(/Apollo\.io/);
    // F62: US version, no Colombian number or proof, a reply ask and an English line.
    expect(p.message?.text).not.toMatch(/\+57|Banco de la República|Pruébelo/);
    expect(p.message?.text).toContain("Responda este correo y coordinamos.");
    expect(p.message?.text).toMatch(/In English: Quolix is an AI assistant on WhatsApp/);
    const [src] = await db
      .select()
      .from(companySources)
      .where(eq(companySources.companyId, cp!.companyId));
    expect(src!.license).toMatch(/Apollo/);
  });
});
