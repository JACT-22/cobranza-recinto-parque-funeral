// The cloud build serves the API and the interface on the same HTTPS origin.
export function resolveApiBaseUrl({ configuredUrl, production = false, origin } = {}) {
  const configured = String(configuredUrl || '').trim();
  if (configured) {
    const url = new URL(configured, origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' ||
        url.search || url.hash || url.username || url.password) {
      throw new Error('VITE_API_URL debe ser un origen HTTP(S), sin rutas ni credenciales.');
    }
    return url.origin;
  }
  if (!production) return 'http://localhost:8081';
  if (!origin) throw new Error('Falta el origen de la plataforma.');
  return new URL(origin).origin;
}
