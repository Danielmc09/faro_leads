import { and, eq, inArray } from "drizzle-orm";
import { apiCalls, companies, leads } from "@/db/schema";
import type { AppDb } from "@/db/types";
import { nameTokens, ownSiteRoot } from "@/features/enrichment/discover";
import { pageNamesCompany, searchName } from "@/features/enrichment/free-discover";
import { searchQuota } from "@/features/enrichment/search-quota";
import { sellsPropertyText } from "@/features/icp/property-sellers";
import { cityLabel, isRestOfColombia } from "@/features/icp/presets";
import type { IcpCriteria } from "@/features/icp/schema";
import { RUES_DATASET, RUES_FIELDS, ruesToSource, type SocrataAdapter } from "@/integrations/socrata";
import { SOCRATA_LICENSE } from "@/integrations/socrata/types";
import type { SourceCompany } from "@/integrations/types";
import type { WebResult, WebSearchAdapter } from "@/integrations/web-search";
import { WEBSITE_LICENSE, type WebsiteFetchAdapter } from "@/integrations/website-fetch";

/**
 * Web discovery: companies of the sector that the registries did not bring (another CIIU, another chamber).
 * 1) A few searches per city ("operadores logísticos Bogotá"). 2) Every company site among the results is read for its
 * NIT or legal name. 3) Only a company that RUES confirms as active is added, with its NIT, so dedupe works as always.
 * A site that cannot be tied to a registered company is dropped: never a guess.
 */
export interface WebDiscoveryDeps {
  search: WebSearchAdapter | null;
  fetch: WebsiteFetchAdapter;
  monthlyLimit?: number;
}

export interface WebDiscoveryBatch {
  companies: SourceCompany[];
  nextCursor: number;
  done: boolean;
  total: number | null;
  isMock: boolean;
  excluded: number;
  /** Shown in the log of the source. */
  note?: string;
}

/** Result pages per city (20 results each): one search per batch. */
export const WEB_PAGES_PER_CITY = 2;
const CONCURRENCY = 10;

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** The company NITs a page publishes ("NIT 900.123.456-7", "Nit: 901758900"), check digit dropped. */
export function nitsInText(text: string): string[] {
  const out = new Set<string>();
  for (const m of fold(text).matchAll(/\bN\.?\s?I\.?\s?T\.?[^\d]{0,12}([89]\d{2}[.,\s]?\d{3}[.,\s]?\d{3})(?!\d{2})/gi)) out.add(m[1]!.replace(/\D/g, ""));
  return [...out];
}

/** Candidate registered names in a text: the 1 to 5 words before a legal form ("Omni Logistics Colombia S.A.S"). */
export function legalNamesInText(text: string): string[] {
  const out = new Set<string>();
  for (const m of fold(text).toUpperCase().matchAll(/((?:[A-Z0-9&]+[\s,.-]+){1,5})(?:S\.?\s?A\.?\s?S\b|LTDA\b|S\.?\s?A\b)/g)) {
    const words = m[1]!.split(/[\s,.-]+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      const name = words.slice(i).join(" ");
      if (name.length >= 5 && nameTokens(name).length) out.add(name);
    }
  }
  return [...out].slice(0, 40);
}

const FORMS = ["SAS", "S.A.S", "S.A.S.", "S A S", "LTDA", "LTDA.", "S.A.", "S.A", "SA", "SAS BIC"];

/** Active companies (never natural persons) with one of these NITs, exactly one of these names, or a name that starts with the brand. */
async function lookup(socrata: SocrataAdapter, by: { nits?: readonly string[]; names?: readonly string[]; brand?: string }): Promise<SourceCompany[]> {
  const clause = by.nits?.length
    ? `nit in (${by.nits.map(q).join(",")})`
    : by.brand
      ? `(upper(razon_social) like ${q(`${by.brand.toUpperCase()} %`)} OR upper(razon_social) like ${q(`${by.brand.toUpperCase().replace(/ /g, "")} %`)})`
      : `razon_social in (${(by.names ?? []).flatMap((n) => FORMS.map((f) => q(`${n} ${f}`))).join(",")})`;
  const r = await socrata.query(RUES_DATASET, {
    select: RUES_FIELDS,
    where: `${clause} AND estado_matricula='ACTIVA' AND organizacion_juridica!='PERSONA NATURAL'`,
    order: ":id",
    limit: 50,
  });
  return ruesToSource(r.rows, r.isMock).companies.filter((c) => c.nit);
}

/** Does the domain belong to that name? A distinctive word in it, the whole name, or its initials ("alisas" = Agencia de Logística Internacional). */
export function labelFits(label: string, name: string): boolean {
  const words = searchName(name).split(" ").filter(Boolean);
  const initials = words.map((w) => w[0]).join("");
  return nameTokens(name).some((t) => t.length >= 4 && label.includes(t)) || label.includes(words.join("")) || (initials.length >= 3 && label.startsWith(initials));
}

/** The brand label of a site: "santa-marta.directorio.com.co" -> "directorio" (a subdomain is never the company). */
export function brandLabel(site: string): string {
  const parts = new URL(site).hostname.replace(/^www\./, "").split(".");
  const tld = parts.length > 2 && /^(com|net|org|edu|gov|co)$/.test(parts[parts.length - 2]!) ? 2 : 1;
  return (parts[parts.length - 1 - tld] ?? parts[0]!).replace(/[^a-z0-9]/g, "");
}

/** Does the company present itself as of the sector? Its title and description, not a news item further down. */
export function presentsSector(head: string, sector: string): boolean {
  const h = fold(head).toLowerCase();
  const stems = fold(sector).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 5 && !/^(empresa|operador|servicio|compan|colombia)/.test(w)).map((w) => w.slice(0, 6));
  return stems.length === 0 || stems.some((w) => h.includes(w));
}

const SUFFIX = /(sas|ltda|sa|colombia|col|intl|bog)$/;

/** Splits a domain into words the page uses: "speedylogisticssas" + "Speedy Logistics" -> "speedy logistics". */
export function splitLabel(label: string, text: string): string | null {
  const vocab = new Set(fold(text).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2));
  for (const l of [label, label.replace(SUFFIX, "")]) {
    const best: Array<string[] | null> = [[], ...Array.from({ length: l.length }, () => null)];
    for (let end = 1; end <= l.length; end++)
      for (let start = 0; start < end; start++) {
        const prev = best[start];
        const w = l.slice(start, end);
        // Fewest words: "cargo logistics" beats "car go logistics".
        if (prev && vocab.has(w) && (!best[end] || prev.length + 1 < best[end]!.length)) best[end] = [...prev, w];
      }
    if (best[l.length]?.length) return best[l.length]!.join(" ");
  }
  return null;
}

/** The registered company behind a site, or null. Its NIT decides, then its legal name, then the name in its domain. */
export async function companyOfSite(site: string, result: WebResult, deps: { fetch: WebsiteFetchAdapter; socrata: SocrataAdapter; ciiu?: readonly string[]; sector?: string; sellers?: boolean }): Promise<SourceCompany | null> {
  const page = await deps.fetch.fetchSite(site);
  const text = `${result.title} ${result.snippet}\n${page.extraction.websiteText}\n${page.extraction.footerText ?? ""}`;
  const label = brandLabel(site);
  const phones = page.extraction.contacts.filter((c) => c.type === "phone" || c.type === "whatsapp").map((c) => c.value);
  // Another activity code is fine only when the home page itself says it is of the sector (a news site is not).
  const ofSector = deps.sellers ? !!sellsPropertyText(page.extraction.websiteText) : presentsSector(page.extraction.websiteText.slice(0, 400), deps.sector ?? "");
  const fits = (c: SourceCompany) => labelFits(label, c.name) && (ofSector || !!deps.ciiu?.includes(c.raw.ciiu ?? ""));
  // The longest registered name wins ("Omni Logistics Colombia" over "Logistics Colombia").
  const longest = (list: SourceCompany[]) => [...list].sort((a, b) => searchName(b.name).length - searchName(a.name).length)[0] ?? null;

  const nits = nitsInText(text).slice(0, 5);
  const byNit = nits.length ? longest((await lookup(deps.socrata, { nits })).filter(fits)) : null;
  if (byNit) return byNit;

  const names = legalNamesInText(text).filter((n) => labelFits(label, n));
  const byName = names.length ? longest((await lookup(deps.socrata, { names })).filter((c) => fits(c) && pageNamesCompany(text, c.name, { phones }))) : null;
  if (byName) return byName;

  // No legal data on the page: the domain must be the start of exactly one registered name the page also says.
  const brand = splitLabel(label, text);
  if (!brand || brand.replace(/ /g, "").length < 5) return null;
  const found = (await lookup(deps.socrata, { brand })).filter((c) => fits(c) && pageNamesCompany(text, c.name, { phones }));
  if (found.length === 1) return found[0]!;
  const sector = found.filter((c) => deps.ciiu?.includes(c.raw.ciiu ?? ""));
  return sector.length === 1 ? sector[0]! : null;
}

export async function discoverBatch(db: AppDb, huntId: string, c: IcpCriteria, cursor: number, socrata: SocrataAdapter, deps: WebDiscoveryDeps): Promise<WebDiscoveryBatch> {
  const end = (note?: string): WebDiscoveryBatch => ({ companies: [], nextCursor: cursor, done: true, total: cursor, isMock: false, excluded: 0, note });
  if (!deps.search) return end("sin llave de búsqueda web (Brave)");
  if (cursor >= WEB_PAGES_PER_CITY) return end();
  if ((await searchQuota(db, deps.monthlyLimit, Date.now())) <= 0) return end("tope mensual de búsquedas web alcanzado");

  const place = isRestOfColombia(c.city) ? "Colombia" : `${cityLabel(c.city)} Colombia`;
  const query = c.sellsProperty ? `constructora proyectos de vivienda apartamentos casas lotes en venta ${place}` : `empresas de ${c.sector} en ${place}`;
  const record = (status: number | null, latencyMs: number, error: string | null) =>
    db.insert(apiCalls).values({ service: `web_search_${deps.search!.provider}`, endpoint: "discover", status, latencyMs, error, costUsd: 0, isMock: false });
  let results: WebResult[];
  try {
    const r = await deps.search.search(query, { page: cursor });
    results = r.results;
    await record(200, r.latencyMs, null);
  } catch (e) {
    await record(null, 0, e instanceof Error ? e.message : "error");
    throw e;
  }

  const bySite = new Map<string, WebResult>();
  for (const r of results) {
    const site = ownSiteRoot(r.url);
    if (site && !bySite.has(site)) bySite.set(site, r);
  }
  const sites = [...bySite.keys()];
  const known = sites.length
    ? await db.select({ website: companies.website }).from(leads).innerJoin(companies, eq(companies.id, leads.companyId)).where(and(eq(leads.huntId, huntId), inArray(companies.website, sites)))
    : [];
  const todo = sites.filter((s) => !known.some((k) => k.website === s));

  const out: SourceCompany[] = [];
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const site = todo[next++]!;
      const hit = await companyOfSite(site, bySite.get(site)!, { fetch: deps.fetch, socrata, ciiu: c.ciiu, sector: c.sector, sellers: c.sellsProperty }).catch(() => null);
      if (!hit || /\bEN LIQUIDACION\b/i.test(fold(hit.name))) continue;
      // Two records of one company: the official registry (NIT, activity) and the page where it was found.
      out.push(
        { ...hit, license: SOCRATA_LICENSE },
        {
          ...hit,
          website: site,
          externalId: `web:${hit.nit}`,
          sourceChannel: "website",
          sourceUrl: site,
          license: WEBSITE_LICENSE,
          raw: { sector_match: `Su sitio salió al buscar «${query}»` },
        },
      );
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const nextCursor = cursor + 1;
  const done = nextCursor >= WEB_PAGES_PER_CITY || results.length === 0;
  return { companies: out, nextCursor, done, total: WEB_PAGES_PER_CITY, isMock: false, excluded: 0, note: `${sites.length} sitios revisados, ${out.length / 2} confirmados en el RUES` };
}
