// Marketplace abierto a terceros (talleres, flotas): registro con aprobación, catálogo por VIN con número OEM y pedidos que se reenvían al marketplace.
// Pago del tercero: Wompi (checkout con referencia MK…, conciliado por webhook) cuando hay precio del marketplace; la facturación electrónica sigue pendiente. Sin precio/cobro en línea, los pedidos quedan con payment_status='pendiente_integracion'.
import crypto from 'node:crypto';
import { bad, sha256, safeEq } from './lib.js';
import { decodeVin, normVin } from './oem.js';

export function registerBuyer(db, b) {
  const name = String(b?.name ?? '').trim(), nit = String(b?.nit ?? '').replace(/[.\s]/g, ''), email = String(b?.email ?? '').trim();
  if (name.length < 3 || name.length > 120) throw bad('Razón social inválida');
  if (!/^\d{6,12}(-?\d)?$/.test(nit)) throw bad('NIT inválido');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Correo inválido');
  if (db.prepare('SELECT 1 FROM market_buyers WHERE nit=?').get(nit)) throw bad('El NIT ya está registrado', 409);
  const secret = crypto.randomBytes(24).toString('hex');
  const id = Number(db.prepare('INSERT INTO market_buyers (name,nit,email,phone,token_hash) VALUES (?,?,?,?,?)').run(name, nit, email, String(b.phone ?? '').slice(0, 20) || null, sha256(secret)).lastInsertRowid);
  return { id, token: `mb_${id}_${secret}`, status: 'pendiente' };
}
export const buyerAuth = (db) => (req, res, next) => {
  const m = /^Bearer mb_(\d+)_([a-f0-9]{48})$/.exec(req.get('authorization') || ''), b = m && db.prepare('SELECT * FROM market_buyers WHERE id=?').get(Number(m[1]));
  if (!b || !safeEq(sha256(m[2]), b.token_hash)) return res.status(401).json({ error: 'Credencial de comprador inválida' });
  if (b.status !== 'aprobado') return res.status(403).json({ error: `Cuenta ${b.status}: pendiente de aprobación por la empresa` });
  req.buyer = b; next();
};
// VIN → vehículo: primero la flota propia; luego patrones WMI+VDS cargados (otros vehículos que atiende el marketplace).
export function resolveVehicle(db, raw) {
  const dec = decodeVin(raw); if (!dec.valid) throw bad(dec.reason);
  const u = db.prepare('SELECT vehicle_id FROM units WHERE vin=?').get(dec.vin);
  const p = u ?? db.prepare("SELECT vehicle_id FROM vin_patterns WHERE wmi=? AND (vds='' OR ? LIKE vds || '%') ORDER BY LENGTH(vds) DESC").get(dec.wmi, dec.vds);
  if (!p) return { dec, vehicle: null };
  return { dec, vehicle: db.prepare('SELECT id, brand, model FROM vehicles WHERE id=?').get(p.vehicle_id) };
}
export function catalogForVin(db, raw) {
  const { dec, vehicle } = resolveVehicle(db, raw); if (!vehicle) return { vin: dec.vin, decoded: dec, vehicle: null, parts: [] };
  const rows = db.prepare('SELECT p.id, p.sku, p.name, p.system, p.category FROM parts p JOIN part_vehicles pv ON pv.part_id=p.id WHERE pv.vehicle_id=? AND p.active=1 ORDER BY p.system, p.name').all(vehicle.id);
  const parts = rows.map((p) => {
    const cand = db.prepare('SELECT * FROM part_oem WHERE part_id=? AND vehicle_id=?').all(p.id, vehicle.id).filter((r) => (r.year_from == null || (dec.modelYear != null && dec.modelYear >= r.year_from)) && (r.year_to == null || (dec.modelYear != null && dec.modelYear <= r.year_to)))
      .sort((a, b) => (b.year_from != null || b.year_to != null) - (a.year_from != null || a.year_to != null) || b.verified - a.verified)[0];
    return { sku: p.sku, name: p.name, system: p.system, oem: cand?.oem ?? null, alternates: cand?.alternates ? JSON.parse(cand.alternates) : [], verified: !!cand?.verified, partId: p.id };
  }).filter((p) => p.oem);
  return { vin: dec.vin, decoded: dec, vehicle, parts: parts.map(({ partId, ...x }) => x) };
}
const checkoutUrl = (cfg, reference, amount) => {
  const w = cfg.wompi, cents = amount * 100, sig = crypto.createHash('sha256').update(`${reference}${cents}${cfg.currency}${w.integritySecret}`).digest('hex');
  return `${w.checkoutUrl}?${new URLSearchParams({ 'public-key': w.publicKey, currency: cfg.currency, 'amount-in-cents': String(cents), reference, 'signature:integrity': sig, 'redirect-url': `${cfg.baseUrl}/` })}`;
};
// Envía el pedido al marketplace (inmediato si no hay cobro en línea; tras el pago aprobado si lo hay)
export async function forwardMarketOrder({ db, marketplace }, id) {
  const o = db.prepare('SELECT o.*, b.name buyer FROM market_orders o JOIN market_buyers b ON b.id=o.buyer_id WHERE o.id=?').get(id);
  if (!o || !marketplace || o.external_ref) return;
  const part = o.part_id ? db.prepare('SELECT sku FROM parts WHERE id=?').get(o.part_id) : null, ship = JSON.parse(o.ship_to);
  try {
    const sent = await marketplace.order({ externalRef: `B${id}`, vin: o.vin, items: [{ oem: o.oem, sku: part?.sku, qty: o.qty }], shipTo: { mode: 'tercero', ...ship, buyer: o.buyer } });
    db.prepare('UPDATE market_orders SET external_ref=?, status=? WHERE id=?').run(sent.orderId ? String(sent.orderId).slice(0, 80) : null, ['confirmada', 'enviada'].includes(sent.status) ? sent.status : 'solicitada', id);
  } catch { db.prepare("UPDATE market_orders SET status='error' WHERE id=?").run(id); }
}
// Pago del comprador tercero: el precio sale del marketplace; el cobro es por Wompi con referencia propia (MK…); el webhook lo concilia.
export async function placeMarketOrder(ctx, buyer, b) {
  const { db, marketplace, cfg } = ctx;
  const cat = catalogForVin(db, b?.vin); if (!cat.vehicle) throw bad('VIN no reconocido por el catálogo', 404);
  const oem = String(b.oem ?? '').trim().toUpperCase(), part = cat.parts.find((p) => p.oem.toUpperCase() === oem || p.alternates.map((a) => a.toUpperCase()).includes(oem));
  if (!part) throw bad('El número OEM no corresponde a este VIN', 422);
  const qty = Number(b.qty); if (!Number.isInteger(qty) || qty < 1 || qty > 100) throw bad('Cantidad inválida (1–100)');
  const s = b.shipTo ?? {}, ship = { address: String(s.address ?? '').trim(), city: String(s.city ?? '').trim(), contact: String(s.contact ?? '').trim(), phone: String(s.phone ?? '').trim() };
  if (ship.address.length < 6 || ship.city.length < 2 || ship.contact.length < 3 || !/^\d{7,12}$/.test(ship.phone.replace(/\D/g, ''))) throw bad('Dirección de entrega incompleta (address, city, contact, phone)');
  let total = null;
  if (marketplace && cfg.wompi.enabled) {
    const offers = await marketplace.search(part.oem).catch(() => []), best = offers.filter((x) => Number.isInteger(x.price) && x.price > 0).sort((a, c) => a.price - c.price)[0];
    if (best) total = best.price * qty;
  }
  const id = Number(db.prepare('INSERT INTO market_orders (buyer_id,vin,vehicle_id,oem,part_id,qty,ship_to,total) VALUES (?,?,?,?,?,?,?,?)').run(buyer.id, cat.vin, cat.vehicle.id, part.oem, db.prepare('SELECT id FROM parts WHERE sku=?').get(part.sku)?.id ?? null, qty, JSON.stringify(ship), total).lastInsertRowid);
  let url = null;
  if (total) {
    const ref = `MK${id}-${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
    db.prepare("UPDATE market_orders SET payment_ref=?, status='pendiente_pago', payment_status='pendiente' WHERE id=?").run(ref, id); url = checkoutUrl(cfg, ref, total);
  } else await forwardMarketOrder(ctx, id);
  return { id, ...db.prepare('SELECT vin, oem, qty, total, status, external_ref externalRef, payment_status paymentStatus, payment_ref paymentRef FROM market_orders WHERE id=?').get(id), checkoutUrl: url };
}
// Aplica una transacción de Wompi a un pedido de tercero (llamado desde el webhook cuando la referencia empieza por MK)
export async function applyMarketPayment(ctx, tx) {
  const { db, cfg } = ctx, o = db.prepare('SELECT * FROM market_orders WHERE payment_ref=?').get(String(tx.reference)); if (!o) return null;
  if (tx.amount_in_cents !== o.total * 100 || tx.currency !== cfg.currency) { db.prepare("UPDATE market_orders SET payment_status='error_monto' WHERE id=? AND payment_status<>'pagado'").run(o.id); return { mismatch: true }; }
  if (tx.status === 'APPROVED') { db.prepare("UPDATE market_orders SET payment_status='pagado', status='solicitada' WHERE id=?").run(o.id); await forwardMarketOrder(ctx, o.id); }
  else if (['DECLINED', 'VOIDED', 'ERROR'].includes(tx.status)) db.prepare("UPDATE market_orders SET payment_status='rechazado' WHERE id=? AND payment_status<>'pagado'").run(o.id);
  return { mismatch: false };
}
