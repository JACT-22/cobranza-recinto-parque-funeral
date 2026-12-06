import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { Script } from 'node:vm';

const require = createRequire(new URL('../package.json', import.meta.url));
const { parse } = require('@babel/parser');
const source = readFileSync(new URL('../src/pages/AdminClientes.jsx', import.meta.url), 'utf8');
const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
const component = ast.program.body.find(node =>
  node.type === 'ExportDefaultDeclaration' && node.declaration.id?.name === 'AdminClientes'
)?.declaration;
const handler = component?.body.body.flatMap(node => node.declarations || [])
  .find(node => node.id?.name === 'setFile')?.init;
assert.equal(handler?.type, 'ArrowFunctionExpression');
// Run the actual input handler. Do not duplicate its validation or state logic.
const actualHandler = new Script(`(${source.slice(handler.start, handler.end)})`, {
  filename: 'AdminClientes.jsx:setFile',
});

const file = (name, type = 'application/pdf', size = 1000) => ({ name, type, size });
function setup() {
  let files = { ine_front: null, ine_back: file('reverso.pdf'), proof_of_address: file('domicilio.pdf') };
  let error = 'Error anterior';
  const factory = actualHandler.runInNewContext({
    setClientFiles(update) { files = update(files); },
    setError(value) { error = value; },
  });
  return {
    get files() { return files; },
    get error() { return error; },
    choose(selected, key = 'ine_front') {
      const target = { files: selected ? [selected] : [], value: selected ? `fakepath/${selected.name}` : '' };
      factory(key)({ target });
      return target;
    },
  };
}

test('rejecting a replacement by size removes the earlier file, not just its visible input', () => {
  const view = setup();
  const original = file('anterior.pdf');
  view.choose(original);
  assert.equal(view.files.ine_front, original);
  const back = view.files.ine_back;
  const proof = view.files.proof_of_address;
  const input = view.choose(file('demasiado-grande.pdf', 'application/pdf', 10 * 1024 * 1024 + 1));
  assert.equal(view.files.ine_front, null);
  assert.equal(input.value, '');
  assert.match(view.error, /10 MB/);
  assert.equal(view.files.ine_back, back);
  assert.equal(view.files.proof_of_address, proof);
});

test('rejecting a replacement by MIME removes the previous attachment in that slot', () => {
  const view = setup();
  view.choose(file('anterior.pdf'), 'ine_back');
  const input = view.choose(file('nuevo.txt', 'text/plain'), 'ine_back');
  assert.equal(view.files.ine_back, null);
  assert.equal(input.value, '');
  assert.match(view.error, /PDF, JPG o PNG/);
});

test('supported files at the 10 MiB boundary stay selected and clear an earlier error', () => {
  for (const type of ['application/pdf', 'image/jpeg', 'image/png']) {
    const view = setup();
    const selected = file(`archivo-${type.split('/')[1]}`, type, 10 * 1024 * 1024);
    const input = view.choose(selected);
    assert.equal(view.files.ine_front, selected);
    assert.notEqual(input.value, '');
    assert.equal(view.error, '');
  }
});

test('clearing a file input also clears its stored attachment', () => {
  const view = setup();
  view.choose(file('anterior.pdf'));
  view.choose(null);
  assert.equal(view.files.ine_front, null);
  assert.equal(view.error, '');
});
