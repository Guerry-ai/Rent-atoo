// Gestión de cartera: mora por conductor, etapa de cobranza y acciones sugeridas por cada parte.
// Las etapas y acciones son REFERENCIALES: deben alinearse con la política de cobranza de la empresa y revisarse con asesoría jurídica
// (p. ej., horarios y frecuencia de contacto de cobranza —Ley 2300 de 2023—, tratamiento de datos —Ley 1581— y términos contractuales).
import { aging } from './accounting.js';

export const STAGES = [
  { id: 'preventivo', from: 1, to: 7, label: 'Preventivo (1–7 días)' },
  { id: 'temprana', from: 8, to: 30, label: 'Mora temprana (8–30 días)' },
  { id: 'avanzada', from: 31, to: 60, label: 'Mora avanzada (31–60 días)' },
  { id: 'critica', from: 61, to: 90, label: 'Mora crítica (61–90 días)' },
  { id: 'recuperacion', from: 91, to: Infinity, label: 'Recuperación (más de 90 días)' },
];
export const PARTIES = { conductor: 'Conductor', cobranza: 'Cobranza', centro_servicio: 'Centro de servicio', contabilidad: 'Contabilidad', gerencia: 'Gerencia', juridico: 'Jurídico' };

const PLAYBOOK = {
  preventivo: {
    conductor: ['Recordatorio de pago con enlace de pago Wompi (app y mensaje)'],
    cobranza: ['Verificar si el pago está en proceso (pagos pendientes) antes de contactar'],
  },
  temprana: {
    conductor: ['Pagar el saldo vencido o solicitar un acuerdo de pago desde la app'],
    cobranza: ['Contacto telefónico dentro de horarios permitidos y registro del compromiso de pago', 'Ofrecer acuerdo de pago si hay dificultad temporal'],
    contabilidad: ['Revisar pagos pendientes o no aplicados antes de gestionar al conductor'],
  },
  avanzada: {
    conductor: ['Responder la comunicación formal de cobro y formalizar plan de pagos'],
    cobranza: ['Enviar comunicación escrita de cobro y acordar plan de pagos por escrito', 'Hacer seguimiento semanal de los compromisos'],
    centro_servicio: ['Priorizar una revisión del vehículo en la próxima visita (estado y uso)'],
    gerencia: ['Revisar el caso y aprobar o rechazar el plan de pagos propuesto'],
  },
  critica: {
    conductor: ['Regularizar el contrato: pago total o plan aprobado por gerencia'],
    cobranza: ['Escalar a gerencia con el historial de gestión documentado'],
    centro_servicio: ['Preparar inspección de salida/recepción del vehículo (acta y evidencia)'],
    contabilidad: ['Revisar el deterioro de cartera del contrato'],
    gerencia: ['Decidir entre plan de pagos final o inicio de recuperación'],
    juridico: ['Preparar comunicación prejurídica y revisar cláusulas de mora y terminación'],
  },
  recuperacion: {
    conductor: ['Atender el requerimiento formal y definir entrega o pago'],
    cobranza: ['Consolidar el expediente de gestión (contactos, acuerdos, pagos)'],
    centro_servicio: ['Recibir el vehículo con acta e inspección de entrada completa si se ordena la restitución'],
    contabilidad: ['Provisionar la cartera y calcular el saldo para cobro'],
    gerencia: ['Autorizar las acciones contractuales con respaldo jurídico'],
    juridico: ['Iniciar las acciones contractuales o judiciales que correspondan (sin inmovilizar remotamente el vehículo sin respaldo contractual y legal)'],
  },
};

export const stageOf = (days) => (days <= 0 ? null : STAGES.find((s) => days >= s.from && days <= s.to));

export function portfolio(db, today = new Date().toISOString().slice(0, 10)) {
  const days = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 864e5);
  const rows = aging(db, today).map((a) => {
    const c = db.prepare('SELECT c.id, c.start_date, a.phone, a.email FROM contracts c JOIN applications a ON a.id=c.application_id WHERE c.id=?').get(a.contractId);
    // Antigüedad = desde el cargo vencido más antiguo con saldo (FIFO)
    const ledger = db.prepare('SELECT * FROM ledger WHERE contract_id=? ORDER BY entry_date, id').all(a.contractId);
    let credit = ledger.filter((x) => x.type === 'pago').reduce((s, x) => s + x.amount, 0) + ledger.filter((x) => x.type === 'ajuste' && x.amount < 0).reduce((s, x) => s - x.amount, 0), oldest = null;
    for (const x of ledger.filter((y) => (y.type === 'cargo' || (y.type === 'ajuste' && y.amount > 0)) && y.entry_date <= today)) { const use = Math.min(credit, x.amount); credit -= use; if (x.amount - use > 0 && x.entry_date < today) { oldest = x.entry_date; break; } }
    const overdueDays = oldest ? days(oldest, today) : 0, stage = stageOf(overdueDays);
    const lastPay = db.prepare("SELECT updated_at d, amount FROM payments WHERE contract_id=? AND status='aprobado' ORDER BY id DESC LIMIT 1").get(a.contractId);
    const pending = db.prepare("SELECT COUNT(*) n FROM payments WHERE contract_id=? AND status='pendiente'").get(a.contractId).n;
    const open = db.prepare("SELECT COUNT(*) n FROM collection_actions WHERE contract_id=? AND status='abierta'").get(a.contractId).n;
    const seen = db.prepare('SELECT t.ts FROM telemetry_last t JOIN contracts k ON k.unit_id=t.unit_id WHERE k.id=?').get(a.contractId);
    return { contractId: a.contractId, holder: a.holder, plate: a.plate, phone: c.phone, overdue: a.total, buckets: { al_dia: a.al_dia, d1_30: a.d1_30, d31_60: a.d31_60, d61_90: a.d61_90, d90_mas: a.d90_mas },
      overdueDays, stage: stage?.id ?? null, stageLabel: stage?.label ?? null, lastPayment: lastPay ? { date: lastPay.d.slice(0, 10), amount: lastPay.amount } : null,
      pendingPayments: pending, openActions: open, lastTelemetry: seen?.ts ?? null };
  }).filter((x) => x.stage).sort((a, b) => b.overdueDays - a.overdueDays || b.overdue - a.overdue);
  const total = rows.reduce((s, x) => s + x.overdue, 0), active = db.prepare("SELECT COUNT(*) n FROM contracts WHERE status IN ('activo','en_mora')").get().n;
  const byStage = Object.fromEntries(STAGES.map((s) => [s.id, { drivers: rows.filter((x) => x.stage === s.id).length, amount: rows.filter((x) => x.stage === s.id).reduce((t, x) => t + x.overdue, 0) }]));
  const billed = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM ledger WHERE type='cargo' AND entry_date<=?").get(today).s, paid = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM ledger WHERE type='pago'").get().s;
  return { asOf: today, kpis: { overdueTotal: total, driversInArrears: rows.length, activeContracts: active, arrearsRate: active ? rows.length / active : 0, collectionRate: billed ? Math.min(1, paid / billed) : 1 }, byStage, rows };
}

export function suggestedActions(stage) { return stage && PLAYBOOK[stage] ? Object.entries(PLAYBOOK[stage]).map(([party, actions]) => ({ party, label: PARTIES[party], actions })) : []; }
