import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { createUser } from '../src/routes/auth.js';
import { createApp } from '../src/app.js';
import { purchaseOffer, purchaseSchedule, monthlyRate } from '../src/calc.js';
import { SLOTS } from '../src/slots.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-'));
const wompi = { publicKey: 'pub_test', integritySecret: 'integ', eventsSecret: 'evsecret', checkoutUrl: 'https://checkout.wompi.co/p/' };
const db = openDb(':memory:');
const PW = 'Contrasena-Segura-123';
for (const [email, role] of [['admin@ra.co', 'admin'], ['ana@ra.co', 'analista'], ['ins@ra.co', 'inspector'], ['srv@ra.co', 'servicio']]) createUser(db, { email, name: role, role, password: PW });
const application = createApp(db, { uploadDir: dir, wompi, minAge: 21, fileKey: crypto.randomBytes(32) });
const srv = application.listen(0);
const base = `http://localhost:${srv.address().port}`;
test.after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(32)]);
const J = { 'content-type': 'application/json' };
const call = async (m, p, body, h = {}) => {
  const r = await fetch(base + p, { method: m, headers: { ...J, ...h }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, b: await r.json().catch(() => null) };
};
const login = async (email, password = PW) => (await call('POST', '/api/auth/login', { email, password })).b?.token;
const A = { authorization: 'Bearer ' + (await login('admin@ra.co')) };
const upload = async (p, buf, fields, h = {}, name = 'x.png') => {
  const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([buf]), name);
  const r = await fetch(base + p, { method: 'POST', headers: h, body: fd });
  return { s: r.status, b: await r.json().catch(() => null) };
};

test('reglas comerciales: canon 96 sem, descuento 30 %, 22 % E.A. a 36/48 meses', async () => {
  assert.ok(Math.abs(monthlyRate(0.22) - 0.016709) < 1e-6);
  const o = purchaseOffer({ commercialValue: 79900000, discountPct: 0.3, ea: 0.22 });
  assert.equal(o.price, 55930000);
  assert.deepEqual(o.options.map((x) => x.months), [36, 48]);
  const rows = purchaseSchedule(o.price, 0.22, 48);
  assert.equal(rows.at(-1).balance, 0); assert.equal(rows.length, 48);
  const vs = (await call('GET', '/api/vehicles')).b;
  const by = Object.fromEntries(vs.map((v) => [v.slug, v]));
  assert.deepEqual([by['nammi-430-plus'].weekly_rent, by['aeolus-sky-ev01'].weekly_rent, by['aeolus-l7'].weekly_rent], [780000, 1030000, 1030000]);
  assert.deepEqual([by['nammi-430-plus'].price, by['aeolus-l7'].price], [79900000, 119000000]);
  const q = (await call('GET', '/api/quote?vehicle=aeolus-l7')).b;
  assert.equal(q.rent.weeks, 96); assert.equal(q.rent.totalRent, 96 * 1030000); assert.equal(q.purchase.price, 83300000);
  assert.equal(q.purchase.options[0].monthlyPayment, 3097881);
});

test('catálogo', async () => {
  assert.equal((await call('GET', '/api/vehicles')).b.length, 3);
  assert.equal((await call('GET', '/api/quote?vehicle=nope')).s, 404);
});

let appId, tok, contract;
const H = () => ({ 'x-app-token': tok });
const personal = { fullName: 'Ana María Pérez', docType: 'CC', docNumber: '1020304050', birthDate: '1990-05-01', email: 'ana@mail.co', phone: '3001234567',
  city: 'Bogotá', licenseNumber: '12345', licenseCategory: 'B1', licenseExpiry: '2030-01-01' };

test('onboarding completo: validaciones, archivos y envío', async () => {
  const c = await call('POST', '/api/applications', { vehicle: 'nammi-430-plus' });
  assert.equal(c.s, 201); appId = c.b.id; tok = c.b.token;
  assert.equal((await call('GET', `/api/applications/${appId}`, null, { 'x-app-token': 'bad' })).s, 404);
  const sec = (n, b) => call('PUT', `/api/applications/${appId}/sections/${n}`, b, H());
  assert.equal((await sec('personal', { ...personal, phone: '12' })).s, 400);
  assert.equal((await sec('personal', { ...personal, birthDate: '2015-01-01' })).s, 400);
  assert.equal((await sec('personal', personal)).s, 200);
  assert.equal((await sec('apps', { apps: [{ platform: 'uber', rating: 4.9, trips: 3200, monthsActive: 30 }] })).s, 200);
  assert.equal((await sec('domicilio', { address: 'Cra 7 # 12-34', neighborhood: 'Centro', city: 'Bogotá', housing: 'arrendatario', monthsAtAddress: 24 })).s, 400); // falta arrendador
  assert.equal((await sec('domicilio', { address: 'Cra 7 # 12-34', neighborhood: 'Centro', city: 'Bogotá', housing: 'propietario', monthsAtAddress: 24 })).s, 200);
  assert.equal((await sec('parqueadero', { type: 'propio', address: 'Cra 7 # 12-34', lat: 4.65, lng: -74.07 })).s, 200);
  assert.equal((await sec('parqueadero', { type: 'propio', address: 'Cra 7 # 12-34', lat: 40, lng: -3 })).s, 400);
  const refs = [{ name: 'Tienda Don Luis', company: 'Tienda', relationship: 'Proveedor', phone: '3101112233' }, { name: 'Taller Ruiz', company: 'Taller', relationship: 'Cliente', phone: '3101112244' }];
  assert.equal((await sec('celular', { carrier: 'Claro', plan: 'prepago', ownName: true, references: [refs[0], { ...refs[1], phone: '3001234567' }] })).s, 400);
  assert.equal((await sec('celular', { carrier: 'Claro', plan: 'prepago', ownName: true, references: refs })).s, 200);
  assert.equal((await sec('vehiculos', { hasOtherVehicles: true, vehicles: [] })).s, 400);
  assert.equal((await sec('vehiculos', { hasOtherVehicles: false })).s, 200);

  const f = (kind, extra = {}) => upload(`/api/applications/${appId}/files`, PNG, { kind, ...extra }, H());
  assert.equal((await upload(`/api/applications/${appId}/files`, Buffer.from('<?php evil'), { kind: 'cedula_frente' }, H())).s, 400); // firma inválida
  assert.equal((await f('selfie_domicilio')).s, 400); // sin GPS
  for (const k of ['cedula_frente', 'cedula_reverso', 'selfie_identidad', 'licencia', 'soporte_vivienda', 'soporte_celular']) assert.equal((await f(k)).s, 201, k);
  assert.equal((await f('selfie_domicilio', { lat: 4.65, lng: -74.07 })).s, 201);
  assert.equal((await f('parqueadero_foto', { lat: 4.65, lng: -74.07 })).s, 201);

  const body = { signatureName: 'Ana Maria Perez', consents: [] };
  assert.equal((await call('POST', `/api/applications/${appId}/submit`, body, H())).s, 400); // falta score_app
  assert.equal((await f('score_app', { platform: 'uber' })).s, 201);
  assert.equal((await call('POST', `/api/applications/${appId}/submit`, body, H())).s, 400); // sin consentimientos
  const legal = (await call('GET', '/api/legal')).b.consents.map((c) => c.id);
  assert.equal((await call('POST', `/api/applications/${appId}/submit`, { signatureName: 'Otro Nombre', consents: legal }, H())).s, 400);
  const ok = await call('POST', `/api/applications/${appId}/submit`, { ...body, consents: legal }, H());
  assert.equal(ok.s, 200, JSON.stringify(ok.b));
  assert.equal((await call('PUT', `/api/applications/${appId}/sections/personal`, personal, H())).s, 409); // ya enviada
});

test('revisión admin: verificaciones bloquean la aprobación', async () => {
  assert.equal((await call('GET', '/api/admin/applications')).s, 401);
  const d = (await call('GET', `/api/admin/applications/${appId}`, null, A)).b;
  assert.equal(d.consents.length, 7); assert.equal(d.checks.length, 11);
  assert.ok(d.files.every((f) => f.url.startsWith('/api/files/')));
  assert.equal((await fetch(base + d.files[0].url)).status, 200);
  assert.equal((await fetch(base + d.files[0].url.replace(/sig=.{4}/, 'sig=0000'))).status, 403);
  assert.equal((await call('PATCH', `/api/admin/applications/${appId}`, { status: 'aprobada' }, A)).s, 409);
  const bad = d.checks.find((c) => c.type === 'simit');
  assert.equal((await call('PATCH', `/api/admin/checks/${bad.id}`, { status: 'con_hallazgos' }, A)).s, 400); // exige notas
  for (const c of d.checks) await call('PATCH', `/api/admin/checks/${c.id}`, { status: 'sin_hallazgos' }, A);
  assert.equal((await call('PATCH', `/api/admin/applications/${appId}`, { status: 'aprobada' }, A)).s, 200);
});

test('contrato, estado de cuenta y pagos Wompi', async () => {
  const unit = await call('POST', '/api/admin/units', { vehicleId: 1, vin: '1HGBH41JXMN109186', plate: 'ABC12D', year: 2025 }, A);
  assert.equal(unit.s, 201);
  const k = await call('POST', `/api/admin/applications/${appId}/contract`, { unitId: unit.b.id, startDate: '2026-01-01' }, A);
  assert.equal(k.s, 201); contract = k.b;
  const P = { 'x-portal': contract.portalToken };
  assert.equal((await call('GET', '/api/portal/statement', null, { 'x-portal': contract.contractId + '.bad' })).s, 401);
  let st = (await call('GET', '/api/portal/statement', null, P)).b;
  assert.equal(st.entries.length, 96); assert.ok(st.totals.overdue > 0); assert.equal(st.contract.weeklyPayment, 780000);
  const weekly = st.contract.weeklyPayment;

  const pay = await call('POST', '/api/portal/pay', { amount: weekly * 2 }, P);
  assert.equal(pay.s, 201);
  const u = new URL(pay.b.checkoutUrl);
  const sig = crypto.createHash('sha256').update(`${pay.b.reference}${weekly * 200}COP${wompi.integritySecret}`).digest('hex');
  assert.equal(u.searchParams.get('signature:integrity'), sig);
  assert.equal((await call('POST', '/api/portal/pay', { amount: 100 }, P)).s, 400);

  const event = (status, amount = weekly * 2 * 100, ref = pay.b.reference, cs) => {
    const ts = 1700000000, tx = { id: 'tx-1', status, reference: ref, amount_in_cents: amount, currency: 'COP', payment_method_type: 'PSE' };
    const checksum = cs ?? crypto.createHash('sha256').update(`${tx.id}${tx.status}${tx.amount_in_cents}${ts}${wompi.eventsSecret}`).digest('hex');
    return { event: 'transaction.updated', data: { transaction: tx }, timestamp: ts, signature: { properties: ['transaction.id', 'transaction.status', 'transaction.amount_in_cents'], checksum } };
  };
  assert.equal((await call('POST', '/api/webhooks/wompi', event('APPROVED', undefined, undefined, 'deadbeef'))).s, 401);
  assert.equal((await call('POST', '/api/webhooks/wompi', event('APPROVED', 999))).b.mismatch, true);
  assert.equal((await call('GET', '/api/portal/statement', null, P)).b.totals.paid, 0);
  assert.equal((await call('POST', '/api/webhooks/wompi', event('APPROVED'))).s, 200);
  assert.equal((await call('POST', '/api/webhooks/wompi', event('APPROVED'))).s, 200); // idempotente
  st = (await call('GET', '/api/portal/statement', null, P)).b;
  assert.equal(st.totals.paid, weekly * 2); assert.equal(st.weeksCovered, 2); assert.equal(st.purchase.eligible, false);
  assert.equal(st.entries.filter((e) => e.type === 'pago').length, 1);
});

test('mantenimiento: agenda, acta y firma', async () => {
  const P = { 'x-portal': contract.portalToken };
  const sc = await call('POST', '/api/admin/service-centers', { name: 'Centro Norte', city: 'Bogotá', address: 'Cl 100 # 15-20', capacity: 1 }, A);
  const m = (await call('GET', '/api/portal/maintenance', null, P)).b;
  assert.ok(m.schedule.length >= 2); assert.ok(m.schedule[0].items.length > 0);
  const next = new Date(Date.now() + 10 * 864e5); while (next.getUTCDay() === 0) next.setUTCDate(next.getUTCDate() + 1);
  const when = next.toISOString().slice(0, 10) + 'T09:00';
  const ap = await call('POST', '/api/portal/appointments', { centerId: sc.b.id, scheduledAt: when, type: 'mantenimiento_programado' }, P);
  assert.equal(ap.s, 201);
  assert.equal((await call('POST', '/api/portal/appointments', { centerId: sc.b.id, scheduledAt: when, type: 'revision' }, P)).s, 409); // cupo
  assert.equal((await call('POST', '/api/portal/appointments', { centerId: sc.b.id, scheduledAt: '2020-01-01T09:00', type: 'revision' }, P)).s, 400);
  const act = await call('POST', `/api/admin/appointments/${ap.b.id}/act`, { odometerIn: 10000, odometerOut: 10012, batteryIn: 55, batteryOut: 80,
    services: [{ name: 'Revisión general', planId: 1, cost: 0 }] }, A);
  assert.equal(act.s, 201);
  assert.equal((await call('POST', `/api/admin/appointments/${ap.b.id}/act`, { services: [{ name: 'x' }] }, A)).s, 409);
  const a = (await call('GET', `/api/portal/acts/${act.b.id}`, null, P)).b;
  assert.match(a.number, /^ACTA-/); assert.equal(a.plate, 'ABC12D');
  assert.equal((await call('POST', `/api/portal/acts/${act.b.id}/sign`, { signatureName: 'Otra' }, P)).s, 400);
  assert.equal((await call('POST', `/api/portal/acts/${act.b.id}/sign`, { signatureName: 'ana maría pérez' }, P)).s, 200);
  const m2 = (await call('GET', '/api/portal/maintenance', null, P)).b;
  assert.ok(m2.schedule.flatMap((y) => y.items).some((i) => i.planId === 1 && i.status === 'realizado'));
});

test('inspección: evidencia completa obligatoria y comparación', async () => {
  const unitId = 1, H2 = { ...A };
  const ins = await call('POST', '/api/admin/inspections', { unitId, contractId: contract.contractId, kind: 'salida', odometer: 5 }, A);
  assert.equal(ins.s, 201);
  assert.equal((await call('POST', `/api/admin/inspections/${ins.b.id}/complete`, {}, A)).s, 400);
  for (const s of SLOTS) {
    const r = await upload(`/api/admin/inspections/${ins.b.id}/media`, s.type === 'video' ? MP4 : PNG, { slot: s.id }, H2, s.type === 'video' ? 'v.mp4' : 'i.png');
    assert.equal(r.s, 201, s.id);
  }
  assert.equal((await upload(`/api/admin/inspections/${ins.b.id}/media`, PNG, { slot: 'video_prueba_drive' }, H2)).s, 400); // imagen en slot de video
  assert.equal((await call('POST', `/api/admin/inspections/${ins.b.id}/complete`, { odometer: 7 }, A)).s, 200);
  const list = (await call('GET', `/api/admin/units/${unitId}/inspections`, null, A)).b;
  assert.equal(list[0].missing.length, 0);
  const mine = (await call('GET', '/api/portal/inspections', null, { 'x-portal': contract.portalToken })).b;
  assert.equal(mine.length, 1);
});

test('opción de compra: solo con canon pagado; genera cuotas a 36/48 meses', async () => {
  const P = { 'x-portal': contract.portalToken };
  assert.equal((await call('POST', `/api/admin/contracts/${contract.contractId}/purchase-option`, { months: 36 }, A)).s, 409); // canon pendiente
  const st = (await call('GET', '/api/portal/statement', null, P)).b;
  const pay = await call('POST', '/api/portal/pay', { amount: st.rentRemaining }, P);
  const ts = 1700000001, tx = { id: 'tx-2', status: 'APPROVED', reference: pay.b.reference, amount_in_cents: st.rentRemaining * 100, currency: 'COP', payment_method_type: 'PSE' };
  const checksum = crypto.createHash('sha256').update(`${tx.id}${tx.status}${tx.amount_in_cents}${ts}${wompi.eventsSecret}`).digest('hex');
  await call('POST', '/api/webhooks/wompi', { event: 'transaction.updated', data: { transaction: tx }, timestamp: ts, signature: { properties: ['transaction.id', 'transaction.status', 'transaction.amount_in_cents'], checksum } });
  const done = (await call('GET', '/api/portal/statement', null, P)).b;
  assert.equal(done.rentRemaining, 0); assert.equal(done.weeksCovered, 96);
  assert.equal((await call('POST', `/api/admin/contracts/${contract.contractId}/purchase-option`, { months: 24 }, A)).s, 400);
  const ok = await call('POST', `/api/admin/contracts/${contract.contractId}/purchase-option`, { months: 48 }, A);
  assert.equal(ok.s, 201); assert.equal(ok.b.principal, 55930000); assert.equal(ok.b.monthlyPayment, 1703483);
  assert.equal((await call('POST', `/api/admin/contracts/${contract.contractId}/purchase-option`, { months: 36 }, A)).s, 409);
  const after = (await call('GET', '/api/portal/statement', null, P)).b;
  assert.equal(after.entries.filter((e) => e.category === 'compra').length, 48); assert.equal(after.purchase.exercisedMonths, 48);
});

test('roles y permisos', async () => {
  const ins = { authorization: 'Bearer ' + (await login('ins@ra.co')) }, an = { authorization: 'Bearer ' + (await login('ana@ra.co')) }, sv = { authorization: 'Bearer ' + (await login('srv@ra.co')) };
  assert.equal((await call('GET', '/api/admin/applications', null, ins)).s, 403);
  assert.equal((await call('GET', '/api/admin/applications', null, an)).s, 200);
  assert.equal((await call('GET', '/api/admin/users', null, an)).s, 403);
  assert.equal((await call('POST', '/api/admin/inspections', { unitId: 1, kind: 'entrada' }, an)).s, 403);
  assert.equal((await call('POST', '/api/admin/inspections', { unitId: 1, kind: 'entrada' }, ins)).s, 201);
  assert.equal((await call('POST', '/api/admin/service-centers', { name: 'x', city: 'y', address: 'z' }, ins)).s, 403);
  assert.equal((await call('GET', '/api/admin/appointments', null, sv)).s, 200);
  assert.equal((await call('PUT', '/api/admin/vehicles/1', { price: 1 }, an)).s, 403);
  assert.equal((await call('GET', '/api/admin/applications', null, { authorization: 'Bearer nope' })).s, 401);
  const me = (await call('GET', '/api/auth/me', null, ins)).b; assert.equal(me.role, 'inspector');
  await call('POST', '/api/auth/logout', null, ins);
  assert.equal((await call('GET', '/api/auth/me', null, ins)).s, 401);
});

test('gestión de usuarios, contraseñas y bloqueo', async () => {
  assert.equal((await call('POST', '/api/admin/users', { email: 'x@ra.co', name: 'X', role: 'analista', password: 'corta' }, A)).s, 400);
  const u = await call('POST', '/api/admin/users', { email: 'nuevo@ra.co', name: 'Nuevo', role: 'servicio', password: 'Otra-Clave-12345' }, A);
  assert.equal(u.s, 201);
  assert.equal((await call('POST', '/api/admin/users', { email: 'nuevo@ra.co', name: 'N', role: 'servicio', password: 'Otra-Clave-12345' }, A)).s, 409);
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/auth/login', { email: 'nuevo@ra.co', password: 'mala' })).s, 401);
  assert.equal((await call('POST', '/api/auth/login', { email: 'nuevo@ra.co', password: 'Otra-Clave-12345' })).s, 423); // bloqueado
  assert.equal((await call('PATCH', `/api/admin/users/${u.b.id}`, { password: 'Clave-Reseteada-99' }, A)).s, 200); // admin desbloquea
  const t = await login('nuevo@ra.co', 'Clave-Reseteada-99'); assert.ok(t);
  assert.equal((await call('PATCH', `/api/admin/users/${u.b.id}`, { active: false }, A)).s, 200);
  assert.equal((await call('GET', '/api/auth/me', null, { authorization: 'Bearer ' + t })).s, 401);
  assert.equal((await call('PATCH', '/api/admin/users/1', { active: false }, A)).s, 400); // no auto-desactivarse
  const log = (await call('GET', '/api/admin/audit', null, A)).b.map((x) => x.action);
  for (const a of ['login', 'login_fallido', 'crear_usuario', 'decision_solicitud', 'crear_contrato', 'ver_solicitud']) assert.ok(log.includes(a), a);
});

test('archivos cifrados en reposo y servidos descifrados', async () => {
  const f = db.prepare("SELECT id,path,enc FROM files WHERE kind='cedula_frente'").get();
  assert.equal(f.enc, 1);
  const raw = fs.readFileSync(path.join(dir, f.path));
  assert.equal(raw.subarray(0, 3).toString(), 'RA1'); assert.notEqual(raw.indexOf(PNG), 0); assert.equal(raw.indexOf(PNG), -1);
  const d = (await call('GET', `/api/admin/applications/${appId}`, null, A)).b, file = d.files.find((x) => x.kind === 'cedula_frente');
  const got = Buffer.from(await (await fetch(base + file.url)).arrayBuffer());
  assert.ok(got.equals(PNG));
});

test('retención y supresión (habeas data)', async () => {
  const mk = async () => (await call('POST', '/api/applications', { vehicle: 'aeolus-l7' })).b;
  const old = await mk(), fresh = await mk();
  await upload(`/api/applications/${old.id}/files`, PNG, { kind: 'cedula_frente' }, { 'x-app-token': old.token });
  const oldPath = db.prepare("SELECT path FROM files WHERE owner_id=? AND owner_type='application'").get(old.id).path;
  db.prepare("UPDATE applications SET updated_at=datetime('now','-40 days') WHERE id=?").run(old.id);
  const r = (await call('POST', '/api/admin/retention/run', null, A)).b;
  assert.equal(r.drafts, 1);
  assert.equal(fs.existsSync(path.join(dir, oldPath)), false);
  assert.ok(db.prepare('SELECT 1 FROM applications WHERE id=?').get(fresh.id));
  assert.equal(db.prepare('SELECT 1 FROM applications WHERE id=?').get(old.id), undefined);
  // supresión a solicitud: bloqueada si hay contrato
  assert.equal((await call('POST', `/api/admin/applications/${appId}/erase`, { reason: 'solicitud del titular' }, A)).s, 409);
  assert.equal((await call('POST', `/api/admin/applications/${fresh.id}/erase`, { reason: '' }, A)).s, 400);
});
