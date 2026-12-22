import type { IcpCriteria } from "./schema";

/**
 * Builders that SELL property (apartments, houses, plots, shops): the customer of Quolix. Their main activity code is the
 * same as a contractor's (4111/4112), so one of three proofs is asked for: the real estate activity also registered in
 * RUES, a registered name that says it, or sales published on their own site.
 */
export const BUILDER_CIIU = ["4111", "4112"] as const;
export const REAL_ESTATE_CIIU = ["6810", "6820"] as const;
/** How these companies are named, to search registries without a usable activity code. */
export const SELLER_KEYWORDS = ["CONSTRUCTORA", "CONSTRUCC", "PROMOTORA", "URBANIZADORA", "INMOBILIARI", "VIVIENDA"];

const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ");

/** Builders are what the search is about (first code), not a sector that only touches them. */
export const isBuilderIcp = (c: Pick<IcpCriteria, "ciiu" | "country">) => c.country === "CO" && (BUILDER_CIIU as readonly string[]).includes(c.ciiu[0]);

/** The description itself asks for builders that sell ("constructoras que venden apartamentos"). */
export const asksForSellers = (text: string) =>
  /\b(?:vend\w+|venta\w*|preventa\w*|comercializ\w+)\b.{0,60}\b(?:apartament|vivienda|casas?\b|lotes?\b|locales\b|inmueble|proyectos?\b|unidades)/.test(plain(text));

/** Turns a builders ICP into a property sellers one. */
export function asPropertySellers(c: IcpCriteria): IcpCriteria {
  return {
    ...c,
    sellsProperty: true,
    ciiu: [...BUILDER_CIIU],
    osmTags: ["office=construction_company", "office=property_developer"],
    nameKeywords: [...SELLER_KEYWORDS],
    // "venta de lotes" and the like are the seller criterion itself, not an extra signal.
    signals: c.signals.filter((s) => !/vent|vend|plano|proyecto|inmueble|lote|apartament/i.test(s)),
  };
}

const UNIT = "(?:apartamentos?|aptos?|apartaestudios?|casas?|lotes?|locales|local comercial|oficinas|bodegas|parcelas|viviendas?|inmuebles?)";
const SALES = new RegExp(
  [
    "salas? de ventas?",
    "sobre planos",
    "cuota inicial",
    "subsidios? de vivienda",
    "vivienda nueva",
    "\\bno vis\\b",
    "\\bpreventas?\\b",
    "proyectos inmobiliarios",
    `\\b(?:separa|reserva|compra|cotiza|adquiere|invierte en|estrena)r? (?:tu|su|un|una) ${UNIT}`,
    `\\bventa de ${UNIT}`,
    `\\b${UNIT}(?: [a-z]+){0,3} en (?:pre)?venta\\b`,
  ].join("|"),
);

/** The words with which a site shows that it sells property, or null. */
export function sellsPropertyText(text: string): string | null {
  return SALES.exec(plain(text))?.[0].trim() ?? null;
}

const BUILDS = /CONSTRU|PROMOTOR|URBANIZ|DESARROLL/;
const SELLS = /INMOBILIARI|URBANIZADOR|BIENES RAICES|FINCA RAIZ|VIVIENDA/;

/** Evidence that a company builds and sells property, or null. */
export function sellerEvidence(c: { name: string; websiteText?: string | null; sources: ReadonlyArray<{ channel: string; ciiu?: string | null; ciiuOther?: readonly string[] }> }): { text: string; source: "rues" | "name" | "site" } | null {
  for (const s of c.sources) {
    const codes = [s.ciiu ?? "", ...(s.ciiuOther ?? [])];
    const real = REAL_ESTATE_CIIU.find((x) => codes.includes(x));
    if (real && BUILDER_CIIU.some((x) => codes.includes(x))) return { text: `RUES: construye y tiene actividad inmobiliaria (CIIU ${real})`, source: "rues" };
  }
  const name = plain(c.name).toUpperCase();
  if (BUILDS.test(name) && SELLS.test(name)) return { text: "Su nombre registrado dice que construye y vende inmuebles", source: "name" };
  const sale = c.websiteText ? sellsPropertyText(c.websiteText) : null;
  return sale ? { text: `Su sitio dice «${sale}»`, source: "site" } : null;
}
