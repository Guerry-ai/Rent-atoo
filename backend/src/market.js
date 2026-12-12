// Marketplace abierto a terceros (talleres, flotas): registro con aprobación, catálogo por VIN con número OEM y pedidos que se reenvían al marketplace.
// El pago del comprador tercero (pasarela/facturación) está PENDIENTE de integrar: los pedidos quedan con payment_status='pendiente_integracion'.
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
export async function placeMarketOrder({ db, marketplace }, buyer, b) {
  const cat = catalogForVin(db, b?.vin); if (!cat.vehicle) throw bad('VIN no reconocido por el catálogo', 404);
  const oem = String(b.oem ?? '').trim().toUpperCase(), part = cat.parts.find((p) => p.oem.toUpperCase() === oem || p.alternates.map((a) => a.toUpperCase()).includes(oem));
  if (!part) throw bad('El número OEM no corresponde a este VIN', 422);
  const qty = Number(b.qty); if (!Number.isInteger(qty) || qty < 1 || qty > 100) throw bad('Cantidad inválida (1–100)');
  const s = b.shipTo ?? {}, ship = { address: String(s.address ?? '').trim(), city: String(s.city ?? '').trim(), contact: String(s.contact ?? '').trim(), phone: String(s.phone ?? '').trim() };
  if (ship.address.length < 6 || ship.city.length < 2 || ship.contact.length < 3 || !/^\d{7,12}$/.test(ship.phone.replace(/\D/g, ''))) throw bad('Dirección de entrega incompleta (address, city, contact, phone)');
  const id = Number(db.prepare('INSERT INTO market_orders (buyer_id,vin,vehicle_id,oem,part_id,qty,ship_to) VALUES (?,?,?,?,?,?,?)').run(buyer.id, cat.vin, cat.vehicle.id, part.oem, db.prepare('SELECT id FROM parts WHERE sku=?').get(part.sku)?.id ?? null, qty, JSON.stringify(ship)).lastInsertRowid);
  if (marketplace) {
    try {
      const sent = await marketplace.order({ externalRef: `B${id}`, vin: cat.vin, items: [{ oem: part.oem, alternates: part.alternates, sku: part.sku, qty }], shipTo: { mode: 'tercero', ...ship, buyer: buyer.name } });
      db.prepare('UPDATE market_orders SET external_ref=?, status=? WHERE id=?').run(sent.orderId ? String(sent.orderId).slice(0, 80) : null, ['confirmada', 'enviada'].includes(sent.status) ? sent.status : 'solicitada', id);
    } catch (e) { db.prepare("UPDATE market_orders SET status='error' WHERE id=?").run(id); }
  }
  return { id, ...db.prepare('SELECT vin, oem, qty, status, external_ref externalRef, payment_status paymentStatus FROM market_orders WHERE id=?').get(id) };
}
