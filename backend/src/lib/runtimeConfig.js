const localOrigins = ['http://localhost:5174', 'http://127.0.0.1:5174'];

function integerSetting(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = String(env[name] ?? '').trim();
  if (!raw) return fallback;
  const number = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`Invalid configuration: ${name} must be an integer between ${min} and ${max}.`);
  }
  return number;
}

function corsOrigins(env, production) {
  const raw = String(env.CORS_ORIGINS ?? '').trim();
  if (!raw) {
    if (production) throw new Error('Missing production configuration: CORS_ORIGINS.');
    return [...localOrigins];
  }
  const origins = raw.split(',').map(value => value.trim());
  try {
    return [...new Set(origins.map(value => {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          url.pathname !== '/' || url.search || url.hash || url.origin === 'null') throw new Error();
      return url.origin;
    }))];
  } catch {
    // Never include a supplied setting in errors: deployment logs may be public.
    throw new Error('Invalid configuration: CORS_ORIGINS must contain comma-separated HTTP(S) origins without paths or wildcards.');
  }
}

function validateProductionSecret(secret) {
  const placeholder = /change[\s_-]*me|replace[\s_-]*me|your[\s_-]*(?:jwt[\s_-]*)?secret|example|development|insecure|password/i;
  const repeated = /^(.{1,16})\1+$/s;
  if (secret.length < 32 || placeholder.test(secret) || repeated.test(secret)) {
    throw new Error('Invalid production configuration: JWT_SECRET must be a non-placeholder secret of at least 32 characters.');
  }
}

export function loadRuntimeConfig(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || 'development').trim();
  if (!['development', 'test', 'production'].includes(nodeEnv)) {
    throw new Error('Invalid configuration: NODE_ENV must be development, test or production.');
  }
  const production = nodeEnv === 'production';
  const jwtSecret = String(env.JWT_SECRET ?? '');
  if (production) {
    validateProductionSecret(jwtSecret.trim());
    for (const name of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASS', 'DB_NAME']) {
      if (!String(env[name] ?? '').trim()) throw new Error(`Missing production configuration: ${name}.`);
    }
  }
  const databasePort = integerSetting(env, 'DB_PORT', undefined, { min: 1, max: 65535 });
  return {
    nodeEnv,
    port: integerSetting(env, 'PORT', 8081, { min: 1, max: 65535 }),
    jwtSecret,
    corsOrigins: corsOrigins(env, production),
    trustProxy: integerSetting(env, 'TRUST_PROXY', 0),
    loginThrottle: {
      windowMs: integerSetting(env, 'LOGIN_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000, { min: 1000, max: 24 * 60 * 60 * 1000 }),
      maxAttempts: integerSetting(env, 'LOGIN_RATE_LIMIT_MAX', 10, { min: 1, max: 1000 }),
      maxEntries: integerSetting(env, 'LOGIN_RATE_LIMIT_MAX_ENTRIES', 10000, { min: 1, max: 100000 }),
    },
    database: {
      host: env.DB_HOST,
      port: databasePort,
      user: env.DB_USER,
      password: env.DB_PASS,
      database: env.DB_NAME,
    },
  };
}
