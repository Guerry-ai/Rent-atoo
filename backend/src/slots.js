// Evidencia obligatoria de inspección (estilo aseguradoras) para cada entrada/salida del vehículo.
export const SLOTS = [
  { id: 'esquina_delantera_izq', label: 'Esquina delantera izquierda (ángulo 45°)', type: 'image' },
  { id: 'esquina_delantera_der', label: 'Esquina delantera derecha (ángulo 45°)', type: 'image' },
  { id: 'esquina_trasera_izq', label: 'Esquina trasera izquierda (ángulo 45°)', type: 'image' },
  { id: 'esquina_trasera_der', label: 'Esquina trasera derecha (ángulo 45°)', type: 'image' },
  { id: 'vin_parabrisas', label: 'VIN visible a través del parabrisas (frente al volante)', type: 'image' },
  { id: 'capot_abierto', label: 'Capó delantero abierto (compartimento)', type: 'image' },
  { id: 'baul_abierto', label: 'Baúl abierto', type: 'image' },
  { id: 'odometro', label: 'Odómetro y nivel de batería', type: 'image' },
  { id: 'interior_tablero_apagado', label: 'Interior antes de encender: LEDs/testigos del tablero', type: 'image' },
  { id: 'interior_tablero_encendido', label: 'Interior encendido: tablero y testigos', type: 'image' },
  { id: 'video_prueba_drive', label: 'Video prueba en modo D (Drive)', type: 'video' },
  { id: 'video_tablet_camaras', label: 'Video recorrido en la tablet: imágenes de todas las cámaras', type: 'video' },
];
export const SLOT_IDS = SLOTS.map((s) => s.id);
