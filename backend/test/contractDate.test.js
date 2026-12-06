import test from 'node:test';
import assert from 'node:assert/strict';
import { toContractDate } from '../src/lib/contractDate.js';

test('SQL DATE objects retain their UTC calendar day for both contract endpoints', () => {
  const record = {
    start_date: new Date('2026-09-01T00:00:00.000Z'),
    end_date: new Date('2027-08-31T00:00:00.000Z'),
  };
  // Reproduces the old model conversion: it returns weekday/month text, not
  // the YYYY-MM-DD format expected by the document generator.
  assert.doesNotMatch(String(record.start_date).slice(0, 10), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(toContractDate(record.start_date), '2026-09-01');
  assert.equal(toContractDate(record.end_date), '2027-08-31');
});

test('midnight UTC is not converted to the previous day in Chihuahua', () => {
  const value = new Date('2027-01-01T00:00:00.000Z');
  const localParts = new Intl.DateTimeFormat('en', {
    timeZone: 'America/Chihuahua', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(value);
  assert.equal(localParts.find(part => part.type === 'day').value, '31');
  assert.equal(toContractDate(value), '2027-01-01');
});

test('valid YYYY-MM-DD strings and SQL DATE objects produce the same contract days', () => {
  for (const day of ['2026-09-01', '2026-09-30', '2027-08-31', '2027-12-31', '2028-02-29']) {
    assert.equal(toContractDate(day), day);
    assert.equal(toContractDate(new Date(`${day}T00:00:00Z`)), day);
  }
  assert.equal(toContractDate(' 2026-09-01 '), '2026-09-01');
});

test('missing, invalid and ambiguous values are safe blank document fields', () => {
  for (const value of [null, undefined, '', 'null', 'undefined', '2026-02-29', '2026-02-30',
    '2026-13-01', '2026-00-01', '2026-09-00', '01/09/2026', 'Tue Sep 01',
    '2026-09-01 trailing text', new Date(NaN), 0,
    { toString() { throw new Error('Do not coerce arbitrary objects'); } }]) {
    assert.equal(toContractDate(value), '');
  }
});
