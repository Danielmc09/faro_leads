import { describe, expect, it } from "vitest";
import { createSmtpEmail, EmailSendError, getEmail } from "@/integrations/email";
import { parseEnv } from "@/lib/env";

const msg = { to: "info@clinica.co", from: "Quolix <equipo@mokub.co>", replyTo: "equipo@mokub.co", subject: "Hola", text: "t", html: "<p>t</p>", headers: { "List-Unsubscribe": "<https://x/baja>" } };
const base = { host: "smtp.hostinger.com", port: 465, user: "equipo@mokub.co", password: "x" };

describe("F59 · SMTP adapter (Hostinger)", () => {
  it("refuses to exist without SEND_ENABLED", () => {
    expect(() => createSmtpEmail({ ...base, sendEnabled: false })).toThrow(/SEND_ENABLED/);
  });

  it("sets its own Message-ID on the sender's domain and returns its local part as the id", async () => {
    const sent: Record<string, unknown>[] = [];
    const email = createSmtpEmail({ ...base, sendEnabled: true, transport: { sendMail: async (m) => (sent.push(m), { messageId: String(m.messageId), rejected: [] }) } });
    const r = await email.send(msg);
    expect(sent[0]).toMatchObject({ to: "info@clinica.co", replyTo: "equipo@mokub.co", headers: msg.headers });
    expect(sent[0]!.messageId).toBe(`<${r.id}@mokub.co>`);
  });

  it("5xx is definitive (422), 4xx or network errors are unknown (503)", async () => {
    const fail = (e: unknown) => createSmtpEmail({ ...base, sendEnabled: true, transport: { sendMail: async () => Promise.reject(e) } });
    await expect(fail(Object.assign(new Error("550 no such user"), { responseCode: 550 })).send(msg)).rejects.toMatchObject({ status: 422, message: expect.stringMatching(/^SMTP 550/) });
    await expect(fail(Object.assign(new Error("421 try later"), { responseCode: 421 })).send(msg)).rejects.toMatchObject({ status: 503 });
    await expect(fail(new Error("ETIMEDOUT")).send(msg)).rejects.toBeInstanceOf(EmailSendError);
  });

  it("getEmail picks SMTP only with EMAIL_PROVIDER=smtp, real mode, credentials and SEND_ENABLED", () => {
    const env = { EMAIL_MODE: "real", EMAIL_PROVIDER: "smtp", SMTP_USER: "equipo@mokub.co", SMTP_PASSWORD: "x", EMAIL_FROM: "Quolix <equipo@mokub.co>" };
    expect(getEmail(parseEnv({ ...env, SEND_ENABLED: "true" })).isMock).toBe(false);
    expect(getEmail(parseEnv({ ...env, SEND_ENABLED: "false" })).isMock).toBe(true);
    expect(getEmail(parseEnv({ ...env, SMTP_PASSWORD: "", SEND_ENABLED: "true" })).isMock).toBe(true);
  });
});
