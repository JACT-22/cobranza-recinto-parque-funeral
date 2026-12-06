import test from 'node:test';
import assert from 'node:assert/strict';
import { isAdminRole } from '../src/lib/roles.js';

test('only exact ADMIN and SUPERADMIN strings have administrative business access', () => {
  assert.equal(isAdminRole('ADMIN'), true);
  assert.equal(isAdminRole('SUPERADMIN'), true);
  for (const role of ['COBRADOR', 'admin', 'superadmin', ' SUPERADMIN', '', null, undefined, 1, {}, ['SUPERADMIN']]) {
    assert.equal(isAdminRole(role), false);
  }
});
