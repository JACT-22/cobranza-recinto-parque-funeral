import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { listMyClients } from '../api/clients'
import { api, errorMessage } from '../api/client'
import { money } from '../lib/money'

const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const dateTime = value => new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Chihuahua',
}).format(new Date(value))

export default function AdminCobranzaSucursal() {
  const [clients, setClients] = useState([])
  const [payments, setPayments] = useState([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true); setError('')
    Promise.all([
      listMyClients(),
      api.get('/api/v1/admin/branch-payments', { params: { limit: 10 } }).then(({ data }) => data),
    ]).then(([clientRows, paymentRows]) => {
      if (!Array.isArray(clientRows) || !Array.isArray(paymentRows)) throw new Error('Respuesta no válida del servidor.')
      if (active) { setClients(clientRows); setPayments(paymentRows) }
    }).catch(reason => {
      if (active) setError(errorMessage(reason, 'No se pudo cargar la cobranza de sucursal.'))
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [attempt])

  const filtered = useMemo(() => {
    const q = normalize(query.trim())
    return clients.filter(client => [client.name, client.contract_number, client.phone, client.collector_name]
      .some(value => normalize(value).includes(q)))
  }, [clients, query])
  const portfolioBalance = clients.reduce((sum, client) => sum + Number(client.current_balance || 0), 0)

  return <>
    <div className="page-heading heading-row">
      <div><p className="eyebrow">Administración · Atención en oficina</p><h1>Cobranza en sucursal</h1><p>Busca al cliente que acudió a pagar, elige su cuota y registra el abono recibido en oficina.</p></div>
      <button className="button secondary" disabled={loading} onClick={() => setAttempt(value => value + 1)}>Actualizar</button>
    </div>
    <div className="notice">Los pagos registrados desde este módulo quedarán identificados como recibidos en sucursal. El comprobante disponible es tamaño carta; WhatsApp permanece desactivado.</div>
    <div className="admin-summary">
      <div className="panel admin-stat"><span className="muted">Clientes en cartera</span><strong>{loading ? '—' : clients.length}</strong></div>
      <div className="panel admin-stat"><span className="muted">Saldo pendiente total</span><strong>{loading ? '—' : money(portfolioBalance)}</strong></div>
    </div>
    <section className="panel admin-list-panel">
      <div className="page-heading"><h2>Buscar cliente</h2><p>Confirma el contrato y el cobrador asignado antes de registrar el pago.</p></div>
      <div className="admin-client-search"><label className="search-field" htmlFor="branch-search">Cliente o contrato<input id="branch-search" type="search" placeholder="Nombre, número de contrato o teléfono" value={query} onChange={event => setQuery(event.target.value)} /></label><span className="muted" role="status">{loading ? 'Cargando…' : `${filtered.length} de ${clients.length} clientes`}</span></div>
      {error ? <div className="empty-state"><p className="error" role="alert">{error}</p><button className="button secondary" onClick={() => setAttempt(value => value + 1)}>Reintentar</button></div>
        : loading ? <div className="empty-state" role="status">Cargando clientes y pagos recientes…</div>
          : filtered.length === 0 ? <div className="empty-state"><h3>{clients.length ? 'No encontramos coincidencias' : 'No hay clientes registrados'}</h3><p>{clients.length ? 'Prueba con otro nombre, contrato o teléfono.' : 'Primero registra al cliente y su contrato en gestión de clientes.'}</p>{!clients.length && <Link className="button secondary" to="/gestion-clientes">Ir a gestión de clientes</Link>}</div>
            : <div className="table-scroll"><table className="collection-table" aria-label="Clientes para cobranza en sucursal"><colgroup><col className="collection-contract"/><col className="collection-name"/><col/><col className="collection-balance"/><col className="collection-actions"/></colgroup><thead><tr><th>Contrato</th><th>Cliente</th><th>Cobrador asignado</th><th>Saldo pendiente</th><th><span className="sr-only">Acción</span></th></tr></thead><tbody>
              {filtered.map(client => <tr key={client.uuid}><td data-label="Contrato">{client.contract_number}</td><td className="client-name" data-label="Cliente">{client.name}</td><td data-label="Cobrador asignado">{client.collector_name || 'Sin asignar'}</td><td className="amount" data-label="Saldo pendiente">{money(client.current_balance)}</td><td className="collection-action">{Number(client.current_balance) > 0 ? <Link className="button small" to={`/cobranza/${client.uuid}`} state={{ source: 'sucursal' }}>Registrar abono</Link> : <span className="muted">Sin saldo pendiente</span>}</td></tr>)}
            </tbody></table></div>}
    </section>
    <section className="panel admin-list-panel">
      <div className="page-heading"><h2>Abonos recibidos en sucursal</h2><p>Últimos 10 pagos registrados desde la sesión de administración.</p></div>
      {loading ? <div className="empty-state" role="status">Cargando pagos recientes…</div> : payments.length === 0 ? <div className="empty-state"><p>Aún no hay abonos registrados desde sucursal.</p></div> : <div className="table-scroll"><table><thead><tr><th>Fecha</th><th>Folio</th><th>Contrato</th><th>Cliente</th><th>Cobrador asignado</th><th>Recibió en oficina</th><th>Cuota</th><th className="amount">Importe</th></tr></thead><tbody>
        {payments.map(payment => <tr key={payment.uuid}><td>{dateTime(payment.server_ts)}</td><td><Link to={`/ticket/${payment.ticket_series}/${payment.ticket_number}`} state={{ origin: 'WEB' }} aria-label={`Ver recibo ${payment.folio}`}>{payment.folio}</Link></td><td>{payment.contract_number}</td><td className="client-name">{payment.client_name}</td><td>{payment.assigned_collector_name || 'Sin asignar'}</td><td>{payment.received_by}</td><td>{payment.installment_number === 0 ? 'Enganche' : payment.installment_number ? `#${payment.installment_number}` : payment.concept || 'Sin asignar'}</td><td className="amount">{money(payment.amount)}</td></tr>)}
      </tbody></table></div>}
    </section>
  </>
}
