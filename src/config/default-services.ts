import type { ServiceInput } from "@/features/offer/schema";

/**
 * Initial catalog: what Quolix offers, as described by its team. Used while app_settings 'services' is empty;
 * editing it in /app/settings/oferta saves a copy to app_settings. No client figures or cases: none were provided.
 */
export const DEFAULT_CATALOG_SOURCE = "Quolix";

export const DEFAULT_COMPANY = {
  name: "Quolix",
  about: "Asistente de IA por WhatsApp para inmobiliarias y constructoras en Colombia.",
  pitch: "Para equipos que reciben la mayoría de las consultas de sus clientes por WhatsApp.",
} as const;

export const DEFAULT_CATALOG_NOTE = "Plan base de USD 45 al mes; planes a medida para empresas de mayor volumen.";

const PRICE = "Plan base de USD 45 al mes";

export const DEFAULT_SERVICES: ServiceInput[] = [
  {
    id: "asistente-ventas",
    name: "Asistente de ventas por WhatsApp",
    description:
      "Un asistente de IA que atiende por WhatsApp las 24 horas, recomienda proyectos o inmuebles y guía al interesado durante todo el proceso.",
    outcome: "Cada interesado recibe respuesta y orientación a cualquier hora.",
    price: PRICE,
    keywords: ["whatsapp", "respuesta", "fuera de horario", "sin formulario", "sin sitio web", "sitio desactualizado"],
  },
  {
    id: "seguimiento-leads",
    name: "Calificación y seguimiento de leads",
    description: "Califica a cada interesado y le da seguimiento: consultas por un proyecto, separaciones y visitas.",
    outcome: "El equipo comercial sabe a quién atender primero y ningún interesado queda sin seguimiento.",
    price: PRICE,
    keywords: ["agenda", "visitas", "seguimiento", "prospecto"],
  },
  {
    id: "solicitudes-quejas",
    name: "Gestión de solicitudes y quejas",
    description: "Recibe solicitudes y quejas por WhatsApp y las deriva a un asesor humano con todo el contexto de la conversación.",
    outcome: "El asesor retoma el caso sin pedirle al cliente que repita su historia.",
    price: PRICE,
    keywords: ["quejas", "reclamos", "soporte"],
  },
];
