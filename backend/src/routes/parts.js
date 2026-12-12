import { Router } from 'express';
import { bad, wrap } from '../lib.js';
import { allow, auditor } from './auth.js';
import { today } from '../finance.js';
import { oemFor } from '../oem.js';

const CATS = ['mantenimiento', 'garantia'];
const READ = allow('servicio', 'analista'), WRITE = allow('servicio');

// Si el usuario de servicio está asignado a un centro, solo ve y mueve el inventario de ese centro.
export const scopeCenter = (req) => (req.user.role === 'servicio' && req.user.center_id) || null;

export function stockStatus(qty, min) { return qty <= 0 ? 'agotado' : qty <= min ? 'bajo' : 'disponible'; }

// Garantía de un repuesto para un contrato: desde la fecha de inicio (entrega) por `warranty_months` o hasta `warranty_km`.
export function warrantyFor(part, contract, odometer) {
  if (!part.warranty_months) return null;
  const d = new Date(contract.start_date + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + part.warranty_months);
  const until = d.toISOString().slice(0, 10);
  return { until, km: part.warranty_km, inWarranty: today() <= until && (!part.warranty_km || odometer <= part.warranty_km) };
}

export function moveStock(db, partId, centerId, delta, reason, userEmail, { ref = null, note = null } = {}) {
  db.prepare('INSERT OR IGNORE INTO part_stock (part_id,center_id,qty) VALUES (?,?,0)').run(partId, centerId);
  const cur = db.prepare('SELECT qty FROM part_stock WHERE part_id=? AND center_id=?').get(partId, centerId).qty;
  if (cur + delta < 0) throw bad(`Stock insuficiente (disponible: ${cur})`, 409);
  db.prepare('UPDATE part_stock SET qty=qty+? WHERE part_id=? AND center_id=?').run(delta, partId, centerId);
  const uc = db.prepare('SELECT unit_cost FROM parts WHERE id=?').get(partId)?.unit_cost ?? null;
  db.prepare('INSERT INTO part_movements (part_id,center_id,delta,reason,ref,note,user_email,unit_cost) VALUES (?,?,?,?,?,?,?,?)').run(partId, centerId, delta, reason, ref, note, userEmail, uc);
}

export function partsRoutes({ db }) {
  const r = Router(), audit = auditor(db);
  const partOut = (p, req) => {
    const scope = scopeCenter(req);
    const stock = db.prepare(`SELECT s.center_id centerId, c.name center, s.qty, s.min_qty minQty, s.bin FROM part_stock s JOIN service_centers c ON c.id=s.center_id
      WHERE s.part_id=? ${scope ? 'AND s.center_id=?' : ''} ORDER BY c.name`).all(...(scope ? [p.id, scope] : [p.id])).map((s) => ({ ...s, low: s.qty <= s.minQty }));
    return { id: p.id, sku: p.sku, name: p.name, category: p.category, system: p.system, description: p.description, unitCost: p.unit_cost,
      warrantyMonths: p.warranty_months, warrantyKm: p.warranty_km, active: !!p.active,
      vehicles: db.prepare('SELECT vehicle_id FROM part_vehicles WHERE part_id=?').all(p.id).map((x) => x.vehicle_id),
      stock, totalQty: stock.reduce((s, x) => s + x.qty, 0), low: stock.some((x) => x.low) };
  };

  r.get('/parts', READ, wrap((req, res) => {
    const { vehicle, category, system, q, lowOnly } = req.query, w = [], a = [];
    if (vehicle) { w.push('p.id IN (SELECT part_id FROM part_vehicles pv JOIN vehicles v ON v.id=pv.vehicle_id WHERE v.slug=? OR v.id=?)'); a.push(String(vehicle), Number(vehicle) || 0); }
    if (category) { if (!CATS.includes(category)) throw bad('Categoría inválida'); w.push('p.category=?'); a.push(category); }
    if (system) { w.push('p.system=?'); a.push(String(system)); }
    if (q) { w.push('(p.name LIKE ? OR p.sku LIKE ?)'); a.push(`%${q}%`, `%${q}%`); }
    let list = db.prepare(`SELECT p.* FROM parts p ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY p.category, p.system, p.name`).all(...a).map((p) => partOut(p, req));
    if (lowOnly === '1') list = list.filter((p) => p.low);
    res.json(list);
  }));

  r.get('/parts/low-stock', READ, wrap((req, res) => {
    const scope = scopeCenter(req);
    res.json(db.prepare(`SELECT p.id partId, p.sku, p.name, c.id centerId, c.name center, s.qty, s.min_qty minQty FROM part_stock s JOIN parts p ON p.id=s.part_id
      JOIN service_centers c ON c.id=s.center_id WHERE s.qty<=s.min_qty AND p.active=1 ${scope ? 'AND s.center_id=?' : ''} ORDER BY s.qty, p.name`).all(...(scope ? [scope] : [])));
  }));

  const partBody = (b, cur = {}) => {
    const name = String(b.name ?? cur.name ?? '').trim(), sku = String(b.sku ?? cur.sku ?? '').trim().toUpperCase();
    const category = b.category ?? cur.category, system = String(b.system ?? cur.system ?? '').trim();
    const cost = b.unitCost ?? cur.unit_cost ?? 0, wm = b.warrantyMonths === undefined ? cur.warranty_months ?? null : b.warrantyMonths, wk = b.warrantyKm === undefined ? cur.warranty_km ?? null : b.warrantyKm;
    if (!name || !/^[A-Z0-9-]{3,40}$/.test(sku) || !CATS.includes(category) || !system) throw bad('Nombre, SKU (A-Z, 0-9, -), categoría y sistema son obligatorios');
    if (!Number.isInteger(cost) || cost < 0) throw bad('Costo inválido');
    for (const [v, n] of [[wm, 'Garantía (meses)'], [wk, 'Garantía (km)']]) if (v != null && (!Number.isInteger(v) || v < 1)) throw bad(`${n} inválida`);
    return { name, sku, category, system, description: String(b.description ?? cur.description ?? '').slice(0, 500) || null, cost, wm, wk };
  };
  const setVehicles = (id, ids) => {
    if (!Array.isArray(ids)) return;
    for (const v of ids) if (!db.prepare('SELECT 1 FROM vehicles WHERE id=?').get(Number(v))) throw bad('Vehículo no encontrado', 404);
    db.prepare('DELETE FROM part_vehicles WHERE part_id=?').run(id);
    for (const v of ids) db.prepare('INSERT OR IGNORE INTO part_vehicles (part_id,vehicle_id) VALUES (?,?)').run(id, Number(v));
  };

  r.post('/parts', WRITE, wrap((req, res) => {
    const p = partBody(req.body || {});
    if (!Array.isArray(req.body.vehicleIds) || !req.body.vehicleIds.length) throw bad('Indica los vehículos compatibles');
    try {
      const id = Number(db.prepare('INSERT INTO parts (sku,name,category,system,description,unit_cost,warranty_months,warranty_km) VALUES (?,?,?,?,?,?,?,?)').run(p.sku, p.name, p.category, p.system, p.description, p.cost, p.wm, p.wk).lastInsertRowid);
      setVehicles(id, req.body.vehicleIds); audit(req, 'crear_repuesto', 'part', id, p.sku);
      res.status(201).json({ id });
    } catch (e) { if (/UNIQUE/.test(e.message)) throw bad('El SKU ya existe', 409); throw e; }
  }));

  r.put('/parts/:id', WRITE, wrap((req, res) => {
    const id = Number(req.params.id), cur = db.prepare('SELECT * FROM parts WHERE id=?').get(id);
    if (!cur) throw bad('No encontrado', 404);
    const p = partBody(req.body || {}, cur);
    try { db.prepare('UPDATE parts SET sku=?,name=?,category=?,system=?,description=?,unit_cost=?,warranty_months=?,warranty_km=?,active=? WHERE id=?')
      .run(p.sku, p.name, p.category, p.system, p.description, p.cost, p.wm, p.wk, (req.body.active ?? !!cur.active) ? 1 : 0, id); }
    catch (e) { if (/UNIQUE/.test(e.message)) throw bad('El SKU ya existe', 409); throw e; }
    setVehicles(id, req.body.vehicleIds); audit(req, 'editar_repuesto', 'part', id);
    res.json({ ok: true });
  }));

  const centerOk = (req, centerId) => {
    const c = db.prepare('SELECT id FROM service_centers WHERE id=?').get(Number(centerId));
    if (!c) throw bad('Centro de servicio no encontrado', 404);
    const s = scopeCenter(req); if (s && s !== c.id) throw bad('Solo puedes gestionar el inventario de tu centro', 403);
    return c.id;
  };
  const move = (partId, centerId, delta, reason, req, opts) => moveStock(db, partId, centerId, delta, reason, req.user.email, opts);

  r.post('/parts/:id/stock', WRITE, wrap((req, res) => {
    const id = Number(req.params.id), b = req.body || {};
    if (!db.prepare('SELECT 1 FROM parts WHERE id=?').get(id)) throw bad('No encontrado', 404);
    const cid = centerOk(req, b.centerId), delta = Number(b.delta);
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100000) throw bad('Cantidad inválida');
    const reason = ['entrada', 'ajuste', 'baja'].includes(b.reason) ? b.reason : (() => { throw bad('Motivo: entrada, ajuste o baja'); })();
    if ((reason === 'entrada' && delta < 0) || (reason === 'baja' && delta > 0)) throw bad('El signo no corresponde al motivo');
    if (reason !== 'entrada' && String(b.note || '').trim().length < 5) throw bad('Indica la justificación (mín. 5 caracteres)');
    db.exec('BEGIN'); try { move(id, cid, delta, reason, req, { note: String(b.note || '').slice(0, 300) || null }); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(req, 'stock_' + reason, 'part', id, `centro ${cid}: ${delta}`);
    res.json({ ok: true, qty: db.prepare('SELECT qty FROM part_stock WHERE part_id=? AND center_id=?').get(id, cid).qty });
  }));

  r.post('/parts/:id/transfer', WRITE, wrap((req, res) => {
    const id = Number(req.params.id), b = req.body || {}, qty = Number(b.qty);
    if (!db.prepare('SELECT 1 FROM parts WHERE id=?').get(id)) throw bad('No encontrado', 404);
    const from = centerOk(req, b.fromCenterId), to = db.prepare('SELECT id FROM service_centers WHERE id=?').get(Number(b.toCenterId))?.id;
    if (!to) throw bad('Centro destino no encontrado', 404);
    if (from === to || !Number.isInteger(qty) || qty < 1) throw bad('Traslado inválido');
    db.exec('BEGIN');
    try { move(id, from, -qty, 'traslado_salida', req, { ref: `a:${to}` }); move(id, to, qty, 'traslado_entrada', req, { ref: `de:${from}` }); db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(req, 'traslado_repuesto', 'part', id, `${from}->${to} x${qty}`); res.json({ ok: true });
  }));

  r.put('/parts/:id/stock-settings', WRITE, wrap((req, res) => {
    const id = Number(req.params.id), b = req.body || {}, cid = centerOk(req, b.centerId), min = Number(b.minQty);
    if (!db.prepare('SELECT 1 FROM parts WHERE id=?').get(id)) throw bad('No encontrado', 404);
    if (!Number.isInteger(min) || min < 0) throw bad('Mínimo inválido');
    db.prepare('INSERT OR IGNORE INTO part_stock (part_id,center_id,qty) VALUES (?,?,0)').run(id, cid);
    db.prepare('UPDATE part_stock SET min_qty=?, bin=? WHERE part_id=? AND center_id=?').run(min, String(b.bin ?? '').slice(0, 40) || null, id, cid);
    res.json({ ok: true });
  }));

  r.get('/parts/:id/movements', READ, wrap((req, res) => {
    const scope = scopeCenter(req);
    res.json(db.prepare(`SELECT m.*, c.name center FROM part_movements m JOIN service_centers c ON c.id=m.center_id WHERE m.part_id=? ${scope ? 'AND m.center_id=?' : ''} ORDER BY m.id DESC LIMIT 200`).all(...(scope ? [Number(req.params.id), scope] : [Number(req.params.id)])));
  }));

  // Kits por servicio del plan de mantenimiento
  r.get('/maintenance-plan/parts', wrap((req, res) => res.json(db.prepare(
    `SELECT pp.plan_id planId, mp.name plan, p.id partId, p.sku, p.name part, pp.qty FROM plan_parts pp JOIN maintenance_plan mp ON mp.id=pp.plan_id JOIN parts p ON p.id=pp.part_id ORDER BY mp.interval_months, mp.id`).all())));
  r.put('/maintenance-plan/:id/parts', WRITE, wrap((req, res) => {
    const pid = Number(req.params.id), list = Array.isArray(req.body?.parts) ? req.body.parts : null;
    if (!db.prepare('SELECT 1 FROM maintenance_plan WHERE id=?').get(pid)) throw bad('Servicio del plan no encontrado', 404);
    if (!list) throw bad('Envía parts: [{partId, qty}]');
    for (const x of list) if (!db.prepare('SELECT 1 FROM parts WHERE id=?').get(Number(x.partId)) || !Number.isInteger(x.qty) || x.qty < 1) throw bad('Repuesto o cantidad inválidos');
    db.exec('BEGIN'); try { db.prepare('DELETE FROM plan_parts WHERE plan_id=?').run(pid); for (const x of list) db.prepare('INSERT INTO plan_parts (plan_id,part_id,qty) VALUES (?,?,?)').run(pid, Number(x.partId), x.qty); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(req, 'kit_plan', 'plan', pid); res.json({ ok: true });
  }));

  return r;
}

// Vista del conductor: repuestos compatibles con SU vehículo, garantía propia y disponibilidad por centro (sin costos ni cantidades).
export function portalPartsRoutes({ db }) {
  const r = Router();
  r.get('/parts', wrap((req, res) => {
    const c = db.prepare('SELECT c.start_date, u.vehicle_id, u.odometer, u.vin FROM contracts c JOIN units u ON u.id=c.unit_id WHERE c.id=?').get(req.contract.id);
    const centers = db.prepare('SELECT id,name,city FROM service_centers WHERE active=1 ORDER BY name').all();
    const parts = db.prepare('SELECT p.* FROM parts p JOIN part_vehicles pv ON pv.part_id=p.id WHERE pv.vehicle_id=? AND p.active=1 ORDER BY p.category, p.system, p.name').all(c.vehicle_id);
    const stock = new Map(db.prepare('SELECT part_id,center_id,qty,min_qty FROM part_stock').all().map((s) => [`${s.part_id}:${s.center_id}`, s]));
    const plans = db.prepare('SELECT pp.part_id, mp.name FROM plan_parts pp JOIN maintenance_plan mp ON mp.id=pp.plan_id').all();
    res.json({ odometer: c.odometer, parts: parts.map((p) => ({
      sku: p.sku, oem: oemFor(db, c.vin, p.id)?.oem ?? null, name: p.name, category: p.category, system: p.system, description: p.description,
      warranty: warrantyFor(p, c, c.odometer), planServices: plans.filter((x) => x.part_id === p.id).map((x) => x.name),
      availability: centers.map((ce) => { const s = stock.get(`${p.id}:${ce.id}`); return { center: ce.name, city: ce.city, status: s ? stockStatus(s.qty, s.min_qty) : 'sin_registro' }; }) })) });
  }));
  return r;
}
