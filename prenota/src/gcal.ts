// Google Calendar, written as a Google Cloud service account (OAuth 2.0 JWT bearer grant, RFC 7523).
// The only Google-specific code: src/calendar-sync.ts decides what goes in the calendar. Uses only web
// standard APIs (fetch, Web Crypto), so it runs on any server runtime.
//
// Setup: README.md, "Google Calendar". The service account can only change the calendars shared with it.

export interface GcalEnv {
  /** The service account's JSON key (a secret). */
  GCAL_SERVICE_ACCOUNT?: string;
  /** The shared calendar's ID ("…@group.calendar.google.com"). */
  GCAL_CALENDAR_ID?: string;
  /** Local tests only: a stand-in for Google. */
  GCAL_API_BASE?: string;
  GCAL_TOKEN_URL?: string;
}

export interface CalendarEvent {
  id: string;
  summary: string;
  description: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  extendedProperties: { private: Record<string, string> };
}

const SCOPE = 'https://www.googleapis.com/auth/calendar.events';

export const gcalConfigured = (env: GcalEnv) => Boolean(env.GCAL_SERVICE_ACCOUNT && env.GCAL_CALENDAR_ID);

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlText = (text: string) => b64url(new TextEncoder().encode(text));

let cached: { key: string; token: string; expires: number } | null = null;

async function accessToken(env: GcalEnv): Promise<string> {
  const account = JSON.parse(env.GCAL_SERVICE_ACCOUNT!) as { client_email: string; private_key: string; token_uri?: string };
  const tokenUrl = env.GCAL_TOKEN_URL ?? account.token_uri ?? 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.key === account.client_email && cached.expires > now + 60) return cached.token;

  const der = Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const unsigned = `${b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64urlText(JSON.stringify({
    iss: account.client_email, scope: SCOPE, aud: tokenUrl, iat: now, exp: now + 3600,
  }))}`;
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(signature)}` }),
  });
  if (!res.ok) throw new Error(`Google sign-in failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  cached = { key: account.client_email, token: body.access_token, expires: now + body.expires_in };
  return body.access_token;
}

async function call(env: GcalEnv, method: string, path: string, body?: unknown): Promise<Response> {
  const base = env.GCAL_API_BASE ?? 'https://www.googleapis.com/calendar/v3';
  const send = async () => fetch(`${base}/calendars/${encodeURIComponent(env.GCAL_CALENDAR_ID!)}${path}`, {
    method,
    headers: { authorization: `Bearer ${await accessToken(env)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await send();
  if (res.status !== 401) return res;
  // The remembered sign-in was refused (expired or revoked early): sign in again, once.
  cached = null;
  return send();
}

const fail = async (what: string, res: Response) => new Error(`Google Calendar ${what}: ${res.status} ${(await res.text()).slice(0, 200)}`);

/** Creates or replaces an event with our own ID. */
export async function putEvent(env: GcalEnv, event: CalendarEvent): Promise<void> {
  // Replace it if it exists (also brings back one deleted earlier), else create it.
  const body = { ...event, status: 'confirmed' };
  const update = await call(env, 'PUT', `/events/${event.id}`, body);
  if (update.ok) return;
  if (update.status !== 404) throw await fail('update', update);
  const insert = await call(env, 'POST', '/events', body);
  if (!insert.ok) throw await fail('insert', insert);
}

export async function deleteEvent(env: GcalEnv, id: string): Promise<void> {
  const res = await call(env, 'DELETE', `/events/${id}`);
  if (!res.ok && res.status !== 404 && res.status !== 410) throw await fail('delete', res);
}

/** IDs of our events (marked with a private property) starting from a time on. */
export async function listEventIds(env: GcalEnv, mark: string, from: string): Promise<string[]> {
  const ids: string[] = [];
  let pageToken = '';
  do {
    const q = new URLSearchParams({ privateExtendedProperty: mark, timeMin: from, maxResults: '2500', ...(pageToken ? { pageToken } : {}) });
    const res = await call(env, 'GET', `/events?${q}`);
    if (!res.ok) throw await fail('list', res);
    const body = (await res.json()) as { items?: { id: string; status?: string }[]; nextPageToken?: string };
    ids.push(...(body.items ?? []).filter(e => e.status !== 'cancelled').map(e => e.id));
    pageToken = body.nextPageToken ?? '';
  } while (pageToken);
  return ids;
}
