import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../package.json', import.meta.url));
const { transformSync } = require('esbuild');

export function componentHarness(source, imports, props = {}, key = 'fixture-public-key', globals = {}) {
  const hooks = [], effects = [], timers = new Map();
  let cursor = 0, dirty = false, pending = [], tree, currentProps = props, timerId = 0;
  const Fragment = Symbol('fragment');
  const h = (type, attributes, ...children) => {
    const node = { type, props: attributes || {}, children: children.flat(Infinity) };
    if (typeof type === 'string' && attributes?.ref) attributes.ref.current ||= { fixtureElement: true };
    return node;
  };
  const react = {
    useRef(initial) { const index = cursor++; return hooks[index] ||= { current: initial }; },
    useState(initial) {
      const index = cursor++;
      if (!Object.hasOwn(hooks, index)) hooks[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks[index], update => {
        const next = typeof update === 'function' ? update(hooks[index]) : update;
        if (!Object.is(next, hooks[index])) { hooks[index] = next; dirty = true; }
      }];
    },
    useMemo(factory, dependencies) {
      const index = cursor++, previous = hooks[index];
      if (!previous || !dependencies || dependencies.some((value, item) => !Object.is(value, previous.dependencies?.[item])))
        hooks[index] = { dependencies, value: factory() };
      return hooks[index].value;
    },
    useEffect(callback, dependencies) {
      const index = cursor++, previous = effects[index];
      if (!previous || !dependencies || dependencies.some((value, item) => !Object.is(value, previous.dependencies?.[item])))
        pending.push({ index, callback, dependencies });
    },
  };
  const compiled = transformSync(source, { loader: 'jsx', format: 'cjs', jsxFactory: 'h', jsxFragment: 'Fragment',
    define: { 'import.meta.env.VITE_ARCGIS_API_KEY': JSON.stringify(key) } }).code;
  const module = { exports: {} };
  new Script(compiled).runInNewContext({ ...globals, module, exports: module.exports, h, Fragment,
    require(name) {
      if (name === 'react') return react;
      if (name.endsWith('.css')) return {};
      if (Object.hasOwn(imports, name)) return imports[name];
      throw new Error('Unexpected component dependency');
    },
    setTimeout(callback) { const id = ++timerId; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  const Component = module.exports.default;
  const render = nextProps => {
    if (nextProps) currentProps = nextProps;
    let iterations = 0;
    do {
      assert.ok(++iterations < 15, 'component settles without a render loop');
      cursor = 0; pending = []; dirty = false;
      tree = Component(currentProps);
      for (const effect of pending) {
        effects[effect.index]?.cleanup?.();
        effects[effect.index] = { dependencies: effect.dependencies, cleanup: effect.callback() };
      }
    } while (dirty);
    return tree;
  };
  return { render, get tree() { return tree; }, cleanup() { for (const effect of effects) effect?.cleanup?.(); } };
}
