const allowedTypes = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'URIError', 'EvalError', 'AggregateError',
]);
const events = new Map([
  ['api', { prefix: '[api] request_failed', level: 'error' }],
  ['clients', { prefix: '[clients] query_failed', level: 'error' }],
  ['receivables', { prefix: '[receivables] query_failed', level: 'error' }],
  ['ticket-pdf', { prefix: '[ticket-pdf] render_failed', level: 'error' }],
  ['contract-map', { prefix: '[contract-pdf] domicile_map_unavailable', level: 'warn' }],
]);

function read(error, property) {
  try { return error?.[property]; } catch { return undefined; }
}

function boundedInteger(value, min, max) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
    ? value : undefined;
}

export function sanitizedErrorDetails(error) {
  const name = read(error, 'name');
  const details = { type: allowedTypes.has(name) ? name : 'Error' };
  for (const property of ['code', 'errno']) {
    const value = boundedInteger(read(error, property), 0, 65535);
    if (value !== undefined) details[property] = value;
  }
  const status = boundedInteger(read(error, 'status'), 100, 599)
    ?? boundedInteger(read(error, 'statusCode'), 100, 599);
  if (status !== undefined) details.status = status;
  return details;
}

// Contexts are a fixed allowlist. Never forward raw errors, their messages,
// stacks, SQL, filenames, provider URLs or arbitrary string codes to logs.
export function logError(context, error) {
  const event = events.get(context) || events.get('api');
  console[event.level](event.prefix, sanitizedErrorDetails(error));
}
