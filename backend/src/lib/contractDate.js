// MySQL DATE values are calendar days, not instants in the business time zone.
// With mysql2's timezone='Z', DATE objects represent midnight UTC. Formatting
// them in America/Chihuahua would move that calendar day backwards.
export function toContractDate(value) {
  let candidate;
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return '';
    candidate = value.toISOString().slice(0, 10);
  } else if (typeof value === 'string') {
    candidate = value.trim();
  } else {
    return '';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return '';
  const parsed = new Date(`${candidate}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === candidate
    ? candidate : '';
}
