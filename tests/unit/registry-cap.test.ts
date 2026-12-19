import { describe, expect, it } from "vitest";
import { fetchBatch, REGISTRY_MAX_PER_CITY } from "@/features/hunts/sources";
import { ICP_EXAMPLES } from "@/features/icp/presets";
import { createMockSocrata, ruesRank, ruesWhere } from "@/integrations/socrata";
import { buildSocrataUrl } from "@/integrations/socrata/real";

describe("registry cap per city", () => {
  it("ends RUES at the cap so huge sectors (lawyers in Bogotá) always finish", async () => {
    const deps = { socrata: createMockSocrata() } as never;
    const r = await fetchBatch("h", "rues", ICP_EXAMPLES[0].criteria, REGISTRY_MAX_PER_CITY, deps);
    expect(r).toMatchObject({ done: true, companies: [], nextCursor: REGISTRY_MAX_PER_CITY });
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
