import { purchaseOffer } from './calc.js';

export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export function createCharges(db, contractId, startDate, weeks, weekly) {
  const ins = db.prepare("INSERT INTO ledger (contract_id,type,entry_date,amount,concept,category) VALUES (?,'cargo',?,?,?,'renta')");
  for (let i = 1; i <= weeks; i++) ins.run(contractId, addDays(startDate, 7 * i), weekly, `Renta semana ${i} de ${weeks}`);
}

// Estado de cuenta: cada pago aprobado se acumula como abono (se aplica primero al canon, luego a las cuotas de compra).
export function statement(db, contractId) {
  const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(contractId);
  const rows = db.prepare('SELECT * FROM ledger WHERE contract_id=? ORDER BY entry_date, id').all(contractId);
  let bal = 0;
  const entries = rows.map((e) => {
    const debit = e.type === 'pago' ? 0 : Math.max(e.amount, 0), credit = e.type === 'pago' ? e.amount : Math.max(-e.amount, 0);
    bal += debit - credit;
    return { id: e.id, date: e.entry_date, type: e.type, category: e.category, concept: e.concept, debit, credit, balance: bal };
  });
  const sum = (f) => rows.filter(f).reduce((s, e) => s + e.amount, 0);
  const paid = sum((e) => e.type === 'pago'), adj = sum((e) => e.type === 'ajuste'), t = today();
  const rentCharged = sum((e) => e.type === 'cargo' && e.category === 'renta');
  const totalCharges = sum((e) => e.type === 'cargo');
  const dueToDate = sum((e) => e.type === 'cargo' && e.entry_date <= t);
  const overdue = Math.max(0, dueToDate + adj - paid);
  let acc = 0, next = null;
  for (const e of rows.filter((x) => x.type === 'cargo')) { acc += e.amount; if (acc + adj > paid) { next = { date: e.entry_date, amount: Math.min(e.amount, acc + adj - paid) }; break; } }
  const rentRemaining = Math.max(0, rentCharged + adj - paid);
  const weeksCovered = Math.min(c.weeks, Math.floor((paid + 1e-6) / c.weekly_payment));
  const offer = purchaseOffer({ commercialValue: c.price, discountPct: c.discount_pct, ea: c.purchase_ea });
  const eligible = !c.purchase_months && rentRemaining === 0 && overdue === 0;
  return { contract: { id: c.id, startDate: c.start_date, weeks: c.weeks, weeklyPayment: c.weekly_payment, price: c.price, status: c.status },
    entries, totals: { charged: totalCharges, paid, balance: totalCharges + adj - paid, overdue, dueToDate },
    next, weeksCovered, rentRemaining, remainingToPay: Math.max(0, totalCharges + adj - paid),
    purchase: { ...offer, exercisedMonths: c.purchase_months, eligible } };
}

export function creditPayment(db, payment, { txId, method }) {
  db.exec('BEGIN');
  try {
    const cur = db.prepare('SELECT status FROM payments WHERE id=?').get(payment.id);
    if (cur.status !== 'aprobado') {
      db.prepare("UPDATE payments SET status='aprobado', provider_tx=?, method=?, updated_at=datetime('now') WHERE id=?").run(txId ?? null, method ?? null, payment.id);
      db.prepare("INSERT OR IGNORE INTO ledger (contract_id,type,entry_date,amount,concept,payment_id) VALUES (?,'pago',?,?,?,?)")
        .run(payment.contract_id, today(), payment.amount, `Pago ${payment.reference}${method ? ` (${method})` : ''}`, payment.id);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Aplica una transacción de Wompi (webhook o consulta directa) a un pago propio. Idempotente; nunca degrada un pago aprobado.
export function applyTransaction(db, cfg, p, tx) {
  if (tx.amount_in_cents !== p.amount * 100 || tx.currency !== cfg.currency) {
    db.prepare("UPDATE payments SET status='error_monto', updated_at=datetime('now') WHERE id=? AND status<>'aprobado'").run(p.id);
    return { mismatch: true };
  }
  const map = { APPROVED: 'aprobado', DECLINED: 'rechazado', VOIDED: 'anulado', ERROR: 'error', PENDING: 'pendiente' };
  if (tx.status === 'APPROVED') creditPayment(db, p, { txId: tx.id, method: tx.payment_method_type });
  else if (map[tx.status]) db.prepare("UPDATE payments SET status=?, provider_tx=?, method=?, updated_at=datetime('now') WHERE id=? AND status<>'aprobado'").run(map[tx.status], tx.id ?? null, tx.payment_method_type ?? null, p.id);
  return { mismatch: false };
}
