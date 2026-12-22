import { describe, expect, it } from "vitest";
import { handleIcpAgent } from "@/features/icp/api";
import type { AgentResult } from "@/features/icp/agent";
import { IcpCriteria } from "@/features/icp/schema";
import { createMockAnthropic, type AnthropicAdapter } from "@/integrations/anthropic";

const says = (reply: unknown) => {
  const prompts: string[] = [];
  const ai: AnthropicAdapter = { model: "claude-test", isMock: false, completeRaw: async (p) => (prompts.push(p), { text: JSON.stringify(reply), usage: { input_tokens: 5, output_tokens: 5 } }) };
  return { ai, prompts };
};
const user = (text: string) => ({ role: "user", text });
const shown = IcpCriteria.parse({ sector: "Transporte de carga", ciiu: ["4923"], city: "Bogota", bbox: [4.45, -74.25, 4.84, -73.99], signals: ["flota propia"] });
const run = async (json: unknown, ai: AnthropicAdapter) => {
  const r = await handleIcpAgent(json, { ai });
  return { status: r.status, body: r.body as AgentResult };
};

describe("search agent", () => {
  it("asks when it does not know what to look for", async () => {
    const r = await run({ messages: [user("quiero más clientes")] }, says({ reply: "¿Qué hacen esas empresas?", launch: true, criteria: null }).ai);
    expect(r.body).toMatchObject({ criteria: null, launch: false });
  });
  it("builds the criteria of any sector and drops codes that are not CIIU", async () => {
    const r = await run({ messages: [user("fincas de aguacate en Pereira")] }, says({ reply: "ok", criteria: { ...shown, bbox: undefined, sector: "Cultivo de aguacate", ciiu: ["0121", "A01"], city: "Pereira", nameKeywords: ["AGUACAT"] } }).ai);
    expect(r.body.criteria).toMatchObject({ sector: "Cultivo de aguacate", ciiu: ["0121"], city: "Pereira" });
    expect(r.body.criteria?.bbox?.[0]).toBeCloseTo(4.73);
    expect(r.body.criteria?.sellsProperty).toBeUndefined();
  });
  it("a change of city does not keep the old area", async () => {
    const { ai, prompts } = says({ reply: "ok", criteria: { ...shown, city: "Cali" } });
    const r = await run({ criteria: shown, messages: [user("transporte en Bogotá"), { role: "assistant", text: "¿Empiezo?" }, user("no Bogotá, mejor Cali")] }, ai);
    expect(prompts[0]).not.toContain("-74.25");
    expect(r.body.criteria?.city).toBe("Cali");
    expect(r.body.criteria?.cities).toBeUndefined();
    expect(r.body.criteria?.bbox?.[0]).toBeCloseTo(3.32);
  });
  it("launches only what was already on screen, untouched", async () => {
    const reply = { reply: "Empiezo", launch: true, criteria: { ...shown, city: "Cali" } };
    expect((await run({ criteria: shown, messages: [user("dale")] }, says(reply).ai)).body).toMatchObject({ launch: true, criteria: shown });
    expect((await run({ messages: [user("dale")] }, says(reply).ai)).body.launch).toBe(false);
  });
  it("turns builders into sellers only when the agent says so", async () => {
    const c = { ...shown, sector: "Constructoras", ciiu: ["4111"] };
    expect((await run({ messages: [user("x")] }, says({ reply: "ok", criteria: { ...c, sellsProperty: true } }).ai)).body.criteria?.sellsProperty).toBe(true);
    expect((await run({ messages: [user("x")] }, says({ reply: "ok", criteria: c }).ai)).body.criteria?.sellsProperty).toBeUndefined();
  });
  it("rejects a conversation that does not end with the person", async () => {
    expect((await run({ messages: [{ role: "assistant", text: "hola" }] }, says({}).ai)).status).toBe(400);
  });
  it("works offline with the mock", async () => {
    const ai = createMockAnthropic();
    const first = await run({ messages: [user("Restaurantes en Cali")] }, ai);
    expect(first.body.criteria).toMatchObject({ sector: "restaurant", city: "Cali" });
    expect((await run({ criteria: first.body.criteria, messages: [user("Restaurantes en Cali"), user("dale")] }, ai)).body.launch).toBe(true);
  });
});
