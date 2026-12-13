import { Router } from 'express';
import { bad, wrap, limiter } from '../lib.js';
import { allow, auditor } from './auth.js';
import { runAutopay, cancel as cancelAutopay, enroll, view as autopayView, autopayText, AUTOPAY_VERSION } from '../autopay.js';
import { generate, dispatch, getPrefs, setPrefs, localParts } from '../notify.js';
import { trainMoraModel, scoreAll, activeModel, scoreContract, sohStats, sohAlerts, unitResidual, contractEconomics, fleetEconomics, FEATURES } from '../risk.js';
import { ensureGeofence, haversine, openTheft, transitionTheft, theftView, evidencePackage, signalLossCheck, hasAntitheft } from '../security.js';
import { evaluateApplication, decisionStats } from '../decision.js';
import { addIncome, incomeSummary, hasIncomeConsent, grantIncomeConsent } from '../income.js';
import { registerBuyer, buyerAuth, catalogForVin, placeMarketOrder } from '../market.js';
import { createLead, LEAD_KINDS, REWARDS, pointsBalance, redeem, awardPoints } from '../services.js';
import { createLot, placeBid, closeLots, lotView } from '../auction.js';
import { apiKeyAuth, logEvent } from '../integrations.js';
import { backupDb, runJob } from '../ops.js';
import { portfolio } from '../collections.js';
import { statement } from '../finance.js';

const today = () => new Date().toISOString().slice(0, 10);
const MGMT = allow('gerente', 'analista'), FIN = allow('gerente', 'analista', 'contador');

// ---------------- Panel (staff) ----------------
export function growthAdminRoutes(ctx) {
  const { db, cfg } = ctx, r = Router(), audit = auditor(db);

  // Recaudo automático
  r.get('/autopay', FIN, wrap((req, res) => res.json(db.prepare("SELECT a.contract_id contractId, a.status, a.source_label card, a.max_amount maxAmount, a.fails, a.next_try nextTry, a.last_attempt_at lastAttemptAt, a.last_error lastError, ap.full_name holder, u.plate FROM autopay a JOIN contracts c ON c.id=a.contract_id JOIN applications ap ON ap.id=c.application_id JOIN units u ON u.id=c.unit_id ORDER BY a.status, a.contract_id").all())));
  r.post('/autopay/run', MGMT, wrap(async (req, res) => { const out = await runAutopay(ctx); audit(req, 'autopago_ejecutar', null, null, JSON.stringify(out)); res.json(out); }));
  r.post('/autopay/:contractId/cancel', MGMT, wrap((req, res) => { const v = cancelAutopay(db, Number(req.params.contractId)); if (!v) throw bad('Sin autopago', 404); audit(req, 'autopago_cancelar', 'contract', req.params.contractId); res.json(v); }));

  // Notificaciones
  r.get('/notifications', MGMT, wrap((req, res) => {
    const st = String(req.query.status || '');
    res.json({ configured: { whatsapp: !!ctx.whatsapp, push: !!ctx.push }, window: { nowLocal: localParts(new Date()) },
      counts: Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM notifications GROUP BY status').all().map((x) => [x.status, x.n])),
      rows: db.prepare(`SELECT n.id, n.contract_id contractId, a.full_name holder, n.channel, n.kind, n.category, n.body, n.status, n.error, n.created_at createdAt, n.sent_at sentAt FROM notifications n JOIN contracts c ON c.id=n.contract_id JOIN applications a ON a.id=c.application_id ${st ? 'WHERE n.status=?' : ''} ORDER BY n.id DESC LIMIT 200`).all(...(st ? [st] : [])) });
  }));
  r.post('/notifications/run', MGMT, wrap(async (req, res) => { const g = generate(db), d = await dispatch(ctx); audit(req, 'notificaciones_ejecutar', null, null, JSON.stringify({ g, d })); res.json({ generated: g, dispatched: d }); }));
  r.post('/notifications/:id/mark-sent', MGMT, wrap((req, res) => {
    const x = db.prepare("UPDATE notifications SET status='enviada', sent_at=datetime('now'), error='envío manual' WHERE id=? AND status IN ('cola','error')").run(Number(req.params.id));
    if (!x.changes) throw bad('No encontrada o ya procesada', 404); audit(req, 'notificacion_manual', 'notification', req.params.id); res.json({ ok: true });
  }));
  r.post('/notifications/:id/requeue', MGMT, wrap((req, res) => { const x = db.prepare("UPDATE notifications SET status='cola', error=NULL WHERE id=? AND status='error'").run(Number(req.params.id)); if (!x.changes) throw bad('No encontrada', 404); res.json({ ok: true }); }));

  // Riesgo de mora, economía y salud de batería
  r.get('/management/risk', MGMT, wrap((req, res) => {
    const m = activeModel(db), rows = db.prepare("SELECT l.*, a.full_name holder, u.plate FROM risk_last l JOIN contracts c ON c.id=l.contract_id JOIN applications a ON a.id=c.application_id JOIN units u ON u.id=c.unit_id ORDER BY l.prob DESC").all()
      .map((x) => ({ contractId: x.contract_id, holder: x.holder, plate: x.plate, prob: x.prob, band: x.band, factors: JSON.parse(x.factors), scoredOn: x.scored_on }));
    res.json({ model: { id: m.id, calibrated: m.calibrated, metrics: m.metrics, trainedAt: m.trainedAt, features: FEATURES.map(([k, l], i) => ({ key: k, label: l, weight: +m.model.weights[i].toFixed(3) })), intercept: +m.model.intercept.toFixed(3) },
      summary: { alto: rows.filter((x) => x.band === 'alto').length, medio: rows.filter((x) => x.band === 'medio').length, bajo: rows.filter((x) => x.band === 'bajo').length }, rows,
      note: 'El indicador de conducción no es una variable del modelo. Las probabilidades son orientativas hasta que el modelo esté calibrado con datos propios.' });
  }));
  r.post('/management/risk/train', allow('gerente'), wrap((req, res) => { const out = trainMoraModel(db, today(), req.user.email); audit(req, 'riesgo_entrenar', 'risk_model', out.id, JSON.stringify(out.metrics)); res.json({ id: out.id, calibrated: out.calibrated, metrics: out.metrics }); }));
  r.post('/management/risk/score', MGMT, wrap((req, res) => res.json(scoreAll(db, today()))));
  r.get('/management/risk/:contractId', MGMT, wrap((req, res) => { if (!db.prepare('SELECT 1 FROM contracts WHERE id=?').get(Number(req.params.contractId))) throw bad('No encontrado', 404); res.json(scoreContract(db, Number(req.params.contractId), today())); }));
  r.get('/management/economics', FIN, wrap((req, res) => {
    if (req.query.contractId) { const e = contractEconomics(db, cfg, Number(req.query.contractId), today()); if (!e) throw bad('No encontrado', 404); return res.json(e); }
    res.json(fleetEconomics(db, cfg, today()));
  }));
  r.get('/management/units/:id/health', MGMT, wrap((req, res) => { const id = Number(req.params.id); if (!db.prepare('SELECT 1 FROM units WHERE id=?').get(id)) throw bad('No encontrada', 404); res.json({ unitId: id, battery: sohStats(db, id), residual: unitResidual(db, cfg, id, today()) }); }));

  // Antirrobo activo
  const SEC = allow('gerente', 'analista');
  r.get('/security/alerts', SEC, wrap((req, res) => {
    const st = String(req.query.status || 'abierta');
    res.json(db.prepare('SELECT a.id, a.unit_id unitId, u.plate, a.contract_id contractId, a.kind, a.severity, a.detail, a.status, a.created_at createdAt, a.resolution FROM alerts a JOIN units u ON u.id=a.unit_id WHERE a.status=? ORDER BY a.id DESC LIMIT 200').all(st).map((x) => ({ ...x, detail: x.detail ? JSON.parse(x.detail) : null })));
    audit(req, 'alertas_consulta', 'alerts', null, st);
  }));
  r.patch('/security/alerts/:id', SEC, wrap((req, res) => {
    const { status, resolution } = req.body || {}; if (!['atendida', 'descartada'].includes(status)) throw bad('Estado: atendida o descartada');
    if (String(resolution ?? '').trim().length < 5) throw bad('Describe la gestión realizada');
    const x = db.prepare("UPDATE alerts SET status=?, resolution=?, resolved_by=?, resolved_at=datetime('now') WHERE id=? AND status='abierta'").run(status, String(resolution).slice(0, 500), req.user.email, Number(req.params.id));
    if (!x.changes) throw bad('No encontrada o ya resuelta', 404); audit(req, 'alerta_resolver', 'alert', req.params.id, status); res.json({ ok: true });
  }));
  r.post('/security/scan', SEC, wrap((req, res) => res.json({ sinSenal: signalLossCheck(db), sohBajo: sohAlerts(db) })));
  r.get('/security/geofences', SEC, wrap((req, res) => { const c = Number(req.query.contractId); if (c) ensureGeofence(db, c); res.json(db.prepare('SELECT * FROM geofences WHERE active=1' + (c ? ' AND contract_id=?' : ' ORDER BY id DESC LIMIT 200')).all(...(c ? [c] : []))); }));
  r.post('/security/geofences', SEC, wrap((req, res) => {
    const b = req.body || {}, c = Number(b.contractId), lat = Number(b.lat), lng = Number(b.lng), rad = Number(b.radiusM ?? 500);
    if (!db.prepare('SELECT 1 FROM contracts WHERE id=?').get(c)) throw bad('Contrato no encontrado', 404);
    if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) || !Number.isInteger(rad) || rad < 100 || rad > 50000) throw bad('Coordenadas o radio inválidos (100–50.000 m)');
    const id = Number(db.prepare('INSERT INTO geofences (contract_id,name,kind,lat,lng,radius_m) VALUES (?,?,?,?,?,?)').run(c, String(b.name ?? 'Zona').slice(0, 80), 'zona', lat, lng, rad).lastInsertRowid); audit(req, 'geocerca_crear', 'contract', c); res.status(201).json({ id });
  }));
  r.get('/security/theft', SEC, wrap((req, res) => res.json(db.prepare('SELECT t.id, t.contract_id contractId, t.status, t.report_ref reportRef, t.created_at createdAt, u.plate FROM theft_events t JOIN units u ON u.id=t.unit_id ORDER BY t.id DESC LIMIT 100').all())));
  r.post('/security/theft', SEC, wrap((req, res) => { const t = openTheft(db, { contractId: Number(req.body?.contractId), notes: req.body?.notes }, req.user.email); audit(req, 'hurto_abrir', 'theft', t.id, t.plate); res.status(201).json(t); }));
  r.get('/security/theft/:id', SEC, wrap((req, res) => { const t = theftView(db, Number(req.params.id)); if (!t) throw bad('No encontrado', 404); res.json(t); }));
  r.post('/security/theft/:id/transition', SEC, wrap((req, res) => { const t = transitionTheft(db, Number(req.params.id), req.body || {}, req.user.email); audit(req, 'hurto_transicion', 'theft', t.id, t.status); res.json(t); }));
  r.get('/security/theft/:id/evidence', SEC, wrap((req, res) => { const p = evidencePackage(db, Number(req.params.id)); audit(req, 'hurto_evidencia', 'theft', req.params.id, `${p.track24h.length} ubicaciones`); res.json(p); }));

  // Decisión automática
  r.get('/decision/queue', allow('analista'), wrap((req, res) => res.json({ autoApprove: !!cfg.decision?.autoApprove, biometric: !!ctx.biometric, ...decisionStats(db) })));
  r.post('/decision/applications/:id/evaluate', allow('analista'), wrap(async (req, res) => { const o = await evaluateApplication(ctx, Number(req.params.id)); if (!o) throw bad('Solicitud no evaluable', 404); audit(req, 'decision_evaluar', 'application', req.params.id, o.decision); res.json(o); }));
  r.post('/decision/run', allow('analista'), wrap(async (req, res) => { const out = []; for (const a of db.prepare("SELECT id FROM applications WHERE status IN ('enviada','en_revision')").all()) out.push(await evaluateApplication(ctx, a.id)); res.json({ evaluated: out.length, aprobable: out.filter((x) => x.decision === 'aprobable').length, aprobadas: out.filter((x) => x.approved).length }); }));

  // Ingresos, servicios y puntos (vista del equipo)
  r.get('/income/:contractId', MGMT, wrap((req, res) => res.json(incomeSummary(db, Number(req.params.contractId)))));
  r.get('/services/leads', MGMT, wrap((req, res) => res.json(db.prepare('SELECT l.id, l.contract_id contractId, a.full_name holder, a.phone, l.kind, l.status, l.data, l.partner, l.note, l.created_at createdAt FROM service_leads l JOIN contracts c ON c.id=l.contract_id JOIN applications a ON a.id=c.application_id ORDER BY l.id DESC LIMIT 200').all().map((x) => ({ ...x, data: JSON.parse(x.data) })))));
  r.patch('/services/leads/:id', MGMT, wrap((req, res) => {
    const { status, partner, note } = req.body || {}; if (!['contactado', 'cerrado', 'rechazado'].includes(status)) throw bad('Estado: contactado, cerrado o rechazado');
    const x = db.prepare("UPDATE service_leads SET status=?, partner=COALESCE(?,partner), note=COALESCE(?,note), updated_at=datetime('now') WHERE id=?").run(status, partner ? String(partner).slice(0, 80) : null, note ? String(note).slice(0, 300) : null, Number(req.params.id));
    if (!x.changes) throw bad('No encontrada', 404); audit(req, 'lead_servicio', 'lead', req.params.id, status); res.json({ ok: true });
  }));

  // Marketplace de terceros
  r.get('/market/buyers', MGMT, wrap((req, res) => res.json(db.prepare('SELECT id,name,nit,email,phone,status,approved_by approvedBy,created_at createdAt FROM market_buyers ORDER BY id DESC').all())));
  r.patch('/market/buyers/:id', MGMT, wrap((req, res) => {
    const st = req.body?.status; if (!['aprobado', 'suspendido'].includes(st)) throw bad('Estado: aprobado o suspendido');
    const x = db.prepare('UPDATE market_buyers SET status=?, approved_by=? WHERE id=?').run(st, req.user.email, Number(req.params.id)); if (!x.changes) throw bad('No encontrado', 404); audit(req, 'comprador_estado', 'market_buyer', req.params.id, st); res.json({ ok: true });
  }));
  r.get('/market/vin-patterns', MGMT, wrap((req, res) => res.json(db.prepare('SELECT p.*, v.model FROM vin_patterns p JOIN vehicles v ON v.id=p.vehicle_id ORDER BY p.id').all())));
  r.post('/market/vin-patterns', MGMT, wrap((req, res) => {
    const wmi = String(req.body?.wmi ?? '').toUpperCase(), vds = String(req.body?.vds ?? '').toUpperCase(), v = Number(req.body?.vehicleId);
    if (!/^[A-HJ-NPR-Z0-9]{3}$/.test(wmi) || !/^[A-HJ-NPR-Z0-9]{0,6}$/.test(vds)) throw bad('WMI (3) y VDS (0–6) inválidos'); if (!db.prepare('SELECT 1 FROM vehicles WHERE id=?').get(v)) throw bad('Vehículo inválido');
    const id = Number(db.prepare('INSERT INTO vin_patterns (wmi,vds,vehicle_id,note) VALUES (?,?,?,?) ON CONFLICT(wmi,vds) DO UPDATE SET vehicle_id=excluded.vehicle_id').run(wmi, vds, v, req.body?.note ? String(req.body.note).slice(0, 100) : null).lastInsertRowid);
    audit(req, 'vin_patron', 'vin_pattern', id, `${wmi}${vds}`); res.status(201).json({ id });
  }));
  r.get('/market/orders', MGMT, wrap((req, res) => res.json(db.prepare('SELECT o.id, b.name buyer, o.vin, o.oem, o.qty, o.status, o.external_ref externalRef, o.payment_status paymentStatus, o.created_at createdAt FROM market_orders o JOIN market_buyers b ON b.id=o.buyer_id ORDER BY o.id DESC LIMIT 200').all())));

  // Subastas de unidades recuperadas
  r.get('/auctions', MGMT, wrap((req, res) => res.json(db.prepare('SELECT * FROM auction_lots ORDER BY id DESC LIMIT 100').all().map((l) => lotView(db, l, true)))));
  r.post('/auctions', allow('gerente'), wrap((req, res) => { const o = createLot(db, cfg, req.body || {}, req.user.email, today()); audit(req, 'subasta_crear', 'auction_lot', o.id, `reserva ${o.reservePrice}`); res.status(201).json(o); }));
  r.post('/auctions/close', allow('gerente'), wrap((req, res) => { const n = closeLots(db); audit(req, 'subasta_cerrar', null, null, String(n)); res.json({ closed: n }); }));
  r.get('/auctions/:id', MGMT, wrap((req, res) => { const l = db.prepare('SELECT * FROM auction_lots WHERE id=?').get(Number(req.params.id)); if (!l) throw bad('No encontrado', 404); res.json({ ...lotView(db, l, true), bidList: db.prepare('SELECT bidder, doc, amount, created_at createdAt FROM auction_bids WHERE lot_id=? ORDER BY amount DESC').all(l.id) }); }));

  // Operación
  r.get('/ops/jobs', allow('gerente'), wrap((req, res) => res.json(db.prepare('SELECT name,last_run_at lastRunAt,last_status lastStatus,last_detail lastDetail,runs,errors FROM jobs ORDER BY name').all())));
  r.post('/ops/backup', allow(), wrap((req, res) => { const o = backupDb(db, ctx.cfg.backupDir); audit(req, 'respaldo', null, null, o.file); res.json(o); }));
  r.post('/ops/jobs/:name/run', allow(), wrap(async (req, res) => { const j = ctx.jobs?.[req.params.name]; if (!j) throw bad('Job desconocido', 404); const o = await runJob(db, req.params.name, j); audit(req, 'job_ejecutar', null, null, req.params.name); res.json(o); }));
  return r;
}

// ---------------- Portal del conductor ----------------
export function growthPortalRoutes(ctx) {
  const { db, cfg } = ctx, r = Router();
  r.get('/autopay', wrap(async (req, res) => res.json({ available: !!ctx.wompi || cfg.payments.simulate,
    // Datos públicos para tokenizar la tarjeta DIRECTO en Wompi desde el navegador/app (el número de tarjeta nunca pasa por este servidor)
    wompi: ctx.wompi ? { publicKey: cfg.wompi.publicKey, apiUrl: cfg.wompi.apiUrl, acceptance: await ctx.wompi.acceptance() } : null, enrollment: autopayView(db, req.contract.id), terms: { version: AUTOPAY_VERSION, text: autopayText(cfg, '{tope}'), minMax: Math.max(50000, req.contract.weekly_payment) } })));
  r.post('/autopay', wrap(async (req, res) => res.status(201).json(await enroll(ctx, req.contract, { ...req.body, ip: req.ip, simulate: cfg.payments.simulate && !ctx.wompi }))));
  r.delete('/autopay', wrap((req, res) => res.json(cancelAutopay(db, req.contract.id) ?? { status: 'sin_autopago' })));

  r.get('/notifications/prefs', wrap((req, res) => res.json({ ...getPrefs(db, req.contract.id), whatsappAvailable: !!ctx.whatsapp })));
  r.put('/notifications/prefs', wrap((req, res) => res.json(setPrefs(db, req.contract.id, { whatsapp: req.body?.whatsapp, push: req.body?.push }))));
  r.post('/push-token', wrap((req, res) => {
    const t = String(req.body?.token ?? ''); if (!/^[A-Za-z0-9:_\-\[\]\.]{10,200}$/.test(t)) throw bad('Token inválido');
    db.prepare('INSERT OR IGNORE INTO push_tokens (contract_id,token,platform) VALUES (?,?,?)').run(req.contract.id, t, String(req.body?.platform ?? '').slice(0, 10) || null); res.status(201).json({ ok: true });
  }));
  r.get('/notifications', wrap((req, res) => res.json(db.prepare("SELECT id, kind, body, channel, status, created_at createdAt FROM notifications WHERE contract_id=? AND status IN ('enviada','cola') ORDER BY id DESC LIMIT 30").all(req.contract.id))));

  r.get('/income', wrap((req, res) => res.json({ ...incomeSummary(db, req.contract.id), platformFeedAuthorized: hasIncomeConsent(db, req.contract.id) })));
  r.post('/income', wrap((req, res) => { const n = addIncome(db, req.contract.id, req.body?.entries, 'conductor'); res.status(201).json({ saved: n, ...incomeSummary(db, req.contract.id) }); }));
  r.post('/income/consent', wrap((req, res) => { if (req.body?.accept !== true) throw bad('Debes aceptar'); grantIncomeConsent(db, req.contract, req.ip); res.json({ platformFeedAuthorized: true }); }));

  r.get('/services', wrap((req, res) => res.json({ kinds: LEAD_KINDS, leads: db.prepare('SELECT id, kind, status, created_at createdAt FROM service_leads WHERE contract_id=? ORDER BY id DESC').all(req.contract.id) })));
  r.post('/services/leads', wrap((req, res) => res.status(201).json(createLead(db, req.contract, req.body))));
  r.get('/points', wrap((req, res) => { awardPoints(db); res.json({ balance: pointsBalance(db, req.contract.id), rewards: REWARDS, history: db.prepare('SELECT points, reason, created_at createdAt FROM points_ledger WHERE contract_id=? ORDER BY id DESC LIMIT 30').all(req.contract.id) }); }));
  r.post('/points/redeem', wrap((req, res) => res.status(201).json(redeem(db, req.contract.id, req.body?.rewardId))));
  return r;
}

// ---------------- API pública /api/v1 ----------------
export function growthPublicRoutes(ctx) {
  const { db } = ctx, r = Router();
  r.post('/income', apiKeyAuth(db, 'income'), wrap((req, res) => {
    const b = req.body || {}, c = db.prepare('SELECT c.* FROM contracts c JOIN units u ON u.id=c.unit_id WHERE u.vin=? ORDER BY c.id DESC').get(String(b.vin ?? '').toUpperCase());
    if (!c) throw bad('VIN sin contrato', 404);
    if (!hasIncomeConsent(db, c.id)) throw bad('El conductor no autorizó recibir sus ingresos de plataformas', 409);
    const n = addIncome(db, c.id, b.entries, `api:${req.apiKey.name}`.slice(0, 40)); logEvent(db, { provider: 'ingresos', direction: 'in', kind: 'semanas', ref: String(b.vin), detail: `${n} semanas` }); res.status(201).json({ saved: n });
  }));
  r.post('/market/register', limiter(10, 3600e3), wrap((req, res) => res.status(201).json({ ...registerBuyer(db, req.body), note: 'Guarda el token: no se vuelve a mostrar. La cuenta debe ser aprobada por la empresa.' })));
  const B = buyerAuth(db);
  r.get('/market/catalog', B, wrap((req, res) => res.json(catalogForVin(db, req.query.vin))));
  r.post('/market/orders', B, wrap(async (req, res) => res.status(201).json(await placeMarketOrder(ctx, req.buyer, req.body))));
  r.get('/market/orders', B, wrap((req, res) => res.json(db.prepare('SELECT id, vin, oem, qty, status, external_ref externalRef, payment_status paymentStatus, created_at createdAt FROM market_orders WHERE buyer_id=? ORDER BY id DESC LIMIT 100').all(req.buyer.id))));
  r.get('/market/auctions', B, wrap((req, res) => res.json(db.prepare("SELECT * FROM auction_lots WHERE status='abierta' AND closes_at > ? ORDER BY closes_at").all(new Date().toISOString()).map((l) => lotView(db, l)))));
  r.post('/market/auctions/:id/bids', B, wrap((req, res) => res.status(201).json(placeBid(db, req.buyer, req.params.id, req.body?.amount, req.body?.contact))));
  return r;
}
