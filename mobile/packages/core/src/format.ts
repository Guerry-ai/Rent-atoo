export const money = (n: number) => '$ ' + Math.round(n).toLocaleString('es-CO');
export const dateEs = (iso: string) => new Date(iso.length === 10 ? iso + 'T00:00:00' : iso).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' });
/** Valida y normaliza el código de acceso del portal (`<id>.<token>`) para no enviar basura al servidor. */
export const parsePortalCode = (s: string): string | null => { const c = s.trim(); return /^\d+\.[a-f0-9]{16,}$/i.test(c) ? c : null; };
export const COVERAGE_LABEL = { garantia: 'Garantía', mantenimiento: 'Mantenimiento', cliente: 'A cargo del cliente' } as const;
export const AVAILABILITY_LABEL = { disponible: 'Disponible', bajo: 'Pocas unidades', agotado: 'Agotado', sin_registro: 'Sin registro' } as const;
