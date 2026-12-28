/*
 * Catálogo comercial propuesto, NO autorización ni saldo facturable.
 * No reutilizar como control de gasto: antes hacen falta cobro confirmado,
 * reserva atómica, conciliación, proveedores reales y pruebas de concurrencia.
 * Los créditos Kairos no son los créditos sociales ni tokens de un modelo.
 */
const plans = [
  {
    id: "inicio",
    name: "Inicio",
    monthlyPriceMxn: 199,
    monthlyCredits: 450,
    videoExampleSeconds: 105,
    videoModels: ["heygen/heygen-video-1"],
    features: ["Chat, ideas y guiones", "Imágenes con IA", "Video con HeyGen", "Texto a voz", "Historial de generaciones"]
  },
  {
    id: "creador",
    name: "Creador",
    monthlyPriceMxn: 399,
    monthlyCredits: 950,
    videoExampleSeconds: 210,
    videoModels: ["heygen/heygen-video-1", "bytedance/seedance-2.0-fast"],
    features: ["Todo lo de Inicio", "Más saldo multimedia", "Video con Seedance 2.0 Fast", "Plantillas y estilos ampliados, pendientes", "Organización de proyectos, pendiente"]
  },
  {
    id: "pro",
    name: "Pro",
    monthlyPriceMxn: 1199,
    monthlyCredits: 3000,
    videoExampleSeconds: 690,
    videoModels: ["heygen/heygen-video-1", "bytedance/seedance-2.0-fast", "x-ai/grok-imagine-video"],
    features: ["Todo lo de Creador", "Video con Grok Imagine Video", "Más saldo multimedia", "Biblioteca ampliada, pendiente", "Procesamiento multimedia, pendiente"]
  }
];

function getKairosPlanCatalog() {
  // Devolver una copia impide que un consumidor modifique el catálogo en memoria.
  return {
    status: "preview",
    purchasable: false,
    currency: "MXN",
    interval: "month",
    taxIncluded: true,
    creditsKind: "kairos",
    plans: plans.map((plan) => ({ ...plan, videoModels: [...plan.videoModels], features: [...plan.features] })),
    proposedBaseModels: {
      text: "deepseek/deepseek-v3.2",
      image: "black-forest-labs/flux.2-klein-4b",
      voice: "mistralai/voxtral-mini-tts-2603"
    },
    videoExample: {
      model: "heygen/heygen-video-1",
      resolution: "480p",
      clipSeconds: 15,
      creditsPerClip: 64,
      note: "Ejemplo estimado si todo el saldo se usa en clips de 15 segundos; no son segundos adicionales ni se garantiza un solo video continuo. El costo y la duración dependen del proveedor."
    },
    notice: "Catálogo en preparación: no hay contratación, cobro, asignación ni descuento de créditos comerciales. Los modelos y herramientas propuestos requieren integración y validación."
  };
}

module.exports = { getKairosPlanCatalog };
