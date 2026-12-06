import { useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '../api/client'
import { isSuperadminRole } from '../lib/roles.mjs'
import { resetPayload } from '../lib/expedienteReset.mjs'

export default function ExpedienteSuperadmin({ role, contract, disabled = false, onBusyChange, onChanged, onContinue }) {
  const [selection, setSelection] = useState({ holder: false, promoter: false, location: false })
  const [reason, setReason] = useState(''), [confirmation, setConfirmation] = useState('')
  const [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false)
  const [error, setError] = useState(''), [history, setHistory] = useState([]), [historyError, setHistoryError] = useState('')
  const [historyAttempt, setHistoryAttempt] = useState(0)
  const [expanded, setExpanded] = useState(false), [completion, setCompletion] = useState(null)
  const inFlight = useRef(false), alive = useRef(true)
  const allowed = isSuperadminRole(role)
  const uuid = contract?.contract_uuid
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    setExpanded(false); setCompletion(null); setSelection({ holder: false, promoter: false, location: false })
    setReason(''); setConfirmation(''); setError('')
  }, [uuid])
  useEffect(() => {
    let active = true
    setHistory([]); setHistoryError(''); setConfirming(false)
    if (allowed && uuid) api.get(`/api/v1/admin/contracts/${uuid}/revisions`)
      .then(({ data }) => { if (active) setHistory(Array.isArray(data?.rows) ? data.rows : []) })
      .catch(e => { if (active) setHistoryError(errorMessage(e, 'No se pudieron consultar las revisiones anteriores.')) })
    return () => { active = false }
  }, [allowed, uuid, contract?.document_sha256, historyAttempt])
  if (!allowed || !uuid) return null

  const dependentHolder = (contract.signature_status === 'firmado' || contract.has_holder_signature) && (selection.promoter || selection.location)
  const available = { holder: Boolean(contract.has_holder_signature || contract.signature_status === 'firmado'),
    promoter: contract.has_promoter_signature !== false, location: contract.latitude != null && contract.longitude != null }
  const hasDataToCorrect = Object.values(available).some(Boolean)
  const selected = (key, checked) => { if (!available[key]) return; setSelection(current => ({ ...current, [key]: checked })); setConfirming(false); setError('') }
  function review(event) {
    event.preventDefault()
    if (disabled || inFlight.current) return
    try { resetPayload(contract, selection, reason, confirmation); setError(''); setConfirming(true) }
    catch (e) { setError(e.message); setConfirming(false) }
  }
  async function applyReset() {
    if (!allowed || disabled || !confirming || inFlight.current) return
    let payload
    try { payload = resetPayload(contract, selection, reason, confirmation) } catch (e) { setError(e.message); return }
    inFlight.current = true; setBusy(true); onBusyChange?.(true); setError('')
    let completed = false
    try {
      await api.post(`/api/v1/admin/contracts/${uuid}/reset`, payload, { timeout: 120000 })
      completed = true
      if (!alive.current) return
      setCompletion({ contractNumber: contract.contract_number, removed: [payload.reset_holder_signature ? 'Firma del titular' : '',
        payload.reset_promoter_signature ? 'Firma del promotor' : '', payload.reset_location ? 'Pin del domicilio' : ''].filter(Boolean) })
      setExpanded(false)
      setSelection({ holder: false, promoter: false, location: false }); setReason(''); setConfirmation(''); setConfirming(false)
      await onChanged(contract.client_uuid)
      if (!alive.current) return
      setHistoryAttempt(value => value + 1)
    } catch (e) {
      if (!alive.current) return
      setConfirming(false)
      if (!completed) await onChanged(contract.client_uuid).catch(() => {})
      if (alive.current) setError(completed
        ? 'El cambio fue guardado. Actualiza el expediente para continuar con sus datos actuales.'
        : errorMessage(e, 'No se pudo confirmar el cambio. Actualiza el expediente antes de intentarlo de nuevo.'))
    } finally { inFlight.current = false; if (alive.current) { setBusy(false); onBusyChange?.(false) } }
  }
  async function downloadRevision(revision) {
    if (!allowed || busy || disabled || inFlight.current) return
    inFlight.current = true; setBusy(true); onBusyChange?.(true); setError('')
    try {
      const { data } = await api.get(`/api/v1/admin/contracts/${uuid}/revisions/${encodeURIComponent(revision.uuid)}/pdf`, { responseType: 'blob', timeout: 120000 })
      if (!alive.current) return
      if (!data.type?.includes('application/pdf')) throw new Error('Invalid PDF')
      const url = URL.createObjectURL(data), link = document.createElement('a')
      link.href = url; link.download = `expediente-anterior-${String(contract.contract_number).replace(/[^a-z0-9_-]/gi, '_')}-${revision.uuid}.pdf`; link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (e) { if (alive.current) setError(errorMessage(e, 'No se pudo descargar el PDF de esta revisión.')) }
    finally { inFlight.current = false; if (alive.current) { setBusy(false); onBusyChange?.(false) } }
  }
  return <section className="expediente-superadmin"><h3>Correcciones del expediente · Superadministrador</h3>
    {completion && <div className="expediente-correction-success" role="status"><strong>Corrección guardada · {completion.contractNumber}</strong><p>Se restablecieron: {completion.removed.join(', ')}. El expediente anterior quedó conservado en el historial.</p><p>El siguiente paso es completar los datos pendientes como administrador, revisar el PDF actualizado y recabar la firma del titular. No necesitas volver a restablecerlos.</p>{onContinue && <button type="button" className="button" disabled={disabled || busy} onClick={onContinue}>Continuar con la captura</button>}</div>}
    {!expanded && <div className="button-row"><button type="button" className="button secondary small" disabled={disabled || busy || !hasDataToCorrect} onClick={() => { setExpanded(true); setError(''); setConfirming(false) }}>{completion ? 'Hacer otra corrección' : 'Corregir firmas o ubicación'}</button>{!hasDataToCorrect && <span className="muted">Los datos ya están pendientes de captura.</span>}</div>}
    {expanded && <><p>Retira únicamente los datos que necesitan capturarse otra vez. Se conservará una revisión anterior del expediente con el motivo de la corrección.</p>
    <form onSubmit={review} className="signature-form"><fieldset disabled={disabled || busy}><legend>Datos a retirar del contrato {contract.contract_number}</legend>
      <label className="signature-consent"><input type="checkbox" checked={selection.holder || Boolean(dependentHolder)} disabled={Boolean(dependentHolder) || !available.holder} onChange={e => selected('holder', e.target.checked)} />Firma del titular{!available.holder && ' · pendiente de captura'}</label>
      <label className="signature-consent"><input type="checkbox" checked={selection.promoter} disabled={!available.promoter} onChange={e => selected('promoter', e.target.checked)} />Firma del promotor{!available.promoter && ' · pendiente de captura'}</label>
      <label className="signature-consent"><input type="checkbox" checked={selection.location} disabled={!available.location} onChange={e => selected('location', e.target.checked)} />Pin del domicilio{!available.location && ' · pendiente de captura'}</label>
      {dependentHolder && <p className="notice">También se retirará la firma del titular. Será necesario revisar el expediente actualizado y recabar su aceptación otra vez.</p>}
      <label>Motivo de la corrección<textarea minLength="10" maxLength="1000" required value={reason} onChange={e => { setReason(e.target.value); setConfirming(false) }} /></label>
      <label>Escribe el número de contrato: {contract.contract_number}<input autoComplete="off" required value={confirmation} onChange={e => { setConfirmation(e.target.value); setConfirming(false) }} /></label>
      <button className="button secondary" type="submit">Revisar corrección</button>
      <button className="button secondary" type="button" onClick={() => { setExpanded(false); setConfirming(false); setError('') }}>Cerrar corrección</button>
    </fieldset></form>
    {confirming && <div className="notice" role="alert"><strong>Confirma la corrección del contrato {contract.contract_number}</strong><p>Se retirarán: {[selection.holder || dependentHolder ? 'firma del titular' : '', selection.promoter ? 'firma del promotor' : '', selection.location ? 'pin del domicilio' : ''].filter(Boolean).join(', ')}.</p><p>Motivo: {reason.trim()}</p><div className="button-row"><button type="button" className="button danger" disabled={disabled || busy} onClick={applyReset}>{busy ? 'Guardando corrección…' : 'Confirmar y retirar datos seleccionados'}</button><button type="button" className="button secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancelar</button></div></div>}
    </>}
    {error && <p role="alert" className="error-inline">{error}</p>}
    <details className="expediente-history"><summary>Revisiones anteriores ({history.length})</summary>{historyError ? <p role="alert" className="error-inline">{historyError} <button type="button" className="button secondary small" onClick={() => setHistoryAttempt(value => value + 1)}>Reintentar</button></p>
      : history.length ? <ul className="client-document-list">{history.map(revision => <li key={revision.uuid}><span>{revision.created_at ? new Date(revision.created_at).toLocaleString('es-MX') : 'Revisión anterior'} · {revision.actor?.name || 'Superadministrador'}<br />{revision.reason}</span><button type="button" className="button secondary small" disabled={disabled || busy} onClick={() => downloadRevision(revision)}>Descargar PDF anterior</button></li>)}</ul> : <p className="muted">No hay revisiones anteriores registradas.</p>}</details>
  </section>
}
