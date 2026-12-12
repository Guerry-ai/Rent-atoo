// Base de conocimiento para RAG: tipos de documento, extracción, fragmentación, indexación y recuperación (BM25 con SQLite FTS5).
// La recuperación es léxica (sin embeddings): no requiere credenciales externas. La generación con LLM es opcional (llm.js).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { bad } from './lib.js';

// audience: conductor = lo ve el conductor y el personal; servicio = solo Centro de servicio/admin; contrato = solo el conductor de ese contrato y el personal.
export const KB_TYPES = {
  contrato_renta: { label: 'Contrato de renta', audience: 'conductor', legal: true },
  contrato_venta: { label: 'Contrato de venta (opción de compra)', audience: 'conductor', legal: true },
  poliza_garantia: { label: 'Póliza de garantía', audience: 'conductor', legal: true },
  contrato_mantenimiento: { label: 'Contrato de mantenimiento', audience: 'conductor', legal: true },
  catalogo_ficha: { label: 'Catálogo de fichas técnicas', audience: 'conductor' },
  manual_conductor: { label: 'Manual del conductor', audience: 'conductor' },
  manual_taller: { label: 'Manual de taller del vehículo', audience: 'servicio' },
  ficha_tecnica: { label: 'Ficha técnica del vehículo', audience: 'conductor' },
  manual_tablet: { label: 'Manual de la tablet del vehículo', audience: 'conductor' },
  acta_entrega_contrato: { label: 'Acta de entrega del vehículo (contrato)', audience: 'contrato', perContract: true },
  acta_entrega_mantenimiento: { label: 'Acta de entrega por mantenimiento', audience: 'contrato', perContract: true },
};

const STOP = new Set('a al algo con como cual cuales cuando de del el ella ellos en es esta este esto la las lo los me mi mis muy no o para pero por que se si sin sobre su sus te tu un una uno y ya hay son ser fue puedo puede pueden tengo tiene tienen debo debe cuanto cuantos cuanta cuantas donde quien'.split(' '));
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// ---------- Extracción ----------
export function extractPdf(buf) {
  const tmp = path.join(os.tmpdir(), `kb-${crypto.randomBytes(8).toString('hex')}.pdf`);
  fs.writeFileSync(tmp, buf, { mode: 0o600 });
  return new Promise((ok, ko) => execFile('pdftotext', ['-layout', '-enc', 'UTF-8', tmp, '-'], { maxBuffer: 64e6, timeout: 60e3 }, (e, out) => {
    fs.rmSync(tmp, { force: true });
    if (e) return ko(bad(e.code === 'ENOENT' ? 'El servidor no tiene pdftotext (poppler-utils): sube el documento como texto/Markdown' : 'No se pudo extraer texto del PDF', 422));
    ok(out);
  }));
}

// ---------- Fragmentación ----------
const HEADING = /^(#{1,4}\s+\S.*|(?:\d+(?:\.\d+)*[.)]?|CAP[IÍ]TULO|CL[AÁ]USULA|SECCI[OÓ]N|ART[IÍ]CULO)\s+\S.{0,80}|[A-ZÁÉÍÓÚÑ0-9][A-ZÁÉÍÓÚÑ0-9 .,:\-–()/]{3,80})$/u;
export function chunkText(text, { size = 900, overlap = 120 } = {}) {
  const out = []; let heading = null;
  const pages = String(text).replace(/\r/g, '').split('\f');
  pages.forEach((pg, pi) => {
    let buf = '';
    const flush = () => { const t = buf.trim(); if (t.length >= 20) out.push({ page: pi + 1, heading, text: t }); buf = ''; };
    for (const para of pg.split(/\n{2,}/)) {
      const lines = para.split('\n').map((l) => l.trim()).filter(Boolean);
      if (!lines.length) continue;
      if (lines.length === 1 && lines[0].length <= 90 && HEADING.test(lines[0])) { flush(); heading = lines[0].replace(/^#+\s*/, ''); buf = heading + '\n'; continue; }
      const p = lines.join(' ').replace(/\s{2,}/g, ' ');
      if ((buf + p).length > size && buf.trim().length > (heading?.length || 0) + 25) { const tail = buf.slice(-overlap); flush(); buf = tail.includes(' ') ? tail.slice(tail.indexOf(' ') + 1) + ' ' : ''; }
      if (p.length > size) {
        for (let i = 0; i < p.length; i += size - overlap) { buf += p.slice(i, i + size) + ' '; flush(); }
      } else buf += p + '\n';
    }
    flush();
  });
  return out;
}

// ---------- Indexación ----------
export function removeDocChunks(db, docId) {
  for (const c of db.prepare('SELECT id FROM kb_chunks WHERE doc_id=?').all(docId)) db.prepare('DELETE FROM kb_fts WHERE rowid=?').run(c.id);
  db.prepare('DELETE FROM kb_chunks WHERE doc_id=?').run(docId);
}

// Crea una nueva versión del documento (la anterior con mismo tipo/título/vehículo/contrato se desactiva y se retira del índice).
export function indexDocument(db, { type, title, text, vehicleId = null, contractId = null, version = '1', source = 'manual', sourceRef = null, fileId = null, createdBy = null }) {
  const t = KB_TYPES[type]; if (!t) throw bad('Tipo de documento inválido');
  title = String(title || '').trim().slice(0, 160); if (!title) throw bad('El título es obligatorio');
  if (t.perContract && !contractId) throw bad('Este tipo de documento requiere contractId');
  if (!t.perContract) contractId = null;
  if (vehicleId != null && !db.prepare('SELECT 1 FROM vehicles WHERE id=?').get(Number(vehicleId))) throw bad('Vehículo no encontrado', 404);
  if (contractId != null && !db.prepare('SELECT 1 FROM contracts WHERE id=?').get(Number(contractId))) throw bad('Contrato no encontrado', 404);
  const chunks = chunkText(text);
  if (!chunks.length) throw bad('El documento no contiene texto indexable', 422);
  const sha = crypto.createHash('sha256').update(text).digest('hex');
  db.exec('BEGIN');
  try {
    const prev = db.prepare('SELECT id, sha256 FROM kb_docs WHERE active=1 AND type=? AND title=? AND vehicle_id IS ? AND contract_id IS ?').all(type, title, vehicleId, contractId);
    if (prev.some((p) => p.sha256 === sha)) throw bad('Ya existe un documento activo idéntico', 409);
    for (const p of prev) { removeDocChunks(db, p.id); db.prepare("UPDATE kb_docs SET active=0, superseded_at=datetime('now') WHERE id=?").run(p.id); }
    const id = Number(db.prepare(`INSERT INTO kb_docs (type,title,vehicle_id,contract_id,version,audience,source,source_ref,sha256,file_id,chunks,pages,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(type, title, vehicleId, contractId, String(version).slice(0, 40), t.audience, source, sourceRef, sha, fileId, chunks.length, chunks.at(-1).page, createdBy).lastInsertRowid);
    chunks.forEach((c, i) => {
      const cid = Number(db.prepare('INSERT INTO kb_chunks (doc_id,idx,page,heading,text) VALUES (?,?,?,?,?)').run(id, i, c.page, c.heading, c.text).lastInsertRowid);
      db.prepare('INSERT INTO kb_fts (rowid,title,heading,text) VALUES (?,?,?,?)').run(cid, title, c.heading || '', c.text);
    });
    db.exec('COMMIT');
    return { id, chunks: chunks.length };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function deactivateDocument(db, id) {
  const d = db.prepare('SELECT id FROM kb_docs WHERE id=? AND active=1').get(id); if (!d) return false;
  db.exec('BEGIN'); try { removeDocChunks(db, id); db.prepare("UPDATE kb_docs SET active=0, superseded_at=datetime('now') WHERE id=?").run(id); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  return true;
}

// Acta de entrega por mantenimiento → documento del contrato (sin nombre ni cédula: datos mínimos).
export function actText(a) {
  const km = (n) => (n == null ? 'no registrado' : `${n} km`);
  const cov = { garantia: 'cubierto por garantía', mantenimiento: 'cubierto por mantenimiento', cliente: 'a cargo del cliente' };
  return [`# Acta de entrega por mantenimiento ${a.number}`,
    `Fecha de la cita: ${a.scheduled_at.replace('T', ' ')}. Centro de servicio: ${a.center}, ${a.center_city}. Tipo de servicio: ${a.type}.`,
    `Vehículo: ${a.brand} ${a.model} ${a.year || ''}, placa ${a.plate}. Odómetro de entrada ${km(a.odometer_in)} y de salida ${km(a.odometer_out)}. Batería de entrada ${a.battery_in ?? 'n/d'}% y de salida ${a.battery_out ?? 'n/d'}%.`,
    '## Servicios efectuados', ...a.services.map((s) => `- ${s.name}${s.notes ? ` (${s.notes})` : ''}`),
    ...(a.parts?.length ? ['## Repuestos utilizados', ...a.parts.map((p) => `- ${p.qty} × ${p.name} (${p.sku}), ${cov[p.coverage]}`)] : []),
    '## Observaciones', a.observations || 'Sin observaciones.'].join('\n\n');
}
export function indexAct(db, act) {
  try {
    return indexDocument(db, { type: 'acta_entrega_mantenimiento', title: `Acta ${act.number}`, text: actText(act), vehicleId: null, contractId: act.contract_id,
      version: '1', source: 'sistema', sourceRef: `acta:${act.id}` });
  } catch (e) { if (e.status === 409) return null; throw e; }
}

// ---------- Recuperación ----------
export function buildMatch(q) {
  const toks = [...new Set(norm(String(q)).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !STOP.has(w)))].slice(0, 14);
  const terms = toks.map((w) => { let s = w.length > 4 ? w.replace(/(es|s)$/, '') : w; if (s.length >= 7) s = s.slice(0, s.length - 2); return `"${s}"*`; });
  return terms.join(' OR ');
}

// scope: { audiences: ['conductor',...], vehicleId?, contractId?, anyContract?: bool, types?: [], docId? }
export function search(db, q, scope, limit = 6) {
  const match = buildMatch(q); if (!match) return [];
  const w = ['d.active=1', `d.audience IN (${scope.audiences.map(() => '?').join(',')})`], a = [...scope.audiences];
  if (scope.vehicleId != null) { w.push('(d.vehicle_id IS NULL OR d.vehicle_id=?)'); a.push(scope.vehicleId); }
  if (scope.contractId != null) { w.push('(d.contract_id IS NULL OR d.contract_id=?)'); a.push(scope.contractId); } else if (!scope.anyContract) w.push('d.contract_id IS NULL');
  if (scope.types?.length) { w.push(`d.type IN (${scope.types.map(() => '?').join(',')})`); a.push(...scope.types); }
  const rows = db.prepare(`SELECT c.id chunkId, d.id docId, d.type, d.title, d.version, d.vehicle_id vehicleId, c.page, c.heading, c.text, bm25(kb_fts, 2.0, 3.0, 1.0) score
    FROM kb_fts JOIN kb_chunks c ON c.id=kb_fts.rowid JOIN kb_docs d ON d.id=c.doc_id WHERE kb_fts MATCH ? AND ${w.join(' AND ')} ORDER BY score LIMIT ?`).all(match, ...a, limit * 3);
  // máx. 2 fragmentos por documento para diversificar las fuentes
  const per = new Map(), out = [];
  for (const r of rows) { const n = per.get(r.docId) || 0; if (n < 2) { per.set(r.docId, n + 1); out.push(r); } if (out.length >= limit) break; }
  return out;
}

export const scopeFor = (role) => ({ audiences: ['conductor', 'contrato', ...(['admin', 'servicio'].includes(role) ? ['servicio'] : [])], anyContract: true });
