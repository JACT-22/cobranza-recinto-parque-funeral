export function parseAmount(value) {
  const text = String(value ?? '').trim()
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(text)) throw new Error('Escribe un monto mayor a cero, sin separadores de miles y con máximo dos decimales.')
  const amount = Number(text.replace(',', '.'))
  if (!Number.isFinite(amount) || amount <= 0 || amount > 9999999999.99) throw new Error('El monto debe ser mayor a cero y estar dentro del límite permitido.')
  return amount
}
export const money = value => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(value) || 0)
