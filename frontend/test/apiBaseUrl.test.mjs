import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveApiBaseUrl } from '../src/lib/apiBaseUrl.mjs';

test('la nube usa su propio dominio cuando no hay una API separada', () => {
  const base = resolveApiBaseUrl({ production: true, configuredUrl: '', origin: 'https://pruebas.example.com' });
  assert.equal(new URL('/api/v1/auth/login', base).href, 'https://pruebas.example.com/api/v1/auth/login');
  assert.equal(new URL('/api/v1/tickets/folio/A/1/pdf', base).href, 'https://pruebas.example.com/api/v1/tickets/folio/A/1/pdf');
});

test('desarrollo conserva el servicio local y permite una API configurada', () => {
  assert.equal(resolveApiBaseUrl(), 'http://localhost:8081');
  assert.equal(resolveApiBaseUrl({ production: true, configuredUrl: 'https://api.example.com/', origin: 'https://pruebas.example.com' }), 'https://api.example.com');
});

test('una ruta relativa configurada se resuelve contra el dominio actual', () => {
  assert.equal(resolveApiBaseUrl({ production: true, configuredUrl: '/', origin: 'https://pruebas.example.com' }), 'https://pruebas.example.com');
});

test('un build publicado sin origen no cae silenciosamente al localhost del cliente', () => {
  assert.throws(() => resolveApiBaseUrl({ production: true }), /origen/);
});

test('rechaza prefijos que harían divergir las llamadas y las URL de comprobantes', () => {
  for (const configuredUrl of ['https://api.example.com/backend/', 'https://api.example.com?token=x', 'https://user:secret@api.example.com']) {
    assert.throws(() => resolveApiBaseUrl({ configuredUrl }), /sin rutas ni credenciales/);
  }
});
