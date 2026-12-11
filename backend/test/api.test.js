import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { quote } from '../src/calc.js';

const srv = createApp(openDb(':memory:'), { adminToken: 's3cret' }).listen(0);
const base = `http://localhost:${srv.address().port}`;
test.after(() => srv.close());
const j = (p, o) => fetch(base + p, o).then(async (r) => ({ s: r.status, b: await r.json() }));
const post = (p, body, h = {}) => j(p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });

test('amortización: cuota × semanas ≈ capital + interés', () => {
  const q = quote({ price: 20000, downPayment: 4000, weeks: 104, annualRate: 0.12 });
  assert.ok(Math.abs(q.weeklyPayment * 104 - q.principal - q.totalInterest) < 1);
  assert.equal(quote({ price: 1200, downPayment: 200, weeks: 100, annualRate: 0 }).weeklyPayment, 10);
});

test('lista 3 vehículos', async () => {
  const { b } = await j('/api/vehicles');
  assert.deepEqual(b.map((v) => v.slug).sort(), ['aeolus-l7', 'aeolus-sky-ev01', 'nammi-430-plus']);
});

test('quote y validaciones', async () => {
  assert.equal((await j('/api/quote?vehicle=aeolus-l7&weeks=104')).s, 200);
  assert.equal((await j('/api/quote?vehicle=aeolus-l7&down=1')).s, 400);
  assert.equal((await j('/api/quote?vehicle=nope')).s, 404);
});

test('solicitud + admin', async () => {
  const body = { vehicle: 'nammi-430-plus', name: 'Ana', email: 'a@b.co', phone: '+507 6000-0000', down: 5000, weeks: 104 };
  assert.equal((await post('/api/applications', { ...body, email: 'x' })).s, 400);
  const ok = await post('/api/applications', body);
  assert.equal(ok.s, 201);
  assert.equal((await j('/api/admin/applications')).s, 401);
  const h = { 'x-admin-token': 's3cret' };
  assert.equal((await j('/api/admin/applications', { headers: h })).b.length, 1);
  const p = await j(`/api/admin/applications/${ok.b.id}`, { method: 'PATCH', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'aprobada' }) });
  assert.equal(p.s, 200);
});
