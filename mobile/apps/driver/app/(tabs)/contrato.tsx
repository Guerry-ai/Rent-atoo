import React, { useState } from 'react';
import * as WebBrowser from 'expo-web-browser';
import { useRouter } from 'expo-router';
import { Async, Button, Card, ErrorText, H, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

export default function Contrato() {
  const { api, signOut } = useSession(), router = useRouter();
  const c = useAsync(async () => ({ contract: await api.contract(), acts: await api.acts() }), [api]);
  const [err, setErr] = useState<string | null>(null);

  const sign = async () => {
    setErr(null);
    try {
      const { signingUrl } = await api.startContractSigning();
      await WebBrowser.openBrowserAsync(signingUrl); // firma electrónica DocuSign
      await api.finishContractSigning();             // el servidor verifica el estado real con DocuSign
      await c.reload();
    } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo completar la firma'); await c.reload(); }
  };

  return (
    <Screen onRefresh={c.reload} refreshing={c.loading}>
      <Async state={c}>{({ contract, acts }) => (<>
        <Card>
          <H>Contrato</H>
          {contract.signedAt ? <Pill text={`Firmado ${contract.signedAt}`} kind="ok" /> : <Pill text="Pendiente de firma" kind="warn" />}
          {contract.canSign && <Button title="Firmar con DocuSign" onPress={sign} />}
          {!contract.signedAt && !contract.canSign && <T muted>La firma electrónica aún no está habilitada.</T>}
          <ErrorText error={err} />
        </Card>
        <Card>
          <H>Actas de mantenimiento</H>
          {acts.length === 0 && <T muted>Sin actas todavía.</T>}
          {acts.map((a) => <Row key={a.id} left={<><T>{a.number}</T><T muted>{a.scheduled_at.replace('T', ' ')} · {a.center}</T></>} right={<Button title={a.customer_signed_at ? 'Ver' : 'Firmar'} kind="ghost" onPress={() => router.push(`/acta/${a.id}`)} />} />)}
        </Card>
        <Button title="Cerrar sesión" kind="danger" onPress={signOut} />
      </>)}</Async>
    </Screen>
  );
}
