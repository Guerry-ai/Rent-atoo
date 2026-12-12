// Conciliación y auditoría de pagos: cruza el reporte de Wompi con los pagos del sistema y verifica la integridad interna
// (pago aprobado ↔ abono en el estado de cuenta ↔ banco contable).
import crypto from 'node:crypto';
import { bad } from './lib.js';
import { mapWompiStatus } from './integrations.js';

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const ALIAS = {
  reference: ['referencia', 'reference', 'ref', 'referencia de pago'],
  id: ['id', 'id transaccion', 'transaction id', 'transaction_id', 'id de transaccion'],
  amount: ['monto', 'amount', 'valor', 'valor total', 'amount_in_cents', 'monto en centavos'],
  status: ['estado', 'status', 'estado de la transaccion'],
  date: ['fecha', 'date', 'created_at', 'fecha de creacion', 'fecha de la transaccion'],
  method: ['metodo de pago', 'payment_method', 'payment_method_type', 'medio de pago', 'metodo'],
};

export function parseCsv(text, delimiter) {
  const src = String(text).replace(/^﻿/, '');
  const first = src.split(/\r?\n/, 1)[0];
  const d = delimiter || (first.split(';').length > first.split(',').length ? ';' : ',');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === d) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); if (row.some((x) => x.trim() !== '')) rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

// Importes en COP: admite "1.560.000", "1,560,000", "1560000.00" o centavos (columna *_in_cents).
export function parseAmount(raw, cents = false) {
  let s = String(raw ?? '').replace(/[^\d.,-]/g, '');
  if (!s) return null;
  const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
  if (lastDot > -1 && lastComma > -1) s = lastDot > lastComma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
  else if (lastComma > -1) s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  else if (lastDot > -1 && !/\.\d{1,2}$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s); if (!Number.isFinite(n)) return null;
  return Math.round(cents ? n / 100 : n);
}

export function parseWompiReport(text) {
  const rows = parseCsv(text); if (rows.length < 2) throw bad('El archivo no contiene filas', 422);
  const head = rows[0].map(norm), col = {};
  for (const [k, names] of Object.entries(ALIAS)) col[k] = head.findIndex((h) => names.includes(h));
  if (col.reference < 0 || col.amount < 0 || col.status < 0) throw bad('El reporte debe incluir columnas de referencia, monto y estado', 422);
  const cents = /cents|centavos/.test(head[col.amount]);
  return rows.slice(1).map((r, i) => ({
    line: i + 2, reference: String(r[col.reference] ?? '').trim(), id: col.id >= 0 ? String(r[col.id] ?? '').trim() || null : null,
    amount: parseAmount(r[col.amount], cents), rawStatus: String(r[col.status] ?? '').trim(),
    status: mapWompiStatus(String(r[col.status] ?? '').trim()) ?? (({ aprobada: 'aprobado', aprobado: 'aprobado', rechazada: 'rechazado', anulada: 'anulado', pendiente: 'pendiente', error: 'error' })[norm(r[col.status])] ?? null),
    date: col.date >= 0 ? String(r[col.date] ?? '').trim() : null,
  })).filter((r) => r.reference);
}

const SEVERITY = { conciliado: 'ok', monto_diferente: 'alta', aprobado_sin_acreditar: 'alta', acreditado_sin_aprobacion: 'critica', no_en_sistema: 'media', no_en_wompi: 'alta',
  duplicado_en_wompi: 'media', estado_invalido: 'media' };

// Cruza el reporte con los pagos propios. `from`/`to` (AAAA-MM-DD) acotan los pagos propios que deben aparecer en el reporte.
export function reconcile(db, rows, { from = '0000-01-01', to = '9999-12-31' } = {}) {
  const items = [], seen = new Map();
  for (const r of rows) seen.set(r.reference, (seen.get(r.reference) || 0) + 1);
  const dup = new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
  const done = new Set();
  for (const r of rows) {
    const p = db.prepare('SELECT * FROM payments WHERE reference=?').get(r.reference);
    const base = { reference: r.reference, their_amount: r.amount, their_status: r.status ?? r.rawStatus, their_id: r.id, our_amount: p?.amount ?? null, our_status: p?.status ?? null, payment_id: p?.id ?? null };
    let status, note = null;
    if (!r.status || r.amount == null) { status = 'estado_invalido'; note = `Fila ${r.line}: estado o monto no reconocido`; }
    else if (dup.has(r.reference) && done.has(r.reference)) { status = 'duplicado_en_wompi'; note = 'La referencia aparece más de una vez en el reporte'; }
    else if (!p) { status = 'no_en_sistema'; note = r.status === 'aprobado' ? 'Wompi la reporta aprobada y no existe en el sistema' : 'Referencia desconocida'; }
    else if (r.status === 'aprobado' && p.status !== 'aprobado') { status = 'aprobado_sin_acreditar'; note = r.amount === p.amount ? 'Aprobada en Wompi y no acreditada (¿webhook perdido?)' : 'Aprobada en Wompi con monto distinto y no acreditada'; }
    else if (p.status === 'aprobado' && r.status !== 'aprobado') { status = 'acreditado_sin_aprobacion'; note = `Acreditada en el sistema pero Wompi la reporta ${r.status}`; }
    else if (r.amount !== p.amount) { status = 'monto_diferente'; note = `Sistema ${p.amount} vs Wompi ${r.amount}`; }
    else if (p.status === 'aprobado' && r.id && p.provider_tx && r.id !== p.provider_tx) { status = 'estado_invalido'; note = 'El ID de transacción difiere del registrado'; }
    else status = 'conciliado';
    done.add(r.reference);
    items.push({ ...base, status, severity: SEVERITY[status], note });
  }
  // Pagos propios aprobados del periodo que no están en el reporte
  const inFile = new Set(rows.map((r) => r.reference));
  for (const p of db.prepare("SELECT * FROM payments WHERE status='aprobado' AND substr(updated_at,1,10) BETWEEN ? AND ?").all(from, to))
    if (!inFile.has(p.reference)) items.push({ reference: p.reference, status: 'no_en_wompi', severity: SEVERITY.no_en_wompi, our_amount: p.amount, their_amount: null, our_status: p.status, their_status: null, their_id: null, payment_id: p.id, note: 'Acreditada en el sistema y ausente del reporte' });
  // Una misma transacción de Wompi acreditada en dos pagos
  for (const d of db.prepare("SELECT provider_tx FROM payments WHERE provider_tx IS NOT NULL AND provider_tx<>'SIM' GROUP BY provider_tx HAVING COUNT(*)>1").all())
    for (const p of db.prepare('SELECT * FROM payments WHERE provider_tx=?').all(d.provider_tx))
      items.push({ reference: p.reference, status: 'duplicado_en_wompi', severity: 'critica', our_amount: p.amount, their_amount: null, our_status: p.status, their_status: null, their_id: d.provider_tx, payment_id: p.id, note: 'La misma transacción está asociada a varios pagos' });
  return items;
}

export function saveRun(db, { source, fileName = null, text = null, from, to, items, by }) {
  const summary = {}; for (const i of items) summary[i.status] = (summary[i.status] || 0) + 1;
  db.exec('BEGIN');
  try {
    const id = Number(db.prepare('INSERT INTO recon_runs (source,file_name,file_sha256,period_from,period_to,summary,created_by) VALUES (?,?,?,?,?,?,?)')
      .run(source, fileName, text ? crypto.createHash('sha256').update(text).digest('hex') : null, from ?? null, to ?? null, JSON.stringify(summary), by).lastInsertRowid);
    const ins = db.prepare('INSERT INTO recon_items (run_id,reference,status,severity,our_amount,their_amount,our_status,their_status,their_id,payment_id,note) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    for (const i of items) ins.run(id, i.reference, i.status, i.severity, i.our_amount, i.their_amount, i.our_status, i.their_status, i.their_id, i.payment_id, i.note);
    db.exec('COMMIT'); return { id, summary };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Auditoría de integridad interna (sin archivo externo).
export function auditPayments(db, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const f = [];
  const add = (code, severity, rows, text) => { if (rows.length) f.push({ code, severity, count: rows.length, text, sample: rows.slice(0, 20) }); };
  add('aprobado_sin_abono', 'critica', db.prepare("SELECT p.reference, p.amount, p.contract_id contractId FROM payments p WHERE p.status='aprobado' AND NOT EXISTS (SELECT 1 FROM ledger l WHERE l.payment_id=p.id)").all(), 'Pago aprobado sin abono en el estado de cuenta');
  add('abono_sin_pago', 'alta', db.prepare("SELECT l.id ledgerId, l.contract_id contractId, l.amount, l.concept FROM ledger l WHERE l.type='pago' AND l.payment_id IS NULL").all(), 'Abono en el estado de cuenta sin pago en línea asociado (registro manual)');
  add('abono_monto_distinto', 'critica', db.prepare("SELECT p.reference, p.amount, l.amount ledgerAmount FROM payments p JOIN ledger l ON l.payment_id=p.id WHERE l.amount<>p.amount").all(), 'El abono no coincide con el monto del pago');
  add('abono_pago_no_aprobado', 'critica', db.prepare("SELECT p.reference, p.status, p.amount FROM payments p JOIN ledger l ON l.payment_id=p.id WHERE p.status<>'aprobado'").all(), 'Abono acreditado a un pago que no está aprobado');
  add('pendiente_antiguo', 'media', db.prepare("SELECT reference, amount, created_at FROM payments WHERE status='pendiente' AND created_at < datetime(?, '-3 days')").all(`${today} 00:00:00`), 'Pagos pendientes por más de 3 días (consultar a Wompi)');
  add('error_monto', 'alta', db.prepare("SELECT reference, amount FROM payments WHERE status='error_monto'").all(), 'Pagos con monto o moneda distinto al reportado por Wompi');
  add('simulados', 'alta', db.prepare("SELECT reference, amount FROM payments WHERE provider_tx='SIM'").all(), 'Pagos simulados (solo pruebas) presentes en la base');
  const net = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM ledger WHERE type='pago'").get().s, appr = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM payments WHERE status='aprobado'").get().s;
  return { findings: f, totals: { abonosEstadoCuenta: net, pagosAprobados: appr, diferencia: net - appr }, ok: f.filter((x) => x.severity !== 'media').length === 0 };
}
