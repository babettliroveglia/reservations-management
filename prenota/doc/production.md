# For production

Nothing for production exists yet. Everything in this folder is the test version. To set up
production, repeat with these changes:

| Part | Test (now) | Production |
|---|---|---|
| Database | D1 `prenota-test` | New D1 `prenota`, same migrations; no test data |
| Workers | `prenota-test`, `prenota-admin-test` | `prenota`, `prenota-admin` (a production section in the wrangler files) |
| Addresses | `*.tenutaroveglia.workers.dev` | e.g. `prenota.tenutaroveglia.com`; needs that domain's DNS on Cloudflare (it's at SiteGround now) |
| Staff login | Access on the test staff Worker | Access on the production staff Worker, same team `tenutaroveglia` and policy "Prenota staff"; new `ACCESS_AUD` |
| Admins | `ADMIN_EMAILS` on the test Worker | Set again on the production Worker |
| Bot check | none | Turnstile, required |
| Google Calendar | provider `cloudflare-test`, issuer the test Worker | **New provider** in pool `prenota` with the production booking Worker's address as issuer; **new signing key** for the production Workers; its own `GCAL_AUDIENCE`; its own calendar, created from the production staff pages, so test bookings never appear in the real one (the production database starts without a calendar) |
| Website | CloudCannon preview stable-freeze | The live site, with `PUBLIC_BOOKING_URL` set to the production address |
| Checkout | `checkout-test`, Stripe test keys | Production checkout, live keys set as secrets by the owner |
| Emails | none | Guest and staff notifications (not built yet; needs a sender and provider) |
| Banner | "Versione di prova…" on every booking page | Removed |

The service account `prenota` can serve both, or create a second one for production to keep them
apart.
