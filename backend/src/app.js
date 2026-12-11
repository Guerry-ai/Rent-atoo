import express from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { quote, schedule } from './calc.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const STATUSES = ['nueva', 'contactada', 'aprobada', 'rechazada', 'entregada'];

const vehicleOut = (v) => v && { ...v, features: JSON.parse(v.features || '[]'), active: !!v.active };

export function createApp(db, { adminToken = process.env.ADMIN_TOKEN } = {}) {
  const app = express();
  app.use(express.json({ limit: '50kb' }));
  app.use(express.static(path.join(__dir, '../../public')));

  const wrap = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { res.status(e.status || 400).json({ error: e.message }); }
  };
  const fail = (status, msg) => Object.assign(new Error(msg), { status });

  const admin = (req, res, next) => {
    if (!adminToken) return res.status(503).json({ error: 'ADMIN_TOKEN no configurado' });
    const got = Buffer.from(req.get('x-admin-token') || '');
    const exp = Buffer.from(adminToken);
    if (got.length !== exp.length || !crypto.timingSafeEqual(got, exp))
      return res.status(401).json({ error: 'No autorizado' });
    next();
  };

  const getVehicle = (id) => {
    const v = db.prepare('SELECT * FROM vehicles WHERE (slug=? OR id=?) AND active=1').get(String(id), Number(id) || 0);
    if (!v) throw fail(404, 'Vehículo no encontrado');
    return v;
  };

  app.get('/api/vehicles', wrap((req, res) => {
    res.json(db.prepare('SELECT * FROM vehicles WHERE active=1 ORDER BY price').all().map(vehicleOut));
  }));

  app.get('/api/vehicles/:id', wrap((req, res) => res.json(vehicleOut(getVehicle(req.params.id)))));

  app.get('/api/quote', wrap((req, res) => {
    const v = getVehicle(req.query.vehicle);
    const weeks = Number(req.query.weeks ?? 104);
    const downPayment = Number(req.query.down ?? v.price * v.min_down_pct);
    if (downPayment < v.price * v.min_down_pct)
      throw new Error(`Enganche mínimo ${(v.min_down_pct * 100).toFixed(0)}% (${(v.price * v.min_down_pct).toFixed(2)})`);
    const q = quote({ price: v.price, downPayment, weeks, annualRate: v.annual_rate });
    res.json({ vehicle: v.slug, ...q, schedule: schedule(q, Math.max(1, Math.floor(weeks / 12))) });
  }));

  app.post('/api/applications', wrap((req, res) => {
    const b = req.body || {};
    const req_ = (k, max = 200) => {
      const s = String(b[k] ?? '').trim();
      if (!s) throw new Error(`Falta ${k}`);
      if (s.length > max) throw new Error(`${k} demasiado largo`);
      return s;
    };
    const name = req_('name'), email = req_('email'), phone = req_('phone', 30);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Email inválido');
    if (!/^[+\d][\d\s()-]{6,}$/.test(phone)) throw new Error('Teléfono inválido');
    const v = getVehicle(b.vehicle);
    if (v.stock <= 0) throw fail(409, 'Sin unidades disponibles');
    const down = Number(b.down), weeks = Number(b.weeks);
    if (down < v.price * v.min_down_pct) throw new Error('Enganche menor al mínimo');
    const q = quote({ price: v.price, downPayment: down, weeks, annualRate: v.annual_rate });
    const income = b.monthlyIncome == null || b.monthlyIncome === '' ? null : Number(b.monthlyIncome);
    if (income !== null && !(income >= 0)) throw new Error('Ingreso inválido');
    const r = db.prepare(`INSERT INTO applications
      (vehicle_id,name,email,phone,id_number,monthly_income,employment,down_payment,weeks,weekly_payment,notes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(v.id, name, email, phone,
      String(b.idNumber ?? '').slice(0, 50) || null, income,
      String(b.employment ?? '').slice(0, 100) || null, down, weeks, q.weeklyPayment,
      String(b.notes ?? '').slice(0, 1000) || null);
    res.status(201).json({ id: Number(r.lastInsertRowid), weeklyPayment: q.weeklyPayment, status: 'nueva' });
  }));

  // ---- Admin ----
  app.get('/api/admin/applications', admin, wrap((req, res) => {
    res.json(db.prepare(`SELECT a.*, v.model vehicle FROM applications a JOIN vehicles v ON v.id=a.vehicle_id
      ORDER BY a.id DESC`).all());
  }));

  app.patch('/api/admin/applications/:id', admin, wrap((req, res) => {
    if (!STATUSES.includes(req.body?.status)) throw new Error(`Estado válido: ${STATUSES.join(', ')}`);
    const r = db.prepare('UPDATE applications SET status=? WHERE id=?').run(req.body.status, Number(req.params.id));
    if (!r.changes) throw fail(404, 'Solicitud no encontrada');
    res.json({ ok: true });
  }));

  app.put('/api/admin/vehicles/:id', admin, wrap((req, res) => {
    const b = req.body || {}, id = Number(req.params.id);
    const cur = db.prepare('SELECT * FROM vehicles WHERE id=?').get(id);
    if (!cur) throw fail(404, 'Vehículo no encontrado');
    const price = b.price ?? cur.price, rate = b.annual_rate ?? cur.annual_rate,
      stock = b.stock ?? cur.stock, pct = b.min_down_pct ?? cur.min_down_pct;
    if (!(price > 0) || !(rate >= 0 && rate <= 1) || !Number.isInteger(stock) || stock < 0 || !(pct >= 0.1 && pct < 1))
      throw new Error('Valores inválidos');
    db.prepare('UPDATE vehicles SET price=?, annual_rate=?, stock=?, min_down_pct=?, active=? WHERE id=?')
      .run(price, rate, stock, pct, (b.active ?? cur.active) ? 1 : 0, id);
    res.json({ ok: true });
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'No encontrado' }));
  return app;
}
