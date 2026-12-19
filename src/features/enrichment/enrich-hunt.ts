import { and, asc, eq, inArray, isNotNull, notExists, notLike, sql } from "drizzle-orm";
import { apiCalls, companies, companySources, contactPoints, hunts, icpProfiles, leads } from "@/db/schema";
import type { AppDb } from "@/db/types";
import { SHARED_DOMAINS as COMPLIANCE_SHARED } from "@/features/compliance/optout";
import { domainOf, SHARED_DOMAINS as DEDUPE_SHARED } from "@/features/dedupe/normalize";
import { IcpCriteria } from "@/features/icp/schema";
import { scoreLeadsDeterministic } from "@/features/hunts/service";
import { ApifyError, assertScrapableUrl, BlockedUrlError, type ApifyAdapter } from "@/integrations/apify";
import { WebSearchError, type WebSearchAdapter } from "@/integrations/web-search";
import type { WebsiteFetchAdapter } from "@/integrations/website-fetch";
import { FREE_MAIL_DOMAINS } from "@/features/compliance/email";
import { guessWebsite, searchCompany } from "./free-discover";
import { monthlyCap, searchQuota } from "./search-quota";
import { pickCompanyWebsite, websiteQuery } from "./discover";
import { apifyContacts, enrichCompany, EnrichInputError, recordApifyCost, US_HINT } from "./enrich";

/** Free mailbox providers and platforms: a generic address there says nothing about the company's own site. */
const FREE_MAIL = FREE_MAIL_DOMAINS;
export const NON_COMPANY_DOMAINS: readonly string[] = [...new Set([...DEDUPE_SHARED, ...COMPLIANCE_SHARED, ...FREE_MAIL])];

export const ENRICH_FRESH_MS = 24 * 3600 * 1000;
export const APIFY_BATCH_SIZE = 25;
export const DIRECT_CONCURRENCY = 4;
/** Website discovery (web search) per call and per hunt: the best-scored companies without a site or company email. */
export const DISCOVER_BATCH = 5;
export const DISCOVER_RUNS = 4; // Apify free plan: max 5 concurrent runs (one left for the contact scraper)
export const DISCOVER_MAX = 1000;
/** Free discovery (domain guess + free search API) per call: keeps every call well under the 60 s limit. */
export const FREE_DISCOVER_BATCH = 12;
/** Companies completed at the same time (almost all the time is spent waiting for slow sites). */
const FREE_DISCOVER_CONCURRENCY = 6;

/** Own domain deducible from a generic company mailbox (`info@clinica.co` -> `clinica.co`); undefined for free/shared hosts. */
export function deduceWebsite(emails: readonly string[]): string | undefined {
  for (const e of emails) {
    const host = e.split("@")[1];
    const d = host ? domainOf(host, NON_COMPANY_DOMAINS) : undefined;
    if (d) return `https://${d}`;
  }
  return undefined;
}

export interface EnrichHuntOptions {
  useApify?: boolean;
  /** Max candidate leads looked at in this call (default 25). */
  limit?: number;
  concurrency?: number;
  /** Offset into the stable candidate list (the endpoint's cursor). */
  cursor?: number;
  /** Stop starting new fetches after this many ms (the Apify run only starts if enough time is left). */
  budgetMs?: number;
  fetch: WebsiteFetchAdapter;
  apify?: ApifyAdapter;
  /** Free search API (Brave / Google Programmable Search); null = only the free domain guess. */
  search?: WebSearchAdapter | null;
  /** Max search API calls per calendar month (UTC), counted from api_calls. Never exceeded, so the free credit is never passed. */
  searchMonthlyLimit?: number;
  /** F54 · CLI only: allow budgetMs above the serverless 45 s cap. */
  longRun?: boolean;
  /** F54 · Skip the free discovery batch (the CLI uses it once its discovery budget is spent). */
  skipFreeDiscovery?: boolean;
  /** Wait before the single retry of a web search that failed for a passing reason (429, 5xx, timeout). */
  retryMs?: number;
  /** DNS check for guessed domains (tests inject it). */
  resolve?: (host: string) => Promise<boolean>;
  now?: () => number;
}

export interface EnrichHuntSummary {
  revisados: number;
  enriquecidos: number;
  conAgenda: number;
  conWhatsapp: number;
  contactosNuevos: number;
  costoApifyUsd: number;
  promovidosAFit: number;
  /** Extras for the paging client. */
  omitidosRecientes: number;
  dominiosDeducidos: number;
  /** Website discovery: companies searched and own sites found in this call; `discovering` keeps the client looping. */
  sitiosBuscados: number;
  sitiosEncontrados: number;
  /** Company social pages (Instagram, Facebook, LinkedIn, TikTok) found by the free search in this call. */
  redesEncontradas?: number;
  discovering: boolean;
  cursor: number;
  nextCursor: number;
  total: number;
  done: boolean;
  notas: string[];
}

async function pool<T>(items: readonly T[], concurrency: number, shouldStop: () => boolean, fn: (item: T) => Promise<void>): Promise<number> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !shouldStop()) {
      const item = items[next++]!;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return next; // items are pulled in order, so the processed ones are a prefix
}

const hostKey = (url: string) => domainOf(url, []) ?? url.toLowerCase();

/**
 * Enriches the websites of a hunt's non-demo leads: direct fetch (concurrency 4) and, with `useApify`, one Apify run per
 * batch of up to 25 URLs to complete contacts. Re-scores the touched leads so new site/contacts can promote them to `fit`.
 */
export async function enrichHunt(db: AppDb, huntId: string, opts: EnrichHuntOptions): Promise<EnrichHuntSummary> {
  const now = opts.now ?? Date.now;
  const started = now();
  const limit = Math.max(1, Math.min(opts.limit ?? 25, 200));
  const cursor = Math.max(0, opts.cursor ?? 0);
  const [row] = await db
    .select({ icp: icpProfiles, progress: hunts.progress })
    .from(hunts)
    .innerJoin(icpProfiles, eq(icpProfiles.id, hunts.icpProfileId))
    .where(eq(hunts.id, huntId));
  if (!row) throw new EnrichInputError("Búsqueda no encontrada", 404);
  const criteria = IcpCriteria.safeParse(row.icp.criteria);

  const leadRows = await db
    .select({ leadId: leads.id, companyId: companies.id, name: companies.name, website: companies.website, address: companies.address, city: companies.city, fitScore: leads.fitScore, isLegal: companies.isLegalEntity })
    .from(leads)
    .innerJoin(companies, eq(companies.id, leads.companyId))
    .where(and(eq(leads.huntId, huntId), eq(leads.isDemo, false), eq(companies.isDemo, false)))
    .orderBy(asc(leads.id));
  const companyIds = [...new Set(leadRows.map((l) => l.companyId))];
  const emailRows = companyIds.length
    ? await db.select({ companyId: contactPoints.companyId, value: contactPoints.value }).from(contactPoints).where(and(inArray(contactPoints.companyId, companyIds), eq(contactPoints.type, "email"), eq(contactPoints.isGeneric, true)))
    : [];
  const emailsBy = new Map<string, string[]>();
  for (const e of emailRows) emailsBy.set(e.companyId, [...(emailsBy.get(e.companyId) ?? []), e.value]);

  // Free discovery first (F22, no cost): guess the own domain, then (with a free search API) the own site and the
  // company's social pages. Companies without a site or a company mailbox, best scores first, FREE_DISCOVER_BATCH per call.
  const passNotes: string[] = [];
  if (cursor === 0 && !opts.skipFreeDiscovery) {
    const quota = opts.search ? await searchQuota(db, opts.searchMonthlyLimit, started) : 0;
    const search = quota > 0 ? opts.search : null;
    if (opts.search && !search) passNotes.push(capNote(opts.searchMonthlyLimit));
    const progress = (row.progress ?? {}) as Record<string, unknown> & { websiteSearch?: { searched?: string[]; free?: string[]; web?: string[] } };
    // With a search key, only the companies already looked up with one are done: a hunt enriched before the key is completed.
    const freeDone = new Set((search ? progress.websiteSearch?.web : progress.websiteSearch?.free) ?? []);
    // With a key, the monthly quota is the limit; without one, DISCOVER_MAX guesses are enough.
    if (search || freeDone.size < DISCOVER_MAX) {
      const pending = [...leadRows]
        .filter((l) => (l.isLegal || (criteria.success && criteria.data.includeIndependents === true)) && !l.website && !(emailsBy.get(l.companyId)?.length) && !freeDone.has(l.companyId))
        .sort((a, b) => (b.fitScore ?? 0) - (a.fitScore ?? 0))
        .filter((l, i, arr) => arr.findIndex((x) => x.companyId === l.companyId) === i)
        .slice(0, FREE_DISCOVER_BATCH);
      if (pending.length) {
        const found = await freeDiscovery(db, huntId, progress, pending, row.icp, criteria, { ...opts, search }, quota, started, now);
        // Nothing done means the search provider is down: go on and read the sites already known.
        if (found.discovering) return found;
        passNotes.push(...found.notas);
      }
    }
  }

  // Website discovery first (real Apify only): companies with neither a site nor a company mailbox get a web search, best
  // scores first, DISCOVER_BATCH per call up to DISCOVER_MAX per hunt. A found site is kept only if its domain carries a word
  // of the company name; the regular enrichment below then reads it.
  if (opts.useApify && !opts.search && opts.apify?.findWebsites && !opts.apify.isMock && cursor === 0) {
    const progress = (row.progress ?? {}) as Record<string, unknown> & { websiteSearch?: { searched?: string[] } };
    const searched = new Set(progress.websiteSearch?.searched ?? []);
    if (searched.size < DISCOVER_MAX) {
      const pending = [...leadRows]
        .filter((l) => (l.isLegal || (criteria.success && criteria.data.includeIndependents === true)) && !l.website && !(emailsBy.get(l.companyId)?.length) && !searched.has(l.companyId))
        .sort((a, b) => (b.fitScore ?? 0) - (a.fitScore ?? 0))
        .filter((l, i, arr) => arr.findIndex((x) => x.companyId === l.companyId) === i)
        .slice(0, Math.min(DISCOVER_BATCH * DISCOVER_RUNS, DISCOVER_MAX - searched.size));
      if (pending.length) {
        const base: EnrichHuntSummary = { revisados: 0, enriquecidos: 0, conAgenda: 0, conWhatsapp: 0, contactosNuevos: 0, costoApifyUsd: 0, promovidosAFit: 0, omitidosRecientes: 0, dominiosDeducidos: 0, sitiosBuscados: pending.length, sitiosEncontrados: 0, discovering: true, cursor: 0, nextCursor: 0, total: 0, done: false, notas: [] };
        const budget = opts.budgetMs ?? 50_000;
        const findWebsites = opts.apify.findWebsites.bind(opts.apify);
        const waitSecs = Math.max(10, Math.min(35, Math.floor(budget / 1000) - 15)); // stays well under the 60 s function limit
        // DISCOVER_RUNS actor runs in parallel (DISCOVER_BATCH companies each): one call searches up to 60 companies.
        const chunks: (typeof pending)[] = [];
        for (let i = 0; i < pending.length; i += DISCOVER_BATCH) chunks.push(pending.slice(i, i + DISCOVER_BATCH));
        const searchedNow: string[] = [];
        const settled = await Promise.allSettled(chunks.map((chunk) => findWebsites(chunk.map((l) => ({ key: l.companyId, q: websiteQuery(l.name, l.city) })), { waitSecs })));
        for (let i = 0; i < chunks.length; i++) {
          const chunk = chunks[i]!;
          const r = settled[i]!;
          if (r.status === "fulfilled") {
            const res = r.value;
            // Only companies the run actually answered count as searched; the rest are retried on the next call.
            const answered = new Set(res.results.map((x) => x.key));
            searchedNow.push(...chunk.filter((l) => answered.has(l.companyId)).map((l) => l.companyId));
            await db.insert(apiCalls).values({ service: "apify", endpoint: "google-search", status: 200, latencyMs: res.latencyMs, error: null, costUsd: 0, isMock: res.isMock });
            const share = res.usageTotalUsd / chunk.length;
            const evidence = `Apify ${res.runId ?? "run"} búsqueda de sitio web · usageTotalUsd ${res.usageTotalUsd.toFixed(6)} · ${chunk.length} empresas`;
            for (const l of chunk) await recordApifyCost(db, l.companyId, share, evidence, { isMock: false, isDemo: false });
            base.costoApifyUsd += res.usageTotalUsd;
            const byKey = new Map(res.results.map((x) => [x.key, x.urls]));
            for (const l of chunk) {
              const site = pickCompanyWebsite(l.name, byKey.get(l.companyId) ?? []);
              if (!site) continue;
              await db.update(companies).set({ website: site }).where(eq(companies.id, l.companyId));
              base.sitiosEncontrados++;
            }
          } else {
            const e = r.reason;
            if (e instanceof ApifyError && e.usageTotalUsd) {
              const share = e.usageTotalUsd / chunk.length;
              for (const l of chunk) await recordApifyCost(db, l.companyId, share, `Apify ${e.runId ?? "run"} búsqueda fallida · usageTotalUsd ${e.usageTotalUsd.toFixed(6)}`, { isMock: false, isDemo: false });
              base.costoApifyUsd += e.usageTotalUsd;
            }
            await db.insert(apiCalls).values({ service: "apify", endpoint: "google-search", status: null, latencyMs: 0, error: e instanceof Error ? e.message : "error", costUsd: 0, isMock: false });
            base.notas.push(`Búsqueda de sitios falló: ${e instanceof Error ? e.message : "error"}`);
          }
        }
        base.costoApifyUsd = Math.round(base.costoApifyUsd * 1e6) / 1e6;
        // Remember only who was really searched (found or not); a failed run is retried on a later call.
        if (searchedNow.length) {
          const next = { ...progress, websiteSearch: { ...(progress.websiteSearch ?? {}), searched: [...searched, ...searchedNow] } };
          await db.update(hunts).set({ progress: next }).where(eq(hunts.id, huntId));
        } else {
          // Every run failed (no Apify credit, 402/403, aborted): end this pass so the client does not loop forever.
          base.discovering = false;
          base.done = true;
          base.notas.push("Apify no respondió (¿sin créditos?): no se buscaron sitios. Vuelve a intentarlo más tarde.");
          return base;
        }
        return base;
      }
    }
  }

  // Candidates: have a website or a deducible own domain. One entry per company (a company could be in the hunt once).
  const seen = new Set<string>();
  const candidates: Array<{ leadId: string; companyId: string; website: string | null; deduced: string | null }> = [];
  for (const l of leadRows) {
    if (seen.has(l.companyId)) continue;
    const deduced = l.website ? null : (deduceWebsite(emailsBy.get(l.companyId) ?? []) ?? null);
    if (!l.website && !deduced) continue;
    seen.add(l.companyId);
    candidates.push({ leadId: l.leadId, companyId: l.companyId, website: l.website, deduced });
  }

  const total = candidates.length;
  const slice = candidates.slice(cursor, cursor + limit);
  const srcRows = slice.length
    ? await db.select({ companyId: companySources.companyId, fetchedAt: companySources.fetchedAt, isMock: companySources.isMock }).from(companySources).where(and(inArray(companySources.companyId, slice.map((c) => c.companyId)), eq(companySources.sourceChannel, "website"), /* found by the web discovery, not read yet */ notLike(companySources.externalId, "web:%")))
    : [];
  const fresh = new Set(srcRows.filter((s) => !s.isMock && started - s.fetchedAt.getTime() < ENRICH_FRESH_MS).map((s) => s.companyId));
  const todo = slice.filter((c) => !fresh.has(c.companyId));

  const out: EnrichHuntSummary = { revisados: 0, enriquecidos: 0, conAgenda: 0, conWhatsapp: 0, contactosNuevos: 0, costoApifyUsd: 0, promovidosAFit: 0, omitidosRecientes: slice.length - todo.length, dominiosDeducidos: 0, sitiosBuscados: 0, sitiosEncontrados: 0, discovering: false, cursor, nextCursor: cursor, total, done: false, notas: passNotes };

  const budget = opts.budgetMs ?? Number.POSITIVE_INFINITY;
  // With Apify, keep ~half of the budget for the run itself.
  const directBudget = opts.useApify && Number.isFinite(budget) ? budget * 0.45 : budget;
  const processed: Array<{ leadId: string; companyId: string; website: string }> = [];
  const countryOf = new Map(leadRows.map((l) => [l.companyId, US_HINT.test(`${l.address ?? ""} ${l.city ?? ""}`) ? "US" : "CO"]));

  const processedCount = await pool(todo, opts.concurrency ?? DIRECT_CONCURRENCY, () => now() - started >= directBudget, async (c) => {
    let website = c.website;
    if (!website && c.deduced) {
      website = c.deduced;
      await db.update(companies).set({ website }).where(eq(companies.id, c.companyId));
      out.dominiosDeducidos++;
    }
    if (!website) return;
    try {
      const r = await enrichCompany(db, c.companyId, { fetch: opts.fetch, useApify: false });
      out.revisados++;
      if (r.status === "enriched") out.enriquecidos++;
      if (r.signals?.onlineBooking) out.conAgenda++;
      out.contactosNuevos += r.contactsAdded;
      processed.push({ leadId: c.leadId, companyId: c.companyId, website });
    } catch (e) {
      out.notas.push(`${website}: ${e instanceof Error ? e.message : "error"}`);
      out.revisados++;
    }
  });
  out.nextCursor = cursor + (processedCount === todo.length ? slice.length : sliceIndexAfter(slice, todo, processedCount));
  out.done = out.nextCursor >= total;

  if (opts.useApify && opts.apify && processed.length) await scrapeWithApify(db, processed, countryOf, out, { apify: opts.apify, fetch: opts.fetch, remaining: () => budget - (now() - started) });

  if (processed.length) {
    const ids = processed.map((p) => p.companyId);
    const wa = await db.select({ companyId: contactPoints.companyId }).from(contactPoints).where(and(inArray(contactPoints.companyId, ids), eq(contactPoints.type, "whatsapp")));
    out.conWhatsapp = new Set(wa.map((w) => w.companyId)).size;
    if (criteria.success) out.promovidosAFit = await scoreLeadsDeterministic(db, processed.map((p) => p.leadId), criteria.data, row.icp.id, row.icp.threshold);
  }
  return out;
}

type ApifyTarget = { leadId: string; companyId: string; website: string };

/** Apify contact scraper over some companies' sites: one run per batch of up to 25 URLs, its real cost split among them. */
async function scrapeWithApify(
  db: AppDb,
  processed: readonly ApifyTarget[],
  countryOf: ReadonlyMap<string, string>,
  out: EnrichHuntSummary,
  opts: { apify: ApifyAdapter; fetch: WebsiteFetchAdapter; remaining: () => number },
): Promise<void> {
  const apify = opts.apify;
  const byUrl = new Map<string, typeof processed>();
  const skipped: string[] = [];
  for (const p of processed) {
    let url: string;
    try {
      url = assertScrapableUrl(p.website);
    } catch (e) {
      skipped.push(e instanceof BlockedUrlError ? `${p.website}: ${e.message}` : p.website);
      continue;
    }
    // robots.txt: the real actor must not crawl what the site forbids.
    if (!apify.isMock && !(await opts.fetch.allows(url))) {
      skipped.push(`${p.website}: robots.txt no permite el rastreo`);
      continue;
    }
    byUrl.set(url, [...(byUrl.get(url) ?? []), p]);
  }
  if (skipped.length) out.notas.push(...skipped.slice(0, 5));
  const urls = [...byUrl.keys()];
  for (let i = 0; i < urls.length; i += APIFY_BATCH_SIZE) {
    const chunk = urls.slice(i, i + APIFY_BATCH_SIZE);
    const remaining = opts.remaining();
    if (remaining < 8000) {
      out.notas.push("Sin tiempo para Apify en este lote");
      break;
    }
    const owners = chunk.flatMap((u) => byUrl.get(u)!);
    try {
      const run = await apify.scrapeContacts(chunk, { waitSecs: Math.min(50, Math.floor(remaining / 1000) - 3) });
      await db.insert(apiCalls).values({ service: "apify", endpoint: "contact-actor", status: 200, latencyMs: run.latencyMs, error: null, costUsd: 0, isMock: run.isMock });
      const evidence = `Apify ${run.runId ?? "run"} · usageTotalUsd ${run.usageTotalUsd.toFixed(6)} · ${chunk.length} URL`;
      // Prorate the run cost evenly over the companies of the batch (recordApifyCost then spreads it over their leads).
      const share = run.usageTotalUsd / owners.length;
      for (const o of owners) await recordApifyCost(db, o.companyId, share, evidence, { isMock: run.isMock, isDemo: run.isMock });
      out.costoApifyUsd += run.usageTotalUsd;
      const itemsByHost = new Map<string, typeof run.items>();
      for (const it of run.items) itemsByHost.set(hostKey(it.url), [...(itemsByHost.get(hostKey(it.url)) ?? []), it]);
      for (const u of chunk) {
        const items = itemsByHost.get(hostKey(u)) ?? [];
        for (const o of byUrl.get(u)!) {
          const a = apifyContacts(items, countryOf.get(o.companyId) ?? "CO", u);
          if (run.isMock) continue; // fictional output never becomes contact_points
          const uniq = new Map(a.contacts.map((c) => [`${c.type}|${c.value}`, c]));
          for (const c of uniq.values()) {
            const ins = await db
              .insert(contactPoints)
              .values({ companyId: o.companyId, type: c.type, value: c.value, isGeneric: c.isGeneric, sourceChannel: "website", evidenceUrl: c.evidenceUrl })
              .onConflictDoNothing()
              .returning({ id: contactPoints.id });
            out.contactosNuevos += ins.length;
          }
        }
      }
    } catch (e) {
      if (e instanceof ApifyError && e.usageTotalUsd) {
        // A failed or aborted run is still billed.
        const share = e.usageTotalUsd / owners.length;
        const evidence = `Apify ${e.runId ?? "run"} fallida · usageTotalUsd ${e.usageTotalUsd.toFixed(6)}`;
        for (const o of owners) await recordApifyCost(db, o.companyId, share, evidence, { isMock: false, isDemo: false });
        out.costoApifyUsd += e.usageTotalUsd;
      }
      await db.insert(apiCalls).values({ service: "apify", endpoint: "contact-actor", status: null, latencyMs: 0, error: e instanceof Error ? e.message : "error", costUsd: 0, isMock: false });
      out.notas.push(`Apify falló: ${e instanceof Error ? e.message : "error"}`);
    }
  }
  out.costoApifyUsd = Math.round(out.costoApifyUsd * 1e6) / 1e6;
}

/** Most an Apify batch can cost: 25 sites x 4 pages at ~USD 1.05 per 1,000 pages, plus the start of the run. */
export const APIFY_BATCH_MAX_USD = 0.12;

/**
 * Last step of a search (opt-in, spends the Apify credit): companies that still have a site but no mailbox, phone or
 * WhatsApp, best scores first, one batch per call. Stops before a batch could pass `maxUsd` for the whole hunt.
 */
export async function apifyLastStep(db: AppDb, huntId: string, opts: { apify: ApifyAdapter; fetch: WebsiteFetchAdapter; maxUsd: number; budgetMs?: number }): Promise<EnrichHuntSummary> {
  const started = Date.now();
  const [row] = await db.select({ icp: icpProfiles, progress: hunts.progress }).from(hunts).innerJoin(icpProfiles, eq(icpProfiles.id, hunts.icpProfileId)).where(eq(hunts.id, huntId));
  if (!row) throw new EnrichInputError("Búsqueda no encontrada", 404);
  const progress = (row.progress ?? {}) as Record<string, unknown> & { apify?: { tried: string[]; usd: number } };
  const tried = new Set(progress.apify?.tried ?? []);
  const spent = progress.apify?.usd ?? 0;

  const rows = await db
    .select({ leadId: leads.id, companyId: companies.id, website: companies.website, address: companies.address, city: companies.city })
    .from(leads)
    .innerJoin(companies, eq(companies.id, leads.companyId))
    .where(
      and(
        eq(leads.huntId, huntId),
        eq(leads.isDemo, false),
        eq(companies.isDemo, false),
        isNotNull(companies.website),
        notExists(db.select({ id: contactPoints.id }).from(contactPoints).where(and(eq(contactPoints.companyId, companies.id), inArray(contactPoints.type, ["email", "phone", "whatsapp"])))),
      ),
    )
    .orderBy(sql`${leads.fitScore} desc nulls last`, asc(leads.id));
  const pending = rows.filter((r) => !tried.has(r.companyId));
  const batch = pending.slice(0, APIFY_BATCH_SIZE);
  const out: EnrichHuntSummary = { revisados: 0, enriquecidos: 0, conAgenda: 0, conWhatsapp: 0, contactosNuevos: 0, costoApifyUsd: 0, promovidosAFit: 0, omitidosRecientes: 0, dominiosDeducidos: 0, sitiosBuscados: 0, sitiosEncontrados: 0, discovering: false, cursor: 0, nextCursor: tried.size + batch.length, total: tried.size + pending.length, done: pending.length <= batch.length, notas: [] };
  if (!batch.length) return { ...out, done: true };
  if (spent + APIFY_BATCH_MAX_USD > opts.maxUsd) {
    return { ...out, nextCursor: tried.size, done: true, notas: [`Apify llegó al límite de gasto de esta búsqueda (US$${opts.maxUsd}): quedan ${pending.length} empresas sin contacto.`] };
  }

  const targets = batch.map((r) => ({ leadId: r.leadId, companyId: r.companyId, website: r.website! }));
  const countryOf = new Map(batch.map((l) => [l.companyId, US_HINT.test(`${l.address ?? ""} ${l.city ?? ""}`) ? "US" : "CO"]));
  const budget = opts.budgetMs ?? 52_000;
  await scrapeWithApify(db, targets, countryOf, out, { ...opts, remaining: () => budget - (Date.now() - started) });
  out.revisados = batch.length;
  // Read the progress again: the run took a while and other steps write there too.
  const [fresh] = await db.select({ progress: hunts.progress }).from(hunts).where(eq(hunts.id, huntId));
  await db
    .update(hunts)
    .set({ progress: { ...(fresh?.progress ?? progress), apify: { tried: [...tried, ...batch.map((b) => b.companyId)], usd: Math.round((spent + out.costoApifyUsd) * 1e6) / 1e6 } } })
    .where(eq(hunts.id, huntId));
  const criteria = IcpCriteria.safeParse(row.icp.criteria);
  if (out.contactosNuevos && criteria.success) out.promovidosAFit = await scoreLeadsDeterministic(db, batch.map((b) => b.leadId), criteria.data, row.icp.id, row.icp.threshold);
  // Apify down or without credit: stop here instead of going through the rest for nothing.
  if (out.notas.some((n) => n.startsWith("Apify falló"))) out.done = true;
  return out;
}

/** Index in `slice` just after the last processed `todo` item (fresh ones before it are consumed too). */
function sliceIndexAfter(slice: Array<{ companyId: string }>, todo: Array<{ companyId: string }>, processedCount: number): number {
  if (processedCount === 0) return 0;
  const last = todo[processedCount - 1]!;
  return slice.findIndex((s) => s.companyId === last.companyId) + 1;
}

type PendingLead = { leadId: string; companyId: string; name: string; city: string | null; fitScore: number | null };

const capNote = (limit?: number) => `Tope mensual de ${monthlyCap(limit)} búsquedas web alcanzado: las empresas que faltan quedan pendientes para cuando haya cupo.`;

/**
 * One free-discovery pass (see enrichHunt). Each company is finished before the next one starts (domain guess, then the
 * web search), so a slow batch always advances. `websiteSearch.free` remembers the guessed ones and `.web` the searched ones.
 */
async function freeDiscovery(
  db: AppDb,
  huntId: string,
  progress: Record<string, unknown> & { websiteSearch?: { searched?: string[]; free?: string[]; web?: string[] } },
  pending: PendingLead[],
  icp: { id: string; threshold: number },
  criteria: ReturnType<typeof IcpCriteria.safeParse>,
  opts: EnrichHuntOptions,
  quota: number,
  started: number,
  now: () => number,
): Promise<EnrichHuntSummary> {
  const out: EnrichHuntSummary = { revisados: 0, enriquecidos: 0, conAgenda: 0, conWhatsapp: 0, contactosNuevos: 0, costoApifyUsd: 0, promovidosAFit: 0, omitidosRecientes: 0, dominiosDeducidos: 0, sitiosBuscados: 0, sitiosEncontrados: 0, redesEncontradas: 0, discovering: true, cursor: 0, nextCursor: 0, total: 0, done: false, notas: [] };
  // Serverless calls stay under 60 s; the CLI (F54) may pass a longer budget with longRun.
  const budget = opts.longRun ? (opts.budgetMs ?? 45_000) : Math.min(opts.budgetMs ?? 45_000, 45_000);
  const guessed: string[] = [];
  const searched: string[] = [];
  const touched = new Set<string>();
  let remaining = quota;
  let capped = false;
  let down: string | null = null;
  let badKey: EnrichInputError | null = null;
  const stop = () => down !== null || badKey !== null || now() - started >= budget - 15_000;

  const save = async (companyId: string, contacts: Array<{ type: "email" | "phone" | "whatsapp" | "web_form" | "social"; value: string; isGeneric: boolean; evidenceUrl: string }>) => {
    const uniq = new Map(contacts.map((c) => [`${c.type}|${c.value}`, c]));
    for (const c of uniq.values()) {
      const ins = await db
        .insert(contactPoints)
        .values({ companyId, type: c.type, value: c.value, isGeneric: c.isGeneric, sourceChannel: "website", evidenceUrl: c.evidenceUrl })
        .onConflictDoNothing()
        .returning({ id: contactPoints.id });
      out.contactosNuevos += ins.length;
      if (ins.length) touched.add(companyId);
    }
  };

  // The provider's rate limit is shared by every worker: each call takes the next free slot.
  let nextSlot = 0;
  const paced = (api: WebSearchAdapter): WebSearchAdapter => ({
    ...api,
    search: async (q) => {
      for (let attempt = 1; ; attempt++) {
        const at = Math.max(Date.now(), nextSlot);
        nextSlot = at + api.minIntervalMs;
        if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
        try {
          return await api.search(q);
        } catch (e) {
          const status = e instanceof WebSearchError ? (e.status ?? 0) : 0;
          if (attempt > 1 || [400, 401, 402, 403, 422].includes(status)) throw e;
          await new Promise((r) => setTimeout(r, opts.retryMs ?? 2000));
        }
      }
    },
  });
  const search = opts.search ? paced(opts.search) : null;

  await pool(pending, FREE_DISCOVER_CONCURRENCY, stop, async (l) => {
    const g = await guessWebsite(l.name, opts.fetch, { resolve: opts.resolve, city: l.city }).catch(() => ({ website: undefined, contacts: [], tried: 0 }));
    if (g.website) {
      await db.update(companies).set({ website: g.website }).where(eq(companies.id, l.companyId));
      out.sitiosBuscados++;
      out.sitiosEncontrados++;
      out.dominiosDeducidos++;
      guessed.push(l.companyId);
      searched.push(l.companyId);
      return;
    }
    if (!search) {
      out.sitiosBuscados++;
      guessed.push(l.companyId);
      return;
    }
    if (down !== null || badKey) return;
    if (remaining <= 0) {
      // Monthly cap: only the domain guess counts as done; the web search stays pending.
      capped = true;
      out.sitiosBuscados++;
      guessed.push(l.companyId);
      return;
    }
    remaining--;
    try {
      const r = await searchCompany(l.name, l.city, search, opts.fetch);
      await db.insert(apiCalls).values({ service: `web_search_${search.provider}`, endpoint: "search", status: 200, latencyMs: r.latencyMs, error: null, costUsd: 0, isMock: false });
      if (r.website) {
        await db.update(companies).set({ website: r.website }).where(eq(companies.id, l.companyId));
        out.sitiosEncontrados++;
      }
      out.sitiosBuscados++;
      out.redesEncontradas = (out.redesEncontradas ?? 0) + r.social.length;
      await save(l.companyId, r.contacts);
      guessed.push(l.companyId);
      searched.push(l.companyId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "error";
      await db.insert(apiCalls).values({ service: `web_search_${search.provider}`, endpoint: "search", status: null, latencyMs: 0, error: msg, costUsd: 0, isMock: false });
      // A rejected key is the user's to fix: say so. Anything else is the provider's: this company stays pending.
      if (e instanceof WebSearchError && [401, 403, 422].includes(e.status ?? 0)) badKey = new EnrichInputError(`La búsqueda web rechazó la llave (${search.provider}, HTTP ${e.status}). Revísala en .env.docker y reinicia la app.`, 502);
      else down = msg;
    }
  });
  if (capped) out.notas.push(capNote(opts.searchMonthlyLimit));
  if (down !== null) out.notas.push(`La búsqueda web no respondió (${down}): las empresas que faltan quedan pendientes. Vuelve a intentarlo más tarde.`);

  if (guessed.length) {
    const ws = progress.websiteSearch ?? {};
    const add = (prev: string[] | undefined, more: string[]) => [...new Set([...(prev ?? []), ...more])];
    await db.update(hunts).set({ progress: { ...progress, websiteSearch: { ...ws, free: add(ws.free, guessed), ...(opts.search ? { web: add(ws.web, searched) } : {}) } } }).where(eq(hunts.id, huntId));
  }
  if (badKey) throw badKey;
  if (!guessed.length) {
    out.discovering = false;
    return out;
  }
  // Social pages and public phones can promote a lead right away; sites are read by the regular pass that follows.
  if (touched.size && criteria.success) {
    const ids = pending.filter((p) => touched.has(p.companyId)).map((p) => p.leadId);
    out.promovidosAFit = await scoreLeadsDeterministic(db, ids, criteria.data, icp.id, icp.threshold);
  }
  return out;
}
