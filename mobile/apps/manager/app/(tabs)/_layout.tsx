import React from 'react';
import { Tabs } from 'expo-router';
import { theme } from '@rentatoo/ui';

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ headerStyle: { backgroundColor: theme.card }, headerTintColor: theme.text, tabBarStyle: { backgroundColor: theme.card, borderTopColor: theme.border }, tabBarActiveTintColor: theme.brand, tabBarInactiveTintColor: theme.muted }}>
      <Tabs.Screen name="index" options={{ title: 'Cartera' }} />
      <Tabs.Screen name="acciones" options={{ title: 'Acciones' }} />
      <Tabs.Screen name="riesgo" options={{ title: 'Riesgo' }} />
      <Tabs.Screen name="control" options={{ title: 'Control' }} />
    </Tabs>
  );
}
