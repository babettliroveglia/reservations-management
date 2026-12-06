# Google Calendar for staff

The booking system writes the visits into a shared Google Workspace calendar that staff see in their
own Google Calendar. How the code does it: the main README, "Google Calendar". This file records the
setup in Google.

**Status (2026-12-06):** working end to end on the test site. The calendar exists, the visits account
co-owns it and shows it. **Still to do:** share it with the staff (step 10).

## Decisions

- **A service account, not a person's account.** A Google Cloud service account is a robot identity:
  free, no Workspace licence, no mailbox, and it can only change calendars shared with it. Rejected:
  signing in as the shared visits account (its mailbox would be exposed if the sign-in leaked) and a
  new paid user `visit-booking-service@`.
- **The calendar is created by the service account, with the shared visits account as co-owner.**
  First tried the other way round (the visits account creates it and shares it with the service
  account): the Workspace only lets outside addresses *view* its users' calendars ("Apporta modifiche"
  is greyed out), and the service account's address is outside the domain. Rejected alternatives:
  allowing outsiders to edit calendars (a Workspace-wide setting, for every user) and domain-wide
  delegation (the service account could then edit any user's calendar events). As co-owner, the
  visits account can manage and share the calendar, so it doesn't depend on any one person.
- **Keyless.** The organisation blocks service account keys (`iam.disableServiceAccountKeyCreation`,
  on by default for newer Google Cloud organisations), and we kept the block. Instead the Workers sign
  their own short-lived tokens with a key kept only in Cloudflare, and Google is set up to trust them
  (Workload Identity Federation). Open standards throughout: OpenID Connect discovery, JWT, OAuth 2.0
  token exchange (RFC 8693).

## Google Cloud

All done in https://console.cloud.google.com signed in as the Workspace admin account, in the
organisation **tenutaroveglia.it**.

> The console shows a red banner "Your account has been closed…". It's about the organisation's old
> billing account ("My Billing Account", closed, €0 spent). Nothing here needs billing; ignore it.

1. **Project** `tenutaroveglia-prenota` (ID the same; number 845146133750), in the organisation.
   IAM & Admin → Create project.
2. **APIs enabled** (APIs & Services → Library): Google Calendar API, Identity and Access Management
   (IAM) API, IAM Service Account Credentials API, Security Token Service API.
3. **Service account** `prenota@tenutaroveglia-prenota.iam.gserviceaccount.com` (IAM & Admin →
   Service accounts → Create). Description "Booking system (prenota): writes visits into the shared
   staff calendar". **No roles, no keys.** (Creating a key was tried and refused by the policy above.)
4. **Workload identity pool** `prenota` (IAM & Admin → Workload Identity Federation → Create pool),
   description "Booking system Workers on Cloudflare (keyless sign-in)", enabled.
5. **Provider** `cloudflare-test` in that pool:
   - Type: OpenID Connect (OIDC)
   - Issuer: `https://prenota-test.tenutaroveglia.workers.dev` (the booking Worker, which publishes
     `/.well-known/openid-configuration` and `/.well-known/jwks.json`; Google fetches the public key
     from there)
   - Audience: default, i.e.
     `//iam.googleapis.com/projects/845146133750/locations/global/workloadIdentityPools/prenota/providers/cloudflare-test`
   - Attribute mapping: `google.subject` = `assertion.sub`
   - Attribute condition: `assertion.sub == 'prenota'` (only tokens for subject "prenota" are
     accepted)
6. **Permission to act as the service account:** pool `prenota` → Grant access → "Grant access
   using service account impersonation" → service account `prenota`, attribute `subject` =
   `prenota`. This gives the principal
   `principal://iam.googleapis.com/projects/845146133750/locations/global/workloadIdentityPools/prenota/subject/prenota`
   the role Workload Identity User on the service account. (The "Configure your application" file it
   then offers isn't needed; dismissed.)

## Cloudflare

7. **Signing key** `GCAL_SIGNING_KEY`: a 2048-bit RSA private key as JWK, generated once inside a
   container and piped straight into both Workers, never saved anywhere else:

   ```bash
   docker run --rm node:22-bookworm node -e "const {generateKeyPairSync}=require('node:crypto');const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});process.stdout.write(JSON.stringify(privateKey.export({format:'jwk'})))" > /tmp/signing.jwk
   npx wrangler secret put GCAL_SIGNING_KEY < /tmp/signing.jwk
   npx wrangler secret put GCAL_SIGNING_KEY -c wrangler.admin.toml < /tmp/signing.jwk
   shred -u /tmp/signing.jwk
   ```

   **To replace it** (e.g. if it may have leaked): run the same again. Google picks up the new public
   key from the Worker by itself; tokens signed with the old key stop working.

   Settings in both `wrangler.toml` and `wrangler.admin.toml`: `GCAL_ISSUER`, `GCAL_AUDIENCE` (step
   5), `GCAL_SERVICE_ACCOUNT` (step 3), `STAFF_URL`. Deployed.

## The calendar

8. **Created from the staff pages** (2026-12-06): Impostazioni → Calendario Google → "Account Google
   co-proprietario" = the shared visits account → **Crea il calendario**. The service account created
   "Visite – Tenuta Roveglia" (time zone Rome), made the visits account co-owner (Google emails it),
   and sent the visits already booked. Its ID is kept in the database (setting `gcal_calendar_id`) and
   shown there; it isn't a deploy setting. The form only appears while no calendar exists.
   (An empty calendar of the same name made by hand in the visits account in the first attempt was
   deleted.)
9. **Added to the visits account's list:** Google Calendar (as the visits account) → the link
   `https://calendar.google.com/calendar/r?cid=<calendar ID>` → Aggiungi. (Or from the invitation
   email Google sent.)

## Still to do

10. **Share it with the staff**, from the visits account: Google Calendar → Impostazioni →
    "Visite – Tenuta Roveglia" → Condivisione con → Aggiungi persone e gruppi → each staff member,
    "Visualizza i dettagli degli eventi". Removing someone later is the same place.

    Because the calendar's owner is the service account (outside the domain), Google doesn't add it to
    their list by itself. Each person opens, **signed in with their work account**,
    `https://calendar.google.com/calendar/r?cid=<calendar ID>` and clicks Add. If their browser is
    signed in to several Google accounts, the invitation link may open in a personal one and say there's
    no permission: switch account (the `u/0`, `u/1`… in the address) and try again.

    Shared so far (2026-12-06): one staff member, added to their list and checked.

**Note:** this is the *test* calendar: its events come from the test site's bookings (test data).
Production gets its own calendar.

## Later

- **Inviting guides to their own visits** needs the service account to act as the visits account for
  calendar events only: a Workspace admin adds domain-wide delegation for the service account's client
  ID with scope `https://www.googleapis.com/auth/calendar.events`.
- **Production:** see [production.md](production.md).

## Undoing it

Delete the provider and pool (Workload Identity Federation), the service account, and if wanted the
project; `wrangler secret delete GCAL_SIGNING_KEY` on both Workers; delete the calendar and the `gcal_calendar_id` setting. The
sync stops by itself when not configured.
