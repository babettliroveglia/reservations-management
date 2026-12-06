// The shared Google calendar (src/calendar-sync.ts, src/gcal.ts), against a stand-in for Google on
// port 8092 that checks the keyless sign-in like Google does: it finds the Worker's public key through
// its OpenID discovery document (src/oidc.ts), checks the signed token's issuer, audience and subject
// (Workload Identity Federation), and only then lets it act as the service account. The local Workers
// are pointed at it by .dev.vars (dev.sh).
import { createPublicKey, verify, type JsonWebKey as NodeJwk } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { expect, test } from '@playwright/test';
import { ADMIN_URL, BASE_URL, IS_LOCAL, TEST_GUIDE, bookingBody, emptyDay } from '../helpers';

test.skip(!IS_LOCAL, 'Uses the local stand-in for Google');
test.skip(({ isMobile }) => isMobile, 'Admin is tested on desktop');

const vars = (() => { try { return readFileSync('/prenota/.dev.vars', 'utf8'); } catch { return ''; } })();
const local = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(vars)?.[1] ?? '';
test.skip(!local('GCAL_SIGNING_KEY'), 'The local Google calendar settings (dev.sh, .dev.vars) are missing');
const ISSUER = local('GCAL_ISSUER'), AUDIENCE = local('GCAL_AUDIENCE'), ACCOUNT = local('GCAL_SERVICE_ACCOUNT');

interface GEvent { id: string; summary: string; description: string; status: string; start: { dateTime: string; timeZone: string }; end: { dateTime: string }; extendedProperties: { private: Record<string, string> } }
const events = new Map<string, GEvent>();
const google = { failing: false, signIns: 0, refused: [] as string[], created: [] as { id: string; summary: string; timeZone: string }[], shared: [] as { calendar: string; role: string; email: string }[] };
let server: Server;
// New tokens each run: the Workers remember the last ones, and must sign in again when they're refused.
// One per scope, to check each call asks for no more than it needs.
const run = Date.now();
const federated = `federated-${run}`;
const tokens: Record<string, string> = {
  'https://www.googleapis.com/auth/calendar.events': `events-${run}`,
  'https://www.googleapis.com/auth/calendar': `calendars-${run}`,
};
/** Calendars this stand-in knows: made this run, or by an earlier run (the local database remembers them). */
const knownCalendar = (id: string) => google.created.some(c => c.id === id) || id.startsWith('c_test');

/** Checks the Worker's own token like Google's token exchange: through its published key. */
async function refusal(jwt: string): Promise<string | null> {
  const [h, p, sig] = jwt.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString()), claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  if (claims.iss !== ISSUER) return `issuer ${claims.iss}`;
  // Google reads the discovery document at the issuer; here the booking Worker is at BASE_URL.
  const discovery = await (await fetch(`${BASE_URL}/.well-known/openid-configuration`)).json();
  if (discovery.issuer !== ISSUER || discovery.jwks_uri !== `${ISSUER}/.well-known/jwks.json`) return 'discovery document';
  const { keys } = await (await fetch(`${BASE_URL}/.well-known/jwks.json`)).json();
  if (keys.some((k: Record<string, unknown>) => 'd' in k || 'p' in k)) return 'private key published';
  const jwk = keys.find((k: { kid: string }) => k.kid === header.kid);
  if (!jwk || header.alg !== 'RS256') return 'unknown key';
  if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk as NodeJwk, format: 'jwk' }), Buffer.from(sig, 'base64url'))) return 'signature';
  const now = Date.now() / 1000;
  if (claims.aud !== AUDIENCE) return 'audience';
  if (claims.sub !== 'prenota') return 'subject (attribute condition)';
  if (!(claims.exp > now && claims.iat <= now + 60 && claims.exp - claims.iat <= 3600)) return 'lifetime';
  return null;
}

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    const send = (status: number, data?: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(data === undefined ? '' : JSON.stringify(data)); };
    const url = new URL(req.url ?? '/', 'http://127.0.0.1:8092');
    if (google.failing) return send(503, { error: 'unavailable' });
    if (url.pathname === '/sts' && req.method === 'POST') {
      google.signIns++;
      const form = new URLSearchParams(body);
      const wrong = form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:token-exchange' ? 'grant type'
        : form.get('audience') !== AUDIENCE ? 'audience parameter'
        : form.get('subject_token_type') !== 'urn:ietf:params:oauth:token-type:jwt' ? 'token type'
        : await refusal(form.get('subject_token') ?? '');
      if (wrong) { google.refused.push(wrong); return send(400, { error: 'invalid_grant', error_description: wrong }); }
      return send(200, { access_token: federated, token_type: 'Bearer', expires_in: 3600 });
    }
    if (decodeURIComponent(url.pathname) === `/iam/projects/-/serviceAccounts/${ACCOUNT}:generateAccessToken` && req.method === 'POST') {
      if (req.headers.authorization !== `Bearer ${federated}`) return send(401, { error: 'unauthenticated' });
      const scope = JSON.parse(body).scope;
      if (scope?.length !== 1 || !tokens[scope[0]]) return send(400, { error: 'scope' });
      return send(200, { accessToken: tokens[scope[0]], expireTime: new Date(Date.now() + 3600_000).toISOString() });
    }
    const auth = req.headers.authorization ?? '';
    const wide = auth === `Bearer ${tokens['https://www.googleapis.com/auth/calendar']}`;
    if (!wide && auth !== `Bearer ${tokens['https://www.googleapis.com/auth/calendar.events']}`) return send(401, { error: 'unauthenticated' });
    if (url.pathname === '/calendar/v3/calendars' && req.method === 'POST') {
      if (!wide) return send(403, { error: 'insufficient scope' });
      const c = { ...JSON.parse(body), id: `c_test${run}${google.created.length}@group.calendar.google.com` };
      google.created.push(c);
      return send(200, c);
    }
    const acl = /^\/calendar\/v3\/calendars\/([^/]+)\/acl$/.exec(url.pathname);
    if (acl && req.method === 'POST') {
      if (!wide) return send(403, { error: 'insufficient scope' });
      const { role, scope } = JSON.parse(body);
      google.shared.push({ calendar: decodeURIComponent(acl[1]), role, email: scope.value });
      return send(200, {});
    }
    // Everyday work must manage with the events-only token.
    if (wide) return send(400, { error: 'events used the wide scope' });
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?$/.exec(url.pathname);
    if (!m || !knownCalendar(decodeURIComponent(m[1]))) return send(404, { error: 'not found' });
    const id = m[2];
    if (req.method === 'GET' && !id) {
      const [k, v] = (url.searchParams.get('privateExtendedProperty') ?? '').split('=');
      return send(200, { items: [...events.values()].filter(e => e.status !== 'cancelled' && e.extendedProperties?.private?.[k] === v) });
    }
    if (req.method === 'POST' && !id) { const e = JSON.parse(body); events.set(e.id, e); return send(200, e); }
    if (req.method === 'PUT' && id) { if (!events.has(id)) return send(404, { error: 'not found' }); events.set(id, JSON.parse(body)); return send(200, events.get(id)); }
    if (req.method === 'DELETE' && id) {
      const e = events.get(id);
      if (!e || e.status === 'cancelled') return send(410, { error: 'deleted' });
      e.status = 'cancelled';
      return send(204);
    }
    send(400, { error: 'unexpected' });
  });
  await new Promise<void>(resolve => server.listen(8092, '0.0.0.0', resolve));
});
test.afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));
test.beforeEach(() => { google.failing = false; });

const idOf = (date: string, time: string) => `prenota${date.replace(/-/g, '')}${time.replace(':', '')}`;
/** The live event for a time, once the background sync has run. */
const live = (date: string, time: string) => {
  const e = events.get(idOf(date, time));
  return e && e.status !== 'cancelled' ? e : undefined;
};

test.describe('Google calendar', { annotation: { type: 'area', description: 'Google Calendar' } }, () => {
  test.describe.configure({ mode: 'serial' });

  test('an admin creates the calendar: the service account makes it, shares it with the visits account as co-owner, and sends the visits', { tag: ['@high'] }, async ({ page, request }) => {
    const before = await (await request.get(`${ADMIN_URL}/api/gcal`)).json();
    if (before.calendarId) {
      // The local database already has one from an earlier run: a second is refused.
      const again = await request.post(`${ADMIN_URL}/api/gcal/setup`, { data: { owner: 'visite@example.invalid' } });
      expect(again.ok()).toBeFalsy();
      expect((await again.json()).error).toContain('esiste già');
      expect(google.created).toEqual([]);
      return;
    }
    await page.goto(`${ADMIN_URL}/`);
    await page.getByRole('tab', { name: 'Impostazioni' }).click();
    await expect(page.locator('#gcal-status')).toContainText('non è ancora stato creato');
    await expect(page.getByRole('button', { name: 'Sincronizza ora' })).toBeHidden();
    await page.getByLabel('Account Google co-proprietario').fill('visite@example.invalid');
    await page.getByRole('button', { name: 'Crea il calendario' }).click();
    await expect(page.locator('#gcal-message')).toContainText('Calendario creato e condiviso', { timeout: 60_000 });
    expect(google.created).toEqual([expect.objectContaining({ summary: 'Visite – Tenuta Roveglia', timeZone: 'Europe/Rome' })]);
    expect(google.shared).toEqual([{ calendar: google.created[0].id, role: 'owner', email: 'visite@example.invalid' }]);
    await expect(page.locator('#gcal-status')).toContainText(google.created[0].id);
    await expect(page.getByRole('button', { name: 'Sincronizza ora' })).toBeVisible();
    await expect(page.locator('#gcal-setup-form')).toBeHidden();
  });

  test('only admins can create the calendar', { tag: ['@medium'] }, async ({ request }) => {
    const res = await request.post(`${ADMIN_URL}/api/gcal/setup`, { headers: { 'x-dev-staff': 'guida.x@example.invalid' }, data: { owner: 'x@example.invalid' } });
    expect(res.status()).toBe(403);
  });

  test('a guest\'s booking appears in the staff calendar, signed in as the service account, and goes when cancelled', { tag: ['@high'] }, async ({ request }) => {
    const date = await emptyDay(request);
    const name = `Calendario ${Date.now()}`;
    const res = await request.post(`${BASE_URL}/api/bookings`, { data: { ...bookingBody({ date, time: '15:00', adults: 2, teens: 1, name, notes: 'Celiaco' }), language: 'en' } });
    expect(res.status()).toBe(201);
    await expect.poll(() => live(date, '15:00')?.summary).toBe('Visite 15:00 · EN 3 · 3 ospiti');
    const e = live(date, '15:00')!;
    expect(e.start).toEqual({ dateTime: `${date}T15:00:00`, timeZone: 'Europe/Rome' });
    expect(e.end.dateTime).toBe(`${date}T16:30:00`); // Percorso di Benvenuto: 90 minutes
    expect(e.description).toContain('Inglese: 3/');
    expect(e.description).toContain('guida: Guida di prova');
    expect(e.description).toContain(`• ${name} · Percorso di Benvenuto · 2 ad., 1 rag.`);
    expect(e.description).toContain('Celiaco');
    expect(e.description).toContain('Prenotazioni: http://localhost:8788/');
    expect(google.refused).toEqual([]);
    expect(google.signIns).toBeGreaterThan(0);

    const { token } = await res.json();
    expect((await request.post(`${BASE_URL}/api/bookings/${token}/cancel`)).ok()).toBeTruthy();
    await expect.poll(() => live(date, '15:00')).toBeUndefined();
  });

  test('staff moving a booking moves the event; a visit left without a guide is marked ⚠', { tag: ['@high'] }, async ({ request }) => {
    const date = await emptyDay(request);
    const created = await request.post(`${ADMIN_URL}/api/bookings`, { data: { ...bookingBody({ date, time: '10:30', adults: 4 }), language: 'it' } });
    expect(created.status()).toBe(201);
    const booking = await created.json();
    await expect.poll(() => live(date, '10:30')?.summary).toBe('Visite 10:30 · IT 4 · 4 ospiti');
    expect((await request.put(`${ADMIN_URL}/api/bookings/${booking.id}`, { data: { ...bookingBody({ date, time: '15:00', adults: 4 }), language: 'it' } })).ok()).toBeTruthy();
    await expect.poll(() => live(date, '10:30')).toBeUndefined();
    await expect.poll(() => live(date, '15:00')?.summary).toBe('Visite 15:00 · IT 4 · 4 ospiti');

    // The guide takes the afternoon off: the calendar says the visit has no guide…
    const exception = `${ADMIN_URL}/api/staff/${TEST_GUIDE}/exceptions`;
    await request.put(exception, { data: { date, time: '15:00', available: false } });
    await expect.poll(() => live(date, '15:00')?.summary).toBe('⚠ Visite 15:00 · IT 4 · 4 ospiti');
    expect(live(date, '15:00')!.description).toContain('guida: NESSUNA, da sistemare');
    // …until they're back.
    await request.delete(exception, { data: { date, time: '15:00' } });
    await expect.poll(() => live(date, '15:00')?.summary).toBe('Visite 15:00 · IT 4 · 4 ospiti');
  });

  test('if Google is down, the booking still goes through, the admin shows the problem, and "Sincronizza ora" catches up', { tag: ['@high'] }, async ({ page, request }) => {
    const date = await emptyDay(request);
    google.failing = true;
    const res = await request.post(`${BASE_URL}/api/bookings`, { data: { ...bookingBody({ date, time: '15:00', adults: 2 }), language: 'it' } });
    expect(res.status()).toBe(201);
    await expect.poll(async () => (await (await request.get(`${ADMIN_URL}/api/gcal`)).json()).lastError).toContain('503');
    expect(live(date, '15:00')).toBeUndefined();

    google.failing = false;
    // A stray event of ours with no bookings behind it any more is removed by the full sync.
    events.set('prenota203001011030', { id: 'prenota203001011030', summary: 'old', description: '', status: 'confirmed', start: { dateTime: '2030-01-01T10:30:00', timeZone: 'Europe/Rome' }, end: { dateTime: '2030-01-01T12:00:00' }, extendedProperties: { private: { prenota: '1' } } });
    await page.goto(`${ADMIN_URL}/`);
    await page.getByRole('tab', { name: 'Impostazioni' }).click();
    await expect(page.locator('#gcal-status')).toContainText('Ultimo errore');
    await page.getByRole('button', { name: 'Sincronizza ora' }).click();
    await expect(page.locator('#gcal-message')).toContainText('orari aggiornati', { timeout: 60_000 });
    await expect(page.locator('#gcal-message')).toContainText('1 tolti');
    await expect(page.locator('#gcal-status')).not.toContainText('Ultimo errore');
    expect(live(date, '15:00')?.summary).toBe('Visite 15:00 · IT 2 · 2 ospiti');
    expect(live('2030-01-01', '10:30')).toBeUndefined();
  });

  test('only admins can run a full sync', { tag: ['@medium'] }, async ({ request }) => {
    const res = await request.post(`${ADMIN_URL}/api/gcal/sync`, { headers: { 'x-dev-staff': 'guida.x@example.invalid' }, data: {} });
    expect(res.status()).toBe(403);
  });
});
