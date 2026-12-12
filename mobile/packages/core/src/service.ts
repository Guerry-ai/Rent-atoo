import { Http, type HttpOptions } from './http.ts';
import type { ActInput, Coverage, Inspection, KbAnswer, Me, ServiceCenter, Slot, StaffAppointment, StaffPart, UploadFile, Unit } from './types.ts';

/** Cliente de la app del Centro de servicio (personal con sesión Bearer). */
export function createServiceApi(o: Omit<HttpOptions, 'auth'> & { token: () => Promise<string | null> | string | null }) {
  const h = new Http({ ...o, auth: async () => { const t = await o.token(); return (t ? { authorization: `Bearer ${t}` } : {}) as Record<string, string>; } });
  const form = (fields: Record<string, string>, file: UploadFile, name: string) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    // En React Native FormData acepta { uri, name, type }; en Node/web, un Blob.
    (fd as unknown as { append(k: string, v: unknown, n?: string): void }).append('file', file, name);
    return fd;
  };
  return {
    login: (email: string, password: string) => h.post<{ token: string; user: Me }>('/api/auth/login', { email, password }, true),
    logout: () => h.post<{ ok: boolean }>('/api/auth/logout'),
    me: () => h.get<Me>('/api/auth/me'),
    centers: () => h.get<ServiceCenter[]>('/api/admin/service-centers'),
    appointments: () => h.get<StaffAppointment[]>('/api/admin/appointments'),
    setAppointmentStatus: (id: number, status: string) => h.patch<{ ok: boolean }>(`/api/admin/appointments/${id}`, { status }),
    createAct: (appointmentId: number, a: ActInput) => h.post<{ id: number }>(`/api/admin/appointments/${appointmentId}/act`, a),
    parts: (f: { vehicle?: number; category?: string; q?: string; lowOnly?: boolean } = {}) => {
      const q = new URLSearchParams(); if (f.vehicle) q.set('vehicle', String(f.vehicle)); if (f.category) q.set('category', f.category); if (f.q) q.set('q', f.q); if (f.lowOnly) q.set('lowOnly', '1');
      return h.get<StaffPart[]>(`/api/admin/parts?${q}`);
    },
    lowStock: () => h.get<{ partId: number; sku: string; name: string; centerId: number; center: string; qty: number; minQty: number }[]>('/api/admin/parts/low-stock'),
    moveStock: (partId: number, m: { centerId: number; delta: number; reason: 'entrada' | 'ajuste' | 'baja'; note?: string }) => h.post<{ ok: boolean; qty: number }>(`/api/admin/parts/${partId}/stock`, m),
    transfer: (partId: number, t: { fromCenterId: number; toCenterId: number; qty: number }) => h.post<{ ok: boolean }>(`/api/admin/parts/${partId}/transfer`, t),
    units: () => h.get<Unit[]>('/api/admin/units'),
    slots: () => h.get<Slot[]>('/api/admin/slots'),
    openInspection: (i: { unitId: number; kind: 'entrada' | 'salida'; contractId?: number; odometer?: number; notes?: string }) => h.post<{ id: number }>('/api/admin/inspections', i),
    inspection: (id: number) => h.get<Inspection>(`/api/admin/inspections/${id}`),
    uploadEvidence: (id: number, slot: string, file: UploadFile, capturedAt = new Date().toISOString()) => h.request<{ fileId: number }>('POST', `/api/admin/inspections/${id}/media`, form({ slot, capturedAt }, file, slot)),
    completeInspection: (id: number) => h.post<{ ok: boolean }>(`/api/admin/inspections/${id}/complete`),
    ask: (question: string, vehicleId?: number) => h.post<KbAnswer>('/api/admin/kb/ask', { question, vehicleId }),
  };
}
export type ServiceApi = ReturnType<typeof createServiceApi>;
export type { Coverage };
