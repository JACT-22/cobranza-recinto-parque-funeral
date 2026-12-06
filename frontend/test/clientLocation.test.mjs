import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Script } from 'node:vm';
import test from 'node:test';
import { clientLocationPath, clientLocationPoint } from '../src/lib/clientLocation.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const { transformSync } = require('esbuild');
const { parse } = require('@babel/parser');
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const mapSource = read('../src/components/EditableClientMap.jsx');
const pageSource = read('../src/pages/ClientLocation.jsx');
const plain = value => JSON.parse(JSON.stringify(value));

// Execute the actual JSX/component and hooks. Only React's scheduler, the DOM
// ref and Leaflet/network boundaries are simulated; no implementation is copied.
function componentHarness(source, imports, props = {}, key = 'fixture-public-key') {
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
    useEffect(callback, dependencies) {
      const index = cursor++, previous = effects[index];
      if (!previous || !dependencies || dependencies.some((value, item) => !Object.is(value, previous.dependencies?.[item])))
        pending.push({ index, callback, dependencies });
    },
  };
  const compiled = transformSync(source, { loader: 'jsx', format: 'cjs', jsxFactory: 'h', jsxFragment: 'Fragment',
    define: { 'import.meta.env.VITE_ARCGIS_API_KEY': JSON.stringify(key) } }).code;
  const module = { exports: {} };
  new Script(compiled).runInNewContext({ module, exports: module.exports, h, Fragment,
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

function nodes(tree, predicate) {
  if (tree == null || typeof tree !== 'object') return [];
  return [...(predicate(tree) ? [tree] : []), ...(tree.children || []).flatMap(child => nodes(child, predicate))];
}
const text = tree => tree == null ? '' : typeof tree === 'object' ? (tree.children || []).map(text).join(' ') : String(tree);
const button = (tree, label) => nodes(tree, node => node.type === 'button' && text(node) === label)[0];

function fakeLeaflet() {
  const maps = [], layers = [], markers = [];
  const eventful = target => Object.assign(target, {
    handlers: {}, on(name, callback) { this.handlers[name] = callback; return this; },
    emit(name, event) { this.handlers[name]?.(event); },
  });
  const L = {
    map(element, options) {
      const map = eventful({ element, options, layers: new Set(), zoom: 0, removed: false,
        setView(center, zoom) { this.center = center; this.zoom = zoom; return this; },
        getZoom() { return this.zoom; }, hasLayer(layer) { return this.layers.has(layer); },
        removeLayer(layer) { this.layers.delete(layer); return this; },
        invalidateSize() {}, remove() { this.removed = true; this.layers.clear(); },
      }); maps.push(map); return map;
    },
    tileLayer(url, options) {
      const layer = eventful({ url, options, redraws: 0,
        addTo(map) { map.layers.add(this); return this; }, redraw() { this.redraws++; return this; },
      });
      layers.push(layer); return layer;
    },
    divIcon(options) { return options; },
    latLng(lat, lng) { return { lat, lng }; },
    marker(point, options) {
      const marker = eventful({ point, options,
        addTo(map) { this.map = map; map.layers.add(this); return this; },
        bindTooltip(value) { this.tooltip = value; return this; },
        setLatLng(value) { this.point = value; return this; }, getLatLng() { return this.point; },
      }); markers.push(marker); return marker;
    },
  };
  return { L, maps, layers, markers };
}
const mapSetup = (props, key) => {
  const fixture = fakeLeaflet();
  const harness = componentHarness(mapSource, { leaflet: fixture.L }, props, key);
  harness.render(); return { harness, ...fixture };
};

test('location helper accepts SQL decimals, zero and geographic boundaries without inventing missing pins', () => {
  for (const row of [null, {}, { latitude: null, longitude: 1 }, { latitude: 1, longitude: undefined },
    { latitude: '', longitude: 1 }, { latitude: 1, longitude: '  ' }, { latitude: 'invalid', longitude: 1 },
    { latitude: Infinity, longitude: 1 }, { latitude: 90.001, longitude: 1 }, { latitude: 1, longitude: -180.001 }])
    assert.equal(clientLocationPoint(row), null);
  assert.deepEqual(clientLocationPoint({ latitude: '27.1300000', longitude: '-104.9100000' }), { latitude: 27.13, longitude: -104.91 });
  assert.deepEqual(clientLocationPoint({ latitude: 0, longitude: '0' }), { latitude: 0, longitude: 0 });
  assert.deepEqual(clientLocationPoint({ latitude: -90, longitude: 180 }), { latitude: -90, longitude: 180 });
});

test('map links are internal encoded identifiers without coordinates or customer details in the URL', () => {
  assert.equal(clientLocationPath('fixture /?#'), '/clientes/fixture%20%2F%3F%23/ubicacion');
  assert.equal(new URL(clientLocationPath('fixture'), 'https://app.invalid').origin, 'https://app.invalid');
  const source = read('../src/pages/AdminClientes.jsx');
  assert.match(source, /href=\{clientLocationPath\(row\.uuid\)\}[^>]*target="_blank"/);
  assert.ok(!source.includes('https://www.openstreetmap.org/?mlat='));
});

test('read-only map opens hybrid imagery and labels with a fixed zero-coordinate pin and normal zoom', t => {
  const changes = [];
  const view = mapSetup({ center: [0, 0], location: { latitude: 0, longitude: 0 }, readOnly: true, onLocationChange: value => changes.push(value) });
  t.after(() => view.harness.cleanup());
  const [map] = view.maps, [imagery, labels] = view.layers, [marker] = view.markers;
  assert.equal(map.options.zoomControl, true); assert.equal(map.zoom, 18);
  assert.deepEqual(plain(map.center), [0, 0]); assert.deepEqual(plain(marker.point), { lat: 0, lng: 0 });
  assert.equal(marker.options.draggable, false); assert.equal(marker.tooltip, 'Domicilio del cliente');
  assert.equal(map.handlers.click, undefined); assert.equal(marker.handlers.dragend, undefined);
  assert.equal(view.layers.length, 2); assert.equal(map.hasLayer(imagery), true); assert.equal(map.hasLayer(labels), true);
  assert.ok(view.layers.every(layer => new URL(layer.url).hostname.endsWith('.arcgis.com')));
  assert.equal(button(view.harness.tree, 'Calles'), undefined);
  assert.equal(labels.options.tileSize, 512); assert.equal(labels.options.zoomOffset, -1);
  map.emit('click', { latlng: { lat: 5, lng: 5 } }); marker.emit('dragend');
  assert.deepEqual(changes, []); assert.deepEqual(plain(marker.point), { lat: 0, lng: 0 });
  assert.match(nodes(view.harness.tree, node => node.props.role === 'application')[0].props['aria-label'], /consulta.*pin fijo/);
});

test('editable capture still places and drags the actual pin and emits manual coordinates', t => {
  const changes = [], props = { center: [27, -104], location: null, onLocationChange: value => changes.push(value) };
  const view = mapSetup(props); t.after(() => view.harness.cleanup());
  const [map] = view.maps;
  assert.equal(typeof map.handlers.click, 'function'); assert.equal(view.markers.length, 0);
  map.emit('click', { latlng: { lat: 27.13, lng: -104.91 } });
  const [marker] = view.markers;
  assert.equal(marker.options.draggable, true); assert.equal(typeof marker.handlers.dragend, 'function');
  assert.equal(changes[0].latitude, 27.13); assert.equal(changes[0].longitude, -104.91); assert.equal(changes[0].source, 'manual');
  assert.match(changes[0].captured_at, /^\d{4}-\d{2}-\d{2}T/);
  marker.setLatLng({ lat: 27.14, lng: -104.92 }); marker.emit('dragend');
  assert.equal(changes.length, 2); assert.equal(changes[1].latitude, 27.14); assert.equal(changes[1].longitude, -104.92);
});

test('switching read-only mode recreates the map and does not leave editable handlers on the old instance', t => {
  const props = { center: [27, -104], location: { latitude: 27, longitude: -104 }, onLocationChange() {} };
  const view = mapSetup(props); t.after(() => view.harness.cleanup());
  const old = view.maps[0];
  view.harness.render({ ...props, readOnly: true });
  assert.equal(old.removed, true); assert.equal(view.maps.length, 2);
  assert.equal(view.maps[1].handlers.click, undefined); assert.equal(view.markers.at(-1).options.draggable, false);
});

test('hybrid and satellite switches keep the fixed pin and never create a streets layer', t => {
  const view = mapSetup({ center: [27, -104], location: { latitude: 27, longitude: -104 }, readOnly: true });
  t.after(() => view.harness.cleanup());
  const [map] = view.maps, [imagery, labels] = view.layers, [marker] = view.markers;
  assert.equal(button(view.harness.tree, 'Calles'), undefined);
  button(view.harness.tree, 'Satélite').props.onClick(); view.harness.render();
  assert.equal(map.hasLayer(imagery), true); assert.equal(map.hasLayer(labels), false);
  button(view.harness.tree, 'Híbrida').props.onClick(); view.harness.render();
  assert.equal(map.hasLayer(imagery), true); assert.equal(map.hasLayer(labels), true);
  assert.equal(view.layers.length, 2);
  assert.equal(map.hasLayer(marker), true); assert.equal(marker.options.draggable, false); assert.equal(map.handlers.click, undefined);
  assert.equal(imagery.redraws, 0); assert.equal(labels.redraws, 0);
});

test('failed labels show satellite alone and hybrid retry reloads only the existing ArcGIS layers', t => {
  const view = mapSetup({ center: [27, -104], location: { latitude: 27, longitude: -104 }, readOnly: true });
  t.after(() => view.harness.cleanup());
  const [map] = view.maps, [imagery, labels] = view.layers, [marker] = view.markers;
  labels.emit('tileerror'); view.harness.render();
  assert.equal(map.hasLayer(imagery), true); assert.equal(map.hasLayer(labels), false);
  assert.match(text(view.harness.tree), /Satélite sin etiquetas/);
  button(view.harness.tree, 'Híbrida').props.onClick(); view.harness.render();
  assert.equal(imagery.redraws, 1); assert.equal(labels.redraws, 1);
  assert.equal(map.hasLayer(imagery), true); assert.equal(map.hasLayer(labels), true);
  assert.ok(!text(view.harness.tree).includes('Satélite sin etiquetas'));
  assert.equal(view.layers.length, 2); assert.equal(button(view.harness.tree, 'Calles'), undefined);
  assert.equal(map.hasLayer(marker), true); assert.equal(marker.options.draggable, false); assert.equal(map.handlers.click, undefined);
});

test('failed imagery reports the problem and retries satellite without an OSM fallback or pin changes', t => {
  const view = mapSetup({ center: [27, -104], location: { latitude: 27, longitude: -104 }, readOnly: true });
  t.after(() => view.harness.cleanup());
  const [map] = view.maps, [imagery, labels] = view.layers, [marker] = view.markers;
  imagery.emit('tileerror'); view.harness.render();
  assert.match(text(view.harness.tree), /No se pudo cargar parte de la imagen satelital/);
  assert.equal(view.layers.length, 2);
  assert.ok(view.layers.every(layer => new URL(layer.url).hostname.endsWith('.arcgis.com')));
  assert.equal(button(view.harness.tree, 'Calles'), undefined);
  button(view.harness.tree, 'Satélite').props.onClick(); view.harness.render();
  assert.equal(imagery.redraws, 1); assert.equal(labels.redraws, 0);
  assert.equal(map.hasLayer(imagery), true); assert.equal(map.hasLayer(labels), false);
  assert.ok(!text(view.harness.tree).includes('No se pudo cargar parte de la imagen satelital'));
  assert.deepEqual(plain(marker.point), { lat: 27, lng: -104 });
  assert.equal(map.hasLayer(marker), true); assert.equal(marker.options.draggable, false); assert.equal(map.handlers.click, undefined);
});

test('without an imagery key the component creates no map or tile requests and explains unavailability', t => {
  const view = mapSetup({ center: [27, -104], location: { latitude: 27, longitude: -104 }, readOnly: true }, '');
  t.after(() => view.harness.cleanup());
  assert.equal(view.maps.length, 0); assert.equal(view.layers.length, 0); assert.equal(view.markers.length, 0);
  assert.equal(button(view.harness.tree, 'Híbrida').props.disabled, true);
  assert.equal(button(view.harness.tree, 'Satélite').props.disabled, true);
  assert.equal(button(view.harness.tree, 'Calles'), undefined);
  assert.match(text(view.harness.tree), /El mapa no está disponible/);
  assert.equal(nodes(view.harness.tree, node => node.props.role === 'application').length, 0);
});

function pageSetup() {
  const requests = [], route = { clientId: 'fixture /?' };
  function FakeMap() {}
  const harness = componentHarness(pageSource, {
    'react-router-dom': { Link: 'Link', useParams: () => route },
    '../api/client': { api: { get(url) { return new Promise((resolve, reject) => requests.push({ url, resolve, reject })); } },
      errorMessage: reason => `Consulta rechazada ${reason.response?.status || 500}` },
    '../components/EditableClientMap.jsx': FakeMap,
    '../lib/clientLocation.mjs': { clientLocationPoint },
  });
  harness.render();
  return { harness, requests, route, mapNodes: () => nodes(harness.tree, node => node.type === FakeMap) };
}
const settle = async view => { for (let index = 0; index < 5; index++) await Promise.resolve(); view.harness.render(); };
const client = { name: 'FICTICIO', contract_number: 'QA-FICTICIO', address: 'DOMICILIO FICTICIO', latitude: '0', longitude: '0' };

test('a direct viewer load waits for its narrow API response before rendering the read-only map', async t => {
  const view = pageSetup(); t.after(() => view.harness.cleanup());
  assert.equal(view.mapNodes().length, 0); assert.match(text(view.harness.tree), /Cargando ubicación/);
  assert.equal(view.requests[0].url, '/api/v1/admin/clients/fixture%20%2F%3F/location');
  view.requests[0].resolve({ data: client }); await settle(view);
  const [map] = view.mapNodes(); assert.ok(map); assert.equal(map.props.readOnly, true);
  assert.deepEqual(plain(map.props.center), [0, 0]); assert.deepEqual(plain(map.props.location), { latitude: 0, longitude: 0 });
  assert.match(text(view.harness.tree), /QA-FICTICIO/);
});

test('missing or invalid saved coordinates show no invented map or default marker', async t => {
  for (const data of [{ ...client, latitude: null }, { ...client, longitude: '' }, { ...client, latitude: 91 }]) {
    const view = pageSetup(); t.after(() => view.harness.cleanup());
    view.requests[0].resolve({ data }); await settle(view);
    assert.equal(view.mapNodes().length, 0); assert.match(text(view.harness.tree), /Sin ubicación registrada/);
  }
});

test('unauthorized, forbidden, missing and failed responses render no client map and retry only the same GET', async t => {
  for (const status of [401, 403, 404, 500]) {
    const view = pageSetup(); t.after(() => view.harness.cleanup());
    view.requests[0].reject({ response: { status } }); await settle(view);
    assert.equal(view.mapNodes().length, 0); assert.match(text(view.harness.tree), new RegExp(`Consulta rechazada ${status}`));
    assert.ok(!text(view.harness.tree).includes('QA-FICTICIO'));
    button(view.harness.tree, 'Reintentar').props.onClick(); view.harness.render();
    assert.equal(view.requests.length, 2); assert.equal(view.requests[1].url, view.requests[0].url);
    assert.match(text(view.harness.tree), /Cargando ubicación/); assert.equal(view.mapNodes().length, 0);
  }
});

test('an obsolete response after route change or unmount cannot reveal the old client', async t => {
  const view = pageSetup(); t.after(() => view.harness.cleanup());
  view.route.clientId = 'next-fixture'; view.harness.render();
  assert.equal(view.requests.length, 2);
  view.requests[0].resolve({ data: client }); await settle(view);
  assert.equal(view.mapNodes().length, 0); assert.ok(!text(view.harness.tree).includes('FICTICIO'));
  view.harness.cleanup();
  view.requests[1].resolve({ data: client }); await settle(view);
  assert.equal(view.mapNodes().length, 0);
});

test('viewer route is inside authenticated shell and explicitly requires the administrator role', () => {
  const source = read('../src/main.jsx');
  const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
  const findElements = (node, ancestors = [], matches = []) => {
    if (!node || typeof node !== 'object') return matches;
    if (node.type === 'JSXElement') {
      const path = node.openingElement.attributes.find(attribute => attribute.name?.name === 'path')?.value?.value;
      if (path === 'clientes/:clientId/ubicacion') matches.push({ node, ancestors });
      ancestors = [...ancestors, node];
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(item => findElements(item, ancestors, matches));
      else if (value && typeof value === 'object') findElements(value, ancestors, matches);
    }
    return matches;
  };
  const [route] = findElements(ast); assert.ok(route);
  assert.match(source.slice(route.node.start, route.node.end), /<RequireAdmin><ClientLocation\s*\/><\/RequireAdmin>/);
  assert.ok(route.ancestors.some(node => node.openingElement.name.name === 'Route'
    && source.slice(node.openingElement.start, node.openingElement.end).includes('<RequireAuth><Shell /></RequireAuth>')));
});
