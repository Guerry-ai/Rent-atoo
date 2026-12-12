export type Role = 'admin' | 'analista' | 'servicio' | 'inspector' | 'contador';
export interface Me { id: number; email: string; name: string; role: Role; center_id?: number | null }

export interface LedgerEntry { id: number; date: string; type: 'cargo' | 'pago' | 'ajuste'; category: string; concept: string; debit: number; credit: number; balance: number }
export interface Statement {
  holder: { full_name: string; plate: string };
  contract: { id: number; startDate: string; weeks: number; weeklyPayment: number; price: number; status: string };
  entries: LedgerEntry[];
  totals: { charged: number; paid: number; balance: number; overdue: number; dueToDate: number };
  next: { date: string; amount: number } | null;
  weeksCovered: number; rentRemaining: number; remainingToPay: number;
  purchase: { eligible: boolean; price: number; exercisedMonths: number | null; options: { months: number; monthlyPayment: number }[] };
}
export interface PayResult { reference: string; amount: number; checkoutUrl: string | null; simulated: boolean }
export interface ContractInfo { signedAt: string | null; signature: { status: string } | null; canSign: boolean; files: { kind: string; url: string }[] }
export interface Appointment { id: number; scheduled_at: string; type: string; status: string; center: string; act_id: number | null }
export interface ServiceCenter { id: number; name: string; city: string; address: string; phone?: string | null }
export interface MaintenanceItem { planId: number; name: string; description: string | null; intervalKm: number | null; dueDate: string; status: 'realizado' | 'vencido' | 'pendiente' }
export interface Maintenance { schedule: { year: number; items: MaintenanceItem[] }[]; appointments: Appointment[]; centers: ServiceCenter[] }
export interface Act {
  id: number; number: string; scheduled_at: string; center: string; plate: string; total: number; observations: string | null;
  services: { name: string; notes?: string; cost: number }[];
  parts: { partId: number; sku: string; name: string; qty: number; coverage: Coverage; lineCost: number }[];
  customer_signed_at: string | null;
}
export type Coverage = 'garantia' | 'mantenimiento' | 'cliente';
export type Availability = 'disponible' | 'bajo' | 'agotado' | 'sin_registro';
export interface DriverPart {
  sku: string; name: string; category: 'garantia' | 'mantenimiento'; system: string; description: string | null;
  warranty: { until: string; km: number | null; inWarranty: boolean } | null; planServices: string[];
  availability: { center: string; city: string; status: Availability }[];
}
export interface KbSource { n: number; docId: number; type: string; typeLabel: string; title: string; version: string; page: number | null; heading: string | null; snippet: string }
export interface KbAnswer { mode: 'ia' | 'recuperacion'; answer: string | null; sources: KbSource[]; message?: string }

export interface StaffAppointment extends Appointment { full_name: string; plate: string; vehicle_id: number; center_id: number }
export interface StockLine { centerId: number; center: string; qty: number; minQty: number; low: boolean; bin: string | null }
export interface StaffPart {
  id: number; sku: string; name: string; category: 'garantia' | 'mantenimiento'; system: string; unitCost: number;
  warrantyMonths: number | null; warrantyKm: number | null; vehicles: number[]; stock: StockLine[]; totalQty: number; low: boolean;
}
export interface Slot { id: string; label: string; type: 'image' | 'video' }
export interface Inspection { id: number; kind: 'entrada' | 'salida'; status: string; slots: (Slot & { media: { url: string } | null })[]; missing: string[] }
export interface Unit { id: number; vehicle_id: number; model: string; plate: string; vin: string; status: string }
export interface ActInput {
  odometerIn?: number; odometerOut?: number; batteryIn?: number; batteryOut?: number; observations?: string; receivedBy?: string;
  services: { planId?: number | null; name: string; notes?: string; cost: number }[];
  parts?: { partId: number; qty: number; coverage: Coverage }[];
}
/** Archivo para subir: en React Native `{ uri, name, type }`; en Node/web un Blob. */
export type UploadFile = Blob | { uri: string; name: string; type: string };
