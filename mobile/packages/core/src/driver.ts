import { Http, type HttpOptions } from './http.ts';
import type { DrivingInsights, PaymentHistory, PaymentRefresh, Act, Appointment, ContractInfo, DriverPart, KbAnswer, Maintenance, PayResult, Statement } from './types.ts';

/** Cliente de la app del conductor. La credencial es el código de acceso del portal: `<contratoId>.<token>`. */
export function createDriverApi(o: Omit<HttpOptions, 'auth'> & { code: () => Promise<string | null> | string | null }) {
  const h = new Http({ ...o, auth: async () => { const c = await o.code(); return (c ? { 'x-portal': c } : {}) as Record<string, string>; } });
  return {
    statement: () => h.get<Statement>('/api/portal/statement'),
    /** Devuelve la URL de checkout de Wompi (abrir en navegador del sistema/WebView; PSE, tarjeta, Nequi). */
    pay: (amount?: number) => h.post<PayResult>('/api/portal/pay', amount === undefined ? {} : { amount }),
    /** Historial de pagos del conductor (pasarela Wompi) con totales y recibos. */
    payments: () => h.get<PaymentHistory>('/api/portal/payments'),
    /** Consulta a Wompi el estado de un pago pendiente y lo acredita si fue aprobado. */
    refreshPayment: (reference: string) => h.post<PaymentRefresh>(`/api/portal/payments/${encodeURIComponent(reference)}/refresh`),
    /** Indicador de conducción, próximos servicios previstos y repuestos en camino (requiere la autorización firmada). */
    driving: () => h.get<DrivingInsights>('/api/portal/driving'),
    confirmPartReceived: (orderId: number) => h.post<{ ok: boolean }>(`/api/portal/parts-orders/${orderId}/received`),
    contract: () => h.get<ContractInfo>('/api/portal/contract'),
    startContractSigning: () => h.post<{ signingUrl: string; envelopeId: string }>('/api/portal/contract/signature'),
    finishContractSigning: () => h.post<{ status: string }>('/api/portal/contract/finalize'),
    maintenance: () => h.get<Maintenance>('/api/portal/maintenance'),
    book: (a: { centerId: number; scheduledAt: string; type: string }) => h.post<{ id: number }>('/api/portal/appointments', a),
    cancel: (id: number) => h.post<{ ok: boolean }>(`/api/portal/appointments/${id}/cancel`),
    acts: () => h.get<(Act & Appointment)[]>('/api/portal/acts'),
    act: (id: number) => h.get<Act>(`/api/portal/acts/${id}`),
    signAct: (id: number, signatureName: string) => h.post<{ ok: boolean }>(`/api/portal/acts/${id}/sign`, { signatureName }),
    parts: () => h.get<{ odometer: number; parts: DriverPart[] }>('/api/portal/parts'),
    assistantDocs: () => h.get<{ type: string; typeLabel: string; title: string; version: string }[]>('/api/portal/assistant/docs'),
    ask: (question: string) => h.post<KbAnswer>('/api/portal/assistant/ask', { question }),
  };
}
export type DriverApi = ReturnType<typeof createDriverApi>;
