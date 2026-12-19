import { and, desc, eq, exists, gte, inArray, isNotNull, lt, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { appSettings, companies, companySources, contactPoints, leads, messages, rneChecks } from "@/db/schema";
import { RNE_MAX_AGE_HOURS } from "@/features/compliance/rne";
import type { AppDb } from "@/db/types";
import { checkSendWindow } from "@/features/compliance/windows";
import { getSendWindow } from "@/features/settings/send-window";
import { bogotaDayStart } from "@/features/whatsapp/send";
import { getEnv, type Env } from "@/lib/env";
import { escapeHtml } from "./email-html";
import { coldEligibility, enqueue, generalLeadEligibility, loadLeadContext, processQueue, type OutreachDeps } from "./service";

/**
 * F25 · Daily email run (Vercel Cron, L–S 9:00 Bogotá): up to `emailsPerDay` first emails to the best-scored leads
 * with an email, never twice to the same company. Off by default; the team turns it on.
 */
const KEY = "daily_outreach";
/** F61 · Share of the daily quota reserved for imported named contacts (Apollo). */
export const IMPORTED_SHARE = 0.4;

export const dailyOutreachInput = z.object({
  enabled: z.boolean(),
  emailsPerDay: z.number().int().min(1).max(100),
  /** null = every real hunt. */
  huntIds: z.array(z.uuid()).max(50).nullable().default(null),
});
export type DailyOutreachSetting = z.infer<typeof dailyOutreachInput>;

export interface DailyRunSummary {
  at: string;
  trigger: "cron" | "manual";
  skipped?: "disabled" | "outside_window" | "quota_reached" | "no_candidates";
  enqueued: number;
  sent: number;
  simulated: number;
  blocked: number;
  failed: number;
  sentToday: number;
  note?: string;
  /** F54 · How many of today's emails are the general services email. */
  general?: number;
  /** F48 · Candidates skipped before writing, by reason (sector_sin_oferta, sin_hallazgo, …). */
  skippedByReason?: Record<string, number>;
  /** F55: independents included (their email passed the RNE check). */
  independents?: number;
  /** F56 · Emails sent with the general template because the AI failed. */
  aiFallback?: number;
  /** F61 · Emails to imported named contacts (Apollo, US). */
  imported?: number;
  /** F56 · Last error of the run (AI or unexpected), shown in the panel and emailed to the team. */
  lastError?: string;
}

export interface StoredDailyOutreach {
  setting: DailyOutreachSetting;
  lastRun: DailyRunSummary | null;
}

const DEFAULT: DailyOutreachSetting = { enabled: false, emailsPerDay: 30, huntIds: null };

export async function getDailyOutreach(db: AppDb): Promise<StoredDailyOutreach> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY)).limit(1);
  const value = (row?.value ?? {}) as Record<string, unknown>;
  const parsed = dailyOutreachInput.safeParse(value.setting ?? value);
  return { setting: parsed.success ? parsed.data : DEFAULT, lastRun: (value.lastRun as DailyRunSummary | undefined) ?? null };
}

async function store(db: AppDb, v: StoredDailyOutreach): Promise<void> {
  const now = new Date();
  const value = { setting: v.setting, lastRun: v.lastRun } as unknown as Record<string, unknown>;
  await db.insert(appSettings).values({ key: KEY, value, updatedAt: now }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: now } });
}

export async function saveDailyOutreach(db: AppDb, input: unknown): Promise<DailyOutreachSetting> {
  const setting = dailyOutreachInput.parse(input);
  const cur = await getDailyOutreach(db);
  await store(db, { ...cur, setting });
  return setting;
}

/** Emails of today's batch (queued, in flight, sent or simulated), Bogotá day. */
export async function emailsToday(db: AppDb, now: Date): Promise<number> {
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.contactChannel, "email"), inArray(messages.status, ["queued", "sending", "sent", "delivered", "simulated"]), gte(messages.createdAt, bogotaDayStart(now)), lt(messages.createdAt, new Date(bogotaDayStart(now).getTime() + 86_400_000))));
  return rows.length;
}

/**
 * Best-scored leads with an email whose company never got a message. F41: natural persons and personal mailboxes
 * count too; on equal score, legal entities with a generic mailbox go first.
 */
export async function dailyCandidates(db: AppDb, setting: DailyOutreachSetting, limit: number, opts: { requireSite?: boolean; source?: "apollo" } = {}): Promise<string[]> {
  // F48: cold email only to a legal entity's generic mailbox, with a website to review or a Google Maps listing.
  // F56: the general email (requireSite: false) goes to every company with an email, fit first, then found.
  const placesChecked = exists(db.select({ id: companySources.id }).from(companySources).where(and(eq(companySources.companyId, companies.id), eq(companySources.sourceChannel, "google_places"), sql`${companySources.raw} ? 'place_id'`)));
  const open = opts.requireSite === false;
  const conds = [inArray(leads.status, open ? ["fit", "found"] : ["fit"]), eq(leads.isDemo, false), eq(companies.isDemo, false), eq(companies.isLegalEntity, true)];
  if (!open) conds.push(eq(contactPoints.isGeneric, true), or(isNotNull(companies.website), placesChecked)!);
  if (setting.huntIds?.length) conds.push(inArray(leads.huntId, setting.huntIds));
  if (opts.source) conds.push(eq(leads.primarySource, opts.source));
  const touched = db
    .select({ companyId: leads.companyId })
    .from(messages)
    .innerJoin(leads, eq(leads.id, messages.leadId))
    // F56: companies blocked only by the removed "legal_unverified" rule are tried again.
    .where(and(notInArray(messages.status, ["simulated", "draft"]), sql`not (${messages.status} = 'blocked' and coalesce(${messages.blockedByRule}, '') = 'legal_unverified')`));
  const rows = await db
    .select({ leadId: leads.id, companyId: companies.id, email: contactPoints.value })
    .from(leads)
    .innerJoin(companies, eq(companies.id, leads.companyId))
    .innerJoin(contactPoints, and(eq(contactPoints.companyId, companies.id), eq(contactPoints.type, "email")))
    .where(and(...conds, notInArray(companies.id, touched)))
    .orderBy(sql`(${leads.status} = 'fit') desc`, desc(leads.fitScore), desc(companies.isLegalEntity), desc(contactPoints.isGeneric), leads.createdAt)
    .limit(limit * 4);
  const out: string[] = [];
  const seen = new Set<string>();
  // F58: one company per address in the same run (the batch runs in parallel, before any message exists).
  const mails = new Set<string>();
  for (const r of rows) {
    const mail = r.email.trim().toLowerCase();
    if (seen.has(r.companyId) || mails.has(mail)) continue;
    seen.add(r.companyId);
    mails.add(mail);
    out.push(r.leadId);
    if (out.length >= limit) break;
  }
  return out;
}

/** F55 · Fit independents with an email whose RNE check is recent and clear, never contacted. */
export async function independentCandidates(db: AppDb, setting: DailyOutreachSetting, limit: number, now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - RNE_MAX_AGE_HOURS * 3_600_000);
  const conds = [eq(leads.status, "fit"), eq(leads.isDemo, false), eq(companies.isDemo, false), eq(companies.isLegalEntity, false)];
  if (setting.huntIds?.length) conds.push(inArray(leads.huntId, setting.huntIds));
  const touched = db
    .select({ companyId: leads.companyId })
    .from(messages)
    .innerJoin(leads, eq(leads.id, messages.leadId))
    .where(notInArray(messages.status, ["simulated", "draft"]));
  const rows = await db
    .select({ leadId: leads.id, companyId: companies.id })
    .from(leads)
    .innerJoin(companies, eq(companies.id, leads.companyId))
    .innerJoin(contactPoints, and(eq(contactPoints.companyId, companies.id), eq(contactPoints.type, "email")))
    .innerJoin(rneChecks, and(eq(rneChecks.value, sql`lower(${contactPoints.value})`), eq(rneChecks.excluded, false), gte(rneChecks.checkedAt, since)))
    .where(and(...conds, notInArray(companies.id, touched)))
    .orderBy(desc(leads.fitScore), leads.createdAt)
    .limit(limit * 4);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.companyId)) continue;
    seen.add(r.companyId);
    out.push(r.leadId);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * F56 · Emails the team when an automatic run failed or stopped finding companies. One "no candidates" notice until it
 * changes; errors are told every run. Never throws: an alert must not break the run.
 */
async function alertTeam(deps: OutreachDeps, env: Env, s: DailyRunSummary, prev: DailyRunSummary | null): Promise<void> {
  const to = env.OWNER_EMAIL ?? env.EMAIL_REPLY_TO;
  if (s.trigger !== "cron" || env.SEND_ENABLED !== true || !to || !env.EMAIL_FROM) return;
  const empty = s.skipped === "no_candidates" && prev?.skipped !== "no_candidates";
  if (!empty && !s.lastError) return;
  const what = empty ? "No quedan empresas con correo por contactar: hace falta correr búsquedas nuevas." : `${s.sent} enviados, ${s.aiFallback ?? 0} con plantilla porque la IA falló, ${s.failed} con error. Último error: ${s.lastError}`;
  const text = `Envío diario de Trazalo\n\n${what}\n\nDetalle: ${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}/app/settings/envio`;
  try {
    await deps.email.send({ to, from: env.EMAIL_FROM, subject: empty ? "[Trazalo] Se acabaron las empresas por contactar" : "[Trazalo] El envío diario tuvo errores", text, html: textToAlertHtml(text), idempotencyKey: `faro-daily-${s.at}` });
  } catch (e) {
    console.warn("[daily] alert failed", e instanceof Error ? e.message : e);
  }
}

const textToAlertHtml = (t: string) => `<div lang="es" style="font-family:Arial,Helvetica,sans-serif;font-size:14px;white-space:pre-line">${escapeHtml(t)}</div>`;

export async function runDailyOutreach(
  db: AppDb,
  deps: OutreachDeps,
  opts: { now?: Date; trigger?: "cron" | "manual"; concurrency?: number } = {},
): Promise<DailyRunSummary> {
  const now = opts.now ?? new Date();
  const env = deps.env ?? getEnv();
  const stored = await getDailyOutreach(db);
  const { setting } = stored;
  const summary: DailyRunSummary = { at: now.toISOString(), trigger: opts.trigger ?? "cron", enqueued: 0, sent: 0, simulated: 0, blocked: 0, failed: 0, sentToday: await emailsToday(db, now) };
  const finish = async (s: DailyRunSummary) => {
    await store(db, { setting, lastRun: s });
    await alertTeam(deps, env, s, stored.lastRun);
    return s;
  };
  if (!setting.enabled && summary.trigger === "cron") return finish({ ...summary, skipped: "disabled" });
  const win = checkSendWindow(now, "CO", (await getSendWindow(db)).setting);
  if (!win.allowed) return finish({ ...summary, skipped: "outside_window", note: win.reason });
  const remaining = setting.emailsPerDay - summary.sentToday;
  if (remaining <= 0) return finish({ ...summary, skipped: "quota_reached" });
  const candidates: string[] = [];
  const skippedByReason: Record<string, number> = {};
  // F61: imported named contacts (Apollo, US) get a share of the quota first; otherwise the many finding emails always
  // fill the day and they would never be reached.
  const share = Math.min(remaining, Math.ceil(setting.emailsPerDay * IMPORTED_SHARE));
  for (const leadId of await dailyCandidates(db, setting, share * 3, { requireSite: false, source: "apollo" })) {
    if (candidates.length >= share) break;
    const ctx = await loadLeadContext(db, leadId);
    if (coldEligibility(ctx, now).ok || generalLeadEligibility(ctx).ok) {
      candidates.push(leadId);
      summary.imported = (summary.imported ?? 0) + 1;
    }
  }
  // F48: look further than the quota and keep only leads with a sector offer and a real finding.
  const pool = await dailyCandidates(db, setting, Math.min(remaining * 10, 1000));
  for (const leadId of pool) {
    if (candidates.length >= remaining) break;
    if (candidates.includes(leadId)) continue;
    const elig = coldEligibility(await loadLeadContext(db, leadId), now);
    if (elig.ok) candidates.push(leadId);
    else skippedByReason[elig.reason] = (skippedByReason[elig.reason] ?? 0) + 1;
  }
  // F54: fill the rest of the quota with the general services email (no finding), after the finding emails.
  if (candidates.length < remaining) {
    const general = await dailyCandidates(db, setting, Math.min((remaining - candidates.length) * 10, 1000), { requireSite: false });
    for (const leadId of general) {
      if (candidates.length >= remaining) break;
      if (candidates.includes(leadId)) continue;
      const ctx = await loadLeadContext(db, leadId);
      if (coldEligibility(ctx, now).ok) continue; // already considered above
      if (generalLeadEligibility(ctx).ok) {
        candidates.push(leadId);
        summary.general = (summary.general ?? 0) + 1;
      }
    }
  }
  // F55: then independents (natural persons) whose email passed the CRC RNE check in the last 24 hours.
  if (candidates.length < remaining) {
    for (const leadId of await independentCandidates(db, setting, remaining - candidates.length, now)) {
      if (candidates.length >= remaining) break;
      if (candidates.includes(leadId)) continue;
      if (generalLeadEligibility(await loadLeadContext(db, leadId), { rneClearEmail: true }).ok) {
        candidates.push(leadId);
        summary.independents = (summary.independents ?? 0) + 1;
      }
    }
  }
  if (Object.keys(skippedByReason).length) summary.skippedByReason = skippedByReason;
  if (!candidates.length) return finish({ ...summary, skipped: "no_candidates" });

  // Generate + enqueue a few at a time (each one is an AI call); stop once the quota is queued.
  const size = Math.max(1, opts.concurrency ?? 4);
  let queued = 0;
  for (let i = 0; i < candidates.length && queued < remaining; i += size) {
    const batch = candidates.slice(i, i + Math.min(size, remaining - queued));
    const results = await Promise.all(
      batch.map((leadId) => enqueue(db, { leadId, channel: "email", templateOnAiError: true }, deps, now).catch((e: unknown) => ({ status: "error" as const, error: e instanceof Error ? e.message : String(e) }))),
    );
    for (const r of results) {
      if (r.status === "queued") {
        queued++;
        if (r.aiError) {
          summary.aiFallback = (summary.aiFallback ?? 0) + 1;
          summary.lastError = r.aiError;
        }
      } else if (r.status === "error") {
        // F56: an exception is an error, never a compliance block.
        summary.failed++;
        summary.lastError = r.error.slice(0, 200);
      } else summary.blocked++;
    }
  }
  summary.enqueued = queued;
  const q = await processQueue(db, deps, { now, limit: queued });
  summary.sent = q.sent;
  summary.simulated = q.simulated;
  summary.failed += q.failed;
  if (q.failed) summary.lastError = q.items.find((x) => x.outcome === "failed")?.detail?.slice(0, 200) ?? "El proveedor de correo rechazó el envío.";
  summary.blocked += q.blocked;
  summary.sentToday = await emailsToday(db, now);
  if (env.SEND_ENABLED !== true) summary.note = "SEND_ENABLED=false: los correos se simularon, no salió nada.";
  return finish(summary);
}
