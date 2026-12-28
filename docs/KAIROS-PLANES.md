# Catálogo propuesto de planes Kairos

El catálogo de `server/src/modules/ai-core/kairosPlans.js` y `GET /api/kairos/planes` es **informativo**; se muestra en el centro Kairos como «próximamente». No crea suscripciones, no cobra, no asigna ni consume créditos y no cambia permisos o límites. Los créditos Kairos no son los créditos sociales ★ ni los tokens internos de los modelos.

| Plan | MXN/mes con IVA supuesto | Créditos propuestos |
| --- | ---: | ---: |
| Inicio | 199 | 450 |
| Creador | 399 | 950 |
| Pro | 1199 | 3000 |

Los ejemplos de 105/210/690 segundos suponen exclusivamente escenas completas de 15 segundos a 64 créditos cada una, HeyGen 480p y todo el saldo dedicado a video. No son un límite de duración ni una promesa de video continuo: las capacidades disponibles, costo real, resolución, encuadres y duración deben comprobarse por modelo y solicitud. El valor de 64 deriva de supuestos, no de una cotización ejecutable.

Los modelos DeepSeek V3.2, FLUX.2 Klein 4B, Voxtral Mini TTS, HeyGen Video 1 y, según plan, Seedance 2.0 Fast y Grok Imagine Video son **propuestos, no configurados ni verificados en este cambio**. El proveedor genérico de video existente no es el adaptador asíncrono de OpenRouter. Ninguna función pendiente se puede anunciar como disponible solo por figurar en este catálogo.

## Puertas antes de activar la venta

- Implementar cobro recurrente y confirmación por webhook idempotente, suscripción por cuenta, renovación, cancelación, fallos de cobro y facturación; sin prueba gratuita ni concesión antes de pago confirmado.
- Implementar saldo separado de créditos sociales, reserva atómica previa, límites por plan, liquidación y conciliación de costos reales, fallos y resultados inciertos, con pruebas de concurrencia e idempotencia. La cuota por `AI_QUOTA_*` no es sustituto; si está ausente, sigue sin límite mensual configurado.
- Adaptar y probar los proveedores y sus capacidades reales, tarifas por modalidad, formato y duración, devoluciones, copyright y uso comercial. Bloquear operaciones que no tengan una cotización y saldo válidos.
- Revisar IVA, ISR, comisiones, soporte, infraestructura y gastos adicionales con cifras reales y asesoría fiscal. El 35 % es una meta, no garantía.
- Coordinar N-01 a N-06, K-01 a K-05, Q-01 a Q-05 y R-06 del checklist; no debilitar contratos existentes sin revisar dependencias, pruebas y documentación.

No se copiaron al repositorio el PDF, la hoja de cálculo ni la captura proporcionados por el usuario.
