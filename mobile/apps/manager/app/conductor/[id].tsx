import React, { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { type CollectionParty, money, dateEs } from '@rentatoo/core';
import { Async, Button, Card, ErrorText, H, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

/** Detalle del conductor: mora, pagos recientes y acciones sugeridas por cada parte (registrables y con seguimiento). */
export default function Conductor() {
  const { id } = useLocalSearchParams<{ id: string }>(), cid = Number(id);
  const { api } = useSession();
  const d = useAsync(() => api.driver(cid), [api, cid]);
  const [err, setErr] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => { setErr(null); try { await f(); await d.reload(); } catch (e) { setErr(e instanceof Error ? e.message : 'Error'); } };
  return (
    <Screen onRefresh={d.reload} refreshing={d.loading}>
      <Async state={d}>{(x) => (<>
        <Card>
          <H>{x.contract.full_name}</H><T muted>{x.contract.plate} · {x.contract.model} · {x.contract.phone ?? 'sin teléfono'}</T>
          {x.delinquency ? <><T muted>Vencido</T><H>{money(x.delinquency.overdue)}</H><Pill text={`${x.delinquency.stageLabel} · ${x.delinquency.overdueDays} días`} kind="bad" /></> : <Pill text="Al día" kind="ok" />}
          <Row left={<T>Semanas cubiertas</T>} right={<T bold>{x.weeksCovered}</T>} />
          {x.telemetry && <T muted>Telemetría: {dateEs(x.telemetry.ts.slice(0, 10))} · {x.telemetry.odometer ?? '—'} km</T>}
          <ErrorText error={err} />
        </Card>
        <Card>
          <H>Acciones sugeridas por parte</H>
          {x.suggested.length === 0 && <T muted>Sin mora: no hay acciones.</T>}
          {x.suggested.map((s) => (
            <Card key={s.party}>
              <T bold>{s.label}</T>
              {s.actions.map((a) => <Button key={a} title={`Registrar: ${a}`} kind="ghost" onPress={() => run(() => api.logAction({ contractId: cid, party: s.party as CollectionParty, type: a }))} />)}
            </Card>
          ))}
          <T muted>Referencial: validar con asesoría jurídica (Ley 2300 de 2023 sobre contacto de cobro; Ley 1581 de 2012).</T>
        </Card>
        <Card>
          <H>Seguimiento</H>
          {x.actions.length === 0 && <T muted>Sin acciones registradas.</T>}
          {x.actions.map((a) => (
            <Row key={a.id} left={<><T>{a.type}</T><T muted>{a.party} · {a.created_by}</T></>} right={a.status === 'abierta' ? <Button title="Hecha" kind="ghost" onPress={() => run(() => api.closeAction(a.id, 'hecha'))} /> : <Pill text={a.status} kind="info" />} />
          ))}
        </Card>
        <Card>
          <H>Pagos recientes</H>
          {x.payments.slice(0, 8).map((p) => <Row key={p.reference} left={<><T>{money(p.amount)}</T><T muted>{p.reference}</T></>} right={<Pill text={p.status} kind={p.status === 'aprobado' ? 'ok' : p.status === 'pendiente' ? 'warn' : 'bad'} />} />)}
        </Card>
      </>)}</Async>
    </Screen>
  );
}
