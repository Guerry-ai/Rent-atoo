import React from 'react';
import { useRouter } from 'expo-router';
import { Async, Button, Card, H, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

export default function Agenda() {
  const { api, me, signOut } = useSession(), router = useRouter();
  const a = useAsync(() => api.appointments(), [api]);
  return (
    <Screen onRefresh={a.reload} refreshing={a.loading}>
      <T muted>{me?.name} · {me?.role}</T>
      <Async state={a}>{(list) => (<>
        {list.length === 0 && <Card><T muted>No hay citas.</T></Card>}
        {list.map((x) => (
          <Card key={x.id}>
            <Row left={<><H>{x.plate}</H><T muted>{x.full_name}</T></>} right={<Pill text={x.status} kind={x.status === 'completada' ? 'ok' : x.status === 'cancelada' ? 'bad' : 'warn'} />} />
            <T muted>{x.scheduled_at.replace('T', ' ')} · {x.center} · {x.type.replace('_', ' ')}</T>
            {x.status === 'programada' && <Button title="Marcar en taller" kind="ghost" onPress={async () => { await api.setAppointmentStatus(x.id, 'en_taller'); await a.reload(); }} />}
            {!x.act_id && x.status !== 'cancelada' && <Button title="Generar acta" onPress={() => router.push(`/acta/${x.id}`)} />}
          </Card>
        ))}
      </>)}</Async>
      <Button title="Cerrar sesión" kind="danger" onPress={signOut} />
    </Screen>
  );
}
