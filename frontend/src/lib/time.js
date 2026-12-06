export function deviceLocalTimestamp(date = new Date()) {
  const pad = (n, w=2) => String(n).padStart(w, '0')
  const y = date.getFullYear()
  const m = pad(date.getMonth()+1)
  const d = pad(date.getDate())
  const H = pad(date.getHours())
  const M = pad(date.getMinutes())
  const S = pad(date.getSeconds())
  const ms = String(date.getMilliseconds()).padStart(3,'0') + '000'
  return `${y}-${m}-${d} ${H}:${M}:${S}.${ms}`
}
