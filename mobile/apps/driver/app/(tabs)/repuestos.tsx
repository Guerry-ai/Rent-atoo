import React, { useMemo, useState } from 'react';
import { AVAILABILITY_LABEL, dateEs } from '@rentatoo/core';
import { Async, Button, Card, Input, Pill, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

const tone = { disponible: 'ok', bajo: 'warn', agotado: 'bad', sin_registro: 'info' } as const;

export default function Repuestos() {
  const { api } = useSession();
  const r = useAsync(() => api.parts(), [api]);
  const [q, setQ] = useState(''), [cat, setCat] = useState<'' | 'garantia' | 'mantenimiento'>('');
  const f = (n: string) => n.toLowerCase();
  const list = useMemo(() => (r.data?.parts ?? []).filter((p) => (!cat || p.category === cat) && (!q || f(`${p.name} ${p.sku} ${p.system}`).includes(f(q)))), [r.data, q, cat]);
  return (
    <Screen onRefresh={r.reload} refreshing={r.loading}>
      <Input value={q} onChangeText={setQ} placeholder="Buscar repuesto, SKU o sistema" />
      <Button title={cat === '' ? 'Todas' : cat === 'garantia' ? 'Solo garantía' : 'Solo mantenimiento'} kind="ghost" onPress={() => setCat(cat === '' ? 'garantia' : cat === 'garantia' ? 'mantenimiento' : '')} />
      <Async state={r}>{() => (<>
        {list.length === 0 && <T muted>Sin resultados.</T>}
        {list.map((p) => (
          <Card key={p.sku}>
            <T bold>{p.name}</T><T muted>{p.oem ? `OEM ${p.oem}` : p.sku} · {p.system} · {p.category === 'garantia' ? 'Garantía' : 'Mantenimiento'}</T>
            {p.warranty && <><Pill text={p.warranty.inWarranty ? 'Garantía vigente' : 'Garantía vencida'} kind={p.warranty.inWarranty ? 'ok' : 'bad'} /><T muted>Hasta {dateEs(p.warranty.until)}{p.warranty.km ? ` o ${p.warranty.km.toLocaleString('es-CO')} km` : ''}</T></>}
            {p.planServices.length > 0 && <T muted>Se usa en: {p.planServices.join(', ')}</T>}
            {p.availability.map((a) => <T key={a.center} muted>{a.center} ({a.city}): {AVAILABILITY_LABEL[a.status]}</T>)}
          </Card>
        ))}
      </>)}</Async>
    </Screen>
  );
}
