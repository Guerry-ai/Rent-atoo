// Prueba de integración: el cliente de las apps contra el backend real (en memoria).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-ignore – backend en JavaScript
import { openDb } from '../../../../backend/src/db.js';
// @ts-ignore
import { createApp } from '../../../../backend/src/app.js';
// @ts-ignore
import { createUser } from '../../../../backend/src/routes/auth.js';
// @ts-ignore
import { createCharges } from '../../../../backend/src/finance.js';
import { createDriverApi, createServiceApi, createManagerApi, ApiError, parsePortalCode, money } from '../src/index.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-'));
const db = openDb(':memory:');
const PW = 'Contrasena-Segura-123';
createUser(db, { email: 'gerente@ra.co', name: 'Gerente', role: 'gerente', password: 'Contrasena-Segura-123' });
createUser(db, { email: 'taller@ra.co', name: 'Taller', role: 'servicio', password: PW });
const app = createApp(db, { uploadDir: dir, fileKey: crypto.randomBytes(32), payments: { simulate: true }, baseUrl: 'http://app.test' }).listen(0);
const baseUrl = `http://localhost:${(app.address() as { port: number }).port}`;
test.after(() => { app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// Contrato mínimo (la creación completa vía solicitud está cubierta en las pruebas del backend).
const token = crypto.randomBytes(24).toString('hex');
const h = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const appId = Number(db.prepare("INSERT INTO applications (token_hash,vehicle_id,price,annual_rate,down_payment,weeks,weekly_payment,status,full_name,doc_number,email,phone) VALUES ('x',1,79900000,0.22,0,96,780000,'contrato','Ana Pérez','123','a@x.co','300')").run().lastInsertRowid);
const unitId = Number(db.prepare("INSERT INTO units (vehicle_id,vin,plate,year) VALUES (1,'1HGBH41JXMN109186','ABC12D',2025)").run().lastInsertRowid);
const cid = Number(db.prepare("INSERT INTO contracts (application_id,unit_id,token_hash,price,down_payment,weeks,weekly_payment,annual_rate,discount_pct,purchase_ea,start_date) VALUES (?,?,?,?,0,96,780000,0.22,0.3,0.22,'2026-01-01')").run(appId, unitId, h(token), 79900000).lastInsertRowid);
createCharges(db, cid, '2026-01-01', 96, 780000);
const code = `${cid}.${token}`;

test('formato y validación local del código del portal', () => {
  assert.equal(parsePortalCode(` ${code} `), code); assert.equal(parsePortalCode('abc'), null); assert.equal(money(780000).replace(/\s/g, ' '), '$ 780.000');
});

test('conductor: estado de cuenta, pago, repuestos y asistente', async () => {
  let unauthorized = 0;
  const bad = createDriverApi({ baseUrl, code: () => `${cid}.deadbeef`, onUnauthorized: () => { unauthorized++; } });
  await assert.rejects(bad.statement(), (e: ApiError) => e.status === 401 && /no válido/i.test(e.message)); assert.equal(unauthorized, 1);

  const d = createDriverApi({ baseUrl, code: () => code });
  const st = await d.statement();
  assert.equal(st.contract.weeklyPayment, 780000); assert.equal(st.entries.length, 96); assert.ok(st.totals.overdue > 0);
  const pay = await d.pay(780000 * 2); assert.ok(pay.reference); assert.equal(pay.simulated, true);
  assert.equal((await d.statement()).totals.paid, 0); // pendiente hasta confirmación
  assert.ok((await d.parts()).parts.length > 0);
  const m = await d.maintenance(); assert.ok(m.centers.length >= 0); assert.ok(m.schedule.length > 0);
  const a = await d.ask('¿Cómo funciona el frenado regenerativo?');
  assert.equal(a.mode, 'recuperacion'); assert.ok(Array.isArray(a.sources));
  await assert.rejects(d.ask('x'), (e: ApiError) => e.status === 400);
  await assert.rejects(createDriverApi({ baseUrl: 'http://localhost:1', code: () => code, timeoutMs: 2000 }).statement(), (e: ApiError) => e.status === 0 && /conexión/i.test(e.message));
});

test('taller: sesión, agenda, acta con repuestos, stock e inspección con evidencia', async () => {
  let tok: string | null = null, expired = 0;
  const s = createServiceApi({ baseUrl, token: () => tok, onUnauthorized: () => { expired++; } });
  await assert.rejects(s.login('taller@ra.co', 'mala-clave-123'), (e: ApiError) => e.status === 401);
  const r = await s.login('taller@ra.co', PW); tok = r.token; assert.equal(r.user.role, 'servicio'); assert.equal((await s.me()).email, 'taller@ra.co');

  const center = (await (async () => { // el alta de centros es del rol servicio
    const res = await fetch(`${baseUrl}/api/admin/service-centers`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: JSON.stringify({ name: 'Taller Norte', city: 'Bogotá', address: 'Cl 1', capacity: 2 }) });
    return res.json() as Promise<{ id: number }>; })()).id;
  const d = createDriverApi({ baseUrl, code: () => code });
  const when = new Date(Date.now() + 9 * 864e5); while (when.getUTCDay() === 0) when.setUTCDate(when.getUTCDate() + 1);
  const ap = await d.book({ centerId: center, scheduledAt: when.toISOString().slice(0, 10) + 'T09:00', type: 'revision' });

  const agenda = await s.appointments(); const mine = agenda.find((x) => x.id === ap.id)!; assert.equal(mine.plate, 'ABC12D');
  const parts = await s.parts({ vehicle: mine.vehicle_id, category: 'mantenimiento' }); const p = parts[0];
  await assert.rejects(s.createAct(ap.id, { services: [{ name: 'Revisión', cost: 0 }], parts: [{ partId: p.id, qty: 1, coverage: 'mantenimiento' }] }), (e: ApiError) => e.status === 409); // sin stock
  assert.equal((await s.moveStock(p.id, { centerId: center, delta: 4, reason: 'entrada' })).qty, 4);
  assert.deepEqual(await s.createAct(ap.id, { odometerIn: 100, odometerOut: 110, services: [{ name: 'Revisión', cost: 0 }], parts: [{ partId: p.id, qty: 1, coverage: 'mantenimiento' }] }).then((x) => typeof x.id), 'number');
  assert.equal((await s.parts({ q: p.sku }))[0].stock.find((x) => x.centerId === center)!.qty, 3);
  const act = await d.act((await d.acts())[0].id); assert.equal(act.parts[0].coverage, 'mantenimiento');
  assert.ok((await s.lowStock()).length >= 0);
  assert.ok((await s.ask('torque del soporte', mine.vehicle_id)).sources.length >= 0);

  const insp = await s.openInspection({ unitId, kind: 'entrada', odometer: 110 });
  const slots = await s.slots(); assert.equal(slots.length, 12);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await s.uploadEvidence(insp.id, 'odometro', new Blob([png], { type: 'image/png' }));
  const v = await s.inspection(insp.id); assert.equal(v.missing.length, 11); assert.ok(v.slots.find((x) => x.id === 'odometro')!.media);
  await assert.rejects(s.completeInspection(insp.id), (e: ApiError) => e.status === 409 || e.status === 400); // evidencia incompleta
  await s.logout(); await assert.rejects(s.me(), (e: ApiError) => e.status === 401); assert.equal(expired, 1);
});

test('conductor: historial de pagos y verificación del pago pendiente', async () => {
  const d = createDriverApi({ baseUrl, code: () => code });
  const h = await d.payments();
  assert.ok(h.payments.length >= 1); assert.equal(h.payments[0].status, 'pendiente'); assert.ok(h.totals.pending >= 1);
  const r = await d.refreshPayment(h.payments[0].reference); assert.equal(r.status, 'pendiente'); // sin Wompi configurado no se consulta
  await assert.rejects(d.refreshPayment('NOEXISTE'), (e: ApiError) => e.status === 404);
});

test('gerencia: cartera vencida por conductor, acciones por parte y seguimiento', async () => {
  let tok: string | null = null;
  const m = createManagerApi({ baseUrl, token: () => tok });
  await assert.rejects(m.login('gerente@ra.co', 'mala-clave-123'), (e: ApiError) => e.status === 401);
  tok = (await m.login('gerente@ra.co', PW)).token; assert.equal((await m.me()).role, 'gerente');
  const p = await m.portfolio(); const row = p.rows.find((x) => x.contractId === cid)!;
  assert.ok(row && row.overdue > 0 && row.overdueDays > 0); assert.equal(p.kpis.overdueTotal, p.rows.reduce((s, x) => s + x.overdue, 0));
  const dr = await m.driver(cid); assert.equal(dr.contract.plate, 'ABC12D'); assert.ok(dr.suggested.length > 0);
  const a = await m.logAction({ contractId: cid, party: 'cobranza', type: 'Llamar y pactar fecha de pago' });
  assert.equal((await m.actions({ party: 'cobranza', status: 'abierta' })).some((x) => x.id === a.id), true);
  await m.closeAction(a.id, 'hecha', 'Pagará el viernes');
  await assert.rejects(m.closeAction(a.id, 'hecha'), (e: ApiError) => e.status === 404);
  assert.equal((await m.reconciliation()).integrityOk, true);
  // un rol de taller no accede a la cartera
  const s = createServiceApi({ baseUrl, token: () => tok }); tok = (await s.login('taller@ra.co', PW)).token;
  await assert.rejects(m.portfolio(), (e: ApiError) => e.status === 403);
});

test('conductor: conducción y repuestos requieren la autorización firmada', async () => {
  const d = createDriverApi({ baseUrl, code: () => code });
  const r = await d.driving(); assert.equal(r.authorized, false);
  await assert.rejects(d.confirmPartReceived(999999), (e: ApiError) => e.status === 404);
  db.prepare("INSERT INTO consents (application_id,consent_id,text_version,text_sha256,signature_name) VALUES (?,'analitica_conduccion','v','x','Ana')").run(appId);
  const a = await d.driving(); assert.equal(a.authorized, true);
  if (a.authorized) { assert.equal(a.driving.score, null); assert.ok(a.nextServices.length > 0); assert.deepEqual(a.partsOnTheWay, []); }
});

test('conductor: pago automático, avisos, ingresos, servicios y puntos', async () => {
  const d = createDriverApi({ baseUrl, code: () => code });
  const ap = await d.autopay(); assert.equal(ap.enrollment, null); assert.ok(ap.terms.minMax >= 50000);
  await assert.rejects(d.enrollAutopay({ cardToken: 't', acceptanceToken: 'a', maxAmount: 2000000, accept: false }), (e: ApiError) => e.status === 400);
  const en = await d.enrollAutopay({ cardToken: 't', acceptanceToken: 'a', maxAmount: 2000000, accept: true }); assert.equal(en.status, 'activo'); // pasarela simulada
  assert.equal((await d.cancelAutopay())?.status, 'cancelado');
  const pf = await d.setNotificationPrefs({ push: true }); assert.equal(pf.push, true); assert.equal((await d.notificationPrefs()).whatsapp, false);
  await assert.rejects(d.addIncome([{ weekStart: '2999-01-01', amount: 1 }]), (e: ApiError) => e.status === 400);
  const r = await d.requestService({ kind: 'microcredito', shareData: true, amount: 2000000 }); assert.match(r.disclaimer ?? '', /no otorga créditos/);
  assert.equal((await d.services()).leads.length, 1); assert.equal((await d.points()).balance >= 0, true);
  await assert.rejects(d.redeemPoints('lavado'), (e: ApiError) => e.status === 409);
});
