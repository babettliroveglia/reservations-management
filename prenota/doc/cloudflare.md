# Cloudflare

All in the winery's Cloudflare account (the one that also holds `checkout-test` and the
`tenutaroveglia.it` zone). Dashboard: https://dash.cloudflare.com/ (Zero Trust: https://one.dash.cloudflare.com/).

## API token

Deploys use the token "Edit Cloudflare Workers", kept as `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` in the website repo's git-ignored `.env` (shared with the checkout's deploys).

- **Change made:** added **D1: Edit** to its Account policy, so it can create the database and run
  migrations. Its value didn't change.
- Where: My Profile → API Tokens → the token → Edit.

To deploy with it without printing it (from `prenota/`):

```bash
umask 077; grep '^CLOUDFLARE_' ../../tenutaroveglia-website/.env > /tmp/cf.env
docker run --rm --env-file /tmp/cf.env -e CI=1 -e HOME=/tmp -v "$PWD":/app -w /app node:22-bookworm npm run -s deploy
rm /tmp/cf.env
```

## D1 database

- `prenota-test`, region western Europe. Its ID is in `wrangler.toml` and `wrangler.admin.toml`
  (an identifier, not a secret).
- Created with `wrangler d1 create prenota-test`; schema and data from `migrations/` (0001–0006),
  applied by `npm run deploy`.
- Backups: D1 Time Travel (see the main README).

## Workers

| Worker | Address | Code | Config |
|---|---|---|---|
| `prenota-test` | https://prenota-test.tenutaroveglia.workers.dev | `src/public.ts`, `public/` | `wrangler.toml` |
| `prenota-admin-test` | https://prenota-admin-test.tenutaroveglia.workers.dev | `src/admin.ts`, `admin-public/` | `wrangler.admin.toml` |

Both on the free `workers.dev` subdomain `tenutaroveglia`. No custom domain yet: see
[production.md](production.md).

### Secrets (`wrangler secret put`, never in the repo)

| Secret | Worker(s) | What | Set |
|---|---|---|---|
| `ADMIN_EMAILS` | admin | Comma-separated staff addresses who are admins (settings, everyone's availability) | 2026-12-06, the two staff addresses |
| `GCAL_SIGNING_KEY` | both | Private key the Workers sign Google sign-ins with. See [google-calendar.md](google-calendar.md) | 2026-12-06 |
| `TURNSTILE_SECRET_KEY` | public | Bot check | **Not set**: the trial has no bot check |

Setting one (it asks for the value, or reads it from a pipe):

```bash
npx wrangler secret put ADMIN_EMAILS -c wrangler.admin.toml
```

### Settings (`[vars]`, in the repo, not secret)

- Admin: `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` (staff login, below), `PUBLIC_URL`.
- Both: `GCAL_CALENDAR_ID`, `GCAL_ISSUER`, `GCAL_AUDIENCE`, `GCAL_SERVICE_ACCOUNT`, `STAFF_URL`
  (Google Calendar).

## Staff login: Zero Trust and Access

The staff pages are behind Cloudflare Access: staff type their email, get a 6-digit code by email, and
are in for 24 hours. The staff Worker also checks Access's signed token itself (`src/access.ts`), so it
refuses everyone if Access is ever switched off.

Steps done, in order:

1. **Zero Trust started** (Free plan, up to 50 users), at one.dash.cloudflare.com → Get started.
   First team name was generated (`royal-truth-fd26`), then **renamed to `tenutaroveglia`**: Zero
   Trust → Settings → Team name. Sign-in page: `tenutaroveglia.cloudflareaccess.com`.
2. **Access on the staff Worker:** Workers & Pages → `prenota-admin-test` → Settings → Domains &
   Routes → `workers.dev` → **Enable Access**. (A "self-hosted application" needs a domain on
   Cloudflare; `workers.dev` isn't one, so it's switched on from the Worker.) Scope: **All traffic**.
3. **Policy "Prenota staff"** (reusable, Allow): rule **Emails** = the two staff addresses. Session
   24 hours. To add a person: Zero Trust → Access → Policies → Prenota staff → add the email.
4. **Login method One-time PIN** added: Zero Trust → Settings → Authentication → Login methods →
   Add → One-time PIN. Without it the sign-in page only offered a Cloudflare-account login.
5. **Settings copied into `wrangler.admin.toml`:** `ACCESS_TEAM_DOMAIN =
   "tenutaroveglia.cloudflareaccess.com"` and `ACCESS_AUD` (the application's AUD tag, from the
   Access application's overview). Redeployed.
6. **Admins:** `ADMIN_EMAILS` secret (above). Anyone else who can sign in is staff: they manage
   bookings and their own availability only.

Adding a new staff member: add their email to the policy (step 3); if they should be an admin, also to
`ADMIN_EMAILS`. They appear in Disponibilità after their first sign-in, or an admin adds them there.

Locally there's no Access: `dev.sh` blanks `ACCESS_*` and signs in as `staff@localhost`.

## Not set up

- **Turnstile** (bot check on the booking form): optional for the trial; see the main README.
- **Tunnels, DNS records:** none are used by prenota.
- The `tenutaroveglia.it` zone is in the account but its nameservers haven't moved (on hold); prenota
  doesn't use it.
