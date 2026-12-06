// The booking pages inside the website's /visite/ page (a frame from another address), and the copy
// button that puts the guest's link on the clipboard. The website is stood in for by a page served at
// http://localhost:8091, an address public/_headers lets frame these pages.
import { createServer, type Server } from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import { BASE_URL, IS_LOCAL, book, emptyDay } from '../helpers';

// A real local server, not a page made up by Playwright: Chromium treats a made-up page as coming from
// the internet and then won't let it frame localhost. ?src= is the address to frame.
const SITE = 'http://localhost:8091';
let site: Server;
test.beforeAll(async () => {
  site = createServer((req, res) => {
    const src = new URL(req.url ?? '/', SITE).searchParams.get('src') ?? '';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="it"><body><h1>Degustazioni</h1>
      <iframe src="${src.replace(/"/g, '&quot;')}" title="Prenota la tua Degustazione" data-booking-frame
        style="display:block;width:100%;height:1400px;border:0"></iframe></body></html>`);
  });
  await new Promise<void>(resolve => site.listen(8091, resolve));
});
test.afterAll(() => new Promise<void>(resolve => site.close(() => resolve())));

/** A stand-in for the website's /visite/ page: the frame as the website's build writes it. */
async function websitePage(page: Page, src: string) {
  await page.goto(`${SITE}/visite/?src=${encodeURIComponent(src)}`);
  return page.frameLocator('[data-booking-frame]');
}

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test.describe('Copying the booking link', { annotation: { type: 'area', description: 'Booking pages' } }, () => {
  test.skip(!IS_LOCAL, 'Creates bookings: run against a local copy');

  test.beforeEach(async ({ context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  });

  test('"Copia" puts the booking link on the clipboard', { tag: ['@high'] }, async ({ page, request }) => {
    const { body } = await book(request, { date: await emptyDay(request) });
    await page.goto(`/prenotazione?t=${body.token}`);
    await page.getByRole('button', { name: 'Copia' }).click();
    await expect(page.getByRole('button', { name: 'Copiato' })).toBeVisible();
    expect(await clipboard(page)).toBe(`${BASE_URL}/prenotazione?t=${body.token}`);
  });

  test('"Copia" works inside the website\'s frame too', { tag: ['@high'] }, async ({ page, request }) => {
    const { body } = await book(request, { date: await emptyDay(request) });
    const frame = await websitePage(page, `${BASE_URL}/prenotazione?t=${body.token}`);
    await frame.getByRole('button', { name: 'Copia' }).click();
    await expect(frame.getByRole('button', { name: 'Copiato' })).toBeVisible();
    expect(await clipboard(page)).toBe(`${BASE_URL}/prenotazione?t=${body.token}`);
  });
});

test.describe('Inside the website', { annotation: { type: 'area', description: 'Booking pages' } }, () => {
  test('the pages leave out their own header and report their height', { tag: ['@medium'] }, async ({ page }) => {
    // The website's script isn't in the stand-in page: record the heights the pages send it.
    await page.addInitScript(() => {
      (window as unknown as { heights: number[] }).heights = [];
      addEventListener('message', e => {
        if (typeof e.data?.bookingHeight === 'number') (window as unknown as { heights: number[] }).heights.push(e.data.bookingHeight);
      });
    });
    const frame = await websitePage(page, `${BASE_URL}/`);
    await expect(frame.getByRole('button', { name: /Percorso di Benvenuto/ })).toBeVisible();
    await expect(frame.locator('header.hero')).toBeHidden();
    await expect.poll(() => page.evaluate(() => Math.max(0, ...(window as unknown as { heights: number[] }).heights))).toBeGreaterThan(500);
  });
});
