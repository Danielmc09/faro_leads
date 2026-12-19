"use client";

import { Globe } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface Batch {
  revisados: number;
  enriquecidos: number;
  conAgenda: number;
  conWhatsapp: number;
  contactosNuevos: number;
  costoApifyUsd: number;
  promovidosAFit: number;
  sitiosBuscados?: number;
  sitiosEncontrados?: number;
  redesEncontradas?: number;
  discovering?: boolean;
  nextCursor: number;
  total: number;
  done: boolean;
  notas?: string[];
}
type Totals = Required<Pick<Batch, "revisados" | "enriquecidos" | "conAgenda" | "conWhatsapp" | "contactosNuevos" | "costoApifyUsd" | "promovidosAFit" | "sitiosBuscados" | "sitiosEncontrados" | "redesEncontradas">>;
const ZERO: Totals = { revisados: 0, enriquecidos: 0, conAgenda: 0, conWhatsapp: 0, contactosNuevos: 0, costoApifyUsd: 0, promovidosAFit: 0, sitiosBuscados: 0, sitiosEncontrados: 0, redesEncontradas: 0 };

/** Loops POST /api/hunts/[id]/enrich (nextCursor/done) so the whole hunt is enriched in <55 s batches. */
export function EnrichButton({ huntId, auto = false, apify = false, onFinished }: { huntId: string; auto?: boolean; /** Last step with Apify, chosen at creation. */ apify?: boolean; onFinished?: () => void }) {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ at: number; total: number } | null>(null);
  const [totals, setTotals] = useState<Totals>(ZERO);
  const [error, setError] = useState<string | null>(null);
  const [finished, setFinished] = useState(false);
  const [searching, setSearching] = useState(false);
  const [apifyStep, setApifyStep] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const stop = useRef(false);
  const autoStarted = useRef(false);
  const [autoMode, setAutoMode] = useState(false);

  // Chosen at creation: starts once, as soon as every source finished (the server remembers when it is done).
  useEffect(() => {
    if (!auto || autoStarted.current) return;
    autoStarted.current = true;
    const t = setTimeout(() => {
      setAutoMode(true);
      void run();
    }, 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once when auto turns on
  }, [auto]);

  async function run() {
    setRunning(true);
    setError(null);
    setFinished(false);
    setTotals(ZERO);
    setNotes([]);
    setApifyStep(false);
    stop.current = false;
    let cursor = 0;
    let phase: "free" | "apify" = "free";
    let failures = 0;
    const acc: Totals = { ...ZERO };
    try {
      for (;;) {
        const res = await fetch(`/api/hunts/${huntId}/enrich?phase=${phase}&cursor=${Math.max(0, cursor)}`, { method: "POST" }).catch(() => null);
        // The server restarted or the connection dropped: what was saved stays saved, so try again before giving up.
        if (!res || [500, 503, 504].includes(res.status)) {
          if (++failures > 5) throw new Error("Se perdió la conexión con la app. Vuelve a pulsar el botón: sigue donde quedó.");
          await new Promise((r) => setTimeout(r, 3000 * failures));
          continue;
        }
        failures = 0;
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Error ${res.status}`);
        const b = (await res.json()) as Batch;
        for (const k of Object.keys(acc) as Array<keyof Totals>) acc[k] += b[k] ?? 0;
        setTotals({ ...acc });
        setSearching(b.discovering === true);
        // Only messages about the whole pass; per-site errors start with the address of the site.
        const pass = (b.notas ?? []).filter((n) => !/^https?:/.test(n));
        if (pass.length) setNotes((prev) => [...new Set([...prev, ...pass])].slice(-3));
        // While websites are being searched the cursor stays at 0: keep looping until the search phase ends.
        if (b.discovering) continue;
        setProgress({ at: Math.min(b.nextCursor, b.total), total: b.total });
        const last = b.done || b.nextCursor <= cursor || stop.current;
        if (last && apify && phase === "free") {
          phase = "apify";
          setApifyStep(true);
          cursor = -1; // the Apify step keeps its own place on the server
          continue;
        }
        if (last) break;
        cursor = b.nextCursor;
      }
      setFinished(true);
      onFinished?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo enriquecer");
    } finally {
      setRunning(false);
    }
  }

  const pct = progress && progress.total ? Math.round((progress.at / progress.total) * 100) : 0;
  return (
    <div data-testid="enrich">
      <button
        type="button"
        onClick={run}
        disabled={running}
        className="flex h-11 w-full items-center justify-center gap-2 rounded-[10px] border border-faro-accent/50 bg-faro-accent/[0.08] px-3 text-[14px] font-bold text-faro-accent transition-colors hover:border-faro-accent hover:bg-faro-accent/[0.14] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-faro-accent disabled:cursor-wait disabled:opacity-70"
      >
        <Globe className="size-4" aria-hidden />
        {running && searching ? `Buscando sitios y redes… ${totals.sitiosEncontrados} sitios, ${totals.redesEncontradas} redes de ${totals.sitiosBuscados}` : running && apifyStep ? `Completando contactos con Apify… ${progress ? `${progress.at} de ${progress.total}` : ""}` : running ? `${autoMode ? "Enriqueciendo automáticamente" : "Enriqueciendo"}… ${progress ? `${progress.at} de ${progress.total}` : ""}` : finished ? "Volver a buscar sitios y redes (gratis)" : "Buscar sitios web y redes (gratis)"}
      </button>
      {(running || finished) && (progress || totals.sitiosBuscados > 0) && (
        <div className="mt-2" aria-live="polite">
          <div className="h-[3px] overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progreso del enriquecimiento">
            <div className="h-full rounded-full bg-faro-accent transition-[width] duration-500" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1.5 text-[11.5px] text-faro-text-2">
            {totals.sitiosBuscados > 0 ? `${totals.sitiosEncontrados} sitios y ${totals.redesEncontradas} redes encontradas de ${totals.sitiosBuscados} buscadas · ` : ""}
            {totals.enriquecidos} sitios leídos · {totals.conAgenda} con agenda · {totals.conWhatsapp} con WhatsApp · {totals.contactosNuevos} contactos nuevos · {totals.promovidosAFit} subieron a perfil{totals.costoApifyUsd > 0 ? ` · Apify $${totals.costoApifyUsd.toFixed(4)}` : " · costo $0"}
          </p>
        </div>
      )}
      {notes.map((n) => (
        <p key={n} className="mt-2 text-[12px] text-white/75">{n}</p>
      ))}
      {error && <p className="mt-2 text-[12px] text-[var(--faro-danger)]">{error}</p>}
    </div>
  );
}
