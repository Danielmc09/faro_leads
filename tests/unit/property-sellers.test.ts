import { describe, expect, it } from "vitest";
import { enrichCriteria, IcpCriteria } from "@/features/icp";
import { sellsPropertyText } from "@/features/icp/property-sellers";
import { scoreFit, type ScoreCompany } from "@/features/scoring/fit";
import { ruesWhere } from "@/integrations/socrata/datasets";

const criteria = enrichCriteria(
  IcpCriteria.parse({ sector: "Constructoras y desarrolladoras de vivienda", city: "Bogota", country: "CO", nameKeywords: ["CONSTRUCTORA", "INGENIERIA", "PROYECTOS"], signals: ["venta de lotes"], osmTags: ["building=apartments"] }),
  "Constructoras que venden apartamentos, casas, lotes y locales en Bogotá",
);
const company = (o: Partial<ScoreCompany> & { otros?: string[]; ciiu?: string }): ScoreCompany => ({
  name: "ACME SAS", city: "Bogota", website: "https://acme.co", nit: "900123456", isLegalEntity: true,
  contacts: [{ type: "email", value: "info@acme.co", isGeneric: true, evidenceUrl: "https://acme.co" }],
  sources: [{ channel: "rues", url: "https://www.datos.gov.co/x", ciiu: o.ciiu ?? "4111", ciiuOther: o.otros ?? [] }],
  ...o,
});
const fit = async (c: ScoreCompany) => (await scoreFit(c, criteria)).meetsThreshold;

describe("builders that sell property", () => {
  it("a search for constructoras asks for sellers and drops contractor words", () => {
    expect(criteria.sellsProperty).toBe(true);
    expect(criteria.nameKeywords).not.toContain("INGENIERIA");
    expect(criteria.signals).toEqual([]);
    expect(criteria.osmTags).not.toContain("building=apartments");
  });
  it("reads sales in the site, never a contractor's services", () => {
    for (const t of ["Encuentra apartamentos en Bogotá VIS y NO VIS", "Visita nuestra sala de ventas", "Lotes campestres en venta", "Apartamentos sobre planos", "Separa tu apartamento con una cuota inicial cómoda", "Desarrolla proyectos inmobiliarios de uso residencial"]) expect(sellsPropertyText(t), t).toBeTruthy();
    for (const t of ["Expertos en obras civiles, eléctricas y mecánicas", "Construcción de apartamentos y remodelaciones", "Canchas de fútbol en toda Colombia", "Venta de materiales y alquiler de maquinaria", "Servicio de fumigación para casas y locales"]) expect(sellsPropertyText(t), t).toBeNull();
  });
  it("passes with the real estate activity in RUES, a telling name or sales on its site", async () => {
    expect(await fit(company({ otros: ["6810", "4112"] }))).toBe(true);
    expect(await fit(company({ ciiu: "6810", otros: ["4111"] }))).toBe(true);
    expect(await fit(company({ name: "ROCA CONSTRUCCIONES PROMOTOR INMOBILIARIO SAS" }))).toBe(true);
    expect(await fit(company({ websiteText: "Proyectos de vivienda: apartamentos en venta en Soacha" }))).toBe(true);
  });
  it("a contractor never gets into the profile, however complete its data is", async () => {
    const r = await scoreFit(company({ name: "FUTBOL CONSTRUCTOR SAS", websiteText: "Construcción de canchas" }), criteria);
    expect(r.meetsThreshold).toBe(false);
    expect(r.criteria.find((x) => x.criterio === "Vende inmuebles")?.cumplido).toBe(false);
    // SECOP only proves that the name carries a word.
    expect(await fit(company({ name: "Fumigaciones Integrales Sas", sources: [{ channel: "secop", url: "https://x.co", sectorMatch: "SECOP II: CONST" }] }))).toBe(false);
  });
  it("a seller without site or contact waits outside the profile, ahead of contractors", async () => {
    const bare = { website: null, contacts: [] };
    const seller = await scoreFit(company({ ...bare, otros: ["6810"] }), criteria);
    const contractor = await scoreFit(company(bare), criteria);
    expect(seller.meetsThreshold).toBe(false);
    expect(seller.score).toBeGreaterThan(contractor.score);
  });
  it("a plain real estate agency is not a builder", async () => {
    expect(await fit(company({ name: "INMOBILIARIA LOPEZ SAS", ciiu: "6820", otros: [] }))).toBe(false);
  });
  it("asks RUES for builders with the real estate activity or a telling name", () => {
    const w = ruesWhere({ ciiu: ["4111", "4112"], camara: "BOGOTA", sellers: true });
    expect(w).toContain("cod_ciiu_act_econ_sec in ('6810','6820')");
    expect(w).toContain("'%CONSTRUCTORA%'");
    expect(ruesWhere({ ciiu: ["4111"], camara: "BOGOTA" })).not.toContain("6810");
  });
});
