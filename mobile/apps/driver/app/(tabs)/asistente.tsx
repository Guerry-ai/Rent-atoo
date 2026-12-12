import React, { useState } from 'react';
import type { KbAnswer } from '@rentatoo/core';
import { Button, Card, H, Input, Screen, T } from '@rentatoo/ui';
import { useSession } from '../../src/session';

interface Turn { q: string; a?: KbAnswer; err?: string }

export default function Asistente() {
  const { api } = useSession();
  const [q, setQ] = useState(''), [turns, setTurns] = useState<Turn[]>([]);
  const ask = async () => {
    const text = q.trim(); if (text.length < 3) return; setQ('');
    setTurns((t) => [{ q: text }, ...t]);
    try { const a = await api.ask(text); setTurns((t) => [{ q: text, a }, ...t.slice(1)]); }
    catch (e) { setTurns((t) => [{ q: text, err: e instanceof Error ? e.message : 'Error' }, ...t.slice(1)]); }
  };
  return (
    <Screen>
      <T muted>Responde con base en tu contrato, pólizas, manuales y actas. Si no lo encuentra, te lo dice; para casos contractuales o de garantía confirma con un asesor.</T>
      <Input value={q} onChangeText={setQ} placeholder="Escribe tu pregunta" maxLength={500} onSubmitEditing={ask} returnKeyType="send" />
      <Button title="Preguntar" onPress={ask} />
      {turns.map((t, i) => (
        <Card key={i}>
          <H>{t.q}</H>
          {!t.a && !t.err && <T muted>Buscando…</T>}
          {t.err && <T color="#ff6b6b">{t.err}</T>}
          {t.a?.answer && <T>{t.a.answer}</T>}
          {t.a?.message && <T muted>{t.a.message}</T>}
          {t.a?.sources.map((s) => <T key={s.n} muted>[{s.n}] {s.title} · v{s.version}{s.page ? ` · pág. ${s.page}` : ''}{t.a?.mode === 'recuperacion' ? `\n${s.snippet}` : ''}</T>)}
        </Card>
      ))}
    </Screen>
  );
}
