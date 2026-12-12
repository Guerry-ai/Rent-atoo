import React, { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { COVERAGE_LABEL, type ActInput, type Coverage } from '@rentatoo/core';
import { Async, Button, Card, ErrorText, H, Input, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

const NEXT: Record<Coverage, Coverage> = { garantia: 'mantenimiento', mantenimiento: 'cliente', cliente: 'garantia' };
interface Line { partId: number; name: string; qty: number; coverage: Coverage }
const int = (s: string) => (s.trim() === '' ? undefined : Number.parseInt(s, 10));

export default function ActaForm() {
  const { id } = useLocalSearchParams<{ id: string }>(), { api } = useSession(), router = useRouter();
  const ctx = useAsync(async () => { const ap = (await api.appointments()).find((x) => x.id === Number(id)); if (!ap) throw new Error('Cita no encontrada'); return { ap, parts: await api.parts({ vehicle: ap.vehicle_id }) }; }, [api, id]);
  const [oi, setOi] = useState(''), [oo, setOo] = useState(''), [bi, setBi] = useState(''), [bo, setBo] = useState(''), [svc, setSvc] = useState(''), [obs, setObs] = useState(''), [rb, setRb] = useState('');
  const [lines, setLines] = useState<Line[]>([]), [q, setQ] = useState(''), [err, setErr] = useState<string | null>(null);

  const save = async () => {
    setErr(null);
    try {
      const services = svc.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x[0]).map(([name, cost]) => ({ name, cost: Number(cost) || 0 }));
      if (!services.length) throw new Error('Agrega al menos un servicio (uno por línea: nombre|costo)');
      const body: ActInput = { odometerIn: int(oi), odometerOut: int(oo), batteryIn: int(bi), batteryOut: int(bo), observations: obs || undefined, receivedBy: rb || undefined, services,
        parts: lines.map((l) => ({ partId: l.partId, qty: l.qty, coverage: l.coverage })) };
      await api.createAct(Number(id), body); router.back();
    } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo guardar el acta'); }
  };

  return (
    <Screen>
      <Async state={ctx}>{({ ap, parts }) => (<>
        <Card><H>{ap.plate}</H><T muted>{ap.full_name} · {ap.scheduled_at.replace('T', ' ')}</T></Card>
        <Card>
          <Input value={oi} onChangeText={setOi} placeholder="Odómetro de entrada (km)" keyboardType="number-pad" />
          <Input value={oo} onChangeText={setOo} placeholder="Odómetro de salida (km)" keyboardType="number-pad" />
          <Input value={bi} onChangeText={setBi} placeholder="Batería entrada %" keyboardType="number-pad" />
          <Input value={bo} onChangeText={setBo} placeholder="Batería salida %" keyboardType="number-pad" />
          <T muted>Servicios (uno por línea: nombre|costo)</T>
          <Input value={svc} onChangeText={setSvc} multiline numberOfLines={4} placeholder={'Revisión general|0\nLavado|20000'} style={{ minHeight: 90, textAlignVertical: 'top' }} />
        </Card>
        <Card>
          <H>Repuestos consumidos</H>
          {lines.map((l) => (
            <Row key={l.partId} left={<T>{l.name}</T>} right={<>
              <Button title={`${l.qty} ×`} kind="ghost" onPress={() => setLines(lines.map((x) => x.partId === l.partId ? { ...x, qty: x.qty % 9 + 1 } : x))} />
              <Button title={COVERAGE_LABEL[l.coverage]} kind="ghost" onPress={() => setLines(lines.map((x) => x.partId === l.partId ? { ...x, coverage: NEXT[x.coverage] } : x))} />
              <Button title="Quitar" kind="danger" onPress={() => setLines(lines.filter((x) => x.partId !== l.partId))} /></>} />
          ))}
          <Input value={q} onChangeText={setQ} placeholder="Buscar repuesto compatible" />
          {q.length >= 2 && parts.filter((p) => `${p.name} ${p.sku}`.toLowerCase().includes(q.toLowerCase()) && !lines.some((l) => l.partId === p.id)).slice(0, 6).map((p) => {
            const here = p.stock.find((s) => s.centerId === ap.center_id)?.qty ?? 0;
            return <Row key={p.id} left={<><T>{p.name}</T><T muted>{p.sku} · en este centro: {here}</T></>} right={<Button title="Agregar" kind="ghost" onPress={() => { setLines([...lines, { partId: p.id, name: p.name, qty: 1, coverage: p.category === 'garantia' ? 'garantia' : 'mantenimiento' }]); setQ(''); }} />} />;
          })}
        </Card>
        <Card>
          <Input value={obs} onChangeText={setObs} placeholder="Observaciones" multiline />
          <Input value={rb} onChangeText={setRb} placeholder="Recibe (nombre)" />
          <ErrorText error={err} />
          <Button title="Guardar acta" onPress={save} />
        </Card>
      </>)}</Async>
    </Screen>
  );
}
