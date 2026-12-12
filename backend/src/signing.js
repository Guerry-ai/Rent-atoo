import { Router } from 'express';
import { buildAuthorizationPdf } from './authorization-pdf.js';
import { legalTexts, LEGAL_VERSION } from './legal.js';
import { bad, wrap, sha256 } from './lib.js';
import { CHECKS } from './routes/applicants.js';

export const refOf = (id) => `SOL-${String(id).padStart(6, '0')}`;

// Crea (o reutiliza) el sobre de DocuSign con las autorizaciones y devuelve la URL de firma embebida.
export async function startSigning({ db, cfg, ds, uploader, saveFile }, app, { consents, ip, userAgent }) {
  if (!ds.available) throw bad('La firma electrónica (DocuSign) no está configurada', 503);
  const texts = legalTexts(cfg.company), accepted = new Set(consents || []);
  const lacking = texts.filter((t) => !accepted.has(t.id));
  if (lacking.length) throw bad(`Debes aceptar: ${lacking.map((t) => t.title).join('; ')}`);
  const d = JSON.parse(app.data), p = d.personal;
  const signer = { email: p.email, name: p.fullName }, clientUserId = `app-${app.id}`;
  const returnUrl = `${cfg.baseUrl}/aplicar.html?docusign=1`;
  let sig = db.prepare("SELECT * FROM signatures WHERE application_id=? AND status='enviado' ORDER BY id DESC").get(app.id);
  if (!sig) {
    const pdf = await buildAuthorizationPdf({ company: cfg.company, reference: refOf(app.id), version: LEGAL_VERSION, consents: texts,
      applicant: { fullName: p.fullName, docType: p.docType, docNumber: p.docNumber, email: p.email, phone: p.phone },
      plan: `Renta con opción de compra de ${app.vehicle_name}: ${app.weeks} semanas de canon, con opción de compra sobre el valor comercial con descuento.` });
    const envelopeId = await ds.createEnvelope({ pdf, name: `Autorizaciones ${refOf(app.id)}.pdf`, signer, clientUserId,
      subject: `Firma de autorizaciones - ${cfg.company.name} - ${refOf(app.id)}`, webhookUrl: `${cfg.baseUrl}/api/webhooks/docusign` });
    db.prepare('INSERT INTO signatures (application_id,envelope_id,doc_sha256,consents,text_version,ip,user_agent,simulated) VALUES (?,?,?,?,?,?,?,?)')
      .run(app.id, envelopeId, sha256(pdf), JSON.stringify([...accepted]), LEGAL_VERSION, ip, String(userAgent || '').slice(0, 200), ds.simulate ? 1 : 0);
    sig = { envelope_id: envelopeId };
  }
  const url = await ds.recipientView({ envelopeId: sig.envelope_id, signer, clientUserId, returnUrl });
  return { signingUrl: url, envelopeId: sig.envelope_id };
}

const MESSAGES = { sent: 'Aún no has firmado el documento en DocuSign', delivered: 'Aún no has firmado el documento en DocuSign', declined: 'Rechazaste la firma. Puedes iniciar de nuevo.', voided: 'El sobre de firma fue anulado. Inicia la firma de nuevo.' };

// Verifica con DocuSign (nunca con el parámetro de la URL) que el sobre esté completado y cierra la solicitud. Idempotente.
export async function finalizeSigning(ctx, appId) {
  const { db, cfg, ds, uploader, saveFile, removeFile } = ctx;
  const app = db.prepare('SELECT * FROM applications WHERE id=?').get(appId);
  if (!app) throw bad('Solicitud no encontrada', 404);
  if (app.status !== 'borrador') return { already: true };
  const sig = db.prepare("SELECT * FROM signatures WHERE application_id=? AND status='enviado' ORDER BY id DESC").get(appId);
  if (!sig) throw bad('Primero debes firmar las autorizaciones con DocuSign', 409);
  const st = await ds.status(sig.envelope_id);
  if (st !== 'completed') {
    if (st === 'declined' || st === 'voided') db.prepare("UPDATE signatures SET status=? WHERE id=?").run(st === 'declined' ? 'rechazado' : 'anulado', sig.id);
    throw bad(MESSAGES[st] || 'La firma aún no está completa', 409);
  }
  const files = [];
  for (const [which, kind] of [['combined', 'docusign_firmado'], ['certificate', 'docusign_certificado']]) {
    const stored = await uploader.storeBuffer(await ds.download(sig.envelope_id, which), ['pdf']);
    files.push(saveFile({ ownerType: 'application', ownerId: appId, kind, stored, meta: { envelopeId: sig.envelope_id } }));
  }
  const p = JSON.parse(app.data).personal;
  db.exec('BEGIN');
  try {
    const won = db.prepare("UPDATE signatures SET status='completado', completed_at=datetime('now'), signed_file_id=?, cert_file_id=? WHERE id=? AND status='enviado'").run(files[0], files[1], sig.id);
    if (!won.changes) { db.exec('ROLLBACK'); files.forEach(removeFile); return { already: true }; }
    const texts = legalTexts(cfg.company), ci = db.prepare('INSERT INTO consents (application_id,consent_id,text_version,text_sha256,signature_name,ip,user_agent,envelope_id) VALUES (?,?,?,?,?,?,?,?)');
    for (const t of texts.filter((x) => JSON.parse(sig.consents).includes(x.id))) ci.run(appId, t.id, sig.text_version, sha256(t.text), p.fullName, sig.ip, sig.user_agent, sig.envelope_id);
    const ch = db.prepare('INSERT OR IGNORE INTO checks (application_id,type,category) VALUES (?,?,?)');
    for (const [t, c] of CHECKS) ch.run(appId, t, c);
    db.prepare("UPDATE applications SET status='enviada', submitted_at=datetime('now'), updated_at=datetime('now') WHERE id=?").run(appId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); files.forEach(removeFile); throw e; }
  return { ok: true, status: 'enviada', reference: refOf(appId) };
}

// Webhook de DocuSign Connect: autenticado con HMAC; solo sirve de disparador (el estado se consulta a la API).
export function docusignWebhook(ctx) {
  const r = Router();
  r.post('/', wrap(async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!ctx.cfg.docusign.hmacKey) throw bad('Webhook no configurado', 503);
    if (!ctx.ds.verifyHmac(raw, req.get('x-docusign-signature-1'))) throw bad('Firma inválida', 401);
    const text = raw.toString('utf8'), m = /"envelopeId"\s*:\s*"([^"]+)"/i.exec(text) || /<EnvelopeID>([^<]+)<\/EnvelopeID>/i.exec(text);
    const sig = m && ctx.db.prepare('SELECT application_id FROM signatures WHERE envelope_id=?').get(m[1]);
    if (sig) { try { await finalizeSigning(ctx, sig.application_id); } catch (e) { if (!e.status || e.status >= 500) throw e; } }
    res.json({ ok: true });
  }));
  return r;
}
