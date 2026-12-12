import React from 'react';
import { useRouter } from 'expo-router';
import { money, dateEs } from '@rentatoo/core';
import { Async, Button, Card, H, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

const tone = (stage: string) => (stage === 'preventivo' || stage === 'temprana' ? 'warn' : 'bad') as 'warn' | 'bad';

/** Cartera vencida por conductor, ordenada por antigüedad de la mora. */
export default function Cartera() {
  const { api } = useSession(), router = useRouter();
  const p = useAsync(() => api.portfolio(), [api]);
  return (
    <Screen onRefresh={p.reload} refreshing={p.loading}>
      <Async state={p}>{(d) => (<>
        <Card>
          <T muted>Cartera vencida al {dateEs(d.asOf)}</T><H>{money(d.kpis.overdueTotal)}</H>
          <Row left={<T>Conductores en mora</T>} right={<T bold>{d.kpis.driversInArrears} / {d.kpis.activeContracts} ({(d.kpis.arrearsRate * 100).toFixed(1)}%)</T>} />
          <Row left={<T>Recaudo / facturado</T>} right={<T bold>{(d.kpis.collectionRate * 100).toFixed(1)}%</T>} />
        </Card>
        <Card>
          <H>Por etapa</H>
          {d.stages.map((s) => <Row key={s.id} left={<T>{s.label}</T>} right={<T bold>{d.byStage[s.id]?.drivers ?? 0} · {money(d.byStage[s.id]?.amount ?? 0)}</T>} />)}
        </Card>
        {d.rows.length === 0 && <T muted>Sin cartera vencida.</T>}
        {d.rows.map((r) => (
          <Card key={r.contractId}>
            <Row left={<><T bold>{r.holder} · {r.plate}</T><T muted>{r.overdueDays} días · último pago {r.lastPayment ? `${dateEs(r.lastPayment.date)} (${money(r.lastPayment.amount)})` : 'sin pagos'}</T></>}
              right={<><T bold>{money(r.overdue)}</T><Pill text={r.stageLabel} kind={tone(r.stage)} /></>} />
            <T muted>{r.openActions} acciones abiertas · {r.pendingPayments} pagos pendientes</T>
            <Button title="Ver conductor y acciones" kind="ghost" onPress={() => router.push(`/conductor/${r.contractId}`)} />
          </Card>
        ))}
      </>)}</Async>
    </Screen>
  );
}
