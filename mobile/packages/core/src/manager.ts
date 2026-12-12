import { Http, type HttpOptions } from './http.ts';
import type { RiskOverview, SecurityAlert, CollectionAction, CollectionParty, ManagerDriver, Me, Portfolio, ReconSummary } from './types.ts';

/** Cliente de la app gerencial (personal con rol gerente, analista o admin). */
export function createManagerApi(o: Omit<HttpOptions, 'auth'> & { token: () => Promise<string | null> | string | null }) {
  const h = new Http({ ...o, auth: async () => { const t = await o.token(); return (t ? { authorization: `Bearer ${t}` } : {}) as Record<string, string>; } });
  return {
    login: (email: string, password: string) => h.post<{ token: string; user: Me }>('/api/auth/login', { email, password }, true),
    logout: () => h.post<{ ok: boolean }>('/api/auth/logout'),
    me: () => h.get<Me>('/api/auth/me'),
    portfolio: () => h.get<Portfolio>('/api/admin/management/portfolio'),
    driver: (contractId: number) => h.get<ManagerDriver>(`/api/admin/management/drivers/${contractId}`),
    actions: (f: { party?: CollectionParty; status?: string } = {}) => { const q = new URLSearchParams(); if (f.party) q.set('party', f.party); if (f.status) q.set('status', f.status); return h.get<CollectionAction[]>(`/api/admin/management/actions?${q}`); },
    logAction: (a: { contractId: number; party: CollectionParty; type: string; note?: string; dueDate?: string }) => h.post<{ id: number }>('/api/admin/management/actions', a),
    closeAction: (id: number, status: 'hecha' | 'cancelada', note?: string) => h.patch<{ ok: boolean }>(`/api/admin/management/actions/${id}`, { status, note }),
    /** Resumen de conciliación y auditoría (solo gerente/contador/admin). */
    risk: () => h.get<RiskOverview>('/api/admin/management/risk'),
    scoreRisk: () => h.post<{ scored: number; alto: number; medio: number }>('/api/admin/management/risk/score'),
    alerts: () => h.get<SecurityAlert[]>('/api/admin/security/alerts'),
    resolveAlert: (id: number, resolution: string) => h.patch<{ ok: boolean }>(`/api/admin/security/alerts/${id}`, { status: 'atendida', resolution }),
    reconciliation: () => h.get<ReconSummary>('/api/admin/reconciliation/summary'),
  };
}
export type ManagerApi = ReturnType<typeof createManagerApi>;
