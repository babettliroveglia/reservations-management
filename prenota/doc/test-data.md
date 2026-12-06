# Test data

## On the deployed test database (`prenota-test`)

Besides the migrations, these were put in by hand:

- **Demo guides** (2026-12-06), so the trial had times to offer before real staff set availability:
  - "Guida demo A", `guida.demo.a@example.invalid`: Italian, English; Monday–Saturday, all times.
  - "Guida demo B", `guida.demo.b@example.invalid`: Italian, German; Tuesday, Thursday, Saturday at
    15:00.

  **Switched off** the same day (`active = 0`), because they made times bookable although no real
  person had set availability. Kept, not deleted: an admin can switch them back on in Disponibilità
  (pick them in "Persona", tick "Attiva", Salva).
- **Staff rows** for the real staff appear by themselves at first sign-in, with no languages or times
  until they set them in Disponibilità.
- Bookings made while trying the trial are test bookings.

Commands used (from `prenota/`, with the deploy token as in [cloudflare.md](cloudflare.md)):

```bash
npx wrangler d1 execute prenota-test --remote --command "UPDATE staff SET active = 0 WHERE email IN ('guida.demo.a@example.invalid','guida.demo.b@example.invalid')"
```

## Local

- The local database is in `.state/` (git-ignored). The tests create the standing test guide
  `guida.prova@example.invalid` (Italian, English, German; Monday–Saturday) in their global setup.
- **The tests use up days:** each full run books about 45 untouched days of the next six months.
  After three or so runs in a row they fail with "No empty day found": stop the servers, delete (or
  move aside) `.state/`, start again.
- `.dev.vars` (git-ignored) is written by `dev.sh` with throwaway Google settings pointing at the
  tests' stand-in for Google. Delete it to have it written again.
