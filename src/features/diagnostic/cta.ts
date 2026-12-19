import { localize } from "./vocab";

const digitsOf = (number: string | undefined) => (number ?? "").replace(/\D/g, "");

/** Null when no WhatsApp number is configured. wa.me link with a prefilled message naming the company and the page reference (slug). */
export function whatsappHref(number: string | undefined, company: string | undefined, slug: string, health = true): string | null {
  const digits = digitsOf(number);
  if (!digits) return null;
  const ref = slug.startsWith("icp:") ? slug.slice(4) : slug;
  const text = company
    ? `Hola, vi el diagnóstico de ${company} (ref. ${ref}) y quiero agendar el diagnóstico gratis.`
    : `Hola, vi la página de diagnóstico (ref. ${ref}) y quiero agendar el diagnóstico gratis.`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(localize(text, health))}`;
}

/** Human-readable number for the page ("+57 301 473 4934" for Colombian mobiles, "+<digits>" otherwise). */
export function whatsappDisplay(number: string | undefined): string {
  const d = digitsOf(number);
  return d.length === 12 && d.startsWith("57") ? `+57 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : `+${d}`;
}
