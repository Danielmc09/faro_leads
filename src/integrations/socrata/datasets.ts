import type { RepsProvider, RuesCompany, SocrataRow } from "./types";

export const RUES_DATASET = "c82u-588k";
export const REPS_DATASET = "c36g-9fc2";

/** CIIU rev. 4 A.C. (Colombia): 8622 = práctica odontológica, 5611 = restaurantes. */
export const CIIU = { dental: "8622", restaurants: "5611" } as const;

/** Escapes a SoQL string literal: control characters dropped, single quotes doubled. */
export const soql = (s: string) => `'${s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/'/g, "''")}'`;

/**
 * Sanitises free text before it is placed inside a SoQL literal (including LIKE patterns): keeps
 * letters, digits, space, dot, dash; drops wildcards, quotes, `;`, backslashes, etc. Uppercases.
 */
export function sanitizeText(s: string, maxLen = 60): string {
  return s
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} .\-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen)
    .toUpperCase();
}

/** Throws unless the value is a 4-digit CIIU code. */
export function assertCiiu(code: string): string {
  if (!/^\d{4}$/.test(code)) throw new Error(`Invalid CIIU code: ${JSON.stringify(code).slice(0, 20)}`);
  return code;
}

/** Throws unless the value looks like a Socrata dataset id (xxxx-xxxx). */
export function assertDatasetId(id: string): string {
  if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/.test(id)) throw new Error("Invalid Socrata dataset id");
  return id;
}

/** SoQL column/function lists ($select/$order) only allow identifiers, commas, parens, `*`, `:`. */
export function assertSoqlColumns(s: string): string {
  if (!/^[A-Za-z0-9_:,()*\s]+$/.test(s)) throw new Error("Invalid SoQL column list");
  return s;
}

/**
 * Accent-insensitive LIKE pattern body: REPS stores "BOGOTÁ, D.C." and SoQL `like` ignores no accents,
 * so vowels become the single-char wildcard `_` (added after sanitising, never from user input).
 */
export const accentInsensitive = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[AEIOU]/gi, "_");

const requireText = (label: string, v: string): string => {
  const clean = sanitizeText(v);
  if (!clean) throw new Error(`${label} is empty after sanitising`);
  return clean;
};

const OTHER_CIIU = ["cod_ciiu_act_econ_sec", "ciiu3", "ciiu4"];
const SELLER_NAMES = ["CONSTRUCTORA", "PROMOTOR", "URBANIZADOR", "INMOBILIARI", "VIVIENDA"];
function sellersClause(mainCode: string, codes: readonly string[]): string {
  const other = (list: readonly string[]) => `(${OTHER_CIIU.map((c) => `${c} in (${list.map(soql).join(",")})`).join(" OR ")})`;
  const named = `(${SELLER_NAMES.map((n) => `upper(razon_social) like ${soql(`%${n}%`)}`).join(" OR ")})`;
  return `((${mainCode} AND (${other(["6810", "6820"])} OR ${named})) OR (cod_ciiu_act_econ_pri='6810' AND ${other(codes)}))`;
}

/**
 * RUES where clause. The dataset has no municipio column: `camara_comercio` (e.g. BOGOTA) is the
 * geographic proxy. Only ACTIVA registrations and no PERSONA NATURAL.
 */
export function ruesWhere(opts: { ciiu: string | readonly string[]; camara: string; exceptCamaras?: readonly string[]; includeNatural?: boolean; /** Builders that sell property: real estate activity too, or a name that says it. */ sellers?: boolean }): string {
  const codes = (Array.isArray(opts.ciiu) ? opts.ciiu : [opts.ciiu]).map(assertCiiu);
  if (!codes.length) throw new Error("At least one CIIU code is required");
  const ciiuClause =
    codes.length === 1 ? `cod_ciiu_act_econ_pri=${soql(codes[0])}` : `cod_ciiu_act_econ_pri in (${codes.map(soql).join(",")})`;
  return [
    opts.sellers ? sellersClause(ciiuClause, codes) : ciiuClause,
    // `exceptCamaras`: the rest of the country, every chamber but those.
    opts.exceptCamaras?.length ? `camara_comercio not in (${opts.exceptCamaras.map(soql).join(",")})` : `camara_comercio=${soql(requireText("camara", opts.camara))}`,
    `estado_matricula='ACTIVA'`,
    // Still "ACTIVA" in the registry, but closing down: never a lead.
    `upper(razon_social) not like '%EN LIQUIDACI%'`,
    // Independents (natural-person merchants) only when the hunt asks for them.
    ...(opts.includeNatural ? [] : [`organizacion_juridica!='PERSONA NATURAL'`]),
  ].join(" AND ");
}

/**
 * First $order term for RUES: companies whose name carries a sector word go first. The reading is capped per city, so
 * the order decides who is left out. Empty without usable words.
 */
export function ruesRank(keywords: readonly string[]): string {
  const likes = keywords
    .map((k) => sanitizeText(k).replace(/[^\p{L}\p{N} ]/gu, " ").trim())
    .filter(Boolean)
    .map((k) => `upper(razon_social) like ${soql(`%${k}%`)}`);
  return likes.length ? `case(${likes.join(" or ")},0,true,1)` : "";
}

export const RUES_FIELDS = "razon_social,nit,cod_ciiu_act_econ_pri,cod_ciiu_act_econ_sec,ciiu3,ciiu4,organizacion_juridica,camara_comercio";

const BUSINESS_WORDS = new Set([
  "SERVICIOS", "SERVICIO", "SALUD", "ODONTO", "ODONTOLOGIA", "ODONTOLOGICA", "CLINICA", "DENTAL", "INVERSIONES", "SISTEMAS", "SYSTEM",
  "COMERCIAL", "RESTAURANTE", "COMIDAS", "GRUPO", "CENTRO", "CONSULTORIO", "IPS", "SAS", "LTDA", "CIA", "Y", "DE", "DEL", "LA", "EL",
  "INTERNACIONAL", "TECNOLOGIA", "CONSTRUCCIONES", "DISTRIBUCIONES", "ASESORIAS", "SOLUCIONES", "IMPORTACIONES", "PRODUCTOS",
]);

/**
 * Heuristic: sole-proprietorship names (E.U. / EMPRESA UNIPERSONAL) that read like a person's name
 * (2-5 alphabetic tokens, no business word). Flagged "possible natural person / to verify" and never
 * counted as contactable.
 */
export function looksLikePersonalName(razonSocial: string): boolean {
  const up = razonSocial
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase();
  if (!/(\bE\.?\s?U\.?(\s|$|-)|EMPRESA UNIPERSONAL)/.test(up)) return false;
  const core = up
    .replace(/-?\s*EN LIQUIDACION.*/, "")
    .replace(/EMPRESA UNIPERSONAL/g, " ")
    .replace(/\bE\.?\s?U\.?(?=\s|$|-)/g, " ")
    .replace(/[^A-Z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (core.length < 2 || core.length > 5) return false;
  return !core.some((t) => BUSINESS_WORDS.has(t));
}

const isNaturalPersonOrg = (org?: string) => !!org && org.trim().toUpperCase() === "PERSONA NATURAL";

export function parseRues(rows: SocrataRow[]): RuesCompany[] {
  return rows
    .filter((r) => r.razon_social?.trim())
    .map((r) => ({
      nit: r.nit?.trim() || undefined,
      razonSocial: r.razon_social!.trim(),
      ciiu: r.cod_ciiu_act_econ_pri,
      ciiuOther: [r.cod_ciiu_act_econ_sec, r.ciiu3, r.ciiu4].filter((x): x is string => !!x),
      organizacionJuridica: r.organizacion_juridica,
      camara: r.camara_comercio,
      isLegalEntity: !!r.organizacion_juridica && !isNaturalPersonOrg(r.organizacion_juridica),
      possibleNaturalPerson: looksLikePersonalName(r.razon_social!),
    }));
}

export const DENTAL_NAME_KEYWORDS = ["ODONT", "DENTAL", "DENTIST", "ORTODON", "ENDODON", "PERIODON", "SONRIS", "SMILE"];

/** Health-plugin presets: REPS has no service column in this dataset, so services map to name keywords. */
export const HEALTH_SERVICE_KEYWORDS = { dental: DENTAL_NAME_KEYWORDS } as const;

/**
 * REPS where clause for legal-entity IPS in a municipio. Independent professionals (`Profesional
 * Independiente`) and non-NIT ids are excluded. Dental is detected by name keywords because REPS
 * lists providers/sites, not services, in this dataset.
 */
export function assertDane(codes: readonly string[]): readonly string[] {
  if (!codes.every((c) => /^\d{5}$/.test(c))) throw new Error("Invalid DANE municipio code");
  return codes;
}

export function repsWhere(opts: { municipio: string; municipioCode?: string; exceptCodes?: readonly string[]; nameKeywords?: readonly string[]; includeIndependents?: boolean }): string {
  // A DANE code (5 digits) is exact; the name LIKE is the fallback for cities without a preset code.
  if (opts.municipioCode !== undefined && !/^\d{5}$/.test(opts.municipioCode)) throw new Error("Invalid DANE municipio code");
  const parts = [
    opts.exceptCodes?.length
      ? `municipiosede not in (${assertDane(opts.exceptCodes).map(soql).join(",")})`
      : opts.municipioCode
      ? `municipiosede=${soql(opts.municipioCode)}`
      : `upper(municipiosededesc) like ${soql(`%${accentInsensitive(requireText("municipio", opts.municipio))}%`)}`,
    ...(opts.includeIndependents
      ? [`(claseprestador like 'Instituciones Prestadoras%' OR claseprestador='Profesional Independiente')`]
      : [`claseprestador like 'Instituciones Prestadoras%'`, `tipoid='NI'`]),
  ];
  if (opts.nameKeywords?.length) {
    const kws = opts.nameKeywords.map((k) => sanitizeText(k)).filter(Boolean);
    const ors = kws.flatMap((k) => [`upper(nombresede) like ${soql(`%${k}%`)}`, `upper(nombreprestador) like ${soql(`%${k}%`)}`]);
    if (ors.length) parts.push(`(${ors.join(" OR ")})`);
  }
  return parts.join(" AND ");
}

/** REPS rows of the given identification numbers (NIT or ID): how a RUES record gets its REPS contact. Digits only. */
export function repsByIdsWhere(ids: readonly string[]): string {
  const clean = [...new Set(ids.map((x) => x.replace(/\D/g, "")).filter((x) => x.length >= 6 && x.length <= 11))];
  if (!clean.length) throw new Error("At least one identification number is required");
  return `numeroidentificacion in (${clean.map(soql).join(",")})`;
}

export const REPS_FIELDS =
  "codigoprestador,nombresede,nombreprestador,numeroidentificacion,tipoid,claseprestador,municipiosededesc,email_sede,t_lefonosede,direcci_nsede";

export function parseReps(rows: SocrataRow[]): RepsProvider[] {
  return rows
    .filter((r) => (r.nombresede ?? r.nombreprestador)?.trim())
    .map((r) => {
      const name = (r.nombresede ?? r.nombreprestador)!.trim();
      return {
        providerCode: r.codigoprestador,
        nit: r.numeroidentificacion?.trim() || undefined,
        name,
        email: r.email_sede?.trim() || undefined,
        phone: r.t_lefonosede?.trim() || undefined,
        address: r.direcci_nsede?.trim() || undefined,
        municipio: r.municipiosededesc?.trim() || undefined,
        claseprestador: r.claseprestador,
        isLegalEntity: r.tipoid === "NI" && r.claseprestador !== "Profesional Independiente",
        possibleNaturalPerson: looksLikePersonalName(name),
      };
    });
}

/** True when a raw row describes a natural person / independent professional (for cache redaction). */
export function isPersonalRow(r: SocrataRow): boolean {
  // SECOP II / RNT / Supersolidaria rows: only company NITs (9 digits starting with 8 or 9) are companies.
  const registryName = r.nombre ?? r.razon_social_establecimiento ?? r.entidad ?? r.nombreentidad;
  if (registryName !== undefined) {
    if (r.tipo_empresa?.toUpperCase().startsWith("PERSONA NATURAL")) return true;
    const d = (r.nit ?? "").replace(/\D/g, "");
    if (!/^[89]\d{8}/.test(d)) return true;
  }
  if (isNaturalPersonOrg(r.organizacion_juridica)) return true;
  if (r.claseprestador === "Profesional Independiente") return true;
  if (r.tipoid && r.tipoid !== "NI") return true;
  const name = r.razon_social ?? r.nombresede ?? r.nombreprestador;
  return !!name && looksLikePersonalName(name);
}
