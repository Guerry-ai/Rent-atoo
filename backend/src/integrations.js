// Capa de integraciones externas: bitácora, claves de API para sistemas aliados y adaptadores salientes.
// Los adaptadores (Wompi API, verificación de identidad/antecedentes/SIMIT, marketplace) definen un CONTRATO HTTP simple;
// con el proveedor real puede requerirse una adaptación fina (los contratos reales no están disponibles aquí).
import crypto from 'node:crypto';
import { bad, sha256, safeEq } from './lib.js';

export const SCOPES = ['telemetry', 'marketplace', 'checks', 'read', 'income'];

export function logEvent(db, { provider, direction, kind, status = 'ok', ref = null, detail = null }) {
  db.prepare('INSERT INTO integration_events (provider,direction,kind,status,ref,detail) VALUES (?,?,?,?,?,?)').run(provider, direction, kind, status, ref, detail ? String(detail).slice(0, 500) : null);
}

// ---- Claves de API (se muestran una sola vez; se guarda solo el hash) ----
export function createApiKey(db, { name, scopes, createdBy }) {
  if (!String(name || '').trim()) throw bad('El nombre es obligatorio');
  if (!Array.isArray(scopes) || !scopes.length || scopes.some((s) => !SCOPES.includes(s))) throw bad(`Alcances válidos: ${SCOPES.join(', ')}`);
  const prefix = crypto.randomBytes(5).toString('hex'), secret = crypto.randomBytes(24).toString('hex');
  const id = Number(db.prepare('INSERT INTO api_keys (name,prefix,key_hash,scopes,created_by) VALUES (?,?,?,?,?)').run(String(name).trim().slice(0, 80), prefix, sha256(secret), JSON.stringify(scopes), createdBy).lastInsertRowid);
  return { id, key: `rak_${prefix}_${secret}` };
}
export function apiKeyAuth(db, scope) {
  return (req, res, next) => {
    const m = /^Bearer rak_([a-f0-9]{10})_([a-f0-9]{48})$/.exec(req.get('authorization') || '');
    const k = m && db.prepare('SELECT * FROM api_keys WHERE prefix=? AND active=1').get(m[1]);
    if (!k || !safeEq(sha256(m[2]), k.key_hash)) return res.status(401).json({ error: 'Clave de API inválida' });
    if (!JSON.parse(k.scopes).includes(scope)) return res.status(403).json({ error: `La clave no tiene el alcance «${scope}»` });
    db.prepare("UPDATE api_keys SET last_used_at=datetime('now') WHERE id=?").run(k.id);
    req.apiKey = { id: k.id, name: k.name }; next();
  };
}
export const verifyHmac = (secret, raw, sig) => !!secret && !!sig && safeEq(crypto.createHmac('sha256', secret).update(raw).digest('hex'), String(sig).toLowerCase());

// ---- Cliente Wompi (consulta de transacciones por referencia) ----
const WOMPI_MAP = { APPROVED: 'aprobado', DECLINED: 'rechazado', VOIDED: 'anulado', ERROR: 'error', PENDING: 'pendiente' };
export const mapWompiStatus = (s) => WOMPI_MAP[String(s).toUpperCase()] ?? null;
export function makeWompiClient(cfg, db) {
  const w = cfg.wompi;
  if (!w.publicKey) return null;
  const post = async (pathName, body, kind, ref = null) => {
    if (!w.privateKey) throw Object.assign(new Error('Falta WOMPI_PRIVATE_KEY'), { status: 503 });
    let res;
    try { res = await fetch(`${w.apiUrl}${pathName}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${w.privateKey}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); }
    catch { logEvent(db, { provider: 'wompi', direction: 'out', kind, status: 'error', ref, detail: 'sin conexión' }); throw Object.assign(new Error('No se pudo contactar a Wompi'), { status: 502 }); }
    if (!res.ok) { logEvent(db, { provider: 'wompi', direction: 'out', kind, status: 'error', ref, detail: `HTTP ${res.status}` }); throw Object.assign(new Error(`Wompi rechazó la solicitud (HTTP ${res.status})`), { status: 502 }); }
    logEvent(db, { provider: 'wompi', direction: 'out', kind, ref }); return res.json();
  };
  return {
    async byReference(reference) {
      let res;
      try { res = await fetch(`${w.apiUrl}/transactions?reference=${encodeURIComponent(reference)}`, { headers: { authorization: `Bearer ${w.privateKey || w.publicKey}` }, signal: AbortSignal.timeout(15000) }); }
      catch { logEvent(db, { provider: 'wompi', direction: 'out', kind: 'consulta_transaccion', status: 'error', ref: reference, detail: 'sin conexión' }); throw Object.assign(new Error('No se pudo consultar Wompi'), { status: 502 }); }
      if (!res.ok) { logEvent(db, { provider: 'wompi', direction: 'out', kind: 'consulta_transaccion', status: 'error', ref: reference, detail: `HTTP ${res.status}` }); throw Object.assign(new Error('Wompi no respondió correctamente'), { status: 502 }); }
      const j = await res.json(); const list = Array.isArray(j.data) ? j.data : j.data ? [j.data] : [];
      logEvent(db, { provider: 'wompi', direction: 'out', kind: 'consulta_transaccion', ref: reference, detail: `${list.length} transacciones` });
      return list.filter((t) => t.reference === reference);
    },
    // Recaudo recurrente (contrato basado en la API de Wompi: fuentes de pago y transacciones con payment_source_id; verificar contra el ambiente real).
    // Token de aceptación de términos del comercio (se muestra al conductor antes de tokenizar la tarjeta)
    async acceptance() {
      const res = await fetch(`${w.apiUrl}/merchants/${encodeURIComponent(w.publicKey)}`, { signal: AbortSignal.timeout(10000) }).catch(() => null);
      if (!res?.ok) { logEvent(db, { provider: 'wompi', direction: 'out', kind: 'token_aceptacion', status: 'error', detail: res ? `HTTP ${res.status}` : 'sin conexión' }); return null; }
      const a = (await res.json()).data?.presigned_acceptance; return a?.acceptance_token ? { token: a.acceptance_token, permalink: a.permalink ?? null } : null;
    },
    async createSource({ cardToken, acceptanceToken, email }) {
      const j = await post('/payment_sources', { type: 'CARD', token: cardToken, customer_email: email, acceptance_token: acceptanceToken }, 'crear_fuente_pago');
      if (!j.data?.id) throw Object.assign(new Error('Wompi no devolvió la fuente de pago'), { status: 502 });
      return { id: String(j.data.id), status: j.data.status ?? null, label: j.data.public_data?.last_four ? `····${j.data.public_data.last_four}` : null };
    },
    async charge({ reference, amount, email, sourceId }) {
      const cents = amount * 100, signature = crypto.createHash('sha256').update(`${reference}${cents}${cfg.currency}${w.integritySecret}`).digest('hex');
      const j = await post('/transactions', { amount_in_cents: cents, currency: cfg.currency, customer_email: email, reference, payment_source_id: Number(sourceId) || sourceId,
        recurrent: true, signature }, 'cobro_recurrente', reference);
      return j.data;
    },
  };
}

// ---- Verificación de identidad / antecedentes / SIMIT mediante una pasarela REST ----
// Contrato esperado: POST {url}/verify {type, docType, docNumber, fullName} → {status: 'sin_hallazgos'|'con_hallazgos'|'error', notes?, reportRef?}
// Respuestas asíncronas: el proveedor llama a POST /api/v1/checks/callback (clave con alcance «checks»).
export function makeChecksProvider(cfg, db) {
  const c = cfg.checks; if (!c?.url || !c.apiKey) return null;
  return async (type, subject) => {
    try {
      const res = await fetch(`${c.url.replace(/\/$/, '')}/verify`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${c.apiKey}` }, body: JSON.stringify({ type, ...subject }), signal: AbortSignal.timeout(30000) });
      if (!res.ok) { logEvent(db, { provider: 'verificacion', direction: 'out', kind: type, status: 'error', detail: `HTTP ${res.status}` }); return { status: 'error', notes: `El proveedor respondió HTTP ${res.status}` }; }
      const j = await res.json();
      if (j.status === 'pendiente') { logEvent(db, { provider: 'verificacion', direction: 'out', kind: type, status: 'pendiente', ref: j.reportRef }); return null; }
      if (!['sin_hallazgos', 'con_hallazgos', 'error'].includes(j.status)) { logEvent(db, { provider: 'verificacion', direction: 'out', kind: type, status: 'error', detail: 'respuesta inválida' }); return { status: 'error', notes: 'Respuesta inválida del proveedor' }; }
      logEvent(db, { provider: 'verificacion', direction: 'out', kind: type, status: j.status, ref: j.reportRef });
      return { status: j.status, notes: j.notes ? String(j.notes).slice(0, 2000) : undefined, reportRef: j.reportRef ? String(j.reportRef).slice(0, 100) : undefined };
    } catch { logEvent(db, { provider: 'verificacion', direction: 'out', kind: type, status: 'error', detail: 'sin conexión' }); return { status: 'error', notes: 'No se pudo contactar al proveedor' }; }
  };
}

// ---- Marketplace de repuestos ----
// Contrato: GET {url}/parts/search?q= → [{sku,name,price,currency,leadDays,supplier,stock}] ; POST {url}/orders {externalRef,items:[{sku,qty}],shipTo} → {orderId,status}
export function makeMarketplace(cfg, db) {
  const m = cfg.marketplace; if (!m?.url || !m.apiKey) return null;
  const h = { 'content-type': 'application/json', authorization: `Bearer ${m.apiKey}` }, base = m.url.replace(/\/$/, '');
  return {
    async search(q) {
      const r = await fetch(`${base}/parts/search?q=${encodeURIComponent(q)}`, { headers: h, signal: AbortSignal.timeout(15000) }).catch(() => null);
      if (!r?.ok) { logEvent(db, { provider: 'marketplace', direction: 'out', kind: 'buscar', status: 'error', ref: q }); throw Object.assign(new Error('El marketplace no está disponible'), { status: 502 }); }
      const j = await r.json(); logEvent(db, { provider: 'marketplace', direction: 'out', kind: 'buscar', ref: q, detail: `${(j || []).length} ofertas` }); return Array.isArray(j) ? j : [];
    },
    async order(o) {
      const r = await fetch(`${base}/orders`, { method: 'POST', headers: h, body: JSON.stringify(o), signal: AbortSignal.timeout(20000) }).catch(() => null);
      if (!r?.ok) { logEvent(db, { provider: 'marketplace', direction: 'out', kind: 'pedido', status: 'error', ref: o.externalRef, detail: r ? `HTTP ${r.status}` : 'sin conexión' }); throw Object.assign(new Error('No se pudo enviar el pedido al marketplace'), { status: 502 }); }
      const j = await r.json(); logEvent(db, { provider: 'marketplace', direction: 'out', kind: 'pedido', ref: o.externalRef, detail: j.orderId }); return j;
    },
  };
}

export function integrationStatus(cfg, db) {
  const last = (p) => db.prepare('SELECT created_at, status, kind FROM integration_events WHERE provider=? ORDER BY id DESC LIMIT 1').get(p) || null;
  const errs = (p) => db.prepare("SELECT COUNT(*) n FROM integration_events WHERE provider=? AND status='error' AND created_at > datetime('now','-1 day')").get(p).n;
  return [
    { id: 'wompi', name: 'Wompi (pagos)', configured: cfg.wompi.enabled, mode: cfg.wompi.enabled ? 'real' : cfg.payments.simulate ? 'simulado' : 'sin configurar', needs: 'WOMPI_PUBLIC_KEY, WOMPI_INTEGRITY_SECRET, WOMPI_EVENTS_SECRET' },
    { id: 'docusign', name: 'DocuSign (firma)', configured: !!cfg.docusign.integrationKey && !!cfg.docusign.privateKey, mode: cfg.docusign.simulate ? 'simulado' : cfg.docusign.integrationKey ? 'real' : 'sin configurar', needs: 'DOCUSIGN_INTEGRATION_KEY, DOCUSIGN_USER_ID, DOCUSIGN_ACCOUNT_ID, DOCUSIGN_PRIVATE_KEY' },
    { id: 'verificacion', name: 'Identidad, antecedentes y SIMIT', configured: !!(cfg.checks?.url && cfg.checks.apiKey), mode: cfg.checks?.url ? 'real' : 'manual', needs: 'CHECKS_API_URL, CHECKS_API_KEY' },
    { id: 'marketplace', name: 'Marketplace de repuestos', configured: !!(cfg.marketplace?.url && cfg.marketplace.apiKey), mode: cfg.marketplace?.url ? 'real' : 'manual', needs: 'MARKETPLACE_API_URL, MARKETPLACE_API_KEY' },
    { id: 'telemetry', name: 'Telemetría de vehículos', configured: db.prepare("SELECT COUNT(*) n FROM api_keys WHERE active=1 AND scopes LIKE '%telemetry%'").get().n > 0, mode: 'entrante (API)', needs: 'clave de API con alcance «telemetry» para el gateway de telemetría' },
  ].map((p) => ({ ...p, last: last(p.id), errors24h: errs(p.id) }));
}
