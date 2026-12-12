import React, { useState } from 'react';
import { useRouter } from 'expo-router';
import { Async, Button, Card, ErrorText, H, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

export default function Inspeccion() {
  const { api } = useSession(), router = useRouter();
  const u = useAsync(() => api.units(), [api]);
  const [err, setErr] = useState<string | null>(null);
  const open = async (unitId: number, kind: 'entrada' | 'salida') => {
    setErr(null);
    try { const r = await api.openInspection({ unitId, kind }); router.push(`/inspeccion/${r.id}`); } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo abrir'); }
  };
  return (
    <Screen onRefresh={u.reload} refreshing={u.loading}>
      <T muted>Evidencia obligatoria tipo aseguradora: 4 esquinas, VIN, capó, baúl, odómetro, tablero apagado/encendido, video en modo D y video de cámaras en la tablet.</T>
      <ErrorText error={err} />
      <Async state={u}>{(units) => (<>
        {units.map((x) => (
          <Card key={x.id}>
            <Row left={<><H>{x.plate}</H><T muted>{x.model} · {x.status}</T></>} />
            <Button title="Inspección de entrada" kind="ghost" onPress={() => open(x.id, 'entrada')} />
            <Button title="Inspección de salida" kind="ghost" onPress={() => open(x.id, 'salida')} />
          </Card>
        ))}
      </>)}</Async>
    </Screen>
  );
}
