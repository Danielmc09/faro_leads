import type { IcpCriteria } from "@/features/icp/schema";
import { getOverpass, queryFromCriteria, type OverpassAdapter } from "@/integrations/overpass";
import {
  REPS_DATASET,
  REPS_FIELDS,
  RUES_DATASET,
  RUES_FIELDS,
  getSocrata,
  repsToSource,
  repsWhere,
  repsByIdsWhere,
  ruesRank,
  ruesToSource,
  ruesWhere,
  HEALTH_SERVICE_KEYWORDS,
  REGISTRY_DATASET,
  RNT_FIELDS,
  SECOP_FIELDS,
  SOLIDARIA_FIELDS,
  registryToSource,
  registryWhere,
  type RegistrySource,
  type SocrataAdapter,
} from "@/integrations/socrata";
import type { SourceCompany } from "@/integrations/types";
import type { SourceCompany as OsmCompany } from "@/integrations/overpass/types";
import { screenOsmCompanies } from "@/features/compliance/person-name";
import { CITIES, findCity, sectorOf, isRestOfColombia } from "@/features/icp/presets";
import { getWebSearch } from "@/integrations/web-search";
import { getWebsiteFetch } from "@/integrations/website-fetch";
import { getEnv } from "@/lib/env";
import type { WebDiscoveryDeps } from "./web-discovery";
import { BATCH_SIZE, planSources, sliceBatch } from "./batch";
import { sectorNameKeywords } from "./keywords";
import type { HuntSource } from "./types";

export interface SourceDeps {
  overpass: OverpassAdapter;
  socrata: SocrataAdapter;
  /** Web discovery; absent = the source ends without results. */
  web?: WebDiscoveryDeps;
}

export function defaultSourceDeps(): SourceDeps {
  return { overpass: getOverpass(), socrata: getSocrata(), web: { search: getWebSearch(), fetch: getWebsiteFetch(), monthlyLimit: getEnv().WEB_SEARCH_MONTHLY_LIMIT } };
}

export type FetchedCompany = SourceCompany | OsmCompany;

export interface FetchedBatch {
  companies: FetchedCompany[];
  /** Offset to send as `cursor` next time. */
  nextCursor: number;
  done: boolean;
  total: number | null;
  isMock: boolean;
  /** Rows dropped by compliance filters (natural persons, look-alikes). Counts only. */
  excluded: number;
  /** Extra text for the log of the source. */
  note?: string;
}

const accentless = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

/** OSM results by hunt, kept in memory between batches (the adapter also caches to disk). */
const osmMemo = new Map<string, { at: number; list: OsmCompany[]; isMock: boolean; excluded: number }>();
const MEMO_TTL_MS = 10 * 60_000;
const OSM_TIMEOUT_SEC = 25;

async function osmList(key: string, c: IcpCriteria, overpass: OverpassAdapter) {
  const hit = osmMemo.get(key);
  if (hit && Date.now() - hit.at < MEMO_TTL_MS) return hit;
  // Short wait: the map is a complement and its public servers hang often.
  const res = await overpass.search(
    queryFromCriteria({
      tags: c.osmTags,
      bbox: c.bbox ? { south: c.bbox[0], west: c.bbox[1], north: c.bbox[2], east: c.bbox[3] } : undefined,
      city: c.city,
      country: c.country,
    }, OSM_TIMEOUT_SEC),
  );
  // Stable order so a cursor means the same thing on every call.
  // SPEC §8: OSM has no legal nature; names are screened by category (see compliance/person-name).
  const extraWords = sectorOf(c.sector)?.keywords ?? [];
  const { kept, excluded } = screenOsmCompanies(res.companies, extraWords);
  const list = [...kept].sort((a, b) => a.externalId.localeCompare(b.externalId));
  const entry = { at: Date.now(), list, isMock: res.isMock, excluded };
  osmMemo.set(key, entry);
  if (osmMemo.size > 20) osmMemo.delete(osmMemo.keys().next().value as string);
  return entry;
}

/** Rows per registry call: bigger than a map batch, since the registries have no cap and are read to the end. */
const REGISTRY_BATCH_SIZE = 500;
const PRESETS_CO = CITIES.filter((c): c is typeof c & { dane: string; camara: string } => !!c.dane && !!c.camara);

/**
 * One batch of a source. OSM: the whole (cached) list is sliced by offset. RUES/REPS: native Socrata
 * paging (`$limit/$offset`, ordered by `:id`) so no request ever downloads the full dataset.
 */
export async function fetchBatch(
  huntId: string,
  source: HuntSource,
  c: IcpCriteria,
  cursor: number,
  deps: SourceDeps,
  sizeOverride?: number,
  /** Index of the city inside a multi-city hunt (`c` is already restricted to that city). */
  cityIndex = 0,
): Promise<FetchedBatch> {
  const size = sizeOverride ?? (source === "osm" ? BATCH_SIZE : REGISTRY_BATCH_SIZE);
  const rest = isRestOfColombia(c.city);
  if (source === "osm") {
    // The rest of the country has no area to look at on the map.
    if (rest) return { companies: [], nextCursor: 0, done: true, total: 0, isMock: false, excluded: 0 };
    const { list, isMock, excluded } = await osmList(cityIndex ? `${huntId}:osm:${cityIndex}` : `${huntId}:osm`, c, deps.overpass);
    const s = sliceBatch(list, cursor, size);
    // The excluded count is reported once, with the first batch.
    return { companies: s.items, nextCursor: s.nextCursor, done: s.done, total: list.length, isMock, excluded: cursor === 0 ? excluded : 0 };
  }
  if (source === "secop" || source === "rnt" || source === "solidaria") return fetchRegistryBatch(source, c, cursor, deps, size);
  const isRues = source === "rues";
  const dataset = isRues ? RUES_DATASET : REPS_DATASET;
  // Preset cities carry the verified RUES chamber and the DANE code for REPS; others fall back to the name.
  // (Bogotá: the code returns exactly the rows the old name filter did, so older hunts resume at the same cursor.)
  const preset = findCity(c.city);
  const includeNatural = c.includeIndependents === true;
  const where = isRues
    ? ruesWhere({ ciiu: c.ciiu, camara: preset?.camara ?? accentless(c.city), exceptCamaras: rest ? PRESETS_CO.map((x) => x.camara) : undefined, includeNatural, sellers: c.sellsProperty })
    : repsWhere({ municipio: accentless(c.city), municipioCode: preset?.dane, exceptCodes: rest ? PRESETS_CO.map((x) => x.dane) : undefined, nameKeywords: HEALTH_SERVICE_KEYWORDS.dental, includeIndependents: includeNatural });
  const page = await deps.socrata.query(dataset, { select: isRues ? RUES_FIELDS : REPS_FIELDS, where, ...(isRues ? { rank: ruesRank(sectorNameKeywords(c)), order: "fecha_renovacion DESC,:id" } : { order: ":id" }), limit: size, offset: cursor, keepPersonal: includeNatural });
  const converted = isRues ? ruesToSource(page.rows, page.isMock, { includeNatural }) : repsToSource(page.rows, page.isMock, { includeNatural });
  const total = cursor === 0 ? (await deps.socrata.count(dataset, where)).count : null;
  const nextCursor = cursor + page.rows.length;
  // Health hunts: the RUES NIT / ID is the same number REPS uses, so the batch's REPS records bring their registered
  // mailbox and phone (companies whose name says nothing about the sector and independents registered under their name).
  let joined: FetchedCompany[] = [];
  if (isRues && planSources(c).reps.applicable) {
    const ids = converted.companies.map((x) => x.nit).filter((x): x is string => !!x);
    if (ids.length) {
      const reps = await deps.socrata
        .query(REPS_DATASET, { select: REPS_FIELDS, where: repsByIdsWhere(ids), order: ":id", limit: 1000, keepPersonal: includeNatural })
        .catch(() => null);
      if (reps) joined = repsToSource(reps.rows, reps.isMock, { includeNatural }).companies;
    }
  }
  return {
    companies: [...converted.companies, ...joined],
    nextCursor,
    done: page.rows.length < size,
    total,
    isMock: page.isMock,
    excluded: converted.excluded.naturalPerson + converted.excluded.lookalike,
  };
}

const REGISTRY_FIELDS: Record<RegistrySource, string> = { secop: SECOP_FIELDS, rnt: RNT_FIELDS, solidaria: SOLIDARIA_FIELDS };

/** SECOP II / RNT / Supersolidaria: city + sector words, native Socrata paging, read to the end. */
async function fetchRegistryBatch(source: RegistrySource, c: IcpCriteria, cursor: number, deps: SourceDeps, size: number): Promise<FetchedBatch> {
  const rest = isRestOfColombia(c.city);
  const keywords = sectorNameKeywords(c);
  const dataset = REGISTRY_DATASET[source];
  const preset = findCity(c.city);
  const includeNatural = c.includeIndependents === true;
  const where = registryWhere(source, { city: c.city, dane: preset?.dane, except: rest ? PRESETS_CO : undefined, keywords, includeNatural });
  // Supersolidaria has one row per entity and month: grouped by NIT so each entity is read once.
  const grouped = source === "solidaria";
  const page = await deps.socrata.query(dataset, {
    select: REGISTRY_FIELDS[source],
    where,
    ...(grouped ? { group: "nit", order: "nit" } : { order: ":id" }),
    limit: size,
    offset: cursor,
    keepPersonal: includeNatural,
  });
  const converted = registryToSource(source, page.rows, { city: rest ? null : (preset?.city ?? c.city), keywords, includeNatural }, page.isMock);
  let total: number | null = null;
  if (cursor === 0) {
    if (grouped) {
      const r = await deps.socrata.query(dataset, { select: "count(distinct nit) as n", where, limit: 1 });
      total = Number(r.rows[0]?.n ?? 0) || null;
    } else total = (await deps.socrata.count(dataset, where)).count;
  }
  const nextCursor = cursor + page.rows.length;
  return {
    companies: converted.companies,
    nextCursor,
    done: page.rows.length < size,
    total,
    isMock: page.isMock,
    excluded: converted.excluded,
  };
}
