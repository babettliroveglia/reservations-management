import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fits, isFree, planSlot, type Guide } from '../src/guides.ts';

const A: Guide = { email: 'a@x', name: 'A', languages: ['it', 'en'] };
const B: Guide = { email: 'b@x', name: 'B', languages: ['it', 'de'] };
const cap = 14;
const b = (id: number, language: string, guests = 2) => ({ id, language, guests });

test('two free guides (Italian + English, Italian + German) offer three languages', () => {
  assert.deepEqual(planSlot([A, B], [], cap).offer, { it: 14, en: 14, de: 14 });
});

test('after an Italian and an English booking, German is gone, and Italian has the room left', () => {
  const plan = planSlot([A, B], [b(1, 'it', 4), b(2, 'en', 3)], cap);
  assert.deepEqual(plan.offer, { it: 10, en: 11, de: 0 });
  assert.equal(plan.visits.find(v => v.language === 'it')!.guide, 'b@x', 'Italian moves to B so A can take English');
  assert.equal(plan.unassigned, 0);
});

test('a German booking takes B: Italian still possible with A, but then English is gone', () => {
  assert.deepEqual(planSlot([A, B], [b(1, 'de')], cap).offer, { it: 14, en: 14, de: 12 });
  assert.deepEqual(planSlot([A, B], [b(1, 'de'), b(2, 'it')], cap).offer, { it: 12, en: 0, de: 12 });
});

test('a full Italian visit opens a second one only if a guide is left', () => {
  const plan = planSlot([A, B], [b(1, 'it', 10), b(2, 'it', 4)], cap);
  assert.equal(plan.visits.length, 1);
  assert.deepEqual(plan.offer, { it: 14, en: 14, de: 14 }, 'B (or A) can still lead another visit');
  assert.deepEqual(planSlot([A], [b(1, 'it', 14)], cap).offer, { it: 0, en: 0 });
});

test('no guide, no visit', () => {
  assert.deepEqual(planSlot([], [], cap).offer, {});
  assert.ok(!fits([], [], b(1, 'it'), cap));
});

test('a booking fits only if it keeps every visit with a guide', () => {
  assert.ok(fits([A, B], [b(1, 'it'), b(2, 'en')], b(3, 'it', 10), cap), 'joins the Italian visit');
  assert.ok(!fits([A, B], [b(1, 'it'), b(2, 'en')], b(3, 'de'), cap));
  assert.ok(fits([A, B], [b(1, 'it', 4)], b(2, 'it', 11), cap), 'a second Italian visit, with the other guide');
  assert.ok(!fits([A], [], b(1, 'it', 15), cap), 'bigger than a visit');
});

test('when a guide becomes unavailable, their visit is flagged and nothing new is offered in its place', () => {
  const plan = planSlot([B], [b(1, 'it'), b(2, 'en')], cap);
  assert.equal(plan.unassigned, 1);
  assert.equal(plan.visits.find(v => v.language === 'en')!.guide, null);
  assert.ok(!fits([B], [b(1, 'it'), b(2, 'en')], b(3, 'en'), cap), 'no joining a visit without a guide');
});

test('availability: exceptions for a time beat those for the day, which beat the usual week', () => {
  const weekly = [{ weekday: 2, time: '15:00' }]; // Tuesdays at 15:00
  const tue = '2027-01-12', wed = '2027-01-13';
  assert.ok(isFree(tue, '15:00', weekly, []));
  assert.ok(!isFree(tue, '10:30', weekly, []));
  assert.ok(!isFree(wed, '15:00', weekly, []));
  assert.ok(!isFree(tue, '15:00', weekly, [{ date: tue, time: '', available: false }]), 'day off');
  assert.ok(isFree(tue, '15:00', weekly, [{ date: tue, time: '', available: false }, { date: tue, time: '15:00', available: true }]));
  assert.ok(isFree(wed, '10:30', weekly, [{ date: wed, time: '10:30', available: true }]), 'an extra time');
});
