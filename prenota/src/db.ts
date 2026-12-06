// D1 queries shared by the public and admin Workers.
import { planSlot } from './guides.ts';
import { addDays, closedReason, isBookable, nowInItaly, type Tasting } from './rules.ts';
import { bookingFits, guideData, guidesAt, slotBookings } from './staff.ts';

export interface Settings {
  slotTimes: string[];
  /** Guests per start time, all tastings together. */
  slotCapacity: number;
  horizonDays: number;
  /** The most people (all ages) one online booking can have; staff can book bigger groups. */
  maxParty: number;
  /** Guests can book until this many minutes before the start. */
  noticeMinutes: number;
}

export interface Booking {
  id: number; token: string; date: string; time: string; tasting_id: string; tasting_name: string;
  adults: number; teens: number; children: number; guests: number; language: string;
  name: string; email: string; phone: string; notes: string; price_cents: number;
  status: 'confirmed' | 'cancelled'; cancelled_by: string | null; created_at: string; cancelled_at: string | null;
  created_by: string | null; updated_by: string | null; updated_at: string | null;
}

export async function getSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const s = new Map(results.map(r => [r.key, r.value]));
  return {
    slotTimes: (s.get('slot_times') ?? '10:30,15:00').split(',').map(t => t.trim()).filter(Boolean).sort(),
    slotCapacity: Number(s.get('slot_capacity') ?? 14),
    horizonDays: Number(s.get('horizon_days') ?? 180),
    maxParty: Number(s.get('max_party') ?? 10),
    noticeMinutes: Number(s.get('notice_minutes') ?? 60),
  };
}

export async function getTastings(db: D1Database, activeOnly = true): Promise<Tasting[]> {
  const { results } = await db
    .prepare(`SELECT id, name, description, duration_min, price_adult_cents, teen_discount_pct, min_adults, max_adults
              FROM tastings ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY sort`)
    .all<Tasting>();
  return results;
}

export async function getClosures(db: D1Database, from: string, to: string): Promise<Map<string, string>> {
  const { results } = await db
    .prepare('SELECT date, reason FROM closures WHERE date BETWEEN ?1 AND ?2 ORDER BY date')
    .bind(from, to)
    .all<{ date: string; reason: string }>();
  return new Map(results.map(r => [r.date, r.reason]));
}

export interface DayAvailability {
  date: string;
  closed: string | null;
  /** Start times with at least one guide free; available = the largest group that can still book in the language. */
  slots: { time: string; available: number }[];
}

/**
 * Places left in a language at each start time for `days` days from `from` (Italian dates). Times with
 * no guide free aren't listed; times too soon to book online show 0.
 */
export async function availability(db: D1Database, from: string, days: number, lang: string): Promise<DayAvailability[]> {
  const to = addDays(from, days - 1);
  const [settings, closures, data, booked] = await Promise.all([getSettings(db), getClosures(db, from, to), guideData(db, from, to), slotBookings(db, from, to)]);
  const now = nowInItaly();
  const out: DayAvailability[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    const closed = closedReason(date, closures);
    const slots: DayAvailability['slots'] = [];
    if (!closed) {
      for (const time of settings.slotTimes) {
        const guides = guidesAt(data, date, time);
        if (!guides.length) continue;
        const plan = planSlot(guides, booked.get(`${date} ${time}`) ?? [], settings.slotCapacity);
        slots.push({ time, available: isBookable(date, time, settings.noticeMinutes, now) ? plan.offer[lang] ?? 0 : 0 });
      }
    }
    out.push({ date, closed, slots });
  }
  return out;
}

/** The languages guides can lead visits in (active guides with at least one language). */
export async function offeredLanguages(db: D1Database): Promise<string[]> {
  const { results } = await db.prepare(`SELECT languages FROM staff WHERE active = 1 AND languages <> ''`).all<{ languages: string }>();
  return [...new Set(results.flatMap(r => r.languages.split(',').filter(Boolean)))];
}

export interface CalendarSlot {
  time: string;
  guests: number;
  bookings: number;
  /** Guides free at this time, with their languages. */
  guides: { email: string; name: string; languages: string[] }[];
  /** Visits: bookings in one language together, with the guide leading it (null: none free who speaks it). */
  visits: { language: string; guests: number; guide: string | null; guideName: string | null; bookingIds: number[] }[];
  unassigned: number;
  /** Largest group each language can still take. */
  offer: Record<string, number>;
}

export interface CalendarDay {
  date: string;
  /** Why the day is closed (Sunday, a holiday, a closure staff added), or null. */
  closed: string | null;
  /** Each start time. Times no longer in the settings appear if they have bookings. */
  slots: CalendarSlot[];
}

/** For the staff calendar: every day from `from` to `to`, past days included, with guides and visits. */
export async function calendarDays(db: D1Database, from: string, to: string): Promise<{ capacity: number; days: CalendarDay[] }> {
  const [settings, closures, data, booked] = await Promise.all([getSettings(db), getClosures(db, from, to), guideData(db, from, to), slotBookings(db, from, to)]);
  const days: CalendarDay[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const closed = closedReason(date, closures);
    const extra = [...booked.keys()].filter(k => k.startsWith(`${date} `)).map(k => k.slice(11)).filter(t => !settings.slotTimes.includes(t));
    const times = [...new Set(closed ? extra : [...settings.slotTimes, ...extra])].sort();
    days.push({
      date, closed,
      slots: times.map(time => {
        const bookings = booked.get(`${date} ${time}`) ?? [];
        // A closed day offers no visits, but bookings already there still need their guides.
        const guides = closed && !bookings.length ? [] : guidesAt(data, date, time);
        const plan = planSlot(guides, bookings, settings.slotCapacity);
        const nameOf = (email: string | null) => guides.find(g => g.email === email)?.name ?? null;
        return {
          time, guests: bookings.reduce((n, b) => n + b.guests, 0), bookings: bookings.length, guides,
          visits: plan.visits.map(v => ({ ...v, guideName: nameOf(v.guide) })),
          unassigned: plan.unassigned, offer: closed ? {} : plan.offer,
        };
      }),
    });
  }
  return { capacity: settings.slotCapacity, days };
}

export interface NewBooking {
  token: string; date: string; time: string; tasting_id: string;
  adults: number; teens: number; children: number; guests: number; language: string;
  name: string; email: string; phone: string; notes: string; price_cents: number;
}

/**
 * Saves a booking if a guide can lead it (src/guides.ts). The check needs several queries, so it runs
 * after the insert and looks only at bookings saved before this one: if two guests take the last
 * places at the same moment, the later one finds it doesn't fit and is removed again, and the earlier
 * one stays. Returns false if it didn't fit.
 */
export async function insertBookingIfRoom(db: D1Database, b: NewBooking, createdBy: string | null = null): Promise<boolean> {
  const res = await db
    .prepare(`INSERT INTO bookings (token, date, time, tasting_id, adults, teens, children, guests, language, name, email, phone, notes, price_cents, created_by)
              VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`)
    .bind(b.token, b.date, b.time, b.tasting_id, b.adults, b.teens, b.children, b.guests, b.language,
          b.name, b.email, b.phone, b.notes, b.price_cents, createdBy)
    .run();
  const id = Number(res.meta.last_row_id);
  const { slotCapacity } = await getSettings(db);
  if (await bookingFits(db, b.date, b.time, { id, language: b.language, guests: b.guests }, slotCapacity, true)) return true;
  await db.prepare('DELETE FROM bookings WHERE id = ?1').bind(id).run();
  return false;
}

/**
 * Staff change a confirmed booking. Keeping the same time and language with no more people always fits
 * (even if the guide or capacity changed since); otherwise a guide must be able to lead it. Returns false
 * if the booking can't be changed that way.
 */
export async function updateBookingIfRoom(
  db: D1Database, existing: Booking, b: Omit<NewBooking, 'token'>, by: string,
): Promise<boolean> {
  const same = existing.date === b.date && existing.time === b.time && existing.language === b.language && b.guests <= existing.guests;
  const { slotCapacity } = await getSettings(db);
  if (!same && !(await bookingFits(db, b.date, b.time, { id: existing.id, language: b.language, guests: b.guests }, slotCapacity, false))) return false;
  const res = await db
    .prepare(`UPDATE bookings SET date = ?2, time = ?3, tasting_id = ?4, adults = ?5, teens = ?6, children = ?7, guests = ?8,
                language = ?9, name = ?10, email = ?11, phone = ?12, notes = ?13, price_cents = ?14,
                updated_by = ?15, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
              WHERE id = ?1 AND status = 'confirmed'`)
    .bind(existing.id, b.date, b.time, b.tasting_id, b.adults, b.teens, b.children, b.guests, b.language,
          b.name, b.email, b.phone, b.notes, b.price_cents, by)
    .run();
  return res.meta.changes === 1;
}

/** Visits without a guide from a date on: bookings staff need to move, or a guide to find. */
export async function visitsWithoutGuide(db: D1Database, from: string, to: string) {
  const { days } = await calendarDays(db, from, to);
  return days.flatMap(d => d.slots.flatMap(s => s.visits.filter(v => !v.guide).map(v => ({ date: d.date, time: s.time, ...v }))));
}

const BOOKING_COLUMNS = `b.id, b.token, b.date, b.time, b.tasting_id, t.name AS tasting_name, b.adults, b.teens, b.children,
  b.guests, b.language, b.name, b.email, b.phone, b.notes, b.price_cents, b.status, b.cancelled_by, b.created_at, b.cancelled_at,
  b.created_by, b.updated_by, b.updated_at`;

export async function bookingByToken(db: D1Database, token: string): Promise<Booking | null> {
  return db.prepare(`SELECT ${BOOKING_COLUMNS} FROM bookings b JOIN tastings t ON t.id = b.tasting_id WHERE b.token = ?1`)
    .bind(token).first<Booking>();
}

export async function bookingById(db: D1Database, id: number): Promise<Booking | null> {
  return db.prepare(`SELECT ${BOOKING_COLUMNS} FROM bookings b JOIN tastings t ON t.id = b.tasting_id WHERE b.id = ?1`)
    .bind(id).first<Booking>();
}

export async function bookingsBetween(db: D1Database, from: string, to: string): Promise<Booking[]> {
  const { results } = await db
    .prepare(`SELECT ${BOOKING_COLUMNS} FROM bookings b JOIN tastings t ON t.id = b.tasting_id
              WHERE b.date BETWEEN ?1 AND ?2 ORDER BY b.date, b.time, b.created_at`)
    .bind(from, to)
    .all<Booking>();
  return results;
}

/** Cancels a confirmed booking; returns false if there was nothing to cancel. */
export async function cancelBooking(db: D1Database, where: { token: string } | { id: number }, by: string): Promise<boolean> {
  const [col, val] = 'token' in where ? ['token', where.token] : ['id', where.id];
  const res = await db
    .prepare(`UPDATE bookings SET status = 'cancelled', cancelled_by = ?2, cancelled_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
              WHERE ${col} = ?1 AND status = 'confirmed'`)
    .bind(val, by)
    .run();
  return res.meta.changes === 1;
}
