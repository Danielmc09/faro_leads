/**
 * Sends ONE test email, only to your own mailbox (SMTP_USER), with the real Quolix template.
 * It takes no recipient on purpose and leaves the app as it is: SEND_ENABLED=false, nothing goes to any company.
 *
 *   docker compose exec app npx tsx scripts/test-email.ts
 */
import { DEFAULT_COMPANY } from "../src/config/default-services";
import { assembleColdEmail, proofLine } from "../src/features/outreach/cold-email";
import { textToHtml } from "../src/features/outreach/generate";
import { createSmtpEmail } from "../src/integrations/email/smtp";
import { getEnv } from "../src/lib/env";

async function main() {
  const env = getEnv();
  const missing = (["SMTP_USER", "SMTP_PASSWORD"] as const).filter((k) => !env[k]);
  if (missing.length) throw new Error(`Falta ${missing.join(" y ")} en .env.docker. Después de llenarlo: docker compose up -d --force-recreate app`);
  const to = env.SMTP_USER!;
  const seller = DEFAULT_COMPANY.name;
  const text = assembleColdEmail({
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
  console.log(`Enviando un correo de prueba a tu propio buzón por ${env.SMTP_HOST}:${env.SMTP_PORT}…`);
  await createSmtpEmail({ host: env.SMTP_HOST, port: env.SMTP_PORT, user: to, password: env.SMTP_PASSWORD!, sendEnabled: true }).send({
    from: `${seller} <${to}>`,
    to,
    subject: `[PRUEBA] Así se ve un correo de ${seller}`,
    text,
    html: textToHtml(text),
  });
  console.log("Listo: revisa tu bandeja de entrada (y la de spam).");
}

main().catch((e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  console.error(`No salió el correo. ${msg}`);
  if (/535|554|auth/i.test(msg)) console.error("Zoho rechazó el usuario o la clave: usa una contraseña de aplicación y revisa SMTP_HOST (smtp.zoho.com o smtppro.zoho.com).");
  process.exit(1);
});
