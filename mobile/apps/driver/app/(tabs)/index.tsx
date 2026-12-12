import React, { useState } from 'react';
import * as WebBrowser from 'expo-web-browser';
import { money, dateEs } from '@rentatoo/core';
import { Async, Button, Card, ErrorText, H, Input, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

export default function Cuenta() {
  const { api } = useSession();
  const st = useAsync(() => api.statement(), [api]);
  const [amount, setAmount] = useState(''), [err, setErr] = useState<string | null>(null), [all, setAll] = useState(false), [note, setNote] = useState<string | null>(null);

  const pay = async () => {
    setErr(null); setNote(null);
    try {
      const n = amount.trim() ? Number(amount.replace(/\D/g, '')) : undefined;
      const r = await api.pay(n);
      if (!r.checkoutUrl) { setErr('Los pagos en línea aún no están habilitados. Contacta a Rent-atoo.'); return; }
      await WebBrowser.openBrowserAsync(r.checkoutUrl); // PSE, tarjeta o Nequi en el checkout de Wompi
      setNote('Si pagaste, el abono se reflejará al confirmarse la transacción.'); setAmount(''); await st.reload();
    } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo iniciar el pago'); }
  };

  return (
    <Screen onRefresh={st.reload} refreshing={st.loading}>
      <Async state={st}>{(s) => (<>
        <Card>
          <T muted>{s.holder.full_name} · {s.holder.plate}</T>
          <T muted>Saldo vencido</T>
          <H>{money(s.totals.overdue)}</H>
          {s.next ? <T muted>Próximo cobro: {dateEs(s.next.date)} · {money(s.next.amount)}</T> : <T muted>Sin cobros pendientes</T>}
          <Row left={<T>Pagado</T>} right={<T bold>{money(s.totals.paid)}</T>} />
          <Row left={<T>Pendiente del contrato</T>} right={<T bold>{money(s.remainingToPay)}</T>} />
          <Row left={<T>Semanas cubiertas</T>} right={<T bold>{s.weeksCovered} / {s.contract.weeks}</T>} />
          {s.purchase.eligible && <Pill text="Opción de compra disponible" kind="ok" />}
        </Card>
        <Card>
          <H>Pagar</H>
          <Input value={amount} onChangeText={setAmount} keyboardType="number-pad" placeholder={`Monto (vacío = ${money(s.totals.overdue || s.next?.amount || 0)})`} />
          <ErrorText error={err} />{note && <T muted>{note}</T>}
          <Button title="Pagar con PSE / tarjeta" onPress={pay} />
        </Card>
        <Card>
          <H>Movimientos</H>
          {(all ? s.entries : s.entries.filter((e) => e.date <= new Date().toISOString().slice(0, 10)).slice(-15)).reverse().map((e) => (
            <Row key={e.id} left={<><T>{e.concept}</T><T muted>{dateEs(e.date)}</T></>} right={<><T bold color={e.credit ? '#2dd4a0' : undefined}>{e.credit ? '− ' + money(e.credit) : money(e.debit)}</T><T muted>Saldo {money(e.balance)}</T></>} />
          ))}
          <Button title={all ? 'Ver menos' : 'Ver todo el contrato'} kind="ghost" onPress={() => setAll(!all)} />
        </Card>
      </>)}</Async>
    </Screen>
  );
}
