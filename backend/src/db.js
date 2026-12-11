import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(file = process.env.DB_FILE || 'data/rent.db') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS vehicles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      brand TEXT NOT NULL, model TEXT NOT NULL, body TEXT,
      price REAL NOT NULL, min_down_pct REAL NOT NULL DEFAULT 0.15,
      annual_rate REAL NOT NULL DEFAULT 0.12,
      range_km INTEGER, battery_kwh REAL, seats INTEGER,
      description TEXT, features TEXT, color TEXT,
      stock INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL,
      id_number TEXT, monthly_income REAL, employment TEXT,
      down_payment REAL NOT NULL, weeks INTEGER NOT NULL,
      weekly_payment REAL NOT NULL, notes TEXT,
      status TEXT NOT NULL DEFAULT 'nueva',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  seed(db);
  return db;
}

// Precios y specs REFERENCIALES: ajustar con la ficha oficial del distribuidor.
const SEED = [
  { slug: 'nammi-430-plus', brand: 'Dongfeng', model: 'Nammi 430 Plus', body: 'Hatchback urbano',
    price: 17500, annual_rate: 0.12, range_km: 430, battery_kwh: null, seats: 5,
    description: 'Hatchback eléctrico urbano con 430 km de autonomía (ciclo CLTC) para uso diario y plataforma de ride-hailing.',
    features: ['Autonomía 430 km (CLTC)', 'Carga rápida DC', 'Pantalla central multimedia', 'Cámara de reversa', '5 plazas'], color: '#2f80ed', stock: 5 },
  { slug: 'aeolus-sky-ev01', brand: 'Aeolus (Dongfeng)', model: 'Sky EV01', body: 'Sedán compacto',
    price: 15500, annual_rate: 0.12, range_km: null, battery_kwh: null, seats: 5,
    description: 'Sedán eléctrico compacto, económico y eficiente para movilidad urbana y trabajo.',
    features: ['Motor eléctrico', 'Carga AC/DC', 'Aire acondicionado', 'Pantalla multimedia', '5 plazas'], color: '#27ae60', stock: 5 },
  { slug: 'aeolus-l7', brand: 'Aeolus (Dongfeng)', model: 'L7', body: 'Sedán mediano',
    price: 26500, annual_rate: 0.12, range_km: null, battery_kwh: null, seats: 5,
    description: 'Sedán eléctrico mediano con mayor espacio y confort para familia o servicio ejecutivo.',
    features: ['Amplio espacio interior', 'Asistencias a la conducción', 'Pantalla multimedia', 'Carga rápida DC', '5 plazas'], color: '#8e44ad', stock: 3 },
];

function seed(db) {
  if (db.prepare('SELECT COUNT(*) c FROM vehicles').get().c > 0) return;
  const ins = db.prepare(`INSERT INTO vehicles
    (slug,brand,model,body,price,annual_rate,range_km,battery_kwh,seats,description,features,color,stock)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const v of SEED)
    ins.run(v.slug, v.brand, v.model, v.body, v.price, v.annual_rate, v.range_km, v.battery_kwh,
      v.seats, v.description, JSON.stringify(v.features), v.color, v.stock);
}
