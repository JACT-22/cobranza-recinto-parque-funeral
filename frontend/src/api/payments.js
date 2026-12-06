import { api } from './client'
import { parseAmount } from '../lib/money'
export async function createPayment({ client_uuid, amount, notes, receivable_id, idempotencyKey }) {
  if (!client_uuid || !idempotencyKey) throw new Error('Falta identificar el cliente o la operación.')
  const { data } = await api.post('/api/v1/payments', {
    client_uuid, amount: parseAmount(amount), notes: (notes || '').trim(), device_local_ts: new Date().toISOString(),
    receivable_id: receivable_id || null
  }, { headers: { 'Idempotency-Key': idempotencyKey } })
  return data
}
export function absolutePdfUrl(relativeUrl) {
  return new URL(relativeUrl, api.defaults.baseURL).href
}
