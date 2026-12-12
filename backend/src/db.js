import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(file = process.env.DB_FILE || 'data/rent.db') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  const cols = db.prepare("PRAGMA table_info(applications)").all().map((c) => c.name);
  if (cols.length && !cols.includes('token_hash')) db.exec('DROP TABLE applications'); // esquema v1 (solo leads de prueba)
  db.exec(`
    CREATE TABLE IF NOT EXISTS vehicles (
      id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, brand TEXT NOT NULL, model TEXT NOT NULL, body TEXT,
      price REAL NOT NULL, min_down_pct REAL NOT NULL DEFAULT 0.15, annual_rate REAL NOT NULL DEFAULT 0.12,
      range_km INTEGER, battery_kwh REAL, seats INTEGER, description TEXT, features TEXT, color TEXT,
      stock INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);

    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, token_hash TEXT NOT NULL,
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      price REAL NOT NULL, annual_rate REAL NOT NULL, down_payment REAL NOT NULL, weeks INTEGER NOT NULL, weekly_payment REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'borrador',
      full_name TEXT, doc_number TEXT, email TEXT, phone TEXT,
      data TEXT NOT NULL DEFAULT '{}', review_note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), submitted_at TEXT);

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','analista','servicio','inspector')), pass_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, failed_logins INTEGER NOT NULL DEFAULT 0, locked_until TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), token_hash TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT (datetime('now')), user_id INTEGER, user_email TEXT,
      action TEXT NOT NULL, entity TEXT, entity_id TEXT, detail TEXT, ip TEXT);

    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL, kind TEXT NOT NULL,
      path TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS files_owner ON files(owner_type, owner_id);

    CREATE TABLE IF NOT EXISTS consents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, application_id INTEGER NOT NULL REFERENCES applications(id),
      consent_id TEXT NOT NULL, text_version TEXT NOT NULL, text_sha256 TEXT NOT NULL,
      signature_name TEXT NOT NULL, ip TEXT, user_agent TEXT, accepted_at TEXT NOT NULL DEFAULT (datetime('now')));

    CREATE TABLE IF NOT EXISTS signatures (
      id INTEGER PRIMARY KEY AUTOINCREMENT, application_id INTEGER NOT NULL REFERENCES applications(id),
      envelope_id TEXT UNIQUE NOT NULL, status TEXT NOT NULL DEFAULT 'enviado', doc_sha256 TEXT NOT NULL,
      consents TEXT NOT NULL, text_version TEXT NOT NULL, ip TEXT, user_agent TEXT, simulated INTEGER NOT NULL DEFAULT 0,
      signed_file_id INTEGER, cert_file_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), completed_at TEXT);

    CREATE TABLE IF NOT EXISTS checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, application_id INTEGER NOT NULL REFERENCES applications(id),
      type TEXT NOT NULL, category TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pendiente',
      notes TEXT, report_ref TEXT, checked_by TEXT, checked_at TEXT, UNIQUE(application_id, type));

    CREATE TABLE IF NOT EXISTS units (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      vin TEXT UNIQUE NOT NULL, plate TEXT UNIQUE NOT NULL, color TEXT, year INTEGER, odometer INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'disponible');

    CREATE TABLE IF NOT EXISTS contracts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, application_id INTEGER UNIQUE NOT NULL REFERENCES applications(id),
      unit_id INTEGER NOT NULL REFERENCES units(id), token_hash TEXT NOT NULL,
      price REAL NOT NULL, down_payment REAL NOT NULL, weeks INTEGER NOT NULL, weekly_payment INTEGER NOT NULL, annual_rate REAL NOT NULL,
      start_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'activo', created_at TEXT NOT NULL DEFAULT (datetime('now')));

    CREATE TABLE IF NOT EXISTS ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES contracts(id),
      type TEXT NOT NULL CHECK (type IN ('cargo','pago','ajuste')), entry_date TEXT NOT NULL,
      amount INTEGER NOT NULL, concept TEXT NOT NULL, payment_id INTEGER UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS ledger_c ON ledger(contract_id, entry_date);

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES contracts(id),
      reference TEXT UNIQUE NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pendiente',
      provider TEXT NOT NULL DEFAULT 'wompi', provider_tx TEXT, method TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));

    CREATE TABLE IF NOT EXISTS service_centers (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, city TEXT NOT NULL, address TEXT NOT NULL, phone TEXT,
      capacity INTEGER NOT NULL DEFAULT 2, active INTEGER NOT NULL DEFAULT 1);

    CREATE TABLE IF NOT EXISTS maintenance_plan (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT, interval_months INTEGER NOT NULL, interval_km INTEGER);

    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES contracts(id),
      center_id INTEGER NOT NULL REFERENCES service_centers(id), scheduled_at TEXT NOT NULL, type TEXT NOT NULL,
      notes TEXT, status TEXT NOT NULL DEFAULT 'programada', created_at TEXT NOT NULL DEFAULT (datetime('now')));

    CREATE TABLE IF NOT EXISTS handover_acts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, appointment_id INTEGER UNIQUE NOT NULL REFERENCES appointments(id),
      odometer_in INTEGER, odometer_out INTEGER, battery_in INTEGER, battery_out INTEGER,
      services TEXT NOT NULL, observations TEXT, delivered_by TEXT, received_by TEXT,
      customer_signature TEXT, customer_signed_at TEXT, customer_ip TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));

    CREATE TABLE IF NOT EXISTS inspections (
      id INTEGER PRIMARY KEY AUTOINCREMENT, unit_id INTEGER NOT NULL REFERENCES units(id), contract_id INTEGER REFERENCES contracts(id),
      kind TEXT NOT NULL CHECK (kind IN ('entrada','salida')), odometer INTEGER, notes TEXT, inspector TEXT,
      status TEXT NOT NULL DEFAULT 'abierta', created_at TEXT NOT NULL DEFAULT (datetime('now')), completed_at TEXT);
    CREATE TABLE IF NOT EXISTS inspection_media (
      id INTEGER PRIMARY KEY AUTOINCREMENT, inspection_id INTEGER NOT NULL REFERENCES inspections(id),
      slot TEXT NOT NULL, file_id INTEGER NOT NULL REFERENCES files(id), UNIQUE(inspection_id, slot));
  `);
  const addCol = (t, c, def) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
  addCol('vehicles', 'weekly_rent', 'INTEGER NOT NULL DEFAULT 0');
  addCol('vehicles', 'rent_weeks', 'INTEGER NOT NULL DEFAULT 96');
  addCol('vehicles', 'discount_pct', 'REAL NOT NULL DEFAULT 0.30');
  addCol('vehicles', 'purchase_ea', 'REAL NOT NULL DEFAULT 0.22');
  addCol('applications', 'discount_pct', 'REAL NOT NULL DEFAULT 0.30');
  addCol('contracts', 'discount_pct', 'REAL NOT NULL DEFAULT 0.30');
  addCol('contracts', 'purchase_ea', 'REAL NOT NULL DEFAULT 0.22');
  addCol('contracts', 'purchase_months', 'INTEGER');
  addCol('contracts', 'purchase_exercised_at', 'TEXT');
  addCol('consents', 'envelope_id', 'TEXT');
  addCol('signatures', 'kind', "TEXT NOT NULL DEFAULT 'autorizaciones'");
  addCol('signatures', 'contract_id', 'INTEGER');
  addCol('contracts', 'signed_at', 'TEXT');
  addCol('files', 'enc', 'INTEGER NOT NULL DEFAULT 0');
  addCol('ledger', 'category', "TEXT NOT NULL DEFAULT 'renta'");
  seed(db);
  return db;
}

// Precios comerciales y canon (COP) según reglas del negocio; specs y plan de mantenimiento REFERENCIALES: reemplazar con datos oficiales del fabricante/distribuidor.
const SEED = [
  { slug: 'nammi-430-plus', brand: 'Dongfeng', model: 'Nammi 430 Plus', body: 'Hatchback urbano', price: 79900000, weekly: 780000, range_km: 430, seats: 5,
    description: 'Hatchback eléctrico urbano con 430 km de autonomía (ciclo CLTC) para uso diario y plataformas de transporte.',
    features: ['Autonomía 430 km (CLTC)', 'Carga rápida DC', 'Pantalla central multimedia', 'Cámaras', '5 plazas'], color: '#2f80ed', stock: 5 },
  { slug: 'aeolus-sky-ev01', brand: 'Aeolus (Dongfeng)', model: 'Sky EV01', body: 'Sedán compacto', price: 119000000, weekly: 1030000, seats: 5,
    description: 'Sedán eléctrico compacto, económico y eficiente para movilidad urbana y trabajo.',
    features: ['Motor eléctrico', 'Carga AC/DC', 'Aire acondicionado', 'Pantalla multimedia', '5 plazas'], color: '#27ae60', stock: 5 },
  { slug: 'aeolus-l7', brand: 'Aeolus (Dongfeng)', model: 'L7', body: 'Sedán mediano', price: 119000000, weekly: 1030000, seats: 5,
    description: 'Sedán eléctrico mediano con mayor espacio y confort para familia o servicio ejecutivo.',
    features: ['Amplio espacio interior', 'Asistencias a la conducción', 'Pantalla multimedia', 'Carga rápida DC', '5 plazas'], color: '#8e44ad', stock: 3 },
];
const PLAN = [
  ['Revisión general y diagnóstico de batería/sistema eléctrico', 'Inspección, scanner, estado de salud de batería (SOH)', 6, 10000],
  ['Rotación, alineación y balanceo de llantas', 'Incluye presión y desgaste', 6, 10000],
  ['Revisión de frenos y cambio de pastillas si aplica', null, 12, 20000],
  ['Cambio de filtro de cabina', null, 12, 15000],
  ['Cambio de líquido de frenos', null, 24, null],
  ['Revisión de refrigerante de batería y motor', null, 24, 40000],
  ['Revisión de cámaras, sensores y software (actualizaciones)', 'Verificar cámaras 360°/reversa', 12, null],
];

function seed(db) {
  if (!db.prepare('SELECT COUNT(*) c FROM vehicles').get().c) {
    const ins = db.prepare(`INSERT INTO vehicles (slug,brand,model,body,price,weekly_rent,range_km,seats,description,features,color,stock) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const v of SEED) ins.run(v.slug, v.brand, v.model, v.body, v.price, v.weekly, v.range_km ?? null, v.seats, v.description, JSON.stringify(v.features), v.color, v.stock);
  }
  for (const v of SEED) db.prepare('UPDATE vehicles SET price=?, weekly_rent=? WHERE slug=? AND weekly_rent=0').run(v.price, v.weekly, v.slug);
  if (!db.prepare('SELECT COUNT(*) c FROM maintenance_plan').get().c) {
    const ins = db.prepare('INSERT INTO maintenance_plan (name,description,interval_months,interval_km) VALUES (?,?,?,?)');
    for (const p of PLAN) ins.run(...p);
  }
}
