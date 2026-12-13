import { Router } from 'express';
import { legalTexts, LEGAL_VERSION } from '../legal.js';
import { startSigning, finalizeSigning } from '../signing.js';
import { buildContractPdf } from '../contract-pdf.js';
import { bad, wrap, sha256, newToken, safeEq, limiter } from '../lib.js';

const APP_KINDS = ['cedula_frente', 'cedula_reverso', 'selfie_identidad', 'licencia', 'licencia_reverso', 'score_app', 'selfie_domicilio',
  'soporte_vivienda', 'parqueadero_foto', 'soporte_celular', 'otro'];
const REQUIRED_FILES = ['cedula_frente', 'cedula_reverso', 'selfie_identidad', 'licencia', 'licencia_reverso', 'score_app', 'selfie_domicilio',
  'soporte_vivienda', 'parqueadero_foto', 'soporte_celular'];
const GEO_KINDS = ['selfie_domicilio', 'parqueadero_foto'];
const REQUIRED_SECTIONS = ['personal', 'apps', 'domicilio', 'parqueadero', 'celular', 'vehiculos'];
export const CHECKS = [
  ['antecedentes_judiciales', 'externa'], ['contraloria', 'externa'], ['procuraduria', 'externa'], ['simit', 'externa'],
  ['datacredito', 'externa'], ['identidad', 'manual'], ['score_apps', 'manual'], ['domicilio', 'manual'],
  ['parqueadero', 'manual'], ['celular_referencias', 'manual'], ['otros_vehiculos', 'manual'],
];

const str = (v, n, { min = 1, max = 200, re } = {}) => {
  const s = String(v ?? '').trim();
  if (s.length < min || s.length > max || (re && !re.test(s))) throw bad(`${n} inválido`);
  return s;
};
const num = (v, n, { min = -Infinity, max = Infinity, int = false } = {}) => {
  const x = Number(v);
  if (v === '' || v == null || !Number.isFinite(x) || x < min || x > max || (int && !Number.isInteger(x))) throw bad(`${n} inválido`);
  return x;
};
const PLATE = /^[A-Z]{3}\d{2}[A-Z\d]$/;
const MOBILE = /^3\d{9}$/;
const digits = (s) => String(s ?? '').replace(/[\s()+-]/g, '').replace(/^57(?=3\d{9}$)/, '');
const norm = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();

export function validators(cfg) {
  return {
    personal(b) {
      const birthDate = str(b.birthDate, 'Fecha de nacimiento', { re: /^\d{4}-\d{2}-\d{2}$/ });
      const age = (Date.now() - new Date(birthDate)) / 31557600000;
      if (!(age >= cfg.minAge && age <= 75)) throw bad(`Edad fuera de rango (${cfg.minAge}–75)`);
      const licenseExpiry = str(b.licenseExpiry, 'Vencimiento de licencia', { re: /^\d{4}-\d{2}-\d{2}$/ });
      if (new Date(licenseExpiry) < new Date()) throw bad('La licencia de conducción está vencida');
      const phone = digits(b.phone);
      if (!MOBILE.test(phone)) throw bad('Celular inválido (10 dígitos, inicia en 3)');
      const email = str(b.email, 'Email', { max: 120, re: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ });
      if (!(b.whatsapp === true || b.whatsapp === 'true')) throw bad('Confirma que tu celular tiene WhatsApp activo (se usa para avisos y cobro)');
      return { whatsapp: true, fullName: str(b.fullName, 'Nombre', { min: 5, max: 120 }),
        docType: ['CC', 'CE', 'PPT'].includes(b.docType) ? b.docType : (() => { throw bad('Tipo de documento inválido'); })(),
        docNumber: str(b.docNumber, 'Documento', { re: /^\d{5,12}$/ }), birthDate, email, phone,
        city: str(b.city, 'Ciudad', { max: 80 }), licenseNumber: str(b.licenseNumber, 'Licencia', { max: 30 }),
        licenseCategory: str(b.licenseCategory, 'Categoría de licencia', { max: 4 }), licenseExpiry };
    },
    apps(b) {
      const list = Array.isArray(b.apps) ? b.apps : [];
      if (!list.length || list.length > 6) throw bad('Reporta al menos una plataforma');
      return { apps: list.map((a) => ({
        platform: ['uber', 'didi', 'indrive', 'cabify', 'beat', 'otra'].includes(a.platform) ? a.platform : (() => { throw bad('Plataforma inválida'); })(),
        rating: num(a.rating, 'Calificación', { min: 0, max: 5 }), trips: num(a.trips, 'Viajes', { min: 0, int: true }),
        monthsActive: num(a.monthsActive, 'Antigüedad (meses)', { min: 0, max: 600, int: true }),
        acceptance: a.acceptance === '' || a.acceptance == null ? null : num(a.acceptance, 'Aceptación %', { min: 0, max: 100 }) })) };
    },
    domicilio(b) {
      const housing = ['propietario', 'arrendatario', 'familiar'].includes(b.housing) ? b.housing : (() => { throw bad('Tipo de vivienda inválido'); })();
      const o = { address: str(b.address, 'Dirección', { min: 6 }), neighborhood: str(b.neighborhood, 'Barrio', { max: 80 }),
        city: str(b.city, 'Ciudad', { max: 80 }), housing, monthsAtAddress: num(b.monthsAtAddress, 'Tiempo en la vivienda', { min: 0, max: 900, int: true }) };
      if (housing === 'arrendatario') { o.landlordName = str(b.landlordName, 'Arrendador'); o.landlordPhone = str(digits(b.landlordPhone), 'Teléfono del arrendador', { re: MOBILE }); o.rent = num(b.rent, 'Canon', { min: 0 }); }
      return o;
    },
    parqueadero(b) {
      return { type: ['propio', 'arrendado', 'copropiedad', 'publico'].includes(b.type) ? b.type : (() => { throw bad('Tipo de parqueadero inválido'); })(),
        address: str(b.address, 'Dirección del parqueadero', { min: 6 }), sameAsHome: !!b.sameAsHome,
        lat: num(b.lat, 'Latitud', { min: -4.3, max: 13.5 }), lng: num(b.lng, 'Longitud', { min: -79.1, max: -66.8 }),
        covered: !!b.covered, secured: !!b.secured };
    },
    celular(b, app) {
      const personal = JSON.parse(app.data).personal;
      if (b.ownName !== true) throw bad('Debes declarar que la línea está a tu nombre');
      const refs = Array.isArray(b.references) ? b.references : [];
      if (refs.length < 2 || refs.length > 5) throw bad('Registra al menos 2 referencias comerciales');
      const seen = new Set(personal ? [personal.phone] : []);
      const references = refs.map((r) => {
        const phone = digits(r.phone);
        if (!MOBILE.test(phone)) throw bad('Celular de referencia inválido');
        if (seen.has(phone)) throw bad('Los celulares de las referencias deben ser distintos entre sí y del tuyo');
        seen.add(phone);
        return { name: str(r.name, 'Nombre de referencia', { max: 100 }), company: str(r.company, 'Empresa/negocio', { max: 100 }),
          relationship: str(r.relationship, 'Relación comercial', { max: 100 }), phone };
      });
      return { carrier: str(b.carrier, 'Operador', { max: 40 }), plan: ['prepago', 'pospago'].includes(b.plan) ? b.plan : (() => { throw bad('Tipo de línea inválido'); })(),
        ownName: true, references };
    },
    vehiculos(b) {
      if (typeof b.hasOtherVehicles !== 'boolean') throw bad('Indica si posees otros vehículos');
      if (!b.hasOtherVehicles) return { hasOtherVehicles: false, vehicles: [] };
      const list = Array.isArray(b.vehicles) ? b.vehicles : [];
      if (!list.length || list.length > 10) throw bad('Lista tus otros vehículos');
      return { hasOtherVehicles: true, vehicles: list.map((v) => ({
        plate: str(String(v.plate || '').toUpperCase(), 'Placa', { re: PLATE }), brand: str(v.brand, 'Marca', { max: 40 }),
        model: str(v.model, 'Modelo', { max: 40 }), year: num(v.year, 'Año', { min: 1980, max: new Date().getFullYear() + 1, int: true }),
        ownership: ['propio', 'leasing', 'familiar', 'prendado'].includes(v.ownership) ? v.ownership : (() => { throw bad('Propiedad inválida'); })() })) };
    },
  };
}

export function applicantRoutes(ctx) {
  const { db, cfg, uploader, fileUrl, removeFile, saveFile, ds } = ctx;
  const r = Router(), V = validators(cfg);
  const legal = () => legalTexts(cfg.company);

  r.get('/legal', (req, res) => res.json({ version: LEGAL_VERSION, consents: legal() }));

  r.post('/applications', limiter(20, 3600e3), wrap((req, res) => {
    const v = db.prepare('SELECT * FROM vehicles WHERE (slug=? OR id=?) AND active=1').get(String(req.body?.vehicle), Number(req.body?.vehicle) || 0);
    if (!v) throw bad('Vehículo no encontrado', 404);
    if (v.stock <= 0) throw bad('Sin unidades disponibles', 409);
    const token = newToken();
    const id = db.prepare(`INSERT INTO applications (token_hash,vehicle_id,price,annual_rate,discount_pct,down_payment,weeks,weekly_payment) VALUES (?,?,?,?,?,0,?,?)`)
      .run(sha256(token), v.id, v.price, v.purchase_ea, v.discount_pct, v.rent_weeks, v.weekly_rent).lastInsertRowid;
    res.status(201).json({ id: Number(id), token, weeklyRent: v.weekly_rent, weeks: v.rent_weeks });
  }));

  const own = wrap((req, res, next) => {
    const a = db.prepare('SELECT * FROM applications WHERE id=?').get(Number(req.params.id));
    if (!a || !safeEq(sha256(req.get('x-app-token') || ''), a.token_hash)) throw bad('Solicitud no encontrada', 404);
    req.appRow = a; next();
  });
  const editable = (req) => { if (req.appRow.status !== 'borrador') throw bad('La solicitud ya fue enviada', 409); };
  const filesOf = (id) => db.prepare("SELECT id,kind,mime,meta,created_at FROM files WHERE owner_type='application' AND owner_id=?").all(id)
    .map((f) => ({ ...f, meta: JSON.parse(f.meta) }));
  const withUrls = (list) => list.map((f) => ({ ...f, url: fileUrl(f.id) }));
  const missing = (a) => {
    const d = JSON.parse(a.data), kinds = new Set(filesOf(a.id).map((f) => f.kind));
    return { sections: REQUIRED_SECTIONS.filter((s) => !d[s]), files: REQUIRED_FILES.filter((k) => !kinds.has(k)) };
  };

  r.get('/applications/:id', own, wrap((req, res) => {
    const a = req.appRow, v = db.prepare('SELECT slug,brand,model FROM vehicles WHERE id=?').get(a.vehicle_id);
    res.json({ id: a.id, status: a.status, vehicle: v, weeks: a.weeks, weeklyRent: a.weekly_payment, commercialValue: a.price, discountPct: a.discount_pct, purchaseEa: a.annual_rate,
      data: JSON.parse(a.data), files: withUrls(filesOf(a.id)), missing: missing(a), signingAvailable: ds.available,
      signature: db.prepare('SELECT envelope_id envelopeId, status FROM signatures WHERE application_id=? ORDER BY id DESC').get(a.id) || null });
  }));

  r.put('/applications/:id/sections/:name', own, wrap((req, res) => {
    editable(req);
    const fn = V[req.params.name];
    if (!fn) throw bad('Sección desconocida', 404);
    const clean = fn(req.body || {}, req.appRow);
    const d = JSON.parse(req.appRow.data); d[req.params.name] = clean;
    if (req.params.name === 'personal')
      db.prepare('UPDATE applications SET full_name=?,doc_number=?,email=?,phone=? WHERE id=?').run(clean.fullName, clean.docNumber, clean.email, clean.phone, req.appRow.id);
    db.prepare("UPDATE applications SET data=?, updated_at=datetime('now') WHERE id=?").run(JSON.stringify(d), req.appRow.id);
    res.json({ ok: true, section: clean });
  }));

  r.post('/applications/:id/files', own, uploader.single, wrap(async (req, res) => {
    try { editable(req); } catch (e) { uploader.discard(req.file); throw e; }
    const kind = req.body.kind;
    if (!APP_KINDS.includes(kind)) { uploader.discard(req.file); throw bad('Tipo de documento inválido'); }
    const meta = {};
    if (GEO_KINDS.includes(kind)) {
      const lat = Number(req.body.lat), lng = Number(req.body.lng);
      if (!(lat >= -4.3 && lat <= 13.5 && lng >= -79.1 && lng <= -66.8)) { uploader.discard(req.file); throw bad('Ubicación requerida y dentro de Colombia'); }
      Object.assign(meta, { lat, lng, accuracy: Number(req.body.accuracy) || null });
    }
    if (kind === 'score_app') {
      meta.platform = ['uber', 'didi', 'indrive', 'cabify', 'beat', 'otra'].includes(req.body.platform) ? req.body.platform : null;
      if (!meta.platform) { uploader.discard(req.file); throw bad('Plataforma requerida'); }
    }
    if (kind === 'otro') {
      if (filesOf(req.appRow.id).filter((f) => f.kind === 'otro').length >= 10) { uploader.discard(req.file); throw bad('Máximo 10 documentos adicionales'); }
      meta.label = String(req.body.label || '').trim().slice(0, 80) || null;
    }
    const stored = await uploader.store(req.file, kind.startsWith('soporte') || kind === 'otro' ? ['image', 'pdf'] : ['image']);
    if (kind !== 'otro') for (const old of filesOf(req.appRow.id).filter((f) => f.kind === kind && (kind !== 'score_app' || f.meta.platform === meta.platform))) removeFile(old.id);
    meta.clientTime = String(req.body.capturedAt || '').slice(0, 40) || null;
    const fid = saveFile({ ownerType: 'application', ownerId: req.appRow.id, kind, stored, meta });
    res.status(201).json({ id: fid, kind, meta });
  }));

  r.delete('/applications/:id/files/:fid', own, wrap((req, res) => {
    editable(req);
    const f = filesOf(req.appRow.id).find((x) => x.id === Number(req.params.fid));
    if (!f) throw bad('Archivo no encontrado', 404);
    removeFile(f.id); res.json({ ok: true });
  }));

  // Modelo de contrato con los datos del solicitante (informativo; el contrato real se firma con DocuSign tras la aprobación).
  r.get('/applications/:id/contract-model', own, wrap(async (req, res) => {
    const a = req.appRow, d = JSON.parse(a.data), p = d.personal || {}, v = db.prepare('SELECT brand,model,slug FROM vehicles WHERE id=?').get(a.vehicle_id);
    ctx.sendPdf(res, await buildContractPdf({ company: cfg.company, model: true, vehicle: v,
      terms: { price: a.price, weeklyRent: a.weekly_payment, weeks: a.weeks, discountPct: a.discount_pct, ea: a.annual_rate },
      applicant: { fullName: p.fullName, docType: p.docType, docNumber: p.docNumber, address: d.domicilio?.address, phone: p.phone, email: p.email } }), `modelo-contrato-${v.slug}.pdf`);
  }));

  // 1) Valida que el expediente esté completo y abre la firma de autorizaciones en DocuSign.
  r.post('/applications/:id/signature', own, wrap(async (req, res) => {
    editable(req);
    const a = req.appRow, m = missing(a);
    if (m.sections.length || m.files.length) throw bad(`Falta completar: ${[...m.sections, ...m.files].join(', ')}`);
    const d = JSON.parse(a.data), apps = new Set(d.apps.apps.map((x) => x.platform));
    const shots = new Set(filesOf(a.id).filter((f) => f.kind === 'score_app').map((f) => f.meta.platform));
    for (const p of apps) if (!shots.has(p)) throw bad(`Falta la captura de calificación de ${p}`);
    const vname = db.prepare('SELECT brand,model FROM vehicles WHERE id=?').get(a.vehicle_id);
    res.json(await startSigning(ctx, { ...a, vehicle_name: `${vname.brand} ${vname.model}` }, { consents: req.body?.consents, ip: req.ip, userAgent: req.get('user-agent') }));
  }));

  // 2) Al volver de DocuSign: confirma con DocuSign que el sobre está completado y envía la solicitud.
  r.post('/applications/:id/submit', own, wrap(async (req, res) => {
    res.json(await finalizeSigning(ctx, req.appRow.id));
  }));
  return r;
}
