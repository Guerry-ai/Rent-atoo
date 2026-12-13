# Pendientes que dependen de ti (y cómo cerrarlos)

Lo que se podía construir sin cuentas, credenciales ni decisiones externas ya está hecho y probado. Esto es lo que falta, en orden sugerido.

## 1. Poner el sistema en línea (1–2 días)
- [ ] Servidor con Docker y HTTPS (proxy: Caddy/Nginx/Cloudflare). Copiar `.env.example` → `.env` y llenar `FILE_ENC_KEY`, `URL_SECRET`, `METRICS_TOKEN`, `BASE_URL` (https), datos de la empresa. **Respaldar `FILE_ENC_KEY` fuera del servidor.**
- [ ] `docker compose up -d`; el arranque valida la configuración y se niega a iniciar con errores en producción.
- [ ] Sacar los respaldos (`/data/backups`) a almacenamiento externo (S3/Drive) y probar una restauración.
- [ ] Prometheus/Grafana o similar contra `/metrics` (`Authorization: Bearer $METRICS_TOKEN`).

## 2. Cuentas y credenciales
| Servicio | Qué hacer | Variables |
|---|---|---|
| Wompi | Crear cuenta, llaves sandbox, URL de eventos `<BASE_URL>/api/webhooks/wompi`; **verificar en sandbox** pago, cobro recurrente (`payment_sources` + `recurrent`) y webhook; luego producción | `WOMPI_*` |
| DocuSign | Integration key, usuario, consentimiento JWT, Connect con HMAC | `DOCUSIGN_*` |
| WhatsApp (Meta) | Número en WhatsApp Business Cloud API; crear y aprobar plantillas `ra_cuota_proxima`, `ra_cita_24h`, `ra_repuesto_en_camino`, `ra_pago_aprobado`, `ra_mora`, `ra_riesgo_alto` (idioma `es`, un parámetro de cuerpo) | `WHATSAPP_*` |
| Correo | Proveedor transaccional (SES/SendGrid/Postmark) con un endpoint HTTP compatible `POST {from,to,subject,text}` (o adaptar `makeEmail`) | `EMAIL_*` |
| Verificaciones | Proveedor de antecedentes/SIMIT/DataCrédito y de biometría con liveness que cumpla `POST /verify` y `POST /biometric` (ver `/api/v1/openapi.json`, `x-outbound-contracts`) | `CHECKS_API_*` |
| Marketplace ATOO | Exponer `GET /parts/search` y `POST /orders` según el contrato | `MARKETPLACE_API_*` |
| LLM | Clave para el asistente RAG | `LLM_API_KEY` |
| Apps | Cuentas Apple Developer y Google Play; proyecto EAS (poner `extra.eas.projectId` en `app.json` de cada app), credenciales FCM/APNs | ver `mobile/README.md` |

## 3. Revisión legal (abogado)
- Textos de autorizaciones (`backend/src/legal.js`): datos, centrales de riesgo, telemetría antirrobo, analítica, **cobro digital por WhatsApp/correo**, juramento.
- Contrato (`backend/src/contract-pdf.js`): cláusulas entre corchetes, DÉCIMA (telemetría), UNDÉCIMA (predictivo), DUODÉCIMA (cobro digital), mora y terminación.
- Mandato de **débito automático** (`autopay.js`) y límites de cobranza (Ley 2300, horarios y frecuencia).
- Uso del modelo de riesgo y de la decisión asistida (sin rechazo automático; explicabilidad).
- Decisión sobre inmovilización remota: hoy **no existe**; requiere cláusula, gateway certificado y concepto jurídico.
- Protocolo de hurto con aseguradora y autoridad.

## 4. Datos que solo tú tienes
- [ ] Especificaciones oficiales y plan de mantenimiento del fabricante; listado de repuestos con **números OEM** (carga por CSV en Admin → OEM).
- [ ] Costo real de compra de cada unidad (hoy supuesto `UNIT_COST_RATIO`) para TCO/TIR.
- [ ] Patrones de VIN (`WMI`+`VDS`) de los modelos que atenderá el marketplace abierto.
- [ ] Plan de cuentas validado por el contador; IVA y tratamiento contable de la opción de compra.
- [ ] Documentos reales para el RAG (manuales, contratos tras revisión legal, fichas técnicas).

## 5. Hardware y alianzas
- [ ] Dispositivo/gateway de telemetría que envíe a `POST /api/v1/telemetry` (`soc`, `soh`, ubicación, `events`, odómetro) con clave de API.
- [ ] Convenios: aseguradoras (SOAT/seguros), entidad financiera (microcrédito), talleres aliados, proveedores de repuestos.
- [ ] Facturación electrónica (DIAN) de ventas a terceros y de la renta.

## 6. Cuando haya historial real
- [ ] Entrenar el modelo de mora: Panel → Riesgo y decisión → «Entrenar modelo» (necesita ≥100 muestras con ≥10 casos de cada clase; revisar el AUC reportado).
- [ ] Revisar las reglas de decisión asistida (`decision.js`, `DEFAULT_RULES`) con datos reales antes de activar `AUTO_APPROVE=1`.
- [ ] Calibrar el residual (`cfg.economics.residual`) con precios de mercado.

## 7. Evolución técnica (cuando el volumen lo exija)
- Migrar de SQLite a PostgreSQL (el SQL usa `node:sqlite`; hay que portar `db.js` y las consultas), archivos a S3 y secretos a un gestor. No está hecho.
- 2FA para el personal; app móvil: inscripción de autopago con el SDK de Wompi.
