# Website preview and test checkout

The booking pages are shown inside the website's `/visite/` page. That lives in the website repo
(`tenutaroveglia-website`, branch `reservations-management`); recorded here because it was set up for
prenota.

## CloudCannon preview site

- **Site** `tenutaroveglia-prenota`, building the website's `reservations-management` branch, at
  https://stable-freeze.cloudvent.net. Build settings copied from the existing preview site
  (`buff-ocean.cloudvent.net`, branch `astro-cloudcannon`), which was left untouched.
- **Environment settings** on that site:
  - `PUBLIC_BOOKING_URL` = `https://prenota-test.tenutaroveglia.workers.dev`: `/visite/` then shows
    the booking pages in a frame instead of the email form. Without it the page is unchanged.
  - `PUBLIC_CHECKOUT_URL` = the test checkout Worker's address.
- prenota allows framing by the preview address (`frame-ancestors`), and the frame resizes to fit.

## Test checkout (`checkout-test`)

The shop's checkout Worker (code in the website repo, `functions/checkout/`), test version only.

- **Allowed origins** (`ALLOWED_ORIGINS` in its `wrangler.toml`): both preview sites, buff-ocean and
  stable-freeze (stable-freeze added 2026-12-06).
- **Stripe test keys** moved to Worker secrets `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY`
  (2026-12-06), from the website repo's git-ignored `.env`. Test-mode keys only; live keys are never
  used for the trial.
- Deployed with the whole website repo mounted (the Worker imports `../../src/lib`), working directory
  `functions/checkout`.
- **Still to do:** a test payment run end to end.
