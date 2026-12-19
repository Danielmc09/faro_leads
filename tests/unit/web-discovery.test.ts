import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { companies, leads } from "@/db/schema";
import type { AppDb } from "@/db/types";
import { createHunt, runBatch } from "@/features/hunts/service";
import { brandLabel, labelFits, presentsSector, legalNamesInText, nitsInText, splitLabel } from "@/features/hunts/web-discovery";
import { ICP_EXAMPLES } from "@/features/icp/presets";
import type { SocrataAdapter, SocrataRow } from "@/integrations/socrata";
import type { WebSearchAdapter } from "@/integrations/web-search";
import { createRealWebsiteFetch } from "@/integrations/website-fetch";
import { createTestDb } from "../helpers/test-db";

describe("reading who owns a site", () => {
  it("finds NITs with or without dots and check digit, never other numbers", () => {
    expect(nitsInText("Acme SAS. NIT: 900.123.456-7 · Tel 6015551234")).toEqual(["900123456"]);
    expect(nitsInText("N.I.T. 901758900")).toEqual(["901758900"]);
    expect(nitsInText("Llama al 900123456")).toEqual([]);
  });
  it("reads legal names and splits a domain with the words of the page", () => {
    expect(legalNamesInText("© 2026 Omni Logistics Colombia S.A.S. Todos los derechos")).toContain("OMNI LOGISTICS COLOMBIA");
    expect(splitLabel("speedylogisticssas", "Speedy Logistics, operador logístico")).toBe("speedy logistics");
    expect(splitLabel("otracosa", "Speedy Logistics")).toBeNull();
  });
  it("ties a domain to a name by word or initials, not by generic words", () => {
    expect(labelFits("leschaco", "LESCHACO COLOMBIA SAS")).toBe(true);
    expect(labelFits("lasempresas", "ENTORNO TOTAL S.A.S.")).toBe(false);
  });
});

describe("leaving out sites that are not companies of the sector", () => {
  it("a directory's subdomain is not the company", () => {
    expect(brandLabel("https://santa-marta.infoisinfo.com.co")).toBe("infoisinfo");
    expect(brandLabel("https://www.bridgecargo.com.co")).toBe("bridgecargo");
    expect(brandLabel("https://rhenus.group")).toBe("rhenus");
  });
  it("the home page must present itself as of the sector", () => {
    expect(presentsSector("Infobae Colombia: noticias de última hora", "Operadores logísticos y forwarders")).toBe(false);
    expect(presentsSector("Magnum Logística | Transporte", "Operadores logísticos y forwarders")).toBe(true);
  });
});

describe("web discovery source", () => {
  const rues: SocrataRow[] = [
    { razon_social: "VELOZCARGA ANDINA S.A.S", nit: "900123456", cod_ciiu_act_econ_pri: "8299", organizacion_juridica: "SOCIEDADES POR ACCIONES SIMPLIFICADAS SAS", camara_comercio: "BOGOTA" },
  ];
  const socrata = { query: async (_d: string, q: { where?: string }) => ({ rows: q.where?.includes("900123456") ? rues : [], latencyMs: 1, fromCache: false, isMock: false }), count: async () => ({ count: 0, latencyMs: 1 }) } as unknown as SocrataAdapter;
  const fetcher = createRealWebsiteFetch({
    fetchImpl: (async (u: string | URL | Request) => {
      const url = String(u);
      if (url.endsWith("robots.txt")) return new Response("", { status: 404 });
      return new Response(url.includes("velozcarga") ? "<html><body>Velozcarga Andina, operador logístico, Bogotá, Colombia. NIT 900.123.456-1</body></html>" : "<html><body>Directorio de empresas. NIT 800.999.888-1</body></html>", { status: 200, headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch,
    resolve: async () => ["93.184.216.34"],
    minIntervalMs: 0,
  });
  const criteria = { ...ICP_EXAMPLES[0].criteria, sector: "Operadores logísticos", ciiu: ["5229"], osmTags: [] };

  it("adds only companies RUES confirms, once, with their site", async () => {
    const conn = await createTestDb();
    const db = conn.db as unknown as AppDb;
    try {
      const { huntId } = await createHunt(db, { prompt: "Operadores logísticos en Bogotá", criteria });
      const queries: string[] = [];
      const search: WebSearchAdapter = {
        provider: "brave",
        minIntervalMs: 0,
        search: async (q) => (queries.push(q), { latencyMs: 1, results: [{ url: "https://velozcarga.com.co/servicios", title: "Velozcarga", snippet: "" }, { url: "https://directoriox.com/", title: "Directorio", snippet: "" }, { url: "https://www.linkedin.com/company/x", title: "x", snippet: "" }] }),
      };
      const deps = { socrata, overpass: {} as never, web: { search, fetch: fetcher, monthlyLimit: 10 } };
      const r = await runBatch(db, huntId, "website", undefined, deps);
      expect(r).toMatchObject({ newLeads: 1, fetched: 1, done: false });
      expect(await runBatch(db, huntId, "website", undefined, deps)).toMatchObject({ newLeads: 0, done: true });
      const rows = await db.select({ name: companies.name, nit: companies.nit, website: companies.website, source: leads.primarySource }).from(leads).innerJoin(companies, eq(companies.id, leads.companyId)).where(eq(leads.huntId, huntId));
      expect(rows).toEqual([{ name: "VELOZCARGA ANDINA S.A.S", nit: "900123456", website: "https://velozcarga.com.co", source: "website" }]);
      expect(queries[0]).toContain("Bogotá");
    } finally {
      await conn.close();
    }
  });

  it("without a key or without quota it ends and never searches", async () => {
    const conn = await createTestDb();
    const db = conn.db as unknown as AppDb;
    try {
      const { huntId } = await createHunt(db, { prompt: "Operadores logísticos en Bogotá", criteria });
      let n = 0;
      const search: WebSearchAdapter = { provider: "brave", minIntervalMs: 0, search: async () => (n++, { latencyMs: 1, results: [] }) };
      expect(await runBatch(db, huntId, "website", undefined, { socrata, overpass: {} as never, web: { search, fetch: fetcher, monthlyLimit: 0 } })).toMatchObject({ done: true, newLeads: 0 });
      expect(n).toBe(0);
    } finally {
      await conn.close();
    }
  });
});
