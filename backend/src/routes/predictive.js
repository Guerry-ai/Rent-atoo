import { Router } from 'express';
import { bad, wrap } from '../lib.js';
import { allow, auditor } from './auth.js';
import { oemFor } from '../oem.js';
import { drivingScore, predictServices, kmPerDay, forecastParts, hasConsent, deliveryTarget, DRIVING_EVENTS } from '../predictive.js';

const today = () => new Date().toISOString().slice(0, 10);

// Crea el pedido en el marketplace identificando el vehículo por VIN; entrega a domicilio o en taller aliado.
export async function placeForecastOrder({ db, marketplace, user }, f) {
  const c = db.prepare('SELECT c.id, u.id uid, u.vin FROM contracts c JOIN units u ON u.id=c.unit_id WHERE c.id=?').get(f.contractId);
  if (!hasConsent(db, c.id)) throw bad('El conductor no firmó la autorización de analítica y mantenimiento predictivo', 409);
  const p = db.prepare('SELECT p.* FROM parts p JOIN part_vehicles pv ON pv.part_id=p.id JOIN units u ON u.vehicle_id=pv.vehicle_id WHERE p.id=? AND u.id=? AND p.active=1').get(f.partId, c.uid);
  if (!p) throw bad('El repuesto no es compatible con el vehículo (VIN)', 422);
  const o = oemFor(db, c.vin, p.id); if (!o) throw bad(`El repuesto ${p.sku} no tiene número OEM registrado para este vehículo (VIN ${c.vin}); cárgalo en el catálogo OEM`, 422);
  const dest = deliveryTarget(db, c.id, f.mode, f.centerId); if (!dest) throw bad('No hay centro de servicio activo para la entrega', 409);
  const ctr = dest.centerId ?? db.prepare('SELECT id FROM service_centers WHERE active=1 ORDER BY id').get()?.id;
  if (f.forecastKey && db.prepare('SELECT 1 FROM part_orders WHERE forecast_key=?').get(f.forecastKey)) throw bad('Ya existe un pedido para este pronóstico', 409);
  const id = Number(db.prepare(`INSERT INTO part_orders (part_id,center_id,qty,unit_cost,note,created_by,unit_id,vin,delivery_mode,delivery_address,delivery_contact,needed_by,forecast_key,oem) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(p.id, ctr, f.qty, p.unit_cost, f.note ?? 'Pedido predictivo (justo a tiempo)', user, c.uid, c.vin, dest.mode === 'domicilio' ? 'domicilio' : 'taller_aliado',
      dest.address, JSON.stringify(dest.contact), f.neededBy ?? null, f.forecastKey ?? null, o.oem).lastInsertRowid);
  let sent = null;
  if (marketplace) {
    try {
      sent = await marketplace.order({ externalRef: String(id), vin: c.vin, items: [{ oem: o.oem, alternates: o.alternates, sku: p.sku, qty: f.qty }], neededBy: f.neededBy ?? null,
        shipTo: { mode: dest.mode, address: dest.address, city: dest.city, contact: dest.contact, ...(dest.center ? { center: dest.center } : {}) } });
      const echoed = (sent.items || []).find((x) => x.oem);
      if (echoed && ![o.oem, ...o.alternates].includes(String(echoed.oem).toUpperCase())) throw new Error(`El marketplace confirmó otro OEM (${echoed.oem}) distinto del solicitado (${o.oem})`);
      db.prepare("UPDATE part_orders SET external_ref=?, status=?, updated_at=datetime('now') WHERE id=?").run(sent.orderId ? String(sent.orderId).slice(0, 80) : null, ['confirmada', 'enviada'].includes(sent.status) ? sent.status : 'solicitada', id);
    } catch (e) { db.prepare("UPDATE part_orders SET status='error', note=COALESCE(note,'') || ' | ' || ? WHERE id=?").run(e.message, id); }
  }
  return { id, vin: c.vin, sku: p.sku, oem: o.oem, ...db.prepare('SELECT status, external_ref FROM part_orders WHERE id=?').get(id), marketplace: !!marketplace };
}

export function predictiveRoutes(ctx) {
  const { db } = ctx, r = Router(), audit = auditor(db), VIEW = allow('gerente', 'analista', 'servicio'), MGMT = allow('gerente', 'analista'), BUY = allow('servicio', 'analista');
  const lead = () => Number(ctx.cfg.predictive?.defaultLeadDays) || 5;
  const centerScope = (req) => (req.user.role === 'servicio' && req.user.center_id ? req.user.center_id : null);

  // Flota: indicador de conducción (solo gestión: es dato personal de comportamiento) y próximos mantenimientos previstos.
  r.get('/predictive/fleet', VIEW, wrap((req, res) => {
    const showScore = req.user.role !== 'servicio';
    const rows = db.prepare("SELECT c.*, u.id uid, u.vin, u.plate, u.odometer, a.full_name FROM contracts c JOIN units u ON u.id=c.unit_id JOIN applications a ON a.id=c.application_id WHERE c.status IN ('activo','en_mora') ORDER BY c.id").all();
    res.json(rows.map((c) => {
      const ok = hasConsent(db, c.id), unit = { id: c.uid, odometer: c.odometer };
      return { contractId: c.id, plate: c.plate, vin: c.vin, holder: showScore ? c.full_name : undefined, authorized: ok, ...kmPerDay(db, unit),
        driving: showScore && ok ? drivingScore(db, c.uid) : undefined, nextServices: ok ? predictServices(db, c, unit).slice(0, 3) : [] };
    }));
    if (showScore) audit(req, 'predictivo_flota', 'units', 'todas', 'consulta de indicadores de conducción');
  }));

  r.get('/predictive/forecast', VIEW, wrap(async (req, res) => {
    const horizon = Math.min(Math.max(Number(req.query.horizon) || 30, 1), 180), mode = req.query.mode === 'domicilio' ? 'domicilio' : 'taller_aliado';
    const items = await forecastParts(db, { horizon, mode, marketplace: ctx.marketplace, defaultLead: lead(), centerFilter: centerScope(req) });
    res.json({ horizon, mode, today: today(), items, toOrder: items.filter((x) => x.shortfall > 0).length });
  }));

  r.post('/predictive/orders', BUY, wrap(async (req, res) => {
    const b = req.body || {}, qty = Number(b.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 100) throw bad('Cantidad inválida');
    if (!['domicilio', 'taller_aliado'].includes(b.mode)) throw bad('Entrega: domicilio o taller_aliado');
    if (b.neededBy && !/^\d{4}-\d{2}-\d{2}$/.test(b.neededBy)) throw bad('Fecha requerida inválida');
    if (centerScope(req) && b.mode === 'taller_aliado' && b.centerId && b.centerId !== centerScope(req)) throw bad('Solo puedes pedir para tu centro', 403);
    const out = await placeForecastOrder({ db, marketplace: ctx.marketplace, user: req.user.email }, { contractId: Number(b.contractId), partId: Number(b.partId), qty, mode: b.mode,
      centerId: b.centerId ? Number(b.centerId) : centerScope(req), neededBy: b.neededBy, forecastKey: b.forecastKey ? String(b.forecastKey).slice(0, 80) : null, note: b.note ? String(b.note).slice(0, 300) : undefined });
    audit(req, 'pedido_predictivo', 'part_order', out.id, `${out.sku} ×${qty} VIN ${out.vin} ${b.mode}`); res.status(201).json(out);
  }));

  // Reposición justo a tiempo: pide solo lo que falta y cuyo plazo de pedido ya llegó (fecha límite de pedido ≤ hoy + margen).
  r.post('/predictive/auto-orders', MGMT, wrap(async (req, res) => {
    const b = req.body || {}, horizon = Math.min(Math.max(Number(b.horizon) || 30, 1), 180), mode = b.mode === 'domicilio' ? 'domicilio' : 'taller_aliado', margin = Math.min(Math.max(Number(b.marginDays) || 0, 0), 30);
    const limit = new Date(Date.now() + margin * 864e5).toISOString().slice(0, 10);
    const all = (await forecastParts(db, { horizon, mode, marketplace: ctx.marketplace, defaultLead: lead() })).filter((x) => x.shortfall > 0 && x.orderBy <= limit);
    const due = all.filter((x) => x.orderable), skipped = all.filter((x) => !x.orderable).map((x) => ({ key: x.key, sku: x.sku, vin: x.vin, reason: 'Sin número OEM para este vehículo' }));
    if (b.dryRun) return res.json({ dryRun: true, count: due.length, items: due, skipped });
    const created = [], failed = [];
    for (const x of due) {
      try { created.push(await placeForecastOrder({ db, marketplace: ctx.marketplace, user: req.user.email }, { contractId: x.contractId, partId: x.partId, qty: x.shortfall, mode, centerId: x.delivery.centerId, neededBy: x.dueDate, forecastKey: x.key })); }
      catch (e) { failed.push({ key: x.key, error: e.message }); }
    }
    audit(req, 'pedidos_predictivos_auto', 'part_order', created.length, `${created.length} creados, ${failed.length} fallidos`); res.status(201).json({ created, failed, skipped });
  }));
  return r;
}
export { DRIVING_EVENTS };
