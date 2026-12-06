// Staff and their availability (D1), and the plan of visits at each start time (src/guides.ts).
import { fits, isFree, planSlot, type AvailabilityException, type Guide, type SlotBooking, type SlotPlan, type WeeklySlot } from './guides.ts';

export interface StaffMember { email: string; name: string; languages: string[]; active: boolean }

const toStaff = (r: { email: string; name: string; languages: string; active: number }): StaffMember =>
  ({ email: r.email, name: r.name, languages: r.languages.split(',').filter(Boolean), active: r.active === 1 });

export async function allStaff(db: D1Database): Promise<StaffMember[]> {
  const { results } = await db.prepare('SELECT email, name, languages, active FROM staff ORDER BY active DESC, name, email')
    .all<{ email: string; name: string; languages: string; active: number }>();
  return results.map(toStaff);
}

export async function staffByEmail(db: D1Database, email: string): Promise<StaffMember | null> {
  const r = await db.prepare('SELECT email, name, languages, active FROM staff WHERE email = ?1').bind(email)
    .first<{ email: string; name: string; languages: string; active: number }>();
  return r ? toStaff(r) : null;
}

export async function weeklyOf(db: D1Database, email: string): Promise<WeeklySlot[]> {
  const { results } = await db.prepare('SELECT weekday, time FROM staff_weekly WHERE email = ?1 ORDER BY weekday, time')
    .bind(email).all<WeeklySlot>();
  return results;
}

export interface ExceptionRow { date: string; time: string; available: boolean; note: string }
export async function exceptionsOf(db: D1Database, email: string, from: string): Promise<ExceptionRow[]> {
  const { results } = await db
    .prepare('SELECT date, time, available, note FROM staff_exceptions WHERE email = ?1 AND date >= ?2 ORDER BY date, time')
    .bind(email, from).all<{ date: string; time: string; available: number; note: string }>();
  return results.map(r => ({ ...r, available: r.available === 1 }));
}

/** Everything needed to know which guides are free between two dates. */
export interface GuideData { guides: (Guide & { weekly: WeeklySlot[]; exceptions: AvailabilityException[] })[] }

export async function guideData(db: D1Database, from: string, to: string): Promise<GuideData> {
  const [staff, weekly, exceptions] = await Promise.all([
    db.prepare(`SELECT email, name, languages FROM staff WHERE active = 1 AND languages <> ''`)
      .all<{ email: string; name: string; languages: string }>(),
    db.prepare('SELECT w.email, w.weekday, w.time FROM staff_weekly w JOIN staff s ON s.email = w.email WHERE s.active = 1')
      .all<{ email: string; weekday: number; time: string }>(),
    db.prepare('SELECT email, date, time, available FROM staff_exceptions WHERE date BETWEEN ?1 AND ?2').bind(from, to)
      .all<{ email: string; date: string; time: string; available: number }>(),
  ]);
  return {
    guides: staff.results.map(s => ({
      email: s.email, name: s.name || s.email, languages: s.languages.split(',').filter(Boolean),
      weekly: weekly.results.filter(w => w.email === s.email),
      exceptions: exceptions.results.filter(e => e.email === s.email).map(e => ({ date: e.date, time: e.time, available: e.available === 1 })),
    })),
  };
}

/** The guides free at a date and time. */
export function guidesAt(data: GuideData, date: string, time: string): Guide[] {
  return data.guides.filter(g => isFree(date, time, g.weekly, g.exceptions)).map(({ email, name, languages }) => ({ email, name, languages }));
}

/** Confirmed bookings between two dates, by "date time". */
export async function slotBookings(db: D1Database, from: string, to: string): Promise<Map<string, SlotBooking[]>> {
  const { results } = await db
    .prepare(`SELECT id, date, time, language, guests FROM bookings WHERE status = 'confirmed' AND date BETWEEN ?1 AND ?2`)
    .bind(from, to).all<SlotBooking & { date: string; time: string }>();
  const out = new Map<string, SlotBooking[]>();
  for (const r of results) {
    const key = `${r.date} ${r.time}`;
    if (!out.has(key)) out.set(key, []);
    out.get(key)!.push({ id: r.id, language: r.language, guests: r.guests });
  }
  return out;
}

export async function planAt(db: D1Database, date: string, time: string, capacity: number): Promise<{ guides: Guide[]; plan: SlotPlan; bookings: SlotBooking[] }> {
  const [data, booked] = await Promise.all([guideData(db, date, date), slotBookings(db, date, date)]);
  const guides = guidesAt(data, date, time);
  const bookings = booked.get(`${date} ${time}`) ?? [];
  return { guides, bookings, plan: planSlot(guides, bookings, capacity) };
}

/** Whether a booking (new, or changed by staff) can be taken at a date and time without leaving any visit without a guide. */
export async function bookingFits(
  db: D1Database, date: string, time: string, booking: SlotBooking, capacity: number, onlyEarlier: boolean,
): Promise<boolean> {
  const { guides, bookings } = await planAt(db, date, time, capacity);
  const others = bookings.filter(b => b.id !== booking.id && (!onlyEarlier || b.id < booking.id));
  return fits(guides, others, booking, capacity);
}
