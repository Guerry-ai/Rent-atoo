import React, { useEffect } from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { theme } from '@rentatoo/ui';
import { SessionProvider, useSession } from '../src/session';

function Gate() {
  const { me, ready } = useSession(), segs = useSegments(), router = useRouter();
  useEffect(() => {
    if (!ready) return;
    const inLogin = segs[0] === 'login';
    if (!me && !inLogin) router.replace('/login');
    if (me && inLogin) router.replace('/');
  }, [me, ready, segs, router]);
  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: theme.card }, headerTintColor: theme.text, contentStyle: { backgroundColor: theme.bg } }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="login" options={{ headerShown: false }} />
      <Stack.Screen name="acta/[id]" options={{ title: 'Generar acta' }} />
      <Stack.Screen name="inspeccion/[id]" options={{ title: 'Evidencia de inspección' }} />
    </Stack>
  );
}
export default function Root() { return <SessionProvider><StatusBar style="light" /><Gate /></SessionProvider>; }
