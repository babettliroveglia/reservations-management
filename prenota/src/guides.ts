// Guides and visits at one start time. Pure functions (tested in test/guides.test.ts).
//
// Each guide who is free at a start time can lead one visit, in one language they speak. Bookings in
// the same language share a visit up to the capacity (settings: places per visit). So with two guides
// free on a Tuesday at 15:00, one speaking Italian and English and the other Italian and German, the
// booking page offers Italian, English and German; once one Italian and one English booking are in,
// both guides are taken and German isn't offered any more.
//
// Guides aren't fixed to bookings: the plan is worked out again from the bookings each time, and the
// guides are matched to the visits so that as many visits as possible have one (a maximum bipartite
// matching), which keeps every language open that still can be.

/** Languages a guide can lead a visit in (ISO 639-1). Names come from Intl.DisplayNames. */
export const LANGUAGES = ['it', 'en', 'de', 'fr', 'es', 'nl'] as const;
export type Language = (typeof LANGUAGES)[number];
export const isLanguage = (v: unknown): v is Language => typeof v === 'string' && (LANGUAGES as readonly string[]).includes(v);

export interface Guide { email: string; name: string; languages: string[] }
export interface SlotBooking { id: number; language: string; guests: number }

export interface Visit {
  language: string;
  guests: number;
  bookingIds: number[];
  /** The guide's email, or null if no free guide speaks the language: staff need to sort it out. */
  guide: string | null;
}

export interface SlotPlan {
  visits: Visit[];
  /** Free guides with no visit at this time. */
  freeGuides: string[];
  /** Visits without a guide (after availability changed, for example). */
  unassigned: number;
  /** For each language: the largest group that can still book (0 = not offered). */
  offer: Record<string, number>;
}

/** Bookings, oldest first, fill the first visit in their language with room; otherwise they start a new one. */
function pack(bookings: SlotBooking[], capacity: number): Omit<Visit, 'guide'>[] {
  const visits: Omit<Visit, 'guide'>[] = [];
  for (const b of [...bookings].sort((x, y) => x.id - y.id)) {
    const v = visits.find(v => v.language === b.language && v.guests + b.guests <= capacity);
    if (v) { v.guests += b.guests; v.bookingIds.push(b.id); }
    else visits.push({ language: b.language, guests: b.guests, bookingIds: [b.id] });
  }
  return visits;
}

/** Guides for visits (by language): index of the guide for each visit, or -1. Maximum matching (Kuhn). */
function match(languages: string[], guides: Guide[]): number[] {
  // Guides who speak fewer languages first, so the versatile ones stay free when it makes no difference.
  const order = guides.map((_, i) => i).sort((a, b) => guides[a].languages.length - guides[b].languages.length);
  const guideOf: number[] = languages.map(() => -1);
  const visitOf: number[] = guides.map(() => -1);
  const tryVisit = (v: number, seen: Set<number>): boolean => {
    for (const g of order) {
      if (seen.has(g) || !guides[g].languages.includes(languages[v])) continue;
      seen.add(g);
      if (visitOf[g] === -1 || tryVisit(visitOf[g], seen)) { visitOf[g] = v; guideOf[v] = g; return true; }
    }
    return false;
  };
  languages.forEach((_, v) => tryVisit(v, new Set()));
  return guideOf;
}

const matched = (languages: string[], guides: Guide[]) => match(languages, guides).filter(g => g >= 0).length;

export function planSlot(guides: Guide[], bookings: SlotBooking[], capacity: number): SlotPlan {
  const packed = pack(bookings, capacity);
  const langs = packed.map(v => v.language);
  const guideOf = match(langs, guides);
  const visits: Visit[] = packed.map((v, i) => ({ ...v, guide: guideOf[i] >= 0 ? guides[guideOf[i]].email : null }));
  const busy = new Set(visits.map(v => v.guide));
  const unassigned = visits.filter(v => !v.guide).length;
  const best = langs.length - unassigned;

  const offer: Record<string, number> = {};
  for (const lang of new Set(guides.flatMap(g => g.languages))) {
    // Room in a visit in that language that has a guide…
    const room = Math.max(0, ...visits.filter(v => v.language === lang && v.guide).map(v => capacity - v.guests));
    // …or a new visit, if one more guide can be found without leaving another visit without one.
    const another = matched([...langs, lang], guides) === best + 1 ? capacity : 0;
    offer[lang] = Math.max(room, another);
  }
  return { visits, freeGuides: guides.filter(g => !busy.has(g.email)).map(g => g.email), unassigned, offer };
}

/**
 * Whether a new booking can be taken: with it, no visit loses its guide, and its own visit has one.
 * `others` are the bookings already at that time (for a new booking: those saved before it).
 */
export function fits(guides: Guide[], others: SlotBooking[], booking: SlotBooking, capacity: number): boolean {
  if (booking.guests > capacity) return false;
  const before = planSlot(guides, others, capacity);
  const after = planSlot(guides, [...others, booking], capacity);
  const own = after.visits.find(v => v.bookingIds.includes(booking.id));
  return after.unassigned <= before.unassigned && Boolean(own?.guide);
}

export interface WeeklySlot { weekday: number; time: string }
export interface AvailabilityException { date: string; time: string; available: boolean }

/**
 * Whether a guide is free at a date and time: an exception for that time wins, then one for the whole
 * day (time ''), then their usual week. weekday: 1 = Monday … 7 = Sunday.
 */
export function isFree(date: string, time: string, weekly: WeeklySlot[], exceptions: AvailabilityException[]): boolean {
  const exact = exceptions.find(e => e.date === date && e.time === time);
  if (exact) return exact.available;
  const day = exceptions.find(e => e.date === date && e.time === '');
  if (day) return day.available;
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  return weekly.some(w => w.weekday === weekday && w.time === time);
}
