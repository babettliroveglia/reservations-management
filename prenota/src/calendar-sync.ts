// Keeps the staff's shared Google calendar in step with the bookings: one event per start time with
// bookings, listing its visits (language, guide, guests) and the bookings. Runs after every change, in
// the background (a failure never stops a booking), and in full from the admin ("Sincronizza ora") or
// after availability changes, since those can change which guide leads which visit.
import { bookingsBetween, calendarDays, getSettings, getTastings } from './db.ts';
import { deleteEvent, gcalConfigured, listEventIds, putEvent, type CalendarEvent, type GcalEnv } from './gcal.ts';
import { addDays, nowInItaly, TIME_ZONE } from './rules.ts';

export interface SyncEnv extends GcalEnv {
  DB: D1Database;
  /** The staff pages' address, linked from each event. */
  STAFF_URL?: string;
  /**
   * Local tests only: sync before answering instead of in the background. The local servers share one
   * SQLite file, and background work overlapping the next test's request makes it report "locked".
   */
  SYNC_INLINE?: string;
}

/** Runs calendar work after a change without holding up the answer (or before it, locally; see SYNC_INLINE). */
export async function afterChange(env: SyncEnv, ctx: ExecutionContext, work: () => Promise<unknown>): Promise<void> {
  const run = () => work().catch(err => console.error(err));
  if (env.SYNC_INLINE) await run(); else ctx.waitUntil(run());
}

const MARK = 'prenota=1';
/** Google event IDs allow a–v and 0–9 only. */
export const eventId = (date: string, time: string) => `prenota${date.replace(/-/g, '')}${time.replace(':', '')}`;

const langName = (code: string) => {
  try { return (new Intl.DisplayNames(['it'], { type: 'language' }).of(code) ?? code).replace(/^\p{L}/u, c => c.toUpperCase()); } catch { return code; }
};

/** "YYYY-MM-DDTHH:MM:00" plus minutes, as wall-clock time (the event carries the time zone). */
function later(date: string, time: string, minutes: number): string {
  return new Date(Date.parse(`${date}T${time}:00Z`) + minutes * 60_000).toISOString().slice(0, 19);
}

/** The events for every start time with bookings between two dates, from one pass over the database. */
export async function eventsBetween(env: SyncEnv, from: string, to: string): Promise<CalendarEvent[]> {
  const [{ capacity, days }, all, tastings] = await Promise.all([
    calendarDays(env.DB, from, to), bookingsBetween(env.DB, from, to), getTastings(env.DB, false),
  ]);
  const events: CalendarEvent[] = [];
  for (const day of days) {
    for (const slot of day.slots) {
      const bookings = all.filter(b => b.date === day.date && b.time === slot.time && b.status === 'confirmed');
      if (bookings.length) events.push(slotEvent(env, day.date, slot, bookings, capacity, tastings));
    }
  }
  return events;
}

type Slot = Awaited<ReturnType<typeof calendarDays>>['days'][number]['slots'][number];
type Booked = Awaited<ReturnType<typeof bookingsBetween>>[number];

function slotEvent(env: SyncEnv, date: string, slot: Slot, bookings: Booked[], capacity: number, tastings: { id: string; duration_min: number }[]): CalendarEvent {
  const time = slot.time;
  const guests = bookings.reduce((n, b) => n + b.guests, 0);
  const visits = slot.visits.map(v => `${v.language.toUpperCase()} ${v.guests}`).join(', ');
  const lines: string[] = [];
  for (const v of slot.visits) {
    lines.push(`${langName(v.language)}: ${v.guests}/${capacity} ospiti, guida: ${v.guideName ?? 'NESSUNA, da sistemare'}`);
    for (const b of bookings.filter(b => v.bookingIds.includes(b.id))) {
      const people = [`${b.adults} ad.`, b.teens ? `${b.teens} rag.` : '', b.children ? `${b.children} bamb.` : ''].filter(Boolean).join(', ');
      lines.push(`• ${[b.name, b.tasting_name, people, b.phone, b.email, b.notes].filter(Boolean).join(' · ')}`);
    }
    lines.push('');
  }
  if (env.STAFF_URL) lines.push(`Prenotazioni: ${env.STAFF_URL.replace(/\/$/, '')}/`);
  const minutes = Math.max(60, ...bookings.map(b => tastings.find(t => t.id === b.tasting_id)?.duration_min ?? 0));
  return {
    id: eventId(date, time),
    summary: `${slot.unassigned ? '⚠ ' : ''}Visite ${time} · ${visits} · ${guests} ospiti`,
    description: lines.join('\n').trim(),
    start: { dateTime: `${date}T${time}:00`, timeZone: TIME_ZONE },
    end: { dateTime: later(date, time, minutes), timeZone: TIME_ZONE },
    extendedProperties: { private: { prenota: '1', slot: `${date} ${time}` } },
  };
}

async function hashOf(event: CalendarEvent): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(event)));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

const SET = 'INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2';
const errorText = (err: unknown) => String((err as Error)?.message ?? err).slice(0, 300);

/**
 * Brings the events between two dates up to date: sends only those that changed since last time (all of
 * them with force) and removes those whose bookings are gone. Returns how many were sent and removed.
 */
async function syncRange(env: SyncEnv, from: string, to: string, force: boolean): Promise<{ updated: number; removed: number }> {
  const [events, known] = await Promise.all([
    eventsBetween(env, from, to),
    env.DB.prepare('SELECT id, hash FROM gcal_events WHERE id >= ?1 AND id <= ?2')
      .bind(eventId(from, '00:00'), eventId(to, '99:99')).all<{ id: string; hash: string }>().then(r => r.results),
  ]);
  const sent = new Map(known.map(k => [k.id, k.hash]));
  const writes: D1PreparedStatement[] = [];
  let updated = 0, removed = 0;
  try {
    for (const event of events) {
      const hash = await hashOf(event);
      if (!force && sent.get(event.id) === hash) continue;
      await putEvent(env, event);
      writes.push(env.DB.prepare('INSERT INTO gcal_events (id, hash) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET hash = ?2').bind(event.id, hash));
      updated++;
    }
    const current = new Set(events.map(e => e.id));
    for (const id of sent.keys()) {
      if (current.has(id)) continue;
      await deleteEvent(env, id);
      writes.push(env.DB.prepare('DELETE FROM gcal_events WHERE id = ?1').bind(id));
      removed++;
    }
  } finally {
    // Keep what did reach Google, even if something after it failed.
    if (writes.length) await env.DB.batch(writes);
  }
  return { updated, removed };
}

/** Runs a sync and records the outcome for the admin, writing only when there's something new to say. */
async function recorded<T extends { updated: number; removed: number }>(env: SyncEnv, work: () => Promise<T>, always = false): Promise<T> {
  const before = (await env.DB.prepare(`SELECT value FROM settings WHERE key = 'gcal_last_error'`).first<string>('value')) ?? '';
  try {
    const result = await work();
    const { updated, removed } = result;
    if (always || before || updated || removed) {
      await env.DB.batch([env.DB.prepare(SET).bind('gcal_last_sync', new Date().toISOString()), env.DB.prepare(SET).bind('gcal_last_error', '')]);
    }
    return result;
  } catch (err) {
    console.error(err);
    if (errorText(err) !== before) await env.DB.prepare(SET).bind('gcal_last_error', errorText(err)).run();
    throw err;
  }
}

/** After a booking at one time changes: that day. Never throws; problems are recorded for the admin. */
export async function syncSlot(env: SyncEnv, date: string, _time?: string): Promise<void> {
  if (!gcalConfigured(env)) return;
  await recorded(env, () => syncRange(env, date, date, false)).catch(() => {});
}

// Changes to availability or settings can move guides across every future visit: those re-check all of
// them, sending only what changed. Several at once (e.g. a week saved, then exceptions) run as one.
let running: Promise<void> | null = null;
let again = false;

export function syncFuture(env: SyncEnv): Promise<void> {
  if (!gcalConfigured(env)) return Promise.resolve();
  if (running) { again = true; return running; }
  running = (async () => {
    do {
      again = false;
      const today = nowInItaly().date;
      const { horizonDays } = await getSettings(env.DB);
      await recorded(env, () => syncRange(env, today, addDays(today, horizonDays + 365), false)).catch(() => {});
    } while (again);
  })().finally(() => { running = null; });
  return running;
}

/** "Sincronizza ora": sends every future event again, and removes any of ours Google has that we don't. */
export async function syncAll(env: SyncEnv): Promise<{ updated: number; removed: number }> {
  if (!gcalConfigured(env)) throw new Error('Il calendario Google non è configurato.');
  return recorded(env, async () => {
    const today = nowInItaly().date;
    const { horizonDays } = await getSettings(env.DB);
    const result = await syncRange(env, today, addDays(today, horizonDays + 365), true);
    const keep = new Set((await env.DB.prepare('SELECT id FROM gcal_events WHERE id >= ?1').bind(eventId(today, '00:00')).all<{ id: string }>()).results.map(r => r.id));
    for (const id of await listEventIds(env, MARK, `${today}T00:00:00Z`)) {
      if (!keep.has(id)) { await deleteEvent(env, id); result.removed++; }
    }
    return result;
  }, true);
}

/** The sync's state, for the admin. */
export async function syncStatus(env: SyncEnv) {
  const { results } = await env.DB.prepare(`SELECT key, value FROM settings WHERE key IN ('gcal_last_sync', 'gcal_last_error')`)
    .all<{ key: string; value: string }>();
  const get = (k: string) => results.find(r => r.key === k)?.value || null;
  return { configured: gcalConfigured(env), calendarId: env.GCAL_CALENDAR_ID ?? null, lastSync: get('gcal_last_sync'), lastError: get('gcal_last_error') };
}
