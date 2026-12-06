import { api } from './client'

// Crear pago y recibir ticketId (ajusta nombres al backend real)
export async function createPayment({ contractId, amount, method }) {
  const idemp = crypto.randomUUID()
  const { data } = await api.post('/api/tickets', 
    { contractId, amount, method },
    { headers: { 'Idempotency-Key': idemp } }
  )
  // backend puede devolver { id } o { ticketId }:
  return data?.ticketId || data?.id
}

// Obtener URL del PDF del ticket
export function getTicketPdfUrl(ticketId) {
  return `${import.meta.env.VITE_API_URL}/api/tickets/${ticketId}/pdf`
}
