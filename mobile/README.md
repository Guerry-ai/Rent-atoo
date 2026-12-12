# Apps móviles (Android + iOS)

Dos apps con **React Native + Expo (expo-router)**, un solo código para Android e iOS:

| App | Carpeta | Usuario | Funciones |
|---|---|---|---|
| Rent-atoo Conductor | `apps/driver` | Conductor con contrato (código de acceso del portal) | Estado de cuenta y pago (Wompi/PSE en navegador del sistema), contrato y firma DocuSign, agenda de citas y programación anual, repuestos de su vehículo con garantía y disponibilidad por centro, asistente (RAG), actas con firma |
| Rent-atoo Taller | `apps/service` | Personal `servicio` / `inspector` / `admin` (correo + contraseña) | Agenda del centro, generación de actas con repuestos (descuenta stock), inventario y movimientos de stock, inspección con evidencia por cámara (12 evidencias: fotos y videos), asistente con manuales de taller |

El backend de contabilidad es el módulo `accounting` del servidor (ver README principal); no tiene app móvil: se opera desde el panel web (rol `contador`).

## Estructura
- `packages/core`: cliente tipado de la API (conductor y servicio), manejo de errores/401, formatos. **Probado contra el backend real** (`npm test`).
- `packages/ui`: componentes y tema compartidos.
- `apps/driver` (incluye **Pagos**: historial Wompi y verificación de pendientes), `apps/service`, `apps/manager` (**app gerencial**: cartera vencida por conductor, acciones por parte con seguimiento y estado de conciliación; roles `gerente`, `analista`, `admin`): pantallas (rutas en `app/`).

## Ejecutar
```bash
cd mobile && npm install
export EXPO_PUBLIC_API_URL=https://api.tu-dominio.co    # https obligatorio en producción
npm run typecheck && npm test
cd apps/driver && npx expo install --fix                 # alinea versiones nativas con el SDK (requiere acceso a api.expo.dev)
npx expo start                                           # Expo Go/emulador; para cámara y SecureStore reales usa un dev build
```
Builds para tiendas: `eas build -p android|ios` (requiere cuenta Expo/EAS, Apple Developer y Google Play).

## Estado de verificación
- `tsc` sin errores en core, ui y ambas apps; **bundle Metro exportado** para Android e iOS de las tres apps; 5 pruebas de integración del cliente contra el backend (flujo conductor y flujo taller con acta, stock e inspección).
- **No verificado en dispositivo ni emulador** (no hay Android SDK ni Xcode en el entorno de desarrollo): cámara, grabación de video, SecureStore, apertura de Wompi/DocuSign y navegación deben probarse en equipos reales antes de publicar.

## Pendientes (requieren cuentas, credenciales o decisiones)
- Cuentas de Apple Developer y Google Play; identificadores `co.rentatoo.driver` / `co.rentatoo.service` / `co.rentatoo.manager` son provisionales; íconos y splash (no hay arte).
- Notificaciones push (recordatorio de cuota/cita): requieren FCM/APNs y un endpoint de registro de dispositivos en el backend (no implementado).
- Enlaces universales / deep links del portal (`portal.html?t=`) y lector de QR para el código de acceso (hoy se pega).
- Solicitud y KYC del aspirante dentro de la app (hoy es la web `aplicar.html`; el conductor ya con contrato usa la app).
- Seguridad móvil adicional: biometría para abrir la app, detección de root/jailbreak, pinning de certificado, cierre automático por inactividad.
- Subida de video en conexiones lentas: reintentos y cola offline (hoy una subida fallida se repite manualmente).
- Accesibilidad, textos legales de tienda y política de privacidad.

## Novedades (crecimiento)
- Conductor: pestaña **Mi plan** (estado del pago automático y cancelación, avisos por WhatsApp/push, ingresos y Club ATOO). La **inscripción del pago automático** requiere la tokenización de tarjeta de Wompi en la app (SDK/WebView): hoy se hace desde el portal web. El registro del token push usa `api.registerPushToken` (falta integrar `expo-notifications` y las credenciales FCM/APNs).
- Gerencia: pestaña **Riesgo** (probabilidad de mora con factores y acción preventiva, alertas antirrobo abiertas).
