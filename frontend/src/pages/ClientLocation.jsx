import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, errorMessage } from '../api/client'
import EditableClientMap from '../components/EditableClientMap.jsx'
import { clientLocationPoint } from '../lib/clientLocation.mjs'

export default function ClientLocation() {
  const { clientId } = useParams()
  const [client, setClient] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setClient(null)
    api.get(`/api/v1/admin/clients/${encodeURIComponent(clientId)}/location`)
      .then(({ data }) => { if (active) setClient(data) })
      .catch(reason => { if (active) setError(errorMessage(reason, 'No se pudo consultar la ubicación del cliente.')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [clientId, attempt])

  const point = clientLocationPoint(client)
  const address = client && [client.address, client.neighborhood, client.city, client.state, client.postal_code].filter(Boolean).join(', ')

  return <>
    <Link className="back-link" to="/gestion-clientes">← Volver a gestión de clientes</Link>
    <div className="page-heading"><p className="eyebrow">Consulta del contrato</p><h1>Ubicación del cliente</h1><p>Consulta el domicilio y el pin guardados en el expediente.</p></div>
    {loading ? <div className="panel empty-state" role="status">Cargando ubicación…</div>
      : error ? <div className="panel empty-state"><p className="error" role="alert">{error}</p><button className="button secondary" onClick={() => setAttempt(value => value + 1)}>Reintentar</button></div>
        : <section className="panel client-location-viewer">
          <div className="page-heading"><h2>{client?.name}</h2><p>Contrato {client?.contract_number}</p><p>{address || 'Sin dirección registrada.'}</p></div>
          {point ? <><p className="map-help">Vista híbrida: imagen satelital y nombres de calles. Puedes acercar y desplazar el mapa; el pin conserva la ubicación registrada.</p><EditableClientMap center={[point.latitude, point.longitude]} location={point} readOnly /></>
            : <div className="empty-state"><h3>Sin ubicación registrada</h3><p>Este expediente no tiene un pin de domicilio guardado.</p></div>}
        </section>}
  </>
}
