import React, { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, ErrorText, H, Input, Screen } from '@rentatoo/ui';
import { useSession } from '../src/session';

export default function Login() {
  const { signIn } = useSession();
  const [email, setEmail] = useState(''), [pw, setPw] = useState(''), [err, setErr] = useState<string | null>(null);
  return (
    <Screen>
      <View style={{ height: 60 }} />
      <H>Rent-atoo · Centro de servicio</H>
      <Card>
        <Input value={email} onChangeText={setEmail} placeholder="Correo" autoCapitalize="none" keyboardType="email-address" autoCorrect={false} />
        <Input value={pw} onChangeText={setPw} placeholder="Contraseña" secureTextEntry autoCapitalize="none" />
        <ErrorText error={err} />
        <Button title="Ingresar" onPress={async () => { setErr(null); try { await signIn(email, pw); setPw(''); } catch (e) { setErr(e instanceof Error ? e.message : 'No se pudo ingresar'); } }} />
      </Card>
    </Screen>
  );
}
