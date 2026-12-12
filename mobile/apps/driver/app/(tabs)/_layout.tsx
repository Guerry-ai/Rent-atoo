import React from 'react';
import { Tabs } from 'expo-router';
import { theme } from '@rentatoo/ui';

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ headerStyle: { backgroundColor: theme.card }, headerTintColor: theme.text, tabBarStyle: { backgroundColor: theme.card, borderTopColor: theme.border }, tabBarActiveTintColor: theme.brand, tabBarInactiveTintColor: theme.muted }}>
      <Tabs.Screen name="index" options={{ title: 'Cuenta' }} />
      <Tabs.Screen name="pagos" options={{ title: 'Pagos' }} />
      <Tabs.Screen name="mantenimiento" options={{ title: 'Servicio' }} />
      <Tabs.Screen name="plan" options={{ title: 'Mi plan' }} />
      <Tabs.Screen name="conduccion" options={{ title: 'Conducción' }} />
      <Tabs.Screen name="repuestos" options={{ title: 'Repuestos' }} />
      <Tabs.Screen name="asistente" options={{ title: 'Asistente' }} />
      <Tabs.Screen name="contrato" options={{ title: 'Contrato' }} />
    </Tabs>
  );
}
