import { api } from './client'

export async function login(username, password) {
  const { data } = await api.post('/api/v1/auth/login', { username, password })
  return { token: data.access_token, user: data.user }
}
