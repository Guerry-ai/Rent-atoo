import crypto from 'node:crypto';
import { bad } from './lib.js';

const b64u = (b) => Buffer.from(b).toString('base64url');

// Cliente mínimo de DocuSign eSignature REST v2.1 (JWT Grant). Modo simulación para desarrollo sin credenciales.
export function makeDocusign(c) {
  const enabled = !!(c.integrationKey && c.userId && c.accountId && c.privateKey);
  const simulate = !enabled && c.simulate;
  const sim = new Map(); // envelopeId -> { pdf }
  let tok = null;

  async function call(method, path, { body, raw, auth = true } = {}) {
    const headers = {};
    if (auth) headers.authorization = `Bearer ${await token()}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const r = await fetch(`${c.baseUrl}/v2.1/accounts/${c.accountId}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    if (!r.ok) { console.error('DocuSign', method, path, r.status, (await r.text()).slice(0, 300)); throw bad('El servicio de firma electrónica no está disponible, intenta de nuevo', 502); }
    return raw ? Buffer.from(await r.arrayBuffer()) : r.json();
  }

  async function token() {
    if (tok && tok.exp > Date.now() + 60e3) return tok.value;
    const now = Math.floor(Date.now() / 1000);
    const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64u(JSON.stringify({ iss: c.integrationKey, sub: c.userId, aud: c.authHost, iat: now, exp: now + 3600, scope: 'signature impersonation' }));
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${claims}`), c.privateKey).toString('base64url');
    const r = await fetch(`${c.authScheme}://${c.authHost}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${sig}` }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) { console.error('DocuSign OAuth', r.status, (await r.text()).slice(0, 300)); throw bad('No se pudo autenticar con el servicio de firma electrónica', 502); }
    const j = await r.json(); tok = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    return tok.value;
  }

  return {
    enabled, simulate, available: enabled || simulate,

    async createEnvelope({ pdf, name, signer, clientUserId, subject, webhookUrl }) {
      if (simulate) { const id = `SIM-${crypto.randomUUID()}`; sim.set(id, { pdf }); return id; }
      const j = await call('POST', '/envelopes', { body: {
        emailSubject: subject, status: 'sent',
        documents: [{ documentBase64: pdf.toString('base64'), name, fileExtension: 'pdf', documentId: '1' }],
        recipients: { signers: [{ email: signer.email, name: signer.name, recipientId: '1', routingOrder: '1', clientUserId,
          tabs: { signHereTabs: [{ anchorString: '/firma_solicitante/', anchorUnits: 'pixels', anchorYOffset: '0', anchorXOffset: '0' }],
            dateSignedTabs: [{ anchorString: '/fecha_firma/', anchorUnits: 'pixels' }] } }] },
        eventNotification: { url: webhookUrl, loggingEnabled: 'true', requireAcknowledgment: 'true', includeHMAC: 'true',
          envelopeEvents: ['completed', 'declined', 'voided'].map((s) => ({ envelopeEventStatusCode: s })) } } });
      return j.envelopeId;
    },

    async recipientView({ envelopeId, signer, clientUserId, returnUrl }) {
      if (simulate) return `${returnUrl}${returnUrl.includes('?') ? '&' : '?'}event=signing_complete`;
      return (await call('POST', `/envelopes/${envelopeId}/views/recipient`, { body: { returnUrl, authenticationMethod: 'none', email: signer.email, userName: signer.name, clientUserId } })).url;
    },

    async status(envelopeId) {
      if (simulate) return sim.has(envelopeId) ? 'completed' : 'voided';
      return (await call('GET', `/envelopes/${envelopeId}`)).status;
    },

    // which: 'combined' (documentos firmados) | 'certificate' (certificado de finalización)
    async download(envelopeId, which) {
      if (simulate) return sim.get(envelopeId)?.pdf;
      return call('GET', `/envelopes/${envelopeId}/documents/${which}`, { raw: true });
    },

    // Connect HMAC: base64(HMAC-SHA256(cuerpo crudo, clave)) en X-DocuSign-Signature-1.
    verifyHmac(raw, header) {
      if (!c.hmacKey || !header) return false;
      const exp = crypto.createHmac('sha256', c.hmacKey).update(raw).digest('base64');
      const a = Buffer.from(exp), b = Buffer.from(String(header));
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    },
  };
}
