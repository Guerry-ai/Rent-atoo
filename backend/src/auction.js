// Reventa de unidades recuperadas/liberadas: subasta entre compradores aprobados. NO altera la opción de compra fija del conductor: no se subastan unidades con contrato vigente.
import { bad } from './lib.js';
import { unitResidual } from './risk.js';

export function createLot(db, cfg, { unitId, reservePrice, closesAt, title }, who, today) {
  const u = db.prepare('SELECT * FROM units WHERE id=?').get(Number(unitId)); if (!u) throw bad('Unidad no encontrada', 404);
  if (db.prepare("SELECT 1 FROM contracts WHERE unit_id=? AND status IN ('activo','en_mora','opcion_compra')").get(u.id)) throw bad('La unidad tiene un contrato vigente: no se puede subastar', 409);
  if (db.prepare("SELECT 1 FROM auction_lots WHERE unit_id=? AND status='abierta'").get(u.id)) throw bad('La unidad ya tiene una subasta abierta', 409);
  const res = unitResidual(db, cfg, u.id, today), reserve = reservePrice == null ? Math.round(res.value * 0.9 / 1000) * 1000 : Number(reservePrice);
  if (!Number.isInteger(reserve) || reserve < 1000000) throw bad('Precio de reserva inválido');
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(closesAt ?? '')) || Date.parse(closesAt) <= Date.now()) throw bad('closesAt debe ser una fecha futura (ISO)');
  const last = db.prepare('SELECT id FROM contracts WHERE unit_id=? ORDER BY id DESC').get(u.id);
  const id = Number(db.prepare('INSERT INTO auction_lots (unit_id,contract_id,title,reserve_price,closes_at,created_by) VALUES (?,?,?,?,?,?)').run(u.id, last?.id ?? null, String(title ?? `${u.plate} · ${u.vin}`).slice(0, 120), reserve, new Date(closesAt).toISOString(), who).lastInsertRowid);
  return { id, reservePrice: reserve, residualEstimate: res };
}
export function placeBid(db, buyer, lotId, amount, contact) {
  const lot = db.prepare('SELECT * FROM auction_lots WHERE id=?').get(Number(lotId)); if (!lot) throw bad('Lote no encontrado', 404);
  if (lot.status !== 'abierta' || Date.parse(lot.closes_at) <= Date.now()) throw bad('La subasta está cerrada', 409);
  const amt = Number(amount), top = db.prepare('SELECT MAX(amount) m FROM auction_bids WHERE lot_id=?').get(lot.id).m ?? 0, inc = Math.max(100000, Math.round(top * 0.01));
  if (!Number.isInteger(amt)) throw bad('Monto inválido');
  if (top && amt < top + inc) throw bad(`La puja debe superar ${top + inc} (incremento mínimo ${inc})`, 422);
  if (!top && amt < 1000000) throw bad('Puja mínima $1.000.000', 422);
  const id = Number(db.prepare('INSERT INTO auction_bids (lot_id,bidder,doc,contact,amount) VALUES (?,?,?,?,?)').run(lot.id, buyer.name, buyer.nit, String(contact ?? buyer.email).slice(0, 120), amt).lastInsertRowid);
  return { id, amount: amt, leading: true };
}
export function closeLots(db, now = new Date()) {
  let closed = 0;
  for (const l of db.prepare("SELECT * FROM auction_lots WHERE status='abierta' AND closes_at <= ?").all(now.toISOString())) {
    const top = db.prepare('SELECT * FROM auction_bids WHERE lot_id=? ORDER BY amount DESC, id LIMIT 1').get(l.id);
    if (top && top.amount >= l.reserve_price) db.prepare("UPDATE auction_lots SET status='adjudicada', winner_bid_id=? WHERE id=?").run(top.id, l.id);
    else db.prepare("UPDATE auction_lots SET status='desierta' WHERE id=?").run(l.id);
    closed++;
  }
  return closed;
}
export const lotView = (db, l, full = false) => { const top = db.prepare('SELECT MAX(amount) m, COUNT(*) n FROM auction_bids WHERE lot_id=?').get(l.id), u = db.prepare('SELECT plate, vin, odometer, year FROM units WHERE id=?').get(l.unit_id);
  return { id: l.id, title: l.title, status: l.status, closesAt: l.closes_at, bids: top.n, topBid: top.m ?? null, ...(full ? { reservePrice: l.reserve_price, plate: u.plate, vin: u.vin, km: u.odometer, year: u.year,
    winner: l.winner_bid_id ? db.prepare('SELECT bidder, doc, contact, amount FROM auction_bids WHERE id=?').get(l.winner_bid_id) : null } : { reserveMet: top.m != null && top.m >= l.reserve_price, km: u.odometer, year: u.year }) }; };
