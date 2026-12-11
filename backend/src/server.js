import { openDb } from './db.js';
import { createApp } from './app.js';

const port = process.env.PORT || 3000;
if (!process.env.ADMIN_TOKEN) console.warn('ADMIN_TOKEN no definido: el panel admin está deshabilitado.');
createApp(openDb()).listen(port, () => console.log(`Rent-atoo en http://localhost:${port}`));
