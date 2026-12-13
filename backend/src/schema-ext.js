// Esquema de las capacidades de crecimiento: recaudo automático, notificaciones, riesgo, antirrobo activo, decisión automática,
// ingresos, marketplace abierto, servicios, puntos, subastas y operación (jobs).
export function extendSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      name TEXT PRIMARY KEY, last_run_at TEXT, last_status TEXT, last_detail TEXT, runs INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0,
      locked_by TEXT, locked_until TEXT);

    CREATE TABLE IF NOT EXISTS autopay (
      contract_id INTEGER PRIMARY KEY REFERENCES contracts(id), source_id TEXT NOT NULL, source_label TEXT, status TEXT NOT NULL DEFAULT 'activo',
      max_amount INTEGER NOT NULL, consent_sha TEXT NOT NULL, accepted_at TEXT NOT NULL, accepted_ip TEXT, fails INTEGER NOT NULL DEFAULT 0,
      next_try TEXT, last_attempt_at TEXT, last_error TEXT, cancelled_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));

    CREATE TABLE IF NOT EXISTS contact_prefs (
      contract_id INTEGER PRIMARY KEY REFERENCES contracts(id), whatsapp INTEGER NOT NULL DEFAULT 0, push INTEGER NOT NULL DEFAULT 0,
      whatsapp_opt_at TEXT, whatsapp_opt_out_at TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS push_tokens (
      contract_id INTEGER NOT NULL REFERENCES contracts(id), token TEXT NOT NULL, platform TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (contract_id, token));
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES contracts(id), channel TEXT NOT NULL, kind TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'servicio', body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'cola', dedupe_key TEXT UNIQUE,
      external_id TEXT, error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT);
    CREATE INDEX IF NOT EXISTS notifications_s ON notifications(status, id);

    CREATE TABLE IF NOT EXISTS risk_models (
      id INTEGER PRIMARY KEY AUTOINCREMENT, params TEXT NOT NULL, metrics TEXT NOT NULL, calibrated INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
      trained_by TEXT, trained_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS risk_last (
      contract_id INTEGER PRIMARY KEY REFERENCES contracts(id), prob REAL NOT NULL, band TEXT NOT NULL, factors TEXT NOT NULL, model_id INTEGER, scored_on TEXT NOT NULL);

    CREATE TABLE IF NOT EXISTS geofences (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES contracts(id), name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'parqueadero',
      lat REAL NOT NULL, lng REAL NOT NULL, radius_m INTEGER NOT NULL DEFAULT 500, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, unit_id INTEGER NOT NULL REFERENCES units(id), contract_id INTEGER, kind TEXT NOT NULL, severity TEXT NOT NULL,
      detail TEXT, status TEXT NOT NULL DEFAULT 'abierta', dedupe_key TEXT UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')), resolved_by TEXT, resolved_at TEXT, resolution TEXT);
    CREATE INDEX IF NOT EXISTS alerts_s ON alerts(status, id);
    CREATE TABLE IF NOT EXISTS theft_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES contracts(id), unit_id INTEGER NOT NULL REFERENCES units(id),
      status TEXT NOT NULL DEFAULT 'sospecha', report_ref TEXT, notes TEXT, opened_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')), closed_at TEXT);
    CREATE TABLE IF NOT EXISTS theft_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, theft_id INTEGER NOT NULL REFERENCES theft_events(id), at TEXT NOT NULL DEFAULT (datetime('now')), who TEXT, action TEXT NOT NULL, detail TEXT);

    CREATE TABLE IF NOT EXISTS driver_income (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES contracts(id), week_start TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount >= 0),
      source TEXT NOT NULL DEFAULT 'conductor', created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(contract_id, week_start, source));

    CREATE TABLE IF NOT EXISTS market_buyers (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, nit TEXT NOT NULL UNIQUE, email TEXT NOT NULL, phone TEXT, status TEXT NOT NULL DEFAULT 'pendiente',
      token_hash TEXT NOT NULL, approved_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS vin_patterns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, wmi TEXT NOT NULL, vds TEXT NOT NULL DEFAULT '', vehicle_id INTEGER NOT NULL REFERENCES vehicles(id), note TEXT, UNIQUE(wmi, vds));
    CREATE TABLE IF NOT EXISTS market_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, buyer_id INTEGER NOT NULL REFERENCES market_buyers(id), vin TEXT NOT NULL, vehicle_id INTEGER, oem TEXT NOT NULL, part_id INTEGER,
      qty INTEGER NOT NULL, ship_to TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'solicitada', external_ref TEXT, payment_status TEXT NOT NULL DEFAULT 'pendiente_integracion',
      created_at TEXT NOT NULL DEFAULT (datetime('now')));

    CREATE TABLE IF NOT EXISTS service_leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES contracts(id), kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'solicitado',
      data TEXT NOT NULL DEFAULT '{}', partner TEXT, note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS points_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES contracts(id), points INTEGER NOT NULL, reason TEXT NOT NULL, ref TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));

    CREATE TABLE IF NOT EXISTS auction_lots (
      id INTEGER PRIMARY KEY AUTOINCREMENT, unit_id INTEGER NOT NULL REFERENCES units(id), contract_id INTEGER, title TEXT NOT NULL, reserve_price INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'abierta', closes_at TEXT NOT NULL, winner_bid_id INTEGER, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS auction_bids (
      id INTEGER PRIMARY KEY AUTOINCREMENT, lot_id INTEGER NOT NULL REFERENCES auction_lots(id), bidder TEXT NOT NULL, doc TEXT NOT NULL, contact TEXT NOT NULL,
      amount INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  `);
  const addCol = (t, c, def) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
  addCol('telemetry', 'soh', 'REAL');
  addCol('telemetry_last', 'soh', 'REAL');
  addCol('payments', 'source', "TEXT NOT NULL DEFAULT 'manual'");
  addCol('applications', 'auto_decision', 'TEXT');
  addCol('applications', 'auto_reasons', 'TEXT');
  addCol('applications', 'auto_decided_at', 'TEXT');
  addCol('units', 'residual_note', 'TEXT');
  addCol('market_orders', 'total', 'INTEGER');
  addCol('market_orders', 'payment_ref', 'TEXT');
  addCol('market_orders', 'ship_json', 'TEXT');
}
