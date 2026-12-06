// The shared Google calendar (src/calendar-sync.ts, src/gcal.ts), against a stand-in for Google on
// port 8092 that checks the service account's signed sign-in like Google does. The local Workers are
// pointed at it by .dev.vars (dev.sh), whose throwaway key we read to check the signature.
import { createPrivateKey, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { expect, test } from '@playwright/test';
import { ADMIN_URL, BASE_URL, IS_LOCAL, TEST_GUIDE, bookingBody, emptyDay } from '../helpers';

test.skip(!IS_LOCAL, 'Uses the local stand-in for Google');
test.skip(({ isMobile }) => isMobile, 'Admin is tested on desktop');

interface GEvent { id: string; summary: string; description: string; status: string; start: { dateTime: string; timeZone: string }; end: { dateTime: string }; extendedProperties: { private: Record<string, string> } }
const events = new Map<string, GEvent>();
const google = { failing: false, signIns: 0, badSignIns: 0 };
let server: Server;
// A new token each run: the Workers remember the last one, and must sign in again when it's refused.
const token = `test-token-${Date.now()}`;

const stored = (() => { try { return /^GCAL_SERVICE_ACCOUNT='(.+)'$/m.exec(readFileSync('/prenota/.dev.vars', 'utf8'))?.[1]; } catch { return undefined; } })();
test.skip(!stored, 'The local Google calendar settings (dev.sh, .dev.vars) are missing');
const account = (stored ? JSON.parse(stored) : { client_email: '', private_key: '' }) as { client_email: string; private_key: string };
const publicKey = stored
  ? createPublicKey(createPrivateKey(`-----BEGIN PRIVATE KEY-----\n${account.private_key.replace(/-----[^-]+-----/g, '').match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`))
  : null!;

/** Checks a JWT bearer assertion like Google: signed with the service account's key, for the calendar. */
function validAssertion(jwt: string): boolean {
  const [h, p, sig] = jwt.split('.');
  if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, 'base64url'))) return false;
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  return claims.iss === account.client_email && claims.scope === 'https://www.googleapis.com/auth/calendar.events' && claims.exp > Date.now() / 1000;
}

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    const send = (status: number, data?: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(data === undefined ? '' : JSON.stringify(data)); };
    const url = new URL(req.url ?? '/', 'http://127.0.0.1:8092');
    if (google.failing) return send(503, { error: 'unavailable' });
    if (url.pathname === '/token') {
      google.signIns++;
      const form = new URLSearchParams(body);
      if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer' || !validAssertion(form.get('assertion') ?? '')) {
        google.badSignIns++;
        return send(400, { error: 'invalid_grant' });
      }
      return send(200, { access_token: token, expires_in: 3600, token_type: 'Bearer' });
    }
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: 'unauthenticated' });
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?$/.exec(url.pathname);
    if (!m || decodeURIComponent(m[1]) !== 'test-calendar@local.invalid') return send(404, { error: 'not found' });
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
    expect(google.badSignIns).toBe(0);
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
