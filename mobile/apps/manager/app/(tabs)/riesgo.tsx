import React, { useState } from 'react';
import { Async, Button, Card, ErrorText, H, Pill, Row, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

/** Riesgo de mora (modelo explicable) y alertas antirrobo abiertas. */
export default function Riesgo() {
  const { api } = useSession();
  const s = useAsync(async () => ({ r: await api.risk(), a: await api.alerts().catch(() => []) }), [api]);
  const [err, setErr] = useState<string | null>(null);
  const rescore = async () => { setErr(null); try { await api.scoreRisk(); await s.reload(); } catch (e) { setErr(e instanceof Error ? e.message : 'Error'); } };
  return (
    <Screen onRefresh={s.reload} refreshing={s.loading}>
      <Async state={s}>{({ r, a }) => (<>
        <Card>
          <H>Riesgo de mora</H>
          <T muted>{r.model.calibrated ? `Modelo calibrado (AUC ${r.model.metrics.auc ?? 'n/d'})` : 'Prior experto referencial (sin calibrar)'} · Alto {r.summary.alto} · Medio {r.summary.medio} · Bajo {r.summary.bajo}</T>
          <Button title="Recalcular" kind="ghost" onPress={rescore} /><ErrorText error={err} />
        </Card>
        {r.rows.filter((x) => x.band !== 'bajo').map((x) => (
          <Card key={x.contractId}>
            <Row left={<><T bold>{x.holder}</T><T muted>{x.plate} · {(x.prob * 100).toFixed(0)} %</T></>} right={<Pill text={x.band} kind={x.band === 'alto' ? 'bad' : 'warn'} />} />
            {x.factors.map((f) => <T key={f.key} muted>{f.label} → {f.action}</T>)}
          </Card>
        ))}
        <Card><H>Alertas antirrobo abiertas</H>{a.length === 0 ? <T muted>Sin alertas.</T> : a.map((x) => <Row key={x.id} left={<T>{x.plate} · {x.kind}</T>} right={<Pill text={x.severity} kind={x.severity === 'alta' ? 'bad' : 'warn'} />} />)}</Card>
      </>)}</Async>
    </Screen>
  );
}
