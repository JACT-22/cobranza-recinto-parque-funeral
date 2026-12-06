import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import puppeteer from 'puppeteer';
import fetch from 'node-fetch';

const require = createRequire(import.meta.url);
const mapLibreScript = require.resolve('maplibre-gl/dist/maplibre-gl.js');
const mapLibreStyle = require.resolve('maplibre-gl/dist/maplibre-gl.css');
const defaultMapStyleUrl = 'https://tiles.openfreemap.org/styles/liberty';
const staticMapEndpoint = 'https://static-maps-api.arcgis.com/arcgis/rest/services/static-maps-service/v1/static-maps/arcgis/imagery/with-point';
const streetsAttribution = 'OpenFreeMap © OpenMapTiles. Datos de OpenStreetMap.';
const satelliteAttribution = 'Powered by Esri. Créditos y proveedores de las imágenes en el pie de la vista satelital.';
const appUserAgent = 'RecintoParqueCobranza/0.2 (+https://recintoparquefuneral.com.mx; contact: contacto@recintoparquefuneral.com.mx)';
let browserPromise;

function mapConfiguration(env = process.env) {
  const apiKey = String(env.ARCGIS_API_KEY || '').trim();
  const preference = String(env.PRINT_MAP_VIEW || 'auto').trim().toLowerCase();
  return {
    apiKey,
    preference,
    mode: preference !== 'streets' && apiKey ? 'satellite' : 'streets',
    styleUrl: env.PRINT_MAP_STYLE_URL || defaultMapStyleUrl,
  };
}

// The PDF marker contains only a hash. Changing the view, style or credential
// refreshes cached maps without exposing the credential in a PDF or URL.
export function printMapCacheMarker(env = process.env) {
  const { apiKey, preference, mode, styleUrl } = mapConfiguration(env);
  const digest = createHash('sha256').update(JSON.stringify({
    version: 1, preference, mode, styleUrl,
    credential: createHash('sha256').update(apiKey).digest('hex'),
  })).digest('hex');
  return `% RECINTO_PRINT_MAP=${digest}`;
}

async function renderSatelliteMap({ lat, lon }, { apiKey, fetchImpl }) {
  const url = new URL(staticMapEndpoint);
  url.search = new URLSearchParams({
    x: String(lon), y: String(lat), width: '1024', height: '566', zoom: '18',
    symbolStyle: 'pin', symbolColor: 'c52e39', symbolScale: '1.2',
    format: 'png', attribution: 'auto', referenceDetails: 'all',
  }).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${apiKey}`, 'User-Agent': appUserAgent },
      signal: controller.signal,
    });
    if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'image/png') {
      throw new Error('Invalid satellite response');
    }
    const image = Buffer.from(await response.arrayBuffer());
    const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (image.length < 24 || image.length > 10 * 1024 * 1024 || !image.subarray(0, 8).equals(pngSignature)) {
      throw new Error('Invalid satellite image');
    }
    return image;
  } finally { clearTimeout(timer); }
}

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader'],
    }).catch(error => {
      browserPromise = null;
      throw error;
    });
  }
  return browserPromise;
}

async function renderStreetMap({ lat, lon }, mapStyleUrl) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  await page.setViewport({ width: 760, height: 420, deviceScaleFactor: 2 });
  await page.setUserAgent(appUserAgent);

  let activeTiles = 0;
  const waitingTiles = [];
  const trackedTiles = new WeakSet();
  const releaseTile = request => {
    if (!trackedTiles.delete(request)) return;
    activeTiles -= 1;
    waitingTiles.shift()?.();
  };

  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    const isVectorTile = url.includes('tiles.openfreemap.org/planet/') && url.endsWith('.pbf');
    if (!isVectorTile) return request.continue().catch(() => {});
    const continueRequest = async () => {
      if (activeTiles >= 4) await new Promise(resolve => waitingTiles.push(resolve));
      activeTiles += 1;
      trackedTiles.add(request);
      await request.continue().catch(() => releaseTile(request));
    };
    continueRequest();
  });
  page.on('requestfinished', releaseTile);
  page.on('requestfailed', releaseTile);

  try {
    await page.setContent('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0"><div id="map"></div></body></html>');
    await page.addStyleTag({ path: mapLibreStyle });
    await page.addStyleTag({ content: '#map{width:760px;height:420px}.maplibregl-ctrl-attrib{font:10px Arial}' });
    await page.addScriptTag({ path: mapLibreScript });
    await page.evaluate(async ({ lat, lon, mapStyleUrl }) => {
      maplibregl.setMaxParallelImageRequests(4);
      const map = new maplibregl.Map({
        container: 'map', style: mapStyleUrl, center: [lon, lat], zoom: 17,
        attributionControl: false, interactive: false, fadeDuration: 0,
      });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Map timed out')), 15000);
        map.once('error', event => { clearTimeout(timer); reject(event.error || new Error('Map failed to load')); });
        map.once('load', () => {
          new maplibregl.Marker({ color: '#c52e39', scale: 1.2 }).setLngLat([lon, lat]).addTo(map);
          setTimeout(() => { clearTimeout(timer); resolve(); }, 700);
        });
      });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, { lat, lon, mapStyleUrl });
    const mapElement = await page.$('#map');
    return await mapElement.screenshot({ type: 'png' });
  } finally {
    await page.close();
  }
}

export async function renderClientMap({ latitude, longitude }, {
  env = process.env, fetchImpl = fetch, streetRenderer = renderStreetMap,
} = {}) {
  if (latitude == null || longitude == null || latitude === '' || longitude === '') return null;
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) return null;
  const config = mapConfiguration(env);
  let notice;
  if (config.mode === 'satellite') {
    try {
      // ArcGIS Static Maps supports Web Mercator latitudes only.
      if (Math.abs(lat) > 85.05 || Math.abs(lon) > 179.99) throw new Error('Outside satellite bounds');
      const image = await renderSatelliteMap({ lat, lon }, { apiKey: config.apiKey, fetchImpl });
      return { image, mode: 'satellite', attribution: satelliteAttribution };
    } catch {
      // Do not log provider errors: they may include credentials or locations.
      notice = 'La vista satelital no estuvo disponible; se muestra el mapa de calles.';
    }
  } else if (config.preference === 'satellite') {
    notice = 'La vista satelital aún no está disponible; se muestra el mapa de calles.';
  }
  try {
    const image = await streetRenderer({ lat, lon }, config.styleUrl);
    return { image, mode: 'streets', attribution: streetsAttribution, ...(notice ? { notice } : {}) };
  } catch {
    // Keep sensitive provider URLs out of the caller's logs as well.
    throw new Error('No se pudo cargar la imagen del domicilio.');
  }
}

export async function closeMapRenderer() {
  const browser = await browserPromise?.catch(() => null);
  browserPromise = null;
  await browser?.close();
}
