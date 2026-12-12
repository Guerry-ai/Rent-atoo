import React, { useState } from 'react';
import * as WebBrowser from 'expo-web-browser';
import { money, dateEs } from '@rentatoo/core';
import { Async, Button, Card, ErrorText, H, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

const tone = (s: string) => (s === 'aprobado' ? 'ok' : s === 'pendiente' ? 'warn' : 'bad') as 'ok' | 'warn' | 'bad';

/** Historial de pagos del conductor (pasarela Wompi), con verificación de pagos pendientes. */
export default function Pagos() {
  const { api } = useSession();
  const h = useAsync(() => api.payments(), [api]);
  const [busy, setBusy] = useState<string | null>(null), [msg, setMsg] = useState<string | null>(null), [err, setErr] = useState<string | null>(null);
  const check = async (ref: string) => {
    setBusy(ref); setErr(null); setMsg(null);
    try { const r = await api.refreshPayment(ref); setMsg(r.status === 'aprobado' ? 'Pago aprobado y abonado a tu cuenta.' : `Estado en Wompi: ${r.status}`); await h.reload(); }
    catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo verificar'); } finally { setBusy(null); }
  };
  return (
    <Screen onRefresh={h.reload} refreshing={h.loading}>
      <Async state={h}>{(d) => (<>
        <Card>
          <T muted>Total pagado (aprobado)</T><H>{money(d.totals.approved)}</H>
          <T muted>{d.totals.count} pagos aprobados · {d.totals.pending} pendientes</T>
          <ErrorText error={err} />{msg && <T muted>{msg}</T>}
        </Card>
        {d.payments.length === 0 && <T muted>Aún no tienes pagos registrados.</T>}
        {d.payments.map((p) => (
          <Card key={p.reference}>
            <Row left={<><T bold>{money(p.amount)}</T><T muted>{dateEs((p.updatedAt || p.createdAt).slice(0, 10))} · {p.method ?? 'Wompi'}</T><T muted>Ref. {p.reference}</T></>} right={<Pill text={p.status} kind={tone(p.status)} />} />
            {p.status === 'pendiente' && <Button title="Verificar en Wompi" kind="ghost" busy={busy === p.reference} onPress={() => check(p.reference)} />}
          </Card>
        ))}
      </>)}</Async>
    </Screen>
  );
}
