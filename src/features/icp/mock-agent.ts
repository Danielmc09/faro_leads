import { areaList, mockIcpCriteria } from "./presets";
import { asksForSellers } from "./property-sellers";

/** Offline agent: keyword parse of what the person wrote, and launch on an explicit yes. */
export function mockIcpAgent(payload: string): string {
  let p: { criteria?: unknown; messages?: { role: string; text: string }[] } = {};
  try {
    p = JSON.parse(payload);
  } catch {
    /* empty conversation */
  }
  const said = (p.messages ?? []).filter((m) => m.role === "user").map((m) => m.text);
  const last = said[said.length - 1] ?? "";
  if (p.criteria && /^\s*(s[ií]|dale|ok|listo|b[uú]scal\w*|l[aá]nzal\w*|empieza)\b/i.test(last)) return JSON.stringify({ reply: "Listo, empiezo la búsqueda.", launch: true, criteria: null });
  const c = mockIcpCriteria(last);
  if (c.sector === "general") return JSON.stringify({ reply: "¿Qué tipo de empresas buscas y en qué ciudad?", launch: false, criteria: null });
  return JSON.stringify({ reply: `Buscaré ${c.sector} en ${areaList(c)}. ¿Empiezo la búsqueda?`, launch: false, criteria: { ...c, sellsProperty: asksForSellers(last) } });
}
