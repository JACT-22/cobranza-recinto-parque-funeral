// src/api/clients.js
import { api } from './client'

// Clientes asignados al cobrador autenticado
export async function listMyClients() {
  const { data } = await api.get('/api/v1/clients?mine=true')
  return data
}

export async function listClientReceivables(clientUuid) {
  const { data } = await api.get(`/api/v1/clients/${clientUuid}/receivables`)
  return data
}

// >>> añade/asegura este export <<<
export function findClientByUuid(rows, uuid) {
  return (rows || []).find(c => c.uuid === uuid) || null
}
