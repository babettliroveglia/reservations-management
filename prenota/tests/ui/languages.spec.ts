// The booking pages in English and German (?lang=, as the website's frame asks for them), and the
// language staying for the rest of the visit: through booking, on the confirmation and in the guest's link.
import { expect, test } from '@playwright/test';
import { IS_LOCAL, book, emptyDay, nextWeekday, pickDay } from '../helpers';

test.describe('Languages', { annotation: { type: 'area', description: 'Booking pages' } }, () => {
  test('the booking page in German', { tag: ['@high'] }, async ({ page }) => {
    await page.goto('/?lang=de');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.getByRole('heading', { name: 'Verkostung wählen' })).toBeVisible();
    await expect(page.getByText('Testversion: Buchungen sind nicht echt.')).toBeVisible();
    const benvenuto = page.getByRole('button', { name: /Percorso di Benvenuto/ });
    await expect(benvenuto).toContainText('pro Person');
    await expect(benvenuto).toContainText('Verkostung von 3 Weinen');
    await benvenuto.click();
    await expect(page.getByText('Wie viele Personen?')).toBeVisible();
    await expect(page.locator('#total')).toContainText('Bezahlung im Weingut');
    // Closed days give their reason in German (from the API, asked for in German).
    await expect(page.locator('.day[aria-label*="geschlossen: Sonntag"]').first()).toBeAttached();
  });

  test('the booking page in English', { tag: ['@medium'] }, async ({ page }) => {
    await page.goto('/?lang=en');
    await expect(page.getByRole('heading', { name: 'Choose your tasting' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirm the booking' })).toBeAttached();
    await expect(page.getByRole('button', { name: /Percorso di Conoscenza/ })).toContainText('Served with a board of cured meats and cheeses');
  });

  test('without ?lang= the pages are in Italian', { tag: ['@medium'] }, async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'it');
    await expect(page.getByRole('heading', { name: 'Scegli la degustazione' })).toBeVisible();
  });

  test('API messages come in the language asked for', { tag: ['@medium'] }, async ({ request }) => {
    const sunday = nextWeekday(0);
    const res = await request.post('/api/bookings', {
      headers: { 'accept-language': 'de' },
      data: { tasting: 'benvenuto', date: sunday, time: '10:30', adults: 2, teens: 0, children: 0, name: '', email: 'a@example.it', phone: '+39 030 1', privacy: true },
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toBe('Bitte geben Sie Ihren Vor- und Nachnamen ein.');
    const days = (await (await request.get(`/api/availability?from=${sunday}&days=1`, { headers: { 'accept-language': 'en' } })).json()).days;
    expect(days[0].closed).toBe('Sunday');
  });
});

test.describe('Booking in German', { annotation: { type: 'area', description: 'Booking pages' } }, () => {
  test.skip(!IS_LOCAL, 'Creates bookings: run against a local copy');

  test('a guest books in German and the confirmation, link and maps stay in German', { tag: ['@high'] }, async ({ page, request }) => {
    const date = await emptyDay(request);
    await page.goto('/?lang=de');
    await page.getByRole('button', { name: /Percorso di Benvenuto/ }).click();
    await page.locator('#adults').selectOption('2');
    await pickDay(page, date);
    await page.getByRole('button', { name: /10:30/ }).click();
    await page.locator('#name').fill('Anna Müller');
    await page.locator('#email').fill('anna.mueller@example.de');
    await page.locator('#phone').fill('+49 30 1234567');
    await page.locator('#privacy').check();
    await page.getByRole('button', { name: 'Buchung bestätigen' }).click();

    await expect(page).toHaveURL(/\/prenotazione\?t=[0-9a-f]{32}&lang=de$/);
    await expect(page.getByRole('heading', { name: 'Buchung bestätigt' })).toBeVisible();
    await expect(page.locator('.summary')).toContainText('2 Erwachsene');
    await expect(page.locator('.summary')).toContainText('zu bezahlen im Weingut');
    await expect(page.getByRole('textbox', { name: 'Link zur Buchung' })).toHaveValue(page.url());
    await expect(page.getByRole('region', { name: 'So finden Sie uns' }).getByRole('link', { name: 'Google Maps' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Neue Buchung' })).toHaveAttribute('href', '/?lang=de');
  });

  test('the guest\'s link opens in their language, and cancelling answers in it', { tag: ['@medium'] }, async ({ page, request }) => {
    const { body } = await book(request, { date: await emptyDay(request) });
    await page.goto(`/prenotazione?t=${body.token}&lang=en`);
    await expect(page.getByRole('heading', { name: 'Your booking' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel the booking' }).click();
    await page.getByRole('button', { name: 'Yes, cancel' }).click();
    await expect(page.getByRole('heading', { name: 'Booking cancelled' })).toBeVisible();
  });
});
