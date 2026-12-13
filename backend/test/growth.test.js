import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createUser } from '../src/routes/auth.js';
import { createCharges, addDays } from '../src/finance.js';
import { runAutopay } from '../src/autopay.js';
import { generate, dispatch, holidays, contactAllowed, toE164 } from '../src/notify.js';
import { xirr, auc, trainMoraModel, scoreAll, residualValue, loadContract, featuresAt, overdueAge } from '../src/risk.js';
import { runJob, backupDb, validateConfig } from '../src/ops.js';
import { closeLots } from '../src/auction.js';
import { signalLossCheck } from '../src/security.js';
import { loadConfig } from '../src/app.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-')), db = openDb(':memory:'), PW = 'Contrasena-Segura-123', J = { 'content-type': 'application/json' };
const today = new Date().toISOString().slice(0, 10);
const mock = { sources: [], charges: [], wa: [], bio: [], mkt: [], txMode: 'APPROVED', bioMode: true, waFail: false };
const srv = http.createServer((req, res) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
  const body = ch.length ? JSON.parse(Buffer.concat(ch).toString()) : null, u = new URL(req.url, 'http://x'), send = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.method === 'POST' && u.pathname === '/v1/payment_sources') { mock.sources.push(body); return send({ data: { id: 777 + mock.sources.length, status: 'AVAILABLE', public_data: { last_four: '4242' } } }); }
  if (req.method === 'POST' && u.pathname === '/v1/transactions') { mock.charges.push(body); return send({ data: { id: 'tx-' + body.reference, status: mock.txMode, reference: body.reference, amount_in_cents: body.amount_in_cents, currency: body.currency, payment_method_type: 'CARD' } }); }
  if (u.pathname === '/v1/transactions') return send({ data: [] });
  if (u.pathname === '/wa/PH1/messages') { if (mock.waFail) return send({ error: 'x' }, 500); mock.wa.push({ auth: req.headers.authorization, body }); return send({ messages: [{ id: 'wamid.' + mock.wa.length }] }); }
  if (u.pathname === '/chk/biometric') { mock.bio.push(body); return send({ match: mock.bioMode, liveness: mock.bioMode, score: 0.97, reportRef: 'BIO-1' }); }
  if (u.pathname === '/mkt/parts/search') return send(u.searchParams.get('q') === 'DF-PAD-002' ? [{ sku: 'MKT-PAD-2', oem: 'DF-PAD-002', price: 210000, currency: 'COP', leadDays: 3 }] : []);
  if (u.pathname === '/v1/merchants/pub') return send({ data: { presigned_acceptance: { acceptance_token: 'acc-xyz', permalink: 'https://wompi.co/terminos' } } });
  if (u.pathname === '/mkt/orders') { mock.mkt.push(body); return send({ orderId: 'EXT-' + body.externalRef, status: 'confirmada' }); }
  send({ error: 'nf' }, 404);
}); }).listen(0);
const mp = srv.address().port;
const cfgOver = { uploadDir: dir, fileKey: crypto.randomBytes(32), baseUrl: 'http://app.test', payments: { simulate: false },
  wompi: { publicKey: 'pub', integritySecret: 'integ', eventsSecret: 'ev', privateKey: 'prv_test', apiUrl: `http://localhost:${mp}/v1` },
  whatsapp: { token: 'wa-token', phoneId: 'PH1', apiUrl: `http://localhost:${mp}/wa` }, checks: { url: `http://localhost:${mp}/chk`, apiKey: 'ck' }, marketplace: { url: `http://localhost:${mp}/mkt`, apiKey: 'mk' },
  backupDir: path.join(dir, 'bk'), decision: { autoApprove: true } };
const app = createApp(db, cfgOver), s = app.listen(0), base = `http://localhost:${s.address().port}`;
test.after(() => { s.close(); srv.close(); });
const call = async (m, p, body, h = {}) => { const r = await fetch(base + p, { method: m, headers: { ...J, ...h }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch { b = t; } return { s: r.status, b }; };
createUser(db, { email: 'admin@g.co', name: 'Admin', role: 'admin', password: PW }); createUser(db, { email: 'ger@g.co', name: 'Ger', role: 'gerente', password: PW }); createUser(db, { email: 'srv@g.co', name: 'Srv', role: 'servicio', password: PW });
const tk = async (e) => ({ authorization: 'Bearer ' + (await call('POST', '/api/auth/login', { email: e, password: PW })).b.token });
const A = await tk('admin@g.co'), G = await tk('ger@g.co'), SV = await tk('srv@g.co');
let seq = 0;
// Escenario aislado: solicitud + unidad + contrato + cargos semanales
function mk({ phone = '3001112233', weekly = 780000, weeks = 96, startDaysAgo = 0, lat, lng, antitheft = false, apps, license = '2030-01-01' } = {}) {
  seq++; const vin = `9BWZZZ377TT${String(900000 + seq).padStart(6, '0')}`, plate = `GRW${String(10 + seq).slice(-2)}E`;
  const data = JSON.stringify({ personal: { fullName: `Conductor ${seq}`, phone, licenseExpiry: license }, apps: { apps: apps ?? [{ platform: 'uber', rating: 4.9, trips: 2500, monthsActive: 30 }] }, domicilio: { address: 'Cra 9 # 80-15', city: 'Bogotá' }, parqueadero: lat != null ? { address: 'Parq', lat, lng } : {} });
  const aid = Number(db.prepare("INSERT INTO applications (token_hash,vehicle_id,price,annual_rate,down_payment,weeks,weekly_payment,status,full_name,doc_number,email,phone,data,submitted_at) VALUES ('x',1,79900000,0.22,0,?,?,'contrato',?,?,?,?,?,datetime('now'))").run(weeks, weekly, `Conductor ${seq}`, `1000${seq}`, `c${seq}@x.co`, phone, data).lastInsertRowid);
  const uid = Number(db.prepare('INSERT INTO units (vehicle_id,vin,plate,year,odometer) VALUES (1,?,?,2026,0)').run(vin, plate).lastInsertRowid);
  const tok = crypto.randomBytes(24).toString('hex'), start = addDays(today, -startDaysAgo);
  const cid = Number(db.prepare('INSERT INTO contracts (application_id,unit_id,token_hash,price,down_payment,weeks,weekly_payment,annual_rate,discount_pct,purchase_ea,start_date) VALUES (?,?,?,79900000,0,?,?,0.22,0.3,0.22,?)').run(aid, uid, crypto.createHash('sha256').update(tok).digest('hex'), weeks, weekly, start).lastInsertRowid);
  createCharges(db, cid, start, weeks, weekly);
  if (antitheft) db.prepare("INSERT INTO consents (application_id,consent_id,text_version,text_sha256,signature_name) VALUES (?,'telemetria_antirrobo','v','x','C')").run(aid);
  return { aid, uid, cid, vin, plate, P: { 'x-portal': `${cid}.${tok}` } };
}
const pay = (cid, date, amount) => db.prepare("INSERT INTO ledger (contract_id,type,entry_date,amount,concept) VALUES (?,'pago',?,?,'t')").run(cid, date, amount);
const KEY = async (scopes) => ({ authorization: 'Bearer ' + (await call('POST', '/api/admin/integrations/keys', { name: 'k' + Math.random(), scopes }, A)).b.key });

test('operación: health, métricas, jobs con bloqueo, respaldo y validación de configuración', async () => {
  assert.equal((await call('GET', '/healthz')).b.ok, true);
  assert.equal((await call('GET', '/readyz')).b.db, 'ok');
  const m = await call('GET', '/metrics'); assert.match(m.b, /rentatoo_http_requests_total/); assert.match(m.b, /rentatoo_contracts_active/);
  const r = await fetch(base + '/healthz', { headers: { 'x-request-id': 'abc-123' } }); assert.equal(r.headers.get('x-request-id'), 'abc-123');
  // el bloqueo impide que dos instancias corran el mismo job
  let ran = 0; const p1 = runJob(db, 'demo', async () => { ran++; await new Promise((r2) => setTimeout(r2, 50)); return { ran }; });
  db.prepare("UPDATE jobs SET locked_by='otra' WHERE name='demo'").run();
  assert.equal((await runJob(db, 'demo', () => { ran++; })).skipped, true); await p1;
  assert.equal((await runJob(db, 'boom', () => { throw new Error('falló'); })).ok, false); assert.equal(db.prepare("SELECT errors FROM jobs WHERE name='boom'").get().errors, 1);
  const b = backupDb(db, path.join(dir, 'bk2'), { keep: 2, now: new Date('2026-01-01') }); backupDb(db, path.join(dir, 'bk2'), { keep: 2, now: new Date('2026-01-02') }); backupDb(db, path.join(dir, 'bk2'), { keep: 2, now: new Date('2026-01-03') });
  assert.ok(b.bytes > 0); assert.equal(fs.readdirSync(path.join(dir, 'bk2')).length, 2);
  const v = validateConfig(loadConfig({}), { NODE_ENV: 'production' }); assert.ok(v.errors.some((e) => /FILE_ENC_KEY/.test(e)) && v.errors.some((e) => /BASE_URL/.test(e)));
  assert.equal((await call('POST', '/api/admin/ops/backup', null, A)).s, 200); assert.equal((await call('POST', '/api/admin/ops/backup', null, G)).s, 403);
  assert.equal((await call('POST', '/api/admin/ops/jobs/puntos/run', null, A)).b.ok, true);
});

test('recaudo automático: autorización, cobro de lo vencido, reintentos y suspensión', async () => {
  const c = mk({ startDaysAgo: 20 }); // 2 cuotas vencidas
  assert.equal((await call('POST', '/api/portal/autopay', { cardToken: 't', acceptanceToken: 'a', maxAmount: 2000000, accept: false }, c.P)).s, 400);
  assert.equal((await call('POST', '/api/portal/autopay', { cardToken: 't', acceptanceToken: 'a', maxAmount: 100000, accept: true }, c.P)).s, 400); // tope < canon
  const e = await call('POST', '/api/portal/autopay', { cardToken: 'tok_1', acceptanceToken: 'acc_1', maxAmount: 2000000, accept: true }, c.P);
  assert.equal(e.s, 201); assert.equal(e.b.status, 'activo'); assert.equal(e.b.card, '····4242'); assert.match(e.b.consentSha, /^[a-f0-9]{64}$/); assert.equal(mock.sources[0].token, 'tok_1');
  mock.txMode = 'APPROVED'; const out = await runAutopay({ db, cfg: app.locals.cfg, wompi: (await import('../src/integrations.js')).makeWompiClient(app.locals.cfg, db) });
  assert.equal(out.approved >= 1, true);
  const ch = mock.charges.at(-1); assert.equal(ch.amount_in_cents, 1560000 * 100); assert.equal(ch.recurrent, true); assert.equal(ch.payment_source_id, 778);
  assert.equal(db.prepare("SELECT status, source FROM payments WHERE contract_id=?").get(c.cid).status, 'aprobado');
  assert.equal((await call('GET', '/api/portal/payments', null, c.P)).b.totals.approved, 1560000);
  // sin deuda no cobra por adelantado
  const n = mock.charges.length; await runAutopay({ db, cfg: app.locals.cfg, wompi: (await import('../src/integrations.js')).makeWompiClient(app.locals.cfg, db) }); assert.equal(mock.charges.length, n);
  // rechazos: 3 intentos separados 2 días y luego se suspende
  const d = mk({ startDaysAgo: 10 }); await call('POST', '/api/portal/autopay', { cardToken: 'tok_2', acceptanceToken: 'a', maxAmount: 1500000, accept: true }, d.P);
  const ctx = { db, cfg: app.locals.cfg, wompi: (await import('../src/integrations.js')).makeWompiClient(app.locals.cfg, db) }; mock.txMode = 'DECLINED';
  assert.equal((await runAutopay(ctx, today)).failed, 1); assert.equal((await runAutopay(ctx, today)).failed, 0); // mismo día: espera el reintento
  assert.equal((await runAutopay(ctx, addDays(today, 2))).failed, 1); const last = await runAutopay(ctx, addDays(today, 4));
  assert.equal(last.suspended, 1); assert.equal(db.prepare('SELECT status FROM autopay WHERE contract_id=?').get(d.cid).status, 'suspendido');
  mock.txMode = 'APPROVED';
  assert.equal((await call('DELETE', '/api/portal/autopay', null, c.P)).b.status, 'cancelado');
  assert.equal((await call('GET', '/api/admin/autopay', null, G)).b.length >= 2, true); assert.equal((await call('POST', '/api/admin/autopay/run', null, SV)).s, 403);
});

test('notificaciones: festivos y ventanas de contacto (Ley 2300), consentimiento, deduplicación y límite semanal', async () => {
  const h = holidays(2026); for (const d of ['2026-01-01', '2026-01-12', '2026-04-02', '2026-04-03', '2026-05-18', '2026-12-25']) assert.ok(h.has(d), d);
  assert.equal(h.has('2026-04-06'), false);
  const L = (iso) => new Date(iso); // Colombia = UTC-5
  assert.equal(contactAllowed('cobranza', L('2026-03-04T15:00:00Z')), true);   // miércoles 10:00
  assert.equal(contactAllowed('cobranza', L('2026-03-04T11:30:00Z')), false);  // 6:30
  assert.equal(contactAllowed('cobranza', L('2026-03-05T00:30:00Z')), false);  // miércoles 19:30
  assert.equal(contactAllowed('cobranza', L('2026-03-07T15:00:00Z')), true);   // sábado 10:00
  assert.equal(contactAllowed('cobranza', L('2026-03-07T21:00:00Z')), false);  // sábado 16:00
  assert.equal(contactAllowed('cobranza', L('2026-03-08T15:00:00Z')), false);  // domingo
  assert.equal(contactAllowed('cobranza', L('2026-04-03T15:00:00Z')), false);  // Viernes Santo
  assert.equal(contactAllowed('servicio', L('2026-03-08T15:00:00Z')), true);
  assert.equal(toE164('300 111 2233'), '573001112233'); assert.equal(toE164('1234'), null);

  const c = mk({ startDaysAgo: 10 }); // 1 cuota vencida hace 3 días → mora preventiva
  const ctx = { db, whatsapp: (await import('../src/notify.js')).makeWhatsapp(app.locals.cfg, db) };
  assert.equal(generate(db).mora >= 0, true); assert.equal(db.prepare('SELECT COUNT(*) n FROM notifications WHERE contract_id=?').get(c.cid).n, 0); // sin consentimiento no hay mensajes
  const pr = await call('PUT', '/api/portal/notifications/prefs', { whatsapp: true }, c.P); assert.equal(pr.b.whatsapp, true);
  const g = generate(db); assert.ok(g.mora >= 1); assert.equal(generate(db).mora, 0); // deduplicado
  const q = db.prepare("SELECT * FROM notifications WHERE contract_id=? AND kind='mora'").get(c.cid); assert.equal(q.category, 'cobranza'); assert.equal(q.channel, 'whatsapp');
  // domingo: se difiere; miércoles 10:00: se envía por WhatsApp con plantilla
  assert.equal((await dispatch(ctx, new Date('2026-03-08T15:00:00Z'))).deferred >= 1, true);
  const sent = await dispatch(ctx, new Date('2026-03-04T15:00:00Z')); assert.ok(sent.sent >= 1);
  const w = mock.wa.find((x) => x.body.to === '573001112233'); assert.equal(w.auth, 'Bearer wa-token'); assert.equal(w.body.template.name, 'ra_mora'); assert.match(w.body.template.components[0].parameters[0].text, /vencido/);
  assert.equal(db.prepare('SELECT status FROM notifications WHERE id=?').get(q.id).status, 'enviada');
  // límite: 1 cobranza por semana por canal
  db.prepare("INSERT INTO notifications (contract_id,channel,kind,category,body,dedupe_key) VALUES (?,'whatsapp','mora','cobranza','otro','x:1')").run(c.cid);
  assert.equal((await dispatch(ctx, new Date('2026-03-05T15:00:00Z'))).deferred >= 1, true);
  assert.ok((await dispatch(ctx, new Date('2026-03-12T15:00:00Z'))).sent >= 1);
  // pagos aprobados y citas generan mensajes de servicio
  db.prepare("INSERT INTO payments (contract_id,reference,amount,status) VALUES (?,?,?, 'aprobado')").run(c.cid, 'REF-N1', 100000);
  const cid2 = Number(db.prepare("INSERT INTO service_centers (name,city,address) VALUES ('Taller N','Bogotá','Calle 1')").run().lastInsertRowid);
  db.prepare("INSERT INTO appointments (contract_id,center_id,scheduled_at,type) VALUES (?,?,?,'mantenimiento')").run(c.cid, cid2, new Date(Date.now() + 12 * 3600e3).toISOString());
  const g2 = generate(db); assert.ok(g2.pago_aprobado >= 1 && g2.cita_24h >= 1);
  // WhatsApp caído: queda en error y se puede reencolar
  mock.waFail = true; const e = await dispatch(ctx, new Date('2026-03-12T16:00:00Z')); mock.waFail = false; assert.ok(e.errors >= 1);
  const bad1 = db.prepare("SELECT id FROM notifications WHERE status='error' LIMIT 1").get(); assert.equal((await call('POST', `/api/admin/notifications/${bad1.id}/requeue`, null, G)).s, 200);
  // baja del canal: lo pendiente se omite
  db.prepare("INSERT INTO notifications (contract_id,channel,kind,category,body,dedupe_key) VALUES (?,'whatsapp','x','servicio','b','x:2')").run(c.cid);
  await call('PUT', '/api/portal/notifications/prefs', { whatsapp: false }, c.P);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE contract_id=? AND status='cola'").get(c.cid).n, 0);
  const lst = await call('GET', '/api/admin/notifications', null, G); assert.equal(lst.b.configured.whatsapp, true); assert.equal((await call('GET', '/api/admin/notifications', null, SV)).s, 403);
});

test('SoH, valor residual, TCO y TIR', async () => {
  assert.ok(Math.abs(xirr([{ date: '2026-01-01', amount: -100 }, { date: '2027-01-01', amount: 110 }]) - 0.1) < 1e-3);
  assert.equal(xirr([{ date: '2026-01-01', amount: -100 }]), null);
  assert.equal(auc([0.9, 0.8, 0.2, 0.1], [1, 1, 0, 0]), 1); assert.equal(auc([0.5, 0.5], [1, 0]), 0.5);
  const nuevo = residualValue({ listPrice: 100e6, ageYears: 0, km: 0, soh: 100 }), viejo = residualValue({ listPrice: 100e6, ageYears: 4, km: 160000, soh: 75 });
  assert.ok(nuevo.value >= 100e6 && viejo.value < 45e6 && viejo.value > 10e6);
  assert.ok(residualValue({ listPrice: 100e6, ageYears: 2, km: 40000, soh: 70 }).value < residualValue({ listPrice: 100e6, ageYears: 2, km: 40000, soh: 98 }).value);
  const c = mk({ startDaysAgo: 70 }); for (let i = 1; i <= 10; i++) pay(c.cid, addDays(today, -70 + 7 * i), 780000);
  const K = await KEY(['telemetry']); const d = (n) => new Date(Date.now() - n * 864e5).toISOString();
  const rd = [[20, 0, 100], [16, 1500, 99.2], [12, 3000, 98.4], [8, 4500, 97.5], [4, 6000, 96.8]].map(([n, odo, soh]) => ({ ts: d(n), odometer: odo, soh }));
  assert.equal((await call('POST', '/api/v1/telemetry', { vin: c.vin, readings: rd }, K)).b.accepted, 5);
  assert.equal((await call('POST', '/api/v1/telemetry', { vin: c.vin, readings: [{ ts: d(1), soh: 120 }] }, K)).b.rejected.length, 1);
  const hl = await call('GET', `/api/admin/management/units/${c.uid}/health`, null, G); assert.equal(hl.s, 200);
  assert.ok(Math.abs(hl.b.battery.degradationPer10kKm - 5.3) < 0.8); assert.equal(hl.b.battery.soh, 96.8); assert.equal(hl.b.battery.alert, false); assert.ok(hl.b.battery.kmTo80 > 20000 && hl.b.battery.kmTo80 < 45000); assert.ok(hl.b.residual.value > 0);
  await call('POST', '/api/v1/telemetry', { vin: c.vin, readings: [{ ts: d(0.01), odometer: 7000, soh: 78 }] }, K);
  assert.equal((await call('POST', '/api/admin/security/scan', null, G)).b.sohBajo >= 1, true);
  assert.ok(db.prepare("SELECT 1 FROM alerts WHERE unit_id=? AND kind='soh_bajo'").get(c.uid));
  const ec = await call('GET', `/api/admin/management/economics?contractId=${c.cid}`, null, G); assert.equal(ec.s, 200);
  assert.equal(ec.b.acquisitionCost, Math.round(79900000 * 0.85)); assert.equal(ec.b.received, 7800000); assert.ok(ec.b.irrPurchase > 0 && ec.b.irrPurchase < 1); assert.ok(ec.b.irrRecovery < ec.b.irrPurchase); assert.equal(ec.b.costPerKm, 0);
  const fl = await call('GET', '/api/admin/management/economics', null, G); assert.ok(fl.b.contracts >= 1 && fl.b.totals.received >= 7800000); assert.equal((await call('GET', '/api/admin/management/economics', null, SV)).s, 403);
});

test('antirrobo activo: geocerca automática, alertas, protocolo de hurto y evidencia; sin inmovilización remota', async () => {
  const c = mk({ lat: 4.711, lng: -74.0721, antitheft: true }), K = await KEY(['telemetry']), noC = mk({ lat: 4.711, lng: -74.0721 });
  const day = addDays(today, -1);
  const rd = [{ ts: `${day}T07:30:00Z`, lat: 4.75, lng: -74.0721, speed: 30, odometer: 10 }, // 02:30 local, a ~4 km del parqueadero
    { ts: `${day}T15:00:00Z`, lat: 6.2442, lng: -75.5812, speed: 60, odometer: 300 }, // ~240 km: fuera de zona
    { ts: new Date(Date.now() - 3600e3).toISOString(), lat: 6.25, lng: -75.57, speed: 0, odometer: 305 }];
  assert.equal((await call('POST', '/api/v1/telemetry', { vin: c.vin, readings: rd }, K)).b.accepted, 3);
  const al = (await call('GET', '/api/admin/security/alerts?status=abierta', null, G)).b.filter((x) => x.contractId === c.cid), kinds = al.map((x) => x.kind);
  assert.ok(kinds.includes('movimiento_nocturno') && kinds.includes('fuera_de_zona')); assert.equal(al.find((x) => x.kind === 'fuera_de_zona').severity, 'alta');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM geofences WHERE contract_id=? AND kind='parqueadero'").get(c.cid).n, 1);
  // repetir las mismas lecturas no duplica alertas
  await call('POST', '/api/v1/telemetry', { vin: c.vin, readings: rd }, K); assert.equal(db.prepare('SELECT COUNT(*) n FROM alerts WHERE contract_id=?').get(c.cid).n, 3); // nocturno + fuera de zona (día anterior) + fuera de zona (hoy)
  // sin autorización firmada: no se guarda ubicación ni hay alertas
  const r2 = await call('POST', '/api/v1/telemetry', { vin: noC.vin, readings: rd.slice(0, 2) }, K); assert.equal(r2.b.locationDropped, 2); assert.equal(db.prepare('SELECT COUNT(*) n FROM alerts WHERE contract_id=?').get(noC.cid).n, 0);
  const a0 = al[0]; assert.equal((await call('PATCH', `/api/admin/security/alerts/${a0.id}`, { status: 'atendida', resolution: 'x' }, G)).s, 400);
  assert.equal((await call('PATCH', `/api/admin/security/alerts/${a0.id}`, { status: 'atendida', resolution: 'Se llamó al conductor: ruta de trabajo' }, G)).s, 200);
  // sin señal
  db.prepare("UPDATE telemetry_last SET ts=? WHERE unit_id=?").run(new Date(Date.now() - 72 * 3600e3).toISOString(), c.uid); assert.equal(signalLossCheck(db), 1); assert.equal(signalLossCheck(db), 0);
  // protocolo de hurto
  const t = await call('POST', '/api/admin/security/theft', { contractId: c.cid, notes: 'El conductor no responde y el vehículo está fuera de zona' }, G); assert.equal(t.s, 201); assert.equal(t.b.status, 'sospecha');
  assert.equal((await call('POST', '/api/admin/security/theft', { contractId: c.cid }, G)).s, 409);
  const T = (st, x = {}) => call('POST', `/api/admin/security/theft/${t.b.id}/transition`, { status: st, ...x }, G);
  assert.equal((await T('recuperado')).s, 409); assert.equal((await T('reportado')).s, 400); assert.equal((await T('reportado', { reportRef: 'DEN-2026-001' })).b.status, 'reportado');
  const ev = await call('GET', `/api/admin/security/theft/${t.b.id}/evidence`, null, G); assert.equal(ev.s, 200); assert.ok(ev.b.track24h.length >= 1); assert.equal(ev.b.vehicle.vin, c.vin); assert.equal(ev.b.case.reportRef, 'DEN-2026-001');
  assert.ok(db.prepare("SELECT 1 FROM audit WHERE action='hurto_evidencia' AND entity_id=?").get(String(t.b.id)));
  assert.equal((await T('recuperado')).b.status, 'recuperado'); assert.equal((await call('GET', `/api/admin/security/theft/${t.b.id}`, null, G)).b.log.length, 3);
  // evidencia exige la autorización firmada
  const t2 = await call('POST', '/api/admin/security/theft', { contractId: noC.cid }, G); assert.equal((await call('GET', `/api/admin/security/theft/${t2.b.id}/evidence`, null, G)).s, 409);
  assert.equal((await call('GET', '/api/admin/security/alerts', null, SV)).s, 403);
  for (const p of ['immobilize', 'immobilise', 'lock', 'inmovilizar']) assert.equal((await call('POST', `/api/admin/security/${p}`, { contractId: c.cid }, A)).s, 404); // no existe inmovilización remota
});

test('decisión asistida: biometría, reglas y cola de excepciones (nunca rechaza automáticamente)', async () => {
  const { CHECKS } = await import('../src/routes/applicants.js');
  const mkApp = (n, { rating = 4.9, bio = 'pendiente', manual = 'sin_hallazgos' } = {}) => {
    const data = JSON.stringify({ personal: { fullName: `Sol ${n}`, licenseExpiry: '2030-01-01' }, apps: { apps: [{ platform: 'uber', rating, trips: 2000, monthsActive: 24 }] } });
    const id = Number(db.prepare("INSERT INTO applications (token_hash,vehicle_id,price,annual_rate,down_payment,weeks,weekly_payment,status,full_name,doc_number,email,phone,data,submitted_at) VALUES ('x',1,79900000,0.22,0,96,780000,'enviada',?,?,?,'3001','"+data.replace(/'/g, "''")+"',datetime('now','-2 hours'))").run(`Sol ${n}`, `2000${n}`, `s${n}@x.co`).lastInsertRowid);
    for (const [t, cat] of CHECKS) db.prepare('INSERT INTO checks (application_id,type,category,status) VALUES (?,?,?,?)').run(id, t, cat, t === 'identidad' ? bio : cat === 'externa' ? 'sin_hallazgos' : manual);
    for (const k of ['selfie_identidad', 'cedula_frente']) db.prepare("INSERT INTO files (owner_type,owner_id,kind,path,mime,size,sha256,meta) VALUES ('application',?,?,'x','image/png',1,'x','{}')").run(id, k);
    return id;
  };
  const a1 = mkApp(1); mock.bioMode = true;
  const r1 = await call('POST', `/api/admin/decision/applications/${a1}/evaluate`, null, A); assert.equal(r1.s, 200); assert.equal(r1.b.decision, 'aprobable'); assert.equal(r1.b.approved, true);
  assert.match(mock.bio.at(-1).selfieUrl, /^http:\/\/app\.test\/api\/files\/\d+\?exp=/); assert.equal(db.prepare("SELECT checked_by FROM checks WHERE application_id=? AND type='identidad'").get(a1).checked_by, 'biometria');
  assert.equal(db.prepare('SELECT status FROM applications WHERE id=?').get(a1).status, 'aprobada');
  const a2 = mkApp(2); mock.bioMode = false; const r2 = await call('POST', `/api/admin/decision/applications/${a2}/evaluate`, null, A);
  assert.equal(r2.b.decision, 'revision_manual'); assert.ok(r2.b.reasons.some((x) => /identidad/.test(x))); assert.equal(db.prepare('SELECT status FROM applications WHERE id=?').get(a2).status, 'enviada');
  const a3 = mkApp(3, { rating: 3.9, bio: 'sin_hallazgos' }); const r3 = await call('POST', `/api/admin/decision/applications/${a3}/evaluate`, null, A); assert.equal(r3.b.decision, 'revision_manual'); assert.ok(r3.b.reasons.some((x) => /calificación/.test(x)));
  const a4 = mkApp(4, { bio: 'sin_hallazgos', manual: 'pendiente' }); assert.equal((await call('POST', `/api/admin/decision/applications/${a4}/evaluate`, null, A)).b.decision, 'revision_manual');
  const q = await call('GET', '/api/admin/decision/queue', null, A); assert.equal(q.b.biometric, true); assert.ok(q.b.queue.length >= 3); assert.ok(q.b.queue[0].reasons.length >= 1); assert.ok(q.b.medianHoursToApproval != null);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM applications WHERE status='rechazada'").get().n, 0);
  assert.equal((await call('POST', '/api/admin/decision/run', null, SV)).s, 403);
});

test('ingresos del conductor: declaración, caída, API de plataformas con autorización y efecto en el riesgo', async () => {
  const c = mk({ startDaysAgo: 100 }), monday = (i) => { const t = new Date(Date.now() - 7 * i * 864e5); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
  const entries = [...Array.from({ length: 4 }, (_, i) => ({ weekStart: monday(i + 1), amount: 500000 })), ...Array.from({ length: 8 }, (_, i) => ({ weekStart: monday(i + 5), amount: 1000000 }))];
  assert.equal((await call('POST', '/api/portal/income', { entries: [{ weekStart: addDays(today, 30), amount: 1 }] }, c.P)).s, 400);
  assert.equal((await call('POST', '/api/portal/income', { entries: [{ weekStart: monday(1), amount: -5 }] }, c.P)).s, 400);
  const r = await call('POST', '/api/portal/income', { entries }, c.P); assert.equal(r.s, 201); assert.equal(r.b.dropDetected, true); assert.equal(r.b.dropPct, 0.5); assert.equal(r.b.affordability, 1.56);
  const x = featuresAt(loadContract(db, c.cid), today); assert.equal(x[6], 1); assert.equal(x[7], 1);
  const K = await KEY(['income']), body = { vin: c.vin, entries: [{ weekStart: monday(1), amount: 600000 }] };
  assert.equal((await call('POST', '/api/v1/income', body, K)).s, 409); // sin autorización del conductor
  assert.equal((await call('POST', '/api/portal/income/consent', { accept: true }, c.P)).b.platformFeedAuthorized, true);
  assert.equal((await call('POST', '/api/v1/income', body, K)).s, 201); assert.equal((await call('POST', '/api/v1/income', { ...body, vin: '9BWZZZ377TT000000' }, K)).s, 404);
  assert.equal((await call('POST', '/api/v1/income', body, { authorization: 'Bearer ' + (await KEY(['read'])).authorization.slice(7) })).s, 403);
  assert.equal((await call('GET', `/api/admin/income/${c.cid}`, null, G)).b.weeks.length, 12);
});

test('marketplace abierto: registro, aprobación, catálogo por VIN/OEM, pedidos y subasta de unidades recuperadas', async () => {
  const pid = Number(db.prepare("INSERT INTO parts (sku,name,category,system,unit_cost) VALUES ('MKT-PAD-1','Pastillas delanteras','mantenimiento','frenos',150000)").run().lastInsertRowid);
  db.prepare('INSERT INTO part_vehicles (part_id,vehicle_id) VALUES (?,1)').run(pid);
  db.prepare("INSERT INTO part_oem (part_id,vehicle_id,oem,year_from,verified) VALUES (?,1,'DF-PAD-001',2026,1)").run(pid);
  assert.equal((await call('POST', '/api/admin/market/vin-patterns', { wmi: '9BW', vds: 'ZZZ377', vehicleId: 1 }, G)).s, 201); assert.equal((await call('POST', '/api/admin/market/vin-patterns', { wmi: 'XX', vehicleId: 1 }, G)).s, 400);
  const reg = await call('POST', '/api/v1/market/register', { name: 'Taller Los Andes', nit: '900123456-1', email: 'taller@x.co' }); assert.equal(reg.s, 201); assert.match(reg.b.token, /^mb_\d+_[a-f0-9]{48}$/);
  assert.equal((await call('POST', '/api/v1/market/register', { name: 'Otro', nit: '900123456', email: 'o@x.co' })).s, 201); // NIT sin dígito de verificación distinto
  assert.equal((await call('POST', '/api/v1/market/register', { name: 'Dup', nit: '900123456-1', email: 'd@x.co' })).s, 409);
  const B = { authorization: 'Bearer ' + reg.b.token }, VIN = '9BWZZZ377TT123456';
  assert.equal((await call('GET', `/api/v1/market/catalog?vin=${VIN}`, null, B)).s, 403); assert.equal((await call('GET', `/api/v1/market/catalog?vin=${VIN}`, null, { authorization: 'Bearer mb_1_' + 'a'.repeat(48) })).s, 401);
  assert.equal((await call('PATCH', `/api/admin/market/buyers/${reg.b.id}`, { status: 'aprobado' }, G)).s, 200);
  const cat = await call('GET', `/api/v1/market/catalog?vin=${VIN}`, null, B); assert.equal(cat.s, 200); assert.equal(cat.b.decoded.modelYear, 2026); assert.ok(cat.b.parts.some((p) => p.oem === 'DF-PAD-001'));
  assert.equal((await call('GET', '/api/v1/market/catalog?vin=1HGCM82633A004352', null, B)).b.vehicle, null);
  const ship = { address: 'Calle 100 # 15-20', city: 'Bogotá', contact: 'Pedro', phone: '3001234567' };
  assert.equal((await call('POST', '/api/v1/market/orders', { vin: VIN, oem: 'NO-EXISTE', qty: 1, shipTo: ship }, B)).s, 422);
  assert.equal((await call('POST', '/api/v1/market/orders', { vin: VIN, oem: 'DF-PAD-001', qty: 1, shipTo: { address: 'x' } }, B)).s, 400);
  const o = await call('POST', '/api/v1/market/orders', { vin: VIN, oem: 'df-pad-001', qty: 2, shipTo: ship }, B); assert.equal(o.s, 201); assert.equal(o.b.status, 'confirmada'); assert.equal(o.b.paymentStatus, 'pendiente_integracion');
  const sent = mock.mkt.at(-1); assert.equal(sent.items[0].oem, 'DF-PAD-001'); assert.equal(sent.shipTo.mode, 'tercero'); assert.equal(sent.externalRef, `B${o.b.id}`);
  assert.equal((await call('GET', '/api/admin/market/orders', null, G)).b.length, 1); assert.equal((await call('GET', '/api/v1/market/orders', null, B)).b.length, 1);

  // Subastas: solo unidades sin contrato vigente; no altera la opción de compra del conductor
  const live = mk(); assert.equal((await call('POST', '/api/admin/auctions', { unitId: live.uid, closesAt: new Date(Date.now() + 864e5).toISOString() }, G)).s, 409);
  const unit = (n, km) => Number(db.prepare('INSERT INTO units (vehicle_id,vin,plate,year,odometer) VALUES (1,?,?,2026,?)').run(`9BWZZZ377TT7000${n}0`, `AUC${n}0A`, km).lastInsertRowid);
  const u1 = unit(1, 40000), lot = await call('POST', '/api/admin/auctions', { unitId: u1, reservePrice: 40000000, closesAt: new Date(Date.now() + 864e5).toISOString() }, G); assert.equal(lot.s, 201); assert.ok(lot.b.residualEstimate.value > 0);
  assert.equal((await call('POST', '/api/admin/auctions', { unitId: u1, closesAt: new Date(Date.now() + 864e5).toISOString() }, G)).s, 409); assert.equal((await call('POST', '/api/admin/auctions', { unitId: unit(2, 1), closesAt: '2020-01-01' }, G)).s, 400);
  const bid = (amount) => call('POST', `/api/v1/market/auctions/${lot.b.id}/bids`, { amount }, B);
  assert.equal((await bid(30000000)).s, 201); assert.equal((await bid(30000001)).s, 422); assert.equal((await bid(31000000)).s, 201);
  const open = await call('GET', '/api/v1/market/auctions', null, B); assert.equal(open.b[0].topBid, 31000000); assert.equal(open.b[0].reservePrice, undefined); assert.equal(open.b[0].reserveMet, false);
  db.prepare("UPDATE auction_lots SET closes_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(lot.b.id); assert.equal(closeLots(db), 1);
  assert.equal(db.prepare('SELECT status FROM auction_lots WHERE id=?').get(lot.b.id).status, 'desierta'); assert.equal((await bid(32000000)).s, 409);
  const lot2 = await call('POST', '/api/admin/auctions', { unitId: unit(3, 10), reservePrice: 20000000, closesAt: new Date(Date.now() + 864e5).toISOString() }, G);
  await call('POST', `/api/v1/market/auctions/${lot2.b.id}/bids`, { amount: 25000000 }, B); db.prepare("UPDATE auction_lots SET closes_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(lot2.b.id); closeLots(db);
  const full = await call('GET', `/api/admin/auctions/${lot2.b.id}`, null, G); assert.equal(full.b.status, 'adjudicada'); assert.equal(full.b.winner.amount, 25000000); assert.equal((await call('POST', '/api/admin/auctions', {}, SV)).s, 403);
});

test('servicios al conductor y Club ATOO (puntos por pagos al día y mantenimiento, no por conducción)', async () => {
  const c = mk({ startDaysAgo: 8 });
  assert.equal((await call('POST', '/api/portal/services/leads', { kind: 'soat' }, c.P)).s, 400); // sin autorizar compartir datos
  const l = await call('POST', '/api/portal/services/leads', { kind: 'soat', shareData: true, renewalDate: addDays(today, 20) }, c.P); assert.equal(l.s, 201);
  assert.equal((await call('POST', '/api/portal/services/leads', { kind: 'soat', shareData: true }, c.P)).s, 409);
  assert.equal((await call('POST', '/api/portal/services/leads', { kind: 'microcredito', shareData: true, amount: 100 }, c.P)).s, 400);
  const mc = await call('POST', '/api/portal/services/leads', { kind: 'microcredito', shareData: true, amount: 3000000, purpose: 'Llantas' }, c.P); assert.match(mc.b.disclaimer, /no otorga créditos/);
  assert.equal((await call('POST', '/api/portal/services/leads', { kind: 'prestamo', shareData: true }, c.P)).s, 400);
  assert.equal((await call('PATCH', `/api/admin/services/leads/${l.b.id}`, { status: 'contactado', partner: 'Aseguradora X' }, G)).s, 200);
  assert.equal((await call('GET', '/api/admin/services/leads', null, G)).b.find((x) => x.id === l.b.id).data.plate, c.plate);
  // puntos: pago al día suma; idempotente; canje exige saldo
  const pr = db.prepare("INSERT INTO payments (contract_id,reference,amount,status) VALUES (?,?,?, 'aprobado')").run(c.cid, 'REF-P1', 780000); pay(c.cid, today, 780000);
  const p1 = await call('GET', '/api/portal/points', null, c.P); assert.equal(p1.b.balance, 10); assert.equal((await call('GET', '/api/portal/points', null, c.P)).b.balance, 10);
  assert.equal((await call('POST', '/api/portal/points/redeem', { rewardId: 'lavado' }, c.P)).s, 409);
  db.prepare("INSERT INTO points_ledger (contract_id,points,reason,ref) VALUES (?,300,'bono','b1')").run(c.cid);
  const rd = await call('POST', '/api/portal/points/redeem', { rewardId: 'lavado' }, c.P); assert.equal(rd.s, 201); assert.equal(rd.b.balance, 110); assert.equal((await call('POST', '/api/portal/points/redeem', { rewardId: 'nada' }, c.P)).s, 400);
});

test('riesgo de mora: entrenamiento logístico con AUC, puntaje explicable y acciones preventivas', async () => {
  // población sintética: 40 % paga con 5 días de atraso y deja de pagar a los 130 días; 60 % paga a tiempo
  const bad = [], good = [];
  for (let i = 0; i < 70; i++) {
    const isBad = i % 5 < 2, c = mk({ startDaysAgo: 200, weeks: 96 }); (isBad ? bad : good).push(c);
    for (let w = 1; w <= 28; w++) { const due = addDays(today, -200 + 7 * w); if (!isBad) pay(c.cid, due, 780000); else if (7 * w <= 130) pay(c.cid, addDays(due, 5), 780000); }
  }
  assert.ok(overdueAge(loadContract(db, bad[0].cid).ledger, today) > 60); assert.equal(overdueAge(loadContract(db, good[0].cid).ledger, today), 0);
  const m = trainMoraModel(db, today, 'test'); assert.equal(m.calibrated, true); assert.ok(m.metrics.auc > 0.8, `AUC ${m.metrics.auc}`); assert.ok(m.metrics.auc > m.metrics.priorAuc - 0.02);
  const sc = scoreAll(db, today); assert.ok(sc.scored >= 70);
  const rk = await call('GET', '/api/admin/management/risk', null, G); assert.equal(rk.s, 200); assert.equal(rk.b.model.calibrated, true); assert.ok(rk.b.model.features.length === 8);
  const rb = rk.b.rows.find((x) => x.contractId === bad[0].cid), rg = rk.b.rows.find((x) => x.contractId === good[0].cid);
  assert.equal(rb.band, 'alto'); assert.ok(rb.factors.length >= 1 && rb.factors[0].action); assert.equal(rg.band, 'bajo'); assert.ok(rb.prob > rg.prob + 0.4);
  assert.ok(!rk.b.model.features.some((f) => /conduc/i.test(f.key))); // el indicador de conducción no es variable
  assert.equal((await call('POST', '/api/admin/management/risk/train', null, G)).s, 200); assert.equal((await call('POST', '/api/admin/management/risk/train', null, SV)).s, 403);
  // con pocos datos se conserva el prior experto
  const empty = openDb(':memory:'); assert.equal(trainMoraModel(empty, today).calibrated, false);
});

test('cobro digital: la autorización firmada habilita WhatsApp y correo para cobranza sin opt-in adicional', async () => {
  const c = mk({ startDaysAgo: 10 }), email = []; const ctx = { db, whatsapp: (await import('../src/notify.js')).makeWhatsapp(app.locals.cfg, db), email: async (m) => { email.push(m); return { id: null }; } };
  generate(db); assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE contract_id=? AND kind='mora'").get(c.cid).n, 0); // sin autorización no se cobra por estos canales
  db.prepare("INSERT INTO consents (application_id,consent_id,text_version,text_sha256,signature_name) VALUES (?,'cobranza_digital','v','x','C')").run(c.aid);
  generate(db); const rows = db.prepare("SELECT channel FROM notifications WHERE contract_id=? AND kind='mora'").all(c.cid).map((x) => x.channel).sort(); assert.deepEqual(rows, ['email', 'whatsapp']);
  const n0 = mock.wa.length; const out = await dispatch(ctx, new Date('2026-03-04T15:00:00Z')); assert.ok(out.sent >= 2);
  assert.ok(mock.wa.length > n0); assert.equal(email.at(-1).to, `c${seq}@x.co`); assert.match(email.at(-1).text, /vencido/);
  assert.equal((await call('GET', '/api/legal')).b.consents.some((x) => x.id === 'cobranza_digital'), true);
});

test('Wompi: token de aceptación para tokenizar tarjeta y pago de pedidos de terceros por checkout + webhook', async () => {
  const c = mk(); const a = await call('GET', '/api/portal/autopay', null, c.P);
  assert.equal(a.b.wompi.acceptance.token, 'acc-xyz'); assert.equal(a.b.wompi.publicKey, 'pub'); assert.equal(a.b.wompi.privateKey, undefined); assert.ok(!JSON.stringify(a.b).includes('prv_test'));
  const pid = Number(db.prepare("INSERT INTO parts (sku,name,category,system,unit_cost) VALUES ('MKT-PAD-2','Pastillas traseras','mantenimiento','frenos',100000)").run().lastInsertRowid);
  db.prepare('INSERT INTO part_vehicles (part_id,vehicle_id) VALUES (?,1)').run(pid); db.prepare("INSERT INTO part_oem (part_id,vehicle_id,oem,year_from,verified) VALUES (?,1,'DF-PAD-002',2026,1)").run(pid);
  const reg = (await call('POST', '/api/v1/market/register', { name: 'Flota Pagos', nit: '900777888-1', email: 'f@x.co' })).b; await call('PATCH', `/api/admin/market/buyers/${reg.id}`, { status: 'aprobado' }, G);
  const B = { authorization: 'Bearer ' + reg.token }, ship = { address: 'Calle 100 # 15-20', city: 'Bogotá', contact: 'Pedro', phone: '3001234567' }, n0 = mock.mkt.length;
  const o = await call('POST', '/api/v1/market/orders', { vin: '9BWZZZ377TT123456', oem: 'DF-PAD-002', qty: 2, shipTo: ship }, B);
  assert.equal(o.s, 201); assert.equal(o.b.total, 420000); assert.equal(o.b.status, 'pendiente_pago'); assert.match(o.b.checkoutUrl, /amount-in-cents=42000000/); assert.equal(mock.mkt.length, n0); // aún no se envía al proveedor
  const ev = (status, cents) => { const tx = { id: 't1', status, amount_in_cents: cents, reference: o.b.paymentRef, currency: 'COP' }, ts = 1700000000; return { event: 'transaction.updated', data: { transaction: tx }, timestamp: ts, signature: { properties: ['transaction.id', 'transaction.status', 'transaction.amount_in_cents'], checksum: crypto.createHash('sha256').update(`t1${status}${cents}${ts}ev`).digest('hex') } }; };
  assert.equal((await call('POST', '/api/webhooks/wompi', ev('APPROVED', 100))).b.mismatch, true); assert.equal(mock.mkt.length, n0);
  assert.equal((await call('POST', '/api/webhooks/wompi', ev('APPROVED', 42000000))).s, 200);
  const row = db.prepare('SELECT status, payment_status ps, external_ref FROM market_orders WHERE id=?').get(o.b.id); assert.equal(row.ps, 'pagado'); assert.equal(row.status, 'confirmada'); assert.ok(row.external_ref);
  assert.equal(mock.mkt.length, n0 + 1); assert.equal(mock.mkt.at(-1).items[0].oem, 'DF-PAD-002');
  await call('POST', '/api/webhooks/wompi', ev('APPROVED', 42000000)); assert.equal(mock.mkt.length, n0 + 1); // idempotente: no reenvía
});
