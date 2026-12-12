import React, { useState } from 'react';
import { dateEs } from '@rentatoo/core';
import { Async, Button, Card, ErrorText, H, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

/** Mi conducción: indicador, recomendaciones, servicios previstos y repuestos en camino (domicilio o taller aliado). */
export default function Conduccion() {
  const { api } = useSession();
  const d = useAsync(() => api.driving(), [api]);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Screen onRefresh={d.reload} refreshing={d.loading}>
      <Async state={d}>{(x) => !x.authorized ? (
        <Card><H>Mi conducción</H><T muted>Disponible cuando firmes la autorización de analítica de conducción y mantenimiento predictivo.</T></Card>
      ) : (<>
        <Card>
          <T muted>Indicador de conducción · últimos {x.driving.days ?? 30} días</T>
          {x.driving.score == null ? <T muted>{x.driving.reason}</T> : <><H>{x.driving.score}/100</H><Pill text={x.driving.level ?? ''} kind={x.driving.level === 'bueno' ? 'ok' : x.driving.level === 'regular' ? 'warn' : 'bad'} /><T muted>{x.driving.km} km analizados</T></>}
          {x.driving.tips.map((t) => <T key={t.event} muted>• {t.tip}</T>)}
          {x.driving.score != null && x.driving.tips.length === 0 && <T muted>Buen manejo: sin hábitos para corregir.</T>}
          <T muted>Es un indicador de acompañamiento: no usa tu ubicación ni se usa para sancionarte.</T>
        </Card>
        <Card>
          <H>Próximos servicios</H>
          {x.nextServices.slice(0, 4).map((s) => <Row key={s.planId} left={<><T>{s.name}</T><T muted>Previsto por {s.dueBy}{s.dueKm ? ` (${s.dueKm.toLocaleString('es-CO')} km)` : ''}</T></>} right={<T bold>{dateEs(s.dueDate)}</T>} />)}
        </Card>
        <Card>
          <H>Repuestos en camino</H>
          <ErrorText error={err} />
          {x.partsOnTheWay.length === 0 && <T muted>Ninguno.</T>}
          {x.partsOnTheWay.map((o) => (
            <Card key={o.id}>
              <T bold>{o.part} ×{o.qty}</T><T muted>{o.status}{o.eta ? ` · llega ${dateEs(o.eta)}` : ''} · {o.deliveryMode === 'domicilio' ? 'A tu domicilio' : 'Taller aliado'}: {o.address}</T>
              {o.deliveryMode === 'domicilio' && <Button title="Ya lo recibí" kind="ghost" onPress={async () => { try { await api.confirmPartReceived(o.id); await d.reload(); } catch (e) { setErr(e instanceof Error ? e.message : 'Error'); } }} />}
            </Card>
          ))}
        </Card>
      </>)}</Async>
    </Screen>
  );
}
