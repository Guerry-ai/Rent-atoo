import React, { useState } from 'react';
import { useRouter } from 'expo-router';
import { dateEs } from '@rentatoo/core';
import { Async, Button, Card, ErrorText, H, Input, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

const TYPES = [['mantenimiento_programado', 'Mantenimiento'], ['revision', 'Revisión'], ['reparacion', 'Reparación']] as const;
const kind = (s: string) => (s === 'realizado' ? 'ok' : s === 'vencido' ? 'bad' : 'warn');

export default function Servicio() {
  const { api } = useSession(), router = useRouter();
  const m = useAsync(() => api.maintenance(), [api]);
  const [center, setCenter] = useState<number | null>(null), [type, setType] = useState<string>(TYPES[0][0]), [when, setWhen] = useState(''), [err, setErr] = useState<string | null>(null);

  const book = async (centers: { id: number }[]) => {
    setErr(null);
    try {
      const c = center ?? centers[0]?.id; if (!c) throw new Error('No hay centros de servicio disponibles');
      if (!/^\d{4}-\d{2}-\d{2} \d{2}:(00|30)$/.test(when.trim())) throw new Error('Usa el formato AAAA-MM-DD HH:00 (o :30), p. ej. 2026-03-18 09:00');
      await api.book({ centerId: c, scheduledAt: when.trim().replace(' ', 'T'), type }); setWhen(''); await m.reload();
    } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo agendar'); }
  };

  return (
    <Screen onRefresh={m.reload} refreshing={m.loading}>
      <Async state={m}>{(d) => (<>
        <Card>
          <H>Agendar cita</H>
          <T muted>Centro de servicio</T>
          {d.centers.map((c) => <Button key={c.id} title={`${c.name} · ${c.city}`} kind={(center ?? d.centers[0]?.id) === c.id ? 'primary' : 'ghost'} onPress={() => setCenter(c.id)} />)}
          <T muted>Tipo de servicio</T>
          {TYPES.map(([id, l]) => <Button key={id} title={l} kind={type === id ? 'primary' : 'ghost'} onPress={() => setType(id)} />)}
          <Input value={when} onChangeText={setWhen} placeholder="AAAA-MM-DD HH:00" autoCapitalize="none" />
          <ErrorText error={err} />
          <Button title="Agendar" onPress={() => book(d.centers)} />
        </Card>
        <Card>
          <H>Mis citas</H>
          {d.appointments.length === 0 && <T muted>Aún no tienes citas.</T>}
          {d.appointments.map((a) => (
            <Row key={a.id} left={<><T>{a.type.replace('_', ' ')} · {a.center}</T><T muted>{a.scheduled_at.replace('T', ' ')}</T></>}
              right={<><Pill text={a.status} kind={a.status === 'completada' ? 'ok' : a.status === 'cancelada' ? 'bad' : 'warn'} />
                {a.act_id ? <Button title="Ver acta" kind="ghost" onPress={() => router.push(`/acta/${a.act_id}`)} /> : a.status === 'programada' ? <Button title="Cancelar" kind="ghost" onPress={async () => { await api.cancel(a.id); await m.reload(); }} /> : null}</>} />
          ))}
        </Card>
        {d.schedule.map((y) => (
          <Card key={y.year}>
            <H>Programación año {y.year}</H>
            {y.items.map((i) => <Row key={`${i.planId}-${i.dueDate}`} left={<><T>{i.name}</T><T muted>{dateEs(i.dueDate)}{i.intervalKm ? ` · cada ${i.intervalKm.toLocaleString('es-CO')} km` : ''}</T></>} right={<Pill text={i.status} kind={kind(i.status)} />} />)}
          </Card>
        ))}
      </>)}</Async>
    </Screen>
  );
}
