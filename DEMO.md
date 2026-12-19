# Demo local de Trazalo en Docker

Guía para mostrar Trazalo en un computador con Docker, sin instalar Node ni Postgres. Es una demo local: no envía correos, no gasta dinero y no usa Supabase.

## Qué necesitas

- **Docker Desktop** (Windows o Mac) o Docker Engine con `docker compose` (Linux).
- **Internet** para las fuentes públicas: OpenStreetMap (`overpass-api.de`) y datos.gov.co (RUES, SECOP II, Supersolidaria). Ninguna pide llave.
- **Opcional:** una llave de Claude (`ANTHROPIC_API_KEY`). Sin ella, el perfil y el puntaje salen en "modo demostración" (reglas fijas en vez de IA).

## Comandos

```bash
# 1. (Opcional) llave de Claude: copia el ejemplo y pega tu llave en ANTHROPIC_API_KEY
cp docker.env.example .env.docker

# 2. Construir y arrancar Trazalo + Postgres (la primera vez tarda unos minutos)
docker compose up --build -d

# 3. Ver que arrancó (debe decir "migrations applied (postgres)" y "Ready")
docker compose logs -f app
```

Abre **http://localhost:3000/app/login** y entra con la clave **`demo`**. Usa Chrome, Edge o Firefox: Safari puede no guardar la sesión en `http://localhost`.

```bash
# Apagar y conservar los datos
docker compose down

# Apagar y borrar la base de datos (empezar de cero)
docker compose down -v

# Si cambias .env.docker, reinicia la app
docker compose up -d --force-recreate app
```

### Correo de prueba con Zoho (opcional)

Envía **un solo correo, a tu propia dirección**. No escribe a ninguna empresa: el envío de la app sigue apagado. Necesitas un plan de Zoho Mail con acceso SMTP; varios usuarios reportan que el plan gratis no lo incluye.

1. En la configuración de seguridad de tu cuenta de Zoho, crea una **contraseña de aplicación**.
2. En `.env.docker` llena `SMTP_USER` (tu correo de Zoho completo) y `SMTP_PASSWORD` (esa contraseña). Si tu correo termina en `@zohomail.com` o `@zoho.com`, cambia `SMTP_HOST` a `smtp.zoho.com`.
3. Corre estos dos comandos:

```bash
docker compose up -d --force-recreate app
docker compose exec app npx tsx scripts/test-email.ts
```

### Brave Search (opcional)

Con `BRAVE_SEARCH_API_KEY` en `.env.docker`, el botón **Buscar sitios web y redes** hace una búsqueda por cada empresa sin sitio ni correo, confirma que la página sea de esa empresa y guarda sitio, correo genérico, teléfono y redes. Tope: 900 búsquedas al mes (`WEB_SEARCH_MONTHLY_LIMIT`). Va a una empresa por segundo: hazlo antes de la demo, no en vivo.

Qué levanta `docker-compose.yml`:

| Servicio | Qué es | Notas |
|---|---|---|
| `db` | Postgres 16 | Usuario, clave y base: `faro`. Datos en el volumen `faro-db`. |
| `app` | Trazalo (Next.js en modo producción) | Puerto 3000. Aplica las migraciones al arrancar. |

Candados que deja puestos: `SEND_ENABLED=false`, `EMAIL_MODE=mock`, `WHATSAPP_ENABLED=false`, `ADS_SPEND_ENABLED=false`. Google Places, Apify y Meta Ads quedan en modo simulado.

## Guion de demo (5 minutos)

Antes de empezar: ten abierta en otra pestaña la búsqueda "Constructora · Bogotá" ya terminada (menú **Búsquedas**). Es tu respaldo si falla internet.

**0:00 a 0:45. El problema.** "Conseguir clientes cuesta, y casi nadie sabe cuánto paga por cada contacto. Trazalo responde: ¿dónde me conviene buscar clientes y cuánto me cuesta cada uno?" Muestra solo la parte de arriba de la portada (`http://localhost:3000`). **No bajes ni pongas el video:** las cifras de abajo ("+20.000 empresas", "USD 0,009") son números fijos del equipo original, no tuyos, aunque la página diga que son reales y se actualizan solos.

**0:45 a 1:45. Describir el cliente ideal.** Entra con la clave `demo` y ve a **Nueva búsqueda**.
1. Escribe **Constructoras en Bogotá con sitio web** y pulsa **Estructurar perfil**.
2. Muestra el perfil: sector, ciudad, códigos CIIU 4111 y 4112, y las fuentes que aplican (OpenStreetMap, RUES, SECOP II y Supersolidaria).
3. En **Paso 2** marca **Asistente de ventas por WhatsApp**. Sin un servicio marcado no deja buscar.
4. Abajo, **desmarca "Incluir independientes"** (para ver solo empresas) y **"Al terminar, buscar sitios web y redes"** (es lento).
5. Pulsa **Buscar clientes**.

**1:45 a 3:15. Búsqueda en vivo (cerca de 1 minuto).**
- Los contadores suben por fuente. En la prueba: 3.968 empresas, 260 del perfil.
- Abre **Constructora Landa**: puntaje 90/100, cada criterio con su evidencia, NIT, teléfono y, al final, el **recibo del lead**.
- Di la verdad sobre el mapa: casi todas dicen "sin ubicación", porque estos registros no traen coordenadas. El punto es aproximado dentro de la ciudad.

**3:15 a 4:30. Costo por lead.** Ve al **Tablero**, baja hasta el final y abre **"Detalle por fuente y canal"**: SECOP II aportó 259 leads del perfil a $0,00 y RUES ninguno, porque RUES no trae contacto. Ese es el mensaje: no importa solo cuántas empresas hay, sino qué fuente da leads útiles. La parte de arriba del Tablero sale en cero porque aún no se contactó a nadie.

**4:30 a 5:00. Cierre.** "Son datos públicos reales y no se envió ningún mensaje: el envío está apagado a propósito. Lo siguiente es contactar y calificar."

**Si una fuente falla:** pulsa **Reintentar fuentes con error**. OpenStreetMap se satura a veces; las demás siguen. Si nada carga, usa la búsqueda de respaldo.

## Qué funciona y qué no

Probado el 19 de diciembre de 2026 en un Mac con Docker, sin llave de Claude. Búsqueda: constructoras en Bogotá, solo empresas, 61 segundos.

| Fuente | Empresas | Del perfil |
|---|---|---|
| RUES | 2.958 | 0 |
| SECOP II | 998 | 259 |
| Supersolidaria | 10 | 1 |
| OpenStreetMap | 2 | 0 |
| **Total** | **3.968** | **260** |

Después, la búsqueda de sitios web subió el perfil de la búsqueda guardada de 260 a 283; por eso ahí verás 283.

De las 260 del perfil, 83 tienen correo genérico y 198 tienen teléfono.

| Parte | Estado |
|---|---|
| Arranque en Docker, migraciones y clave `demo` | **Funciona.** |
| Búsqueda real en fuentes públicas | **Funciona.** |
| Puntaje con evidencia y recibo por lead | **Funciona** con reglas fijas. Sin llave de Claude, las señales del sitio web no se evalúan de verdad. |
| CPL por fuente | **Funciona**, y da $0,00. Cuenta solo costos directos: no incluye tu tiempo ni el equipo. |
| Perfil desde texto libre | **Parcial.** Sin llave de Claude reconoce 9 sectores: constructora, restaurante, dental, hotel, inmobiliaria, ferretería, abogados, contabilidad y veterinaria. Con otro sector el botón **Buscar clientes** queda apagado y la pantalla dice por qué. |
| Límites de búsqueda | **No hay tope de búsquedas** por día. Cada una cubre hasta 5 ciudades y lee máximo 3.000 registros por fuente y ciudad. Ciudades que reconoce en el texto: Bogotá, Medellín, Cali, Barranquilla, Cartagena y Miami. **Ojo:** si escribes otra, pone Bogotá sin avisar; revisa el chip **Ciudad** antes de buscar. |
| RUES | **Parcial.** Lee máximo 3.000 registros por ciudad (en constructoras de Bogotá hay 17.491): primero las del sector y las renovadas hace poco, y deja fuera las que están en liquidación. No trae contacto, así que pocas llegan solas al puntaje mínimo. Las búsquedas hechas antes del 19 de diciembre a las 9:30 a. m. usaron el orden viejo. |
| Precisión del sector en SECOP II | **Parcial.** Busca "CONST" en el nombre o la categoría: se cuelan empresas de alquiler de equipos, ascensores o gremios. |
| Mapa | **Parcial.** Posiciones aproximadas para casi todas las empresas. |
| Duplicados fusionados | Dio **0** en esta búsqueda. No lo prometas como número. |
| OpenStreetMap | **Inestable y escaso** para constructoras (2 resultados). El servidor principal falló en la prueba y respondió el de respaldo. |
| Búsqueda automática de sitios web y redes | **Funciona, pero es lenta.** Subió el perfil de 260 a 283. No la dejes para el momento en vivo. |
| Claude real | **Sin verificar:** falta la llave. |
| Cifras y video de la portada | **No son tuyos.** Son números fijos y un video con la marca anterior. |
| Correos a empresas y WhatsApp | **Apagados a propósito.** Solo se puede enviar un correo de prueba a tu propio buzón de Zoho. |
| Brave Search | **Funciona.** Completa sitio, teléfono y redes de empresas que ya salieron en la búsqueda. No descubre empresas nuevas. |
| Apify | **Solo por comando.** Aunque pongas la llave, ningún botón lo usa. |
| Dapta, Meta Ads, Google Places | **Simulados o sin datos.** No los muestres como funcionando. |
