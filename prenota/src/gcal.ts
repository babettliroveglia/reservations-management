// Google Calendar, written as a Google Cloud service account, keyless: no Google key exists. The
// Workers sign their own short-lived token (a JWT) with a key that is only a Cloudflare secret, and
// publish its public half at the standard OpenID addresses (src/oidc.ts). Google is set up to trust
// those tokens for the subject "prenota" (Workload Identity Federation), exchanges one for a Google
// token (RFC 8693 token exchange), and lets that act as the service account for an hour.
// The only Google-specific code: src/calendar-sync.ts decides what goes in the calendar. Uses only web
// standard APIs (fetch, Web Crypto), so it runs on any server runtime.
//
// Setup: README.md, "Google Calendar". The service account can only change the calendars shared with it.

export interface GcalEnv {
  /** The private signing key, as a JWK (a secret). Its public half is served by src/oidc.ts. */
  GCAL_SIGNING_KEY?: string;
  /** Who signs: the booking Worker's address, where Google finds the public key. */
  GCAL_ISSUER?: string;
  /** The Google provider that trusts it: "//iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>". */
  GCAL_AUDIENCE?: string;
  /** The service account to act as. */
  GCAL_SERVICE_ACCOUNT?: string;
  /** The calendar's ID ("…@group.calendar.google.com"): not a setting; kept in the database once the
   * calendar is created (src/calendar-sync.ts) and filled in from there. */
  GCAL_CALENDAR_ID?: string;
  /** Local tests only: a stand-in for Google. */
  GCAL_API_BASE?: string;
  GCAL_STS_URL?: string;
  GCAL_IAM_URL?: string;
}

export interface CalendarEvent {
  id: string;
  summary: string;
  description: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  extendedProperties: { private: Record<string, string> };
}

/** The subject Google is told to trust (its attribute condition). */
export const SUBJECT = 'prenota';
/** Everyday work: events only. Creating and sharing the calendar (once) needs the wider scope. */
const EVENTS = 'https://www.googleapis.com/auth/calendar.events';
const CALENDARS = 'https://www.googleapis.com/auth/calendar';

/** Whether the Workers can sign in to Google at all. */
export const canSignIn = (env: GcalEnv) =>
  Boolean(env.GCAL_SIGNING_KEY && env.GCAL_ISSUER && env.GCAL_AUDIENCE && env.GCAL_SERVICE_ACCOUNT);

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlText = (text: string) => b64url(new TextEncoder().encode(text));

/** The key's ID: from its public half, so it changes when the key does. */
export async function keyId(jwk: { n?: string; e?: string }): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${jwk.e}.${jwk.n}`));
  return b64url(new Uint8Array(digest)).slice(0, 16);
}

/** A token saying "this is prenota", signed with our key, for Google's provider; valid 5 minutes. */
async function ownToken(env: GcalEnv): Promise<string> {
  const jwk = JSON.parse(env.GCAL_SIGNING_KEY!) as JsonWebKey;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: await keyId(jwk) }))}.${b64urlText(JSON.stringify({
    iss: env.GCAL_ISSUER!.replace(/\/$/, ''), sub: SUBJECT, aud: env.GCAL_AUDIENCE, iat: now, exp: now + 300,
  }))}`;
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  return `${unsigned}.${b64url(signature)}`;
}

const cache = new Map<string, { token: string; expires: number }>();

async function accessToken(env: GcalEnv, scope: string): Promise<string> {
  const now = Date.now();
  const cacheKey = `${env.GCAL_AUDIENCE} ${env.GCAL_SERVICE_ACCOUNT} ${scope}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expires > now + 60_000) return cached.token;

  // 1. Our token for a federated Google token (RFC 8693).
  const sts = await fetch(env.GCAL_STS_URL ?? 'https://sts.googleapis.com/v1/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      audience: env.GCAL_AUDIENCE!,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      subject_token: await ownToken(env),
    }),
  });
  if (!sts.ok) throw new Error(`Google sign-in (token exchange) failed: ${sts.status} ${(await sts.text()).slice(0, 200)}`);
  const federated = ((await sts.json()) as { access_token: string }).access_token;

  // 2. That for a token acting as the service account, for the calendar only.
  const iam = env.GCAL_IAM_URL ?? 'https://iamcredentials.googleapis.com/v1';
  const res = await fetch(`${iam}/projects/-/serviceAccounts/${encodeURIComponent(env.GCAL_SERVICE_ACCOUNT!)}:generateAccessToken`, {
    method: 'POST',
    headers: { authorization: `Bearer ${federated}`, 'content-type': 'application/json' },
    body: JSON.stringify({ scope: [scope], lifetime: '3600s' }),
  });
  if (!res.ok) throw new Error(`Google sign-in (service account) failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { accessToken: string; expireTime: string };
  cache.set(cacheKey, { token: body.accessToken, expires: Date.parse(body.expireTime) });
  return body.accessToken;
}

async function request(env: GcalEnv, method: string, path: string, body: unknown, scope: string): Promise<Response> {
  const base = env.GCAL_API_BASE ?? 'https://www.googleapis.com/calendar/v3';
  const send = async () => fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${await accessToken(env, scope)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await send();
  if (res.status !== 401) return res;
  // The remembered sign-in was refused (expired or revoked early): sign in again, once.
  cache.clear();
  return send();
}

/** A call about the calendar's events. */
const call = (env: GcalEnv, method: string, path: string, body?: unknown) =>
  request(env, method, `/calendars/${encodeURIComponent(env.GCAL_CALENDAR_ID!)}${path}`, body, EVENTS);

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

/** Creates a calendar owned by the service account; returns its ID. Once, from the admin. */
export async function createCalendar(env: GcalEnv, summary: string, description: string, timeZone: string): Promise<string> {
  const res = await request(env, 'POST', '/calendars', { summary, description, timeZone }, CALENDARS);
  if (!res.ok) throw await fail('create calendar', res);
  return ((await res.json()) as { id: string }).id;
}

/** Shares a calendar with someone (Google emails them); role "owner" lets them manage it and share it further. */
export async function shareCalendar(env: GcalEnv, calendarId: string, email: string, role: 'owner' | 'writer' | 'reader'): Promise<void> {
  const res = await request(env, 'POST', `/calendars/${encodeURIComponent(calendarId)}/acl?sendNotifications=true`,
    { role, scope: { type: 'user', value: email } }, CALENDARS);
  if (!res.ok) throw await fail('share calendar', res);
}
