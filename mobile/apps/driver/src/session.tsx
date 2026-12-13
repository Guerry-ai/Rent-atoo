import { registerPush } from './push';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import { createDriverApi, parsePortalCode, type DriverApi } from '@rentatoo/core';

const KEY = 'ra_portal_code';
// URL del backend (https en producción). Se define con EXPO_PUBLIC_API_URL al compilar.
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:3000';

interface Ctx { api: DriverApi; code: string | null; ready: boolean; signIn: (input: string) => Promise<void>; signOut: () => Promise<void> }
const SessionCtx = createContext<Ctx | null>(null);
export const useSession = () => { const c = useContext(SessionCtx); if (!c) throw new Error('SessionProvider ausente'); return c; };

/** Acepta el código solo o el enlace del portal (`…portal.html?t=<código>`). */
export function extractCode(input: string): string | null {
  const m = /[?&]t=([^&\s]+)/.exec(input);
  return parsePortalCode(m ? decodeURIComponent(m[1]) : input);
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [code, setCode] = useState<string | null>(null), [ready, setReady] = useState(false);
  const ref = useRef<string | null>(null);
  useEffect(() => { SecureStore.getItemAsync(KEY).then((c) => { ref.current = c; setCode(c); setReady(true); }); }, []);
  const signOut = useCallback(async () => { ref.current = null; setCode(null); await SecureStore.deleteItemAsync(KEY); }, []);
  const api = useMemo(() => createDriverApi({ baseUrl: API_URL, code: () => ref.current, onUnauthorized: () => { void signOut(); } }), [signOut]);
  useEffect(() => { if (code) void registerPush(api); }, [code, api]);
  const signIn = useCallback(async (input: string) => {
    const c = extractCode(input);
    if (!c) throw new Error('Código de acceso inválido. Cópialo tal como lo entregó Rent-atoo.');
    ref.current = c;
    try { await api.statement(); } catch (e) { ref.current = null; throw e; } // se verifica contra el servidor antes de guardarlo
    await SecureStore.setItemAsync(KEY, c); setCode(c);
  }, [api]);
  return <SessionCtx.Provider value={{ api, code, ready, signIn, signOut }}>{children}</SessionCtx.Provider>;
}
