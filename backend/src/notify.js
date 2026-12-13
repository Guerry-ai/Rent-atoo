// Notificaciones al conductor (WhatsApp Business Cloud API y push). Cola persistida + reglas + despachador.
// Cobranza (Ley 2300 de 2023, referencial: validar con jurídico): lunes–viernes 7:00–19:00, sábados 8:00–15:00, nunca domingos ni festivos;
// como máximo 1 contacto de cobranza por semana por canal. WhatsApp requiere consentimiento (opt-in) y plantillas aprobadas por Meta (pendiente).
import { logEvent } from './integrations.js';
import { statement } from './finance.js';
import { portfolio } from './collections.js';

const TZ_OFFSET_H = -5; // Colombia (sin horario de verano)
export const localParts = (d) => { const t = new Date(d.getTime() + TZ_OFFSET_H * 3600e3); return { date: t.toISOString().slice(0, 10), dow: t.getUTCDay(), hour: t.getUTCHours() + t.getUTCMinutes() / 60 }; };

function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30,
    i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, mo - 1, da));
}
const iso = (d) => d.toISOString().slice(0, 10);
const addD = (d, n) => new Date(d.getTime() + n * 864e5);
const toMonday = (d) => { const w = d.getUTCDay(); return w === 1 ? d : addD(d, (8 - w) % 7); };
const holidayCache = new Map();
export function holidays(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const D = (m, d) => new Date(Date.UTC(y, m - 1, d)), e = easter(y), s = new Set();
  for (const [m, d] of [[1, 1], [5, 1], [7, 20], [8, 7], [12, 8], [12, 25]]) s.add(iso(D(m, d)));
  for (const [m, d] of [[1, 6], [3, 19], [6, 29], [8, 15], [10, 12], [11, 1], [11, 11]]) s.add(iso(toMonday(D(m, d))));
  s.add(iso(addD(e, -3))); s.add(iso(addD(e, -2)));
  for (const n of [39, 60, 68]) s.add(iso(toMonday(addD(e, n))));
  holidayCache.set(y, s); return s;
}
export function contactAllowed(category, now = new Date()) {
  const { date, dow, hour } = localParts(now);
  if (category !== 'cobranza') return hour >= 7 && hour < 20;
  if (dow === 0 || holidays(Number(date.slice(0, 4))).has(date)) return false;
  return dow === 6 ? hour >= 8 && hour < 15 : hour >= 7 && hour < 19;
}
export const toE164 = (p) => { const d = String(p || '').replace(/\D/g, ''); return /^3\d{9}$/.test(d) ? '57' + d : /^573\d{9}$/.test(d) ? d : null; };

// ---- Adaptadores ----
export function makeWhatsapp(cfg, db) {
  const w = cfg.whatsapp; if (!w?.token || !w.phoneId) return null;
  return async ({ to, kind, text }) => {
    const res = await fetch(`${w.apiUrl.replace(/\/$/, '')}/${w.phoneId}/messages`, { method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${w.token}` },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template: { name: `ra_${kind}`, language: { code: 'es' }, components: [{ type: 'body', parameters: [{ type: 'text', text }] }] } }) }).catch(() => null);
    if (!res) { logEvent(db, { provider: 'whatsapp', direction: 'out', kind, status: 'error', detail: 'sin conexión' }); throw new Error('sin conexión'); }
    if (!res.ok) { logEvent(db, { provider: 'whatsapp', direction: 'out', kind, status: 'error', detail: `HTTP ${res.status}` }); throw new Error(`WhatsApp HTTP ${res.status}`); }
    const j = await res.json().catch(() => ({})); logEvent(db, { provider: 'whatsapp', direction: 'out', kind, ref: j.messages?.[0]?.id }); return { id: j.messages?.[0]?.id ?? null };
  };
}
export function makeEmail(cfg, db) {
  const e = cfg.email; if (!e?.url || !e.apiKey) return null;
  return async ({ to, subject, text }) => {
    const res = await fetch(e.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${e.apiKey}` }, signal: AbortSignal.timeout(15000), body: JSON.stringify({ from: e.from, to, subject, text }) }).catch(() => null);
    if (!res?.ok) { logEvent(db, { provider: 'email', direction: 'out', kind: 'envio', status: 'error', detail: res ? `HTTP ${res.status}` : 'sin conexión' }); throw new Error('correo no enviado'); }
    logEvent(db, { provider: 'email', direction: 'out', kind: 'envio' }); return { id: null };
  };
}
export const hasCollectionConsent = (db, contractId) => !!db.prepare("SELECT 1 FROM consents co JOIN contracts c ON c.application_id=co.application_id WHERE c.id=? AND co.consent_id='cobranza_digital'").get(contractId);
export function makePush(cfg, db) {
  const p = cfg.push; if (!p?.enabled) return null;
  return async ({ tokens, title, text }) => {
    const res = await fetch(p.apiUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15000), body: JSON.stringify(tokens.map((to) => ({ to, title, body: text, sound: 'default' }))) }).catch(() => null);
    if (!res?.ok) { logEvent(db, { provider: 'push', direction: 'out', kind: 'envio', status: 'error', detail: res ? `HTTP ${res.status}` : 'sin conexión' }); throw new Error('push no enviado'); }
    logEvent(db, { provider: 'push', direction: 'out', kind: 'envio', detail: `${tokens.length} dispositivos` }); return { id: null };
  };
}

// ---- Preferencias ----
export const getPrefs = (db, contractId) => {
  const p = db.prepare('SELECT * FROM contact_prefs WHERE contract_id=?').get(contractId);
  return { whatsapp: !!p?.whatsapp, push: !!p?.push, tokens: db.prepare('SELECT COUNT(*) n FROM push_tokens WHERE contract_id=?').get(contractId).n };
};
export function setPrefs(db, contractId, { whatsapp, push }) {
  const cur = db.prepare('SELECT * FROM contact_prefs WHERE contract_id=?').get(contractId);
  const w = whatsapp == null ? !!cur?.whatsapp : !!whatsapp, pu = push == null ? !!cur?.push : !!push;
  db.prepare(`INSERT INTO contact_prefs (contract_id,whatsapp,push,whatsapp_opt_at,whatsapp_opt_out_at) VALUES (?,?,?,?,?)
    ON CONFLICT(contract_id) DO UPDATE SET whatsapp=excluded.whatsapp, push=excluded.push, whatsapp_opt_at=COALESCE(excluded.whatsapp_opt_at, whatsapp_opt_at),
    whatsapp_opt_out_at=excluded.whatsapp_opt_out_at, updated_at=datetime('now')`)
    .run(contractId, +w, +pu, w && !cur?.whatsapp ? new Date().toISOString() : null, !w && cur?.whatsapp ? new Date().toISOString() : null);
  if (!w) db.prepare("UPDATE notifications SET status='omitida', error='opt-out' WHERE contract_id=? AND channel='whatsapp' AND status='cola'").run(contractId);
  return getPrefs(db, contractId);
}

// ---- Cola ----
const fmt = (n) => '$' + Number(n).toLocaleString('es-CO');
export function enqueue(db, contractId, kind, category, body, dedupe) {
  const prefs = getPrefs(db, contractId), channels = [];
  // Cobranza: el consentimiento firmado en la solicitud autoriza WhatsApp y correo sin necesidad de opt-in adicional
  if (category === 'cobranza' && hasCollectionConsent(db, contractId)) channels.push('whatsapp', 'email');
  else if (prefs.whatsapp) channels.push('whatsapp');
  if (prefs.push && prefs.tokens) channels.push('push');
  let n = 0;
  for (const ch of channels) n += db.prepare('INSERT OR IGNORE INTO notifications (contract_id,channel,kind,category,body,dedupe_key) VALUES (?,?,?,?,?,?)').run(contractId, ch, kind, category, body, `${dedupe}:${ch}`).changes;
  return n;
}
const week = (date) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7)); const y = new Date(Date.UTC(d.getUTCFullYear(), 0, 1)); return `${d.getUTCFullYear()}-W${Math.ceil(((d - y) / 864e5 + 1) / 7)}`; };

export function generate(db, now = new Date()) {
  const t = localParts(now).date, out = { cuota_proxima: 0, cita_24h: 0, repuesto_en_camino: 0, pago_aprobado: 0, mora: 0, riesgo_alto: 0 };
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  for (const c of db.prepare("SELECT id FROM contracts WHERE status IN ('activo','en_mora')").all()) {
    const st = statement(db, c.id);
    if (!st.totals.overdue && st.next && days(t, st.next.date) >= 0 && days(t, st.next.date) <= 2)
      out.cuota_proxima += enqueue(db, c.id, 'cuota_proxima', 'servicio', `Tu cuota de ${fmt(st.next.amount)} vence el ${st.next.date}. Págala desde la app con PSE, tarjeta o Nequi.`, `cuota:${c.id}:${st.next.date}`);
  }
  const to = new Date(now.getTime() + 24 * 3600e3).toISOString();
  for (const a of db.prepare("SELECT a.id, a.contract_id, a.scheduled_at, s.name center, s.address FROM appointments a JOIN service_centers s ON s.id=a.center_id WHERE a.status='programada' AND a.scheduled_at > ? AND a.scheduled_at <= ?").all(now.toISOString(), to))
    out.cita_24h += enqueue(db, a.contract_id, 'cita_24h', 'servicio', `Recordatorio: tienes cita de mantenimiento mañana (${a.scheduled_at.slice(0, 16).replace('T', ' ')}) en ${a.center}, ${a.address}.`, `cita:${a.id}`);
  for (const o of db.prepare("SELECT o.id, o.eta, o.delivery_mode, k.id cid FROM part_orders o JOIN contracts k ON k.unit_id=o.unit_id WHERE o.status='enviada' AND o.unit_id IS NOT NULL AND k.status IN ('activo','en_mora')").all())
    out.repuesto_en_camino += enqueue(db, o.cid, 'repuesto_en_camino', 'servicio', `Tu repuesto está en camino${o.eta ? ` (llegada estimada ${o.eta})` : ''}; entrega en ${o.delivery_mode === 'domicilio' ? 'tu domicilio' : 'el taller aliado'}.`, `repuesto:${o.id}`);
  for (const p of db.prepare("SELECT id, contract_id, amount, reference FROM payments WHERE status='aprobado' AND updated_at >= datetime(?, '-1 day')").all(now.toISOString().replace('T', ' ').slice(0, 19)))
    out.pago_aprobado += enqueue(db, p.contract_id, 'pago_aprobado', 'servicio', `Recibimos tu pago de ${fmt(p.amount)} (ref. ${p.reference}). ¡Gracias!`, `pago:${p.id}`);
  // Mora: solo mensajes automáticos en etapas tempranas; las etapas avanzadas las gestiona una persona (cobranza/jurídico).
  for (const r of portfolio(db, t).rows.filter((x) => ['preventivo', 'temprana', 'avanzada'].includes(x.stage)))
    out.mora += enqueue(db, r.contractId, 'mora', 'cobranza', r.stage === 'preventivo'
      ? `Hola, tienes un saldo vencido de ${fmt(r.overdue)}. Puedes ponerte al día desde la app. Si ya pagaste, ignora este mensaje.`
      : `Tu contrato registra ${fmt(r.overdue)} vencidos (${r.overdueDays} días). Comunícate con nosotros para acordar un plan de pagos antes de que se afecte tu contrato.`, `mora:${r.contractId}:${week(t)}`);
  for (const r of db.prepare("SELECT l.contract_id, l.prob FROM risk_last l JOIN contracts c ON c.id=l.contract_id WHERE l.band='alto' AND c.status='activo'").all())
    if (!statement(db, r.contract_id).totals.overdue) out.riesgo_alto += enqueue(db, r.contract_id, 'riesgo_alto', 'cobranza', 'Recordatorio amable: revisa tu próxima cuota y, si prevés alguna dificultad, escríbenos para buscar una alternativa a tiempo.', `riesgo:${r.contract_id}:${week(t)}`);
  return out;
}

export async function dispatch(ctx, now = new Date(), limit = 200) {
  const { db } = ctx, out = { sent: 0, deferred: 0, skipped: 0, errors: 0, unconfigured: 0 };
  const wa = ctx.whatsapp, push = ctx.push, nowStr = now.toISOString().replace('T', ' ').slice(0, 19), weekAgo = new Date(now.getTime() - 7 * 864e5).toISOString().replace('T', ' ').slice(0, 19);
  for (const n of db.prepare("SELECT * FROM notifications WHERE status='cola' ORDER BY id LIMIT ?").all(limit)) {
    const prefs = getPrefs(db, n.contract_id), mark = (s, e = null, ext = null) => db.prepare("UPDATE notifications SET status=?, error=?, external_id=?, sent_at=CASE WHEN ?='enviada' THEN ? END WHERE id=?").run(s, e, ext, s, nowStr, n.id);
    const byConsent = n.category === 'cobranza' && ['whatsapp', 'email'].includes(n.channel) && hasCollectionConsent(db, n.contract_id);
    if (!byConsent && ((n.channel === 'whatsapp' && !prefs.whatsapp) || (n.channel === 'push' && !prefs.push) || n.channel === 'email')) { mark('omitida', 'sin consentimiento'); out.skipped++; continue; }
    if (!contactAllowed(n.category, now)) { out.deferred++; continue; }
    if (n.category === 'cobranza' && db.prepare("SELECT 1 FROM notifications WHERE contract_id=? AND channel=? AND category='cobranza' AND status='enviada' AND sent_at > ?").get(n.contract_id, n.channel, weekAgo)) { out.deferred++; continue; }
    const adapter = n.channel === 'whatsapp' ? wa : n.channel === 'email' ? ctx.email : push; if (!adapter) { out.unconfigured++; continue; }
    try {
      let r;
      if (n.channel === 'whatsapp') { const ph = toE164(db.prepare('SELECT a.phone FROM contracts c JOIN applications a ON a.id=c.application_id WHERE c.id=?').get(n.contract_id)?.phone); if (!ph) { mark('error', 'teléfono inválido'); out.errors++; continue; } r = await adapter({ to: ph, kind: n.kind, text: n.body }); }
      else if (n.channel === 'email') { const em = db.prepare('SELECT a.email FROM contracts c JOIN applications a ON a.id=c.application_id WHERE c.id=?').get(n.contract_id)?.email; if (!em) { mark('error', 'correo inválido'); out.errors++; continue; } r = await adapter({ to: em, subject: 'Rent-atoo: información de tu contrato', text: n.body }); }
      else r = await adapter({ tokens: db.prepare('SELECT token FROM push_tokens WHERE contract_id=?').all(n.contract_id).map((x) => x.token), title: 'Rent-atoo', text: n.body });
      mark('enviada', null, r.id); out.sent++;
    } catch (e) { mark('error', e.message.slice(0, 200)); out.errors++; }
  }
  return out;
}
