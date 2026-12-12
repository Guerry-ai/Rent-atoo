// Servicios al conductor (SOAT, seguros, microcrédito) y Club ATOO (puntos). El microcrédito es SOLO una solicitud de contacto: la entidad aliada evalúa y otorga; esta plataforma no presta dinero.
// Los puntos premian pagos al día y mantenimientos; NO se basan en el indicador de conducción.
import { bad } from './lib.js';
import { statement } from './finance.js';

export const LEAD_KINDS = { soat: 'SOAT', seguro: 'Seguro todo riesgo', microcredito: 'Microcrédito (solicitud de contacto con entidad aliada)' };
export const REWARDS = [{ id: 'lavado', name: 'Lavado de cortesía', points: 200 }, { id: 'rev_gratis', name: 'Revisión general sin costo', points: 600 }, { id: 'desc_repuesto', name: 'Descuento del 10 % en repuestos', points: 400 }];
export function createLead(db, contract, b) {
  const kind = String(b?.kind ?? ''); if (!LEAD_KINDS[kind]) throw bad(`Servicio inválido (${Object.keys(LEAD_KINDS).join(', ')})`);
  if (b.shareData !== true) throw bad('Debes autorizar compartir tus datos de contacto con la entidad aliada para esta solicitud');
  const data = {}, u = db.prepare('SELECT plate, vin FROM units WHERE id=?').get(contract.unit_id);
  if (kind === 'microcredito') { const amt = Number(b.amount); if (!Number.isInteger(amt) || amt < 500000 || amt > 20000000) throw bad('Monto entre $500.000 y $20.000.000'); data.amount = amt; data.purpose = String(b.purpose ?? '').slice(0, 200); }
  else { data.plate = u.plate; data.vin = u.vin; data.renewalDate = /^\d{4}-\d{2}-\d{2}$/.test(String(b.renewalDate ?? '')) ? b.renewalDate : null; }
  if (db.prepare("SELECT 1 FROM service_leads WHERE contract_id=? AND kind=? AND status IN ('solicitado','contactado')").get(contract.id, kind)) throw bad('Ya tienes una solicitud abierta de este servicio', 409);
  const id = Number(db.prepare('INSERT INTO service_leads (contract_id,kind,data) VALUES (?,?,?)').run(contract.id, kind, JSON.stringify(data)).lastInsertRowid);
  return { id, kind, status: 'solicitado', disclaimer: kind === 'microcredito' ? 'Es una solicitud de contacto. La aprobación y las condiciones dependen de la entidad aliada; Rent-atoo no otorga créditos.' : null };
}
export const pointsBalance = (db, contractId) => db.prepare('SELECT COALESCE(SUM(points),0) n FROM points_ledger WHERE contract_id=?').get(contractId).n;
export function earn(db, contractId, points, reason, ref) { return db.prepare('INSERT OR IGNORE INTO points_ledger (contract_id,points,reason,ref) VALUES (?,?,?,?)').run(contractId, points, reason, ref).changes; }
export function awardPoints(db) {
  let n = 0;
  for (const p of db.prepare("SELECT id, contract_id, amount FROM payments WHERE status='aprobado'").all()) {
    if (db.prepare('SELECT 1 FROM points_ledger WHERE ref=?').get(`pago:${p.id}`)) continue;
    if (statement(db, p.contract_id).totals.overdue === 0) n += earn(db, p.contract_id, 10, 'Pago al día', `pago:${p.id}`);
  }
  for (const a of db.prepare('SELECT h.id, p.contract_id FROM handover_acts h JOIN appointments p ON p.id=h.appointment_id').all()) n += earn(db, a.contract_id, 50, 'Mantenimiento realizado', `mant:${a.id}`);
  return n;
}
export function redeem(db, contractId, rewardId) {
  const r = REWARDS.find((x) => x.id === rewardId); if (!r) throw bad('Premio inválido');
  if (pointsBalance(db, contractId) < r.points) throw bad('Puntos insuficientes', 409);
  const ref = `canje:${contractId}:${Date.now()}`; db.prepare('INSERT INTO points_ledger (contract_id,points,reason,ref) VALUES (?,?,?,?)').run(contractId, -r.points, `Canje: ${r.name}`, ref);
  return { reward: r, balance: pointsBalance(db, contractId), ref };
}
