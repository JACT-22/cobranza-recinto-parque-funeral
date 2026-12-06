export function clearSession() {
  localStorage.removeItem('token')
  localStorage.removeItem('user')
}
export function readSession() {
  try {
    const token = localStorage.getItem('token')
    if (!token) return null
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    if (!Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now()) { clearSession(); return null }
    let user = null
    try { user = JSON.parse(localStorage.getItem('user') || 'null') } catch {}
    return { token, user, expiresAt: payload.exp * 1000 }
  } catch { clearSession(); return null }
}
