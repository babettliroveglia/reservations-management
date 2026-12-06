# Setup record

Everything set up outside this repo for the booking system ("prenota"): in Cloudflare, Google Cloud,
CloudCannon and the shop's checkout. It covers what was done, where, and why, so it can be checked,
repeated for production, or undone.

No credentials are written here. Secrets live only where they're used (Cloudflare Worker secrets,
the git-ignored `.env` files); staff email addresses live only in the Cloudflare Access policy and the
`ADMIN_EMAILS` secret.

| File | What it covers |
|---|---|
| [cloudflare.md](cloudflare.md) | Workers, D1 database, API token, Zero Trust and the staff login (Access), secrets and settings |
| [google-calendar.md](google-calendar.md) | The staff's shared Google calendar: Google Cloud project, keyless sign-in (Workload Identity Federation), signing key |
| [website-and-checkout.md](website-and-checkout.md) | The CloudCannon preview site showing the booking pages, and the test checkout |
| [test-data.md](test-data.md) | Data put into the test database by hand, and the local test data |
| [production.md](production.md) | What to repeat, and what to change, for the production version |

How the code works, and how to run and deploy it: [../README.md](../README.md).

## Timeline

| Date | What |
|---|---|
| 2026-11 | Workers `prenota-test` and `prenota-admin-test` and D1 database `prenota-test` created; the API token got D1 rights. CloudCannon site `tenutaroveglia-prenota` (stable-freeze) created for the website's `reservations-management` branch. |
| 2026-12 (early) | Cloudflare Zero Trust started; staff login (Access, emailed one-time code) on the staff Worker; team renamed to `tenutaroveglia`. |
| 2026-12-06 | Test checkout allows the stable-freeze preview; Stripe test keys moved to Worker secrets. Guides and languages (migrations 0004, 0005); `ADMIN_EMAILS` secret; two demo guides on the test database, later switched off. |
| 2026-12-06 | Google Calendar sync (migration 0006). Google Cloud project `tenutaroveglia-prenota`, service account, keyless sign-in; `GCAL_SIGNING_KEY` secret. Calendar "Visite – Tenuta Roveglia" created from the staff pages, co-owned by the visits account. **Still to do:** share it with the staff. |
