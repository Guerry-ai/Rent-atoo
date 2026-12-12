# Rent-atoo — Rent-to-own de EVs (Colombia)

Dongfeng Nammi 430 Plus · Aeolus Sky EV01 · Aeolus L7.
Node ≥ 22.5, Express, SQLite (`node:sqlite`), frontend estático.

```
npm install
# Primer arranque: crea el administrador inicial y cifra archivos
ADMIN_EMAIL=admin@empresa.co ADMIN_PASSWORD='<≥12, letras y números>' \
FILE_ENC_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))") npm start   # http://localhost:3000
npm test
```

## Reglas comerciales (configurables por vehículo, `PUT /api/admin/vehicles/:id`)
- **Renta:** 96 semanas. Canon semanal: Nammi 430 Plus **$780.000**; Aeolus Sky EV01 y L7 **$1.030.000**.
- **Valor comercial:** Nammi $79.900.000; Aeolus $119.000.000.
- **Opción de compra** (al terminar el canon y sin mora): valor comercial − 30 % (Nammi $55.930.000; Aeolus $83.300.000), financiable a **36 o 48 meses** con **22 % E.A.** (tasa mensual efectiva = 1,22^(1/12) − 1 ≈ 1,6709 %, cuota fija en pesos).
  Nammi: $2.080.006 (36) / $1.703.483 (48) · Aeolus: $3.097.881 (36) / $2.537.102 (48).
- Sin enganche. El pago se aplica primero al canon y luego a las cuotas de compra.

## Módulos
| Módulo | Páginas | Descripción |
|---|---|---|
| Catálogo y simulador | `/` | Canon semanal, valor comercial y opciones de compra (ver reglas comerciales) |
| Solicitud (KYC) | `aplicar.html` | Asistente por pasos con avance guardado: datos y licencia, cédula + selfie, score de apps (captura por plataforma), domicilio (selfie con nomenclatura + GPS + contrato/tradición), parqueadero (GPS + foto), línea celular a su nombre, 2+ referencias comerciales, otros vehículos, 7 autorizaciones (Ley 1581/1266) y declaración bajo juramento, **firmadas electrónicamente con DocuSign** (un PDF único; se guarda el firmado y el certificado de finalización, cifrados) |
| Documentos | `aplicar.html` | Cada documento se puede **subir** (imagen/PDF) o **fotografiar con la cámara integrada** (guía de encuadre y aviso de imagen oscura/borrosa): cédula y licencia por **frente y reverso**, selfies, soportes y documentos adicionales; paso final de revisión con miniaturas |
| Contrato | `aplicar.html`, `portal.html` | **Modelo de contrato descargable** (público por vehículo, y prefilled con los datos del solicitante). Tras aprobarse, el contrato definitivo se firma con DocuSign desde el portal (arrendatario embebido + contrafirma de la empresa por correo si `COMPANY_SIGNER_EMAIL`); no se puede entregar el vehículo (inspección de salida) sin contrato firmado |
| Verificaciones | `admin.html` | 5 externas (antecedentes judiciales Policía, Contraloría, Procuraduría, SIMIT, DataCrédito) + 6 manuales; la aprobación se bloquea con verificaciones pendientes/hallazgos salvo `override` justificado |
| Contrato y estado de cuenta | `portal.html` | Cargos semanales, abonos acumulados, saldo vencido, % de propiedad |
| Pagos | `portal.html` | Wompi (checkout con PSE/tarjeta/Nequi). Webhook `POST /api/webhooks/wompi` con verificación de checksum, monto e idempotencia |
| Mantenimiento | portal / admin | Centros de servicio, agenda con cupo, plan anual, acta de entrega imprimible (`acta.html`) con firma del cliente |
| Inventario de repuestos | `admin.html` (Repuestos), `portal.html` (Repuestos), `acta.html` | Catálogo por vehículo (garantía / mantenimiento), stock y mínimo por centro, entradas/ajustes/bajas con justificación e historial, traslados entre centros, alertas de stock bajo, kits por servicio del plan. **Visible para** conductor (solo repuestos de su vehículo, garantía vigente/vencida y disponibilidad por centro, sin costos ni cantidades), Centro de servicio (gestiona su centro si el usuario tiene `center_id`) y analista (lectura). Al generar el acta se descuentan existencias (garantía / mantenimiento / a cargo del cliente) con validación de compatibilidad, stock y vigencia de garantía |
| Asistente (RAG) | `admin.html` (Conocimiento IA), `portal.html` (Asistente) | Base de conocimiento con 11 tipos de documento: contrato de renta, contrato de venta, póliza de garantía, contrato de mantenimiento, catálogo de fichas técnicas, manual del conductor, manual de taller, ficha técnica, manual de la tablet, acta de entrega (contrato) y acta de entrega por mantenimiento. Carga PDF/TXT/Markdown (PDF requiere `pdftotext`/poppler-utils en el servidor; el original se guarda cifrado), fragmentación con encabezados y página, versionado por título/modelo/contrato, índice BM25 (SQLite FTS5). **Alcance por audiencia aplicado en la consulta SQL:** el conductor solo recibe documentos de su audiencia, de su modelo y las actas de su contrato; el manual de taller solo lo ven Centro de servicio y admin. Las actas de mantenimiento se indexan solas al generarse (sin nombre ni cédula). Con `LLM_API_KEY` (`LLM_MODEL`, `LLM_BASE_URL`) genera respuestas con citas `[n]` ancladas a las fuentes; sin ella devuelve los fragmentos relevantes |
| Contabilidad | `admin.html` (Contabilidad, rol `contador`) | Partida doble con asientos **generados automáticamente** (idempotentes) desde el estado de cuenta (causación de canon al vencimiento, recaudo, anticipos, ajustes, cuotas de compra a ingreso diferido), pagos y movimientos de inventario de repuestos (entradas, garantía, mantenimiento, bajas; costo congelado por movimiento). Balance de prueba, libro diario, mayor por cuenta, cartera por edad (FIFO), ingresos por periodo, conciliación de recaudo e inventario, asientos manuales con reverso (no se borran), cierre/reapertura de periodos (reabrir: solo admin, con motivo) y exportación CSV segura contra inyección de fórmulas. IVA configurable (`ACCOUNTING_VAT_RATE`, por defecto 0) |
| Historial de pagos | `portal.html` (Historial de pagos), app del conductor (Pagos) | Todos los pagos del conductor por la pasarela Wompi con estado, medio y recibos; los pendientes se **verifican contra la API de Wompi** (`POST /api/portal/payments/:ref/refresh`) y se acreditan solo si estado, moneda y monto coinciden |
| Gerencia: cartera vencida | `admin.html` (Cartera; roles `gerente`, `analista`), app gerencial | Cartera vencida por conductor (antigüedad FIFO, etapas preventivo/temprana/avanzada/crítica/recuperación), KPI de mora y recaudo, **acciones sugeridas por cada parte** (conductor, cobranza, centro de servicio, contabilidad, gerencia, jurídico) con registro y seguimiento |
| Conciliación y auditoría | `admin.html` (Conciliación; `contador`, `gerente`) | Carga del reporte de transacciones de Wompi (CSV) y cruce contra pagos y abonos: conciliado, monto diferente, aprobado sin acreditar, acreditado sin aprobación, no en sistema/Wompi, duplicados; resolución documentada (acreditar solo si Wompi aprobó con monto idéntico) y auditoría de integridad pagos ↔ estado de cuenta |
| API de integraciones | `/api/v1` (`/api/v1/openapi.json`), `admin.html` (Integraciones) | Entrante con claves hasheadas por alcance (`telemetry`, `marketplace`, `checks`, `read`): telemetría de vehículos, estados de pedidos del marketplace de repuestos y callback de verificaciones. Saliente (contratos HTTP configurables): verificación de identidad/antecedentes/SIMIT, marketplace de repuestos y consulta de transacciones Wompi. Bitácora de eventos y estado por proveedor |
| Apps móviles | `mobile/` | Android + iOS (React Native/Expo): conductor, Centro de servicio y gerencia. Ver `mobile/README.md` |
| Inspecciones | `inspeccion.html` | 12 evidencias obligatorias por entrada/salida: 4 esquinas, VIN en parabrisas, capó, baúl, odómetro, tablero apagado/encendido, video modo D, video de cámaras en tablet. Repositorio por unidad |

## Variables de entorno
`ADMIN_EMAIL`/`ADMIN_PASSWORD` (solo si no hay usuarios), `FILE_ENC_KEY` (64 hex; **obligatoria con NODE_ENV=production**; guárdala fuera del servidor y respáldala: sin ella los archivos no se pueden leer), `URL_SECRET`, `RETENTION_DRAFT_DAYS` (30), `RETENTION_REJECTED_DAYS` (180), `PORT`, `BASE_URL`, `DB_FILE`, `UPLOAD_DIR`, `COMPANY_NAME`, `COMPANY_NIT`, `COMPANY_EMAIL`,
`WOMPI_PUBLIC_KEY`, `WOMPI_INTEGRITY_SECRET`, `WOMPI_EVENTS_SECRET` (configurar la URL de eventos en Wompi: `<BASE_URL>/api/webhooks/wompi`), `PAYMENTS_SIMULATE=1` (solo desarrollo).

Integraciones: `WOMPI_API_URL` (por defecto producción; usar `https://sandbox.wompi.co/v1` en pruebas), `WOMPI_PRIVATE_KEY` (consulta de transacciones), `CHECKS_API_URL`/`CHECKS_API_KEY` (verificación de identidad y antecedentes: `POST {url}/verify`), `MARKETPLACE_API_URL`/`MARKETPLACE_API_KEY` (`GET {url}/parts/search`, `POST {url}/orders`). Las claves de la API entrante (`rak_<prefijo>_<secreto>`) se crean en Integraciones (solo `admin`) y se muestran una vez; se almacenan hasheadas. Telemetría: lecturas validadas (VIN, rangos, no futuras), deduplicadas, odómetro monótono; la **ubicación no se muestra al rol `servicio`** y las lecturas se eliminan a los 90 días.

## Seguridad y datos personales
- **Usuarios y roles** (`/api/auth/login`, sesión de 12 h, bloqueo de 15 min tras 5 intentos fallidos, contraseñas con scrypt): `admin` (todo, usuarios, auditoría, precios, supresión), `analista` (solicitudes, verificaciones, contratos, compra), `servicio` (centros, citas, actas, inspecciones), `inspector` (inspecciones), `contador` (solo contabilidad).
- **Bitácora de auditoría** (`/api/admin/audit`): logins, accesos a datos de una solicitud, decisiones, contratos, compras, cambios de precios y usuarios.
- **Archivos cifrados en reposo** con AES-256-GCM (clave `FILE_ENC_KEY`); se sirven descifrados por URL firmada de 15 min. No hay rotación de clave automática.
- **Retención/supresión:** borradores > 30 días se eliminan; solicitudes rechazadas > 180 días se anonimizan y se borran sus archivos (diario y manual desde Auditoría); supresión a solicitud del titular `POST /api/admin/applications/:id/erase`. Nunca se tocan solicitudes con contrato. **Plazos a validar con asesoría legal.**

## Firma electrónica (DocuSign)
Flujo: el solicitante acepta cada autorización → el backend genera el PDF y crea el sobre (firma embebida, `clientUserId`) → redirige a DocuSign → al volver, el backend **consulta a DocuSign** que el sobre esté `completed` (no confía en la URL), descarga el PDF firmado y el certificado, registra los consentimientos con el `envelopeId` y envía la solicitud. El webhook de Connect (`POST /api/webhooks/docusign`, HMAC obligatorio) hace lo mismo si el usuario cierra el navegador.

Configuración (JWT Grant): `DOCUSIGN_INTEGRATION_KEY`, `DOCUSIGN_USER_ID`, `DOCUSIGN_ACCOUNT_ID`, `DOCUSIGN_PRIVATE_KEY` (PEM RSA; `\n` permitido), `DOCUSIGN_CONNECT_HMAC_KEY`; datos del contrato: `COMPANY_REP_NAME`, `COMPANY_ADDRESS`, `COMPANY_SIGNER_EMAIL`; sandbox por defecto (`DOCUSIGN_AUTH_HOST=account-d.docusign.com`, `DOCUSIGN_BASE_URL=https://demo.docusign.net/restapi`); en producción `account.docusign.com` y el `base_uri` de la cuenta. Hay que otorgar el consentimiento de impersonación una vez, activar Connect con HMAC y apuntarlo a `<BASE_URL>/api/webhooks/docusign`. `DOCUSIGN_SIMULATE=1` simula la firma **solo en desarrollo** (el panel la marca como SIMULADA). Sin configuración ni simulación, la solicitud no puede enviarse.

## Pendientes (requieren credenciales, contratos o datos externos)
- **Wompi:** llaves y URL de eventos.
- **DocuSign:** credenciales de la cuenta, consentimiento JWT y Connect con HMAC (la integración está probada contra un DocuSign simulado, no contra el servicio real).
- **Verificaciones externas** (Policía, Contraloría, Procuraduría, SIMIT, DataCrédito): convenio/proveedor; integrar en `backend/src/providers.js`. Hoy se registran manualmente.
- **Revisión legal** de `backend/src/legal.js` y del **modelo de contrato** (`backend/src/contract-pdf.js`, con cláusulas entre corchetes por definir: seguros, número de semanas de mora, domicilio contractual), plazos de retención y tasa frente a usura.
- **Datos oficiales** de especificaciones técnicas y plan de mantenimiento.
- **RAG:** (1) cargar los documentos reales (los de contratos solo tras revisión legal) y el acta de entrega del vehículo del contrato (hoy no se genera por sistema: se carga por contrato); (2) definir `LLM_API_KEY` (la integración se probó contra un servidor simulado, no contra el servicio real) y revisar con asesoría jurídica el envío de fragmentos a un proveedor de IA (transmisión de datos, Ley 1581); (3) recuperación híbrida con embeddings (hoy es léxica BM25: no encuentra sinónimos sin términos en común); (4) evaluar calidad con un conjunto de preguntas reales antes de exponerlo.
- **Contabilidad:** plan de cuentas **referencial** (validar/mapear con el contador), tasa y base del IVA, tratamiento de la opción de compra (hoy las cuotas se llevan a ingreso diferido `270505`; falta definir si es arrendamiento operativo/financiero y la venta del vehículo, NIIF 16), repuestos a cargo del cliente (hoy se contabilizan por cobrar al costo y **no generan cargo en el estado de cuenta**), costo promedio ponderado del inventario, **facturación electrónica DIAN** (requiere proveedor tecnológico y credenciales), integración con software contable (Siigo/World Office; hoy exportación CSV) y retenciones/impuestos.
- **Apps móviles:** ver `mobile/README.md` (cuentas de tiendas, push, pruebas en dispositivo).
- **Inventario de repuestos:** los SKU son códigos internos, y costos/garantías son valores referenciales sembrados; reemplazar con el listado oficial (números de parte OEM, garantías del fabricante) y cargar existencias reales.
- **Integraciones (contratos, no servicios reales):** los adaptadores salientes (verificación, marketplace) y la consulta de transacciones Wompi se probaron contra servidores simulados que siguen el contrato documentado en `backend/src/integrations.js`; el contrato real de cada proveedor (identidad/antecedentes/SIMIT, marketplace, gateway de telemetría) y la forma exacta de la API de Wompi deben validarse con sus credenciales/documentación. El mapeo SKU interno ↔ proveedor del marketplace está por definir.
- **Telemetría:** la ubicación es dato personal; requiere autorización específica del conductor (añadir a `legal.js`) y revisión de finalidad/retención.
- **Cobranza:** el playbook (`backend/src/collections.js`) es referencial; validar con asesoría jurídica (Ley 2300 de 2023, Ley 1581 de 2012; no hay inmovilización remota). Faltan notificaciones automáticas (push/SMS/correo) de cobro.
- **Conciliación:** hoy cruza el reporte de transacciones de Wompi con el sistema; falta conciliación bancaria (extracto), liquidaciones y comisiones de Wompi, y el formato de columnas se acepta por alias (confirmar con un reporte real).

## Límites actuales
- Identidad: revisión visual manual (sin biometría/liveness ni Registraduría); el GPS del navegador puede falsearse.
- Cargas en tránsito pasan por un archivo temporal sin cifrar hasta que se procesan (se borra siempre al terminar).
- Sin 2FA para el personal; sin HTTPS propio (usar proxy/TLS).
- Precios del plan comercial en `backend/src/db.js` son los acordados; especificaciones y mantenimiento son referenciales.
