export const clientLocationPath = uuid => `/clientes/${encodeURIComponent(uuid)}/ubicacion`

export function clientLocationPoint(client) {
  const latitude = client?.latitude
  const longitude = client?.longitude
  if (latitude == null || longitude == null || String(latitude).trim() === '' || String(longitude).trim() === '') return null
  const lat = Number(latitude), lng = Number(longitude)
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  return { latitude: lat, longitude: lng }
}
