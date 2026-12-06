import { useEffect, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { api, errorMessage } from '../api/client'
import { readSession } from '../lib/session'

export default function Ticket() {
  const { series, number, paymentId } = useParams()
  const { state } = useLocation()
  const [letterUrl, setLetterUrl] = useState('')
  const [thermalUrl, setThermalUrl] = useState('')
  const [error, setError] = useState('')
  const [thermalError, setThermalError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  let legacy = ''
  try { legacy = decodeURIComponent(paymentId || '') } catch {}
  const legacyMatch = /^\/api\/v1\/tickets\/folio\/([A-Za-z0-9]+)\/(\d+)\/pdf$/.exec(legacy)
  const s = series || legacyMatch?.[1], n = number || legacyMatch?.[2]
  const valid = /^[A-Za-z0-9]+$/.test(s || '') && /^\d+$/.test(n || '')
  const isCollector = readSession()?.user?.role === 'COBRADOR'

  useEffect(() => {
    let active = true
    let objectUrl = ''
    setThermalUrl(''); setThermalError('')
    if (!valid || !isCollector) return () => {}
    api.get(`/api/v1/tickets/folio/${s}/${n}/pdf`, { responseType: 'blob' })
      .then(({ data }) => {
        if (!data.type?.includes('application/pdf')) throw new Error('Invalid PDF')
        if (active) {
          objectUrl = URL.createObjectURL(data)
          setThermalUrl(objectUrl)
        }
      })
      .catch(reason => {
        if (active) setThermalError(errorMessage(reason, 'No se pudo preparar el ticket del cobrador.'))
      })
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [s, n, valid, isCollector, attempt])

  useEffect(() => {
    let active = true
    let objectUrl = ''
    setLetterUrl(''); setError(''); setLoading(true)
    if (!valid) {
      setError('La referencia del recibo no es válida.')
      setLoading(false)
      return () => {}
    }
    api.get(`/api/v1/tickets/folio/${s}/${n}/letter.pdf`, { responseType: 'blob' })
      .then(({ data }) => {
        if (!data.type?.includes('application/pdf')) throw new Error('Invalid PDF')
        if (active) {
          objectUrl = URL.createObjectURL(data)
          setLetterUrl(objectUrl)
        }
      })
      .catch(reason => {
        if (active) setError(errorMessage(reason, 'No se pudo preparar el recibo tamaño carta.'))
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [s, n, valid, attempt])



  return <>
    <div className="page-heading heading-row"><div><p className="eyebrow">Comprobante de pago</p><h1>Recibo {valid ? `${s}-${n}` : ''}</h1><p>{isCollector ? 'Primero puedes descargar o imprimir el ticket térmico de 80 mm. El recibo tamaño carta está disponible más abajo.' : state?.payment_uuid ? state.origin === 'WEB' ? 'El pago quedó registrado como recibido en sucursal. Descarga o imprime el recibo tamaño carta.' : 'El pago quedó registrado. Descarga o imprime el recibo en hoja tamaño carta.' : 'Consulta o descarga el recibo del pago en hoja tamaño carta.'}</p></div><Link className="button secondary" to={state?.origin === 'WEB' ? '/cobranza-sucursal' : isCollector ? '/clientes' : '/abonos'}>Volver</Link></div>
    <p className="muted">El saldo y los vencimientos corresponden al momento en que se registró este pago. Al reimprimirlo se conserva ese estado.</p>
    {isCollector && valid && <section className="panel collector-ticket-panel"><h2>Ticket del cobrador · 80 mm</h2><p>Incluye abono recibido, siguiente vencimiento y saldo al registrar el pago, valor del contrato, cobrador, domicilio y contacto del Recinto.</p>{thermalError ? <><p className="error" role="alert">{thermalError}</p><button className="button" onClick={() => setAttempt(x => x + 1)}>Reintentar ticket</button></> : thermalUrl ? <><div className="button-row receipt-actions"><a className="button secondary" href={thermalUrl} download={`ticket-cobrador-${s}-${n}.pdf`}>Descargar ticket 80 mm</a><a className="button" href={thermalUrl} target="_blank" rel="noreferrer">Abrir para imprimir</a></div><iframe className="receipt-frame collector-ticket-frame" title={`Ticket del cobrador de 80 mm ${s}-${n}`} src={thermalUrl} /></> : <div className="empty-state" role="status">Preparando ticket del cobrador…</div>}</section>}
    {isCollector && valid && <h2>Recibo tamaño carta</h2>}
    {loading ? <div className="panel empty-state" role="status">Preparando recibo tamaño carta…</div> : error && !letterUrl ? <div className="panel empty-state"><p className="error" role="alert">{error}</p>{valid && <button className="button" onClick={() => setAttempt(x => x + 1)}>Reintentar</button>}</div> : <>
      <div className="button-row receipt-actions">
        <a className="button secondary" href={letterUrl} download={`recibo-carta-${s}-${n}.pdf`}>Descargar recibo carta</a>
        <a className="button" href={letterUrl} target="_blank" rel="noreferrer">Abrir para imprimir</a>
      </div>
      {letterUrl && <iframe className="receipt-frame" title={`Recibo tamaño carta ${s}-${n}`} src={letterUrl} />}

    </>}
  </>
}
