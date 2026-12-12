# Rent-atoo — Rent-to-own de EVs (Colombia)

Dongfeng Nammi 430 Plus · Aeolus Sky EV01 · Aeolus L7.
Node ≥ 22.5, Express, SQLite (`node:sqlite`), frontend estático.

```
npm install
ADMIN_TOKEN=<secreto> npm start    # http://localhost:3000
npm test
```

## Módulos
| Módulo | Páginas | Descripción |
|---|---|---|
| Catálogo y simulador | `/` | Cuota semanal (amortización), enganche mín. 15 % |
| Solicitud (KYC) | `aplicar.html` | Asistente por pasos con avance guardado: datos y licencia, cédula + selfie, score de apps (captura por plataforma), domicilio (selfie con nomenclatura + GPS + contrato/tradición), parqueadero (GPS + foto), línea celular a su nombre, 2+ referencias comerciales, otros vehículos, 7 autorizaciones (Ley 1581/1266) y declaración bajo juramento con firma |
| Verificaciones | `admin.html` | 5 externas (antecedentes judiciales Policía, Contraloría, Procuraduría, SIMIT, DataCrédito) + 6 manuales; la aprobación se bloquea con verificaciones pendientes/hallazgos salvo `override` justificado |
| Contrato y estado de cuenta | `portal.html` | Cargos semanales, abonos acumulados, saldo vencido, % de propiedad |
| Pagos | `portal.html` | Wompi (checkout con PSE/tarjeta/Nequi). Webhook `POST /api/webhooks/wompi` con verificación de checksum, monto e idempotencia |
| Mantenimiento | portal / admin | Centros de servicio, agenda con cupo, plan anual, acta de entrega imprimible (`acta.html`) con firma del cliente |
| Inspecciones | `inspeccion.html` | 12 evidencias obligatorias por entrada/salida: 4 esquinas, VIN en parabrisas, capó, baúl, odómetro, tablero apagado/encendido, video modo D, video de cámaras en tablet. Repositorio por unidad |

## Variables de entorno
`ADMIN_TOKEN`, `PORT`, `BASE_URL`, `DB_FILE`, `UPLOAD_DIR`, `COMPANY_NAME`, `COMPANY_NIT`, `COMPANY_EMAIL`,
`WOMPI_PUBLIC_KEY`, `WOMPI_INTEGRITY_SECRET`, `WOMPI_EVENTS_SECRET` (configurar la URL de eventos en Wompi: `<BASE_URL>/api/webhooks/wompi`), `PAYMENTS_SIMULATE=1` (solo desarrollo).

## Límites actuales (leer antes de producción)
- **Consultas externas no automatizadas.** Policía, Contraloría, Procuraduría, SIMIT y DataCrédito requieren convenio/credenciales; hoy quedan "pendiente" y el analista registra el resultado en el panel (con enlace a la fuente oficial). Para integrarlas: `backend/src/providers.js`.
- **Identidad:** revisión visual manual (no hay biometría/liveness ni consulta a Registraduría). El GPS del navegador puede falsearse.
- **Textos legales** (`backend/src/legal.js`) son borrador: revisión por abogado (habeas data, contrato, juramento, tasa dentro del tope de usura).
- Precios (COP), tasa 12 % y plan de mantenimiento son **referenciales**; ajustar con datos oficiales.
- Panel/portal usan token (sin usuarios/roles). Archivos en disco local (`data/uploads`): usar almacenamiento cifrado y política de retención en producción.
