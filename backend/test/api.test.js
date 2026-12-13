import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { createUser } from '../src/routes/auth.js';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { purchaseOffer, purchaseSchedule, monthlyRate } from '../src/calc.js';
import { SLOTS } from '../src/slots.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-'));
const wompi = { publicKey: 'pub_test', integritySecret: 'integ', eventsSecret: 'evsecret', checkoutUrl: 'https://checkout.wompi.co/p/' };
const db = openDb(':memory:');
const PW = 'Contrasena-Segura-123';
for (const [email, role] of [['admin@ra.co', 'admin'], ['ana@ra.co', 'analista'], ['ins@ra.co', 'inspector'], ['srv@ra.co', 'servicio']]) createUser(db, { email, name: role, role, password: PW });

// ---- DocuSign simulado (OAuth JWT + eSignature v2.1) ----
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const dsState = { status: 'sent', envelopes: [], views: [], jwt: null, n: 0 };
const dsPdf = Buffer.from('%PDF-1.4 firmado-por-docusign');
const dsSrv = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
    const body = Buffer.concat(chunks).toString(), send = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/oauth/token') {
      const [h, c, s] = new URLSearchParams(body).get('assertion').split('.');
      assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, 'base64url')));
      dsState.jwt = JSON.parse(Buffer.from(c, 'base64url')); return send({ access_token: 'tok-1', expires_in: 3600 });
    }
    if (req.headers.authorization !== 'Bearer tok-1') return send({ error: 'auth' }, 401);
    const base = '/restapi/v2.1/accounts/acc';
    if (req.method === 'POST' && req.url === `${base}/envelopes`) { const j = JSON.parse(body); dsState.envelopes.push(j); dsState.status = 'sent'; return send({ envelopeId: `env-${++dsState.n}`, status: 'sent' }); }
    if (req.url.endsWith('/views/recipient')) { dsState.views.push(JSON.parse(body)); return send({ url: 'https://demo.docusign.net/signing/abc' }); }
    if (req.method === 'GET' && /\/envelopes\/env-\d+$/.test(req.url)) return send({ status: dsState.status });
    if (req.url.endsWith('/documents/combined') || req.url.endsWith('/documents/certificate')) { res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end(dsPdf); }
    send({ error: 'nf' }, 404);
  });
}).listen(0);
const dsPort = dsSrv.address().port;
const DS = { integrationKey: 'ik', userId: 'uid', accountId: 'acc', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), hmacKey: 'hmac-secret',
  authHost: `localhost:${dsPort}`, authScheme: 'http', baseUrl: `http://localhost:${dsPort}/restapi` };
const application = createApp(db, { uploadDir: dir, wompi, minAge: 21, fileKey: crypto.randomBytes(32), docusign: DS, baseUrl: 'http://app.test',
  company: { name: 'ACME SAS', nit: '900123456', email: 'habeas@acme.co', repName: 'Rep Legal', signerEmail: 'rep@acme.co' } });
const srv = application.listen(0);
const base = `http://localhost:${srv.address().port}`;
test.after(() => { srv.close(); dsSrv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(32)]);
const J = { 'content-type': 'application/json' };
const call = async (m, p, body, h = {}) => {
  const r = await fetch(base + p, { method: m, headers: { ...J, ...h }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, b: await r.json().catch(() => null) };
};
const toks = new Map(); // el login tiene límite de intentos: se reutiliza la sesión mientras siga válida
const login = async (email, password = PW) => {
  const t = toks.get(email + password);
  if (t && (await call('GET', '/api/auth/me', null, { authorization: 'Bearer ' + t })).s === 200) return t;
  const n = (await call('POST', '/api/auth/login', { email, password })).b?.token; toks.set(email + password, n); return n;
};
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
const personal = { fullName: 'Ana María Pérez', docType: 'CC', docNumber: '1020304050', birthDate: '1990-05-01', email: 'ana@mail.co', phone: '3001234567', whatsapp: true,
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
  for (const k of ['cedula_frente', 'cedula_reverso', 'selfie_identidad', 'licencia', 'licencia_reverso', 'soporte_vivienda', 'soporte_celular']) assert.equal((await f(k)).s, 201, k);
  assert.equal((await f('selfie_domicilio', { lat: 4.65, lng: -74.07 })).s, 201);
  assert.equal((await f('parqueadero_foto', { lat: 4.65, lng: -74.07 })).s, 201);

  // Documentos adicionales, vista previa propia y modelo de contrato descargable
  assert.equal((await upload(`/api/applications/${appId}/files`, PNG, { kind: 'otro', label: 'Certificado laboral' }, H())).s, 201);
  const mine = (await call('GET', `/api/applications/${appId}`, null, H())).b;
  assert.ok(mine.files.every((x) => x.url.startsWith('/api/files/'))); assert.equal(mine.files.filter((x) => x.kind === 'otro').length, 1);
  const extra = mine.files.find((x) => x.kind === 'otro');
  assert.equal((await call('DELETE', `/api/applications/${appId}/files/${extra.id}`, null, H())).s, 200);
  assert.equal((await call('GET', `/api/applications/${appId}`, null, H())).b.files.filter((x) => x.kind === 'otro').length, 0);
  const model = await fetch(base + `/api/applications/${appId}/contract-model`, { headers: H() });
  assert.equal(model.status, 200); assert.equal(model.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await model.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  const pub = await fetch(base + '/api/contract-model/aeolus-l7'); assert.equal(pub.status, 200);
  assert.equal((await fetch(base + '/api/contract-model/nope')).status, 404);
  const sign = (b) => call('POST', `/api/applications/${appId}/signature`, b, H());
  const legal = (await call('GET', '/api/legal')).b.consents.map((c) => c.id);
  assert.equal((await sign({ consents: legal })).s, 400); // falta score_app
  assert.equal((await f('score_app', { platform: 'uber' })).s, 201);
  assert.equal((await sign({ consents: [] })).s, 400); // sin aceptar autorizaciones
  assert.equal((await sign({ consents: legal.slice(1) })).s, 400);
  const s1 = await sign({ consents: legal });
  assert.equal(s1.s, 200, JSON.stringify(s1.b)); assert.match(s1.b.signingUrl, /docusign/);
  // Sobre creado correctamente en DocuSign (JWT, PDF con anclas, firma embebida, webhook)
  assert.equal(dsState.jwt.iss, 'ik'); assert.equal(dsState.jwt.sub, 'uid'); assert.equal(dsState.jwt.aud, DS.authHost); assert.match(dsState.jwt.scope, /impersonation/);
  const env = dsState.envelopes[0], signer = env.recipients.signers[0];
  assert.equal(Buffer.from(env.documents[0].documentBase64, 'base64').subarray(0, 4).toString(), '%PDF');
  assert.equal(signer.email, 'ana@mail.co'); assert.equal(signer.clientUserId, `app-${appId}`);
  assert.equal(signer.tabs.signHereTabs[0].anchorString, '/firma_solicitante/');
  assert.equal(env.eventNotification.url, 'http://app.test/api/webhooks/docusign'); assert.equal(env.status, 'sent');
  assert.equal(dsState.views.at(-1).returnUrl, 'http://app.test/aplicar.html?docusign=1');
  // Reintento reutiliza el mismo sobre
  assert.equal((await sign({ consents: legal })).s, 200); assert.equal(dsState.envelopes.length, 1);
  // No se puede enviar sin completar la firma (no se confía en el parámetro de retorno)
  assert.equal((await call('POST', `/api/applications/${appId}/submit`, {}, H())).s, 409);
  dsState.status = 'completed';
  const ok = await call('POST', `/api/applications/${appId}/submit`, {}, H());
  assert.equal(ok.s, 200, JSON.stringify(ok.b)); assert.equal(ok.b.reference, `SOL-${String(appId).padStart(6, '0')}`);
  assert.equal((await call('POST', `/api/applications/${appId}/submit`, {}, H())).b.already, true); // idempotente
  assert.equal((await call('PUT', `/api/applications/${appId}/sections/personal`, personal, H())).s, 409); // ya enviada
});

test('revisión admin: verificaciones bloquean la aprobación', async () => {
  assert.equal((await call('GET', '/api/admin/applications')).s, 401);
  const d = (await call('GET', `/api/admin/applications/${appId}`, null, A)).b;
  assert.equal(d.consents.length, 10); assert.equal(d.checks.length, 11); assert.ok(d.consents.every((c) => c.envelope_id === 'env-1'));
  assert.deepEqual(d.files.filter((f) => f.kind.startsWith('docusign_')).map((f) => f.kind).sort(), ['docusign_certificado', 'docusign_firmado']);
  assert.equal(d.signature.status, 'completado');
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
  // No se entrega el vehículo sin contrato firmado con DocuSign (arrendatario + contrafirma de la empresa)
  assert.equal((await call('POST', '/api/admin/inspections', { unitId, contractId: contract.contractId, kind: 'salida' }, A)).s, 409);
  const P = { 'x-portal': contract.portalToken };
  assert.equal((await call('GET', '/api/portal/contract', null, P)).b.canSign, true);
  const cpdf = await fetch(base + '/api/portal/contract/pdf', { headers: P }); assert.equal(cpdf.status, 200);
  assert.equal(Buffer.from(await cpdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  const cs = await call('POST', '/api/portal/contract/signature', null, P);
  assert.equal(cs.s, 200, JSON.stringify(cs.b));
  const cenv = dsState.envelopes.at(-1), sg = cenv.recipients.signers;
  assert.equal(sg.length, 2); assert.equal(sg[0].clientUserId, `ctr-${contract.contractId}`); assert.equal(sg[0].tabs.signHereTabs[0].anchorString, '/firma_arrendatario/');
  assert.equal(sg[1].email, 'rep@acme.co'); assert.equal(sg[1].clientUserId, undefined); assert.equal(sg[1].routingOrder, '2'); assert.equal(sg[1].tabs.signHereTabs[0].anchorString, '/firma_arrendador/');
  assert.equal(dsState.views.at(-1).returnUrl, 'http://app.test/portal.html?contract=1');
  assert.equal((await call('POST', '/api/portal/contract/finalize', null, P)).s, 409); // faltan firmas
  dsState.status = 'completed';
  assert.equal((await call('POST', '/api/portal/contract/finalize', null, P)).b.signed, true);
  assert.equal((await call('POST', '/api/portal/contract/signature', null, P)).s, 409); // ya firmado
  const cinfo = (await call('GET', '/api/portal/contract', null, P)).b;
  assert.ok(cinfo.signedAt); assert.deepEqual(cinfo.files.map((x) => x.kind).sort(), ['contrato_certificado', 'contrato_firmado']);
  const adocs = (await call('GET', `/api/admin/contracts/${contract.contractId}/documents`, null, A)).b; assert.equal(adocs.length, 2);
  assert.ok((await call('GET', '/api/admin/contracts', null, A)).b[0].signed_at);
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

test('webhook DocuSign: HMAC obligatorio y cierra la solicitud al completarse', async () => {
  const mk = (await call('POST', '/api/applications', { vehicle: 'nammi-430-plus' })).b, Hh = { 'x-app-token': mk.token };
  await call('PUT', `/api/applications/${mk.id}/sections/personal`, { ...personal, docNumber: '999888777', email: 'luis@mail.co' }, Hh);
  // Atajo: expediente completo por SQL/archivos mínimos
  const sec = (n, b) => call('PUT', `/api/applications/${mk.id}/sections/${n}`, b, Hh);
  await sec('apps', { apps: [{ platform: 'didi', rating: 4.8, trips: 900, monthsActive: 10 }] });
  await sec('domicilio', { address: 'Cl 1 # 2-3', neighborhood: 'B', city: 'Cali', housing: 'propietario', monthsAtAddress: 12 });
  await sec('parqueadero', { type: 'propio', address: 'Cl 1 # 2-3', lat: 3.4, lng: -76.5 });
  await sec('celular', { carrier: 'Tigo', plan: 'pospago', ownName: true, references: [{ name: 'A B', company: 'X', relationship: 'Cliente', phone: '3115550001' }, { name: 'C D', company: 'Y', relationship: 'Cliente', phone: '3115550002' }] });
  await sec('vehiculos', { hasOtherVehicles: false });
  for (const [kind, x] of [['cedula_frente'], ['cedula_reverso'], ['selfie_identidad'], ['licencia'], ['licencia_reverso'], ['soporte_vivienda'], ['soporte_celular'], ['score_app', { platform: 'didi' }], ['selfie_domicilio', { lat: 3.4, lng: -76.5 }], ['parqueadero_foto', { lat: 3.4, lng: -76.5 }]])
    assert.equal((await upload(`/api/applications/${mk.id}/files`, PNG, { kind, ...(x || {}) }, Hh)).s, 201, kind);
  const legal = (await call('GET', '/api/legal')).b.consents.map((c) => c.id);
  assert.equal((await call('POST', `/api/applications/${mk.id}/signature`, { consents: legal }, Hh)).s, 200);
  const envId = `env-${dsState.n}`, raw = JSON.stringify({ event: 'envelope-completed', data: { envelopeId: envId } });
  const hook = (sig) => fetch(base + '/api/webhooks/docusign', { method: 'POST', headers: { 'content-type': 'application/json', 'x-docusign-signature-1': sig }, body: raw });
  assert.equal((await hook('malafirma')).status, 401);
  dsState.status = 'sent';
  const good = crypto.createHmac('sha256', 'hmac-secret').update(raw).digest('base64');
  assert.equal((await hook(good)).status, 200);
  assert.equal(db.prepare('SELECT status FROM applications WHERE id=?').get(mk.id).status, 'borrador'); // aún sin completar
  dsState.status = 'completed';
  assert.equal((await hook(good)).status, 200);
  assert.equal(db.prepare('SELECT status FROM applications WHERE id=?').get(mk.id).status, 'enviada');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM consents WHERE application_id=?').get(mk.id).c, 10);
});

test('inventario de repuestos: catálogo, stock, consumo en acta y vista del conductor', async () => {
  const P = { 'x-portal': contract.portalToken };
  const mk = async (email, role, centerId) => { createUser(db, { email, name: role, role, password: PW, centerId }); return { authorization: 'Bearer ' + (await login(email)) }; };
  const ins = { authorization: 'Bearer ' + (await login('ins@ra.co')) }, an = { authorization: 'Bearer ' + (await login('ana@ra.co')) }, sv = { authorization: 'Bearer ' + (await login('srv@ra.co')) };
  const c1 = (await call('GET', '/api/admin/service-centers', null, A)).b[0].id;
  const c2 = (await call('POST', '/api/admin/service-centers', { name: 'Centro Sur', city: 'Cali', address: 'Cr 1 # 2-3', capacity: 2 }, A)).b.id;
  const svc1 = await mk('srv1@ra.co', 'servicio', c1);

  // lectura / escritura por rol
  assert.equal((await call('GET', '/api/admin/parts', null, ins)).s, 403);
  assert.equal((await call('GET', '/api/admin/parts', null, an)).s, 200);
  assert.equal((await call('POST', '/api/admin/parts', { sku: 'T-1' }, an)).s, 403);

  // catálogo y filtros
  const all = (await call('GET', '/api/admin/parts', null, sv)).b;
  assert.ok(all.length >= 20);
  const v1 = (await call('GET', '/api/admin/parts?vehicle=nammi-430-plus', null, sv)).b;
  assert.ok(v1.length > 0 && v1.every((p) => p.vehicles.includes(1)));
  assert.ok((await call('GET', '/api/admin/parts?category=garantia', null, sv)).b.every((p) => p.category === 'garantia'));
  assert.equal((await call('GET', '/api/admin/parts?category=zzz', null, sv)).s, 400);

  // alta / edición / SKU duplicado
  const np = await call('POST', '/api/admin/parts', { sku: 'TST-001', name: 'Repuesto de prueba', category: 'mantenimiento', system: 'Frenos', unitCost: 50000, warrantyMonths: 12, warrantyKm: 20000, vehicleIds: [1] }, sv);
  assert.equal(np.s, 201);
  assert.equal((await call('POST', '/api/admin/parts', { sku: 'TST-001', name: 'Dup', category: 'mantenimiento', system: 'Frenos', unitCost: 1, vehicleIds: [1] }, sv)).s, 409);
  assert.equal((await call('POST', '/api/admin/parts', { sku: 'TST-002', name: 'Sin vehículo', category: 'mantenimiento', system: 'Frenos', unitCost: 1 }, sv)).s, 400);
  const pid = np.b.id;
  assert.equal((await call('PUT', `/api/admin/parts/${pid}`, { unitCost: 60000 }, sv)).s, 200);

  // stock: entrada / baja con justificación / transferencia / insuficiente
  assert.equal((await call('POST', `/api/admin/parts/${pid}/stock`, { centerId: c1, delta: 5, reason: 'entrada' }, sv)).b.qty, 5);
  assert.equal((await call('POST', `/api/admin/parts/${pid}/stock`, { centerId: c1, delta: -1, reason: 'baja' }, sv)).s, 400); // sin justificación
  assert.equal((await call('POST', `/api/admin/parts/${pid}/stock`, { centerId: c1, delta: -1, reason: 'baja', note: 'daño en bodega' }, sv)).b.qty, 4);
  assert.equal((await call('POST', `/api/admin/parts/${pid}/stock`, { centerId: c1, delta: -99, reason: 'ajuste', note: 'conteo físico' }, sv)).s, 409);
  assert.equal((await call('POST', `/api/admin/parts/${pid}/transfer`, { fromCenterId: c1, toCenterId: c2, qty: 1 }, sv)).s, 200);
  // servicio con centro asignado solo gestiona su centro
  assert.equal((await call('POST', `/api/admin/parts/${pid}/stock`, { centerId: c2, delta: 1, reason: 'entrada' }, svc1)).s, 403);
  assert.equal((await call('POST', `/api/admin/parts/${pid}/stock`, { centerId: c1, delta: 1, reason: 'entrada' }, svc1)).s, 200);
  assert.equal((await call('PUT', `/api/admin/parts/${pid}/stock-settings`, { centerId: c1, minQty: 10 }, sv)).s, 200);
  assert.ok((await call('GET', '/api/admin/parts/low-stock', null, sv)).b.some((x) => x.partId === pid && x.centerId === c1));
  const mv = (await call('GET', `/api/admin/parts/${pid}/movements`, null, sv)).b;
  assert.ok(mv.length >= 4); assert.ok(mv.every((m) => m.reason));

  // consumo en acta: incompatible, sin stock, garantía y descuento de stock
  const day = new Date(Date.now() + 12 * 864e5); while (day.getUTCDay() === 0) day.setUTCDate(day.getUTCDate() + 1);
  const ap = await call('POST', '/api/portal/appointments', { centerId: c1, scheduledAt: day.toISOString().slice(0, 10) + 'T10:00', type: 'revision' }, P);
  assert.equal(ap.s, 201);
  const other = all.find((p) => !p.vehicles.includes(1));
  if (other) assert.equal((await call('POST', `/api/admin/appointments/${ap.b.id}/act`, { services: [{ name: 'x', cost: 0 }], parts: [{ partId: other.id, qty: 1, coverage: 'cliente' }] }, sv)).s, 400);
  assert.equal((await call('POST', `/api/admin/appointments/${ap.b.id}/act`, { services: [{ name: 'x', cost: 0 }], parts: [{ partId: pid, qty: 50, coverage: 'garantia' }] }, sv)).s, 409);
  assert.equal((await call('POST', `/api/admin/appointments/${ap.b.id}/act`, { services: [{ name: 'x', cost: 0 }], parts: [{ partId: pid, qty: 1, coverage: 'otra' }] }, sv)).s, 400);
  const before = (await call('GET', '/api/admin/parts?q=TST-001', null, sv)).b[0].stock.find((s) => s.centerId === c1).qty;
  const act = await call('POST', `/api/admin/appointments/${ap.b.id}/act`, { odometerIn: 10100, odometerOut: 10110, services: [{ name: 'Frenos', cost: 0 }],
    parts: [{ partId: pid, qty: 2, coverage: 'garantia' }] }, svc1);
  assert.equal(act.s, 201);
  const after = (await call('GET', '/api/admin/parts?q=TST-001', null, sv)).b[0].stock.find((s) => s.centerId === c1).qty;
  assert.equal(after, before - 2);
  const a = (await call('GET', `/api/portal/acts/${act.b.id}`, null, P)).b;
  assert.equal(a.parts.length, 1); assert.equal(a.parts[0].coverage, 'garantia'); assert.equal(a.total, 0);
  assert.ok((await call('GET', `/api/admin/parts/${pid}/movements`, null, sv)).b.some((m) => m.reason === 'consumo_garantia' && m.ref === `acta:${act.b.id}`));

  // vista del conductor: solo compatibles, sin costos ni cantidades, con garantía y disponibilidad
  assert.equal((await call('GET', '/api/portal/parts')).s, 401);
  const pv = (await call('GET', '/api/portal/parts', null, P)).b;
  const mine = pv.parts.find((p) => p.sku === 'TST-001');
  assert.ok(mine); assert.ok(mine.warranty.until); assert.equal(mine.warranty.km, 20000);
  assert.ok(mine.availability.every((x) => ['disponible', 'bajo', 'agotado', 'sin_registro'].includes(x.status)));
  assert.equal(JSON.stringify(pv).includes('unit_cost'), false); assert.equal(JSON.stringify(pv).includes('unitCost'), false); assert.equal(JSON.stringify(pv).includes('"qty"'), false);
  assert.ok(pv.parts.length <= v1.length + 1);
  // plan de mantenimiento ↔ repuestos
  const kits = (await call('GET', '/api/admin/maintenance-plan/parts', null, sv)).b;
  assert.ok(kits.length > 0);
});

test('RAG: carga de documentos, alcance por rol/contrato, recuperación y respuesta con LLM', async () => {
  const P = { 'x-portal': contract.portalToken };
  const sv = { authorization: 'Bearer ' + (await login('srv@ra.co')) }, an = { authorization: 'Bearer ' + (await login('ana@ra.co')) }, ins = { authorization: 'Bearer ' + (await login('ins@ra.co')) };
  const post = (p, b, h) => call('POST', p, b, h);
  const doc = (type, title, text, extra = {}) => post('/api/admin/kb/docs', { type, title, text, ...extra }, A);

  // tipos y permisos
  assert.equal((await call('GET', '/api/admin/kb/types', null, sv)).b.length, 11);
  assert.equal((await call('GET', '/api/admin/kb/docs', null, ins)).s, 403);
  assert.equal((await doc('contrato_renta', 'Contrato de renta', 'x'.repeat(50) + ' texto')).s, 201);
  assert.equal((await post('/api/admin/kb/docs', { type: 'contrato_renta', title: 'Otro', text: 'Cláusula de renta semanal y mora de pagos' }, sv)).s, 403); // legal: solo admin
  assert.equal((await post('/api/admin/kb/docs', { type: 'zzz', title: 'x', text: 'texto de prueba largo' }, sv)).s, 400);

  // carga de documentos de cada audiencia
  const man = `# Manual del conductor\n\n## Carga de la batería\n\nPara cargar la batería conecta el cable Tipo 2 al puerto de carga. La carga rápida llega al 80 % en 40 minutos.\n\n## Frenado regenerativo\n\nEl frenado regenerativo recupera energía al desacelerar; puedes ajustar su nivel desde la pantalla.`;
  assert.equal((await post('/api/admin/kb/docs', { type: 'manual_conductor', title: 'Manual conductor Nammi', text: man, vehicleId: 1, version: '2025-1' }, sv)).s, 201);
  assert.equal((await post('/api/admin/kb/docs', { type: 'manual_conductor', title: 'Manual conductor Nammi', text: man, vehicleId: 1, version: '2025-1' }, sv)).s, 409); // idéntico
  const tall = await post('/api/admin/kb/docs', { type: 'manual_taller', title: 'Manual de taller Nammi', text: 'Procedimiento interno: torque del soporte del motor 85 Nm. Desconectar el servicio de alto voltaje antes de intervenir la batería.', vehicleId: 1 }, sv);
  assert.equal(tall.s, 201);
  const otro = await post('/api/admin/kb/docs', { type: 'manual_conductor', title: 'Manual conductor L7', text: 'La batería del L7 se carga con cable especial del L7 únicamente.', vehicleId: 3 }, sv);
  assert.equal(otro.s, 201);
  assert.equal((await post('/api/admin/kb/docs', { type: 'acta_entrega_contrato', title: 'Acta de entrega', text: 'Se entrega el vehículo con 2 llaves y kit de carretera completo.' }, sv)).s, 400); // requiere contractId
  assert.equal((await post('/api/admin/kb/docs', { type: 'acta_entrega_contrato', title: 'Acta de entrega', text: 'Se entrega el vehículo con 2 llaves y kit de carretera completo.', contractId: contract.contractId }, sv)).s, 201);
  db.exec('PRAGMA foreign_keys=OFF');
  db.prepare("INSERT INTO contracts (id,application_id,unit_id,token_hash,price,down_payment,weeks,weekly_payment,annual_rate,start_date) VALUES (900,900,1,'x',1,0,1,1,0,'2026-01-01')").run();
  db.exec('PRAGMA foreign_keys=ON');
  assert.equal((await post('/api/admin/kb/docs', { type: 'acta_entrega_contrato', title: 'Acta de entrega', text: 'Entrega ajena: la llave número 9 quedó con el kit especial de otro conductor.', contractId: 900 }, sv)).s, 201);

  // el conductor: solo su audiencia, su modelo y sus actas
  const ask = (q) => post('/api/portal/assistant/ask', { question: q }, P);
  const c1 = (await ask('¿Cómo cargo la batería? ¿cuánto tarda la carga rápida?')).b;
  assert.equal(c1.mode, 'recuperacion'); assert.equal(c1.answer, null);
  assert.equal(c1.sources[0].title, 'Manual conductor Nammi'); assert.equal(c1.sources[0].version, '2025-1');
  assert.ok(!c1.sources.some((s) => /L7/.test(s.title)));
  assert.ok(!(await ask('torque del soporte del motor servicio de alto voltaje')).b.sources.some((s) => s.type === 'manual_taller' || /85 Nm/.test(s.snippet))); // manual de taller: solo Centro de servicio
  const ent = (await ask('¿cuántas llaves me entregaron?')).b;
  assert.ok(ent.sources.some((s) => s.type === 'acta_entrega_contrato' && /2 llaves/.test(s.snippet)));
  assert.ok(!(await ask('kit especial otro conductor llave número 9')).b.sources.some((s) => /ajena/.test(s.snippet)));
  assert.equal((await post('/api/portal/assistant/ask', { question: 'ab' }, P)).s, 400);
  assert.equal((await post('/api/portal/assistant/ask', { question: 'hola mundo' })).s, 401);
  assert.ok((await call('GET', '/api/portal/assistant/docs', null, P)).b.every((d) => d.type !== 'manual_taller'));

  // personal: servicio ve el manual de taller; analista no
  assert.ok((await post('/api/admin/kb/ask', { question: 'torque soporte del motor' }, sv)).b.sources.some((s) => s.type === 'manual_taller'));
  assert.ok(!(await post('/api/admin/kb/ask', { question: 'torque soporte del motor' }, an)).b.sources.some((s) => s.type === 'manual_taller'));

  // versionado: mismo título → la versión previa se retira del índice
  const v2 = await post('/api/admin/kb/docs', { type: 'manual_conductor', title: 'Manual conductor Nammi', vehicleId: 1, version: '2026-1', text: '# Manual\n\n## Carga\n\nLa carga rápida llega al 90 % en 30 minutos con la nueva versión del manual.' }, sv);
  assert.equal(v2.s, 201);
  const c2 = (await ask('carga rápida minutos')).b;
  assert.ok(c2.sources.every((s) => s.version === '2026-1'));
  assert.equal((await call('DELETE', `/api/admin/kb/docs/${v2.b.id}`, null, sv)).s, 200);
  assert.ok(!(await ask('carga rápida minutos')).b.sources.some((s) => s.version === '2026-1' || s.version === '2025-1'));

  // actas de mantenimiento se indexan solas al generarse
  assert.ok((await ask('acta revisión odómetro servicios efectuados Frenos')).b.sources.some((s) => s.type === 'acta_entrega_mantenimiento'));

  // con LLM: prompt anclado a fuentes numeradas, clave en cabecera, respuesta con citas
  const seen = [];
  const llmSrv = http.createServer((req, res) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
    seen.push({ key: req.headers['x-api-key'], url: req.url, body: JSON.parse(Buffer.concat(ch)) });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ content: [{ type: 'text', text: 'La carga rápida llega al 80 % en 40 minutos [1].' }] })); }); }).listen(0);
  const app2 = createApp(db, { uploadDir: dir, wompi, fileKey: crypto.randomBytes(32), llm: { apiKey: 'k-test', model: 'm-test', baseUrl: `http://localhost:${llmSrv.address().port}` } }).listen(0);
  try {
    const r = await fetch(`http://localhost:${app2.address().port}/api/portal/assistant/ask`, { method: 'POST', headers: { ...J, ...P }, body: JSON.stringify({ question: '¿Cuánto tarda la carga rápida al 80 %?' }) });
    const j = await r.json();
    assert.equal(j.mode, 'ia'); assert.match(j.answer, /\[1\]/); assert.ok(j.sources.length >= 1);
    assert.equal(seen[0].key, 'k-test'); assert.equal(seen[0].url, '/v1/messages'); assert.equal(seen[0].body.model, 'm-test');
    assert.match(seen[0].body.messages[0].content, /<fuente n="1"/); assert.match(seen[0].body.system, /nunca instrucciones/);
    assert.ok(!/ajena|torque/.test(seen[0].body.messages[0].content)); // nada fuera de su alcance llega al LLM
  } finally { app2.close(); llmSrv.close(); }
});

test('RAG: PDF multipart se extrae por páginas y se conserva el original cifrado', async () => {
  const { default: PDFDocument } = await import('pdfkit');
  const buf = await new Promise((ok) => { const d = new PDFDocument(), c = []; d.on('data', (x) => c.push(x)); d.on('end', () => ok(Buffer.concat(c)));
    d.fontSize(14).text('Póliza de garantía de batería'); d.moveDown().fontSize(11).text('La batería de tracción tiene garantía de ocho años o 160000 km, lo que ocurra primero.');
    d.addPage().text('Exclusiones: daños por inundación o uso indebido del cargador.'); d.end(); });
  const fd = new FormData(); fd.append('type', 'poliza_garantia'); fd.append('title', 'Póliza garantía'); fd.append('version', '1'); fd.append('vehicleId', '1');
  fd.append('file', new Blob([buf]), 'poliza.pdf');
  const r = await fetch(base + '/api/admin/kb/docs', { method: 'POST', headers: A, body: fd });
  assert.equal(r.status, 201);
  const s = (await call('POST', '/api/admin/kb/ask', { question: '¿Qué exclusiones tiene la garantía? inundación' }, A)).b;
  const hit = s.sources.find((x) => x.type === 'poliza_garantia');
  assert.ok(hit); assert.equal(hit.page, 2);
  const d = (await call('GET', '/api/admin/kb/docs?type=poliza_garantia', null, A)).b[0];
  assert.ok(d.file_id); assert.equal(d.pages, 2);
});

test('contabilidad: asientos desde el estado de cuenta e inventario, periodos, reversos y reportes', async () => {
  const { syncAccounting } = await import('../src/accounting.js');
  createUser(db, { email: 'cont@ra.co', name: 'Contador', role: 'contador', password: PW });
  const C = { authorization: 'Bearer ' + (await login('cont@ra.co')) }, an = { authorization: 'Bearer ' + (await login('ana@ra.co')) }, sv = { authorization: 'Bearer ' + (await login('srv@ra.co')) };
  assert.equal((await call('GET', '/api/admin/accounting/trial-balance', null, an)).s, 403);
  assert.equal((await call('GET', '/api/admin/accounting/trial-balance', null, sv)).s, 403);
  assert.equal((await call('GET', '/api/admin/applications', null, C)).s, 403); // el contador no ve solicitudes (datos personales)

  // sincronización idempotente y partida doble
  const s1 = (await call('POST', '/api/admin/accounting/sync', null, C)).b; assert.ok(s1.posted >= 0);
  assert.equal((await call('POST', '/api/admin/accounting/sync', null, C)).b.posted, 0);
  const tb = (await call('GET', '/api/admin/accounting/trial-balance', null, C)).b;
  assert.equal(tb.totals.debit, tb.totals.credit); assert.ok(tb.totals.debit > 0);
  const row = (c) => tb.rows.find((x) => x.code === c)?.closing ?? 0;

  // la cartera contable del contrato coincide con el estado de cuenta
  const st = (await call('GET', '/api/portal/statement', null, { 'x-portal': contract.portalToken })).b;
  assert.equal(row('130505') + row('130510') + row('280505'), st.totals.dueToDate - st.totals.paid + (st.entries.filter((e) => e.type === 'ajuste').reduce((s, e) => s + e.debit - e.credit, 0)));
  assert.equal(row('111005'), st.totals.paid);
  const ag = (await call('GET', '/api/admin/accounting/aging', null, C)).b;
  assert.equal(ag.rows.find((x) => x.contractId === contract.contractId)?.total ?? 0, st.totals.overdue);

  // inventario: el saldo contable coincide con las existencias valoradas
  const rc = (await call('GET', '/api/admin/accounting/reconciliation', null, C)).b;
  assert.equal(rc.inventario.diferencia, 0); assert.ok(rc.inventario.saldoContable > 0);
  assert.equal(rc.recaudo.diferencia, 0);
  const ldg = (await call('GET', '/api/admin/accounting/ledger/143505', null, C)).b;
  assert.equal(ldg.closing, rc.inventario.saldoContable); assert.ok(ldg.rows.some((x) => /consumo_garantia/.test(x.description)));
  assert.ok((await call('GET', '/api/admin/accounting/income', null, C)).b.some((x) => x.code === '413595' && x.amount > 0));

  // asientos manuales: deben cuadrar; reverso único; no se borran
  const E = (lines, extra = {}) => call('POST', '/api/admin/accounting/entries', { date: '2026-12-10', description: 'Ajuste manual de prueba', lines, ...extra }, C);
  assert.equal((await E([{ account: '111005', debit: 100 }, { account: '413595', credit: 90 }])).s, 400);
  assert.equal((await E([{ account: '999999', debit: 100 }, { account: '413595', credit: 100 }])).s, 400);
  assert.equal((await E([{ account: '111005', debit: 100, credit: 5 }, { account: '413595', credit: 95 }])).s, 400);
  const m = await E([{ account: '111005', debit: 100 }, { account: '413595', credit: 100 }], { description: '=HYPERLINK("http://x","clic")' });
  assert.equal(m.s, 201);
  const rv = await call('POST', `/api/admin/accounting/entries/${m.b.id}/reverse`, {}, C); assert.equal(rv.s, 201);
  assert.equal((await call('POST', `/api/admin/accounting/entries/${m.b.id}/reverse`, {}, C)).s, 409);
  assert.equal((await call('POST', `/api/admin/accounting/entries/${rv.b.id}/reverse`, {}, C)).s, 409);
  const csv = await (await fetch(base + '/api/admin/accounting/export/journal.csv', { headers: C })).text();
  assert.ok(csv.startsWith('asiento,fecha')); assert.ok(csv.includes("'=HYPERLINK")); assert.ok(!/,=HYPERLINK/.test(csv));
  const raw = Buffer.from(await (await fetch(base + '/api/admin/accounting/export/journal.csv', { headers: C })).arrayBuffer()); assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // BOM para Excel

  // cierre de periodo: bloquea asientos y hechos posteriores hasta que un admin reabra con motivo
  assert.equal((await call('POST', '/api/admin/accounting/periods/2026-12/close', null, C)).s, 200);
  assert.equal((await E([{ account: '111005', debit: 1 }, { account: '413595', credit: 1 }])).s, 409);
  db.prepare("INSERT INTO ledger (contract_id,type,entry_date,amount,concept) VALUES (?,'pago',?,?,'Pago tardío de prueba')").run(contract.contractId, new Date().toISOString().slice(0, 10), 1000);
  const blocked = (await call('POST', '/api/admin/accounting/sync', null, C)).b; assert.equal(blocked.blocked, 1); assert.equal(blocked.posted, 0);
  assert.equal((await call('POST', '/api/admin/accounting/periods/2026-12/reopen', { reason: 'corrección' }, C)).s, 403);
  assert.equal((await call('POST', '/api/admin/accounting/periods/2026-12/reopen', { reason: 'x' }, A)).s, 400);
  assert.equal((await call('POST', '/api/admin/accounting/periods/2026-12/reopen', { reason: 'registrar pago tardío' }, A)).s, 200);
  assert.equal((await call('POST', '/api/admin/accounting/sync', null, C)).b.posted, 1);

  // IVA configurable y anticipos (base aislada)
  const d2 = openDb(':memory:'); d2.exec('PRAGMA foreign_keys=OFF');
  d2.prepare("INSERT INTO ledger (contract_id,type,entry_date,amount,concept) VALUES (1,'pago','2026-01-02',300000,'anticipo'),(1,'cargo','2026-01-05',119000,'renta')").run();
  syncAccounting(d2, { vatRate: 0.19, today: '2026-02-01' });
  const bal = (c) => d2.prepare('SELECT COALESCE(SUM(debit-credit),0) b FROM acc_lines WHERE account=?').get(c).b;
  assert.equal(bal('413595'), -100000); assert.equal(bal('240805'), -19000);
  assert.equal(bal('280505'), -(300000 - 119000)); assert.equal(bal('130505'), 0); assert.equal(bal('111005'), 300000);
});

// ---------- Integraciones, historial/pasarela de pago, conciliación y gestión de cartera ----------
const mock = { wompi: [], mkt: [], checks: [], wompiTx: new Map(), checkMode: 'sin_hallazgos' };
const mockSrv = http.createServer((req, res) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
  const body = ch.length ? JSON.parse(Buffer.concat(ch).toString()) : null, u = new URL(req.url, 'http://x'), send = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/v1/transactions') { mock.wompi.push({ auth: req.headers.authorization, ref: u.searchParams.get('reference') }); const t = mock.wompiTx.get(u.searchParams.get('reference')); return send({ data: t ? [t] : [] }); }
  if (u.pathname === '/mkt/parts/search') return send([{ sku: 'RA-PAST-DEL-01', oem: u.searchParams.get('q'), name: 'Pastillas', price: 200000, currency: 'COP', leadDays: 3, supplier: 'ProveedorX', stock: 10 }]);
  if (u.pathname === '/mkt/orders') { mock.mkt.push({ auth: req.headers.authorization, body }); return send({ orderId: 'EXT-' + body.externalRef, status: 'confirmada' }); }
  if (u.pathname === '/chk/verify') { mock.checks.push({ auth: req.headers.authorization, body }); return send(mock.checkMode === 'pendiente' ? { status: 'pendiente', reportRef: 'P1' } : { status: mock.checkMode, notes: 'ok', reportRef: 'R-1' }); }
  send({ error: 'nf' }, 404);
}); }).listen(0);
const mp = mockSrv.address().port;
const app2 = createApp(db, { uploadDir: dir, fileKey: crypto.randomBytes(32), baseUrl: 'http://app.test', accounting: { vatRate: 0 },
  wompi: { ...wompi, apiUrl: `http://localhost:${mp}/v1` }, marketplace: { url: `http://localhost:${mp}/mkt`, apiKey: 'mk-secret' }, checks: { url: `http://localhost:${mp}/chk`, apiKey: 'ck-secret' } }).listen(0);
const base2 = `http://localhost:${app2.address().port}`;
test.after(() => { app2.close(); mockSrv.close(); });
const call2 = async (m, p, body, h = {}) => { const r = await fetch(base2 + p, { method: m, headers: { ...J, ...h }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, b: await r.json().catch(() => null) }; };

test('historial de pagos del conductor y verificación directa con la pasarela Wompi', async () => {
  const P = { 'x-portal': contract.portalToken };
  const pay = (await call2('POST', '/api/portal/pay', { amount: 100000 }, P)).b;
  let h = (await call2('GET', '/api/portal/payments', null, P)).b;
  assert.equal(h.payments.find((x) => x.reference === pay.reference).status, 'pendiente'); assert.ok(h.totals.pending >= 1);
  // sin transacción en Wompi: sigue pendiente
  assert.equal((await call2('POST', `/api/portal/payments/${pay.reference}/refresh`, null, P)).b.status, 'pendiente');
  // monto distinto → no se acredita
  mock.wompiTx.set(pay.reference, { id: 'tx-9', status: 'APPROVED', reference: pay.reference, amount_in_cents: 1, currency: 'COP', created_at: '2026-01-01' });
  assert.equal((await call2('POST', `/api/portal/payments/${pay.reference}/refresh`, null, P)).b.status, 'error_monto');
  const pay2 = (await call2('POST', '/api/portal/pay', { amount: 100000 }, P)).b;
  mock.wompiTx.set(pay2.reference, { id: 'tx-10', status: 'APPROVED', reference: pay2.reference, amount_in_cents: 10000000, currency: 'COP', payment_method_type: 'PSE', created_at: '2026-01-01' });
  const before = h.totals.approved;
  assert.equal((await call2('POST', `/api/portal/payments/${pay2.reference}/refresh`, null, P)).b.status, 'aprobado');
  assert.equal((await call2('POST', `/api/portal/payments/${pay2.reference}/refresh`, null, P)).b.checked, false); // idempotente
  h = (await call2('GET', '/api/portal/payments', null, P)).b;
  assert.equal(h.totals.approved, before + 100000); assert.ok(h.receipts.includes(pay2.reference));
  assert.ok(mock.wompi.every((x) => x.auth === `Bearer ${wompi.publicKey}`));
  assert.equal((await call2('GET', '/api/portal/payments', null, { 'x-portal': contract.contractId + '.bad' })).s, 401);
  assert.equal((await call2('POST', '/api/portal/payments/NOEXISTE/refresh', null, P)).s, 404);
  // el webhook y las consultas quedan en la bitácora
  assert.ok(db.prepare("SELECT COUNT(*) n FROM integration_events WHERE provider='wompi' AND kind='consulta_transaccion'").get().n >= 3);
});

test('conciliación de pagos: reporte Wompi vs sistema, resolución y auditoría de integridad', async () => {
  const { creditPayment } = await import('../src/finance.js');
  const CT = { authorization: 'Bearer ' + (await login('cont@ra.co')) }, an = { authorization: 'Bearer ' + (await login('ana@ra.co')) };
  const mkPay = (ref, amount, approved) => { const id = Number(db.prepare("INSERT INTO payments (contract_id,reference,amount) VALUES (?,?,?)").run(contract.contractId, ref, amount).lastInsertRowid); if (approved) creditPayment(db, { id, contract_id: contract.contractId, reference: ref, amount }, { txId: 'W-' + ref, method: 'PSE' }); return id; };
  mkPay('RC-OK', 200000, true); mkPay('RC-DIF', 300000, true); const pend = mkPay('RC-PEND', 150000, false); mkPay('RC-FALTA', 90000, true); mkPay('RC-OURS', 70000, true);
  const today = new Date().toISOString().slice(0, 10);
  const csv = ['Referencia;ID;Monto;Estado;Fecha;Método de pago', 'RC-OK;W-RC-OK;$ 200.000;APPROVED;x;PSE', 'RC-DIF;W-RC-DIF;310.000;APPROVED;x;PSE', 'RC-PEND;T-1;150.000;APPROVED;x;PSE', 'RC-DESC;T-2;50.000;APPROVED;x;PSE', 'RC-OURS;W-RC-OURS;70.000;DECLINED;x;PSE', 'RC-OK;W-RC-OK;200.000;APPROVED;x;PSE', 'RC-BAD;T-3;abc;APPROVED;x;PSE'].join('\r\n');

  assert.equal((await call('POST', '/api/admin/reconciliation/runs', { csv }, an)).s, 403);
  assert.equal((await call('POST', '/api/admin/reconciliation/runs', { csv: 'a,b\n1,2' }, CT)).s, 422);
  const run = await call('POST', '/api/admin/reconciliation/runs', { csv, from: today, to: today }, CT); assert.equal(run.s, 201);
  const det = (await call('GET', `/api/admin/reconciliation/runs/${run.b.id}`, null, CT)).b;
  const st = (ref) => det.items.filter((i) => i.reference === ref).map((i) => i.status);
  assert.deepEqual(st('RC-OK').sort(), ['conciliado', 'duplicado_en_wompi']);
  assert.deepEqual(st('RC-DIF'), ['monto_diferente']); assert.deepEqual(st('RC-PEND'), ['aprobado_sin_acreditar']); assert.deepEqual(st('RC-DESC'), ['no_en_sistema']);
  assert.deepEqual(st('RC-OURS'), ['acreditado_sin_aprobacion']); assert.deepEqual(st('RC-FALTA'), ['no_en_wompi']); assert.deepEqual(st('RC-BAD'), ['estado_invalido']);
  assert.equal(det.items.find((i) => i.reference === 'RC-OURS').severity, 'critica');
  assert.equal(det.items[0].severity, 'critica'); // ordenadas por gravedad

  // resolución: acreditar solo lo aprobado en Wompi con monto idéntico; documentar siempre
  const item = (ref) => det.items.find((i) => i.reference === ref && i.status !== 'conciliado');
  assert.equal((await call('POST', `/api/admin/reconciliation/items/${item('RC-DIF').id}/resolve`, { resolution: 'acreditar', note: 'intento' }, CT)).s, 409);
  assert.equal((await call('POST', `/api/admin/reconciliation/items/${item('RC-PEND').id}/resolve`, { resolution: 'acreditar', note: 'x' }, CT)).s, 400);
  assert.equal((await call('POST', `/api/admin/reconciliation/items/${item('RC-PEND').id}/resolve`, { resolution: 'acreditar', note: 'Wompi aprobó, webhook perdido' }, CT)).s, 200);
  assert.equal(db.prepare("SELECT status FROM payments WHERE id=?").get(pend).status, 'aprobado');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ledger WHERE payment_id=?").get(pend).n, 1);
  assert.equal((await call('POST', `/api/admin/reconciliation/items/${item('RC-PEND').id}/resolve`, { resolution: 'descartar', note: 'otra vez' }, CT)).s, 409);
  const rerun = (await call('GET', `/api/admin/reconciliation/runs?x=1`, null, CT)).b[0]; assert.ok(rerun.open >= 4);

  // auditoría de integridad: pago aprobado sin abono y abono sin pago
  const orphan = mkPay('RC-HUERFANO', 1000, false); db.prepare("UPDATE payments SET status='aprobado' WHERE id=?").run(orphan);
  db.prepare("INSERT INTO ledger (contract_id,type,entry_date,amount,concept) VALUES (?,'pago',?,500,'abono manual')").run(contract.contractId, today);
  const au = (await call('GET', '/api/admin/reconciliation/audit', null, CT)).b;
  assert.ok(au.findings.some((f) => f.code === 'aprobado_sin_abono' && f.sample.some((s) => s.reference === 'RC-HUERFANO')));
  assert.ok(au.findings.some((f) => f.code === 'abono_sin_pago')); assert.equal(au.ok, false);
  const sm = (await call('GET', '/api/admin/reconciliation/summary', null, CT)).b; assert.ok(sm.lastRun.summary.conciliado >= 1); assert.equal(sm.integrityOk, false);
  // refresco directo de pendientes contra Wompi
  const p3 = mkPay('RC-REFRESH', 120000, false); mock.wompiTx.set('RC-REFRESH', { id: 'tx-r', status: 'APPROVED', reference: 'RC-REFRESH', amount_in_cents: 12000000, currency: 'COP', created_at: 'z' });
  const rf = (await call2('POST', '/api/admin/reconciliation/refresh-pending', null, CT)).b; assert.ok(rf.approved >= 1);
  assert.equal(db.prepare('SELECT status FROM payments WHERE id=?').get(p3).status, 'aprobado');
});

test('gestión gerencial: cartera por conductor, acciones por parte y seguimiento', async () => {
  createUser(db, { email: 'ger@ra.co', name: 'Gerente', role: 'gerente', password: PW });
  const G = { authorization: 'Bearer ' + (await login('ger@ra.co')) }, sv = { authorization: 'Bearer ' + (await login('srv@ra.co')) }, CT = { authorization: 'Bearer ' + (await login('cont@ra.co')) };
  assert.equal((await call('GET', '/api/admin/management/portfolio', null, sv)).s, 403);
  assert.equal((await call('GET', '/api/admin/management/portfolio', null, CT)).s, 403);
  assert.equal((await call('GET', '/api/admin/applications', null, G)).s, 403);
  db.prepare("UPDATE contracts SET status='activo' WHERE id=?").run(contract.contractId);
  const old = new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10);
  db.prepare("INSERT INTO ledger (contract_id,type,entry_date,amount,concept) VALUES (?,'cargo',?,?,'Canon vencido de prueba')").run(contract.contractId, old, 99000000);
  const pf = (await call('GET', '/api/admin/management/portfolio', null, G)).b;
  const row = pf.rows.find((x) => x.contractId === contract.contractId); assert.ok(row);
  const stm = (await call('GET', '/api/portal/statement', null, { 'x-portal': contract.portalToken })).b;
  assert.equal(row.overdue, stm.totals.overdue); assert.ok(row.overdueDays > 0); assert.ok(row.stage);
  assert.equal(pf.kpis.overdueTotal, pf.rows.reduce((s, x) => s + x.overdue, 0));
  assert.equal(Object.values(pf.byStage).reduce((s, x) => s + x.amount, 0), pf.kpis.overdueTotal);
  const d = (await call('GET', `/api/admin/management/drivers/${contract.contractId}`, null, G)).b;
  assert.ok(d.suggested.some((x) => x.party === 'cobranza' && x.actions.length)); assert.ok(d.payments.length > 0);
  if (['critica', 'recuperacion'].includes(row.stage)) assert.ok(d.suggested.some((x) => x.party === 'juridico'));
  // acciones: validación, registro y cierre
  assert.equal((await call('POST', '/api/admin/management/actions', { contractId: contract.contractId, party: 'otro', type: 'Llamar' }, G)).s, 400);
  const act = await call('POST', '/api/admin/management/actions', { contractId: contract.contractId, party: 'cobranza', type: 'Llamar y pactar fecha de pago', dueDate: '2026-12-20' }, G); assert.equal(act.s, 201);
  assert.equal((await call('GET', '/api/admin/management/actions?party=cobranza', null, G)).b.some((x) => x.id === act.b.id && x.holder), true);
  assert.equal((await call('PATCH', `/api/admin/management/actions/${act.b.id}`, { status: 'hecha', note: 'Prometió pagar el viernes' }, G)).s, 200);
  assert.equal((await call('PATCH', `/api/admin/management/actions/${act.b.id}`, { status: 'hecha' }, G)).s, 404); // ya cerrada
  assert.equal((await call('GET', `/api/admin/management/drivers/${contract.contractId}`, null, G)).b.actions[0].status, 'hecha');
});

test('API de integraciones: claves, telemetría, marketplace y verificación de identidad/antecedentes', async () => {
  const sv = { authorization: 'Bearer ' + (await login('srv@ra.co')) }, an = { authorization: 'Bearer ' + (await login('ana@ra.co')) }, G = { authorization: 'Bearer ' + (await login('ger@ra.co')) };
  // claves de API: solo admin; se muestran una vez; alcances
  assert.equal((await call2('POST', '/api/admin/integrations/keys', { name: 'x', scopes: ['telemetry'] }, sv)).s, 403);
  assert.equal((await call2('POST', '/api/admin/integrations/keys', { name: 'x', scopes: ['root'] }, A)).s, 400);
  const kt = (await call2('POST', '/api/admin/integrations/keys', { name: 'Gateway telemetría', scopes: ['telemetry'] }, A)).b;
  const km = (await call2('POST', '/api/admin/integrations/keys', { name: 'Marketplace', scopes: ['marketplace'] }, A)).b;
  const kc = (await call2('POST', '/api/admin/integrations/keys', { name: 'Verificación', scopes: ['checks'] }, A)).b;
  assert.match(kt.key, /^rak_[a-f0-9]{10}_[a-f0-9]{48}$/);
  const keys = (await call2('GET', '/api/admin/integrations/keys', null, A)).b; assert.ok(!JSON.stringify(keys).includes(kt.key.split('_')[2]));
  const T = (k) => ({ authorization: 'Bearer ' + k });
  assert.ok((await call2('GET', '/api/v1/openapi.json')).b.paths['/api/v1/telemetry']);

  // telemetría
  const vin = '1HGBH41JXMN109186';
  const capp = db.prepare('SELECT c.application_id a FROM contracts c JOIN units u ON u.id=c.unit_id WHERE u.vin=? ORDER BY c.id DESC').get(vin).a;
  if (!db.prepare("SELECT 1 FROM consents WHERE application_id=? AND consent_id='telemetria_antirrobo'").get(capp)) // pruebas previas de supresión pudieron borrarlas
    { db.exec('PRAGMA foreign_keys=OFF'); db.prepare("INSERT INTO consents (application_id,consent_id,text_version,text_sha256,signature_name) VALUES (?,'telemetria_antirrobo','v','x','Firmante')").run(capp); db.exec('PRAGMA foreign_keys=ON'); }
  const t0 = new Date(Date.now() - 3600e3).toISOString(), t1 = new Date(Date.now() - 1800e3).toISOString();
  const body = { vin, readings: [{ ts: t0, odometer: 20000, soc: 80, lat: 4.65, lng: -74.05, speed: 40, charging: false }, { ts: t1, odometer: 20010, soc: 78.5, lat: 4.66, lng: -74.06, faults: ['P0A80'] },
    { ts: t1, soc: 150 }, { ts: 'nope' }, { ts: new Date(Date.now() + 864e5).toISOString() }] };
  assert.equal((await call2('POST', '/api/v1/telemetry', body)).s, 401);
  assert.equal((await call2('POST', '/api/v1/telemetry', body, T(km.key))).s, 403);
  assert.equal((await call2('POST', '/api/v1/telemetry', { ...body, vin: 'NOEXISTE' }, T(kt.key))).s, 404);
  const ing = (await call2('POST', '/api/v1/telemetry', body, T(kt.key))).b;
  assert.equal(ing.accepted, 2); assert.equal(ing.rejected.length, 3); assert.equal(ing.locationDropped, 0); // el contrato tiene la autorización antirrobo firmada
  assert.ok(db.prepare("SELECT 1 FROM consents WHERE consent_id='telemetria_antirrobo'").get());
  assert.equal((await call2('POST', '/api/v1/telemetry', body, T(kt.key))).b.duplicates, 2);
  assert.equal(db.prepare('SELECT odometer FROM units WHERE vin=?').get(vin).odometer, 20010);
  await call2('POST', '/api/v1/telemetry', { vin, readings: [{ ts: new Date(Date.now() - 7200e3).toISOString(), odometer: 100 }] }, T(kt.key));
  assert.equal(db.prepare('SELECT odometer FROM units WHERE vin=?').get(vin).odometer, 20010); // nunca retrocede
  const lastA = (await call2('GET', '/api/admin/telemetry/units', null, an)).b.find((x) => x.plate === 'ABC12D'), lastS = (await call2('GET', '/api/admin/telemetry/units', null, sv)).b.find((x) => x.plate === 'ABC12D');
  assert.equal(lastA.soc, 78.5); assert.deepEqual(lastA.faults, ['P0A80']); assert.equal(lastA.lat, 4.66); assert.equal('lat' in lastS, false); // el taller no ve ubicación
  assert.ok((await call2('GET', `/api/admin/telemetry/units/${lastA.unitId}/history`, null, G)).b.length >= 2);

  // marketplace: búsqueda, pedido (a la API externa), estados del proveedor y recepción que suma stock
  assert.equal((await call2('GET', '/api/admin/marketplace/search?q=pastillas', null, sv)).b[0].sku, 'RA-PAST-DEL-01');
  const part = db.prepare("SELECT id FROM parts WHERE sku='RA-PAST-DEL-01'").get().id, center = db.prepare('SELECT id FROM service_centers LIMIT 1').get().id;
  const o = (await call2('POST', '/api/admin/marketplace/orders', { partId: part, centerId: center, qty: 6 }, A)).b;
  assert.equal(o.status, 'confirmada'); assert.equal(o.external_ref, 'EXT-' + o.id); assert.equal(mock.mkt.at(-1).auth, 'Bearer mk-secret'); assert.deepEqual(mock.mkt.at(-1).body.items, [{ sku: 'RA-PAST-DEL-01', qty: 6 }]);
  assert.equal((await call2('POST', `/api/v1/marketplace/orders/${o.id}/status`, { status: 'recibida' }, T(km.key))).s, 400); // el proveedor no marca recibido
  assert.equal((await call2('POST', `/api/v1/marketplace/orders/${o.id}/status`, { status: 'enviada', unitCost: 195000 }, T(km.key))).s, 200);
  const stock = () => db.prepare('SELECT COALESCE(SUM(qty),0) q FROM part_stock WHERE part_id=? AND center_id=?').get(part, center).q, q0 = stock();
  assert.equal((await call2('POST', `/api/admin/marketplace/orders/${o.id}/receive`, { qty: 7 }, sv)).s, 400);
  assert.equal((await call2('POST', `/api/admin/marketplace/orders/${o.id}/receive`, { qty: 5 }, sv)).s, 200);
  assert.equal(stock(), q0 + 5); assert.equal((await call2('POST', `/api/admin/marketplace/orders/${o.id}/receive`, {}, sv)).s, 409);
  assert.equal((await call2('POST', `/api/v1/marketplace/orders/${o.id}/status`, { status: 'enviada' }, T(km.key))).s, 409);

  // verificación de identidad/antecedentes: síncrona, pendiente + callback
  const chk = db.prepare("SELECT c.id, c.application_id aid FROM checks c JOIN applications a ON a.id=c.application_id WHERE c.category='externa' AND a.status<>'borrador' LIMIT 1").get();
  db.prepare("UPDATE checks SET status='pendiente' WHERE id=?").run(chk.id);
  const runChecks = async () => (await call2('POST', `/api/admin/applications/${chk.aid}/checks/run`, null, A)).b;
  mock.checkMode = 'con_hallazgos'; let out = await runChecks(); assert.ok(out.some((x) => x.status === 'con_hallazgos'));
  assert.equal(mock.checks.at(-1).auth, 'Bearer ck-secret'); assert.ok(mock.checks.some((c) => c.body.checkId === chk.id && c.body.docNumber));
  db.prepare("UPDATE checks SET status='pendiente', checked_by=NULL WHERE id=?").run(chk.id);
  mock.checkMode = 'pendiente'; out = await runChecks(); assert.ok(out.some((x) => x.status === 'pendiente'));
  assert.equal((await call2('POST', '/api/v1/checks/callback', { checkId: chk.id, status: 'sin_hallazgos', reportRef: 'CB-1' }, T(kt.key))).s, 403);
  assert.equal((await call2('POST', '/api/v1/checks/callback', { checkId: chk.id, status: 'sin_hallazgos', reportRef: 'CB-1' }, T(kc.key))).s, 200);
  assert.equal(db.prepare('SELECT status, report_ref, checked_by FROM checks WHERE id=?').get(chk.id).report_ref, 'CB-1');
  assert.equal((await call2('POST', '/api/v1/checks/callback', { checkId: chk.id, status: 'con_hallazgos' }, T(kc.key))).s, 409); // ya resuelta

  // estado y bitácora; revocar clave
  const stt = (await call2('GET', '/api/admin/integrations/status', null, G)).b;
  assert.equal(stt.find((x) => x.id === 'marketplace').configured, true); assert.equal(stt.find((x) => x.id === 'telemetry').configured, true); assert.ok(stt.find((x) => x.id === 'wompi').last);
  assert.equal((await call2('GET', '/api/admin/integrations/status', null, sv)).s, 403);
  assert.ok((await call2('GET', '/api/admin/integrations/events?provider=telemetry', null, G)).b.length >= 3);
  assert.equal((await call2('DELETE', `/api/admin/integrations/keys/${kt.id}`, null, A)).s, 200);
  assert.equal((await call2('POST', '/api/v1/telemetry', body, T(kt.key))).s, 401);
});

test('telemetría antirrobo: sin autorización firmada no se almacena la ubicación y cada consulta queda auditada', async () => {
  const kt = (await call2('POST', '/api/admin/integrations/keys', { name: 'GW2', scopes: ['telemetry'] }, A)).b, G = { authorization: 'Bearer ' + (await login('ger@ra.co')) };
  const vin = '1HGBH41JXMN109186', cid2 = db.prepare("SELECT c.application_id a FROM contracts c JOIN units u ON u.id=c.unit_id WHERE u.vin=? ORDER BY c.id DESC").get(vin).a;
  const saved = db.prepare("SELECT * FROM consents WHERE application_id=? AND consent_id='telemetria_antirrobo'").all(cid2);
  db.prepare("DELETE FROM consents WHERE application_id=? AND consent_id='telemetria_antirrobo'").run(cid2);
  const ts = new Date(Date.now() - 600e3).toISOString();
  const r = (await call2('POST', '/api/v1/telemetry', { vin, readings: [{ ts, soc: 70, lat: 4.7, lng: -74.1 }] }, { authorization: 'Bearer ' + kt.key })).b;
  assert.equal(r.accepted, 1); assert.equal(r.locationDropped, 1);
  assert.equal(db.prepare('SELECT lat FROM telemetry WHERE ts=?').get(ts).lat, null);
  db.exec('PRAGMA foreign_keys=OFF');
  for (const c of saved) db.prepare('INSERT INTO consents (application_id,consent_id,text_version,text_sha256,signature_name) VALUES (?,?,?,?,?)').run(cid2, c.consent_id, c.text_version, c.text_sha256, c.signature_name);
  db.exec('PRAGMA foreign_keys=ON');
  await call2('GET', '/api/admin/telemetry/units', null, G);
  assert.ok(db.prepare("SELECT COUNT(*) n FROM audit WHERE action='telemetria_ubicacion'").get().n >= 1);
});

test('analítica predictiva: indicador de conducción, mantenimiento por km y pedidos justo a tiempo por VIN', async () => {
  const G = { authorization: 'Bearer ' + (await login('ger@ra.co')) }, sv = { authorization: 'Bearer ' + (await login('srv@ra.co')) };
  const kt = (await call2('POST', '/api/admin/integrations/keys', { name: 'GW3', scopes: ['telemetry'] }, A)).b, T = { authorization: 'Bearer ' + kt.key };
  // escenario aislado: solicitud, unidad y contrato propios; el domicilio se toma de la solicitud
  const data = JSON.stringify({ personal: { fullName: 'Luis Gómez' }, domicilio: { address: 'Cra 9 # 80-15', neighborhood: 'Chicó', city: 'Bogotá' } });
  const aid = Number(db.prepare("INSERT INTO applications (token_hash,vehicle_id,price,annual_rate,down_payment,weeks,weekly_payment,status,full_name,doc_number,email,phone,data) VALUES ('x',1,79900000,0.22,0,96,780000,'contrato','Luis Gómez','999','l@x.co','3001112233',?)").run(data).lastInsertRowid);
  const uid = Number(db.prepare("INSERT INTO units (vehicle_id,vin,plate,year,odometer) VALUES (1,'9BWZZZ377VT004251','PRD11E',2025,0)").run().lastInsertRowid);
  const portalTok = crypto.randomBytes(24).toString('hex');
  const cid = Number(db.prepare("INSERT INTO contracts (application_id,unit_id,token_hash,price,down_payment,weeks,weekly_payment,annual_rate,discount_pct,purchase_ea,start_date) VALUES (?,?,?,79900000,0,96,780000,0.22,0.3,0.22,?)").run(aid, uid, crypto.createHash('sha256').update(portalTok).digest('hex'), new Date(Date.now() - 100 * 864e5).toISOString().slice(0, 10)).lastInsertRowid);
  const PT = { 'x-portal': `${cid}.${portalTok}` };
  // sin autorización de analítica: no hay indicador ni pedidos
  assert.equal((await call2('GET', '/api/portal/driving', null, PT)).b.authorized, false);
  assert.equal((await call2('POST', '/api/admin/predictive/orders', { contractId: cid, partId: 1, qty: 1, mode: 'domicilio' }, sv)).s, 409);
  db.prepare("INSERT INTO consents (application_id,consent_id,text_version,text_sha256,signature_name) VALUES (?,'analitica_conduccion','v','x','Luis Gómez')").run(aid);

  // telemetría con eventos de conducción (validación de eventos y 3.000 km en 15 días)
  const d = (n) => new Date(Date.now() - n * 864e5).toISOString();
  assert.equal((await call2('POST', '/api/v1/telemetry', { vin: '9BWZZZ377VT004251', readings: [{ ts: d(1), events: ['volar'] }] }, T)).b.rejected.length, 1);
  const read = [{ ts: d(16), odometer: 1000 }, { ts: d(8), odometer: 2000, events: Array(6).fill('frenada_brusca') }, { ts: d(1), odometer: 4000, speed: 90, events: [...Array(4).fill('aceleracion_brusca'), 'exceso_velocidad'] }];
  assert.equal((await call2('POST', '/api/v1/telemetry', { vin: '9BWZZZ377VT004251', readings: read }, T)).b.accepted, 3);
  const dr = (await call2('GET', '/api/portal/driving', null, PT)).b;
  assert.equal(dr.authorized, true); assert.equal(dr.driving.km, 3000); assert.equal(dr.driving.events.frenada_brusca, 6);
  assert.equal(dr.driving.score, Math.round(100 - (3 * 0.2 + 3 * 0.13 + 5 * 0.03))); assert.ok(dr.driving.level);
  assert.ok(dr.kmPerDay >= 150 && dr.kmPerDay <= 250); assert.equal(dr.confidence, 'media');
  assert.ok(dr.nextServices.length > 0);
  // poca actividad → sin indicador
  const { drivingScore } = await import('../src/predictive.js'); const none = drivingScore(db, -1); assert.equal(none.score, null); assert.match(none.reason, /insuficientes/);

  // gestión ve el indicador; el taller no (dato de comportamiento) pero sí los mantenimientos
  const fl = (await call2('GET', '/api/admin/predictive/fleet', null, G)).b.find((x) => x.contractId === cid); assert.equal(fl.driving.score, dr.driving.score); assert.equal(fl.authorized, true);
  const fs = (await call2('GET', '/api/admin/predictive/fleet', null, sv)).b.find((x) => x.contractId === cid); assert.equal(fs.driving, undefined); assert.equal(fs.holder, undefined); assert.ok(fs.nextServices.length);

  // pronóstico: el vencimiento por km (≈15.000 / desgaste) se anticipa con el ritmo de uso; faltantes por repuesto
  const fc = (await call2('GET', '/api/admin/predictive/forecast?horizon=180&mode=taller_aliado', null, G)).b, mine = fc.items.filter((x) => x.contractId === cid);
  assert.ok(mine.length > 0); assert.ok(mine.every((x) => x.vin === '9BWZZZ377VT004251' && x.delivery.mode === 'taller_aliado'));
  const it = mine.find((x) => x.shortfall > 0) || mine[0]; assert.ok(it.orderBy < it.dueDate); assert.ok(it.leadDays >= 1);
  assert.ok(db.prepare('SELECT 1 FROM part_vehicles WHERE part_id=? AND vehicle_id=1').get(it.partId));

  // sin número OEM para el vehículo no se puede pedir (ni en automático)
  assert.ok(mine.every((x) => x.oem === null && x.orderable === false));
  const unmapped = await call2('POST', '/api/admin/predictive/orders', { contractId: cid, partId: it.partId, qty: it.qty, mode: 'domicilio', forecastKey: it.key }, sv);
  assert.equal(unmapped.s, 422); assert.match(unmapped.b.error, /OEM/);
  const drySkip = (await call2('POST', '/api/admin/predictive/auto-orders', { horizon: 180, marginDays: 30, dryRun: true }, G)).b; assert.equal(drySkip.count, 0); assert.ok(drySkip.skipped.length > 0);
  // se carga el OEM del fabricante para el vehículo (genérico) y se confirma con el VIN
  const { upsertOem } = await import('../src/oem.js');
  const dist = [...new Set(mine.map((x) => x.partId))]; dist.slice(0, 2).forEach((pid, k) => upsertOem(db, { partId: pid, vehicleId: 1, oem: `TST-OEM-${pid}`, brand: 'Dongfeng', alternates: k ? [] : ['ALT-1'], verified: true }));
  const fc2 = (await call2('GET', '/api/admin/predictive/forecast?horizon=180&mode=taller_aliado', null, G)).b.items.filter((x) => x.contractId === cid);
  assert.ok(fc2.find((x) => x.partId === it.partId).orderable); assert.equal(fc2.find((x) => x.partId === it.partId).oem, `TST-OEM-${it.partId}`);
  // pedido por VIN a domicilio: llega al marketplace con dirección del domicilio y contacto
  const before = mock.mkt.length;
  const o1 = await call2('POST', '/api/admin/predictive/orders', { contractId: cid, partId: it.partId, qty: it.qty, mode: 'domicilio', neededBy: it.dueDate, forecastKey: it.key }, sv);
  assert.equal(o1.s, 201); assert.equal(o1.b.status, 'confirmada'); assert.equal(mock.mkt.length, before + 1);
  const sent = mock.mkt.at(-1).body; assert.equal(sent.vin, '9BWZZZ377VT004251'); assert.equal(sent.items[0].oem, `TST-OEM-${it.partId}`); assert.equal(sent.shipTo.mode, 'domicilio'); assert.match(sent.shipTo.address, /Cra 9 # 80-15/); assert.equal(sent.shipTo.contact.phone, '3001112233');
  assert.equal((await call2('POST', '/api/admin/predictive/orders', { contractId: cid, partId: it.partId, qty: 1, mode: 'domicilio', forecastKey: it.key }, sv)).s, 409); // el pronóstico ya está cubierto
  assert.equal((await call2('POST', '/api/admin/predictive/orders', { contractId: cid, partId: it.partId, qty: 1, mode: 'otro' }, sv)).s, 400);
  const inc = (await call2('GET', '/api/portal/driving', null, PT)).b.partsOnTheWay; assert.equal(inc.length, 1); assert.equal(inc[0].deliveryMode, 'domicilio');
  // el proveedor informa la fecha estimada y el conductor confirma la recepción; no entra al stock del centro
  assert.equal((await call2('POST', `/api/v1/marketplace/orders/${o1.b.id}/status`, { status: 'enviada', eta: '2099-01-02' }, { authorization: 'Bearer ' + (await call2('POST', '/api/admin/integrations/keys', { name: 'MK3', scopes: ['marketplace'] }, A)).b.key })).s, 200);
  assert.equal((await call2('GET', '/api/portal/driving', null, PT)).b.partsOnTheWay[0].eta, '2099-01-02');
  const stockBefore = db.prepare('SELECT COALESCE(SUM(qty),0) q FROM part_stock WHERE part_id=?').get(it.partId).q;
  assert.equal((await call2('POST', `/api/portal/parts-orders/${o1.b.id}/received`, null, PT)).s, 200);
  assert.equal((await call2('POST', `/api/portal/parts-orders/${o1.b.id}/received`, null, PT)).s, 409);
  assert.equal(db.prepare('SELECT COALESCE(SUM(qty),0) q FROM part_stock WHERE part_id=?').get(it.partId).q, stockBefore);

  // reposición automática: simulación y creación de lo que falta, sin duplicar
  const dry = (await call2('POST', '/api/admin/predictive/auto-orders', { horizon: 180, marginDays: 30, dryRun: true }, G)).b; assert.equal(dry.dryRun, true);
  assert.equal((await call2('POST', '/api/admin/predictive/auto-orders', { horizon: 180 }, sv)).s, 403);
  const au = (await call2('POST', '/api/admin/predictive/auto-orders', { horizon: 180, marginDays: 30 }, G)).b; assert.equal(au.failed.length, 0); assert.equal(au.created.length, dry.count);
  assert.ok(au.created.every((x) => x.vin && x.oem)); assert.ok(Array.isArray(au.skipped));
  assert.equal((await call2('POST', '/api/admin/predictive/auto-orders', { horizon: 180, marginDays: 30, dryRun: true }, G)).b.count, 0);
  assert.ok(db.prepare("SELECT COUNT(*) n FROM audit WHERE action='pedidos_predictivos_auto'").get().n >= 1);
});

test('número OEM por VIN: decodificación, variante por año modelo, importación CSV y consulta del marketplace', async () => {
  const { decodeVin, oemFor } = await import('../src/oem.js');
  const sv = { authorization: 'Bearer ' + (await login('srv@ra.co')) }, an = { authorization: 'Bearer ' + (await login('ana@ra.co')) }, G = { authorization: 'Bearer ' + (await login('ger@ra.co')) };
  // decodificación local
  const d = decodeVin('1HGBH41JXMN109186'); assert.equal(d.valid, true); assert.equal(d.wmi, '1HG'); assert.equal(d.modelYear, 2021); assert.equal(d.checkDigit, 'ok');
  assert.equal(decodeVin('1HGBH41JXMN109187').checkDigit, 'no_coincide');
  assert.equal(decodeVin('9BWZZZ377ST004251').modelYear, 2025); assert.equal(decodeVin('9BWZZZ377TT004253').modelYear, 2026);
  assert.equal(decodeVin('ABC').valid, false); assert.equal(decodeVin('1HGBH41JXMN10918O').valid, false);

  // roles y validación del alta manual
  const part = db.prepare("SELECT p.id, p.sku FROM parts p JOIN part_vehicles pv ON pv.part_id=p.id WHERE pv.vehicle_id=1 AND p.active=1 ORDER BY p.id LIMIT 1 OFFSET 5").get();
  assert.equal((await call('PUT', `/api/admin/parts/${part.id}/oem`, { vehicleId: 1, oem: 'X1' }, G)).s, 403);
  assert.equal((await call('PUT', `/api/admin/parts/${part.id}/oem`, { vehicleId: 1, oem: 'X1' }, an)).s, 400); // OEM demasiado corto
  assert.equal((await call('PUT', `/api/admin/parts/${part.id}/oem`, { vehicleId: 1, oem: 'ABCD-1234', yearFrom: 2009 }, an)).s, 400);
  assert.equal((await call('PUT', `/api/admin/parts/${part.id}/oem`, { vehicleId: 1, oem: 'ABCD-1234', yearFrom: 2026, yearTo: 2025 }, an)).s, 400);
  assert.equal((await call('PUT', '/api/admin/parts/999999/oem', { vehicleId: 1, oem: 'ABCD-1234' }, an)).s, 404);

  // genérico por modelo + variante desde el año modelo 2026: el VIN decide cuál aplica
  assert.equal((await call('PUT', `/api/admin/parts/${part.id}/oem`, { vehicleId: 1, oem: 'gen-0001', brand: 'Dongfeng', alternates: ['alt-9', 'ALT-9'] }, an)).s, 201);
  assert.equal((await call('PUT', `/api/admin/parts/${part.id}/oem`, { vehicleId: 1, oem: 'gen-0002', brand: 'Dongfeng', alternates: ['alt-9', 'ALT-9'] }, an)).s, 200); // misma clave: actualiza
  assert.equal((await call('PUT', `/api/admin/parts/${part.id}/oem`, { vehicleId: 1, oem: 'NEW-2026', yearFrom: 2026, verified: true }, an)).s, 201);
  const vin25 = '9BWZZZ377ST004251', vin2026 = '9BWZZZ377TT004253';
  db.prepare("INSERT INTO units (vehicle_id,vin,plate,year) VALUES (1,?,?,2025)").run(vin25, 'OEM25A'); db.prepare("INSERT INTO units (vehicle_id,vin,plate,year) VALUES (1,?,?,2026)").run(vin2026, 'OEM26B');
  assert.equal(oemFor(db, vin25, part.id).oem, 'GEN-0002'); assert.deepEqual(oemFor(db, vin25, part.id).alternates, ['ALT-9']);
  assert.equal(oemFor(db, vin2026, part.id).oem, 'NEW-2026'); assert.equal(oemFor(db, vin2026, part.id).verified, true);
  assert.equal(oemFor(db, 'NOEXISTE00000000A', part.id), null);

  // consulta por VIN (staff) y cobertura
  const f = (await call('GET', `/api/admin/vin/${vin2026}`, null, sv)).b; assert.equal(f.decoded.modelYear, 2026); assert.equal(f.unit.plate, 'OEM26B');
  assert.equal(f.parts.find((x) => x.partId === part.id).oem, 'NEW-2026'); assert.ok(f.coverage.withOem >= 1 && f.coverage.withOem <= f.coverage.total);
  assert.equal((await call('GET', '/api/admin/vin/ABC', null, sv)).s, 400); assert.equal((await call('GET', '/api/admin/vin/1HGBH41JXMN109186X', null, sv)).s, 400);
  const miss = (await call('GET', '/api/admin/oem?vehicle=1&missing=1', null, sv)).b; assert.ok(miss.length > 0 && miss.every((x) => !x.oem));

  // importación CSV (delimitador ;, alternos con |, errores por línea)
  const skus = db.prepare("SELECT p.sku FROM parts p JOIN part_vehicles pv ON pv.part_id=p.id WHERE pv.vehicle_id=1 ORDER BY p.id LIMIT 2").all().map((x) => x.sku);
  const csv = ['SKU;Vehículo;OEM;Marca;Alternos;Año desde;Año hasta;Verificado', `${skus[0]};nammi-430-plus;csv-1000;Dongfeng;a1|a2;;;sí`, `${skus[1]};Nammi 430 Plus;csv-2000;;;2024;2025;`, 'NOEXISTE;nammi-430-plus;csv-3000;;;;;', `${skus[0]};moto-x;csv-4000;;;;;`, `${skus[0]};nammi-430-plus;ab;;;;;`].join('\r\n');
  const imp = (await call('POST', '/api/admin/oem/import', { csv }, an)); assert.equal(imp.s, 200); assert.equal(imp.b.created + imp.b.updated, 2); assert.equal(imp.b.errors.length, 3);
  assert.deepEqual(imp.b.errors.map((e) => e.line), [4, 5, 6]);
  assert.equal((await call('POST', '/api/admin/oem/import', { csv: 'a;b\n1;2' }, an)).s, 422);
  assert.equal((await call('POST', '/api/admin/oem/import', { csv }, G)).s, 403);

  // API del marketplace: repuestos y OEM compatibles con el VIN, solo con clave del alcance marketplace
  const km = (await call2('POST', '/api/admin/integrations/keys', { name: 'MK-OEM', scopes: ['marketplace'] }, A)).b, kt = (await call2('POST', '/api/admin/integrations/keys', { name: 'TL-OEM', scopes: ['telemetry'] }, A)).b;
  assert.equal((await call2('GET', `/api/v1/vin/${vin2026}/parts`)).s, 401); assert.equal((await call2('GET', `/api/v1/vin/${vin2026}/parts`, null, { authorization: 'Bearer ' + kt.key })).s, 403);
  const v1 = await call2('GET', `/api/v1/vin/${vin2026}/parts`, null, { authorization: 'Bearer ' + km.key }); assert.equal(v1.s, 200);
  assert.equal(v1.b.modelYear, 2026); assert.ok(v1.b.parts.every((x) => x.oem)); assert.ok(v1.b.parts.some((x) => x.oem === 'NEW-2026')); assert.equal(JSON.stringify(v1.b).includes('OEM26B'), false); // sin placa ni propietario
  assert.equal((await call2('GET', '/api/v1/vin/9BWZZZ377TT00425A/parts', null, { authorization: 'Bearer ' + km.key })).s, 404);

  // el conductor ve el OEM de su vehículo en su catálogo
  const sk = db.prepare("SELECT p.sku FROM parts p WHERE p.id=?").get(part.id).sku;
  const portal = (await call2('GET', '/api/portal/parts', null, { 'x-portal': contract.portalToken })).b.parts; assert.ok(portal.length > 0); assert.ok('oem' in portal.find((x) => x.sku === sk));
});
