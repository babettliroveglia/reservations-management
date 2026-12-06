// The staff admin Worker: booking list, cancellations, extra closure days and capacity. It shares the D1
// database with the public Worker. Every request, pages included, needs a valid Cloudflare Access login
// (src/access.ts). Without Access configured it refuses everything, except on localhost when
// DEV_ADMIN_EMAIL is set (local development only).
import { accessEmail } from './access.ts';
import { checkBooking, newToken } from './booking-input.ts';
import { afterChange, setupCalendar, syncAll, syncFuture, syncSlot, syncStatus, type SyncEnv } from './calendar-sync.ts';
import {
  bookingById, bookingsBetween, calendarDays, cancelBooking, getClosures, getSettings, getTastings, insertBookingIfRoom,
  updateBookingIfRoom, visitsWithoutGuide,
} from './db.ts';
import { LANGUAGES, isLanguage } from './guides.ts';
import { addDays, isValidDate, nowInItaly } from './rules.ts';
import { allStaff, exceptionsOf, staffByEmail, weeklyOf } from './staff.ts';

export interface Env extends SyncEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  /** e.g. "roveglia.cloudflareaccess.com" */
  ACCESS_TEAM_DOMAIN?: string;
  /** The Access application's "AUD" tag. */
  ACCESS_AUD?: string;
  DEV_ADMIN_EMAIL?: string;
  /** Comma-separated emails of the admins, who manage settings and everyone's availability. A secret, not in the repo. */
  ADMIN_EMAILS?: string;
  /** The public booking site, e.g. "https://prenota-test.<subdomain>.workers.dev", to show guests' links. */
  PUBLIC_URL?: string;
}

const FULL = 'A quell\'orario non c\'è una guida libera per questo gruppo in questa lingua (o non ci sono abbastanza posti).';

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const problem = (message: string, status = 400) => json({ error: message }, status);

async function staffEmail(request: Request, env: Env, url: URL): Promise<string | null> {
  if (env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) {
    return accessEmail(request.headers.get('cf-access-jwt-assertion'), env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!local || !env.DEV_ADMIN_EMAIL) return null;
  // Local development only: tests act as another staff member with this header.
  return request.headers.get('x-dev-staff') || env.DEV_ADMIN_EMAIL;
}

const isAdmin = (env: Env, email: string) =>
  (env.ADMIN_EMAILS ?? '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean).includes(email.toLowerCase());
const ONLY_ADMIN = 'Solo gli amministratori possono farlo.';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

async function api(request: Request, env: Env, url: URL, staff: string, ctx: ExecutionContext): Promise<Response> {
  const path = url.pathname;
  const method = request.method;
  if (method !== 'GET' && !request.headers.get('content-type')?.startsWith('application/json')) {
    return problem('Richiesta non valida.', 415);
  }
  const admin = isAdmin(env, staff);
  // The Google calendar follows in the background; a failure there never stops the change itself.
  const later = (work: () => Promise<unknown>) => afterChange(env, ctx, work);
  const resyncAll = () => later(() => syncFuture(env));

  if (path === '/api/me' && method === 'GET') {
    const settings = await getSettings(env.DB);
    // Everyone who signs in is on the staff list, so they can set their own availability.
    await env.DB.prepare('INSERT INTO staff (email) VALUES (?1) ON CONFLICT(email) DO NOTHING').bind(staff).run();
    return json({
      email: staff, admin, today: nowInItaly().date, publicUrl: env.PUBLIC_URL?.replace(/\/$/, '') ?? null,
      tastings: await getTastings(env.DB, false), slotTimes: settings.slotTimes, languages: LANGUAGES,
    });
  }

  // Staff and their availability. Everyone manages their own; admins manage everyone's.
  if (path === '/api/staff' && method === 'GET') {
    const list = await allStaff(env.DB);
    return json({ staff: admin ? list : list.filter(s => s.email === staff) });
  }
  const person = path.match(/^\/api\/staff\/([^/]+)(\/weekly|\/exceptions)?$/);
  if (person) {
    const email = decodeURIComponent(person[1]).trim().toLowerCase();
    const part = person[2];
    if (email !== staff.toLowerCase() && !admin) return problem(ONLY_ADMIN, 403);
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) return problem('Email non valida.');
    const body = method === 'GET' ? {} : ((await request.json().catch(() => null)) as Record<string, unknown> | null);
    if (!body) return problem('Richiesta non valida.');
    const exists = await staffByEmail(env.DB, email);

    if (!part && method === 'PUT') {
      const languages = Array.isArray(body.languages) ? body.languages : [];
      if (!languages.every(isLanguage)) return problem('Lingua non valida.');
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : exists?.name ?? '';
      // Only admins add people or switch them off.
      if (!exists && !admin) return problem(ONLY_ADMIN, 403);
      const active = admin && typeof body.active === 'boolean' ? body.active : exists?.active ?? true;
      await env.DB.prepare(`INSERT INTO staff (email, name, languages, active) VALUES (?1, ?2, ?3, ?4)
                            ON CONFLICT(email) DO UPDATE SET name = ?2, languages = ?3, active = ?4`)
        .bind(email, name, [...new Set(languages)].join(','), active ? 1 : 0).run();
      await resyncAll();
      return json(await staffByEmail(env.DB, email));
    }
    if (!exists) return problem('Persona non trovata.', 404);
    if (!part && method === 'GET') {
      return json({ ...exists, weekly: await weeklyOf(env.DB, email), exceptions: await exceptionsOf(env.DB, email, nowInItaly().date) });
    }
    if (part === '/weekly' && method === 'PUT') {
      const slots = Array.isArray(body.slots) ? body.slots as { weekday?: unknown; time?: unknown }[] : null;
      if (!slots || !slots.every(w => Number.isInteger(w.weekday) && Number(w.weekday) >= 1 && Number(w.weekday) <= 7 && typeof w.time === 'string' && TIME.test(w.time))) {
        return problem('Disponibilità non valida.');
      }
      const insert = env.DB.prepare('INSERT OR IGNORE INTO staff_weekly (email, weekday, time) VALUES (?1, ?2, ?3)');
      await env.DB.batch([
        env.DB.prepare('DELETE FROM staff_weekly WHERE email = ?1').bind(email),
        ...slots.map(w => insert.bind(email, w.weekday, w.time)),
      ]);
      await resyncAll();
      return json({ weekly: await weeklyOf(env.DB, email) });
    }
    if (part === '/exceptions' && (method === 'PUT' || method === 'DELETE')) {
      const date = body.date, time = typeof body.time === 'string' ? body.time : '';
      if (!isValidDate(date) || (time !== '' && !TIME.test(time))) return problem('Data o orario non validi.');
      if (method === 'DELETE') {
        await env.DB.prepare('DELETE FROM staff_exceptions WHERE email = ?1 AND date = ?2 AND time = ?3').bind(email, date, time).run();
      } else {
        if (typeof body.available !== 'boolean') return problem('Richiesta non valida.');
        const note = typeof body.note === 'string' ? body.note.trim().slice(0, 120) : '';
        await env.DB.prepare(`INSERT INTO staff_exceptions (email, date, time, available, note) VALUES (?1, ?2, ?3, ?4, ?5)
                              ON CONFLICT(email, date, time) DO UPDATE SET available = ?4, note = ?5`)
          .bind(email, date, time, body.available ? 1 : 0, note).run();
      }
      await resyncAll();
      return json({ exceptions: await exceptionsOf(env.DB, email, nowInItaly().date) });
    }
  }

  // Visits left without a guide (e.g. after someone changed their availability): staff must sort them out.
  if (path === '/api/problems' && method === 'GET') {
    const today = nowInItaly().date;
    const { horizonDays } = await getSettings(env.DB);
    return json({ withoutGuide: await visitsWithoutGuide(env.DB, today, addDays(today, horizonDays + 30)) });
  }

  if (path === '/api/bookings' && method === 'POST') {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return problem('Richiesta non valida.');
    const checked = await checkBooking(env.DB, body, { staff: true });
    if (!checked.ok) return problem(checked.error);
    const booking = { token: newToken(), ...checked.booking };
    if (!(await insertBookingIfRoom(env.DB, booking, staff))) return problem(FULL, 409);
    await later(() => syncSlot(env, booking.date, booking.time));
    const { results } = await env.DB.prepare('SELECT id FROM bookings WHERE token = ?1').bind(booking.token).all<{ id: number }>();
    return json(await bookingById(env.DB, results[0].id), 201);
  }

  const one = path.match(/^\/api\/bookings\/(\d+)$/);
  if (one) {
    const existing = await bookingById(env.DB, Number(one[1]));
    if (!existing) return problem('Prenotazione non trovata.', 404);
    if (method === 'GET') return json(existing);
    if (method === 'PUT') {
      if (existing.status !== 'confirmed') return problem('Una prenotazione annullata non si può modificare.', 409);
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body) return problem('Richiesta non valida.');
      const checked = await checkBooking(env.DB, body, { staff: true, existing });
      if (!checked.ok) return problem(checked.error);
      if (!(await updateBookingIfRoom(env.DB, existing, checked.booking, staff))) return problem(FULL, 409);
      await later(() => syncSlot(env, existing.date, existing.time).then(() => syncSlot(env, checked.booking.date, checked.booking.time)));
      return json(await bookingById(env.DB, existing.id));
    }
  }

  if (path === '/api/bookings' && method === 'GET') {
    const from = url.searchParams.get('from') ?? nowInItaly().date;
    const to = url.searchParams.get('to') ?? addDays(from, 30);
    if (!isValidDate(from) || !isValidDate(to) || to < from) return problem('Intervallo di date non valido.');
    return json({ bookings: await bookingsBetween(env.DB, from, to) });
  }

  if (path === '/api/calendar' && method === 'GET') {
    const from = url.searchParams.get('from') ?? '', to = url.searchParams.get('to') ?? '';
    if (!isValidDate(from) || !isValidDate(to) || to < from || addDays(from, 62) < to) return problem('Intervallo di date non valido.');
    return json(await calendarDays(env.DB, from, to));
  }

  const cancel = path.match(/^\/api\/bookings\/(\d+)\/cancel$/);
  if (cancel && method === 'POST') {
    const booking = await bookingById(env.DB, Number(cancel[1]));
    const ok = await cancelBooking(env.DB, { id: Number(cancel[1]) }, staff);
    if (ok && booking) await later(() => syncSlot(env, booking.date, booking.time));
    return ok ? json({ ok: true }) : problem('Prenotazione non trovata o già annullata.', 404);
  }

  if (path === '/api/closures' && method === 'GET') {
    const from = url.searchParams.get('from') ?? nowInItaly().date;
    const closures = await getClosures(env.DB, from, addDays(from, 730));
    return json({ closures: [...closures].map(([date, reason]) => ({ date, reason })) });
  }

  const closure = path.match(/^\/api\/closures\/(\d{4}-\d{2}-\d{2})$/);
  if (closure && isValidDate(closure[1])) {
    if (method === 'PUT') {
      const body = (await request.json().catch(() => ({}))) as { reason?: unknown };
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 120) : '';
      await env.DB.prepare('INSERT INTO closures (date, reason) VALUES (?1, ?2) ON CONFLICT(date) DO UPDATE SET reason = ?2')
        .bind(closure[1], reason).run();
      const { results } = await env.DB
        .prepare(`SELECT COUNT(*) AS n FROM bookings WHERE date = ?1 AND status = 'confirmed'`).bind(closure[1]).all<{ n: number }>();
      return json({ ok: true, bookingsOnThatDay: results[0]?.n ?? 0 });
    }
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM closures WHERE date = ?1').bind(closure[1]).run();
      return json({ ok: true });
    }
  }

  if (path === '/api/settings' && method === 'GET') return json(await getSettings(env.DB));

  if (path === '/api/settings' && method === 'PUT') {
    if (!admin) return problem(ONLY_ADMIN, 403);
    const body = (await request.json().catch(() => ({}))) as {
      slotTimes?: unknown; slotCapacity?: unknown; horizonDays?: unknown; maxParty?: unknown; noticeMinutes?: unknown;
    };
    const times = Array.isArray(body.slotTimes) ? body.slotTimes.map(String).map(t => t.trim()) : [];
    const capacity = Number(body.slotCapacity), horizon = Number(body.horizonDays);
    const maxParty = Number(body.maxParty), notice = Number(body.noticeMinutes);
    if (!times.length || times.some(t => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return problem('Orari non validi (es. 10:30).');
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) return problem('Capienza non valida.');
    if (!Number.isInteger(horizon) || horizon < 1 || horizon > 730) return problem('Giorni di anticipo non validi.');
    if (!Number.isInteger(maxParty) || maxParty < 1 || maxParty > 100) return problem('Numero massimo di persone per prenotazione non valido.');
    if (!Number.isInteger(notice) || notice < 0 || notice > 2880) return problem('Preavviso non valido (in minuti, da 0 a 2880).');
    const set = env.DB.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2');
    await env.DB.batch([
      set.bind('slot_times', [...new Set(times)].sort().join(',')),
      set.bind('slot_capacity', String(capacity)),
      set.bind('horizon_days', String(horizon)),
      set.bind('max_party', String(maxParty)),
      set.bind('notice_minutes', String(notice)),
    ]);
    await resyncAll();
    return json(await getSettings(env.DB));
  }

  // The shared Google calendar: its state, and a full sync on request (admins).
  if (path === '/api/gcal' && method === 'GET') return json(await syncStatus(env));
  if (path === '/api/gcal/setup' && method === 'POST') {
    if (!admin) return problem(ONLY_ADMIN, 403);
    const body = (await request.json().catch(() => null)) as { owner?: unknown } | null;
    const owner = typeof body?.owner === 'string' ? body.owner.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner)) return problem('Indica l’indirizzo email dell’account Google.');
    try {
      return json({ ...(await setupCalendar(env, owner)), ...(await syncStatus(env)) });
    } catch (err) {
      return problem(`Creazione del calendario non riuscita: ${(err as Error).message}`, 502);
    }
  }
  if (path === '/api/gcal/sync' && method === 'POST') {
    if (!admin) return problem(ONLY_ADMIN, 403);
    try {
      return json({ ...(await syncAll(env)), ...(await syncStatus(env)) });
    } catch (err) {
      return problem(`Sincronizzazione non riuscita: ${(err as Error).message}`, 502);
    }
  }

  return problem('Non trovato.', 404);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const staff = await staffEmail(request, env, url);
    if (!staff) {
      return new Response('Accesso riservato al personale di Tenuta Roveglia.', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (url.pathname.startsWith('/api/')) {
      try {
        return await api(request, env, url, staff, ctx);
      } catch (err) {
        console.error(err);
        return problem('Errore del server.', 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
