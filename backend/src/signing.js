import { Router } from 'express';
import { buildAuthorizationPdf } from './authorization-pdf.js';
import { buildContractPdf, CONTRACT_VERSION } from './contract-pdf.js';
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
  let sig = db.prepare("SELECT * FROM signatures WHERE application_id=? AND kind='autorizaciones' AND status='enviado' ORDER BY id DESC").get(app.id);
  if (!sig) {
    const pdf = await buildAuthorizationPdf({ company: cfg.company, reference: refOf(app.id), version: LEGAL_VERSION, consents: texts,
      applicant: { fullName: p.fullName, docType: p.docType, docNumber: p.docNumber, email: p.email, phone: p.phone },
      plan: `Renta con opción de compra de ${app.vehicle_name}: ${app.weeks} semanas de canon, con opción de compra sobre el valor comercial con descuento.` });
    const envelopeId = await ds.createEnvelope({ pdf, name: `Autorizaciones ${refOf(app.id)}.pdf`,
      signers: [{ ...signer, recipientId: 1, routingOrder: 1, clientUserId, sign: '/firma_solicitante/', date: '/fecha_firma/' }],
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
  const sig = db.prepare("SELECT * FROM signatures WHERE application_id=? AND kind='autorizaciones' AND status='enviado' ORDER BY id DESC").get(appId);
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

export const contractNo = (id) => `CTR-${String(id).padStart(6, '0')}`;

export function contractData(db, cfg, contractId) {
  const c = db.prepare(`SELECT c.*, a.data, a.full_name, v.brand, v.model, u.plate, u.vin, u.year FROM contracts c JOIN applications a ON a.id=c.application_id
    JOIN units u ON u.id=c.unit_id JOIN vehicles v ON v.id=u.vehicle_id WHERE c.id=?`).get(contractId);
  if (!c) throw bad('Contrato no encontrado', 404);
  const d = JSON.parse(c.data), p = d.personal;
  return { c, signer: { email: p.email, name: p.fullName }, args: { company: cfg.company, number: contractNo(c.id), model: false,
    vehicle: { brand: c.brand, model: c.model }, unit: { plate: c.plate, vin: c.vin, year: c.year },
    terms: { price: c.price, weeklyRent: c.weekly_payment, weeks: c.weeks, discountPct: c.discount_pct, ea: c.purchase_ea },
    applicant: { fullName: p.fullName, docType: p.docType, docNumber: p.docNumber, address: d.domicilio?.address, phone: p.phone, email: p.email } } };
}

// Contrato: firma del arrendatario (embebida en el portal) y, si hay firmante de la empresa configurado, contrafirma por correo.
export async function startContractSigning(ctx, contractId, { ip, userAgent }) {
  const { db, cfg, ds } = ctx;
  if (!ds.available) throw bad('La firma electrónica (DocuSign) no está configurada', 503);
  const { c, signer, args } = contractData(db, cfg, contractId);
  if (c.signed_at) throw bad('El contrato ya está firmado', 409);
  const clientUserId = `ctr-${c.id}`;
  let sig = db.prepare("SELECT * FROM signatures WHERE contract_id=? AND kind='contrato' AND status='enviado' ORDER BY id DESC").get(c.id);
  if (!sig) {
    const pdf = await buildContractPdf(args), co = cfg.company;
    const signers = [{ ...signer, recipientId: 1, routingOrder: 1, clientUserId, sign: '/firma_arrendatario/', date: '/fecha_arrendatario/' }];
    if (co.signerEmail) signers.push({ email: co.signerEmail, name: co.repName || co.name, recipientId: 2, routingOrder: 2, sign: '/firma_arrendador/', date: '/fecha_arrendador/' });
    const envelopeId = await ds.createEnvelope({ pdf, name: `Contrato ${args.number}.pdf`, signers, subject: `Firma de contrato ${args.number} - ${co.name}`, webhookUrl: `${cfg.baseUrl}/api/webhooks/docusign` });
    db.prepare("INSERT INTO signatures (application_id,kind,contract_id,envelope_id,doc_sha256,consents,text_version,ip,user_agent,simulated) VALUES (?,'contrato',?,?,?,'[]',?,?,?,?)")
      .run(c.application_id, c.id, envelopeId, sha256(pdf), CONTRACT_VERSION, ip, String(userAgent || '').slice(0, 200), ds.simulate ? 1 : 0);
    sig = { envelope_id: envelopeId };
  }
  return { signingUrl: await ds.recipientView({ envelopeId: sig.envelope_id, signer, clientUserId, returnUrl: `${cfg.baseUrl}/portal.html?contract=1` }), envelopeId: sig.envelope_id };
}

export async function finalizeContractSigning(ctx, contractId) {
  const { db, ds, uploader, saveFile, removeFile } = ctx;
  const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(contractId);
  if (!c) throw bad('Contrato no encontrado', 404);
  if (c.signed_at) return { already: true };
  const sig = db.prepare("SELECT * FROM signatures WHERE contract_id=? AND kind='contrato' AND status='enviado' ORDER BY id DESC").get(contractId);
  if (!sig) throw bad('Primero debes firmar el contrato con DocuSign', 409);
  const st = await ds.status(sig.envelope_id);
  if (st !== 'completed') {
    if (st === 'declined' || st === 'voided') db.prepare('UPDATE signatures SET status=? WHERE id=?').run(st === 'declined' ? 'rechazado' : 'anulado', sig.id);
    throw bad(st === 'sent' || st === 'delivered' ? 'El contrato aún no está firmado por todas las partes' : (MESSAGES[st] || 'La firma aún no está completa'), 409);
  }
  const files = [];
  for (const [which, kind] of [['combined', 'contrato_firmado'], ['certificate', 'contrato_certificado']]) {
    const stored = await uploader.storeBuffer(await ds.download(sig.envelope_id, which), ['pdf']);
    files.push(saveFile({ ownerType: 'contract', ownerId: contractId, kind, stored, meta: { envelopeId: sig.envelope_id } }));
  }
  db.exec('BEGIN');
  try {
    const won = db.prepare("UPDATE signatures SET status='completado', completed_at=datetime('now'), signed_file_id=?, cert_file_id=? WHERE id=? AND status='enviado'").run(files[0], files[1], sig.id);
    if (!won.changes) { db.exec('ROLLBACK'); files.forEach(removeFile); return { already: true }; }
    db.prepare("UPDATE contracts SET signed_at=datetime('now') WHERE id=?").run(contractId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); files.forEach(removeFile); throw e; }
  return { ok: true, signed: true };
}

// Webhook de DocuSign Connect: autenticado con HMAC; solo sirve de disparador (el estado se consulta a la API).
export function docusignWebhook(ctx) {
  const r = Router();
  r.post('/', wrap(async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!ctx.cfg.docusign.hmacKey) throw bad('Webhook no configurado', 503);
    if (!ctx.ds.verifyHmac(raw, req.get('x-docusign-signature-1'))) throw bad('Firma inválida', 401);
    const text = raw.toString('utf8'), m = /"envelopeId"\s*:\s*"([^"]+)"/i.exec(text) || /<EnvelopeID>([^<]+)<\/EnvelopeID>/i.exec(text);
    const sig = m && ctx.db.prepare('SELECT application_id, kind, contract_id FROM signatures WHERE envelope_id=?').get(m[1]);
    if (sig) {
      try { await (sig.kind === 'contrato' ? finalizeContractSigning(ctx, sig.contract_id) : finalizeSigning(ctx, sig.application_id)); }
      catch (e) { if (!e.status || e.status >= 500) throw e; }
    }
    res.json({ ok: true });
  }));
  return r;
}
