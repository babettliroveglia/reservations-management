# Prenota: tasting bookings on Cloudflare

A booking system for Tenuta Roveglia's tastings, built only from Cloudflare's own products:
Workers for the pages and the API, D1 for the database, and Cloudflare Access for the staff login.
It replaces the booking form on `/visite/`, which only sends an email, with real availability.
**This is a trial:** it's deployed as `prenota-test` with test data, and guests get no emails yet.

## How it's put together

```
Public Worker  prenota-test        booking pages (public/) + guests' API (src/public.ts)
Admin Worker   prenota-admin-test  staff pages (admin-public/) + staff API (src/admin.ts), behind Cloudflare Access
                     │  both bound to the same database
D1 database    prenota-test        tastings, settings, closures, bookings (migrations/)
```

| Part | Where |
|---|---|
| Booking rules: opening days, holidays, party sizes, prices | `src/rules.ts` (tested by `test/rules.test.ts`) |
| Database queries | `src/db.ts` |
| Checking a booking sent by a guest or by staff | `src/booking-input.ts` |
| Database tables, and the four tastings | `migrations/` |
| Staff login check | `src/access.ts` |

**The rules**, as on the website's `/visite/` form:
- Tastings start at 10:30 and 15:00, Monday to Saturday.
- It's closed on Sundays, on public holidays including Easter Monday, and on extra days staff close in the admin.
- Each tasting has its own party size: 1–10 adults, or 4–8 adults for the Sfumature tastings.
- 13–17 year olds pay half price and under-13s are free. The Sfumature tastings are adults only, because the website gives no young people's price for them (**to confirm**).
- Payment is at the winery.
- **Guides.** Each guide who is free at a start time can lead one visit, in one language they speak. Bookings in the same language share a visit, up to **14 people per visit** (all tastings together, children included; a setting). A time is offered in a language only while a free guide speaks it, and not at all if no guide is free. Guides are matched to visits so that as many languages as possible stay open (`src/guides.ts`): with one guide for Italian and English and another for Italian and German, all three are offered until, say, an Italian and an English booking take both guides.
- Each person sets the languages they lead visits in, their usual week, and exceptions (days off, an extra time) in the admin's **Disponibilità** tab. When availability changes and a visit is left without a guide, the admin shows a warning until staff move or cancel those bookings.
- **Admins** (the `ADMIN_EMAILS` secret on the admin Worker, not in the repo) change the settings and everyone's availability; others change only their own.
- Online, a booking can have at most **10 people** (all ages); larger groups are asked to get in touch, and staff can enter them. Guests can book **until an hour before the start**, the same day too. Both are settings in the admin.

**No double bookings.** A booking is saved by one SQL statement that inserts it only if the time still has
room. D1 runs a database's statements one at a time, so two guests can't both take the last places. The
test `simultaneous bookings never exceed a time slot's capacity` checks this.

**Guests' link.** After booking, the guest lands on `/prenotazione?t=…`, a private link to see or cancel
their booking. With no emails yet, the page asks them to keep the link. Cancelling is possible until the
visit starts.

**How to find us.** The booking page has a "Come raggiungerci" section with Google Maps and Apple Maps
buttons for "Tenuta Roveglia, Località Roveglia 1, 25010 Pozzolengo BS". With the winery's name first, both
open the winery's own listing; the bare address puts Google's pin about 700 m away, by another winery, and
"Località Roveglia Nuova 1" is a different place.

**On the website.** The website's `/visite/` page can show these pages in a frame (its `PUBLIC_BOOKING_URL`
build setting). Inside a frame, `public/embed.js` hides the pages' own header and footer and sends their
height to the website, so the frame fits them. Which sites may frame them is set by `frame-ancestors` in
`public/_headers`: the website, the CloudCannon preview of its `reservations-management` branch, and the
website run locally.

**Languages.** The pages are in Italian, English and German: `?lang=en` or `?lang=de` (the website's frame
passes its page's language), which then stays for the visit, including the confirmation and the guest's
link. Texts are in `public/i18n.js`, with the tastings' descriptions; the API gives its messages and the
closing days' names in the language the pages ask for (`src/i18n.ts`). Tasting names stay as they are.

**Staff admin.** Staff can:
- set their languages, usual week and exceptions, and see visits left without a guide,
- see bookings by day and time, search them, and open one to see all its details, including the guest's link,
- see a month at a glance in the **Calendario** tab: each day shows guests booked against places at each start
  time, shaded darker as it fills, with full times and closed days (and why) marked in words too. Clicking a day
  lists its bookings and lets staff add one on that day. On a phone, each day shows its total instead,
- change a booking (tasting, day, time, party, contact details, notes): the same rules apply, the price is
  worked out again, and the change is saved only if the new time has room (one SQL statement, as for new bookings),
- add bookings taken by phone or in person, with just an email or just a phone number,
- cancel bookings,
- close extra days, with a warning if the day already has bookings,
- change the start times, the capacity, how far ahead guests can book, the largest group that can book online, and how long before the start online booking closes.

It's a separate Worker so that Cloudflare Access can protect all of it, on its `workers.dev` address,
while the booking pages stay public. The admin Worker also checks Access's signed token itself.
Without Access set up, it refuses every request.

## Running it locally

Everything runs in Docker (nothing to install). With rootless Docker, prefix with `HOST_UID=0 HOST_GID=0`.

```sh
docker compose up -d dev          # booking pages http://localhost:8787, admin http://localhost:8788
docker compose run --rm tests     # the browser and API tests (below)
docker compose down
```

- **Local database:** kept in `.state/`. Delete that folder to start again empty.
- **Local admin:** signs you in as `staff@localhost` without Access, and only on `localhost`. `dev.sh` blanks the
  real Access settings from `wrangler.admin.toml` for it.
- **Third Worker on port 8789:** an admin set up as deployed, which the tests check refuses everything.
- **Google Calendar, locally:** `dev.sh` writes a throwaway service-account key into the git-ignored
  `.dev.vars`, pointing at a stand-in for Google on port 8092 that only the calendar tests start
  (`tests/admin/gcal.spec.ts`). Otherwise syncing just fails quietly. `SYNC_INLINE=1` there makes the
  sync finish before each answer: the local servers share one SQLite file, and background work
  overlapping the next request makes it report "locked". Deployed, it runs in the background.
- **The tests use up days:** each run takes about 45 untouched days from the next six months. After
  three or so runs in a row, delete `.state/` and restart.

Typecheck and unit tests:

```sh
docker run --rm -v "$PWD":/app -w /app -e HOME=/tmp node:22-bookworm sh -c 'npm ci && npm run check && npm run test:unit'
```

## Tests

`tests/` follows `tenutaroveglia-testing`:
- the same Playwright image (1.64.1) running in Docker,
- severity tags (`@critical`, `@high`, `@medium`),
- the same issues reporter and nightly rule (`tests/tools/severity-gate.cjs`): only `@critical`/`@high` failures fail a run,
- desktop and mobile runs, plus API tests.

The use cases come from OpenResto's own test suite, adapted to tastings:

| Area | Checks |
|---|---|
| Booking (`ui/booking.spec.ts`) | Book from start to finish and get a confirmation with the link; cancel from the link; full times can't be chosen; places taken while the guest fills in the form; Sfumature party rules; Sundays greyed out; required details; unknown links; accessibility scan |
| Booking API (`api/bookings.spec.ts`) | No overbooking, including simultaneous bookings; Sundays and Easter Monday closed; past dates and unknown times refused; party sizes per tasting; required fields; JSON only; the server works out the price; cancelling frees the places |
| Admin (`admin/admin.spec.ts`) | Refuses everything without an Access login, even with a made-up token; the public Worker has no admin functions; staff see a booking's details and link; change a booking, with price and places updated; changes that don't fit refused; phone bookings; cancel bookings; close and reopen days; change capacity; invalid settings refused; the calendar (guests per time, full and closed days, a day's bookings, adding one from a day, bad ranges refused); accessibility scan |

Tests that create bookings or use the local admin are skipped when `BASE_URL` points elsewhere. Against
the deployed trial, only the read-only checks run:

```sh
BASE_URL=https://prenota-test.<subdomain>.workers.dev docker compose run --rm tests
```

## Deploying the trial

Needs a Cloudflare API token allowed to edit Workers and D1, as `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` in a git-ignored `.env`.

1. Create the database once, then put its id in both `wrangler.toml` and `wrangler.admin.toml`:
   `npx wrangler d1 create prenota-test`
2. Apply the migrations and deploy both Workers: `npm run deploy`

**Staff login (Cloudflare Access).**
1. In the Cloudflare dashboard, open Workers & Pages → `prenota-admin-test` → Settings → Domains & Routes, and enable Cloudflare Access for its `workers.dev` address.
2. Choose who may sign in: the staff's email addresses.
3. Set the admins: `npx wrangler secret put ADMIN_EMAILS -c wrangler.admin.toml` (comma-separated emails).
4. Copy the team domain (`<team>.cloudflareaccess.com`) and the application's AUD tag into `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `wrangler.admin.toml`, and the booking Worker's address into `PUBLIC_URL` (so the admin shows guests' links).
5. Deploy again.

**Bot check (Turnstile), optional for the trial.**
1. Create a Turnstile widget for the booking Worker's address.
2. Set its site key as `TURNSTILE_SITE_KEY` in `wrangler.toml`.
3. Set the secret with `npx wrangler secret put TURNSTILE_SECRET_KEY`.

Without the bot check, anyone could fill the trial's times with fake bookings.

**Google Calendar (the staff's shared calendar).** The booking system writes one event per start
time with bookings (visits, languages, guides, guests) into a shared Google Workspace calendar,
within seconds of each change. It signs in as a Google Cloud *service account*: a robot identity with
no mailbox and no Workspace licence, which can only change the calendar shared with it. Code:
`src/gcal.ts` (the only Google-specific part, web-standard `fetch` and Web Crypto) and
`src/calendar-sync.ts` (what goes in the calendar; only changes are sent, remembered in `gcal_events`).
1. In Google Cloud (console.cloud.google.com, with the Workspace account), create a project, e.g.
   `tenutaroveglia-prenota`, and enable the **Google Calendar API**.
2. IAM & Admin → Service accounts → Create, e.g. `prenota`. No roles needed. Then Keys → Add key →
   JSON: a file downloads. Keep it private and delete it once stored in step 5.
3. In Google Calendar, signed in as the shared visits account: create a calendar "Visite – Tenuta
   Roveglia". Share it with the staff, and with the service account's address
   (`prenota@<project>.iam.gserviceaccount.com`) with **Make changes to events**.
4. Copy its **Calendar ID** (Settings → Integrate calendar) into `GCAL_CALENDAR_ID` in both
   `wrangler.toml` and `wrangler.admin.toml`.
5. Store the key in both Workers (each asks for the value; paste the whole JSON file's contents):
   `npx wrangler secret put GCAL_SERVICE_ACCOUNT` and
   `npx wrangler secret put GCAL_SERVICE_ACCOUNT -c wrangler.admin.toml`
6. Deploy, then on the staff pages: Impostazioni → Calendario Google → **Sincronizza ora**, which
   sends every future visit and shows any problem.

If Google is unreachable, bookings still go through; the problem is shown under Impostazioni, and
"Sincronizza ora" catches up. **Later**, to invite each guide to their own visits: a Workspace admin
allows the service account to act as the visits account for calendar events only (domain-wide
delegation, scope `https://www.googleapis.com/auth/calendar.events`).

**Backups:** D1 Time Travel can restore the database to any minute in the last 30 days on the paid
plan, or 7 days on the free plan: `npx wrangler d1 time-travel restore prenota-test --timestamp=…`.

## Not done yet

- Emails to guests (confirmation, reminder) and to staff on new bookings.
- Payment (the shop's checkout Worker could take deposits), and vouchers.
- **Wanted later:** an option for bookings to be confirmed with a credit card (card details given when booking, as a guarantee), which staff could turn on. Not yet.
- Private or custom-time visits (the €20 supplement), and the "tailor-made visit" request.
- Its own address (`prenota.tenutaroveglia.com`), which needs the domain's DNS on Cloudflare.
- Checking the English and German texts (`public/i18n.js`, `src/i18n.ts`): they're drafts.
