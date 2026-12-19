import { describe, expect, it } from "vitest";
import { fetchBatch } from "@/features/hunts/sources";
import { ICP_EXAMPLES, REST_OF_COLOMBIA } from "@/features/icp/presets";
import { createMockSocrata, ruesRank, ruesWhere } from "@/integrations/socrata";
import { buildSocrataUrl } from "@/integrations/socrata/real";

describe("registries are read to the end", () => {
  const spy = (rows: (q: Record<string, unknown>) => Array<Record<string, string>>) => {
    const queries: Array<Record<string, unknown>> = [];
    return { queries, socrata: { query: async (_d: string, q: Record<string, unknown>) => (queries.push(q), { rows: rows(q), latencyMs: 1, fromCache: false, isMock: false }), count: async () => ({ count: 0, latencyMs: 1 }) } };
  };
  const logistics = { ...ICP_EXAMPLES[0].criteria, sector: "Operadores logísticos", ciiu: ["5229"], nameKeywords: ["LOGISTIC"] };

  it("goes past 3,000 rows in a city: there is no cap", async () => {
    const { socrata } = spy((q) => Array.from({ length: Number(q.limit) }, (_, i) => ({ razon_social: `LOGISTICA ${i} SAS`, nit: String(900000000 + i), organizacion_juridica: "SOCIEDADES POR ACCIONES SIMPLIFICADAS SAS", camara_comercio: "BOGOTA", cod_ciiu_act_econ_pri: "5229" })));
    const r = await fetchBatch("h", "rues", logistics, 17_500, { socrata } as never);
    expect(r.done).toBe(false);
    expect(r.companies.length).toBeGreaterThan(0);
  });

  it("the rest of the country excludes the preset cities and takes the city of each row", async () => {
    const rest = { ...logistics, city: REST_OF_COLOMBIA, bbox: undefined };
    const rues = spy(() => []);
    await fetchBatch("h", "rues", rest, 0, { socrata: rues.socrata } as never);
    expect(rues.queries[0]!.where).toMatch(/camara_comercio not in \('BOGOTA',.*'HUILA'/);
    const secop = spy(() => [
      { nombre: "LOGISTICA DEL SUR SAS", nit: "900111222", municipio: "Mosquera", tipo_empresa: "SAS" },
      { nombre: "LOGISTICA SIN CIUDAD SAS", nit: "900111223", municipio: "No Provisto", tipo_empresa: "SAS" },
    ]);
    const r = await fetchBatch("h", "secop", rest, 0, { socrata: secop.socrata } as never);
    expect(secop.queries[0]!.where).toContain("ubicacion not like '%-11001'");
    expect(r.companies.map((c) => c.city)).toEqual(["Mosquera", undefined]);
    expect(await fetchBatch("h", "osm", rest, 0, {} as never)).toMatchObject({ done: true, companies: [] });
  });

  it("reads the sector's recently renewed companies first, so the cap drops the stale ones", async () => {
    const queries: Array<Record<string, unknown>> = [];
    const socrata = { query: async (_d: string, q: Record<string, unknown>) => (queries.push(q), { rows: [], latencyMs: 1, fromCache: false, isMock: false }), count: async () => ({ count: 0, latencyMs: 1 }) };
    await fetchBatch("h", "rues", { ...ICP_EXAMPLES[0].criteria, sector: "Operadores logísticos", nameKeywords: ["LOGISTIC"] }, 0, { socrata } as never);
    const order = new URL(buildSocrataUrl("c82u-588k", queries[0]!)).searchParams.get("$order");
    expect(order).toMatch(/^case\(.*upper\(razon_social\) like '%LOGISTIC%'.*,0,true,1\),fecha_renovacion DESC,:id$/);
  });

  it("leaves out companies in liquidation and never lets a keyword break the query", () => {
    expect(ruesWhere({ ciiu: "5229", camara: "BOGOTA" })).toContain("not like '%EN LIQUIDACI%'");
    expect(ruesRank([])).toBe("");
    expect(ruesRank(["x%' or 1=1 --"])).not.toMatch(/%'? OR 1=1|1=1/i);
  });
});
