// Números OEM por vehículo: el VIN identifica el modelo y el año (posición 10), y de ahí se resuelve el número OEM de cada repuesto.
// Los OEM NO se inventan: se cargan desde el catálogo del fabricante (Dongfeng/Aeolus) o del mayorista (alta manual o CSV).
import { parseCsv } from './reconciliation.js';

const YEAR_CODES = 'ABCDEFGHJKLMNPRSTVWXY123456789'; // año modelo 2010–2039 (posición 10; ISO 3779)
const TRANSLIT = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

export const normVin = (v) => String(v ?? '').trim().toUpperCase();

export function decodeVin(raw) {
  const vin = normVin(raw);
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) return { vin, valid: false, reason: 'El VIN debe tener 17 caracteres alfanuméricos (sin I, O ni Q)' };
  const sum = [...vin].reduce((s, ch, i) => s + (/\d/.test(ch) ? Number(ch) : TRANSLIT[ch]) * WEIGHTS[i], 0), exp = sum % 11 === 10 ? 'X' : String(sum % 11);
  const yi = YEAR_CODES.indexOf(vin[9]);
  // El dígito de control es obligatorio en Norteamérica; en otros mercados puede no cumplirse: se informa, no se bloquea.
  return { vin, valid: true, wmi: vin.slice(0, 3), vds: vin.slice(3, 9), vis: vin.slice(9), modelYear: yi >= 0 ? 2010 + yi : null, checkDigit: vin[8] === exp ? 'ok' : 'no_coincide' };
}

// Resuelve el OEM de un repuesto para un VIN: la fila específica del año modelo gana sobre la genérica del modelo.
export function oemFor(db, vin, partId) {
  const u = db.prepare('SELECT id, vehicle_id FROM units WHERE vin=?').get(normVin(vin)); if (!u) return null;
  const year = decodeVin(vin).modelYear;
  const rows = db.prepare('SELECT * FROM part_oem WHERE part_id=? AND vehicle_id=?').all(partId, u.vehicle_id)
    .filter((r) => (r.year_from == null || (year != null && year >= r.year_from)) && (r.year_to == null || (year != null && year <= r.year_to)))
    .sort((a, b) => (b.year_from != null || b.year_to != null) - (a.year_from != null || a.year_to != null) || b.verified - a.verified);
  const r = rows[0]; return r ? { id: r.id, oem: r.oem, brand: r.brand, alternates: r.alternates ? JSON.parse(r.alternates) : [], verified: !!r.verified, source: r.source } : null;
}

export function fitmentForVin(db, raw) {
  const dec = decodeVin(raw), unit = dec.valid ? db.prepare('SELECT u.id, u.plate, u.vehicle_id, v.brand, v.model FROM units u JOIN vehicles v ON v.id=u.vehicle_id WHERE u.vin=?').get(dec.vin) : null;
  if (!unit) return { vin: dec.vin, decoded: dec, unit: null, parts: [] };
  const parts = db.prepare('SELECT p.* FROM parts p JOIN part_vehicles pv ON pv.part_id=p.id WHERE pv.vehicle_id=? AND p.active=1 ORDER BY p.category, p.system, p.name').all(unit.vehicle_id)
    .map((p) => { const o = oemFor(db, dec.vin, p.id); return { partId: p.id, sku: p.sku, name: p.name, system: p.system, category: p.category, oem: o?.oem ?? null, brand: o?.brand ?? null, alternates: o?.alternates ?? [], verified: o?.verified ?? false }; });
  return { vin: dec.vin, decoded: dec, unit: { plate: unit.plate, brand: unit.brand, model: unit.model }, parts, coverage: { total: parts.length, withOem: parts.filter((p) => p.oem).length, verified: parts.filter((p) => p.verified).length } };
}

export function upsertOem(db, { partId, vehicleId, oem, brand = null, alternates = [], yearFrom = null, yearTo = null, verified = false, source = 'manual' }) {
  const code = String(oem ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9 ./_-]{3,39}$/.test(code)) throw Object.assign(new Error('Número OEM inválido (4–40 caracteres: letras, números y - . / _)'), { status: 400 });
  if (!db.prepare('SELECT 1 FROM parts WHERE id=?').get(partId)) throw Object.assign(new Error('Repuesto no encontrado'), { status: 404 });
  if (!db.prepare('SELECT 1 FROM vehicles WHERE id=?').get(vehicleId)) throw Object.assign(new Error('Vehículo no encontrado'), { status: 404 });
  for (const y of [yearFrom, yearTo]) if (y != null && !(Number.isInteger(y) && y >= 2010 && y <= 2039)) throw Object.assign(new Error('Año modelo inválido (2010–2039)'), { status: 400 });
  if (yearFrom != null && yearTo != null && yearFrom > yearTo) throw Object.assign(new Error('yearFrom no puede ser mayor que yearTo'), { status: 400 });
  const alts = [...new Set((alternates || []).map((a) => String(a).trim().toUpperCase()).filter(Boolean))].slice(0, 20);
  const ex = db.prepare('SELECT id FROM part_oem WHERE part_id=? AND vehicle_id=? AND COALESCE(year_from,0)=COALESCE(?,0) AND COALESCE(year_to,0)=COALESCE(?,0)').get(partId, vehicleId, yearFrom, yearTo);
  if (ex) { db.prepare("UPDATE part_oem SET oem=?, brand=?, alternates=?, verified=?, source=?, updated_at=datetime('now') WHERE id=?").run(code, brand, alts.length ? JSON.stringify(alts) : null, verified ? 1 : 0, source, ex.id); return { id: ex.id, created: false }; }
  const id = Number(db.prepare('INSERT INTO part_oem (part_id,vehicle_id,oem,brand,alternates,year_from,year_to,verified,source) VALUES (?,?,?,?,?,?,?,?,?)').run(partId, vehicleId, code, brand, alts.length ? JSON.stringify(alts) : null, yearFrom, yearTo, verified ? 1 : 0, source).lastInsertRowid);
  return { id, created: true };
}

// CSV: sku;vehiculo (slug o modelo);oem;marca;alternos (separados por |);anio_desde;anio_hasta;verificado
export function importOemCsv(db, text) {
  const rows = parseCsv(text); if (rows.length < 2) throw Object.assign(new Error('El CSV no tiene filas'), { status: 400 });
  const norm = (h) => h.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
  const head = rows[0].map(norm), col = (...names) => head.findIndex((h) => names.includes(h));
  const iSku = col('sku', 'referenciainterna'), iVeh = col('vehiculo', 'vehicle', 'modelo', 'slug'), iOem = col('oem', 'oemnumber', 'numerooem');
  if (iSku < 0 || iVeh < 0 || iOem < 0) throw Object.assign(new Error('Columnas obligatorias: sku, vehiculo, oem'), { status: 422 });
  const iBr = col('marca', 'brand'), iAl = col('alternos', 'alternates', 'cruces'), iF = col('aniodesde', 'yearfrom'), iT = col('aniohasta', 'yearto'), iV = col('verificado', 'verified');
  const out = { created: 0, updated: 0, errors: [] };
  rows.slice(1).forEach((r, k) => {
    const line = k + 2, g = (i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
    try {
      const p = db.prepare('SELECT id FROM parts WHERE sku=?').get(g(iSku)); if (!p) throw new Error(`SKU ${g(iSku)} no existe`);
      const v = db.prepare('SELECT id FROM vehicles WHERE slug=? OR lower(model)=lower(?)').get(g(iVeh), g(iVeh)); if (!v) throw new Error(`Vehículo ${g(iVeh)} no existe`);
      const n = (s) => (s === '' ? null : Number(s));
      const res = upsertOem(db, { partId: p.id, vehicleId: v.id, oem: g(iOem), brand: g(iBr) || null, alternates: g(iAl) ? g(iAl).split('|') : [], yearFrom: n(g(iF)), yearTo: n(g(iT)), verified: /^(1|si|sí|true|x)$/i.test(g(iV)), source: 'csv' });
      res.created ? out.created++ : out.updated++;
    } catch (e) { out.errors.push({ line, error: e.message }); }
  });
  return out;
}
