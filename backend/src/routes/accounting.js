import { Router } from 'express';
import { bad, wrap } from '../lib.js';
import { allow, auditor } from './auth.js';
import { syncAccounting, post, reverse, trialBalance, aging, toCsv, isClosed } from '../accounting.js';

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(s));
const range = (q) => { const from = q.from || '1900-01-01', to = q.to || '9999-12-31'; if (!isDate(from) || !isDate(to)) throw bad('Fechas inválidas (AAAA-MM-DD)'); return [from, to]; };

export function accountingRoutes({ db, cfg }) {
  const r = Router(), audit = auditor(db), ACC = allow('contador');
  const sync = (by) => syncAccounting(db, { vatRate: cfg.accounting?.vatRate || 0, by });
  r.use('/accounting', ACC);

  r.get('/accounting/settings', (req, res) => res.json({ vatRate: cfg.accounting?.vatRate || 0, chartStatus: 'referencial: validar con el contador' }));
  r.get('/accounting/accounts', (req, res) => res.json(db.prepare('SELECT * FROM acc_accounts ORDER BY code').all()));
  r.post('/accounting/accounts', wrap((req, res) => {
    const b = req.body || {};
    if (!/^\d{4,10}$/.test(String(b.code)) || !String(b.name || '').trim() || !['activo', 'pasivo', 'patrimonio', 'ingreso', 'gasto', 'costo'].includes(b.type)) throw bad('Código (4–10 dígitos), nombre y tipo son obligatorios');
    try { db.prepare('INSERT INTO acc_accounts (code,name,type,nature,note) VALUES (?,?,?,?,?)').run(String(b.code), String(b.name).trim().slice(0, 120), b.type, ['activo', 'gasto', 'costo'].includes(b.type) ? 'D' : 'C', 'creada por usuario'); }
    catch (e) { if (/UNIQUE|PRIMARY/.test(e.message)) throw bad('La cuenta ya existe', 409); throw e; }
    audit(req, 'contab_cuenta', 'account', b.code); res.status(201).json({ ok: true });
  }));

  r.post('/accounting/sync', wrap((req, res) => { const o = sync(req.user.email); audit(req, 'contab_sync', 'accounting', null, `${o.posted} asientos, ${o.blocked} bloqueados`); res.json(o); }));

  r.get('/accounting/journal', wrap((req, res) => {
    sync(req.user.email);
    const [from, to] = range(req.query), w = ['j.entry_date BETWEEN ? AND ?'], a = [from, to];
    if (req.query.account) { w.push('j.id IN (SELECT journal_id FROM acc_lines WHERE account=?)'); a.push(String(req.query.account)); }
    if (req.query.source) { w.push('j.source=?'); a.push(String(req.query.source)); }
    const js = db.prepare(`SELECT j.* FROM acc_journal j WHERE ${w.join(' AND ')} ORDER BY j.entry_date, j.id LIMIT ?`).all(...a, Math.min(Number(req.query.limit) || 500, 2000));
    const ls = db.prepare('SELECT l.*, a.name account_name FROM acc_lines l JOIN acc_accounts a ON a.code=l.account WHERE l.journal_id=? ORDER BY l.id');
    res.json(js.map((j) => ({ ...j, lines: ls.all(j.id) })));
  }));

  r.get('/accounting/trial-balance', wrap((req, res) => {
    sync(req.user.email); const [from, to] = range(req.query), rows = trialBalance(db, from, to);
    const t = (k) => rows.reduce((s, x) => s + x[k], 0);
    res.json({ from, to, rows, totals: { debit: t('debit'), credit: t('credit'), opening: t('opening'), closing: t('closing') } });
  }));

  r.get('/accounting/ledger/:account', wrap((req, res) => {
    sync(req.user.email); const [from, to] = range(req.query), acc = db.prepare('SELECT * FROM acc_accounts WHERE code=?').get(String(req.params.account));
    if (!acc) throw bad('Cuenta no encontrada', 404);
    let bal = db.prepare('SELECT COALESCE(SUM(l.debit-l.credit),0) b FROM acc_lines l JOIN acc_journal j ON j.id=l.journal_id WHERE l.account=? AND j.entry_date<?').get(acc.code, from).b;
    const opening = bal;
    const rows = db.prepare('SELECT j.id journal_id, j.entry_date date, j.description, l.debit, l.credit, l.contract_id contractId, l.memo FROM acc_lines l JOIN acc_journal j ON j.id=l.journal_id WHERE l.account=? AND j.entry_date BETWEEN ? AND ? ORDER BY j.entry_date, j.id, l.id').all(acc.code, from, to)
      .map((x) => ({ ...x, balance: (bal += x.debit - x.credit) }));
    res.json({ account: acc, from, to, opening, rows, closing: bal });
  }));

  r.get('/accounting/aging', wrap((req, res) => {
    const rows = aging(db), keys = ['total', 'al_dia', 'd1_30', 'd31_60', 'd61_90', 'd90_mas'];
    res.json({ asOf: new Date().toISOString().slice(0, 10), rows, totals: Object.fromEntries(keys.map((k) => [k, rows.reduce((s, x) => s + x[k], 0)])) });
  }));

  r.get('/accounting/income', wrap((req, res) => {
    sync(req.user.email);
    res.json(db.prepare(`SELECT j.period, a.code, a.name, SUM(l.credit-l.debit) amount FROM acc_lines l JOIN acc_journal j ON j.id=l.journal_id JOIN acc_accounts a ON a.code=l.account
      WHERE a.type='ingreso' GROUP BY j.period, a.code ORDER BY j.period, a.code`).all());
  }));

  // Conciliación: recaudo aprobado (pagos) vs. banco contabilizado y saldo contable de inventario vs. valorización de existencias.
  r.get('/accounting/reconciliation', wrap((req, res) => {
    sync(req.user.email);
    const bal = (code) => db.prepare('SELECT COALESCE(SUM(debit-credit),0) b FROM acc_lines WHERE account=?').get(code).b;
    const paid = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM payments WHERE status='aprobado'").get().s;
    const stock = db.prepare('SELECT COALESCE(SUM(s.qty*p.unit_cost),0) v FROM part_stock s JOIN parts p ON p.id=s.part_id').get().v;
    const byDay = db.prepare("SELECT substr(updated_at,1,10) day, COALESCE(method,'n/d') method, COUNT(*) n, SUM(amount) amount FROM payments WHERE status='aprobado' GROUP BY day, method ORDER BY day").all();
    res.json({ recaudo: { pagosAprobados: paid, bancoContable: bal('111005'), diferencia: paid - bal('111005') },
      inventario: { existenciasValoradas: stock, saldoContable: bal('143505'), diferencia: stock - bal('143505'), nota: 'valorización a costo vigente; el costo promedio ponderado está pendiente' }, recaudoPorDia: byDay });
  }));

  // Asientos manuales y reversos (nunca se borran asientos).
  r.post('/accounting/entries', wrap((req, res) => {
    const b = req.body || {};
    if (String(b.description || '').trim().length < 5) throw bad('La descripción es obligatoria (mín. 5 caracteres)');
    db.exec('BEGIN');
    try {
      const id = post(db, { date: b.date, description: b.description, source: 'manual', createdBy: req.user.email,
        lines: (Array.isArray(b.lines) ? b.lines : []).slice(0, 50).map((l) => ({ account: String(l.account), debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, contractId: l.contractId ? Number(l.contractId) : null, memo: l.memo })) });
      db.exec('COMMIT'); audit(req, 'contab_asiento', 'journal', id); res.status(201).json({ id });
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }));
  r.post('/accounting/entries/:id/reverse', wrap((req, res) => {
    db.exec('BEGIN');
    try { const id = reverse(db, Number(req.params.id), { date: isDate(req.body?.date) ? req.body.date : undefined, createdBy: req.user.email }); db.exec('COMMIT'); audit(req, 'contab_reverso', 'journal', req.params.id); res.status(201).json({ id }); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }));

  // Periodos: cerrado = no admite asientos; reabrir solo admin.
  r.get('/accounting/periods', (req, res) => res.json(db.prepare('SELECT * FROM acc_periods ORDER BY period').all()));
  r.post('/accounting/periods/:p/close', wrap((req, res) => {
    const p = String(req.params.p); if (!/^\d{4}-\d{2}$/.test(p)) throw bad('Periodo AAAA-MM');
    sync(req.user.email);
    const x = db.prepare('SELECT COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) c FROM acc_lines l JOIN acc_journal j ON j.id=l.journal_id WHERE j.period=?').get(p);
    if (x.d !== x.c) throw bad('El periodo está descuadrado', 409);
    db.prepare("INSERT INTO acc_periods (period,status,changed_by,changed_at) VALUES (?, 'cerrado', ?, datetime('now')) ON CONFLICT(period) DO UPDATE SET status='cerrado', changed_by=excluded.changed_by, changed_at=excluded.changed_at").run(p, req.user.email);
    audit(req, 'contab_cierre', 'period', p); res.json({ period: p, status: 'cerrado' });
  }));
  r.post('/accounting/periods/:p/reopen', wrap((req, res) => {
    if (req.user.role !== 'admin') throw bad('Solo un administrador reabre periodos', 403);
    if (String(req.body?.reason || '').trim().length < 5) throw bad('Indica el motivo de la reapertura');
    db.prepare("INSERT INTO acc_periods (period,status,changed_by,changed_at) VALUES (?, 'abierto', ?, datetime('now')) ON CONFLICT(period) DO UPDATE SET status='abierto', changed_by=excluded.changed_by, changed_at=excluded.changed_at").run(req.params.p, req.user.email);
    audit(req, 'contab_reapertura', 'period', req.params.p, String(req.body.reason).slice(0, 200)); res.json({ period: req.params.p, status: 'abierto' });
  }));

  r.get('/accounting/export/journal.csv', wrap((req, res) => {
    sync(req.user.email); const [from, to] = range(req.query);
    const rows = db.prepare(`SELECT j.id asiento, j.entry_date fecha, j.period periodo, j.source origen, j.description descripcion, l.account cuenta, a.name nombre_cuenta, l.debit debito, l.credit credito, l.contract_id contrato
      FROM acc_lines l JOIN acc_journal j ON j.id=l.journal_id JOIN acc_accounts a ON a.code=l.account WHERE j.entry_date BETWEEN ? AND ? ORDER BY j.entry_date, j.id, l.id`).all(from, to);
    audit(req, 'contab_exportar', 'journal', null, `${rows.length} líneas`);
    res.set({ 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="libro-diario.csv"' });
    res.send(toCsv(rows, ['asiento', 'fecha', 'periodo', 'origen', 'descripcion', 'cuenta', 'nombre_cuenta', 'debito', 'credito', 'contrato']));
  }));
  return r;
}
