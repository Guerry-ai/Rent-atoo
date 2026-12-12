import React, { useState } from 'react';
import type { StaffPart } from '@rentatoo/core';
import { money } from '@rentatoo/core';
import { Async, Button, Card, ErrorText, H, Input, Pill, Screen, T, useAsync } from '@rentatoo/ui';
import { useSession } from '../../src/session';

type Reason = 'entrada' | 'ajuste' | 'baja';

function StockForm({ part, centers, onDone }: { part: StaffPart; centers: { id: number; name: string }[]; onDone: () => void }) {
  const { api } = useSession();
  const [center, setCenter] = useState(centers[0]?.id ?? 0), [reason, setReason] = useState<Reason>('entrada'), [qty, setQty] = useState(''), [note, setNote] = useState(''), [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setErr(null);
    try {
      const n = Number.parseInt(qty, 10); if (!Number.isInteger(n) || n === 0) throw new Error('Cantidad inválida');
      const delta = reason === 'baja' ? -Math.abs(n) : reason === 'entrada' ? Math.abs(n) : n;
      await api.moveStock(part.id, { centerId: center, delta, reason, note: note || undefined }); setQty(''); setNote(''); onDone();
    } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo registrar'); }
  };
  return (
    <>
      {centers.map((c) => <Button key={c.id} title={c.name} kind={center === c.id ? 'primary' : 'ghost'} onPress={() => setCenter(c.id)} />)}
      {(['entrada', 'ajuste', 'baja'] as Reason[]).map((r) => <Button key={r} title={r} kind={reason === r ? 'primary' : 'ghost'} onPress={() => setReason(r)} />)}
      <Input value={qty} onChangeText={setQty} keyboardType="numbers-and-punctuation" placeholder={reason === 'ajuste' ? 'Cantidad (con signo)' : 'Cantidad'} />
      {reason !== 'entrada' && <Input value={note} onChangeText={setNote} placeholder="Justificación (obligatoria)" />}
      <ErrorText error={err} /><Button title="Registrar movimiento" onPress={go} />
    </>
  );
}

export default function Inventario() {
  const { api } = useSession();
  const [q, setQ] = useState(''), [low, setLow] = useState(false), [open, setOpen] = useState<number | null>(null);
  const d = useAsync(async () => ({ parts: await api.parts({ q: q || undefined, lowOnly: low }), centers: await api.centers() }), [api, q, low]);
  return (
    <Screen onRefresh={d.reload} refreshing={d.loading}>
      <Input value={q} onChangeText={setQ} placeholder="Buscar nombre o SKU" autoCapitalize="none" />
      <Button title={low ? 'Mostrando solo stock bajo' : 'Solo stock bajo'} kind={low ? 'primary' : 'ghost'} onPress={() => setLow(!low)} />
      <Async state={d}>{({ parts, centers }) => (<>
        {parts.map((p) => (
          <Card key={p.id}>
            <H>{p.name}</H><T muted>{p.sku} · {p.system} · {p.category} · {money(p.unitCost)}</T>
            {p.stock.length === 0 && <T muted>Sin existencias registradas</T>}
            {p.stock.map((s) => <T key={s.centerId} muted>{s.center}: <T bold>{s.qty}</T> (mín. {s.minQty}) {s.low ? '· ' : ''}{s.low && <Pill text="bajo" kind="bad" />}</T>)}
            <Button title={open === p.id ? 'Cerrar' : 'Registrar movimiento'} kind="ghost" onPress={() => setOpen(open === p.id ? null : p.id)} />
            {open === p.id && <StockForm part={p} centers={centers} onDone={async () => { setOpen(null); await d.reload(); }} />}
          </Card>
        ))}
      </>)}</Async>
    </Screen>
  );
}
