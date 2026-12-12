import React, { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { COVERAGE_LABEL, money } from '@rentatoo/core';
import { Async, Button, Card, ErrorText, H, Input, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

export default function Acta() {
  const { id } = useLocalSearchParams<{ id: string }>(), { api } = useSession();
  const a = useAsync(() => api.act(Number(id)), [api, id]);
  const [name, setName] = useState(''), [err, setErr] = useState<string | null>(null);
  return (
    <Screen>
      <Async state={a}>{(x) => (<>
        <Card>
          <H>{x.number}</H><T muted>{x.scheduled_at.replace('T', ' ')} · {x.center} · {x.plate}</T>
          <H>Servicios</H>{x.services.map((s, i) => <Row key={i} left={<T>{s.name}</T>} right={<T>{money(s.cost)}</T>} />)}
          {x.parts.length > 0 && <><H>Repuestos</H>{x.parts.map((p) => <Row key={p.partId} left={<><T>{p.qty} × {p.name}</T><T muted>{COVERAGE_LABEL[p.coverage]}</T></>} right={<T>{p.lineCost ? money(p.lineCost) : '—'}</T>} />)}</>}
          <Row left={<T bold>Total a cargo del cliente</T>} right={<T bold>{money(x.total)}</T>} />
          {x.observations && <T muted>{x.observations}</T>}
        </Card>
        {x.customer_signed_at ? <T muted>Firmada el {x.customer_signed_at}</T> : (
          <Card>
            <T>Para firmar escribe tu nombre completo, igual que en tu contrato.</T>
            <Input value={name} onChangeText={setName} placeholder="Nombre completo" autoCapitalize="words" />
            <ErrorText error={err} />
            <Button title="Firmar acta" onPress={async () => { setErr(null); try { await api.signAct(x.id, name); await a.reload(); } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo firmar'); } }} />
          </Card>
        )}
      </>)}</Async>
    </Screen>
  );
}
