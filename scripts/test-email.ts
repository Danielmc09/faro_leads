/**
 * Sends ONE test email, only to your own mailbox (SMTP_USER), with the real Quolix template.
 * With the code of a lead (the end of its page address, /d/<code>) it sends the email the app writes for that company,
 * still to your own mailbox; `--ver` prints it without sending. Writing it may use a little AI credit.
 * `--para=<address>` sends that lead email to one colleague instead; an address that belongs to any company found by the
 * app is refused. Otherwise it takes no recipient on purpose and leaves the app as it is: SEND_ENABLED=false, nothing goes to any company.
 *
 *   docker compose exec app npx tsx scripts/test-email.ts [code] [--ver] [--para=address]
 */
import { eq, sql } from "drizzle-orm";
import { getReadyDb } from "../src/db/client";
import { contactPoints, leads } from "../src/db/schema";
import type { AppDb } from "../src/db/types";
import { previewOutreach } from "../src/features/outreach/service";
import { getAnthropic } from "../src/integrations/anthropic";
import { createMockEmail } from "../src/integrations/email";
import { DEFAULT_COMPANY } from "../src/config/default-services";
import { assembleColdEmail, proofLine } from "../src/features/outreach/cold-email";
import { textToHtml } from "../src/features/outreach/generate";
import { createSmtpEmail } from "../src/integrations/email/smtp";
import { getEnv } from "../src/lib/env";

/** The email the app writes for one lead, with links that cannot unsubscribe the company or count as its visit. */
async function leadEmail(slug: string): Promise<{ subject: string; text: string; company: string }> {
  const db = (await getReadyDb()) as unknown as AppDb;
  const [lead] = await db.select({ id: leads.id }).from(leads).where(eq(leads.slug, slug)).limit(1);
  if (!lead) throw new Error(`No encuentro el lead ${slug}. Es el final de la dirección de su página: /d/<código>`);
  const p = await previewOutreach(db, { leadId: lead.id, channel: "email" }, { ai: getAnthropic(), email: createMockEmail() });
  if (!p.message) throw new Error(`${p.company.name} no tiene un correo de empresa: elige otro lead.`);
  const { text, subject, optOutUrl, diagnosticUrl } = p.message;
  return {
    company: p.company.name,
    subject: subject ?? "(sin asunto)",
    text: text.replaceAll(optOutUrl, `${new URL(optOutUrl).origin}/prueba-sin-baja`).replaceAll(diagnosticUrl, diagnosticUrl.split("?")[0]!),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const slug = args.find((a) => !a.startsWith("--"));
  const colleague = args.find((a) => a.startsWith("--para="))?.slice(7).trim().toLowerCase();
  if (colleague !== undefined) {
    if (!slug || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/.test(colleague)) throw new Error("Usa: scripts/test-email.ts <código> --para=una@direccion.com");
    const db = (await getReadyDb()) as unknown as AppDb;
    const [hit] = await db.select({ id: contactPoints.id }).from(contactPoints).where(eq(sql`lower(${contactPoints.value})`, colleague)).limit(1);
    if (hit) throw new Error("Esa dirección es de una empresa de tus búsquedas: esta prueba no escribe a leads.");
  }
  const lead = slug ? await leadEmail(slug) : null;
  if (lead && args.includes("--ver")) {
    console.log(`Correo para ${lead.company} (no se envió)\nAsunto: ${lead.subject}\n\n${lead.text}`);
    return;
  }
  const env = getEnv();
  const missing = (["SMTP_USER", "SMTP_PASSWORD"] as const).filter((k) => !env[k]);
  if (missing.length) throw new Error(`Falta ${missing.join(" y ")} en .env.docker. Después de llenarlo: docker compose up -d --force-recreate app`);
  const to = colleague ?? env.SMTP_USER!;
  const seller = DEFAULT_COMPANY.name;
  const text = lead?.text ?? assembleColdEmail({
    greeting: "Hola, equipo de Constructora Ejemplo:",
    draft: {
      subject: "su página y un detalle",
      observation: "Estuve viendo constructora.example y se ve bien, pero noté que el sitio no tiene un botón de WhatsApp.",
      consequence: "Y quien escribe fuera de horario suele quedarse con el primero que le responde.",
    },
    variant: "A",
    proof: proofLine({ id: "asistente-ventas", proof: undefined }, env.NEXT_PUBLIC_WHATSAPP_NUMBER, "whatsapp"),
    domain: "constructora.example",
    diagnosticUrl: "https://constructora.example/",
    sourceLabel: "el RUES (dato de ejemplo)",
    optOutUrl: "https://constructora.example/baja",
    legal: [env.SENDER_LEGAL_NAME ?? seller, env.SENDER_ADDRESS].filter(Boolean).join(", "),
    seller,
    whatsapp: env.NEXT_PUBLIC_WHATSAPP_NUMBER,
    website: env.SELLER_WEBSITE ?? null,
  });
  if (lead) console.log(`Asunto: [PRUEBA] ${lead.subject}\n\n${text}\n`);
  console.log(`Enviando un correo de prueba a ${colleague ?? "tu propio buzón"} por ${env.SMTP_HOST}:${env.SMTP_PORT}…`);
  await createSmtpEmail({ host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER!, password: env.SMTP_PASSWORD!, sendEnabled: true }).send({
    from: `${seller} <${env.SMTP_USER}>`,
    to,
    subject: lead ? `[PRUEBA] ${lead.subject}` : `[PRUEBA] Así se ve un correo de ${seller}`,
    text,
    html: textToHtml(text),
  });
  console.log(`Listo: revisa la bandeja de entrada (y la de spam) de ${to}.`);
}

main().then(() => process.exit(0)).catch((e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  console.error(`No salió el correo. ${msg}`);
  if (/535|554|auth/i.test(msg)) console.error("Zoho rechazó el usuario o la clave: usa una contraseña de aplicación y revisa SMTP_HOST (smtp.zoho.com o smtppro.zoho.com).");
  process.exit(1);
});
