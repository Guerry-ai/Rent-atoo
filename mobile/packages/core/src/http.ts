export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; this.name = 'ApiError'; }
}

export type AuthHeaders = () => Promise<Record<string, string>> | Record<string, string>;

export interface HttpOptions {
  baseUrl: string;
  /** Cabeceras de autenticación (Bearer del personal o x-portal del conductor). */
  auth?: AuthHeaders;
  /** Se invoca ante 401 (sesión vencida o revocada) para que la app cierre sesión. */
  onUnauthorized?: () => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class Http {
  private o: HttpOptions;
  constructor(o: HttpOptions) { this.o = o; }

  /** `noSessionExpiry`: un 401 propio de la operación (p. ej. clave incorrecta) no implica sesión vencida. */
  async request<T>(method: string, path: string, body?: unknown, noSessionExpiry = false): Promise<T> {
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const headers: Record<string, string> = { ...(await this.o.auth?.()) };
    if (body !== undefined && !isForm) headers['content-type'] = 'application/json';
    const f = this.o.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await f(this.o.baseUrl.replace(/\/$/, '') + path, {
        method, headers, signal: AbortSignal.timeout(this.o.timeoutMs ?? 30000),
        body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
      });
    } catch {
      throw new ApiError('Sin conexión con el servidor. Revisa tu internet e inténtalo de nuevo.', 0);
    }
    const text = await res.text();
    let data: unknown = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) {
      if (res.status === 401 && !noSessionExpiry) this.o.onUnauthorized?.();
      throw new ApiError((data as { error?: string } | null)?.error ?? `Error ${res.status}`, res.status);
    }
    return data as T;
  }
  get<T>(p: string) { return this.request<T>('GET', p); }
  post<T>(p: string, b?: unknown, noSessionExpiry = false) { return this.request<T>('POST', p, b ?? {}, noSessionExpiry); }
  put<T>(p: string, b?: unknown) { return this.request<T>('PUT', p, b ?? {}); }
  patch<T>(p: string, b?: unknown) { return this.request<T>('PATCH', p, b ?? {}); }
  delete<T>(p: string) { return this.request<T>('DELETE', p); }
}
