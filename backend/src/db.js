import { seedChart } from './accounting.js';
import { extendSchema } from './schema-ext.js';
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
      role TEXT NOT NULL, pass_hash TEXT NOT NULL,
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

    CREATE TABLE IF NOT EXISTS parts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('mantenimiento','garantia')), system TEXT NOT NULL, description TEXT,
      unit_cost INTEGER NOT NULL DEFAULT 0, warranty_months INTEGER, warranty_km INTEGER, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS part_vehicles (
      part_id INTEGER NOT NULL REFERENCES parts(id), vehicle_id INTEGER NOT NULL REFERENCES vehicles(id), PRIMARY KEY (part_id, vehicle_id));
    CREATE TABLE IF NOT EXISTS part_stock (
      part_id INTEGER NOT NULL REFERENCES parts(id), center_id INTEGER NOT NULL REFERENCES service_centers(id),
      qty INTEGER NOT NULL DEFAULT 0 CHECK (qty >= 0), min_qty INTEGER NOT NULL DEFAULT 0, bin TEXT, PRIMARY KEY (part_id, center_id));
    CREATE TABLE IF NOT EXISTS part_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT, part_id INTEGER NOT NULL REFERENCES parts(id), center_id INTEGER NOT NULL REFERENCES service_centers(id),
      delta INTEGER NOT NULL, reason TEXT NOT NULL, ref TEXT, note TEXT, user_email TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    -- Número OEM de cada repuesto por vehículo (y opcionalmente por rango de año modelo del VIN); se carga desde el catálogo del fabricante/mayorista
    CREATE TABLE IF NOT EXISTS part_oem (
      id INTEGER PRIMARY KEY AUTOINCREMENT, part_id INTEGER NOT NULL REFERENCES parts(id), vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      oem TEXT NOT NULL, brand TEXT, alternates TEXT, year_from INTEGER, year_to INTEGER, verified INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS part_oem_pv ON part_oem(part_id, vehicle_id);
    CREATE INDEX IF NOT EXISTS part_oem_code ON part_oem(oem);
    CREATE TABLE IF NOT EXISTS plan_parts (
      plan_id INTEGER NOT NULL REFERENCES maintenance_plan(id), part_id INTEGER NOT NULL REFERENCES parts(id), qty INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (plan_id, part_id));

    -- Base de conocimiento (RAG): documentos versionados, fragmentos y índice de texto completo (BM25)
    CREATE TABLE IF NOT EXISTS kb_docs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, title TEXT NOT NULL, vehicle_id INTEGER REFERENCES vehicles(id),
      contract_id INTEGER REFERENCES contracts(id), version TEXT NOT NULL DEFAULT '1', audience TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual',
      source_ref TEXT, sha256 TEXT, file_id INTEGER, active INTEGER NOT NULL DEFAULT 1, chunks INTEGER NOT NULL DEFAULT 0, pages INTEGER,
      created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), superseded_at TEXT);
    CREATE INDEX IF NOT EXISTS kb_docs_active ON kb_docs(active, type);
    CREATE UNIQUE INDEX IF NOT EXISTS kb_docs_src ON kb_docs(source, source_ref) WHERE source_ref IS NOT NULL AND active=1;
    CREATE TABLE IF NOT EXISTS kb_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL REFERENCES kb_docs(id), idx INTEGER NOT NULL, page INTEGER, heading TEXT, text TEXT NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(title, heading, text, tokenize='unicode61 remove_diacritics 2');

    -- Contabilidad por partida doble (importes en COP enteros)
    CREATE TABLE IF NOT EXISTS acc_accounts (
      code TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('activo','pasivo','patrimonio','ingreso','gasto','costo')),
      nature TEXT NOT NULL CHECK (nature IN ('D','C')), active INTEGER NOT NULL DEFAULT 1, note TEXT);
    CREATE TABLE IF NOT EXISTS acc_journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT, entry_date TEXT NOT NULL, period TEXT NOT NULL, description TEXT NOT NULL,
      source TEXT NOT NULL, source_ref TEXT, reversed_of INTEGER REFERENCES acc_journal(id), created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE UNIQUE INDEX IF NOT EXISTS acc_journal_src ON acc_journal(source, source_ref) WHERE source_ref IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS acc_journal_rev ON acc_journal(reversed_of) WHERE reversed_of IS NOT NULL;
    CREATE INDEX IF NOT EXISTS acc_journal_period ON acc_journal(period);
    CREATE TABLE IF NOT EXISTS acc_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, journal_id INTEGER NOT NULL REFERENCES acc_journal(id), account TEXT NOT NULL REFERENCES acc_accounts(code),
      debit INTEGER NOT NULL DEFAULT 0 CHECK (debit >= 0), credit INTEGER NOT NULL DEFAULT 0 CHECK (credit >= 0), contract_id INTEGER, memo TEXT,
      CHECK ((debit = 0) <> (credit = 0)));
    CREATE INDEX IF NOT EXISTS acc_lines_acc ON acc_lines(account, journal_id);
    CREATE INDEX IF NOT EXISTS acc_lines_contract ON acc_lines(contract_id, account);
    CREATE TABLE IF NOT EXISTS acc_periods (
      period TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'cerrado', changed_by TEXT, changed_at TEXT NOT NULL DEFAULT (datetime('now')));

    -- Integraciones externas: claves de API para sistemas aliados, bitácora, telemetría y pedidos al marketplace
    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, prefix TEXT UNIQUE NOT NULL, key_hash TEXT NOT NULL, scopes TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, last_used_at TEXT, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS integration_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('in','out')), kind TEXT NOT NULL,
      status TEXT NOT NULL, ref TEXT, detail TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS integration_events_p ON integration_events(provider, id);
    CREATE TABLE IF NOT EXISTS telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT, unit_id INTEGER NOT NULL REFERENCES units(id), ts TEXT NOT NULL, odometer INTEGER, soc REAL, lat REAL, lng REAL,
      speed REAL, charging INTEGER, faults TEXT, UNIQUE(unit_id, ts));
    CREATE TABLE IF NOT EXISTS telemetry_last (
      unit_id INTEGER PRIMARY KEY REFERENCES units(id), ts TEXT NOT NULL, odometer INTEGER, soc REAL, lat REAL, lng REAL, speed REAL, charging INTEGER, faults TEXT);
    CREATE TABLE IF NOT EXISTS part_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, part_id INTEGER NOT NULL REFERENCES parts(id), center_id INTEGER NOT NULL REFERENCES service_centers(id),
      qty INTEGER NOT NULL CHECK (qty > 0), supplier TEXT, external_ref TEXT, unit_cost INTEGER, status TEXT NOT NULL DEFAULT 'solicitada',
      note TEXT, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), received_at TEXT);

    -- Conciliación y auditoría de pagos
    CREATE TABLE IF NOT EXISTS recon_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, file_name TEXT, file_sha256 TEXT, period_from TEXT, period_to TEXT, summary TEXT NOT NULL DEFAULT '{}',
      created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS recon_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES recon_runs(id), reference TEXT, status TEXT NOT NULL, severity TEXT NOT NULL,
      our_amount INTEGER, their_amount INTEGER, our_status TEXT, their_status TEXT, their_id TEXT, payment_id INTEGER, note TEXT,
      resolution TEXT, resolved_by TEXT, resolved_at TEXT);
    CREATE INDEX IF NOT EXISTS recon_items_run ON recon_items(run_id, status);

    -- Gestión de cartera: acciones por parte
    CREATE TABLE IF NOT EXISTS collection_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES contracts(id),
      party TEXT NOT NULL CHECK (party IN ('conductor','cobranza','centro_servicio','contabilidad','gerencia','juridico')),
      type TEXT NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'abierta' CHECK (status IN ('abierta','hecha','cancelada')), due_date TEXT,
      created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), done_by TEXT, done_at TEXT);
    CREATE INDEX IF NOT EXISTS collection_actions_c ON collection_actions(contract_id, status);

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
  addCol('telemetry', 'events', 'TEXT');
  for (const [c, d] of [['unit_id', 'INTEGER'], ['vin', 'TEXT'], ['delivery_mode', "TEXT NOT NULL DEFAULT 'centro'"], ['delivery_address', 'TEXT'], ['delivery_contact', 'TEXT'], ['needed_by', 'TEXT'], ['forecast_key', 'TEXT'], ['eta', 'TEXT'], ['oem', 'TEXT']]) addCol('part_orders', c, d);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS part_orders_fk ON part_orders(forecast_key) WHERE forecast_key IS NOT NULL');
  addCol('users', 'center_id', 'INTEGER');
  addCol('handover_acts', 'parts', "TEXT NOT NULL DEFAULT '[]'");
  addCol('signatures', 'kind', "TEXT NOT NULL DEFAULT 'autorizaciones'");
  addCol('signatures', 'contract_id', 'INTEGER');
  addCol('contracts', 'signed_at', 'TEXT');
  addCol('files', 'enc', 'INTEGER NOT NULL DEFAULT 0');
  addCol('ledger', 'category', "TEXT NOT NULL DEFAULT 'renta'");
  addCol('part_movements', 'unit_cost', 'INTEGER');
  // Migración: se retiró el CHECK de roles de users (los roles se validan en la aplicación) para poder añadir 'contador'.
  if (/CHECK\s*\(role IN/.test(db.prepare("SELECT sql FROM sqlite_master WHERE name='users'").get().sql)) {
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name).join(',');
    db.exec('PRAGMA foreign_keys=OFF; BEGIN');
    try {
      db.exec(`CREATE TABLE users_new (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, pass_hash TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1, failed_logins INTEGER NOT NULL DEFAULT 0, locked_until TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), center_id INTEGER);
        INSERT INTO users_new (${cols}) SELECT ${cols} FROM users; DROP TABLE users; ALTER TABLE users_new RENAME TO users; COMMIT;`);
    } catch (e) { db.exec('ROLLBACK'); throw e; } finally { db.exec('PRAGMA foreign_keys=ON'); }
  }
  extendSchema(db);
  seedChart(db);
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

// Catálogo base REFERENCIAL: los SKU son códigos internos (no números de parte OEM), y costos/garantías son supuestos
// a reemplazar con la lista oficial del fabricante/distribuidor. [sku, nombre, categoría, sistema, descripción, costo COP, garantía meses, garantía km]
const PARTS = [
  ['RA-FIL-CAB-01', 'Filtro de cabina', 'mantenimiento', 'Climatización', 'Filtro de aire de habitáculo', 65000, null, null],
  ['RA-PAST-DEL-01', 'Pastillas de freno delanteras (juego)', 'mantenimiento', 'Frenos', null, 210000, null, null],
  ['RA-PAST-TRA-01', 'Pastillas de freno traseras (juego)', 'mantenimiento', 'Frenos', null, 180000, null, null],
  ['RA-DISC-DEL-01', 'Discos de freno delanteros (par)', 'mantenimiento', 'Frenos', null, 420000, null, null],
  ['RA-LIQ-FRE-01', 'Líquido de frenos DOT 4 (1 L)', 'mantenimiento', 'Frenos', null, 38000, null, null],
  ['RA-REF-BAT-01', 'Refrigerante batería/motor (4 L)', 'mantenimiento', 'Refrigeración', 'Sistema de gestión térmica', 120000, null, null],
  ['RA-ACE-RED-01', 'Aceite de reductor (1 L)', 'mantenimiento', 'Tren motriz', null, 60000, null, null],
  ['RA-ESC-LIM-01', 'Escobillas limpiaparabrisas (par)', 'mantenimiento', 'Carrocería', null, 55000, null, null],
  ['RA-LLA-01', 'Llanta (unidad)', 'mantenimiento', 'Llantas', 'Medida según ficha del modelo', 480000, null, null],
  ['RA-BAT12-01', 'Batería auxiliar 12 V', 'mantenimiento', 'Eléctrico', null, 380000, 12, null],
  ['RA-FUS-KIT-01', 'Kit de fusibles y relés', 'mantenimiento', 'Eléctrico', null, 45000, null, null],
  ['RA-LUZ-LED-01', 'Faro/luz LED (unidad)', 'mantenimiento', 'Iluminación', null, 150000, 12, null],
  ['RA-BAT-TRAC-01', 'Batería de tracción (módulo/pack)', 'garantia', 'Batería de alto voltaje', 'Incluye BMS', 28000000, 96, 160000],
  ['RA-MOT-01', 'Motor de tracción', 'garantia', 'Tren motriz', null, 9500000, 60, 100000],
  ['RA-INV-01', 'Inversor / controlador del motor', 'garantia', 'Tren motriz', null, 5200000, 36, 60000],
  ['RA-OBC-01', 'Cargador a bordo (OBC)', 'garantia', 'Carga', null, 3800000, 36, 60000],
  ['RA-DCDC-01', 'Convertidor DC-DC', 'garantia', 'Eléctrico', null, 1900000, 36, 60000],
  ['RA-COMP-AC-01', 'Compresor de aire acondicionado', 'garantia', 'Climatización', null, 2600000, 36, 60000],
  ['RA-BOM-REF-01', 'Bomba de refrigeración', 'garantia', 'Refrigeración', null, 780000, 36, 60000],
  ['RA-PANT-01', 'Pantalla central multimedia', 'garantia', 'Electrónica', 'Incluye tablet de cámaras', 2100000, 24, 40000],
  ['RA-CAM-01', 'Cámara (reversa/360°) (unidad)', 'garantia', 'Electrónica', null, 450000, 24, 40000],
  ['RA-SEN-PARK-01', 'Sensor de parqueo (unidad)', 'garantia', 'Electrónica', null, 160000, 24, 40000],
  ['RA-AMORT-01', 'Amortiguador (unidad)', 'garantia', 'Suspensión', null, 520000, 24, 40000],
  ['RA-TERM-DIR-01', 'Terminal/rótula de dirección', 'garantia', 'Dirección', null, 180000, 24, 40000],
  ['RA-CABLE-T2-01', 'Cable de carga Tipo 2', 'garantia', 'Carga', null, 850000, 12, null],
  ['RA-LLAVE-01', 'Llave / control de acceso', 'garantia', 'Electrónica', null, 320000, 12, null],
];
// Plan de mantenimiento (por nombre) -> repuestos del kit [sku, cantidad]
const PLAN_KITS = { 'Revisión de frenos y cambio de pastillas si aplica': [['RA-PAST-DEL-01', 1], ['RA-PAST-TRA-01', 1]], 'Cambio de filtro de cabina': [['RA-FIL-CAB-01', 1]],
  'Cambio de líquido de frenos': [['RA-LIQ-FRE-01', 1]], 'Revisión de refrigerante de batería y motor': [['RA-REF-BAT-01', 1]] };

function seed(db) {

  if (!db.prepare('SELECT COUNT(*) c FROM vehicles').get().c) {
    const ins = db.prepare(`INSERT INTO vehicles (slug,brand,model,body,price,weekly_rent,range_km,seats,description,features,color,stock) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const v of SEED) ins.run(v.slug, v.brand, v.model, v.body, v.price, v.weekly, v.range_km ?? null, v.seats, v.description, JSON.stringify(v.features), v.color, v.stock);
  }
  for (const v of SEED) db.prepare('UPDATE vehicles SET price=?, weekly_rent=? WHERE slug=? AND weekly_rent=0').run(v.price, v.weekly, v.slug);
  if (!db.prepare('SELECT COUNT(*) c FROM parts').get().c) {
    const ins = db.prepare('INSERT INTO parts (sku,name,category,system,description,unit_cost,warranty_months,warranty_km) VALUES (?,?,?,?,?,?,?,?)');
    const pv = db.prepare('INSERT INTO part_vehicles (part_id,vehicle_id) SELECT ?, id FROM vehicles');
    for (const p of PARTS) pv.run(Number(ins.run(...p).lastInsertRowid));
  }
  if (!db.prepare('SELECT COUNT(*) c FROM maintenance_plan').get().c) {
    const ins = db.prepare('INSERT INTO maintenance_plan (name,description,interval_months,interval_km) VALUES (?,?,?,?)');
    for (const p of PLAN) ins.run(...p);
    const link = db.prepare('INSERT OR IGNORE INTO plan_parts (plan_id,part_id,qty) SELECT mp.id, p.id, ? FROM maintenance_plan mp, parts p WHERE mp.name=? AND p.sku=?');
    for (const [plan, kit] of Object.entries(PLAN_KITS)) for (const [sku, q] of kit) link.run(q, plan, sku);
  }
}
