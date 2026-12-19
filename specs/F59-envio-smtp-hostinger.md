# F59 · Envío desde el buzón del equipo (SMTP de Hostinger)

Decisión del dueño (3 dic. 2026): los correos salen de `equipo@mokub.co` por el SMTP de Hostinger, no por Resend. La política de uso de Resend no admite correo frío y cierra cuentas con más de 4 % de rebote.

- **Proveedor:** `EMAIL_PROVIDER=smtp` con `SMTP_HOST` (por defecto `smtp.hostinger.com`), `SMTP_PORT` (465), `SMTP_USER` y `SMTP_PASSWORD`. Con `resend` todo sigue igual. Sigue haciendo falta `EMAIL_MODE=real` y `SEND_ENABLED=true`.
- **Message-ID propio:** Trazalo genera `<uuid@mokub.co>` y guarda el uuid como id del proveedor, así una respuesta se reconoce por In-Reply-To.
- **Errores:** un 5xx del servidor es definitivo (`failed`, y la dirección pasa a la lista de supresión); un 4xx o un error de red deja el mensaje en `sending` para revisión, sin reintento.
- **Rebotes:** con SMTP no hay webhook. El aviso de rebote llega a `equipo@mokub.co`, el reenvío de Hostinger lo copia a la recepción de Resend y Trazalo lo reconoce (remitente mailer-daemon/postmaster o asunto de entrega fallida). Si cita el Message-ID de Trazalo, el correo queda `failed` y la dirección suprimida. Un aviso de rebote nunca cuenta como respuesta.
- **Dominios sin correo:** antes de escribir el mensaje (y de gastar IA), en envíos reales se consulta el DNS del dominio del destinatario. Sin MX ni registro A se bloquea con la regla `no_mx`. Un fallo de DNS no bloquea.
- **Lo que se pierde:** con SMTP no llegan eventos de entrega ni clics del proveedor; los mensajes quedan como `sent`.
- **Límite:** Hostinger Business Starter permite 1.000 correos al día por buzón; el envío diario usa 40.
- Los 21 rebotes anteriores ya estaban en la lista de supresión.
