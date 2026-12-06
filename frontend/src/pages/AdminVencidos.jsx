import { useEffect, useState } from 'react'
import { api, errorMessage } from '../api/client'
import { money } from '../lib/money'

const dateOnly = value => {
  const ymd = String(value || '').slice(0, 10)
  const [year, month, day] = ymd.split('-').map(Number)
  if (!year || !month || !day) return '—'
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)))
}

export default function AdminVencidos() {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    api.get('/api/v1/admin/receivables/overdue')
      .then(({ data }) => { if (active) setData(data) })
      .catch(e => { if (active) setError(errorMessage(e, 'No se pudieron cargar las cuentas vencidas.')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [attempt])

  const rows = data?.rows || []
  return <>
    <div className="page-heading heading-row">
      <div><p className="eyebrow">Administración</p><h1>Abonos vencidos</h1><p>Cuentas por cobrar con saldo pendiente y fecha de vencimiento pasada.</p></div>
      <button className="button secondary" disabled={loading} onClick={() => setAttempt(x => x + 1)}>Actualizar</button>
    </div>
    <div className="notice">Los abonos aplicados a una cuota actualizan su saldo pendiente y pueden liquidarla.</div>
    <div className="admin-summary"><div className="panel admin-stat"><span className="muted">Cuentas vencidas</span><strong>{loading ? '—' : data?.summary?.count ?? 0}</strong></div><div className="panel admin-stat"><span className="muted">Saldo vencido</span><strong>{loading ? '—' : money(data?.summary?.total_balance)}</strong></div></div>
    <section className="panel">
      {error ? <div className="empty-state"><div role="alert" className="error">{error}</div><button className="button secondary" onClick={() => setAttempt(x => x + 1)}>Reintentar</button></div>
        : loading ? <div className="empty-state" role="status">Cargando cuentas vencidas…</div>
          : rows.length === 0 ? <div className="empty-state"><h2>No hay cuentas vencidas registradas</h2><p>No hay cuentas vencidas con saldo pendiente en la base de Recinto.</p></div>
            : <div className="table-scroll"><table><thead><tr><th>Vencimiento</th><th>Días vencidos</th><th>Contrato</th><th>Cliente</th><th>Concepto</th><th>Cobrador</th><th className="amount">Saldo</th></tr></thead>
              <tbody>{rows.map(row => <tr key={row.id}><td>{dateOnly(row.due_date)}</td><td>{row.days_past_due}</td><td>{row.contract_number}</td><td className="client-name">{row.client_name}</td><td>{row.product_name || row.concept}</td><td>{row.collector_name}</td><td className="amount">{money(row.balance)}</td></tr>)}</tbody>
            </table></div>}
    </section>
  </>
}
