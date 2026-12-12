import React from 'react';
import { Async, Button, Card, H, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { dateEs } from '@rentatoo/core';
import { useSession } from '../../src/session';

/** Control: estado de conciliación/auditoría de pagos y sesión. El detalle (carga de reportes, resolución) está en la web de administración. */
export default function Control() {
  const { api, me, signOut } = useSession();
  const r = useAsync(() => api.reconciliation().catch(() => null), [api]);
  return (
    <Screen onRefresh={r.reload} refreshing={r.loading}>
      <Card><T bold>{me?.name}</T><T muted>{me?.email} · {me?.role}</T></Card>
      <Async state={r}>{(d) => (
        <Card>
          <H>Conciliación de pagos</H>
          {!d ? <T muted>Tu rol no tiene acceso al módulo de conciliación.</T> : <>
            <Row left={<T>Integridad pagos ↔ estado de cuenta</T>} right={<Pill text={d.integrityOk ? 'sin hallazgos' : `${d.integrityFindings} hallazgos`} kind={d.integrityOk ? 'ok' : 'bad'} />} />
            <T muted>{d.lastRun ? `Última conciliación: ${dateEs(d.lastRun.created_at.slice(0, 10))}` : 'Aún no hay conciliaciones con reporte de Wompi.'}</T>
            {Object.entries(d.open).map(([k, v]) => <Row key={k} left={<T>Diferencias abiertas · {k}</T>} right={<T bold>{v}</T>} />)}
            {Object.keys(d.open).length === 0 && <T muted>Sin diferencias abiertas.</T>}
          </>}
        </Card>
      )}</Async>
      <Button title="Cerrar sesión" kind="ghost" onPress={signOut} />
    </Screen>
  );
}
