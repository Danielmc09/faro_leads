import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assembleColdEmail } from "@/features/outreach/cold-email";
import { sellerLogo } from "@/features/outreach/email-html";
import { createSmtpEmail } from "@/integrations/email";

const email = (seller: string) =>
  assembleColdEmail({
    greeting: "Hola, equipo de Ejemplo:",
    draft: { subject: "s", observation: "Vi su sitio.", consequence: "Se pierden clientes." },
    variant: "A",
    proof: null,
    domain: "ejemplo.example",
    diagnosticUrl: "https://ejemplo.example/d",
    sourceLabel: "el RUES",
    optOutUrl: "https://ejemplo.example/b",
    legal: seller,
    seller,
  } as never);

describe("Quolix logo", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  // getEnv is cached per module load: import it again for each provider.
  const htmlWith = async (provider: string) => {
    vi.resetModules();
    vi.stubEnv("EMAIL_PROVIDER", provider);
    return (await import("@/features/outreach/generate")).textToHtml(email("Quolix"));
  };

  it("goes only on emails signed by Quolix", () => {
    expect(sellerLogo(email("Quolix"), "/x.png")).toBe("/x.png");
    expect(sellerLogo(email("Otra Empresa"), "/x.png")).toBeUndefined();
  });

  it("travels inside the SMTP email, and never as a broken image through another provider", async () => {
    const html = await htmlWith("smtp");
    expect(html).toContain('src="cid:quolix-logo"');
    const sent: Array<Record<string, unknown>> = [];
    const adapter = createSmtpEmail({ host: "h", port: 465, user: "u", password: "p", sendEnabled: true, transport: { sendMail: async (m) => (sent.push(m), {}) } });
    const base = { to: "a@b.co", from: "Quolix <q@b.co>", subject: "s", text: "t" };
    await adapter.send({ ...base, html });
    await adapter.send({ ...base, html: "<p>sin logo</p>" });
    const [file] = sent[0]!.attachments as Array<{ cid: string; path: string }>;
    expect(file!.cid).toBe("quolix-logo");
    expect(existsSync(file!.path)).toBe(true);
    expect(sent[1]!.attachments).toBeUndefined();

    expect(await htmlWith("resend")).not.toContain("cid:");
  });
});
