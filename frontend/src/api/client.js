import axios from 'axios'
import { clearSession } from '../lib/session'
import { resolveApiBaseUrl } from '../lib/apiBaseUrl.mjs'
export const api = axios.create({
  baseURL: resolveApiBaseUrl({ configuredUrl: import.meta.env.VITE_API_URL, production: import.meta.env.PROD, origin: window.location.origin }),
  timeout: 20000,
})
api.interceptors.request.use(cfg => {
  const token = localStorage.getItem('token')
  if (token) cfg.headers.Authorization = `Bearer ${token}`
  return cfg
})
api.interceptors.response.use(response => response, error => {
  if (error.response?.status === 401 && !error.config?.url?.includes('/auth/login')) {
    clearSession()
    window.dispatchEvent(new Event('session-expired'))
  }
  return Promise.reject(error)
})
export function errorMessage(error, fallback) {
  if (error.response?.status === 401) return 'Tu sesión terminó. Vuelve a iniciar sesión.'
  if (error.code === 'ECONNABORTED') return 'La conexión tardó demasiado. Intenta de nuevo.'
  if (!error.response) return 'No se pudo conectar con el servidor. Revisa tu conexión.'
  const detail = error.response.data?.error
  return (typeof detail === 'string' ? detail : detail?.message) || fallback
}
