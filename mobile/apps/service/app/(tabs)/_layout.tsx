import React from 'react';
import { Tabs } from 'expo-router';
import { theme } from '@rentatoo/ui';

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ headerStyle: { backgroundColor: theme.card }, headerTintColor: theme.text, tabBarStyle: { backgroundColor: theme.card, borderTopColor: theme.border }, tabBarActiveTintColor: theme.brand, tabBarInactiveTintColor: theme.muted }}>
      <Tabs.Screen name="index" options={{ title: 'Agenda' }} />
      <Tabs.Screen name="inventario" options={{ title: 'Repuestos' }} />
      <Tabs.Screen name="inspeccion" options={{ title: 'Inspección' }} />
      <Tabs.Screen name="asistente" options={{ title: 'Asistente' }} />
    </Tabs>
  );
}
