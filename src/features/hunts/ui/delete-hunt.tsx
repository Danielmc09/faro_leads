"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

const BTN = "inline-flex min-h-11 items-center justify-center gap-2 rounded-button px-[18px] text-sm outline-none focus-visible:ring-2 focus-visible:ring-faro-accent focus-visible:ring-offset-2 focus-visible:ring-offset-black disabled:opacity-60";

/** Deletes one search after confirming: it cannot be undone. */
export function DeleteHunt({ id, title, leads, running }: { id: string; title: string; leads: string; running: boolean }) {
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/hunts/${id}`, { method: "DELETE" });
      // 404: already deleted (another tab). The list just needs to catch up.
      if (!res.ok && res.status !== 404) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      ref.current?.close();
      router.refresh();
    } catch (e) {
      setError(`No se pudo eliminar (${e instanceof Error ? e.message : "error"}). Inténtalo de nuevo.`);
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" data-testid="delete-hunt" aria-label={`Eliminar búsqueda: ${title}`} onClick={() => ref.current?.showModal()} className={cn(BTN, "flex-1 text-faro-text-2 hover:text-[var(--faro-danger)] sm:flex-none")}>
        <Trash2 className="size-4" aria-hidden /> Eliminar
      </button>
      <dialog
        ref={ref}
        aria-labelledby={`del-${id}`}
        onCancel={(e) => busy && e.preventDefault()}
        className="m-auto w-[min(460px,calc(100vw-32px))] rounded-card border border-white/[0.14] bg-faro-surface-1 p-6 text-white backdrop:bg-black/70"
      >
        <h2 id={`del-${id}`} className="font-display text-xl font-semibold">
          ¿Eliminar esta búsqueda?
        </h2>
        <p className="mt-2 text-sm font-medium text-white/90">{title}</p>
        <p className="mt-3 text-sm leading-relaxed text-faro-text-2">
          Se borran sus {leads} empresas encontradas{running ? " y la búsqueda se detiene" : ""}. No se puede deshacer. Se conservan las que también estén en otra búsqueda, las que ya contactaste y tu lista de no contactar.
        </p>
        {error && (
          <p role="alert" className="mt-3 text-sm text-[var(--faro-danger)]">
            {error}
          </p>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" autoFocus disabled={busy} onClick={() => ref.current?.close()} className={cn(BTN, "border border-white/20 hover:border-faro-accent")}>
            Cancelar
          </button>
          <button type="button" data-testid="delete-hunt-confirm" disabled={busy} onClick={remove} className={cn(BTN, "bg-faro-accent font-bold text-faro-accent-ink hover:brightness-110")}>
            {busy ? "Eliminando…" : "Sí, eliminar"}
          </button>
        </div>
      </dialog>
    </>
  );
}
