import { Router } from 'express';
import { bad, wrap } from '../lib.js';
import { allow, auditor } from './auth.js';
import { portfolio, suggestedActions, PARTIES, STAGES } from '../collections.js';
import { statement } from '../finance.js';

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(s));

// Vista gerencial: cartera vencida por conductor y acciones a seguir por cada parte.
export function managementRoutes({ db }) {
  const r = Router(), audit = auditor(db), READ = allow('gerente', 'analista'), ACT = allow('gerente', 'analista');
  r.get('/management/portfolio', READ, wrap((req, res) => res.json({ ...portfolio(db), stages: STAGES.map(({ id, label, from, to }) => ({ id, label, from, to: Number.isFinite(to) ? to : null })) })));

  r.get('/management/drivers/:id', READ, wrap((req, res) => {
    const id = Number(req.params.id);
    const row = portfolio(db).rows.find((x) => x.contractId === id);
    const c = db.prepare(`SELECT c.id, c.start_date, c.weekly_payment, c.status, a.full_name, a.phone, a.email, u.plate, v.model FROM contracts c JOIN applications a ON a.id=c.application_id
      JOIN units u ON u.id=c.unit_id JOIN vehicles v ON v.id=u.vehicle_id WHERE c.id=?`).get(id);
    if (!c) throw bad('Contrato no encontrado', 404);
    const st = statement(db, id);
    res.json({ contract: c, delinquency: row ?? null, totals: st.totals, weeksCovered: st.weeksCovered,
      payments: db.prepare('SELECT reference,amount,status,method,created_at createdAt FROM payments WHERE contract_id=? ORDER BY id DESC LIMIT 30').all(id),
      suggested: suggestedActions(row?.stage), actions: db.prepare('SELECT * FROM collection_actions WHERE contract_id=? ORDER BY id DESC LIMIT 100').all(id),
      telemetry: db.prepare('SELECT t.ts, t.soc, t.odometer FROM telemetry_last t JOIN contracts k ON k.unit_id=t.unit_id WHERE k.id=?').get(id) ?? null });
  }));

  // Registro y seguimiento de acciones por parte (queda en el expediente del contrato).
  r.post('/management/actions', ACT, wrap((req, res) => {
    const b = req.body || {};
    if (!db.prepare('SELECT 1 FROM contracts WHERE id=?').get(Number(b.contractId))) throw bad('Contrato no encontrado', 404);
    if (!PARTIES[b.party]) throw bad(`Parte inválida (${Object.keys(PARTIES).join(', ')})`);
    if (String(b.type || '').trim().length < 3) throw bad('Describe la acción');
    if (b.dueDate && !isDate(b.dueDate)) throw bad('Fecha límite inválida');
    const id = Number(db.prepare('INSERT INTO collection_actions (contract_id,party,type,note,due_date,created_by) VALUES (?,?,?,?,?,?)')
      .run(Number(b.contractId), b.party, String(b.type).trim().slice(0, 160), String(b.note ?? '').slice(0, 1000) || null, b.dueDate || null, req.user.email).lastInsertRowid);
    audit(req, 'cartera_accion', 'contract', b.contractId, `${b.party}: ${String(b.type).slice(0, 60)}`); res.status(201).json({ id });
  }));
  r.patch('/management/actions/:id', ACT, wrap((req, res) => {
    const status = req.body?.status;
    if (!['hecha', 'cancelada'].includes(status)) throw bad('Estado: hecha o cancelada');
    const x = db.prepare("UPDATE collection_actions SET status=?, done_by=?, done_at=datetime('now'), note=COALESCE(?, note) WHERE id=? AND status='abierta'")
      .run(status, req.user.email, req.body?.note ? String(req.body.note).slice(0, 1000) : null, Number(req.params.id));
    if (!x.changes) throw bad('Acción no encontrada o ya cerrada', 404);
    audit(req, 'cartera_accion_cierre', 'action', req.params.id, status); res.json({ ok: true });
  }));
  r.get('/management/actions', READ, wrap((req, res) => res.json(db.prepare(
    `SELECT x.*, a.full_name holder, u.plate FROM collection_actions x JOIN contracts c ON c.id=x.contract_id JOIN applications a ON a.id=c.application_id JOIN units u ON u.id=c.unit_id
     WHERE x.status=? ${req.query.party ? 'AND x.party=?' : ''} ORDER BY COALESCE(x.due_date,'9999'), x.id DESC LIMIT 300`).all(String(req.query.status || 'abierta'), ...(req.query.party ? [String(req.query.party)] : [])))));
  return r;
}
