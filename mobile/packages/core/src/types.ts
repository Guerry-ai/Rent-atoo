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
  sku: string; oem: string | null; name: string; category: 'garantia' | 'mantenimiento'; system: string; description: string | null;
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

export interface PaymentRow { reference: string; amount: number; status: string; method: string | null; txId: string | null; createdAt: string; updatedAt: string }
export interface PaymentHistory { payments: PaymentRow[]; totals: { approved: number; count: number; pending: number }; receipts: string[] }
export interface PaymentRefresh { status: string; checked: boolean }

export type CollectionParty = 'conductor' | 'cobranza' | 'centro_servicio' | 'contabilidad' | 'gerencia' | 'juridico';
export interface PortfolioRow { contractId: number; holder: string; plate: string; phone: string | null; overdue: number; overdueDays: number; stage: string; stageLabel: string;
  buckets: Record<'al_dia' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_mas', number>; lastPayment: { date: string; amount: number } | null; pendingPayments: number; openActions: number; lastTelemetry: string | null }
export interface Portfolio { asOf: string; kpis: { overdueTotal: number; driversInArrears: number; activeContracts: number; arrearsRate: number; collectionRate: number };
  byStage: Record<string, { drivers: number; amount: number }>; rows: PortfolioRow[]; stages: { id: string; label: string; from: number; to: number | null }[] }
export interface CollectionAction { id: number; contract_id: number; party: CollectionParty; type: string; note: string | null; status: 'abierta' | 'hecha' | 'cancelada'; due_date: string | null; created_by: string; created_at: string }
export interface ManagerDriver {
  contract: { id: number; start_date: string; weekly_payment: number; status: string; full_name: string; phone: string | null; email: string | null; plate: string; model: string };
  delinquency: PortfolioRow | null; totals: Statement['totals']; weeksCovered: number;
  payments: { reference: string; amount: number; status: string; method: string | null; createdAt: string }[];
  suggested: { party: CollectionParty; label: string; actions: string[] }[]; actions: CollectionAction[]; telemetry: { ts: string; soc: number | null; odometer: number | null } | null }
export interface ReconSummary { lastRun: { id: number; created_at: string; summary: Record<string, number> } | null; open: Record<string, number>; integrityOk: boolean; integrityFindings: number }

export interface DrivingScore { score: number | null; level: 'bueno' | 'regular' | 'riesgo' | null; km: number; days?: number; reason?: string; events: Record<string, number>; tips: { event: string; per100km: number; tip: string }[]; wearFactor: number }
export interface PredictedService { planId: number; name: string; dueDate: string; dueBy: 'fecha' | 'kilometraje'; dueKm: number | null; odometer: number; daysLeft: number; kmPerDay: number; confidence: string }
export interface PartOnTheWay { id: number; part: string; qty: number; status: string; deliveryMode: 'domicilio' | 'taller_aliado' | 'centro'; address: string | null; neededBy: string | null; eta: string | null }
export type DrivingInsights = { authorized: false } | { authorized: true; driving: DrivingScore; kmPerDay: number; confidence: string; nextServices: PredictedService[]; partsOnTheWay: PartOnTheWay[] };

export interface AutopayInfo { available: boolean; enrollment: { contractId: number; status: 'activo' | 'suspendido' | 'cancelado'; card: string | null; maxAmount: number; acceptedAt: string; fails: number; lastError: string | null } | null; terms: { version: string; text: string; minMax: number } }
export interface ContactPrefs { whatsapp: boolean; push: boolean; tokens: number; whatsappAvailable?: boolean }
export interface IncomeSummary { weeks: { week_start: string; amount: number }[]; avgLast4: number | null; avgPrevious: number | null; dropDetected: boolean; dropPct: number | null; affordability: number | null; platformFeedAuthorized: boolean }
export interface ServiceLead { id: number; kind: 'soat' | 'seguro' | 'microcredito'; status: string; createdAt: string }
export interface Points { balance: number; rewards: { id: string; name: string; points: number }[]; history: { points: number; reason: string; createdAt: string }[] }
export interface RiskRow { contractId: number; holder: string; plate: string; prob: number; band: 'bajo' | 'medio' | 'alto'; factors: { key: string; label: string; action: string }[]; scoredOn: string }
export interface RiskOverview { model: { calibrated: boolean; metrics: { auc?: number; samples?: number; reason?: string } }; summary: { alto: number; medio: number; bajo: number }; rows: RiskRow[]; note: string }
export interface SecurityAlert { id: number; plate: string; contractId: number | null; kind: string; severity: string; detail: unknown; status: string; createdAt: string }
