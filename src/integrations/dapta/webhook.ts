import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { companies, contactPoints, costEntries, events, leads, qualifications } from "@/db/schema";
import type { AppDb } from "@/db/types";
import { suppress } from "@/features/compliance/suppression";
import { adFromRef, findOrCreateAgentLead, isAgentLead } from "@/features/inbound/agent-lead";
import { safeEqual } from "@/lib/app-access";
import type { Env } from "@/lib/env";

const num = z.coerce.number().finite().nonnegative();
const optStr = z.string().trim().min(1).max(500).optional().nullable();

/** Tolerant payload: Flow Studio field names vary, so most fields are optional. */
export const daptaWebhookSchema = z
  .object({
    conversation_id: z.string().trim().min(1).max(200),
    lead_id: z.string().uuid().optional().nullable(),
    slug: optStr,
    phone: optStr,
    email: optStr,
    qualified: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).optional(),
    score: z.coerce.number().min(0).max(100).optional(),
    bant: z.record(z.string(), z.unknown()).optional(),
    budget: z.unknown().optional(),
    authority: z.unknown().optional(),
    need: z.unknown().optional(),
    timeline: z.unknown().optional(),
    summary: z.string().max(4000).optional().nullable(),
    opt_out: z.boolean().optional(),
    /** F37 · Quolix sales agent: product of interest, booked diagnostic call, purchase intent. */
    product: z.string().trim().regex(/^[a-z_]{2,40}$/).optional().nullable(),
    meeting_booked: z.boolean().optional(),
    meeting_at: z.string().trim().max(60).refine((v) => !Number.isNaN(Date.parse(v)), { message: "meeting_at must be a date" }).optional().nullable(),
    wants_to_buy: z.boolean().optional(),
    /** F39 · contacts the agent meets first. */
    ref: z.string().trim().regex(/^[\w-]{3,80}$/).optional().nullable(),
    business_name: z.string().trim().min(2).max(160).optional().nullable(),
    ad_click: z.boolean().optional(),
    ai_replies: num.optional(),
    credits_used: num.optional(),
  })
  .passthrough()
  .refine((p) => p.lead_id || p.slug || p.phone || p.email, { message: "lead_id, slug, phone or email is required" })
  .refine((p) => p.qualified !== undefined || p.score !== undefined || p.opt_out === true || p.meeting_booked === true || p.wants_to_buy === true, { message: "qualified or score is required" });

export type DaptaWebhookPayload = z.infer<typeof daptaWebhookSchema>;

/**
 * Verifies the shared secret. Fail-closed: no secret configured -> reject in every environment.
 * Also accepts `?secret=` because Dapta's native analysis webhook is a bare URL with no custom headers.
 */
export function verifyWebhookSecret(req: Request, env: Record<string, string | undefined> = process.env): boolean {
  const secret = env.DAPTA_WEBHOOK_SECRET;
  if (!secret) return false; // fail-closed in every environment
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  let query: string | null = null;
  try {
    query = new URL(req.url).searchParams.get("secret");
  } catch {
    query = null;
  }
  const given = req.headers.get("x-dapta-secret") ?? bearer ?? query;
  return !!given && safeEqual(given, secret);
}

const normPhone = (p: string) => {
  const d = p.replace(/[^\d+]/g, "");
  return d.startsWith("+") ? d : `+${d}`;
};

async function findLead(db: AppDb, p: DaptaWebhookPayload) {
  if (p.lead_id) {
    const [l] = await db.select().from(leads).where(eq(leads.id, p.lead_id)).limit(1);
    if (l) return l;
  }
  // A diagnostic page reference ("ref. <slug>") points at the lead itself; an ad reference ("meta-<id>") never does.
  for (const slug of [p.slug, p.ref && !adFromRef(p.ref) ? p.ref : null]) {
    if (!slug) continue;
    const [l] = await db.select().from(leads).where(eq(leads.slug, slug)).limit(1);
    if (l) return l;
  }
  const byContact = async (type: "phone" | "email", value: string) => {
    const types = type === "phone" ? (["phone", "whatsapp"] as const) : (["email"] as const);
    const rows = await db
      .select({ lead: leads })
      .from(contactPoints)
      .innerJoin(companies, eq(contactPoints.companyId, companies.id))
      .innerJoin(leads, eq(leads.companyId, companies.id))
      .where(and(inArray(contactPoints.type, [...types]), eq(contactPoints.value, value)))
      .orderBy(desc(leads.createdAt))
      .limit(1);
    return rows[0]?.lead;
  };
  if (p.phone) {
    const l = await byContact("phone", normPhone(p.phone));
    if (l) return l;
  }
  if (p.email) {
    const l = await byContact("email", p.email.trim().toLowerCase());
    if (l) return l;
  }
  return undefined;
}

export type WebhookOutcome =
  | { ok: true; duplicate: boolean; leadId: string | null; qualified: boolean; meetingBooked: boolean; costUsd: number; credits: number; created?: boolean; adsConsent: boolean }
  | { ok: false; status: 404; error: "lead_not_found" };

export type AgentOrigin = "dapta" | "wa_agent";

/**
 * Applies one agent result. Idempotent by `conversation_id`. F44: Trazalo's own WhatsApp agent closes its conversations
 * through here too (`origin: "wa_agent"`), so both agents store the same lead, qualification and events.
 */
export async function processDaptaWebhook(
  db: AppDb,
  payload: DaptaWebhookPayload,
  env: Pick<Env, "DAPTA_CREDIT_USD" | "DAPTA_CREDITS_PER_AI_REPLY">,
  opts: { origin?: AgentOrigin } = {},
): Promise<WebhookOutcome> {
  const origin = opts.origin ?? "dapta";
  const optOut = payload.opt_out === true;
  // An opt-out is honoured even when the contact cannot be matched to a lead (Ley 1581).
  if (optOut) {
    if (payload.phone) await suppress(db, payload.phone, "dapta_opt_out");
    if (payload.email) await suppress(db, payload.email, "dapta_opt_out");
  }
  const lead = await findLead(db, payload);
  if (!lead) {
    if (optOut) return { ok: true, duplicate: false, leadId: null, qualified: false, meetingBooked: false, costUsd: 0, credits: 0, adsConsent: false };
    if (!payload.phone) return { ok: false, status: 404, error: "lead_not_found" };
  }
  // F39: someone the agent met first (ad, mokub.co, word of mouth) becomes a lead instead of being dropped.
  const created = !lead;
  const target =
    lead ??
    (await findOrCreateAgentLead(db, {
      phone: normPhone(payload.phone!),
      email: payload.email,
      businessName: payload.business_name,
      ref: payload.ref,
      adClick: payload.ad_click,
      conversationId: payload.conversation_id,
    }));
  // Agent-created contacts gave no advertising consent: nothing about them goes to Meta's Conversions API.
  const adsConsent = !isAgentLead(target.slug);
  return applyQualification(db, target, payload, env, { created, adsConsent }, origin);
}

async function applyQualification(
  db: AppDb,
  lead: typeof leads.$inferSelect,
  payload: DaptaWebhookPayload,
  env: Pick<Env, "DAPTA_CREDIT_USD" | "DAPTA_CREDITS_PER_AI_REPLY">,
  extra: { created: boolean; adsConsent: boolean },
  origin: AgentOrigin,
): Promise<WebhookOutcome> {
  const optOut = payload.opt_out === true;

  const meetingBooked = !optOut && payload.meeting_booked === true;
  const wantsToBuy = !optOut && payload.wants_to_buy === true;
  // A booked call or a purchase intent is a qualified lead whatever the agent's flag says.
  const qualified = optOut ? false : meetingBooked || wantsToBuy || (payload.qualified ?? (payload.score ?? 0) >= 60);
  const replies = payload.ai_replies ?? 0;
  const usesReplies = replies > 0;
  const credits = usesReplies ? replies * env.DAPTA_CREDITS_PER_AI_REPLY : (payload.credits_used ?? 0);
  const costUsd = Math.round(credits * env.DAPTA_CREDIT_USD * 1e6) / 1e6;
  const bant = { ...(payload.bant ?? {}) } as Record<string, unknown>;
  for (const k of ["budget", "authority", "need", "timeline"] as const) if (payload[k] !== undefined && bant[k] === undefined) bant[k] = payload[k];
  if (payload.product) bant.product = payload.product;
  if (meetingBooked) bant.meeting_at = payload.meeting_at ?? null;
  if (wantsToBuy) bant.wants_to_buy = true;

  return db.transaction(async (tx) => {
    // Serialise concurrent deliveries of the same conversation.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${payload.conversation_id}))`);
    const [dup] = await tx
      .select({ id: qualifications.id })
      .from(qualifications)
      .where(and(eq(qualifications.conversationId, payload.conversation_id), eq(qualifications.origin, origin)))
      .limit(1);
    if (dup) return { ok: true as const, duplicate: true, leadId: lead.id, qualified, meetingBooked, costUsd: 0, credits: 0, ...extra };

    await tx.insert(qualifications).values({
      leadId: lead.id,
      origin,
      qualified,
      score: payload.score !== undefined ? Math.round(payload.score) : null,
      bant,
      summary: payload.summary ?? null,
      conversationId: payload.conversation_id,
      creditsUsed: Math.round(credits),
      isDemo: lead.isDemo,
      isMock: false,
    });
    await tx.insert(events).values([
      { leadId: lead.id, type: "widget_chat", payload: { conversation_id: payload.conversation_id, ai_replies: replies }, isDemo: lead.isDemo },
      {
        leadId: lead.id,
        type: optOut ? "opt_out" : qualified ? "qualified" : "disqualified",
        payload: { conversation_id: payload.conversation_id, score: payload.score ?? null, origin, ...(optOut ? { via: origin === "dapta" ? "dapta_chat" : "wa_agent_chat" } : {}) },
        isDemo: lead.isDemo,
      },
      ...(meetingBooked
        ? [{ leadId: lead.id, type: "meeting_booked" as const, payload: { conversation_id: payload.conversation_id, meeting_at: payload.meeting_at ?? null, product: payload.product ?? null }, isDemo: lead.isDemo }]
        : []),
      ...(wantsToBuy ? [{ leadId: lead.id, type: "purchase_intent" as const, payload: { conversation_id: payload.conversation_id, product: payload.product ?? null }, isDemo: lead.isDemo }] : []),
    ]);
    if (optOut) {
      if (lead.status !== "opted_out") await tx.update(leads).set({ status: "opted_out" }).where(eq(leads.id, lead.id));
    } else if (["found", "fit", "contacted", "responded"].includes(lead.status)) {
      await tx.update(leads).set({ status: qualified ? "qualified" : "disqualified" }).where(eq(leads.id, lead.id));
    }
    if (credits > 0) {
      await tx.insert(costEntries).values({
        leadId: lead.id,
        huntId: lead.huntId,
        sourceChannel: lead.primarySource,
        contactChannel: "dapta_widget",
        category: "dapta",
        quantity: usesReplies ? replies : credits,
        unit: usesReplies ? "ai_reply" : "credit",
        rate: usesReplies ? env.DAPTA_CREDITS_PER_AI_REPLY * env.DAPTA_CREDIT_USD : env.DAPTA_CREDIT_USD,
        usd: costUsd,
        evidence: `dapta conversation ${payload.conversation_id}`,
        isDemo: lead.isDemo,
        isMock: false,
      });
    }
    return { ok: true as const, duplicate: false, leadId: lead.id, qualified, meetingBooked, costUsd, credits, ...extra };
  });
}
