# Rent-atoo — Rent-to-own de EVs

Vehículos: Dongfeng Nammi 430 Plus, Aeolus Sky EV01, Aeolus L7.

**Stack:** Node ≥22.5, Express, SQLite (`node:sqlite`), frontend estático (HTML/JS).

```
npm install
ADMIN_TOKEN=<secreto> npm start   # http://localhost:3000
npm test
```

## API
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/vehicles`, `/api/vehicles/:slug` | Catálogo |
| GET | `/api/quote?vehicle=&down=&weeks=` | Cuota semanal (amortización) + progreso de propiedad |
| POST | `/api/applications` | Solicitud de cliente |
| GET/PATCH | `/api/admin/applications[/:id]` | Gestión (header `x-admin-token`) |
| PUT | `/api/admin/vehicles/:id` | Precio, tasa, stock, enganche mínimo, activo |

Variables: `PORT`, `DB_FILE` (default `data/rent.db`), `ADMIN_TOKEN`.

**Nota:** precios, tasa (12 % anual) y specs del seed en `backend/src/db.js` son **referenciales**; actualizar con datos oficiales vía `PUT /api/admin/vehicles/:id`. No incluye pasarela de pago ni verificación crediticia.
