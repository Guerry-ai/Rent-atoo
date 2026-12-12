import { Router } from 'express';
import { bad, wrap, limiter } from '../lib.js';
import { allow, auditor } from './auth.js';
import { moveStock } from './parts.js';
import { DRIVING_EVENTS } from '../predictive.js';
import { decodeVin, fitmentForVin } from '../oem.js';
import { evaluateReadings } from '../security.js';
import { SCOPES, createApiKey, apiKeyAuth, integrationStatus, logEvent } from '../integrations.js';

const isIso = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s));
const num = (v, lo, hi) => v == null ? null : (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);

// ---------- API pública para sistemas aliados (/api/v1) ----------
export const OPENAPI = {
  openapi: '3.0.3',
  info: { title: 'Rent-atoo API de integraciones', version: '1.0.0', description: 'Autenticación: `Authorization: Bearer rak_<prefijo>_<secreto>` (clave creada en el panel, con alcances).' },
  paths: {
    '/api/v1/telemetry': { post: { summary: 'Ingesta de telemetría (alcance telemetry)', requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['vin', 'readings'], properties: {
      vin: { type: 'string' }, readings: { type: 'array', maxItems: 500, description: 'Cada lectura admite soh (0–100) para salud de batería', items: { type: 'object', required: ['ts'], properties: { ts: { type: 'string', format: 'date-time' }, odometer: { type: 'integer' }, soc: { type: 'number', minimum: 0, maximum: 100 }, lat: { type: 'number' }, lng: { type: 'number' }, speed: { type: 'number' }, charging: { type: 'boolean' }, faults: { type: 'array', items: { type: 'string' } } } } } } } } } }, responses: { 200: { description: '{accepted, duplicates, rejected[]}' } } } },
    '/api/v1/marketplace/orders/{id}/status': { post: { summary: 'Estado de un pedido de repuestos (alcance marketplace)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { enum: ['confirmada', 'enviada', 'cancelada'] }, externalRef: { type: 'string' }, unitCost: { type: 'integer' } } } } } }, responses: { 200: { description: 'ok' } } } },
    '/api/v1/income': { post: { summary: 'Ingresos semanales del conductor desde plataformas (alcance income; requiere autorización del conductor)', requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['vin', 'entries'], properties: { vin: { type: 'string' }, entries: { type: 'array', maxItems: 60, items: { type: 'object', required: ['weekStart', 'amount'], properties: { weekStart: { type: 'string', format: 'date' }, amount: { type: 'integer' } } } } } } } } }, responses: { 201: { description: 'Guardado' }, 409: { description: 'Sin autorización del conductor' } } } },
    '/api/v1/market/register': { post: { summary: 'Registro de comprador tercero (queda pendiente de aprobación); devuelve un token mb_… una sola vez' } },
    '/api/v1/market/catalog': { get: { summary: 'Catálogo de repuestos con número OEM para un VIN (token de comprador aprobado)', parameters: [{ name: 'vin', in: 'query', required: true, schema: { type: 'string' } }] } },
    '/api/v1/market/orders': { post: { summary: 'Pedido por VIN + OEM con entrega a dirección del comprador (pago: integración pendiente)' }, get: { summary: 'Pedidos del comprador' } },
    '/api/v1/market/auctions': { get: { summary: 'Subastas abiertas de unidades recuperadas' } },
    '/api/v1/market/auctions/{id}/bids': { post: { summary: 'Pujar (incremento mínimo 1 % o $100.000)' } },
    '/api/v1/checks/callback': { post: { summary: 'Resultado asíncrono de verificación de identidad/antecedentes/SIMIT (alcance checks)', requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['checkId', 'status'], properties: { checkId: { type: 'integer' }, status: { enum: ['sin_hallazgos', 'con_hallazgos', 'error'] }, notes: { type: 'string' }, reportRef: { type: 'string' } } } } } }, responses: { 200: { description: 'ok' } } } },
  },
  'x-outbound-contracts': {
    verificacion: 'POST {CHECKS_API_URL}/verify {type, checkId, docType, docNumber, fullName} → {status: sin_hallazgos|con_hallazgos|error|pendiente, notes?, reportRef?}',
    marketplace: 'GET {MARKETPLACE_API_URL}/parts/search?q= → [{sku,name,price,currency,leadDays,supplier,stock}]; POST {MARKETPLACE_API_URL}/orders {externalRef,items:[{sku,qty}],shipTo} → {orderId,status}',
    biometria: 'POST {CHECKS_API_URL}/biometric {docNumber, fullName, selfieUrl, idFrontUrl} → {match:boolean, liveness:boolean, score?, reportRef?}',
    whatsapp: 'POST {WHATSAPP_API_URL}/{WHATSAPP_PHONE_ID}/messages (WhatsApp Business Cloud API, plantillas ra_<tipo> con un parámetro de cuerpo)',
    wompi_recurrente: 'POST {WOMPI_API_URL}/payment_sources {type:CARD, token, customer_email, acceptance_token}; POST /transactions con payment_source_id y recurrent:true (por verificar contra el ambiente real)',
    wompi: 'Webhook entrante POST /api/webhooks/wompi (checksum de eventos); consulta saliente GET {WOMPI_API_URL}/transactions?reference=',
  },
};

export function publicApi({ db, cfg }) {
  const r = Router();
  r.use(limiter(600, 60e3));
  r.get('/openapi.json', (req, res) => res.json(OPENAPI));

  r.post('/telemetry', apiKeyAuth(db, 'telemetry'), wrap((req, res) => {
    const b = req.body || {}, vin = String(b.vin || '').toUpperCase();
    const u = db.prepare('SELECT id, odometer FROM units WHERE vin=?').get(vin);
    if (!u) throw bad('VIN no registrado', 404);
    if (!Array.isArray(b.readings) || !b.readings.length || b.readings.length > 500) throw bad('readings debe tener entre 1 y 500 lecturas');
    const out = { accepted: 0, duplicates: 0, rejected: [], locationDropped: 0 }, now = Date.now();
    // La ubicación solo se almacena con autorización firmada de telemetría antirrobo del conductor (unidades sin contrato: bien de la empresa).
    const ctr = db.prepare("SELECT c.application_id FROM contracts c WHERE c.unit_id=? AND c.status IN ('activo','en_mora','opcion_compra') ORDER BY c.id DESC").get(u.id);
    const locOk = !ctr || !!db.prepare("SELECT 1 FROM consents WHERE application_id=? AND consent_id='telemetria_antirrobo'").get(ctr.application_id);
    const ins = db.prepare('INSERT OR IGNORE INTO telemetry (unit_id,ts,odometer,soc,lat,lng,speed,charging,faults,events,soh) VALUES (?,?,?,?,?,?,?,?,?,?,?)'), accepted = [];
    let newest = null, maxKm = u.odometer;
    db.exec('BEGIN');
    try {
      b.readings.forEach((x, i) => {
        const bad1 = (why) => out.rejected.push({ index: i, reason: why });
        if (!isIso(x?.ts)) return bad1('ts inválido');
        const t = Date.parse(x.ts); if (t > now + 5 * 60e3 || t < now - 30 * 864e5) return bad1('ts fuera de rango (máx. 30 días atrás)');
        const odo = x.odometer == null ? null : Number.isInteger(x.odometer) && x.odometer >= 0 && x.odometer < 5e6 ? x.odometer : undefined;
        let lat = num(x.lat, -90, 90), lng = num(x.lng, -180, 180); const soc = num(x.soc, 0, 100), sp = num(x.speed, 0, 300), soh = num(x.soh, 0, 100);
        if ([odo, soc, lat, lng, sp, soh].includes(undefined)) return bad1('valor fuera de rango');
        if (x.events != null && (!Array.isArray(x.events) || x.events.length > 20 || x.events.some((e) => !DRIVING_EVENTS.includes(e)))) return bad1(`events inválido (${DRIVING_EVENTS.join(', ')})`);
        if ((lat == null) !== (lng == null)) return bad1('lat y lng van juntos');
        if (x.faults != null && (!Array.isArray(x.faults) || x.faults.length > 20 || x.faults.some((f) => typeof f !== 'string' || f.length > 30))) return bad1('faults inválido');
        if (!locOk && lat != null) { lat = null; lng = null; out.locationDropped++; }
        const ts = new Date(t).toISOString();
        const r1 = ins.run(u.id, ts, odo, soc, lat, lng, sp, x.charging == null ? null : x.charging ? 1 : 0, x.faults?.length ? JSON.stringify(x.faults) : null, x.events?.length ? JSON.stringify(x.events) : null, soh);
        if (!r1.changes) { out.duplicates++; return; }
        out.accepted++; accepted.push({ ts, lat, lng, speed: sp }); if (odo != null) maxKm = Math.max(maxKm, odo);
        if (!newest || ts > newest.ts) newest = { ts, odo, soc, lat, lng, sp, soh, ch: x.charging == null ? null : x.charging ? 1 : 0, faults: x.faults?.length ? JSON.stringify(x.faults) : null };
      });
      if (newest) {
        const cur = db.prepare('SELECT ts FROM telemetry_last WHERE unit_id=?').get(u.id);
        if (!cur || newest.ts > cur.ts) db.prepare(`INSERT INTO telemetry_last (unit_id,ts,odometer,soc,lat,lng,speed,charging,faults,soh) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(unit_id) DO UPDATE SET ts=excluded.ts, odometer=COALESCE(excluded.odometer, odometer), soc=excluded.soc, lat=excluded.lat, lng=excluded.lng, speed=excluded.speed, charging=excluded.charging, faults=excluded.faults, soh=COALESCE(excluded.soh, soh)`)
          .run(u.id, newest.ts, newest.odo, newest.soc, newest.lat, newest.lng, newest.sp, newest.ch, newest.faults, newest.soh);
      }
      if (maxKm > u.odometer) db.prepare('UPDATE units SET odometer=? WHERE id=?').run(maxKm, u.id); // el odómetro nunca retrocede
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    if (accepted.length) evaluateReadings(db, cfg, u, accepted);
    logEvent(db, { provider: 'telemetry', direction: 'in', kind: 'lecturas', status: out.rejected.length && !out.accepted ? 'error' : 'ok', ref: vin, detail: `${out.accepted} aceptadas, ${out.duplicates} duplicadas, ${out.rejected.length} rechazadas` });
    res.json(out);
  }));

  r.post('/marketplace/orders/:id/status', apiKeyAuth(db, 'marketplace'), wrap((req, res) => {
    const b = req.body || {}, o = db.prepare('SELECT * FROM part_orders WHERE id=?').get(Number(req.params.id));
    if (!o) throw bad('Pedido no encontrado', 404);
    if (!['confirmada', 'enviada', 'cancelada'].includes(b.status)) throw bad('Estado inválido: el proveedor solo informa confirmada, enviada o cancelada (la recepción la registra el Centro de servicio)');
    if (['recibida', 'cancelada'].includes(o.status)) throw bad(`El pedido ya está ${o.status}`, 409);
    if (b.unitCost != null && (!Number.isInteger(b.unitCost) || b.unitCost < 0)) throw bad('Costo inválido');
    if (b.eta != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.eta))) throw bad('eta inválida (AAAA-MM-DD)');
    if (b.eta) db.prepare('UPDATE part_orders SET eta=? WHERE id=?').run(b.eta, o.id);
    db.prepare("UPDATE part_orders SET status=?, external_ref=COALESCE(?,external_ref), unit_cost=COALESCE(?,unit_cost), updated_at=datetime('now') WHERE id=?").run(b.status, b.externalRef ? String(b.externalRef).slice(0, 80) : null, b.unitCost ?? null, o.id);
    logEvent(db, { provider: 'marketplace', direction: 'in', kind: 'estado_pedido', ref: String(o.id), detail: b.status }); res.json({ ok: true });
  }));

  // El marketplace consulta los repuestos y números OEM compatibles con un VIN de la flota (sin datos del propietario).
  r.get('/vin/:vin/parts', apiKeyAuth(db, 'marketplace'), wrap((req, res) => {
    const dec = decodeVin(req.params.vin); if (!dec.valid) throw bad(dec.reason);
    const f = fitmentForVin(db, dec.vin); if (!f.unit) throw bad('VIN no registrado', 404);
    logEvent(db, { provider: 'marketplace', direction: 'in', kind: 'consulta_vin', ref: dec.vin, detail: `${f.coverage.withOem}/${f.coverage.total} con OEM` });
    res.json({ vin: f.vin, modelYear: dec.modelYear, checkDigit: dec.checkDigit, vehicle: { brand: f.unit.brand, model: f.unit.model }, parts: f.parts.filter((p) => p.oem).map(({ oem, alternates, sku, name, system, verified }) => ({ oem, alternates, sku, name, system, verified })) });
  }));

  r.post('/checks/callback', apiKeyAuth(db, 'checks'), wrap((req, res) => {
    const b = req.body || {};
    if (!['sin_hallazgos', 'con_hallazgos', 'error'].includes(b.status)) throw bad('Estado inválido');
    const c = db.prepare("SELECT * FROM checks WHERE id=? AND category='externa'").get(Number(b.checkId));
    if (!c) throw bad('Verificación no encontrada', 404);
    if (c.status !== 'pendiente') throw bad('La verificación ya tiene resultado', 409);
    db.prepare("UPDATE checks SET status=?,notes=?,report_ref=?,checked_by='proveedor',checked_at=datetime('now') WHERE id=?").run(b.status, b.notes ? String(b.notes).slice(0, 2000) : null, b.reportRef ? String(b.reportRef).slice(0, 100) : null, c.id);
    logEvent(db, { provider: 'verificacion', direction: 'in', kind: c.type, status: b.status, ref: String(c.id) }); res.json({ ok: true });
  }));
  return r;
}

// ---------- Administración de integraciones, pedidos al marketplace y lectura de telemetría ----------
export function integrationAdminRoutes({ db, cfg, marketplace }) {
  const r = Router(), audit = auditor(db), ADM = allow(), STAFF = allow('gerente', 'analista', 'servicio'), SV = allow('servicio');
  r.get('/integrations/status', allow('gerente'), (req, res) => res.json(integrationStatus(cfg, db)));
  r.get('/integrations/events', allow('gerente'), wrap((req, res) => res.json(db.prepare(`SELECT * FROM integration_events ${req.query.provider ? 'WHERE provider=?' : ''} ORDER BY id DESC LIMIT 200`).all(...(req.query.provider ? [String(req.query.provider)] : [])))));
  r.get('/integrations/keys', ADM, (req, res) => res.json(db.prepare('SELECT id,name,prefix,scopes,active,last_used_at,created_by,created_at FROM api_keys ORDER BY id DESC').all().map((k) => ({ ...k, scopes: JSON.parse(k.scopes) }))));
  r.post('/integrations/keys', ADM, wrap((req, res) => {
    const k = createApiKey(db, { name: req.body?.name, scopes: req.body?.scopes, createdBy: req.user.email });
    audit(req, 'api_key_crear', 'api_key', k.id, JSON.stringify(req.body.scopes)); res.status(201).json({ ...k, note: 'Guarda la clave: no se vuelve a mostrar', scopes: SCOPES });
  }));
  r.delete('/integrations/keys/:id', ADM, wrap((req, res) => {
    if (!db.prepare('UPDATE api_keys SET active=0 WHERE id=? AND active=1').run(Number(req.params.id)).changes) throw bad('Clave no encontrada', 404);
    audit(req, 'api_key_revocar', 'api_key', req.params.id); res.json({ ok: true });
  }));

  // Telemetría (la ubicación solo la ven roles de gestión; el Centro de servicio ve estado técnico)
  r.get('/telemetry/units', STAFF, (req, res) => {
    const loc = req.user.role !== 'servicio';
    if (loc) audit(req, 'telemetria_ubicacion', 'units', 'todas', 'consulta de última ubicación');
    res.json(db.prepare(`SELECT u.id unitId, u.plate, v.model, t.ts, t.odometer, t.soc, t.charging, t.faults${loc ? ', t.lat, t.lng' : ''} FROM units u JOIN vehicles v ON v.id=u.vehicle_id LEFT JOIN telemetry_last t ON t.unit_id=u.id ORDER BY u.id`).all()
      .map((x) => ({ ...x, faults: x.faults ? JSON.parse(x.faults) : [], charging: x.charging == null ? null : !!x.charging })));
  });
  r.get('/telemetry/units/:id/history', STAFF, wrap((req, res) => {
    const loc = req.user.role !== 'servicio';
    if (loc) audit(req, 'telemetria_ubicacion', 'unit', req.params.id, 'consulta de historial');
    const days = Math.min(Number(req.query.days) || 7, 90);
    res.json(db.prepare(`SELECT ts, odometer, soc, speed, charging, faults${loc ? ', lat, lng' : ''} FROM telemetry WHERE unit_id=? AND ts >= strftime('%Y-%m-%dT%H:%M:%SZ','now',?) ORDER BY ts DESC LIMIT 1000`).all(Number(req.params.id), `-${days} days`));
  }));

  // Marketplace de repuestos: búsqueda de ofertas, pedidos y recepción (suma al stock del centro).
  r.get('/marketplace/search', SV, wrap(async (req, res) => {
    if (!marketplace) throw bad('Marketplace no configurado', 503);
    if (String(req.query.q || '').trim().length < 2) throw bad('Escribe al menos 2 caracteres');
    res.json(await marketplace.search(String(req.query.q)));
  }));
  r.get('/marketplace/orders', STAFF, (req, res) => res.json(db.prepare(`SELECT o.*, p.name part, p.sku, c.name center FROM part_orders o JOIN parts p ON p.id=o.part_id JOIN service_centers c ON c.id=o.center_id ORDER BY o.id DESC LIMIT 200`).all()));
  r.post('/marketplace/orders', SV, wrap(async (req, res) => {
    const b = req.body || {}, p = db.prepare('SELECT * FROM parts WHERE id=? AND active=1').get(Number(b.partId)), c = db.prepare('SELECT * FROM service_centers WHERE id=?').get(Number(b.centerId)), qty = Number(b.qty);
    if (!p || !c) throw bad('Repuesto o centro no encontrado', 404);
    if (req.user.role === 'servicio' && req.user.center_id && req.user.center_id !== c.id) throw bad('Solo puedes pedir para tu centro', 403);
    if (!Number.isInteger(qty) || qty < 1 || qty > 1000) throw bad('Cantidad inválida');
    const id = Number(db.prepare('INSERT INTO part_orders (part_id,center_id,qty,supplier,unit_cost,note,created_by) VALUES (?,?,?,?,?,?,?)')
      .run(p.id, c.id, qty, b.supplier ? String(b.supplier).slice(0, 80) : null, Number.isInteger(b.unitCost) ? b.unitCost : p.unit_cost, String(b.note ?? '').slice(0, 300) || null, req.user.email).lastInsertRowid);
    let sent = null;
    if (marketplace) {
      try { sent = await marketplace.order({ externalRef: String(id), items: [{ sku: p.sku, qty }], shipTo: { center: c.name, city: c.city, address: c.address } });
        db.prepare("UPDATE part_orders SET external_ref=?, status=?, updated_at=datetime('now') WHERE id=?").run(sent.orderId ? String(sent.orderId).slice(0, 80) : null, ['confirmada', 'enviada'].includes(sent.status) ? sent.status : 'solicitada', id); }
      catch (e) { db.prepare("UPDATE part_orders SET status='error', note=COALESCE(note,'') || ' | ' || ? WHERE id=?").run(e.message, id); }
    }
    audit(req, 'pedido_repuesto', 'part_order', id, `${p.sku} ×${qty}`);
    res.status(201).json({ id, ...db.prepare('SELECT status, external_ref FROM part_orders WHERE id=?').get(id), marketplace: !!marketplace });
  }));
  r.post('/marketplace/orders/:id/receive', SV, wrap((req, res) => {
    const o = db.prepare('SELECT * FROM part_orders WHERE id=?').get(Number(req.params.id)); if (!o) throw bad('Pedido no encontrado', 404);
    if (req.user.role === 'servicio' && req.user.center_id && req.user.center_id !== o.center_id) throw bad('Solo recibes pedidos de tu centro', 403);
    if (['recibida', 'cancelada'].includes(o.status)) throw bad(`El pedido ya está ${o.status}`, 409);
    const qty = req.body?.qty == null ? o.qty : Number(req.body.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > o.qty) throw bad('Cantidad recibida inválida (1 a la pedida)');
    db.exec('BEGIN');
    try { if (o.delivery_mode !== 'domicilio') moveStock(db, o.part_id, o.center_id, qty, 'entrada', req.user.email, { ref: `pedido:${o.id}`, note: `Recepción pedido ${o.id}` }); // la entrega a domicilio no pasa por el stock del centro
      db.prepare("UPDATE part_orders SET status='recibida', received_at=datetime('now'), updated_at=datetime('now') WHERE id=?").run(o.id); db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(req, 'recibir_pedido', 'part_order', o.id, `×${qty}`); res.json({ ok: true });
  }));
  return r;
}
