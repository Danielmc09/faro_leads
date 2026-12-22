import { MAX_CITIES, type HuntCity, type IcpCriteria } from "./schema";

export interface SectorMapping {
  sector: string;
  keywords: string[];
  ciiu: string[];
  osmTags: string[];
  placesTypes: string[];
}

/** sector -> CIIU / OSM tags / Google Places types (CIIU codes verified in F02). */
export const SECTOR_MAPPINGS: SectorMapping[] = [
  {
    sector: "dental",
    keywords: ["dental", "odont", "dentist", "dentista"],
    ciiu: ["8622"],
    osmTags: ["amenity=dentist", "healthcare=dentist"],
    placesTypes: ["dentist"],
  },
  {
    sector: "restaurant",
    keywords: ["restaurant", "comida", "gastronom"],
    ciiu: ["5611"],
    osmTags: ["amenity=restaurant"],
    placesTypes: ["restaurant"],
  },
  {
    // 4111 residential and 4112 non-residential buildings (public works, 42xx, left out on purpose).
    sector: "constructora",
    keywords: ["constructor", "construccion"],
    ciiu: ["4111", "4112"],
    osmTags: ["office=construction_company", "craft=builder"],
    placesTypes: ["general_contractor"],
  },
  // Codes below checked against RUES on datos.gov.co (19 Dec 2026).
  {
    sector: "hotel",
    keywords: ["hotel", "hostal"],
    ciiu: ["5511"],
    osmTags: ["tourism=hotel", "tourism=hostel"],
    placesTypes: ["lodging"],
  },
  {
    sector: "inmobiliaria",
    keywords: ["inmobiliari"],
    ciiu: ["6810"],
    osmTags: ["office=estate_agent"],
    placesTypes: ["real_estate_agency"],
  },
  {
    sector: "ferreteria",
    keywords: ["ferreter"],
    ciiu: ["4752"],
    osmTags: ["shop=hardware", "shop=doityourself"],
    placesTypes: ["hardware_store"],
  },
  {
    sector: "abogados",
    keywords: ["abogad"],
    ciiu: ["6910"],
    osmTags: ["office=lawyer"],
    placesTypes: ["lawyer"],
  },
  {
    sector: "contabilidad",
    keywords: ["contabilidad", "contador"],
    ciiu: ["6920"],
    osmTags: ["office=accountant"],
    placesTypes: ["accounting"],
  },
  {
    sector: "veterinaria",
    keywords: ["veterinari"],
    ciiu: ["7500"],
    osmTags: ["amenity=veterinary"],
    placesTypes: ["veterinary_care"],
  },
];

export interface CityInfo {
  city: string;
  /** Display name with accents. */
  label: string;
  country: string;
  bbox: [number, number, number, number];
  language: "es" | "en";
  keywords: string[];
  /** DANE municipio code (Colombia): REPS filters on `municipiosede`. */
  dane?: string;
  /** RUES `camara_comercio` value (RUES has no municipio column). */
  camara?: string;
}

/** DANE codes and chamber names verified against datos.gov.co (REPS `municipiosede`, RUES `camara_comercio`) on 18 Oct 2026; the rest of the capitals on 19 Dec 2026. */
export const CITIES: CityInfo[] = [
  { city: "Bogota", label: "Bogotá", country: "CO", bbox: [4.45, -74.25, 4.84, -73.99], language: "es", keywords: ["bogota"], dane: "11001", camara: "BOGOTA" },
  { city: "Medellin", label: "Medellín", country: "CO", bbox: [6.17, -75.7, 6.37, -75.5], language: "es", keywords: ["medellin"], dane: "05001", camara: "MEDELLIN PARA ANTIOQUIA" },
  { city: "Cali", label: "Cali", country: "CO", bbox: [3.32, -76.6, 3.55, -76.45], language: "es", keywords: ["cali"], dane: "76001", camara: "CALI" },
  { city: "Barranquilla", label: "Barranquilla", country: "CO", bbox: [10.9, -74.9, 11.05, -74.75], language: "es", keywords: ["barranquilla"], dane: "08001", camara: "BARRANQUILLA" },
  { city: "Cartagena", label: "Cartagena", country: "CO", bbox: [10.35, -75.56, 10.47, -75.46], language: "es", keywords: ["cartagena"], dane: "13001", camara: "CARTAGENA" },
  { city: "Bucaramanga", label: "Bucaramanga", country: "CO", bbox: [7.04, -73.20, 7.20, -73.04], language: "es", keywords: ["bucaramanga"], dane: "68001", camara: "BUCARAMANGA" },
  { city: "Cucuta", label: "Cúcuta", country: "CO", bbox: [7.81, -72.58, 7.97, -72.42], language: "es", keywords: ["cucuta"], dane: "54001", camara: "CUCUTA" },
  { city: "Ibague", label: "Ibagué", country: "CO", bbox: [4.36, -75.29, 4.52, -75.13], language: "es", keywords: ["ibague"], dane: "73001", camara: "IBAGUE" },
  { city: "Villavicencio", label: "Villavicencio", country: "CO", bbox: [4.06, -73.71, 4.22, -73.55], language: "es", keywords: ["villavicencio"], dane: "50001", camara: "VILLAVICENCIO" },
  { city: "Santa Marta", label: "Santa Marta", country: "CO", bbox: [11.14, -74.27, 11.30, -74.11], language: "es", keywords: ["santa marta"], dane: "47001", camara: "SANTA MARTA PARA EL MAGDALENA" },
  { city: "Pereira", label: "Pereira", country: "CO", bbox: [4.73, -75.78, 4.89, -75.62], language: "es", keywords: ["pereira"], dane: "66001", camara: "PEREIRA" },
  { city: "Manizales", label: "Manizales", country: "CO", bbox: [4.98, -75.58, 5.14, -75.42], language: "es", keywords: ["manizales"], dane: "17001", camara: "MANIZALES" },
  { city: "Armenia", label: "Armenia", country: "CO", bbox: [4.45, -75.76, 4.61, -75.60], language: "es", keywords: ["armenia"], dane: "63001", camara: "ARMENIA" },
  { city: "Pasto", label: "Pasto", country: "CO", bbox: [1.13, -77.36, 1.29, -77.20], language: "es", keywords: ["pasto"], dane: "52001", camara: "PASTO" },
  { city: "Popayan", label: "Popayán", country: "CO", bbox: [2.37, -76.69, 2.53, -76.53], language: "es", keywords: ["popayan"], dane: "19001", camara: "CAUCA" },
  { city: "Neiva", label: "Neiva", country: "CO", bbox: [2.85, -75.36, 3.01, -75.20], language: "es", keywords: ["neiva"], dane: "41001", camara: "HUILA" },
  { city: "Monteria", label: "Montería", country: "CO", bbox: [8.67, -75.96, 8.83, -75.80], language: "es", keywords: ["monteria"], dane: "23001", camara: "MONTERIA" },
  { city: "Valledupar", label: "Valledupar", country: "CO", bbox: [10.38, -73.33, 10.54, -73.17], language: "es", keywords: ["valledupar"], dane: "20001", camara: "VALLEDUPAR" },
  { city: "Sincelejo", label: "Sincelejo", country: "CO", bbox: [9.22, -75.47, 9.38, -75.31], language: "es", keywords: ["sincelejo"], dane: "70001", camara: "SINCELEJO" },
  { city: "Tunja", label: "Tunja", country: "CO", bbox: [5.46, -73.44, 5.62, -73.28], language: "es", keywords: ["tunja"], dane: "15001", camara: "TUNJA" },
  { city: "Yopal", label: "Yopal", country: "CO", bbox: [5.26, -72.47, 5.42, -72.31], language: "es", keywords: ["yopal"], dane: "85001", camara: "CASANARE" },
  { city: "Riohacha", label: "Riohacha", country: "CO", bbox: [11.46, -72.99, 11.62, -72.83], language: "es", keywords: ["riohacha"], dane: "44001", camara: "LA GUAJIRA" },
  { city: "Barrancabermeja", label: "Barrancabermeja", country: "CO", bbox: [6.98, -73.94, 7.14, -73.78], language: "es", keywords: ["barrancabermeja"], dane: "68081", camara: "BARRANCABERMEJA" },
  { city: "Buenaventura", label: "Buenaventura", country: "CO", bbox: [3.80, -77.11, 3.96, -76.95], language: "es", keywords: ["buenaventura"], dane: "76109", camara: "BUENAVENTURA" },
  { city: "Quibdo", label: "Quibdó", country: "CO", bbox: [5.61, -76.74, 5.77, -76.58], language: "es", keywords: ["quibdo"], dane: "27001", camara: "CHOCÓ" },
  { city: "Florencia", label: "Florencia", country: "CO", bbox: [1.53, -75.69, 1.69, -75.53], language: "es", keywords: ["florencia"], dane: "18001", camara: "FLORENCIA PARA EL CAQUETA" },
  { city: "Miami", label: "Miami", country: "US", bbox: [25.7, -80.32, 25.86, -80.12], language: "en", keywords: ["miami"] },
];

/**
 * Last "city" of a whole-Colombia hunt: every company the registries place outside the preset cities (or with no
 * city at all). The map source skips it: it has no area to search.
 */
export const REST_OF_COLOMBIA = "Resto de Colombia";
export const isRestOfColombia = (name: string | null | undefined): boolean => name === REST_OF_COLOMBIA;
/** A hunt over the whole country, not only over some of its cities. */
export const isWholeCountry = (c: Pick<IcpCriteria, "cities">): boolean => !!c.cities?.some((x) => isRestOfColombia(x.name));

export interface CountryInfo {
  code: string;
  name: string;
  keywords: string[];
  /** Main preset cities, in order. */
  cities: string[];
}

/** "País" expands to its main preset cities. US only has the existing preset (Miami). */
export const COUNTRIES: CountryInfo[] = [
  { code: "CO", name: "Colombia", keywords: ["colombia", "todo el pais", "nivel nacional"], cities: ["Bogota", "Medellin", "Cali", "Barranquilla", "Cartagena", "Bucaramanga", "Cucuta", "Ibague", "Villavicencio", "Santa Marta", "Pereira", "Manizales", "Armenia", "Pasto", "Popayan", "Neiva", "Monteria", "Valledupar", "Sincelejo", "Tunja", "Yopal", "Riohacha", "Barrancabermeja", "Buenaventura", "Quibdo", "Florencia"] },
  { code: "US", name: "Estados Unidos", keywords: ["estados unidos", "united states", "eeuu"], cities: ["Miami"] },
];

function norm(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (k: string) => new RegExp(`(^|[^a-z0-9])${escRe(k)}($|[^a-z0-9])`);
/** Whole-word position of a keyword (so "cali" never matches "calidad"), or -1. */
const wordAt = (t: string, k: string) => {
  const m = wordRe(k).exec(t);
  return m ? m.index + m[1].length : -1;
};

/** Catalogue sector named first in a free text ("ferreterías que venden a constructoras" is about ferreterías). */
export function findSector(text: string): SectorMapping | undefined {
  const t = norm(text);
  const at = (m: SectorMapping) => Math.min(...m.keywords.map((k) => t.indexOf(k)).filter((i) => i >= 0));
  return SECTOR_MAPPINGS.map((m) => ({ m, i: at(m) })).filter((x) => Number.isFinite(x.i)).sort((a, b) => a.i - b.i)[0]?.m;
}

/** Words that say "a business of", not which business. */
const GENERIC_HEAD = new Set("empresa empresas negocio negocios firma firmas compania companias clinica clinicas consultorio consultorios centro centros agencia agencias bufete bufetes oficina oficinas cadena cadenas servicio servicios pyme pymes pequenas medianas grandes de del y la las el los".split(" "));

/**
 * Catalogue sector that a sector name IS, not one it only mentions: "Clínicas dentales" is dental; "Laboratorios
 * dentales", "Software para restaurantes" or "Construcción de vías" are other businesses, described by the model.
 */
export function sectorOf(sector: string): SectorMapping | undefined {
  const words = norm(sector).split(/[^a-z0-9]+/).filter(Boolean);
  const i = words.findIndex((w) => !GENERIC_HEAD.has(w));
  if (i < 0 || ["de", "del", "para"].includes(words[i + 1])) return undefined;
  return SECTOR_MAPPINGS.find((m) => m.keywords.some((k) => words[i].startsWith(k)));
}

export function findCity(text: string): CityInfo | undefined {
  const t = norm(text);
  return CITIES.find((c) => c.keywords.some((k) => wordAt(t, k) >= 0));
}

/** Every preset city named in the text, in the order they appear. */
export function findCities(text: string): CityInfo[] {
  const t = norm(text);
  return CITIES.map((c) => ({ c, at: Math.min(...c.keywords.map((k) => wordAt(t, k)).filter((i) => i >= 0)) }))
    .filter((x) => Number.isFinite(x.at))
    .sort((a, b) => a.at - b.at)
    .map((x) => x.c)
    .slice(0, MAX_CITIES);
}

export function findCountry(text: string): CountryInfo | undefined {
  const t = norm(text).trim();
  return COUNTRIES.find((c) => c.code.toLowerCase() === t || c.keywords.some((k) => wordAt(t, k) >= 0));
}

export const countryInfo = (code: string): CountryInfo | undefined => COUNTRIES.find((c) => c.code === code.toUpperCase());

/** Preset cities of a country, in order. */
export function countryCities(code: string): CityInfo[] {
  return (countryInfo(code)?.cities ?? [])
    .map((n) => CITIES.find((c) => c.city === n))
    .filter((c): c is CityInfo => !!c)
    .slice(0, MAX_CITIES);
}

/** Accented display name of a stored city ("Bogota" -> "Bogotá"); unknown names come back as they are. */
export function cityLabel(name: string): string {
  return CITIES.find((c) => norm(c.city) === norm(name).trim())?.label ?? name;
}

/** RUES names some chambers after their department: "Huila" is Neiva's. */
const cityOfChamber = (name: string) => CITIES.find((c) => c.camara && norm(c.camara) === norm(name).trim());

/** Same city? Preset aliases resolve ("BOGOTA D.C." = "Bogotá"); otherwise accent/case-insensitive equality. */
export function sameCity(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const ca = findCity(a) ?? cityOfChamber(a);
  const cb = findCity(b) ?? cityOfChamber(b);
  if (ca || cb) return ca === cb;
  return norm(a).trim() === norm(b).trim();
}

/** The cities a hunt runs over: `cities` when set, else the single `city`/`bbox` (older hunts). */
export function huntCities(c: Pick<IcpCriteria, "city" | "bbox" | "cities">): HuntCity[] {
  if (c.cities?.length) return c.cities;
  return [{ name: c.city, ...(c.bbox ? { bbox: c.bbox } : {}) }];
}

/**
 * Canonical multi-city criteria: dedupes, caps at MAX_CITIES, fills preset bboxes, keeps `city`/`bbox` = first city.
 * One city drops `cities` (the exact shape hunts had before multi-city).
 */
export function normalizeCities(c: IcpCriteria): IcpCriteria {
  const seen = new Set<string>();
  const list: HuntCity[] = [];
  for (const x of huntCities(c)) {
    const preset = CITIES.find((p) => norm(p.city) === norm(x.name).trim()) ?? findCity(x.name);
    const key = preset?.city ?? norm(x.name).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const bbox = x.bbox ?? preset?.bbox;
    list.push({ name: preset?.city ?? x.name, ...(bbox ? { bbox } : {}) });
    if (list.length === MAX_CITIES) break;
  }
  const first = list[0] ?? { name: c.city, bbox: c.bbox };
  const rest: IcpCriteria = { ...c };
  delete rest.cities;
  delete rest.scope;
  const base: IcpCriteria = { ...rest, city: first.name };
  if (first.bbox) base.bbox = first.bbox;
  else delete base.bbox;
  if (list.length <= 1) return c.scope === "country" ? { ...base, scope: "country" } : base;
  return { ...base, cities: list, scope: c.scope ?? "cities" };
}

/** Criteria restricted to one city of the hunt (what a source query needs). */
export function criteriaForCity(c: IcpCriteria, city: HuntCity): IcpCriteria {
  const out: IcpCriteria = { ...c, city: city.name, bbox: city.bbox };
  delete out.cities;
  if (!city.bbox) delete out.bbox;
  return out;
}

/** Sets the cities of a criteria from presets ("country" when the whole country was asked for). */
export function withCities(c: IcpCriteria, cities: CityInfo[], scope: "cities" | "country" = "cities"): IcpCriteria {
  if (!cities.length) return c;
  const first = cities[0];
  const list: HuntCity[] = cities.map((x) => ({ name: x.city, bbox: x.bbox }));
  if (scope === "country" && first.country === "CO") list.push({ name: REST_OF_COLOMBIA });
  return normalizeCities({ ...c, city: first.city, country: first.country, language: first.language, cities: list, scope });
}

const joinEs = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} y ${xs[xs.length - 1]}`);

/** "Bogotá, Medellín y Cali" (summary line of a new hunt). */
export function areaList(c: Pick<IcpCriteria, "city" | "bbox" | "cities">): string {
  if (isWholeCountry(c)) return "todo Colombia";
  return joinEs(huntCities(c).map((x) => cityLabel(x.name)));
}

/** Compact label for lists and sidebar: "Bogotá", "Bogotá +2" or "Colombia (todo el país)". Takes raw stored criteria. */
export function areaLabel(c: { city?: unknown; cities?: unknown; scope?: unknown; country?: unknown }): string | null {
  const city = typeof c.city === "string" && c.city ? c.city : null;
  const cities = Array.isArray(c.cities) ? (c.cities as unknown[]).filter((x): x is HuntCity => !!x && typeof (x as HuntCity).name === "string") : [];
  if (c.scope === "country" && typeof c.country === "string") {
    const info = countryInfo(c.country);
    if (info && cities.some((x) => isRestOfColombia(x.name))) return `${info.name} (todo el país)`;
    if (info) return cities.length > 1 ? `${info.name} (${cities.length} ciudades)` : info.name;
  }
  if (cities.length > 1) return `${cityLabel(cities[0].name)} +${cities.length - 1}`;
  return city ? cityLabel(city) : null;
}

const SIGNAL_KEYWORDS: Array<{ keywords: string[]; signal: string }> = [
  { keywords: ["agenda", "citas en linea", "reserva"], signal: "agenda en linea" },
  { keywords: ["sitio web", "pagina web", "website"], signal: "sitio web propio" },
  { keywords: ["whatsapp"], signal: "whatsapp" },
];

const EXCLUSION_DEFAULTS: Record<string, string[]> = {
  dental: ["profesional independiente"],
  restaurant: [],
};

export function buildCriteria(sector: SectorMapping, city: CityInfo, text: string): IcpCriteria {
  const t = norm(text);
  return {
    sector: sector.sector,
    ciiu: sector.ciiu,
    osmTags: sector.osmTags,
    placesTypes: sector.placesTypes,
    city: city.city,
    country: city.country,
    bbox: city.bbox,
    signals: SIGNAL_KEYWORDS.filter((s) => s.keywords.some((k) => t.includes(k))).map((s) => s.signal),
    exclusions: EXCLUSION_DEFAULTS[sector.sector] ?? [],
    language: city.language,
  };
}

export interface IcpExample {
  id: string;
  label: string;
  prompt: string;
  criteria: IcpCriteria;
}

function example(id: string, label: string, prompt: string, sector: string, city: string, signals: string[]): IcpExample {
  const criteria = buildCriteria(findSector(sector)!, findCity(city)!, prompt);
  return { id, label, prompt, criteria: { ...criteria, signals } };
}

export const ICP_EXAMPLES: IcpExample[] = [
  example("bogota-dental", "Clinicas dentales en Bogota", "Clinicas dentales en Bogota que tengan sitio web", "dental", "bogota", ["agenda en linea"]),
  example("bogota-restaurantes", "Restaurantes en Bogota", "Restaurantes en Bogota con sitio web propio", "restaurant", "bogota", ["reservas en linea"]),
  example("miami-restaurants", "Restaurants in Miami", "Restaurants in Miami with their own website", "restaurant", "miami", ["online reservations"]),
  // Two very different customers, to show that any sector works.
  example("bogota-constructoras", "Constructoras que venden vivienda", "Constructoras que venden apartamentos y locales comerciales en Bogota", "constructora", "bogota", []),
  {
    id: "medellin-logistica",
    label: "Transporte de carga en Medellín",
    prompt: "Empresas de logistica y transporte de carga en Medellin con sitio web",
    criteria: { ...buildCriteria({ sector: "Transporte de carga y logística", keywords: [], ciiu: ["4923", "5229"], osmTags: ["office=logistics"], placesTypes: [] }, findCity("medellin")!, ""), nameKeywords: ["LOGISTIC", "TRANSPORTE", "CARGA"] },
  },
];

/**
 * Where a free text asks to search: the preset cities it names (in order), or the whole country when it says
 * "Colombia" / "todo el país" without naming a city. Empty when it names nothing known.
 */
export function placesInText(text: string): { cities: CityInfo[]; scope: "cities" | "country" } {
  const named = findCities(text);
  const country = findCountry(text);
  const t = norm(text);
  const wholeCountry = country && (named.length === 0 || wordAt(t, "todo el pais") >= 0 || wordAt(t, "nivel nacional") >= 0);
  if (wholeCountry) return { cities: countryCities(country.code), scope: "country" };
  return { cities: named, scope: "cities" };
}

/**
 * Deterministic parse used by the mock (and as offline fallback): exact example match first,
 * then keyword mapping (several cities or a whole country supported), then an empty "general" ICP.
 */
export function mockIcpCriteria(text: string): IcpCriteria {
  const t = norm(text).replace(/\s+/g, " ").trim();
  const exact = ICP_EXAMPLES.find((e) => norm(e.prompt) === t);
  if (exact) return exact.criteria;
  const sector = findSector(text);
  const places = placesInText(text);
  const city = places.cities[0] ?? CITIES[0];
  const base: IcpCriteria = sector
    ? buildCriteria(sector, city, text)
    : { sector: "general", ciiu: [], osmTags: [], placesTypes: [], city: city.city, country: city.country, bbox: city.bbox, signals: [], exclusions: [], language: city.language };
  return places.cities.length > 1 || places.scope === "country" ? withCities(base, places.cities, places.scope) : base;
}
