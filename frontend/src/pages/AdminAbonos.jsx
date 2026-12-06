import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, errorMessage } from '../api/client'
import { money } from '../lib/money'

const dateTime = value => new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Chihuahua'
}).format(new Date(value))

export default function AdminAbonos() {
  const [page, setPage] = useState(1)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    api.get('/api/v1/admin/payments', { params: { page, limit: 25 } })
      .then(({ data }) => { if (active) setData(data) })
      .catch(e => { if (active) setError(errorMessage(e, 'No se pudieron cargar los abonos.')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [page, attempt])

  const summary = data?.summary
  const pagination = data?.pagination
  const rows = data?.rows || []
  return <>
    <div className="page-heading heading-row">
      <div><p className="eyebrow">Administración</p><h1>Abonos</h1><p>Historial general de pagos registrados.</p></div>
      <button className="button secondary" disabled={loading} onClick={() => setAttempt(x => x + 1)}>Actualizar</button>
    </div>
    <div className="admin-summary">
      <div className="panel admin-stat"><span className="muted">Abonos registrados</span><strong>{loading ? '—' : summary?.count ?? 0}</strong></div>
      <div className="panel admin-stat"><span className="muted">Importe acumulado</span><strong>{loading ? '—' : money(summary?.total_amount)}</strong></div>
    </div>
    <section className="panel">
      {error ? <div className="empty-state"><div role="alert" className="error">{error}</div><button className="button secondary" onClick={() => setAttempt(x => x + 1)}>Reintentar</button></div>
        : loading ? <div className="empty-state" role="status">Cargando abonos…</div>
          : rows.length === 0 ? <div className="empty-state"><h2>No hay abonos registrados</h2><p>Los pagos aparecerán aquí cuando se registren.</p></div>
            : <>
              <div className="table-scroll"><table><thead><tr><th>Fecha</th><th>Folio</th><th>Origen</th><th>Contrato</th><th>Cliente</th><th>Registró</th><th>Cuota</th><th>Nota</th><th className="amount">Importe</th></tr></thead>
                <tbody>{rows.map(row => <tr key={row.uuid}><td>{dateTime(row.server_ts)}</td><td><Link to={`/ticket/${row.ticket_series}/${row.ticket_number}`} aria-label={`Ver recibo ${row.folio}`}>{row.folio}</Link></td><td>{row.origin === 'WEB' ? 'Sucursal' : 'Cartera'}</td><td>{row.contract_number}</td><td className="client-name">{row.client_name}</td><td>{row.collector_name}</td><td>{row.installment_number === 0 ? 'Enganche' : row.installment_number ? `#${row.installment_number}` : 'Sin asignar'}</td><td>{row.notes || '—'}</td><td className="amount">{money(row.amount)}</td></tr>)}</tbody>
              </table></div>
              <div className="admin-pagination"><span className="muted">Página {pagination.page} de {pagination.total_pages}</span><div className="button-row"><button className="button secondary" disabled={pagination.page <= 1} onClick={() => setPage(p => p - 1)}>Anterior</button><button className="button secondary" disabled={pagination.page >= pagination.total_pages} onClick={() => setPage(p => p + 1)}>Siguiente</button></div></div>
            </>}
    </section>
  </>
}
