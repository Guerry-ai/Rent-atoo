import { Router } from 'express';
import multer from 'multer';
import { bad, wrap } from '../lib.js';
import { allow, auditor } from './auth.js';
import { creditPayment, applyTransaction } from '../finance.js';
import { mapWompiStatus } from '../integrations.js';
import { parseWompiReport, reconcile, saveRun, auditPayments } from '../reconciliation.js';

const mem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5e6, files: 1 } }).single('file');
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(s));

export function reconciliationRoutes({ db, cfg, wompi }) {
  const r = Router(), audit = auditor(db), READ = allow('contador', 'gerente'), WRITE = allow('contador');

  // Carga del reporte de Wompi (CSV) y conciliación contra los pagos del sistema.
  r.post('/reconciliation/runs', WRITE, mem, wrap((req, res) => {
    const b = req.body || {}, from = b.from || undefined, to = b.to || undefined;
    if ((from && !isDate(from)) || (to && !isDate(to))) throw bad('Fechas inválidas (AAAA-MM-DD)');
    const text = req.file ? req.file.buffer.toString('utf8') : String(b.csv || '');
    if (!text.trim()) throw bad('Adjunta el reporte de Wompi (CSV)');
    if (req.file && req.file.buffer.includes(0)) throw bad('El archivo debe ser CSV de texto', 415);
    const items = reconcile(db, parseWompiReport(text), { from, to });
    const run = saveRun(db, { source: 'wompi_csv', fileName: req.file?.originalname?.slice(0, 120) ?? null, text, from, to, items, by: req.user.email });
    audit(req, 'conciliacion_cargar', 'recon_run', run.id, JSON.stringify(run.summary));
    res.status(201).json(run);
  }));

  // Consulta directa a Wompi de los pagos pendientes (cuando hay credenciales) y actualiza su estado.
  r.post('/reconciliation/refresh-pending', WRITE, wrap(async (req, res) => {
    if (!wompi) throw bad('Wompi no está configurado para consultas directas', 503);
    const pend = db.prepare("SELECT * FROM payments WHERE status IN ('pendiente','error_monto') ORDER BY id LIMIT 100").all();
    const out = { checked: 0, approved: 0, updated: 0, errors: 0 };
    for (const p of pend) {
      try {
        const tx = (await wompi.byReference(p.reference)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
        out.checked++;
        if (tx && mapWompiStatus(tx.status)) { applyTransaction(db, cfg, p, tx); const now = db.prepare('SELECT status FROM payments WHERE id=?').get(p.id).status; if (now !== p.status) out.updated++; if (now === 'aprobado') out.approved++; }
      } catch { out.errors++; }
    }
    audit(req, 'conciliacion_refrescar', 'payments', null, JSON.stringify(out)); res.json(out);
  }));

  r.get('/reconciliation/runs', READ, wrap((req, res) => res.json(db.prepare(
    `SELECT r.*, (SELECT COUNT(*) FROM recon_items i WHERE i.run_id=r.id AND i.severity<>'ok' AND i.resolved_at IS NULL) open FROM recon_runs r ORDER BY r.id DESC LIMIT 100`).all().map((x) => ({ ...x, summary: JSON.parse(x.summary) })))));
  r.get('/reconciliation/runs/:id', READ, wrap((req, res) => {
    const run = db.prepare('SELECT * FROM recon_runs WHERE id=?').get(Number(req.params.id)); if (!run) throw bad('No encontrada', 404);
    const w = ['run_id=?'], a = [run.id];
    if (req.query.status) { w.push('status=?'); a.push(String(req.query.status)); }
    if (req.query.open === '1') w.push("severity<>'ok' AND resolved_at IS NULL");
    res.json({ ...run, summary: JSON.parse(run.summary), items: db.prepare(`SELECT * FROM recon_items WHERE ${w.join(' AND ')} ORDER BY CASE severity WHEN 'critica' THEN 0 WHEN 'alta' THEN 1 WHEN 'media' THEN 2 ELSE 3 END, id LIMIT 1000`).all(...a) });
  }));

  // Resolución documentada de una diferencia. «acreditar» solo aplica a pagos aprobados en Wompi y no acreditados, con monto idéntico.
  r.post('/reconciliation/items/:id/resolve', WRITE, wrap((req, res) => {
    const it = db.prepare('SELECT * FROM recon_items WHERE id=?').get(Number(req.params.id)); if (!it) throw bad('No encontrado', 404);
    if (it.resolved_at) throw bad('La diferencia ya fue resuelta', 409);
    const { resolution, note } = req.body || {};
    if (!['acreditar', 'ajuste_documentado', 'descartar'].includes(resolution)) throw bad('Resolución: acreditar, ajuste_documentado o descartar');
    if (String(note || '').trim().length < 5) throw bad('Documenta la resolución (mín. 5 caracteres)');
    {
      if (resolution === 'acreditar') {
        const p = it.payment_id && db.prepare('SELECT * FROM payments WHERE id=?').get(it.payment_id);
        if (it.status !== 'aprobado_sin_acreditar' || !p || p.amount !== it.their_amount) throw bad('Solo se acreditan pagos aprobados en Wompi, no acreditados y con monto idéntico', 409);
        creditPayment(db, p, { txId: it.their_id, method: 'conciliacion' });
      }
      db.prepare("UPDATE recon_items SET resolution=?, note=COALESCE(note,'') || ' | ' || ?, resolved_by=?, resolved_at=datetime('now') WHERE id=?").run(resolution, String(note).slice(0, 300), req.user.email, it.id);
    }
    audit(req, 'conciliacion_resolver', 'recon_item', it.id, `${it.reference}: ${resolution}`); res.json({ ok: true });
  }));

  r.get('/reconciliation/audit', READ, wrap((req, res) => res.json(auditPayments(db))));
  r.get('/reconciliation/summary', READ, wrap((req, res) => {
    const last = db.prepare('SELECT id,created_at,period_from,period_to,summary FROM recon_runs ORDER BY id DESC LIMIT 1').get();
    const open = db.prepare("SELECT severity, COUNT(*) n FROM recon_items WHERE severity<>'ok' AND resolved_at IS NULL GROUP BY severity").all();
    const a = auditPayments(db);
    res.json({ lastRun: last ? { ...last, summary: JSON.parse(last.summary) } : null, open: Object.fromEntries(open.map((x) => [x.severity, x.n])), integrityOk: a.ok, integrityFindings: a.findings.length });
  }));
  return r;
}
