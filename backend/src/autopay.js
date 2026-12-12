// Recaudo automático (débito recurrente). El conductor autoriza un tope por cobro; el sistema cobra solo lo vencido, nunca por adelantado.
// Reintentos: hasta 3 intentos espaciados 2 días; luego se suspende y se notifica. La autorización es un mandato de pago (texto versionado + hash + fecha + IP).
import crypto from 'node:crypto';
import { bad, newToken } from './lib.js';
import { statement, applyTransaction, addDays } from './finance.js';
import { mapWompiStatus, logEvent } from './integrations.js';

export const AUTOPAY_VERSION = 'autopago-v1';
export const autopayText = (cfg, maxAmount) => `Autorizo a ${cfg.company?.name || '[RAZÓN SOCIAL]'} a debitar de mi medio de pago registrado en Wompi, de forma recurrente, `
  + `únicamente los valores vencidos de mi contrato de renta con opción de compra, hasta un máximo de $${Number(maxAmount).toLocaleString('es-CO')} COP por cobro. `
  + 'Puedo revocar esta autorización en cualquier momento desde la aplicación; la revocación aplica a cobros futuros. Los cobros se informan por los canales que yo haya habilitado.';
const MAX_TRIES = 3;

export async function enroll(ctx, contract, { cardToken, acceptanceToken, maxAmount, accept, ip, simulate = false }) {
  const { db, cfg, wompi } = ctx;
  if (accept !== true) throw bad('Debes aceptar la autorización de débito automático');
  const max = Number(maxAmount);
  if (!Number.isInteger(max) || max < 50000 || max > 5000000) throw bad('El tope por cobro debe estar entre $50.000 y $5.000.000');
  if (max < contract.weekly_payment) throw bad('El tope por cobro no puede ser menor al canon semanal');
  const app = db.prepare('SELECT email FROM applications WHERE id=?').get(contract.application_id);
  let src;
  if (wompi) { if (!cardToken || !acceptanceToken) throw bad('Faltan cardToken y acceptanceToken de Wompi'); src = await wompi.createSource({ cardToken, acceptanceToken, email: app.email }); }
  else if (simulate) src = { id: 'SIM-' + newToken().slice(0, 8), label: '····0000' };
  else throw bad('Recaudo automático no configurado', 503);
  const sha = crypto.createHash('sha256').update(`${AUTOPAY_VERSION}|${autopayText(cfg, max)}`).digest('hex');
  db.prepare(`INSERT INTO autopay (contract_id,source_id,source_label,status,max_amount,consent_sha,accepted_at,accepted_ip,fails,next_try,last_error,cancelled_at)
    VALUES (?,?,?,'activo',?,?,datetime('now'),?,0,NULL,NULL,NULL) ON CONFLICT(contract_id) DO UPDATE SET source_id=excluded.source_id, source_label=excluded.source_label, status='activo',
    max_amount=excluded.max_amount, consent_sha=excluded.consent_sha, accepted_at=excluded.accepted_at, accepted_ip=excluded.accepted_ip, fails=0, next_try=NULL, last_error=NULL, cancelled_at=NULL`)
    .run(contract.id, src.id, src.label ?? null, max, sha, ip ?? null);
  return view(db, contract.id);
}

export function cancel(db, contractId) {
  db.prepare("UPDATE autopay SET status='cancelado', cancelled_at=datetime('now') WHERE contract_id=? AND status<>'cancelado'").run(contractId);
  return view(db, contractId);
}

export const view = (db, contractId) => {
  const a = db.prepare('SELECT contract_id, source_label, status, max_amount, accepted_at, fails, next_try, last_attempt_at, last_error, cancelled_at, consent_sha FROM autopay WHERE contract_id=?').get(contractId);
  return a ? { contractId: a.contract_id, status: a.status, card: a.source_label, maxAmount: a.max_amount, acceptedAt: a.accepted_at, fails: a.fails, nextTry: a.next_try,
    lastAttemptAt: a.last_attempt_at, lastError: a.last_error, cancelledAt: a.cancelled_at, consentSha: a.consent_sha } : null;
};

// Cobra lo vencido a cada contrato con autopago activo. Idempotente por día: no repite mientras haya un cobro automático pendiente.
export async function runAutopay(ctx, today = new Date().toISOString().slice(0, 10)) {
  const { db, cfg, wompi } = ctx, out = { checked: 0, charged: 0, approved: 0, pending: 0, failed: 0, suspended: 0, skipped: 0 };
  const rows = db.prepare("SELECT a.*, c.status cstatus, p.email FROM autopay a JOIN contracts c ON c.id=a.contract_id JOIN applications p ON p.id=c.application_id WHERE a.status='activo'").all();
  for (const a of rows) {
    out.checked++;
    if (!['activo', 'en_mora'].includes(a.cstatus) || (a.next_try && a.next_try > today)) { out.skipped++; continue; }
    const st = statement(db, a.contract_id), due = Math.min(st.totals.overdue, a.max_amount, st.remainingToPay);
    if (due < 5000) { out.skipped++; continue; }
    if (db.prepare("SELECT 1 FROM payments WHERE contract_id=? AND source='autopago' AND status='pendiente'").get(a.contract_id)) { out.skipped++; continue; }
    const reference = `AP${a.contract_id}-${Date.now().toString(36)}-${newToken().slice(0, 6)}`.toUpperCase();
    const pid = Number(db.prepare("INSERT INTO payments (contract_id,reference,amount,source) VALUES (?,?,?,'autopago')").run(a.contract_id, reference, due).lastInsertRowid);
    const p = { id: pid, contract_id: a.contract_id, reference, amount: due };
    out.charged++;
    let status = 'error', err = null;
    try {
      let tx;
      if (wompi) tx = await wompi.charge({ reference, amount: due, email: a.email, sourceId: a.source_id });
      else if (cfg.payments.simulate && String(a.source_id).startsWith('SIM-')) tx = { id: 'SIM-' + reference, status: 'APPROVED', amount_in_cents: due * 100, currency: cfg.currency, payment_method_type: 'AUTOPAGO_SIMULADO' };
      else throw new Error('Pasarela no configurada');
      if (!mapWompiStatus(tx?.status)) throw new Error('Respuesta de la pasarela sin estado');
      applyTransaction(db, cfg, p, { ...tx, amount_in_cents: tx.amount_in_cents ?? due * 100, currency: tx.currency ?? cfg.currency });
      status = db.prepare('SELECT status FROM payments WHERE id=?').get(pid).status;
    } catch (e) { err = e.message; db.prepare("UPDATE payments SET status='error', updated_at=datetime('now') WHERE id=? AND status<>'aprobado'").run(pid); }
    if (status === 'aprobado') { out.approved++; db.prepare("UPDATE autopay SET fails=0, next_try=NULL, last_error=NULL, last_attempt_at=datetime('now') WHERE contract_id=?").run(a.contract_id); }
    else if (status === 'pendiente') { out.pending++; db.prepare("UPDATE autopay SET last_attempt_at=datetime('now'), last_error=NULL WHERE contract_id=?").run(a.contract_id); }
    else {
      out.failed++; const fails = a.fails + 1, suspend = fails >= MAX_TRIES;
      if (suspend) out.suspended++;
      db.prepare('UPDATE autopay SET fails=?, next_try=?, last_error=?, last_attempt_at=datetime(\'now\'), status=? WHERE contract_id=?')
        .run(fails, suspend ? null : addDays(today, 2), (err || `Cobro ${status}`).slice(0, 200), suspend ? 'suspendido' : 'activo', a.contract_id);
      logEvent(db, { provider: 'wompi', direction: 'out', kind: 'autopago_fallido', status: 'error', ref: reference, detail: err || status });
    }
  }
  return out;
}
