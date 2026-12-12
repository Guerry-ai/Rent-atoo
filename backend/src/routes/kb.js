import { Router } from 'express';
import multer from 'multer';
import { bad, wrap, limiter } from '../lib.js';
import { allow, auditor } from './auth.js';
import { KB_TYPES, extractPdf, indexDocument, deactivateDocument, indexAct, search, scopeFor } from '../kb.js';
import { actView } from '../acts.js';

const mem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15e6, files: 1 } }).single('file');
const cut = (t, n = 600) => (t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t);
const view = (s, i) => ({ n: i + 1, docId: s.docId, type: s.type, typeLabel: KB_TYPES[s.type].label, title: s.title, version: s.version, page: s.page, heading: s.heading, snippet: cut(s.text) });

// Recuperación + (opcional) generación con LLM. Siempre devuelve las fuentes citables.
export async function ask({ db, llm }, question, scope, context = '') {
  const q = String(question || '').trim();
  if (q.length < 3 || q.length > 500) throw bad('La pregunta debe tener entre 3 y 500 caracteres');
  const hits = search(db, q, scope, 5), sources = hits.map(view);
  if (!hits.length) return { mode: llm ? 'ia' : 'recuperacion', answer: null, sources: [], message: 'No encontré información en los documentos. Consulta con el Centro de servicio o un asesor.' };
  if (!llm) return { mode: 'recuperacion', answer: null, sources };
  try { return { mode: 'ia', answer: await llm.answer(q, hits, context), sources }; }
  catch { return { mode: 'recuperacion', answer: null, sources, message: 'El asistente de IA no respondió; se muestran los fragmentos relevantes.' }; }
}

export function kbRoutes(ctx) {
  const { db, uploader, saveFile } = ctx, r = Router(), audit = auditor(db), READ = allow('servicio', 'analista'), WRITE = allow('servicio');
  r.get('/kb/types', READ, (req, res) => res.json(Object.entries(KB_TYPES).map(([id, t]) => ({ id, ...t }))));

  r.get('/kb/docs', READ, wrap((req, res) => {
    const w = [], a = [], { type, vehicle, active } = req.query;
    if (active !== 'all') w.push('d.active=1');
    if (type) { w.push('d.type=?'); a.push(String(type)); }
    if (vehicle) { w.push('(d.vehicle_id IS NULL OR d.vehicle_id=?)'); a.push(Number(vehicle)); }
    if (req.user.role === 'analista') w.push("d.audience<>'servicio'");
    res.json(db.prepare(`SELECT d.*, v.model vehicle FROM kb_docs d LEFT JOIN vehicles v ON v.id=d.vehicle_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY d.type, d.title, d.id DESC LIMIT 500`).all(...a)
      .map((d) => ({ ...d, typeLabel: KB_TYPES[d.type]?.label })));
  }));

  r.post('/kb/docs', WRITE, mem, wrap(async (req, res) => {
    const b = req.body || {}, t = KB_TYPES[b.type];
    if (!t) throw bad('Tipo de documento inválido');
    if (t.legal && req.user.role !== 'admin') throw bad('Los documentos contractuales solo los carga un administrador', 403);
    let text = String(b.text || ''), fileId = null;
    if (req.file) {
      const buf = req.file.buffer;
      if (buf.subarray(0, 4).toString() === '%PDF') {
        text = await extractPdf(buf);
        const stored = await uploader.storeBuffer(buf, ['pdf']);
        fileId = saveFile({ ownerType: 'kb_doc', ownerId: 0, kind: 'kb_original', stored, meta: { name: String(req.file.originalname || '').slice(0, 120) } });
      } else { if (buf.includes(0)) throw bad('Formato no soportado: usa PDF, TXT o Markdown', 415); text = buf.toString('utf8'); }
    }
    if (text.length > 3e6) throw bad('Documento demasiado extenso', 413);
    const out = indexDocument(db, { type: b.type, title: b.title, text, vehicleId: b.vehicleId ? Number(b.vehicleId) : null, contractId: b.contractId ? Number(b.contractId) : null,
      version: b.version || '1', fileId, createdBy: req.user.email });
    if (fileId) db.prepare('UPDATE files SET owner_id=? WHERE id=?').run(out.id, fileId);
    audit(req, 'kb_cargar', 'kb_doc', out.id, `${b.type} · ${out.chunks} fragmentos`);
    res.status(201).json(out);
  }));

  r.get('/kb/docs/:id', READ, wrap((req, res) => {
    const d = db.prepare('SELECT * FROM kb_docs WHERE id=?').get(Number(req.params.id));
    if (!d || (req.user.role === 'analista' && d.audience === 'servicio')) throw bad('No encontrado', 404);
    res.json({ ...d, preview: db.prepare('SELECT idx,page,heading,text FROM kb_chunks WHERE doc_id=? ORDER BY idx LIMIT 5').all(d.id) });
  }));

  r.delete('/kb/docs/:id', WRITE, wrap((req, res) => {
    const d = db.prepare('SELECT type FROM kb_docs WHERE id=?').get(Number(req.params.id));
    if (d && KB_TYPES[d.type]?.legal && req.user.role !== 'admin') throw bad('Solo un administrador retira documentos contractuales', 403);
    if (!deactivateDocument(db, Number(req.params.id))) throw bad('No encontrado', 404);
    audit(req, 'kb_retirar', 'kb_doc', req.params.id); res.json({ ok: true });
  }));

  // Indexa (o reindexa) las actas de mantenimiento ya generadas.
  r.post('/kb/sync-acts', WRITE, wrap((req, res) => {
    let n = 0;
    for (const { id } of db.prepare('SELECT id FROM handover_acts').all()) if (indexAct(db, actView(db, id))) n++;
    audit(req, 'kb_sync_actas', 'kb', null, `${n} nuevas`); res.json({ indexed: n });
  }));

  r.post('/kb/ask', READ, limiter(60, 10 * 60e3), wrap(async (req, res) => {
    const b = req.body || {}, scope = scopeFor(req.user.role);
    if (b.vehicleId) scope.vehicleId = Number(b.vehicleId);
    if (b.type) scope.types = [String(b.type)];
    if (req.user.role === 'analista') scope.audiences = scope.audiences.filter((x) => x !== 'servicio');
    audit(req, 'kb_consulta', 'kb', null, `${String(b.question || '').length} car.`);
    res.json(await ask(ctx, b.question, scope));
  }));
  return r;
}

// Asistente del conductor: solo documentos de su audiencia, de su modelo y las actas de SU contrato.
export function portalKbRoutes(ctx) {
  const { db } = ctx, r = Router();
  const mine = (req) => ({ audiences: ['conductor', 'contrato'], contractId: req.contract.id,
    vehicleId: db.prepare('SELECT u.vehicle_id v FROM contracts c JOIN units u ON u.id=c.unit_id WHERE c.id=?').get(req.contract.id).v });
  r.get('/assistant/docs', wrap((req, res) => {
    const s = mine(req);
    res.json(db.prepare(`SELECT type,title,version,created_at FROM kb_docs WHERE active=1 AND audience IN ('conductor','contrato') AND (vehicle_id IS NULL OR vehicle_id=?) AND (contract_id IS NULL OR contract_id=?) ORDER BY type,title`)
      .all(s.vehicleId, s.contractId).map((d) => ({ ...d, typeLabel: KB_TYPES[d.type].label })));
  }));
  r.post('/assistant/ask', limiter(30, 10 * 60e3), wrap(async (req, res) => {
    const m = db.prepare('SELECT v.brand, v.model FROM contracts c JOIN units u ON u.id=c.unit_id JOIN vehicles v ON v.id=u.vehicle_id WHERE c.id=?').get(req.contract.id);
    res.json(await ask(ctx, req.body?.question, mine(req), `El conductor tiene un ${m.brand} ${m.model}.`));
  }));
  return r;
}
