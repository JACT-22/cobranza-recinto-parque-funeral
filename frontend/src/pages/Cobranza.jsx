import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { listMyClients, findClientByUuid, listClientReceivables } from '../api/clients'
import { createPayment } from '../api/payments'
import { errorMessage } from '../api/client'
import { money, parseAmount } from '../lib/money'
import { readSession } from '../lib/session'
import { isAdminRole } from '../lib/roles.mjs'
import { isDefinitivePaymentRejection } from '../lib/paymentRejection.mjs'

const dateOnly = value => {
  const [y, m, d] = String(value || '').slice(0, 10).split('-').map(Number)
  return y && m && d ? new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d))) : '—'
}

export default function Cobranza() {
  const { clientId } = useParams(), navigate = useNavigate(), location = useLocation()
  const branchCollection = isAdminRole(readSession()?.user?.role) && location.state?.source === 'sucursal'
  const backTo = branchCollection ? '/cobranza-sucursal' : '/clientes'
  const [client, setClient] = useState(null), [receivables, setReceivables] = useState([])
  const [loading, setLoading] = useState(true), [loadError, setLoadError] = useState(''), [attempt, setAttempt] = useState(0)
  const [amount, setAmount] = useState(''), [notes, setNotes] = useState(''), [receivableId, setReceivableId] = useState('')
  const [error, setError] = useState(''), [pending, setPending] = useState(null), [confirming, setConfirming] = useState(false), [sending, setSending] = useState(false)
  const [paymentRejected, setPaymentRejected] = useState(false)
  const busy = useRef(false)
  const operationKey = `pending-payment:${readSession()?.user?.uuid || 'user'}:${clientId}`

  useEffect(() => {
    let active = true
    setLoading(true); setLoadError(''); setClient(null); setReceivables([]); setError(''); setConfirming(false); setPaymentRejected(false)
    let saved = null
    try { saved = JSON.parse(localStorage.getItem(operationKey) || 'null'); setPending(saved); setAmount(saved?.amount || ''); setNotes(saved?.notes || ''); setReceivableId(saved?.receivable_id ? String(saved.receivable_id) : '') }
    catch { setLoadError('No se pudo leer la operación pendiente de este navegador.') }
    listMyClients().then(async rows => {
      if (!active) return
      const found = findClientByUuid(rows, clientId)
      setClient(found)
      if (found) {
        const items = await listClientReceivables(clientId)
        if (active) setReceivables(items)
      }
    }).catch(e => { if (active) setLoadError(errorMessage(e, 'No se pudo cargar el cliente o sus cuotas.')) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [clientId, attempt, operationKey])

  const selectedReceivable = receivables.find(row => Number(row.id) === Number(receivableId))
  function review(event) {
    event.preventDefault(); setError(''); setPaymentRejected(false)
    try {
      parseAmount(amount)
      if (receivables.length && !selectedReceivable) throw new Error('Selecciona la cuota a la que se aplicará el abono.')
      if (selectedReceivable && parseAmount(amount) > Number(selectedReceivable.balance)) throw new Error('El importe supera el saldo de la cuota. Selecciona un importe menor o igual al saldo pendiente.')
      setConfirming(true)
    } catch (e) { setError(e.message) }
  }
  async function save() {
    if (busy.current) return
    busy.current = true; setSending(true); setError(''); setPaymentRejected(false)
    try {
      const operation = pending || { amount: String(parseAmount(amount)), notes: notes.trim(), receivable_id: selectedReceivable ? Number(selectedReceivable.id) : null, idempotencyKey: crypto.randomUUID() }
      localStorage.setItem(operationKey, JSON.stringify(operation)); setPending(operation)
      const result = await createPayment({ client_uuid: clientId, ...operation })
      const match = /^([A-Za-z0-9]+)-(\d+)$/.exec(result.ticket_folio || '')
      if (!match) throw new Error('El pago fue recibido, pero no se obtuvo un folio válido. Consulta al administrador antes de registrar otro.')
      localStorage.removeItem(operationKey); setPending(null)
      navigate(`/ticket/${match[1]}/${match[2]}`, { replace: true, state: result })
    } catch (e) {
      if (isDefinitivePaymentRejection(e)) {
        localStorage.removeItem(operationKey); setPending(null); setConfirming(false); setPaymentRejected(true)
        setError(`${errorMessage(e, 'El pago fue rechazado.')} No se registró este abono. Puedes corregirlo o actualizar el cliente y sus cuotas.`)
      } else setError(`${errorMessage(e, 'No se pudo confirmar el resultado.')} La operación queda guardada en este navegador. Si el servidor ya registró el pago, al recuperar el resultado se conservará el mismo folio.`)
    }
    finally { busy.current = false; setSending(false) }
  }

  if (loading) return <div className="panel empty-state" role="status">Cargando cliente…</div>
  if (loadError) return <div className="panel empty-state"><p className="error" role="alert">{loadError}</p><button className="button" onClick={() => setAttempt(x => x + 1)}>Reintentar</button></div>
  if (!client) return <div className="panel empty-state"><h1>Cliente no disponible</h1><p>No se encontró en tu cartera asignada.</p><Link className="button" to="/clientes">Volver a clientes</Link></div>

  return <>
    <Link className="back-link" to={backTo}>← {branchCollection ? 'Volver a cobranza en sucursal' : 'Volver a clientes'}</Link>
    <div className="page-heading"><p className="eyebrow">{branchCollection ? 'Atención en oficina' : 'Registro de abono'}</p><h1>{branchCollection ? 'Cobro en sucursal' : 'Cobranza'}</h1><p>Revisa el cliente, la cuota y el importe antes de confirmar.</p></div>
    <div className="payment-grid">
      <aside className="panel client-summary"><p className="eyebrow">Cliente</p><h2>{client.name}</h2><dl><dt>Contrato</dt><dd>{client.contract_number}</dd>{branchCollection && <><dt>Cobrador asignado</dt><dd>{client.collector_name || 'Sin asignar'}</dd></>}<dt>Teléfono</dt><dd>{client.phone || 'Sin teléfono'}</dd><dt>Saldo de referencia</dt><dd className="balance">{money(client.current_balance)}</dd></dl></aside>
      <section className="panel"><h2>Datos del pago</h2>{branchCollection && <div className="notice" role="status">Pago recibido en sucursal. Se registrará en efectivo a nombre del administrador y quedará identificado como cobro de oficina.</div>}{pending && <div className="notice" role="status">Hay un pago pendiente de confirmación. Se conserva el mismo importe, cuota y referencia para evitar duplicados.</div>}
        <form className="form-grid" onSubmit={review}>
          {receivables.length > 0 && <><label htmlFor="receivable">Aplicar a la cuota</label><select id="receivable" required value={receivableId} onChange={e => { setReceivableId(e.target.value); setConfirming(false) }} disabled={sending || !!pending}><option value="">Selecciona una cuota pendiente</option>{receivables.map(row => <option value={row.id} key={row.id}>#{row.installment_number || 'E'} · {row.concept} · vence {dateOnly(row.due_date)} · saldo {money(row.balance)}</option>)}</select>{selectedReceivable && <small>Saldo pendiente seleccionado: {money(selectedReceivable.balance)}. El abono no puede superarlo.</small>}</>}
          <label htmlFor="amount">Monto del abono (MXN)</label><input id="amount" inputMode="decimal" placeholder="0.00" autoComplete="off" required value={amount} onChange={e => { setAmount(e.target.value); setConfirming(false) }} disabled={sending || !!pending} aria-describedby="amount-help"/><small id="amount-help">Sin separadores de miles. Ejemplo: 1250.50</small>
          <label htmlFor="notes">Notas <span className="muted">(opcional)</span></label><textarea id="notes" rows="3" maxLength={255} value={notes} onChange={e => setNotes(e.target.value)} disabled={sending || !!pending}/>
          <p className="muted">Este recibo registra el pago en efectivo. No se envía mensaje por WhatsApp.</p>{error && <div className="error" role="alert"><p>{error}</p>{paymentRejected && <button type="button" className="button secondary" disabled={sending} onClick={() => setAttempt(value => value + 1)}>Actualizar cliente y cuotas</button>}</div>}
          {(confirming || pending) ? <div className="confirmation"><p>Registrar <strong>{money(pending?.amount || parseAmount(amount))}</strong> a nombre de <strong>{client.name}</strong>{selectedReceivable && <> para la cuota <strong>#{selectedReceivable.installment_number || 'Enganche'}</strong></>}. El recibo se podrá descargar después del registro.</p><div className="button-row"><button type="button" className="button" disabled={sending} onClick={save}>{sending ? 'Guardando…' : pending ? 'Recuperar resultado' : 'Confirmar pago'}</button>{!pending && <button type="button" className="button secondary" disabled={sending} onClick={() => setConfirming(false)}>Editar pago</button>}</div></div> : <button className="button" type="submit">Revisar pago</button>}
        </form>
      </section>
    </div>
  </>
}
