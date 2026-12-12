import React, { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, ErrorText, H, Input, Screen, T } from '@rentatoo/ui';
import { useSession } from '../src/session';

export default function Login() {
  const { signIn } = useSession();
  const [v, setV] = useState(''), [err, setErr] = useState<string | null>(null);
  return (
    <Screen>
      <View style={{ height: 60 }} />
      <H>Rent-atoo · Conductor</H>
      <Card>
        <T>Pega el código de acceso (o el enlace) que recibiste al firmar tu contrato.</T>
        <Input value={v} onChangeText={setV} placeholder="Código de acceso" autoCapitalize="none" autoCorrect={false} secureTextEntry />
        <ErrorText error={err} />
        <Button title="Ingresar" onPress={async () => { setErr(null); try { await signIn(v); } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo ingresar'); } }} />
        <T muted>¿Aún no tienes contrato? Solicítalo en la web de Rent-atoo.</T>
      </Card>
    </Screen>
  );
}
