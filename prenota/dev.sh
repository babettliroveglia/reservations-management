#!/bin/sh
# Runs both Workers locally with a local D1 database in .state/ (docker-compose.yml, service "dev"):
#   booking pages  http://localhost:8787
#   staff admin    http://localhost:8788  (signed in as staff@localhost: local only; the Access settings in
#                  wrangler.admin.toml are blanked here, so it doesn't ask for the real Cloudflare login)
#   locked admin   http://localhost:8789  (set up as deployed, Access required: the tests check it refuses everything)
set -e
cd "$(dirname "$0")"
[ -d node_modules/wrangler ] || npm ci --no-audit --no-fund
npx wrangler d1 migrations apply prenota-test --local --persist-to .state
# The Google calendar, locally: a throwaway signing key, and a stand-in for Google on port 8092 that the
# tests start (tests/admin/gcal.spec.ts). Without it running, syncing just records an error.
# .dev.vars is git-ignored.
if ! grep -q '^GCAL_SIGNING_KEY=' .dev.vars 2>/dev/null; then
  node -e "
    const { generateKeyPairSync } = require('node:crypto');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    console.log([
      \"GCAL_SIGNING_KEY='\" + JSON.stringify(privateKey.export({ format: 'jwk' })) + \"'\",
      'GCAL_ISSUER=http://localhost:8787',
      'GCAL_AUDIENCE=//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/prenota/providers/local',
      'GCAL_SERVICE_ACCOUNT=prenota@local.invalid',
      'GCAL_CALENDAR_ID=test-calendar@local.invalid',
      'GCAL_API_BASE=http://127.0.0.1:8092/calendar/v3',
      'GCAL_STS_URL=http://127.0.0.1:8092/sts',
      'GCAL_IAM_URL=http://127.0.0.1:8092/iam',
      'STAFF_URL=http://localhost:8788',
      'SYNC_INLINE=1',
    ].join('\\n'));
  " >> .dev.vars
fi
npx wrangler dev --ip 0.0.0.0 --port 8787 --inspector-port 9229 --persist-to .state --show-interactive-dev-session=false &
# The three share one local database: starting them together can fail with SQLITE_BUSY, so each waits
# for the one before it to answer.
up() { until node -e "fetch('http://127.0.0.1:$1/').then(()=>process.exit(0),()=>process.exit(1))" 2>/dev/null; do sleep 1; done; }
up 8787
npx wrangler dev -c wrangler.admin.toml --ip 0.0.0.0 --port 8788 --inspector-port 9230 --persist-to .state --show-interactive-dev-session=false \
  --var DEV_ADMIN_EMAIL:staff@localhost --var ADMIN_EMAILS:staff@localhost --var PUBLIC_URL:http://localhost:8787 --var ACCESS_TEAM_DOMAIN: --var ACCESS_AUD: &
up 8788
npx wrangler dev -c wrangler.admin.toml --ip 0.0.0.0 --port 8789 --inspector-port 9231 --persist-to .state --show-interactive-dev-session=false \
  --var DEV_ADMIN_EMAIL:staff@localhost --var ACCESS_TEAM_DOMAIN:example.cloudflareaccess.invalid --var ACCESS_AUD:test-audience &
# Reset the trap first: `kill 0` signals this shell too, and a trap that kept firing on its own
# signal recursed until the shell crashed (it left a core dump on `docker compose down`).
trap 'trap - INT TERM; kill 0' INT TERM
wait
