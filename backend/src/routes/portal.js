import { Router } from 'express';
import crypto from 'node:crypto';
import { bad, wrap, sha256, safeEq, newToken } from '../lib.js';
import { statement, creditPayment, applyTransaction, today } from '../finance.js';
import { inspectionView } from './fleet.js';
import { actView } from '../acts.js';
import { portalPartsRoutes } from './parts.js';
import { portalKbRoutes } from './kb.js';
import { logEvent, mapWompiStatus } from '../integrations.js';
import { startContractSigning, finalizeContractSigning, contractData } from '../signing.js';
import { buildContractPdf } from '../contract-pdf.js';
import { applyMarketPayment } from '../market.js';
import { growthPortalRoutes } from './growth.js';
import { drivingScore, kmPerDay, predictServices, hasConsent } from '../predictive.js';

// Programación anual de mantenimiento a partir del plan y la fecha de inicio del contrato.
export function maintenanceSchedule(db, contract) {
  const plan = db.prepare('SELECT * FROM maintenance_plan ORDER BY interval_months, id').all();
  const done = {};
  for (const a of db.prepare('SELECT services FROM handover_acts h JOIN appointments p ON p.id=h.appointment_id WHERE p.contract_id=? ORDER BY h.id').all(contract.id))
    for (const s of JSON.parse(a.services)) if (s.planId) done[s.planId] = (done[s.planId] || 0) + 1;
  const months = Math.ceil((contract.weeks * 7) / 30.44), years = {}, t = today();
  for (const p of plan) {
    for (let k = 1; k * p.interval_months <= months; k++) {
      const d = new Date(contract.start_date + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + k * p.interval_months);
      const due = d.toISOString().slice(0, 10), year = Math.floor((k * p.interval_months - 1) / 12) + 1;
      const status = (done[p.id] || 0) >= k ? 'realizado' : due < t ? 'vencido' : 'pendiente';
      (years[year] ||= []).push({ planId: p.id, name: p.name, description: p.description, intervalKm: p.interval_km, dueDate: due, status });
    }
  }
  return Object.entries(years).map(([y, items]) => ({ year: Number(y), items: items.sort((a, b) => a.dueDate.localeCompare(b.dueDate)) }));
}

function wompiUrl(cfg, p) {
  const w = cfg.wompi, cents = p.amount * 100, cur = cfg.currency;
  const sig = crypto.createHash('sha256').update(`${p.reference}${cents}${cur}${w.integritySecret}`).digest('hex');
  const q = new URLSearchParams({ 'public-key': w.publicKey, currency: cur, 'amount-in-cents': String(cents), reference: p.reference,
    'signature:integrity': sig, 'redirect-url': `${cfg.baseUrl}/portal.html?paid=${p.reference}` });
  return `${w.checkoutUrl}?${q}`;
}

export function portalRoutes(ctx) {
  const { db, cfg, fileUrl, ds } = ctx;
  const r = Router();
  r.use(wrap((req, res, next) => {
    const [id, tok] = String(req.get('x-portal') || '').split('.');
    const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(Number(id) || 0);
    if (!c || !safeEq(sha256(tok || ''), c.token_hash)) throw bad('Acceso no válido', 401);
    req.contract = c; next();
  }));

  r.use(portalPartsRoutes(ctx));
  r.use(portalKbRoutes(ctx));
  r.use(growthPortalRoutes(ctx));

  // ---- Contrato: descarga para revisión y firma con DocuSign ----
  r.get('/contract', wrap((req, res) => {
    const c = db.prepare('SELECT signed_at FROM contracts WHERE id=?').get(req.contract.id);
    const sig = db.prepare("SELECT status,envelope_id,completed_at FROM signatures WHERE contract_id=? AND kind='contrato' ORDER BY id DESC").get(req.contract.id);
    const files = db.prepare("SELECT id,kind FROM files WHERE owner_type='contract' AND owner_id=?").all(req.contract.id).map((f) => ({ kind: f.kind, url: fileUrl(f.id) }));
    res.json({ signedAt: c.signed_at, signature: sig || null, files, canSign: ds.available && !c.signed_at });
  }));
  r.get('/contract/pdf', wrap(async (req, res) => ctx.sendPdf(res, await buildContractPdf(contractData(db, cfg, req.contract.id).args), 'contrato.pdf')));
  r.post('/contract/signature', wrap(async (req, res) => res.json(await startContractSigning(ctx, req.contract.id, { ip: req.ip, userAgent: req.get('user-agent') }))));
  r.post('/contract/finalize', wrap(async (req, res) => res.json(await finalizeContractSigning(ctx, req.contract.id))));

  r.get('/statement', wrap((req, res) => {
    const c = req.contract, extra = db.prepare(`SELECT a.full_name, u.plate, v.brand, v.model FROM contracts c JOIN applications a ON a.id=c.application_id
      JOIN units u ON u.id=c.unit_id JOIN vehicles v ON v.id=u.vehicle_id WHERE c.id=?`).get(c.id);
    res.json({ ...statement(db, c.id), holder: extra, currency: cfg.currency,
      payments: db.prepare('SELECT reference,amount,status,method,created_at FROM payments WHERE contract_id=? ORDER BY id DESC LIMIT 20').all(c.id),
      paymentsEnabled: cfg.wompi.enabled || cfg.payments.simulate });
  }));

  r.post('/pay', wrap((req, res) => {
    if (!cfg.wompi.enabled && !cfg.payments.simulate) throw bad('Pagos en línea no configurados', 503);
    const st = statement(db, req.contract.id);
    const amount = Number(req.body?.amount ?? (st.totals.overdue || st.next?.amount || 0));
    if (!Number.isInteger(amount) || amount < 5000) throw bad('Monto mínimo $5.000 (pesos enteros)');
    if (amount > st.remainingToPay) throw bad('El monto supera el saldo pendiente del contrato');
    const reference = `RA${req.contract.id}-${Date.now().toString(36)}-${newToken().slice(0, 6)}`.toUpperCase();
    const id = db.prepare('INSERT INTO payments (contract_id,reference,amount) VALUES (?,?,?)').run(req.contract.id, reference, amount).lastInsertRowid;
    const p = { id: Number(id), reference, amount };
    res.status(201).json({ reference, amount, checkoutUrl: cfg.wompi.enabled ? wompiUrl(cfg, p) : null, simulated: !cfg.wompi.enabled });
  }));

  // Historial de pagos del conductor (todos los intentos, con su estado) y verificación directa con Wompi de un pago pendiente.
  // Conducción y mantenimiento predictivo (requiere la autorización firmada): indicador, recomendaciones, próximos servicios y repuestos en camino.
  r.get('/driving', wrap((req, res) => {
    const c = req.contract, u = db.prepare('SELECT id, odometer, vin FROM units WHERE id=?').get(c.unit_id);
    if (!hasConsent(db, c.id)) return res.json({ authorized: false });
    const orders = db.prepare("SELECT o.id, p.name part, o.qty, o.status, o.delivery_mode deliveryMode, o.delivery_address address, o.needed_by neededBy, o.eta FROM part_orders o JOIN parts p ON p.id=o.part_id WHERE o.unit_id=? AND o.status IN ('solicitada','confirmada','enviada') ORDER BY o.id DESC").all(u.id);
    res.json({ authorized: true, driving: drivingScore(db, u.id), ...kmPerDay(db, u), nextServices: predictServices(db, c, u), partsOnTheWay: orders });
  }));
  r.post('/parts-orders/:id/received', wrap((req, res) => {
    const o = db.prepare('SELECT * FROM part_orders WHERE id=? AND unit_id=?').get(Number(req.params.id), req.contract.unit_id);
    if (!o || o.delivery_mode !== 'domicilio') throw bad('Pedido no encontrado', 404);
    if (['recibida', 'cancelada'].includes(o.status)) throw bad(`El pedido ya está ${o.status}`, 409);
    db.prepare("UPDATE part_orders SET status='recibida', received_at=datetime('now'), updated_at=datetime('now') WHERE id=?").run(o.id); res.json({ ok: true });
  }));
  r.get('/payments', wrap((req, res) => {
    const rows = db.prepare('SELECT reference,amount,status,method,provider_tx txId,created_at createdAt,updated_at updatedAt FROM payments WHERE contract_id=? ORDER BY id DESC LIMIT 200').all(req.contract.id);
    const ok = rows.filter((x) => x.status === 'aprobado');
    res.json({ payments: rows, totals: { approved: ok.reduce((s, x) => s + x.amount, 0), count: ok.length, pending: rows.filter((x) => x.status === 'pendiente').length },
      receipts: ok.map((x) => x.reference) });
  }));
  r.post('/payments/:reference/refresh', wrap(async (req, res) => {
    const p = db.prepare('SELECT * FROM payments WHERE reference=? AND contract_id=?').get(String(req.params.reference), req.contract.id);
    if (!p) throw bad('Pago no encontrado', 404);
    if (p.status === 'aprobado' || !ctx.wompi) return res.json({ status: p.status, checked: false });
    const tx = (await ctx.wompi.byReference(p.reference)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
    if (tx && mapWompiStatus(tx.status)) applyTransaction(db, cfg, p, tx);
    res.json({ status: db.prepare('SELECT status FROM payments WHERE id=?').get(p.id).status, checked: true });
  }));

  // Solo desarrollo/pruebas (PAYMENTS_SIMULATE=1 y sin credenciales Wompi).
  r.post('/pay/simulate', wrap((req, res) => {
    if (!cfg.payments.simulate || cfg.wompi.enabled) throw bad('No disponible', 404);
    const p = db.prepare("SELECT * FROM payments WHERE reference=? AND contract_id=?").get(String(req.body?.reference), req.contract.id);
    if (!p) throw bad('Pago no encontrado', 404);
    creditPayment(db, p, { txId: 'SIM', method: 'SIMULADO' });
    res.json({ ok: true });
  }));

  r.get('/maintenance', wrap((req, res) => res.json({ schedule: maintenanceSchedule(db, req.contract),
    appointments: db.prepare(`SELECT p.id,p.scheduled_at,p.type,p.status,sc.name center,h.id act_id FROM appointments p JOIN service_centers sc ON sc.id=p.center_id
      LEFT JOIN handover_acts h ON h.appointment_id=p.id WHERE p.contract_id=? ORDER BY p.scheduled_at DESC`).all(req.contract.id),
    centers: db.prepare('SELECT id,name,city,address,phone FROM service_centers WHERE active=1').all() })));

  r.post('/appointments', wrap((req, res) => {
    const b = req.body || {};
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(00|30)$/.exec(String(b.scheduledAt || ''));
    if (!m) throw bad('Fecha/hora inválida (formato AAAA-MM-DDTHH:00 o :30)');
    const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
    const dow = dt.getUTCDay(), hour = +m[4];
    if (dow === 0 || hour < 7 || hour > 16) throw bad('Atención de lunes a sábado, 7:00–16:30');
    if (dt.getTime() - 5 * 3600e3 < Date.now() + 2 * 3600e3) throw bad('La cita debe ser con al menos 2 horas de anticipación'); // hora Colombia = UTC-5
    if (!['mantenimiento_programado', 'revision', 'reparacion'].includes(b.type)) throw bad('Tipo de servicio inválido');
    const sc = db.prepare('SELECT * FROM service_centers WHERE id=? AND active=1').get(Number(b.centerId));
    if (!sc) throw bad('Centro de servicio no encontrado', 404);
    const taken = db.prepare("SELECT COUNT(*) n FROM appointments WHERE center_id=? AND scheduled_at=? AND status<>'cancelada'").get(sc.id, b.scheduledAt).n;
    if (taken >= sc.capacity) throw bad('Horario sin cupo en este centro', 409);
    const id = db.prepare('INSERT INTO appointments (contract_id,center_id,scheduled_at,type,notes) VALUES (?,?,?,?,?)')
      .run(req.contract.id, sc.id, b.scheduledAt, b.type, String(b.notes ?? '').slice(0, 500) || null).lastInsertRowid;
    res.status(201).json({ id: Number(id) });
  }));

  r.post('/appointments/:id/cancel', wrap((req, res) => {
    const x = db.prepare("UPDATE appointments SET status='cancelada' WHERE id=? AND contract_id=? AND status='programada'").run(Number(req.params.id), req.contract.id);
    if (!x.changes) throw bad('No se puede cancelar', 409);
    res.json({ ok: true });
  }));

  r.get('/acts', wrap((req, res) => res.json(db.prepare('SELECT h.id FROM handover_acts h JOIN appointments p ON p.id=h.appointment_id WHERE p.contract_id=? ORDER BY h.id DESC').all(req.contract.id).map((x) => actView(db, x.id)))));
  r.get('/acts/:id', wrap((req, res) => {
    const a = actView(db, Number(req.params.id));
    if (!a || a.contract_id !== req.contract.id) throw bad('No encontrada', 404);
    res.json(a);
  }));
  r.post('/acts/:id/sign', wrap((req, res) => {
    const a = actView(db, Number(req.params.id));
    if (!a || a.contract_id !== req.contract.id) throw bad('No encontrada', 404);
    if (a.customer_signed_at) throw bad('Ya firmada', 409);
    const n = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
    if (n(req.body?.signatureName || '') !== n(a.full_name)) throw bad('La firma debe coincidir con tu nombre completo');
    db.prepare("UPDATE handover_acts SET customer_signature=?, customer_signed_at=datetime('now'), customer_ip=? WHERE id=?").run(a.full_name, req.ip, a.id);
    res.json({ ok: true });
  }));

  r.get('/inspections', wrap((req, res) => res.json(db.prepare('SELECT id FROM inspections WHERE contract_id=? AND status=\'completa\' ORDER BY id DESC').all(req.contract.id)
    .map((x) => inspectionView(db, x.id, fileUrl)))));
  return r;
}

export function webhookRoute(ctx) {
  const { db, cfg } = ctx;
  const r = Router();
  r.post('/wompi', wrap(async (req, res) => {
    if (!cfg.wompi.eventsSecret) throw bad('Webhook no configurado', 503);
    const ev = req.body || {}, sig = ev.signature;
    if (!sig || !Array.isArray(sig.properties) || !sig.checksum || ev.timestamp == null) throw bad('Evento inválido', 400);
    const get = (path) => path.split('.').reduce((o, k) => o?.[k], ev.data);
    const concat = sig.properties.map((p) => String(get(p) ?? '')).join('') + ev.timestamp + cfg.wompi.eventsSecret;
    if (!safeEq(crypto.createHash('sha256').update(concat).digest('hex'), String(sig.checksum).toLowerCase())) { logEvent(db, { provider: 'wompi', direction: 'in', kind: 'webhook', status: 'rechazado', detail: 'firma inválida' }); throw bad('Firma inválida', 401); }
    const tx = ev.data?.transaction;
    if (ev.event !== 'transaction.updated' || !tx) return res.json({ ok: true, ignored: true });
    if (String(tx.reference).startsWith('MK')) { const o = await applyMarketPayment(ctx, tx); logEvent(db, { provider: 'wompi', direction: 'in', kind: 'webhook_mercado', status: o && !o.mismatch ? 'ok' : 'error', ref: String(tx.reference), detail: tx.status }); return res.json({ ok: true, ...(o?.mismatch ? { mismatch: true } : {}) }); }
    const p = db.prepare('SELECT * FROM payments WHERE reference=?').get(String(tx.reference));
    if (!p) { logEvent(db, { provider: 'wompi', direction: 'in', kind: 'webhook', status: 'ignorado', ref: String(tx.reference), detail: 'referencia desconocida' }); return res.json({ ok: true, ignored: true }); }
    const out = applyTransaction(db, cfg, p, tx);
    logEvent(db, { provider: 'wompi', direction: 'in', kind: 'webhook', status: out.mismatch ? 'error' : 'ok', ref: p.reference, detail: `${tx.status}${out.mismatch ? ' · monto/moneda no coinciden' : ''}` });
    if (out.mismatch) return res.json({ ok: true, mismatch: true });
    res.json({ ok: true });
  }));
  return r;
}
