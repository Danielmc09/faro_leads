import { eq, inArray, sql } from "drizzle-orm";
import { appSettings, rneChecks } from "@/db/schema";
import type { AppDb } from "@/db/types";

/**
 * F55 · Registro de Números Excluidos (CRC, Ley 2300 de 2023). Before any commercial email, SMS, app message
 * (WhatsApp) or call to a natural person, the sender must check that the contact is not excluded. The CRC offers
 * individual checks, a bulk CSV check (up to 10.000 values, 3 MB) and an API; the registry updates daily at 2:00 a.m.
 * Trazalo stores each result and only treats a value as clear while its check is recent.
 */
/**
 * F57: the CRC asks to consult "siempre, antes de realizar el envío" because the registry is refreshed every day
 * (ABC del RNE, answer 32), so a check is good for one day.
 */
export const RNE_MAX_AGE_HOURS = 24;
export const RNE_BULK_MAX = 10_000;

export type RneKind = "email" | "phone";
export type RneStatus = "clear" | "excluded" | "pending";

const EMAIL = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/;

/** Email -> lowercase; Colombian phone -> +57XXXXXXXXXX. Null when it is neither. */
export function normalizeRneValue(raw: string): { kind: RneKind; value: string } | null {
  const v = raw.trim().replace(/^["']|["']$/g, "");
  if (EMAIL.test(v)) return { kind: "email", value: v.toLowerCase() };
  let d = v.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("57")) d = d.slice(2);
  if (/^(3\d{9}|60\d{8})$/.test(d)) return { kind: "phone", value: `+57${d}` };
  return null;
}

/** Status of a stored check: clear only when not excluded and checked within `maxAgeHours`. */
export function statusOf(row: { excluded: boolean; checkedAt: Date } | undefined, now: Date, maxAgeHours = RNE_MAX_AGE_HOURS): RneStatus {
  if (!row) return "pending";
  if (row.excluded) return "excluded";
  return now.getTime() - row.checkedAt.getTime() <= maxAgeHours * 3_600_000 ? "clear" : "pending";
}

/** RNE status of each raw value (key = normalized value). Unknown or unparsable values are "pending". */
export async function rneStatuses(db: AppDb, raws: string[], now: Date = new Date()): Promise<Map<string, RneStatus>> {
  const norm = [...new Set(raws.map((r) => normalizeRneValue(r)?.value).filter((v): v is string => !!v))];
  const out = new Map<string, RneStatus>();
  for (let i = 0; i < norm.length; i += 500) {
    const part = norm.slice(i, i + 500);
    const rows = await db.select({ value: rneChecks.value, excluded: rneChecks.excluded, checkedAt: rneChecks.checkedAt }).from(rneChecks).where(inArray(rneChecks.value, part));
    const byValue = new Map(rows.map((r) => [r.value, r]));
    for (const v of part) out.set(v, statusOf(byValue.get(v), now));
  }
  return out;
}

export async function rneStatus(db: AppDb, raw: string, now: Date = new Date()): Promise<RneStatus> {
  const n = normalizeRneValue(raw);
  if (!n) return "pending";
  return (await rneStatuses(db, [n.value], now)).get(n.value) ?? "pending";
}

/**
 * CSV for the CRC bulk check (Manual Consulta Básica y Masiva RNE v2.0): one value per line, no header, no blanks,
 * emails and phones in separate files; phones are 10 digits.
 */
export function rneExportCsv(values: string[], kind: RneKind): string {
  return rneBatchValues(values, kind)
    .map((v) => (kind === "phone" ? v.slice(3) : v))
    .join("\r\n");
}

function rneBatchValues(values: string[], kind: RneKind): string[] {
  const norm = values.map((v) => normalizeRneValue(v)).filter((n): n is { kind: RneKind; value: string } => !!n && n.kind === kind && n.value.length <= 100);
  return [...new Set(norm.map((n) => n.value))].slice(0, RNE_BULK_MAX);
}

const batchKey = (kind: RneKind) => `rne_batch_${kind}`;
interface RneBatch {
  at: string;
  values: string[];
}

/**
 * Starts a consultation: the file for the CRC and, saved with it, the list of values asked about. The CRC answers
 * only with the values that ARE registered, so that list is what tells who is free.
 */
export async function startRneBatch(db: AppDb, kind: RneKind, now: Date = new Date()): Promise<{ csv: string; count: number }> {
  const values = rneBatchValues((await rnePending(db, now)).values, kind);
  const value = { at: now.toISOString(), values } satisfies RneBatch as unknown as Record<string, unknown>;
  await db.insert(appSettings).values({ key: batchKey(kind), value, updatedAt: now }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: now } });
  return { csv: rneExportCsv(values, kind), count: values.length };
}

export interface RneImportResult {
  ok: boolean;
  error?: string;
  /** Header row as read, to adapt the parser if the CRC changes the format. */
  headers?: string[];
  checked: number;
  excluded: number;
}

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const CHANNELS: Record<RneKind, readonly string[]> = { email: ["correo", "aplicaciones"], phone: ["sms", "llamadas", "aplicaciones"] };

/**
 * Reads `resultado_excluidos_<fecha>.csv`. It lists only registered values, with one column per channel where
 * "S" = the person accepts messages and "N" = does not. Any "N" excludes the value (stricter than per channel).
 * Values of the last batch missing from the file are not registered: clear. Anything unexpected rejects the whole
 * file, so a wrong upload never clears anyone. `checkedAt` is the batch's time, never later than the consultation.
 */
export async function importRneResult(db: AppDb, kind: RneKind, text: string, now: Date = new Date()): Promise<RneImportResult> {
  const fail = (error: string, headers?: string[]): RneImportResult => ({ ok: false, error, checked: 0, excluded: 0, ...(headers ? { headers } : {}) });
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, batchKey(kind))).limit(1);
  const batch = row?.value as unknown as RneBatch | undefined;
  if (!batch?.values?.length) return fail("Primero descarga el archivo de consulta: Trazalo necesita saber qué datos se consultaron.");
  const at = new Date(batch.at);
  if (now.getTime() - at.getTime() > RNE_MAX_AGE_HOURS * 3_600_000) return fail("La última descarga tiene más de 24 horas. Descarga un archivo nuevo, consúltalo en la CRC y sube ese resultado.");
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return fail("El archivo está vacío. El resultado de la CRC trae una fila de títulos aunque nadie esté inscrito.");
  const split = (l: string) => l.split(/[;,\t]/).map((c) => c.trim().replace(/^"|"$/g, ""));
  const headers = split(lines[0]!);
  const fh = headers.map(fold);
  const valueCol = kind === "phone" ? fh.findIndex((h) => h.startsWith("telefono") || h.startsWith("numero")) : fh.findIndex((h) => h.startsWith("correo"));
  const cols = CHANNELS[kind].map((c) => fh.findIndex((h, i) => i !== valueCol && h.includes(c)));
  if (valueCol < 0 || cols.some((c) => c < 0)) return fail(`Este archivo no parece el resultado de ${kind === "email" ? "correos" : "teléfonos"} de la CRC.`, headers);
  const asked = new Set(batch.values);
  const excluded = new Map<string, string[]>();
  for (const line of lines.slice(1)) {
    const cells = split(line);
    const n = normalizeRneValue(cells[valueCol] ?? "");
    if (!n || n.kind !== kind || !asked.has(n.value)) return fail("El resultado trae datos que no estaban en tu última descarga. Sube el resultado de ese mismo archivo.", headers);
    const answers = cols.map((c) => fold(cells[c] ?? ""));
    if (answers.some((x) => x !== "s" && x !== "n")) return fail("El resultado trae un valor distinto de S o N; no se guardó nada.", headers);
    const out = cols.filter((_, i) => answers[i] === "n").map((c) => headers[c]!);
    if (out.length) excluded.set(n.value, out);
  }
  const rows = batch.values.map((value) => ({ kind, value, excluded: excluded.has(value), channels: excluded.get(value) ?? [], source: "csv", checkedAt: at }));
  for (let i = 0; i < rows.length; i += 500) {
    await db
      .insert(rneChecks)
      .values(rows.slice(i, i + 500))
      .onConflictDoUpdate({ target: rneChecks.value, set: { excluded: sql`excluded.excluded`, channels: sql`excluded.channels`, source: sql`excluded.source`, checkedAt: sql`excluded.checked_at`, kind: sql`excluded.kind` } });
  }
  return { ok: true, checked: rows.length, excluded: excluded.size };
}

export interface RnePendingSummary {
  /** Values (emails and Colombian phones) of fit, never-contacted natural persons and personal company mobiles. */
  values: string[];
  clear: number;
  excluded: number;
  pending: number;
  pendingEmails: number;
  pendingPhones: number;
}

/**
 * Contacts that need an RNE answer before an automatic message: emails and mobiles of fit independents, and
 * non-generic mobiles of fit companies, whose company was never contacted. Counts include the already checked ones.
 */
export async function rnePending(db: AppDb, now: Date = new Date()): Promise<RnePendingSummary> {
  const rows = (await db.execute(sql`
    select distinct cp.value
    from leads l
    join companies c on c.id = l.company_id
    join contact_points cp on cp.company_id = c.id
    where l.status = 'fit' and not l.is_demo and not c.is_demo
      and (
        (not c.is_legal_entity and cp.type in ('email', 'phone', 'whatsapp'))
        or (c.is_legal_entity and cp.type in ('phone', 'whatsapp') and not cp.is_generic)
      )
      and not exists (
        select 1 from messages m join leads l2 on l2.id = m.lead_id
        where l2.company_id = c.id and m.status not in ('simulated', 'draft')
      )
  `)) as unknown as { value: string }[] | { rows: { value: string }[] };
  const list = (Array.isArray(rows) ? rows : rows.rows).map((r) => r.value);
  const norm = [...new Set(list.map((v) => normalizeRneValue(v)).filter((n): n is { kind: RneKind; value: string } => !!n && (n.kind === "email" || /^\+573/.test(n.value))).map((n) => n.value))];
  const st = await rneStatuses(db, norm, now);
  const pending = norm.filter((v) => st.get(v) === "pending");
  return { values: pending, clear: norm.filter((v) => st.get(v) === "clear").length, excluded: norm.filter((v) => st.get(v) === "excluded").length, pending: pending.length, pendingEmails: pending.filter((v) => v.includes("@")).length, pendingPhones: pending.filter((v) => !v.includes("@")).length };
}
