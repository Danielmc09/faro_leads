import type { ServiceInput } from "@/features/offer/schema";

/** Test fixture: a varied catalog (agents, RAG, software, web) to exercise the service matching. */
export const DEFAULT_SERVICES: ServiceInput[] = [
  {
    id: "agentes-ia",
    name: "Agentes de IA y automatización",
    description:
      "Agentes que trabajan dentro de la operación real: responden, clasifican, extraen datos y ejecutan tareas con supervisión humana. Construidos para producción, no para la demo.",
    outcome: "Menos trabajo manual y repetitivo; procesos que pasan de horas a minutos.",
    proof: "Más de 15 proyectos en producción.",
    entryOffer: "Llamada de descubrimiento gratuita de 15–20 min.",
    keywords: ["whatsapp", "agenda", "citas", "respuesta", "formulario", "fuera de horario"],
  },
  {
    id: "rag",
    name: "Sistemas RAG y bases de conocimiento",
    description: "Convierten información dispersa en una base que los agentes consultan con búsqueda semántica.",
    outcome: "Respuestas precisas basadas en la información del negocio.",
    proof: "Call center farmacéutico con dominio de seguridad del paciente.",
    entryOffer: "Propuesta gratuita en menos de 24 h.",
    keywords: ["información", "preguntas frecuentes", "soporte"],
  },
  {
    id: "software-crm",
    name: "Software y CRMs a medida",
    description: "Aplicaciones y sistemas completos para casos que ninguna herramienta del mercado resuelve.",
    outcome: "Software hecho exactamente para cómo trabaja el negocio.",
    proof: "CRM B2B SaaS con agentes de IA integrados (Nirbound); sistema con 5 módulos de IA (KOS).",
    entryOffer: "Propuesta gratuita en menos de 24 h.",
    price: "Desde USD 3.000",
    keywords: ["agenda", "pacientes", "seguimiento", "crm"],
  },
  {
    id: "landing-webs",
    name: "Landing pages y webs",
    description: "Páginas rápidas, hechas a mano y diseñadas por una diseñadora UI/UX. Entrega en días, no en meses.",
    outcome: "Un sitio moderno que convierte visitas en clientes.",
    entryOffer: "Propuesta gratuita en menos de 24 h.",
    price: "Desde USD 450",
    keywords: ["sin sitio web", "sitio desactualizado", "copyright viejo", "sin formulario", "sin agenda en línea"],
  },
];
