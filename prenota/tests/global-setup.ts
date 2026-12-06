// Before the tests, on a local copy: a standing test guide who speaks Italian, English and German and
// is free at every start time from Monday to Saturday, so every open time offers one visit (as before
// guides existed). Tests about guides add their own, on a day of their own (tests/admin/guides.spec.ts).
import { request } from '@playwright/test';
import { ADMIN_URL, IS_LOCAL, TEST_GUIDE } from './helpers';

export default async function globalSetup() {
  if (!IS_LOCAL) return;
  const api = await request.newContext({ baseURL: ADMIN_URL });
  const ok = async (res: Promise<import('@playwright/test').APIResponse>) => {
    const r = await res;
    if (!r.ok()) throw new Error(`${r.url()}: ${r.status()} ${await r.text()}`);
    return r;
  };
  const { slotTimes } = await (await ok(api.get('/api/settings'))).json() as { slotTimes: string[] };
  await ok(api.put(`/api/staff/${TEST_GUIDE}`, { data: { name: 'Guida di prova', languages: ['it', 'en', 'de'], active: true } }));
  const slots = [1, 2, 3, 4, 5, 6].flatMap(weekday => slotTimes.map(time => ({ weekday, time })));
  await ok(api.put(`/api/staff/${TEST_GUIDE}/weekly`, { data: { slots } }));
  await api.dispose();
}
