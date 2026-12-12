import React, { useState } from 'react';
import { type CollectionParty, dateEs } from '@rentatoo/core';
import { Async, Button, Card, ErrorText, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

const PARTIES: Record<CollectionParty, string> = { conductor: 'Conductor', cobranza: 'Cobranza', centro_servicio: 'Centro de servicio', contabilidad: 'Contabilidad', gerencia: 'Gerencia', juridico: 'Jurídico' };

/** Acciones de cobro abiertas, agrupables por parte responsable. */
export default function Acciones() {
  const { api } = useSession();
  const [party, setParty] = useState<CollectionParty | undefined>(undefined), [err, setErr] = useState<string | null>(null);
  const a = useAsync(() => api.actions({ party, status: 'abierta' }), [api, party]);
  const order = [undefined, ...(Object.keys(PARTIES) as CollectionParty[])];
  return (
    <Screen onRefresh={a.reload} refreshing={a.loading}>
      <Button title={`Parte: ${party ? PARTIES[party] : 'todas'} (cambiar)`} kind="ghost" onPress={() => setParty(order[(order.indexOf(party) + 1) % order.length])} />
      <ErrorText error={err} />
      <Async state={a}>{(list) => (<>
        {list.length === 0 && <T muted>Sin acciones abiertas.</T>}
        {list.map((x) => (
          <Card key={x.id}>
            <Row left={<><T bold>{x.type}</T><T muted>Contrato #{x.contract_id} · {x.created_by}{x.due_date ? ` · vence ${dateEs(x.due_date)}` : ''}</T></>} right={<Pill text={PARTIES[x.party]} kind="info" />} />
            <Button title="Marcar hecha" onPress={async () => { try { await api.closeAction(x.id, 'hecha'); await a.reload(); } catch (e) { setErr(e instanceof Error ? e.message : 'Error'); } }} />
            <Button title="Cancelar" kind="ghost" onPress={async () => { try { await api.closeAction(x.id, 'cancelada'); await a.reload(); } catch (e) { setErr(e instanceof Error ? e.message : 'Error'); } }} />
          </Card>
        ))}
      </>)}</Async>
    </Screen>
  );
}
