import { useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '../api/client'
import { isAdminRole } from '../lib/roles.mjs'
import SignaturePad from './SignaturePad.jsx'

export default function ExpedientePromoterSignature({ role, contract, disabled = false, blockedReason, onBusyChange, onChanged }) {
  const [drawing, setDrawing] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [capturedName, setCapturedName] = useState('')
  const inFlight = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { setCapturedName(''); setDrawing(''); setError('') }, [contract?.contract_uuid])
  const storedName = String(contract?.sales_promoter || '').trim()
  const signerName = storedName || capturedName.trim()
  const allowed = isAdminRole(role) && contract?.contract_uuid && contract.has_promoter_signature === false
    && !contract.has_holder_signature && contract.signature_status !== 'firmado'
  if (!allowed) return null
  async function save(event) {
    event.preventDefault()
    if (!allowed || disabled || inFlight.current) return
    if (!drawing) return setError('Captura la firma del promotor antes de continuar.')
    if (signerName.length < 2 || signerName.length > 140) return setError('Captura el nombre completo del promotor, entre 2 y 140 caracteres.')
    if (!/^[a-f0-9]{64}$/.test(contract.document_sha256 || '')) return setError('Actualiza el expediente para consultar su versión actual.')
    inFlight.current = true; setBusy(true); onBusyChange?.(true); setError('')
    try {
      await api.post(`/api/v1/admin/contracts/${contract.contract_uuid}/promoter-signature`, {
        signer_name: signerName, signature_data: drawing, expected_document_sha256: contract.document_sha256,
      }, { timeout: 120000 })
      if (!alive.current) return
      await onChanged(contract.client_uuid)
      if (alive.current) setDrawing('')
    } catch (e) {
      if (!alive.current) return
      await onChanged(contract.client_uuid, { preserveDrawing: true }).catch(() => {})
      if (alive.current) setError(e.response?.data?.error?.code === 'EXPEDIENTE_CHANGED'
        ? 'El expediente cambió. Tu trazo se conserva; revisa los datos actualizados y vuelve a guardar la firma del promotor.'
        : errorMessage(e, 'No se pudo confirmar la firma del promotor. Tu trazo se conserva; puedes volver a intentarlo.'))
    } finally { inFlight.current = false; if (alive.current) { setBusy(false); onBusyChange?.(false) } }
  }
  return <section id="expediente-promotor" className="promoter-signature-box"><h3>Firma del promotor pendiente</h3><p>Recaba primero la firma de {storedName || 'la persona promotora'}. Después abre el PDF actualizado para que el titular lo revise y firme.</p>
    <form onSubmit={save} className="signature-form"><label>Nombre del promotor<input required minLength="2" maxLength="140" readOnly={Boolean(storedName)} disabled={busy || disabled} value={storedName || capturedName} onChange={event => { if (!storedName) setCapturedName(event.target.value) }} /></label>{!busy && !disabled ? <SignaturePad title="Firma digital del promotor" value={drawing} onChange={value => { setDrawing(value); setError('') }} /> : <p className="notice" role="status">{busy ? 'Guardando la firma del promotor…' : blockedReason || 'Espera a que termine la operación actual antes de capturar la firma.'}</p>}{error && <p role="alert" className="error-inline">{error}</p>}<div className="button-row"><button type="button" className="button secondary" disabled={busy || disabled} onClick={() => { setDrawing(''); setError('') }}>Limpiar firma del promotor</button><button className="button" disabled={busy || disabled || !drawing || signerName.length < 2 || signerName.length > 140}>{busy ? 'Guardando firma…' : 'Guardar firma del promotor'}</button></div></form>
  </section>
}
