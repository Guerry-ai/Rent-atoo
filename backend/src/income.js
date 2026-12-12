// Ingresos semanales del conductor: declarados por el conductor o reportados por plataformas aliadas (con su autorización). Alimentan la detección de caídas y la capacidad de pago.
import { bad } from './lib.js';
export const INCOME_CONSENT = 'ingresos_plataformas';
const mondayOf = (d) => { const t = new Date(d + 'T00:00:00Z'); if (Number.isNaN(t.getTime())) throw bad('Fecha inválida (AAAA-MM-DD)'); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
export const hasIncomeConsent = (db, contractId) => !!db.prepare('SELECT 1 FROM consents co JOIN contracts c ON c.application_id=co.application_id WHERE c.id=? AND co.consent_id=?').get(contractId, INCOME_CONSENT);
export function grantIncomeConsent(db, contract, ip) {
  if (hasIncomeConsent(db, contract.id)) return;
  const a = db.prepare('SELECT full_name FROM applications WHERE id=?').get(contract.application_id);
  db.prepare('INSERT INTO consents (application_id,consent_id,text_version,text_sha256,signature_name,ip) VALUES (?,?,?,?,?,?)').run(contract.application_id, INCOME_CONSENT, 'ingresos-v1',
    'autorizacion-ingresos-plataformas-v1', a.full_name, ip ?? null);
}
export function addIncome(db, contractId, entries, source) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 60) throw bad('entries debe tener entre 1 y 60 semanas');
  let n = 0;
  for (const e of entries) {
    const amount = Number(e?.amount); if (!Number.isInteger(amount) || amount < 0 || amount > 50e6) throw bad('Monto semanal inválido (pesos enteros, máx. $50.000.000)');
    const w = mondayOf(String(e.weekStart ?? '')); if (w > new Date().toISOString().slice(0, 10)) throw bad('La semana no puede ser futura');
    db.prepare('INSERT INTO driver_income (contract_id,week_start,amount,source) VALUES (?,?,?,?) ON CONFLICT(contract_id,week_start,source) DO UPDATE SET amount=excluded.amount').run(contractId, w, amount, source); n++;
  }
  return n;
}
export function incomeSummary(db, contractId, today = new Date().toISOString().slice(0, 10)) {
  const c = db.prepare('SELECT weekly_payment w FROM contracts WHERE id=?').get(contractId);
  // por semana se toma el mayor valor entre fuentes (evita duplicar conductor + plataforma)
  const weeks = db.prepare('SELECT week_start, MAX(amount) amount FROM driver_income WHERE contract_id=? GROUP BY week_start ORDER BY week_start DESC LIMIT 16').all(contractId);
  const avg = (a) => (a.length ? Math.round(a.reduce((s, x) => s + x.amount, 0) / a.length) : null);
  const last4 = weeks.slice(0, 4), prev = weeks.slice(4, 12), a4 = avg(last4), ap = avg(prev);
  const drop = a4 != null && ap != null && prev.length >= 3 && last4.length >= 3 ? a4 < ap * 0.7 : false;
  return { weeks: weeks.reverse(), avgLast4: a4, avgPrevious: ap, dropDetected: drop, dropPct: drop ? +(1 - a4 / ap).toFixed(3) : null, affordability: a4 ? +(c.w / a4).toFixed(3) : null,
    note: 'Referencial: se compara el promedio de las últimas 4 semanas con las 8 anteriores; una caída >30 % activa el seguimiento' };
}
