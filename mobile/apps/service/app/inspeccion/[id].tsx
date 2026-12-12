import React, { useState } from 'react';
import { Alert } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Async, Button, Card, ErrorText, H, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

export default function Evidencia() {
  const { id } = useLocalSearchParams<{ id: string }>(), { api } = useSession(), router = useRouter();
  const v = useAsync(() => api.inspection(Number(id)), [api, id]);
  const [err, setErr] = useState<string | null>(null);

  const capture = async (slot: string, type: 'image' | 'video') => {
    setErr(null);
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) throw new Error('Permite el acceso a la cámara para registrar la evidencia.');
      const r = await ImagePicker.launchCameraAsync({ mediaTypes: type === 'video' ? ['videos'] : ['images'], quality: 0.8, videoMaxDuration: 120 });
      if (r.canceled || !r.assets[0]) return;
      const a = r.assets[0];
      // Se sube el archivo capturado en el momento (no desde la galería): la hora de captura queda registrada en el servidor.
      await api.uploadEvidence(Number(id), slot, { uri: a.uri, name: a.fileName ?? `${slot}.${type === 'video' ? 'mp4' : 'jpg'}`, type: a.mimeType ?? (type === 'video' ? 'video/mp4' : 'image/jpeg') });
      await v.reload();
    } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo subir la evidencia'); }
  };

  const finish = async () => {
    setErr(null);
    try { await api.completeInspection(Number(id)); router.back(); } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo cerrar la inspección'); }
  };

  return (
    <Screen onRefresh={v.reload} refreshing={v.loading}>
      <Async state={v}>{(i) => (<>
        <Card><H>Inspección de {i.kind} #{i.id}</H><T muted>Faltan {i.missing.length} de {i.slots.length} evidencias.</T></Card>
        {i.slots.map((s) => (
          <Card key={s.id}>
            <Row left={<T>{s.label}</T>} right={<Pill text={s.media ? 'Listo' : 'Falta'} kind={s.media ? 'ok' : 'warn'} />} />
            {i.status === 'abierta' && <Button title={s.media ? 'Repetir' : s.type === 'video' ? 'Grabar video' : 'Tomar foto'} kind="ghost" onPress={() => capture(s.id, s.type)} />}
          </Card>
        ))}
        <ErrorText error={err} />
        {i.status === 'abierta' && <Button title="Cerrar inspección" disabled={i.missing.length > 0} onPress={() => Alert.alert('Cerrar inspección', 'Una vez cerrada no se puede modificar.', [{ text: 'Cancelar', style: 'cancel' }, { text: 'Cerrar', onPress: () => { void finish(); } }])} />}
      </>)}</Async>
    </Screen>
  );
}
