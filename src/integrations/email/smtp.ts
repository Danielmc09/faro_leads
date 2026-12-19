import { randomUUID } from "node:crypto";
import { join } from "node:path";
import nodemailer from "nodemailer";
import { EmailSendError, type EmailAdapter, type EmailMessage } from "./types";

export interface SmtpEmailOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  /** Must be explicitly true: like the Resend adapter, it refuses to exist while SEND_ENABLED is not true. */
  sendEnabled: boolean;
  /** Test seam: a nodemailer-like transport. */
  transport?: { sendMail(m: Record<string, unknown>): Promise<{ messageId?: string; rejected?: unknown[] }> };
}

/** Domain of an address like `Quolix <equipo@empresa.co>`. */
const domainOf = (from: string) => /@([^>\s]+)>?\s*$/.exec(from)?.[1]?.toLowerCase() ?? "localhost";

/**
 * F59 · Sends from the team's own mailbox (Zoho, Hostinger… SMTP) instead of Resend. Trazalo sets the Message-ID itself and stores
 * its local part as the provider id, so a reply's In-Reply-To finds the message. SMTP 5xx = definitive (422), 4xx or a
 * network error = unknown (503: the message stays `sending` for review, never retried).
 */
export function createSmtpEmail(opts: SmtpEmailOptions): EmailAdapter {
  if (opts.sendEnabled !== true) throw new Error("SMTP email adapter refused: SEND_ENABLED is not true");
  const transport =
    opts.transport ??
    nodemailer.createTransport({
      host: opts.host,
      port: opts.port,
      secure: opts.port === 465,
      auth: { user: opts.user, pass: opts.password },
      connectionTimeout: 15_000,
      socketTimeout: 20_000,
    });
  return {
    isMock: false,
    async send(m: EmailMessage) {
      const id = randomUUID();
      try {
        const info = await transport.sendMail({
          from: m.from,
          to: m.to,
          subject: m.subject,
          text: m.text,
          html: m.html,
          messageId: `<${id}@${domainOf(m.from)}>`,
          ...(m.html.includes("cid:quolix-logo")
            ? { attachments: [{ filename: "quolix.png", path: join(process.cwd(), "public/brand/quolix-logo-blanco.png"), cid: "quolix-logo", contentDisposition: "inline" }] }
            : {}),
          ...(m.replyTo ? { replyTo: m.replyTo } : {}),
          ...(m.headers ? { headers: m.headers } : {}),
        });
        if (info.rejected?.length) throw new EmailSendError(`SMTP 550: rechazó el destinatario ${m.to}`, 422);
        return { id };
      } catch (e) {
        if (e instanceof EmailSendError) throw e;
        const code = Number((e as { responseCode?: unknown }).responseCode);
        const text = e instanceof Error ? e.message : String(e);
        throw new EmailSendError(`SMTP ${Number.isFinite(code) ? code : "error"}: ${text.slice(0, 200)}`, code >= 500 && code < 600 ? 422 : 503);
      }
    },
  };
}
