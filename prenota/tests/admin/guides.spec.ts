// Guides: a time is offered in a language only while a free guide speaks it, and each guide leads one
// visit in one language (src/guides.ts). Each test takes a day of its own, sends the standing test
// guide home that day, and brings in two guides free only at 15:00: one for Italian and English, one
// for Italian and German.
import { expect, test, type APIRequestContext } from '@playwright/test';
import { ADMIN_URL, BASE_URL, IS_LOCAL, TEST_GUIDE, bookingBody, emptyDay, pickDay, slotCapacity, today } from '../helpers';

test.skip(!IS_LOCAL, 'Sets up guides through the local admin');
test.skip(({ isMobile }) => isMobile, 'Admin is tested on desktop');

interface Day { date: string; a: string; b: string }

async function setUp(request: APIRequestContext): Promise<Day> {
  const date = await emptyDay(request);
  const stamp = Date.now();
  const a = `guida.a.${stamp}@example.invalid`, b = `guida.b.${stamp}@example.invalid`;
  const put = async (path: string, data: object) => expect((await request.put(`${ADMIN_URL}${path}`, { data })).ok(), path).toBeTruthy();
  await put(`/api/staff/${TEST_GUIDE}/exceptions`, { date, time: '', available: false, note: 'test' });
  await put(`/api/staff/${a}`, { name: `Anna ${stamp}`, languages: ['it', 'en'], active: true });
  await put(`/api/staff/${b}`, { name: `Bruno ${stamp}`, languages: ['it', 'de'], active: true });
  for (const g of [a, b]) await put(`/api/staff/${g}/exceptions`, { date, time: '15:00', available: true });
  return { date, a, b };
}

/** Places offered at a time in a language; undefined if the time isn't offered at all. */
async function places(request: APIRequestContext, date: string, visit: string, time = '15:00') {
  const { days } = await (await request.get(`${BASE_URL}/api/availability?from=${date}&days=1&visit=${visit}`)).json();
  return (days[0].slots as { time: string; available: number }[]).find(s => s.time === time)?.available;
}

const book = (request: APIRequestContext, date: string, language: string, adults: number, time = '15:00') =>
  request.post(`${BASE_URL}/api/bookings`, { data: { ...bookingBody({ date, time, adults }), language } });

test.describe('Guides and languages', { annotation: { type: 'area', description: 'Guides' } }, () => {
  let day: Day;
  test.beforeEach(async ({ request }) => { day = await setUp(request); });
  // The test guides stay: they're free only on their own day, so they don't affect other tests, and
  // switching them off would leave that day's bookings without a guide.

  test('two guides (Italian + English, Italian + German) offer three languages; an Italian and an English booking take both, and German goes', {
    tag: ['@critical'],
  }, async ({ request }) => {
    const cap = await slotCapacity(request);
    for (const lang of ['it', 'en', 'de']) expect(await places(request, day.date, lang), lang).toBe(cap);
    expect((await book(request, day.date, 'it', 4)).status()).toBe(201);
    expect(await places(request, day.date, 'de'), 'German still possible: Bruno can take Italian… but Anna would then do English').toBe(cap);
    expect((await book(request, day.date, 'en', 3)).status()).toBe(201);
    expect(await places(request, day.date, 'it')).toBe(cap - 4);
    expect(await places(request, day.date, 'en')).toBe(cap - 3);
    expect(await places(request, day.date, 'de')).toBe(0);
    const german = await book(request, day.date, 'de', 2);
    expect(german.status()).toBe(409);
    expect((await german.json()).error).toMatch(/in questa lingua/);
    // Joining the Italian visit is still fine.
    expect((await book(request, day.date, 'it', 2)).status()).toBe(201);
  });

  test('a German booking takes the German-speaking guide, so Italian and then English depend on the other one', { tag: ['@high'] }, async ({ request }) => {
    const cap = await slotCapacity(request);
    expect((await book(request, day.date, 'de', 2)).status()).toBe(201);
    expect(await places(request, day.date, 'it')).toBe(cap);
    expect(await places(request, day.date, 'en')).toBe(cap);
    expect((await book(request, day.date, 'it', 2)).status()).toBe(201);
    expect(await places(request, day.date, 'en')).toBe(0);
    expect((await book(request, day.date, 'en', 2)).status()).toBe(409);
  });

  test('a time with no guide free isn\'t offered, and can\'t be booked', { tag: ['@critical'] }, async ({ request }) => {
    expect(await places(request, day.date, 'it', '10:30')).toBeUndefined();
    expect((await book(request, day.date, 'it', 2, '10:30')).status()).toBe(409);
    // Nobody speaks French that day.
    expect(await places(request, day.date, 'fr')).toBe(0);
    expect((await book(request, day.date, 'fr', 2)).status()).toBe(409);
  });

  test('when a guide stops being available, their visit is flagged for staff, and clears when they\'re back', { tag: ['@high'] }, async ({ page, request }) => {
    expect((await book(request, day.date, 'en', 2)).status()).toBe(201);
    const exception = `${ADMIN_URL}/api/staff/${day.a}/exceptions`;
    await request.put(exception, { data: { date: day.date, time: '15:00', available: false, note: 'malattia' } });
    const { withoutGuide } = await (await request.get(`${ADMIN_URL}/api/problems`)).json();
    expect(withoutGuide).toContainEqual(expect.objectContaining({ date: day.date, time: '15:00', language: 'en', guests: 2 }));
    await page.goto(`${ADMIN_URL}/`);
    await expect(page.locator('#problems')).toContainText('senza guida');
    await page.getByRole('tab', { name: 'Calendario' }).click();
    const months = (Number(day.date.slice(0, 4)) - Number(today().slice(0, 4))) * 12 + Number(day.date.slice(5, 7)) - Number(today().slice(5, 7));
    for (let i = 0; i < months; i++) await page.getByRole('button', { name: 'Mese successivo' }).click();
    await page.locator(`.cal-day-btn[data-date="${day.date}"]`).click();
    await expect(page.locator('#cal-day')).toContainText('nessuna guida libera che parli questa lingua');
    // Nothing more in English meanwhile.
    expect(await places(request, day.date, 'en')).toBe(0);
    await request.put(exception, { data: { date: day.date, time: '15:00', available: true } });
    const after = await (await request.get(`${ADMIN_URL}/api/problems`)).json();
    expect(after.withoutGuide.filter((v: { date: string }) => v.date === day.date)).toEqual([]);
  });

  test('a guest books a visit in German on the booking page, and the confirmation says so', { tag: ['@high'] }, async ({ page }) => {
    await page.goto('/?lang=de');
    await page.getByRole('button', { name: /Percorso di Benvenuto/ }).click();
    await expect(page.getByLabel('Sprache der Führung')).toHaveValue('de');
    await pickDay(page, day.date);
    await page.getByRole('button', { name: /15:00/ }).click();
    await page.locator('#name').fill('Greta Schmidt');
    await page.locator('#email').fill('greta@example.de');
    await page.locator('#phone').fill('+49 30 7654321');
    await page.locator('#privacy').check();
    await page.getByRole('button', { name: 'Buchung bestätigen' }).click();
    await expect(page.getByRole('heading', { name: 'Buchung bestätigt' })).toBeVisible();
    await expect(page.locator('.summary')).toContainText('Deutsch');
    // In Italian, the same page offers Italian by default; German now has no guide left once Italian is booked.
  });
});

test.describe('Who can change availability', { annotation: { type: 'area', description: 'Guides' } }, () => {
  test('staff change their own languages and week, not other people\'s or the settings; admins can', { tag: ['@critical'] }, async ({ request }) => {
    const me = `guida.self.${Date.now()}@example.invalid`, other = `guida.other.${Date.now()}@example.invalid`;
    const as = { headers: { 'x-dev-staff': me } };
    // Signing in puts them on the staff list.
    expect((await (await request.get(`${ADMIN_URL}/api/me`, as)).json()).admin).toBe(false);
    expect((await request.put(`${ADMIN_URL}/api/staff/${me}`, { ...as, data: { name: 'Io', languages: ['it', 'fr'] } })).status()).toBe(200);
    expect((await request.put(`${ADMIN_URL}/api/staff/${me}/weekly`, { ...as, data: { slots: [{ weekday: 2, time: '15:00' }] } })).status()).toBe(200);
    expect((await request.put(`${ADMIN_URL}/api/staff/${other}`, { ...as, data: { languages: ['it'] } })).status()).toBe(403);
    expect((await request.put(`${ADMIN_URL}/api/settings`, { ...as, data: { slotTimes: ['10:30'], slotCapacity: 1, horizonDays: 1, maxParty: 1, noticeMinutes: 0 } })).status()).toBe(403);
    const mine = await (await request.get(`${ADMIN_URL}/api/staff`, as)).json();
    expect(mine.staff.map((s: { email: string }) => s.email)).toEqual([me]);
    // The admin sees and changes anyone, and switches them off.
    expect((await request.put(`${ADMIN_URL}/api/staff/${me}`, { data: { languages: [], active: false } })).status()).toBe(200);
    expect((await request.put(`${ADMIN_URL}/api/staff/${me}/weekly`, { data: { slots: [{ weekday: 9, time: '15:00' }] } })).status()).toBe(400);
  });

  test('in the Disponibilità tab, an admin adds a guide with languages, a usual week and a day off', { tag: ['@high'] }, async ({ page, request }) => {
    const email = `guida.ui.${Date.now()}@example.invalid`;
    await page.goto(`${ADMIN_URL}/`);
    await page.getByRole('tab', { name: 'Disponibilità' }).click();
    await page.getByRole('button', { name: '+ Aggiungi persona' }).click();
    await page.locator('#new-email').fill(email);
    await page.locator('#new-name').fill('Carla UI');
    await page.locator('#add-person-form').getByRole('button', { name: 'Aggiungi' }).click();
    await expect(page.locator('#availability-message')).toContainText('Persona aggiunta');
    await page.getByRole('checkbox', { name: 'Inglese' }).check();
    await page.getByRole('checkbox', { name: 'Francese' }).check();
    await page.getByRole('button', { name: 'Salva', exact: true }).click();
    await expect(page.locator('#availability-message')).toContainText('Salvato');
    await page.getByRole('checkbox', { name: 'Martedì 15:00' }).check();
    await page.getByRole('checkbox', { name: 'Mercoledì 15:00' }).check();
    await page.getByRole('button', { name: 'Salva la settimana' }).click();
    await expect(page.locator('#availability-message')).toContainText('Settimana tipo salvata');
    await page.locator('#x-date').fill('2030-01-08');
    await page.locator('#x-note').fill('ferie');
    await page.locator('#exception-form').getByRole('button', { name: 'Aggiungi' }).click();
    await expect(page.locator('#exceptions')).toContainText('tutto il giorno: non disponibile — ferie');
    const saved = await (await request.get(`${ADMIN_URL}/api/staff/${email}`)).json();
    expect(saved.languages).toEqual(['en', 'fr']);
    expect(saved.weekly).toEqual([{ weekday: 2, time: '15:00' }, { weekday: 3, time: '15:00' }]);
    expect(saved.exceptions).toEqual([{ date: '2030-01-08', time: '', available: false, note: 'ferie' }]);
    await request.put(`${ADMIN_URL}/api/staff/${email}`, { data: { languages: [], active: false } });
  });
});
