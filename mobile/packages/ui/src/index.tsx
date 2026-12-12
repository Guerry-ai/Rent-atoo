import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from 'react-native';

export const theme = { bg: '#0b1220', card: '#131c30', border: '#243049', text: '#e8edf7', muted: '#8fa0bf', brand: '#2dd4a0', warn: '#f5b83d', bad: '#ff6b6b', ok: '#2dd4a0' };

export function Screen({ children, onRefresh, refreshing }: { children: React.ReactNode; onRefresh?: () => void; refreshing?: boolean }) {
  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={theme.brand} /> : undefined}>
      {children}
    </ScrollView>
  );
}
export const Card = ({ children, style }: { children: React.ReactNode; style?: ViewStyle }) => <View style={[s.card, style]}>{children}</View>;
export const H = ({ children }: { children: React.ReactNode }) => <Text style={s.h}>{children}</Text>;
export const T = ({ children, muted, bold, color }: { children: React.ReactNode; muted?: boolean; bold?: boolean; color?: string }) =>
  <Text style={[s.t, muted && { color: theme.muted, fontSize: 13 }, bold && { fontWeight: '700' }, color ? { color } : null]}>{children}</Text>;
export const Row = ({ left, right }: { left: React.ReactNode; right?: React.ReactNode }) =>
  <View style={s.row}><View style={{ flex: 1 }}>{left}</View>{right != null && <View style={{ marginLeft: 12, alignItems: 'flex-end' }}>{right}</View>}</View>;

export function Button({ title, onPress, kind = 'primary', busy, disabled }: { title: string; onPress: () => void | Promise<void>; kind?: 'primary' | 'ghost' | 'danger'; busy?: boolean; disabled?: boolean }) {
  const [running, setRunning] = useState(false);
  const go = async () => { if (running) return; setRunning(true); try { await onPress(); } finally { setRunning(false); } };
  const off = disabled || busy || running;
  return (
    <Pressable accessibilityRole="button" onPress={go} disabled={off} style={[s.btn, kind === 'ghost' && s.btnGhost, kind === 'danger' && { backgroundColor: theme.bad }, off && { opacity: 0.55 }]}>
      {busy || running ? <ActivityIndicator color={kind === 'ghost' ? theme.brand : '#04130d'} /> : <Text style={[s.btnT, kind === 'ghost' && { color: theme.brand }]}>{title}</Text>}
    </Pressable>
  );
}
export const Input = (p: TextInputProps) => <TextInput placeholderTextColor={theme.muted} {...p} style={[s.input, p.style]} />;

const tone = { ok: theme.ok, warn: theme.warn, bad: theme.bad, info: theme.muted };
export const Pill = ({ text, kind = 'info' }: { text: string; kind?: keyof typeof tone }) =>
  <View style={[s.pill, { borderColor: tone[kind] }]}><Text style={{ color: tone[kind], fontSize: 12, fontWeight: '600' }}>{text}</Text></View>;
export const ErrorText = ({ error }: { error?: string | null }) => (error ? <Text style={{ color: theme.bad }}>{error}</Text> : null);

/** Carga asíncrona con recarga manual; deja el error visible para mostrarlo en pantalla. */
export function useAsync<T>(fn: () => Promise<T>, deps: React.DependencyList = []) {
  const [data, setData] = useState<T | null>(null), [error, setError] = useState<string | null>(null), [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setData(await fn()); } catch (e) { setError(e instanceof Error ? e.message : 'Error inesperado'); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void load(); }, [load]);
  return { data, error, loading, reload: load };
}
export function Async<T>({ state, children }: { state: ReturnType<typeof useAsync<T>>; children: (d: T) => React.ReactNode }) {
  if (state.loading && !state.data) return <ActivityIndicator color={theme.brand} style={{ marginTop: 40 }} />;
  if (state.error && !state.data) return <Card><ErrorText error={state.error} /><Button title="Reintentar" kind="ghost" onPress={state.reload} /></Card>;
  return <>{state.data != null && children(state.data)}</>;
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  card: { backgroundColor: theme.card, borderColor: theme.border, borderWidth: 1, borderRadius: 14, padding: 14, gap: 8 },
  h: { color: theme.text, fontSize: 18, fontWeight: '700' },
  t: { color: theme.text, fontSize: 15 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4 },
  btn: { backgroundColor: theme.brand, borderRadius: 12, paddingVertical: 13, paddingHorizontal: 16, alignItems: 'center', minHeight: 46, justifyContent: 'center' },
  btnGhost: { backgroundColor: 'transparent', borderColor: theme.brand, borderWidth: 1 },
  btnT: { color: '#04130d', fontWeight: '700', fontSize: 15 },
  input: { backgroundColor: '#0e172a', borderColor: theme.border, borderWidth: 1, borderRadius: 10, color: theme.text, paddingHorizontal: 12, paddingVertical: 11, fontSize: 15 },
  pill: { borderWidth: 1, borderRadius: 99, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' },
});
