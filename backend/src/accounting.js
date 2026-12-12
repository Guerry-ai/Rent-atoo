// Contabilidad por partida doble generada a partir de los hechos económicos del sistema (estado de cuenta, pagos, inventario de repuestos).
// El plan de cuentas es REFERENCIAL (estructura tipo PUC): el contador debe validarlo/mapearlo antes de uso oficial.
import { bad } from './lib.js';

export const CHART = [
  ['111005', 'Bancos – recaudo (Wompi/PSE)', 'activo', 'D'],
  ['130505', 'Clientes – canon de arrendamiento', 'activo', 'D'],
  ['130510', 'Clientes – cuotas de opción de compra', 'activo', 'D'],
  ['130515', 'Clientes – repuestos y servicios a cargo del cliente', 'activo', 'D'],
  ['143505', 'Inventario de repuestos', 'activo', 'D'],
  ['220505', 'Proveedores nacionales', 'pasivo', 'C'],
  ['240805', 'IVA generado por pagar', 'pasivo', 'C'],
  ['270505', 'Ingresos diferidos – opción de compra (tratamiento por definir)', 'pasivo', 'C'],
  ['280505', 'Anticipos recibidos de clientes', 'pasivo', 'C'],
  ['413595', 'Ingresos por arrendamiento de vehículos', 'ingreso', 'C'],
  ['429595', 'Otros ingresos (ajustes y sobrantes)', 'ingreso', 'C'],
  ['514510', 'Mantenimiento de vehículos – repuestos', 'gasto', 'D'],
  ['519560', 'Garantías – repuestos', 'gasto', 'D'],
  ['539595', 'Gastos diversos (ajustes de cartera, bajas de inventario)', 'gasto', 'D'],
];
export const A = { BANCO: '111005', CXC_RENTA: '130505', CXC_COMPRA: '130510', CXC_CLIENTE: '130515', INV: '143505', PROV: '220505', IVA: '240805', DIF_COMPRA: '270505',
  ANTICIPO: '280505', ING_RENTA: '413595', OTROS_ING: '429595', MANT: '514510', GARANTIA: '519560', DIVERSOS: '539595' };

export function seedChart(db) {
  const ins = db.prepare('INSERT OR IGNORE INTO acc_accounts (code,name,type,nature,note) VALUES (?,?,?,?,?)');
  for (const [c, n, t, nat] of CHART) ins.run(c, n, t, nat, 'referencial');
}

const periodOf = (d) => d.slice(0, 7);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
export const isClosed = (db, period) => db.prepare("SELECT status FROM acc_periods WHERE period=?").get(period)?.status === 'cerrado';

// Registra un asiento balanceado. Lanza si el periodo está cerrado o el asiento no cuadra.
export function post(db, { date, description, source, sourceRef = null, createdBy = null, reversedOf = null, lines }) {
  if (!isDate(date)) throw bad('Fecha inválida');
  const ls = lines.filter((l) => (l.debit || 0) + (l.credit || 0) > 0);
  if (ls.length < 2) throw bad('El asiento requiere al menos dos líneas con valor');
  let d = 0, c = 0;
  for (const l of ls) {
    const dv = l.debit || 0, cv = l.credit || 0;
    if (!Number.isInteger(dv) || !Number.isInteger(cv) || dv < 0 || cv < 0 || (dv > 0 && cv > 0)) throw bad('Cada línea debe tener un solo valor entero positivo (débito o crédito)');
    if (!db.prepare('SELECT 1 FROM acc_accounts WHERE code=? AND active=1').get(l.account)) throw bad(`Cuenta inexistente o inactiva: ${l.account}`);
    d += dv; c += cv;
  }
  if (d !== c) throw bad(`Asiento descuadrado: débitos ${d} ≠ créditos ${c}`);
  const period = periodOf(date);
  if (isClosed(db, period)) throw bad(`El periodo ${period} está cerrado`, 409);
  const id = Number(db.prepare('INSERT INTO acc_journal (entry_date,period,description,source,source_ref,reversed_of,created_by) VALUES (?,?,?,?,?,?,?)')
    .run(date, period, String(description).slice(0, 200), source, sourceRef, reversedOf, createdBy).lastInsertRowid);
  const ins = db.prepare('INSERT INTO acc_lines (journal_id,account,debit,credit,contract_id,memo) VALUES (?,?,?,?,?,?)');
  for (const l of ls) ins.run(id, l.account, l.debit || 0, l.credit || 0, l.contractId ?? null, l.memo ? String(l.memo).slice(0, 120) : null);
  return id;
}

export function reverse(db, id, { date, createdBy }) {
  const j = db.prepare('SELECT * FROM acc_journal WHERE id=?').get(id);
  if (!j) throw bad('Asiento no encontrado', 404);
  if (j.reversed_of) throw bad('No se reversa un asiento de reverso', 409);
  if (db.prepare('SELECT 1 FROM acc_journal WHERE reversed_of=?').get(id)) throw bad('El asiento ya fue reversado', 409);
  const lines = db.prepare('SELECT * FROM acc_lines WHERE journal_id=?').all(id).map((l) => ({ account: l.account, debit: l.credit, credit: l.debit, contractId: l.contract_id, memo: l.memo }));
  return post(db, { date: date || j.entry_date, description: `Reverso del asiento ${id}: ${j.description}`, source: 'reverso', sourceRef: null, createdBy, reversedOf: id, lines });
}

const balance = (db, contractId, account) => db.prepare('SELECT COALESCE(SUM(debit)-SUM(credit),0) b FROM acc_lines WHERE contract_id=? AND account=?').get(contractId, account).b;

// Genera los asientos de los hechos económicos aún no contabilizados. Idempotente (source+source_ref únicos).
// Devuelve { posted, blocked }: blocked = hechos en periodos cerrados (no se contabilizan hasta reabrir).
export function syncAccounting(db, { vatRate = 0, today = new Date().toISOString().slice(0, 10), by = 'sistema' } = {}) {
  const out = { posted: 0, blocked: 0 };
  const run = (fn) => {
    db.exec('BEGIN');
    try { fn(); db.exec('COMMIT'); out.posted++; }
    catch (e) { db.exec('ROLLBACK'); if (e.status === 409) out.blocked++; else throw e; }
  };
  const base = (amt) => (vatRate > 0 ? Math.round(amt / (1 + vatRate)) : amt);

  const rows = db.prepare(`SELECT l.* FROM ledger l WHERE NOT EXISTS (SELECT 1 FROM acc_journal j WHERE j.source='ledger' AND j.source_ref=CAST(l.id AS TEXT))
    AND (l.type<>'cargo' OR l.entry_date<=?) ORDER BY l.entry_date, l.id`).all(today);
  for (const e of rows) run(() => {
    const k = e.contract_id, lines = [], amt = Math.abs(e.amount);
    const advance = () => -balance(db, k, A.ANTICIPO);
    // aplicación de anticipos a la cartera recién causada
    const applyAdvance = (acct, due) => { const a = Math.min(Math.max(advance(), 0), due); if (a > 0) lines.push({ account: A.ANTICIPO, debit: a, contractId: k, memo: 'aplicación de anticipo' }, { account: acct, credit: a, contractId: k }); };
    if (e.type === 'cargo' && e.category === 'compra') {
      lines.push({ account: A.CXC_COMPRA, debit: amt, contractId: k, memo: e.concept }, { account: A.DIF_COMPRA, credit: amt, contractId: k });
      applyAdvance(A.CXC_COMPRA, amt + Math.max(balance(db, k, A.CXC_COMPRA), 0));
    } else if (e.type === 'cargo' || (e.type === 'ajuste' && e.amount > 0)) {
      const rev = e.type === 'cargo' ? A.ING_RENTA : A.OTROS_ING, b = e.type === 'cargo' ? base(amt) : amt, iva = amt - b;
      lines.push({ account: A.CXC_RENTA, debit: amt, contractId: k, memo: e.concept }, { account: rev, credit: b, contractId: k });
      if (iva > 0) lines.push({ account: A.IVA, credit: iva, contractId: k });
      applyAdvance(A.CXC_RENTA, amt + Math.max(balance(db, k, A.CXC_RENTA), 0));
    } else if (e.type === 'ajuste') {
      lines.push({ account: A.DIVERSOS, debit: amt, contractId: k, memo: e.concept }, { account: A.CXC_RENTA, credit: amt, contractId: k });
    } else { // pago: primero canon, luego cuotas de compra, el resto queda como anticipo
      let rem = amt;
      const x = Math.min(rem, Math.max(balance(db, k, A.CXC_RENTA), 0)); rem -= x;
      const y = Math.min(rem, Math.max(balance(db, k, A.CXC_COMPRA), 0)); rem -= y;
      lines.push({ account: A.BANCO, debit: amt, contractId: k, memo: e.concept });
      if (x) lines.push({ account: A.CXC_RENTA, credit: x, contractId: k });
      if (y) lines.push({ account: A.CXC_COMPRA, credit: y, contractId: k });
      if (rem) lines.push({ account: A.ANTICIPO, credit: rem, contractId: k, memo: 'pago anticipado' });
    }
    post(db, { date: e.entry_date, description: `${e.type} contrato #${k}: ${e.concept}`, source: 'ledger', sourceRef: String(e.id), createdBy: by, lines });
  });

  const mv = db.prepare(`SELECT m.*, COALESCE(m.unit_cost, p.unit_cost) cost FROM part_movements m JOIN parts p ON p.id=m.part_id
    WHERE m.reason NOT IN ('traslado_salida','traslado_entrada') AND NOT EXISTS (SELECT 1 FROM acc_journal j WHERE j.source='inventario' AND j.source_ref=CAST(m.id AS TEXT)) ORDER BY m.id`).all();
  for (const m of mv) {
    const v = Math.abs(m.delta) * (m.cost || 0); if (!v) continue;
    const counter = m.reason === 'entrada' ? A.PROV : m.reason === 'consumo_garantia' ? A.GARANTIA : m.reason === 'consumo_mantenimiento' ? A.MANT
      : m.reason === 'consumo_cliente' ? A.CXC_CLIENTE : m.delta > 0 ? A.OTROS_ING : A.DIVERSOS;
    run(() => post(db, { date: m.created_at.slice(0, 10), description: `Inventario ${m.reason} parte #${m.part_id} × ${Math.abs(m.delta)}${m.ref ? ` (${m.ref})` : ''}`, source: 'inventario', sourceRef: String(m.id), createdBy: by,
      lines: m.delta > 0 ? [{ account: A.INV, debit: v }, { account: counter, credit: v }] : [{ account: counter, debit: v }, { account: A.INV, credit: v }] }));
  }
  return out;
}

// ---------- Reportes ----------
export function trialBalance(db, from, to) {
  return db.prepare(`SELECT a.code, a.name, a.type, a.nature,
      COALESCE(SUM(CASE WHEN j.entry_date < ? THEN l.debit - l.credit END),0) opening,
      COALESCE(SUM(CASE WHEN j.entry_date BETWEEN ? AND ? THEN l.debit END),0) debit,
      COALESCE(SUM(CASE WHEN j.entry_date BETWEEN ? AND ? THEN l.credit END),0) credit,
      COALESCE(SUM(CASE WHEN j.entry_date <= ? THEN l.debit - l.credit END),0) closing
    FROM acc_accounts a LEFT JOIN acc_lines l ON l.account=a.code LEFT JOIN acc_journal j ON j.id=l.journal_id GROUP BY a.code ORDER BY a.code`).all(from, from, to, from, to, to)
    .filter((r) => r.opening || r.debit || r.credit || r.closing);
}

// Cartera por edad: la antigüedad se mide desde el vencimiento de cada cargo, aplicando abonos y ajustes de forma FIFO.
export function aging(db, today = new Date().toISOString().slice(0, 10)) {
  const days = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 864e5);
  const out = [];
  for (const c of db.prepare("SELECT c.id, a.full_name, u.plate FROM contracts c JOIN applications a ON a.id=c.application_id JOIN units u ON u.id=c.unit_id WHERE c.status IN ('activo','en_mora')").all()) {
    const rows = db.prepare('SELECT * FROM ledger WHERE contract_id=? ORDER BY entry_date, id').all(c.id);
    let credit = rows.filter((r) => r.type === 'pago').reduce((s, r) => s + r.amount, 0) + rows.filter((r) => r.type === 'ajuste' && r.amount < 0).reduce((s, r) => s - r.amount, 0);
    const b = { al_dia: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_mas: 0 };
    for (const r of rows.filter((x) => (x.type === 'cargo' || (x.type === 'ajuste' && x.amount > 0)) && x.entry_date <= today)) {
      const use = Math.min(credit, r.amount); credit -= use; const open = r.amount - use; if (!open) continue;
      const d = days(r.entry_date, today);
      b[d <= 0 ? 'al_dia' : d <= 30 ? 'd1_30' : d <= 60 ? 'd31_60' : d <= 90 ? 'd61_90' : 'd90_mas'] += open;
    }
    const total = Object.values(b).reduce((s, v) => s + v, 0);
    if (total) out.push({ contractId: c.id, holder: c.full_name, plate: c.plate, total, ...b });
  }
  return out;
}

export const csvCell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const toCsv = (rows, cols) => '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
