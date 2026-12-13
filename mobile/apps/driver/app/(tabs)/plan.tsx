import React, { useState } from 'react';
import { money } from '@rentatoo/core';
import { Async, Button, Card, ErrorText, H, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { Switch } from 'react-native';
import { registerPush } from '../../src/push';
import { useSession } from '../../src/session';

/** Mi plan: pago automático, avisos, ingresos y Club ATOO (puntos). */
export default function Plan() {
  const { api } = useSession();
  const s = useAsync(async () => ({ ap: await api.autopay(), pf: await api.notificationPrefs(), inc: await api.income(), pt: await api.points() }), [api]);
  const [err, setErr] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => { setErr(null); try { await f(); await s.reload(); } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo completar'); } };
  return (
    <Screen onRefresh={s.reload} refreshing={s.loading}>
      <Async state={s}>{({ ap, pf, inc, pt }) => (<>
        <Card>
          <H>Pago automático</H>
          {ap.enrollment?.status === 'activo'
            ? <><T>Activo con tarjeta {ap.enrollment.card}. Cobramos solo lo vencido, hasta {money(ap.enrollment.maxAmount)} por cobro.</T><Button title="Cancelar pago automático" kind="ghost" onPress={() => run(() => api.cancelAutopay())} /></>
            : <T muted>{ap.available ? 'Inscríbete desde el portal web con tu tarjeta (la tokenización de Wompi se integra en la app con su SDK).' : 'Aún no disponible: la pasarela no está configurada.'}</T>}
          <ErrorText error={err} />
        </Card>
        <Card>
          <H>Avisos</H>
          <Row left={<T>WhatsApp (cuotas, citas, repuestos, pagos)</T>} right={<Switch value={pf.whatsapp} disabled={!pf.whatsappAvailable} onValueChange={(v) => run(() => api.setNotificationPrefs({ whatsapp: v }))} />} />
          <Row left={<T>Notificaciones en la app</T>} right={<Switch value={pf.push} onValueChange={(v) => run(async () => { await api.setNotificationPrefs({ push: v }); if (v) { const r = await registerPush(api); if (r !== 'ok') throw new Error(r === 'denegado' ? 'Permiso de notificaciones denegado en el teléfono' : 'Notificaciones aún no disponibles en esta versión de la app'); } })} />} />
        </Card>
        <Card>
          <H>Mis ingresos</H>
          <Row left={<T>Promedio últimas 4 semanas</T>} right={<T bold>{inc.avgLast4 ? money(inc.avgLast4) : '—'}</T>} />
          {inc.dropDetected && <Pill text={`Caída de ${((inc.dropPct ?? 0) * 100).toFixed(0)} %: escríbenos para buscar una alternativa`} kind="warn" />}
        </Card>
        <Card>
          <H>Club ATOO · {pt.balance} puntos</H>
          <T muted>Ganas puntos por pagos al día y mantenimientos; no dependen de tu forma de conducir.</T>
          {pt.rewards.map((r) => <Row key={r.id} left={<T>{r.name} · {r.points} pts</T>} right={pt.balance >= r.points ? <Button title="Canjear" kind="ghost" onPress={() => run(() => api.redeemPoints(r.id))} /> : <T muted>—</T>} />)}
        </Card>
      </>)}</Async>
    </Screen>
  );
}
