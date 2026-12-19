import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { companies, companySources, contactPoints, hunts, icpProfiles, leads, rneChecks, workspaces } from "@/db/schema";
import type { AppDb } from "@/db/types";
import { evaluateOutreach } from "@/features/compliance/evaluate";
import { importRneResult, normalizeRneValue, rneExportCsv, rnePending, rneStatus, startRneBatch, statusOf } from "@/features/compliance/rne";
import { independentCandidates } from "@/features/outreach/daily";
import { createTestDb } from "../helpers/test-db";

const NOW = new Date("2026-11-18T15:00:00Z"); // martes 10:00 Bogotá

describe("F55 · RNE values", () => {
  it("normalizes emails and Colombian phones, rejects the rest", () => {
    expect(normalizeRneValue(" Dana.Soriano@Gmail.com ")).toEqual({ kind: "email", value: "dana.soriano@gmail.com" });
    expect(normalizeRneValue("+57 310 555 0101")).toEqual({ kind: "phone", value: "+573105550101" });
    expect(normalizeRneValue("6013133760")).toEqual({ kind: "phone", value: "+576013133760" });
    expect(normalizeRneValue("12345")).toBeNull();
  });
  it("is clear only when not excluded and checked in the last 24 hours", () => {
    expect(statusOf(undefined, NOW)).toBe("pending");
    expect(statusOf({ excluded: true, checkedAt: NOW }, NOW)).toBe("excluded");
    expect(statusOf({ excluded: false, checkedAt: new Date("2026-11-17T20:00:00Z") }, NOW)).toBe("clear");
    expect(statusOf({ excluded: false, checkedAt: new Date("2026-11-17T14:00:00Z") }, NOW)).toBe("pending");
  });
  it("exports one value per line, no header, one kind per file, phones with 10 digits", () => {
    const v = ["a@x.co", "A@x.co", "b@x.co", "+573105550101", "nada"];
    expect(rneExportCsv(v, "email")).toBe("a@x.co\r\nb@x.co");
    expect(rneExportCsv(v, "phone")).toBe("3105550101");
  });
});

describe("F55 · compliance gate for natural persons", () => {
  const base = { country: "CO" as const, isLegalEntity: false, suppressed: false, alreadyContacted: false };
  const email = { channel: "email" as const, value: "dana.soriano@gmail.com" };
  it("blocks without a clear RNE check, allows a personal email once clear, never when excluded", () => {
    expect(evaluateOutreach(base, email, NOW).blocks.map((b) => b.rule)).toEqual(["rne_pending"]);
    expect(evaluateOutreach({ ...base, rne: "clear" }, email, NOW).allowed).toBe(true);
    expect(evaluateOutreach({ ...base, rne: "excluded" }, email, NOW).blocks.map((b) => b.rule)).toEqual(["rne_excluded"]);
    // Companies are unaffected.
    expect(evaluateOutreach({ ...base, isLegalEntity: true }, { channel: "email", value: "info@x.co" }, NOW).allowed).toBe(true);
  });
});

describe("F55 · import, pending and daily candidates", () => {
  let conn: Awaited<ReturnType<typeof createTestDb>>;
  let db: AppDb;
  let huntId: string;
  const leadIds: Record<string, string> = {};
  beforeAll(async () => {
    conn = await createTestDb();
    db = conn.db as unknown as AppDb;
    const [ws] = await db.insert(workspaces).values({ name: "Quolix", country: "CO" }).returning();
    const [icp] = await db.insert(icpProfiles).values({ workspaceId: ws!.id, prompt: "x", criteria: { sector: "odontologia", city: "Bogota" } }).returning();
    const [h] = await db.insert(hunts).values({ icpProfileId: icp!.id }).returning();
    huntId = h!.id;
    for (const [key, mail, phone] of [["dana", "dana.soriano@gmail.com", "3105550101"], ["luis", "luis.p@hotmail.com", "3115550102"], ["ana", "ana.r@gmail.com", null]] as const) {
      const [c] = await db.insert(companies).values({ name: key.toUpperCase() + " PEREZ GOMEZ", normalizedName: key, isLegalEntity: false }).returning();
      await db.insert(companySources).values({ companyId: c!.id, sourceChannel: "reps", externalId: `i-${key}`, isMock: false });
      await db.insert(contactPoints).values({ companyId: c!.id, type: "email", value: mail, isGeneric: false });
      if (phone) await db.insert(contactPoints).values({ companyId: c!.id, type: "phone", value: phone, isGeneric: false });
      const [l] = await db.insert(leads).values({ companyId: c!.id, huntId, status: "fit", primarySource: "reps", fitScore: 80, slug: `ind-${key}` }).returning();
      leadIds[key] = l!.id;
    }
  }, 60_000);
  afterAll(async () => {
    await conn.close();
  });

  it("lists every personal contact as pending before any check", async () => {
    const p = await rnePending(db, NOW);
    expect(p.pending).toBe(5);
    expect(p.values).toContain("+573105550101");
  });

  it("refuses a result without a download, of another kind, with foreign values or odd answers, and stores nothing", async () => {
    const H = "Correo Electrónico;Mensajes Correo;Aplicaciones";
    expect((await importRneResult(db, "email", `${H}\n`, NOW)).ok).toBe(false);
    expect(await startRneBatch(db, "email", NOW)).toMatchObject({ count: 3 });
    for (const bad of ["", "dato;fecha\ndana.soriano@gmail.com;x", "Teléfono;Tipo;SMS;Llamadas;Aplicaciones\n3105550101;Móvil;N;N;N", `${H}\notra@persona.co;N;N`, `${H}\ndana.soriano@gmail.com;X;N`]) expect((await importRneResult(db, "email", bad, NOW)).ok).toBe(false);
    expect((await importRneResult(db, "email", `${H}\n`, new Date(NOW.getTime() + 25 * 3_600_000))).ok).toBe(false);
    expect(await db.select().from(rneChecks)).toEqual([]);
  });

  it("N excludes, S and missing values are clear; only clear ones become candidates, for a day", async () => {
    const r = await importRneResult(db, "email", "Correo Electrónico;Mensajes Correo;Aplicaciones\r\nluis.p@hotmail.com;N;S\r\nana.r@gmail.com;S;S\r\n", new Date(NOW.getTime() + 3_600_000));
    expect(r).toEqual({ ok: true, checked: 3, excluded: 1 });
    expect(await rneStatus(db, "LUIS.P@hotmail.com", NOW)).toBe("excluded");
    expect(await rneStatus(db, "ana.r@gmail.com", NOW)).toBe("clear");
    expect(await rneStatus(db, "dana.soriano@gmail.com", NOW)).toBe("clear"); // not in the file: not registered
    await startRneBatch(db, "phone", NOW);
    expect(await importRneResult(db, "phone", "Teléfono;Tipo;SMS;Llamadas;Aplicaciones\n3115550102;Móvil;S;S;N", NOW)).toEqual({ ok: true, checked: 2, excluded: 1 });
    expect(await rneStatus(db, "+57 310 555 0101", NOW)).toBe("clear");
    expect(await rneStatus(db, "3115550102", NOW)).toBe("excluded");
    expect(await rnePending(db, NOW)).toMatchObject({ pending: 0, clear: 3, excluded: 2 });
    const set = { enabled: true, emailsPerDay: 30, huntIds: null };
    expect((await independentCandidates(db, set, 10, NOW)).sort()).toEqual([leadIds.ana, leadIds.dana].sort());
    expect(await independentCandidates(db, set, 10, new Date(NOW.getTime() + 25 * 3_600_000))).toEqual([]);
  });
});
