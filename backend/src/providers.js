// Adaptadores de verificación externa. Cada proveedor retorna { status, notes?, reportRef? } o null si no está integrado.
// status: 'sin_hallazgos' | 'con_hallazgos' | 'error'.
// Para integrar (requiere contrato/credenciales con el proveedor): Experian-DataCrédito, un agregador de antecedentes
// autorizado o convenios directos. Mientras no exista, las verificaciones quedan 'pendiente' para revisión manual
// en las fuentes oficiales (el panel admin muestra el enlace de cada una).
export function makeProvider(adapters = {}) {
  return async (type, subject) => (adapters[type] ? adapters[type](subject) : null);
}
