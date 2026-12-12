import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import { createServiceApi, type Me, type ServiceApi } from '@rentatoo/core';

const KEY = 'ra_staff_token';
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:3000';
interface Ctx { api: ServiceApi; me: Me | null; ready: boolean; signIn: (email: string, password: string) => Promise<void>; signOut: () => Promise<void> }
const C = createContext<Ctx | null>(null);
export const useSession = () => { const c = useContext(C); if (!c) throw new Error('SessionProvider ausente'); return c; };

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null), [ready, setReady] = useState(false);
  const tok = useRef<string | null>(null);
  const clear = useCallback(async () => { tok.current = null; setMe(null); await SecureStore.deleteItemAsync(KEY); }, []);
  const api = useMemo(() => createServiceApi({ baseUrl: API_URL, token: () => tok.current, onUnauthorized: () => { void clear(); } }), [clear]);
  useEffect(() => { (async () => {
    tok.current = await SecureStore.getItemAsync(KEY);
    if (tok.current) { try { setMe(await api.me()); } catch { await clear(); } }
    setReady(true);
  })(); }, [api, clear]);
  const signIn = useCallback(async (email: string, password: string) => {
    const r = await api.login(email.trim().toLowerCase(), password);
    if (!['servicio', 'inspector', 'admin'].includes(r.user.role)) { tok.current = r.token; await api.logout().catch(() => {}); tok.current = null; throw new Error('Tu rol no tiene acceso a la app de taller.'); }
    tok.current = r.token; await SecureStore.setItemAsync(KEY, r.token); setMe(r.user);
  }, [api]);
  const signOut = useCallback(async () => { try { await api.logout(); } catch { /* sesión ya vencida */ } await clear(); }, [api, clear]);
  return <C.Provider value={{ api, me, ready, signIn, signOut }}>{children}</C.Provider>;
}
