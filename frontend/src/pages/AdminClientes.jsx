import { useEffect, useMemo, useRef, useState } from 'react'
import { api, errorMessage } from '../api/client'
import { money } from '../lib/money'
import EditableClientMap from '../components/EditableClientMap.jsx'
import SignaturePad from '../components/SignaturePad.jsx'
import { clientLocationPath, clientLocationPoint } from '../lib/clientLocation.mjs'
import { readSession } from '../lib/session'
import ExpedienteSuperadmin from '../components/ExpedienteSuperadmin.jsx'
import ExpedientePromoterSignature from '../components/ExpedientePromoterSignature.jsx'

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const dateOnly = value => {
  const [y, m, d] = String(value || '').slice(0, 10).split('-').map(Number)
  return y && m && d ? new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d))) : '—'
}
const createdContractMessage = (contract, locationSaved) => {
  const heading = `Expediente creado${locationSaved ? ' y ubicación guardada' : ''}.`
  if (contract.payment_frequency === 'cash') return `${heading} Pago de contado pendiente: ${money(contract.total_amount)}.`
  const downPayment = (Math.round(Number(contract.total_amount) * 100) - Math.round(Number(contract.financed_amount) * 100)) / 100
  const installments = `${contract.installment_count} ${contract.payment_frequency === 'biweekly' ? 'quincenas' : 'mensualidades'} de aproximadamente ${money(contract.payment_amount)}`
  return `${heading} Por cobrar: ${downPayment > 0 ? `enganche de ${money(downPayment)} y ` : ''}${installments}.`
}
const contractEnd = (startDate, count, frequency) => {
  if (!startDate) return '—'
  if (frequency === 'cash') return dateOnly(startDate)
  if (!count) return '—'
  const [year, month] = startDate.split('-').map(Number)
  if (frequency === 'monthly') return dateOnly(new Date(Date.UTC(year, month - 1 + Number(count), 0)).toISOString())
  const dates = []
  let offset = 0
  while (dates.length < count && offset < 241) {
    const current = new Date(Date.UTC(year, month - 1 + offset, 1))
    const endDay = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 0)).getUTCDate()
    for (const day of [15, endDay]) {
      const date = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), day))
      const value = date.toISOString().slice(0, 10)
      if (value >= startDate && dates.at(-1) !== value) dates.push(value)
      if (dates.length === count) break
    }
    offset++
  }
  return dates.length ? dateOnly(dates.at(-1)) : '—'
}
const getBrowserLocation = () => new Promise((resolve, reject) => {
  if (!navigator.geolocation) return reject(new Error('Este navegador no ofrece geolocalización.'))
  navigator.geolocation.getCurrentPosition(({ coords }) => resolve({
    latitude: coords.latitude, longitude: coords.longitude, accuracy_m: coords.accuracy, captured_at: new Date().toISOString(), source: 'gps'
  }), error => {
    const messages = { 1: 'No se concedió permiso para acceder a la ubicación.', 2: 'No se pudo determinar la ubicación.', 3: 'La solicitud de ubicación tardó demasiado.' }
    reject(new Error(messages[error.code] || 'No se pudo obtener la ubicación.'))
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
})
const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const cityCenters = [
  { terms: ['jimen', 'ciudad jimen'], center: [27.13, -104.90667] },
  { terms: ['chihuahua'], center: [28.6353, -106.0889] },
  { terms: ['parral', 'hidalgo del parral'], center: [26.93, -105.666] },
  { terms: ['delicias'], center: [28.19, -105.47] },
  { terms: ['camargo'], center: [27.69, -105.17] },
  { terms: ['juarez', 'ciudad juarez'], center: [31.69, -106.42] },
  { terms: ['cuauhtemoc'], center: [28.405, -106.866] },
]
const centerForCity = city => cityCenters.find(item => item.terms.some(term => normalize(city).includes(term)))?.center || [23.6345, -102.5528]
const documentSlots = [
  { key: 'ine_front', kind: 'ine', side: 'front', label: 'INE · frente' },
  { key: 'ine_back', kind: 'ine', side: 'back', label: 'INE · reverso' },
  { key: 'proof_of_address', kind: 'proof_of_address', side: 'single', label: 'Comprobante de domicilio' },
]
const storedDocument = (documents, slot) => documents.find(file => file.document_type === slot.kind && file.document_side === slot.side)
const documentsComplete = documents => documentSlots.every(slot => storedDocument(documents, slot))
const pdfProgressText = transfer => {
  const mb = bytes => `${(Number(bytes || 0) / 1048576).toFixed(1)} MB`
  if (transfer.error) return `No se pudo completar el PDF${transfer.loaded ? ` después de recibir ${mb(transfer.loaded)}` : ''}. Vuelve a intentarlo.`
  if (!transfer.busy) return `PDF listo · ${mb(transfer.loaded)}.`
  if (!transfer.loaded) return 'Preparando el expediente PDF. Puede tardar unos segundos…'
  if (transfer.total) return `Recibiendo PDF · ${Math.min(100, Math.floor(transfer.loaded / transfer.total * 100))}% · ${mb(transfer.loaded)} de ${mb(transfer.total)}.`
  return `Recibiendo PDF · ${mb(transfer.loaded)} recibidos…`
}
function PdfTransferStatus({ transfer }) {
  if (!transfer) return null
  return <div role="status" aria-live="polite"><p className="muted">{pdfProgressText(transfer)}</p>{transfer.busy && <progress aria-label="Progreso de descarga del expediente PDF" max={transfer.total || 1} value={transfer.total ? Math.min(transfer.loaded, transfer.total) : undefined} />}{transfer.downloadUrl && <a className="button secondary small" href={transfer.downloadUrl} download={transfer.fileName}>Guardar PDF</a>}</div>
}
const initial = () => ({ name: '', contract_number: '', phone: '', email: '', identification_type: 'INE', identification_number: '', address: '', neighborhood: '', city: '', state: 'Chihuahua', postal_code: '', beneficiary_name: '', beneficiary_relationship: '', beneficiary_phone: '', lot_type: '', lot_code: '', sales_promoter: '', observations: '', collector_uuid: '', product_id: '', start_date: today(), down_payment: '0', payment_frequency: 'monthly', installment_count: '12' })

export default function AdminClientes() {
  const [clients, setClients] = useState([])
  const [products, setProducts] = useState([])
  const [collectors, setCollectors] = useState([])
  const [form, setForm] = useState(initial)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [clientLocation, setClientLocation] = useState(null)
  const [locating, setLocating] = useState(false)
  const [locationError, setLocationError] = useState('')
  const [mapVisible, setMapVisible] = useState(false)
  const [clientSearch, setClientSearch] = useState('')
  const [clientDocuments, setClientDocuments] = useState(null)
  const [createdContract, setCreatedContract] = useState(null)
  const [signatureData, setSignatureData] = useState('')
  const [signatureReset, setSignatureReset] = useState(0)
  const [signatureError, setSignatureError] = useState('')
  const [acceptedTerms, setAcceptedTerms] = useState(false)
  const [acceptedPrivacyNotice, setAcceptedPrivacyNotice] = useState(false)
  const [formStep, setFormStep] = useState(1)
  const [clientFiles, setClientFiles] = useState({ ine_front: null, ine_back: null, proof_of_address: null })
  const [promoterSignatureData, setPromoterSignatureData] = useState('')
  const [promoterSignatureReset, setPromoterSignatureReset] = useState(0)
  const [uploadingDocuments, setUploadingDocuments] = useState(false)
  const [signing, setSigning] = useState(false)
  const [resumingClient, setResumingClient] = useState('')
  const [fileInputReset, setFileInputReset] = useState(0)
  const [pdfTransfers, setPdfTransfers] = useState({})
  const [expedienteLocation, setExpedienteLocation] = useState(null)
  const [expedienteLocationDirty, setExpedienteLocationDirty] = useState(false)
  const [savingLocation, setSavingLocation] = useState(false)
  const [expedienteLocationError, setExpedienteLocationError] = useState('')
  const [expedienteMapVisible, setExpedienteMapVisible] = useState(false)
  const [correctingExpediente, setCorrectingExpediente] = useState(false)
  const [expedienteRefreshRequired, setExpedienteRefreshRequired] = useState(false)
  const openedClient = useRef(null)
  openedClient.current = createdContract?.client_uuid
  const actorRole = readSession()?.user?.role
  const locationSaveInFlight = useRef(false)
  const pdfInFlight = useRef(new Set())
  const pdfObjectUrls = useRef(new Map())
  useEffect(() => () => {
    for (const url of pdfObjectUrls.current.values()) URL.revokeObjectURL(url)
    pdfObjectUrls.current.clear()
  }, [])
  const expedienteSigned = createdContract?.signature_status === 'firmado' || Boolean(createdContract?.has_holder_signature)
  const expedienteBusy = saving || signing || uploadingDocuments || savingLocation || correctingExpediente || expedienteRefreshRequired || Boolean(resumingClient)
  const expedientePdfBusy = Boolean(pdfTransfers[createdContract?.contract_uuid]?.busy)
  const expedienteCanSign = Boolean(createdContract?.contract_uuid && createdContract?.contract_document_uuid !== null && createdContract?.has_promoter_signature !== false && !expedienteSigned)
  const expedientePdfBlocked = expedienteLocationDirty || savingLocation || correctingExpediente || expedienteRefreshRequired
  const signatureCaptureReady = Boolean(createdContract?.expected_document_sha256 && !expedienteBusy && !expedientePdfBusy && !expedientePdfBlocked)
  const signatureBlockedReason = correctingExpediente || expedienteRefreshRequired ? 'Actualiza el expediente antes de continuar.'
    : savingLocation ? 'Espera a que termine de guardarse la ubicación.'
      : expedienteLocationDirty ? 'Guarda o descarta el pin pendiente antes de revisar el PDF y firmar.'
        : expedientePdfBusy ? 'Espera a que termine de prepararse el PDF.'
          : expedienteBusy ? 'Espera a que termine la operación actual.'
            : !createdContract?.expected_document_sha256 ? 'Revisa el PDF actualizado antes de dibujar y guardar la firma.'
              : !signatureData ? 'Dibuja la firma del titular dentro del recuadro.'
                : !acceptedTerms || !acceptedPrivacyNotice ? 'Marca las dos aceptaciones después de revisar los documentos.' : ''
  const mapCenter = useMemo(() => centerForCity(`${form.address} ${form.neighborhood} ${form.city}`), [form.city, form.address, form.neighborhood])

  async function load() {
    setLoading(true); setError('')
    try {
      const [c, p, u] = await Promise.all([
        api.get('/api/v1/admin/clients'), api.get('/api/v1/admin/products'), api.get('/api/v1/admin/collectors')
      ])
      setClients(c.data); setProducts(p.data); setCollectors(u.data)
      setForm(current => ({ ...current, collector_uuid: current.collector_uuid || u.data[0]?.uuid || '', product_id: current.product_id || String(p.data[0]?.id || '') }))
    } catch (e) { setError(errorMessage(e, 'No se pudieron cargar los datos de administración.')) }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [attempt])

  const product = products.find(row => String(row.id) === String(form.product_id))
  const filteredClients = useMemo(() => {
    const query = normalize(clientSearch.trim())
    if (!query) return clients
    return clients.filter(row => [row.name, row.contract_number, row.phone, row.product_name, row.collector_name, row.city, row.address]
      .some(value => normalize(value).includes(query)))
  }, [clients, clientSearch])
  const plan = useMemo(() => {
    if (!product) return null
    const total = Math.round(Number(product.price) * 100)
    const frequency = form.payment_frequency
    const down = frequency === 'cash' ? total : Math.round((Number(form.down_payment) || 0) * 100)
    const financed = total - down
    const count = Number(form.installment_count) || 0
    const minimumPeriod = frequency === 'biweekly' ? 25000 : 50000
    const payment = frequency === 'cash' ? total : count > 0 ? Math.floor(financed / count) : 0
    const monthly = frequency === 'biweekly' ? Math.floor(financed * 2 / count) : frequency === 'monthly' ? payment : 0
    const maxPeriods = frequency === 'cash' ? 0 : Math.floor(financed / minimumPeriod)
    return { total, financed, down, count, payment, monthly, maxPeriods, frequency }
  }, [product, form.down_payment, form.installment_count, form.payment_frequency])

  async function submit(event) {
    event.preventDefault(); setError(''); setMessage('')
    if (!plan || (plan.frequency !== 'cash' && plan.financed <= 0)) return setError('El enganche debe ser menor al precio del producto.')
    if (plan.frequency === 'cash' && plan.down !== plan.total) return setError('El pago de contado debe cubrir el precio total.')
    if (plan.frequency !== 'cash' && (plan.count < 1 || plan.payment < (plan.frequency === 'biweekly' ? 25000 : 50000) || plan.count > plan.maxPeriods)) return setError(plan.frequency === 'biweekly' ? `Cada quincena debe ser de al menos $250 ($500 al mes). Máximo: ${plan.maxPeriods} pagos.` : `Cada mensualidad debe ser de al menos $500. Máximo: ${plan.maxPeriods} mensualidades.`)
    setSaving(true)
    try {
      const { data } = await api.post('/api/v1/admin/clients', {
        ...form, product_id: Number(form.product_id), down_payment: Number(form.down_payment) || 0,
        installment_count: Number(form.installment_count), client_location: clientLocation || undefined,
        promoter_signature_data: promoterSignatureData,
      }, { timeout: 120000 })
      setCreatedContract({ ...form, ...data, client_uuid: data.client_uuid, client_name: form.name,
        contract_number: form.contract_number, end_date: data.contract_end_date, product_name: product?.name,
        collector_name: collectors.find(row => row.uuid === form.collector_uuid)?.name,
        latitude: clientLocation?.latitude ?? null, longitude: clientLocation?.longitude ?? null,
        location_accuracy_m: clientLocation?.accuracy_m ?? null, location_source: clientLocation?.source ?? null,
        location_captured_at: clientLocation?.captured_at ?? null,
        has_promoter_signature: true, documents: [], documents_uploaded: false })
      setExpedienteLocation(clientLocation); setExpedienteLocationDirty(false)
      setExpedienteMapVisible(false); setExpedienteLocationError('')
      setSignatureData(''); setSignatureReset(value => value + 1); setAcceptedTerms(false); setAcceptedPrivacyNotice(false)
      setUploadingDocuments(true)
      let uploadErrorMessage = ''
      try {
        await uploadClientDocuments(data.client_uuid)
        await refreshContractDocuments(data.client_uuid)
      } catch (uploadError) {
        await refreshContractDocuments(data.client_uuid).catch(() => {})
        uploadErrorMessage = `El contrato se creó, pero faltó subir algún documento. Usa “Reintentar carga” para completar el expediente. ${errorMessage(uploadError, '')}`.trim()
      } finally { setUploadingDocuments(false) }
      setMessage(createdContractMessage(data, Boolean(clientLocation)))
      setForm(current => ({ ...initial(), start_date: current.start_date, collector_uuid: current.collector_uuid, product_id: current.product_id }))
      setClientLocation(null); setMapVisible(false); setLocationError('')
      setPromoterSignatureData(''); setPromoterSignatureReset(value => value + 1); setFormStep(1)
      await load()
      if (uploadErrorMessage) setError(uploadErrorMessage)
    } catch (e) { setError(errorMessage(e, 'No se pudo crear el contrato.')) }
    finally { setSaving(false) }
  }

  async function refreshContractDocuments(clientUuid) {
    const { data } = await api.get(`/api/v1/admin/clients/${clientUuid}/documents`)
    if (!Array.isArray(data)) throw new Error('Respuesta de documentos no válida.')
    setCreatedContract(current => current?.client_uuid === clientUuid
      ? { ...current, documents: data, documents_uploaded: documentsComplete(data) } : current)
    return data
  }

  async function uploadClientDocuments(clientUuid, existingDocuments = []) {
    for (const slot of documentSlots) {
      if (storedDocument(existingDocuments, slot)) continue
      const file = clientFiles[slot.key]
      if (!file) throw new Error(`Falta seleccionar ${slot.label}.`)
      await api.post(`/api/v1/admin/clients/${clientUuid}/documents/${slot.kind}/${slot.side}`, file, {
        params: { name: file.name }, headers: { 'Content-Type': file.type }, timeout: 60000,
      })
    }
  }

  async function retryDocumentUpload() {
    if (!createdContract || expedienteSigned || uploadingDocuments || savingLocation || correctingExpediente || expedienteRefreshRequired) return
    const clientUuid = createdContract.client_uuid
    setError(''); setUploadingDocuments(true)
    try {
      const existing = await refreshContractDocuments(clientUuid)
      const missingFiles = documentSlots.filter(slot => !storedDocument(existing, slot) && !clientFiles[slot.key])
      if (missingFiles.length) {
        setError(`Selecciona los archivos pendientes: ${missingFiles.map(slot => slot.label).join(', ')}.`)
        return
      }
      await uploadClientDocuments(clientUuid, existing)
      const saved = await refreshContractDocuments(clientUuid)
      if (!documentsComplete(saved)) {
        setError('Todavía faltan documentos en el servidor. Revisa los archivos pendientes y vuelve a intentar.')
        return
      }
      releasePdfUrl(createdContract.contract_uuid)
      setPdfTransfers(current => { const next = { ...current }; delete next[createdContract.contract_uuid]; return next })
      setCreatedContract(current => ({ ...current, expected_document_sha256: undefined }))
      setSignatureData(''); setSignatureReset(value => value + 1); setSignatureError('')
      setAcceptedTerms(false); setAcceptedPrivacyNotice(false)
      setMessage('INE y comprobante de domicilio quedaron guardados. Revisa el PDF antes de firmar.')
    } catch (e) {
      await refreshContractDocuments(clientUuid).catch(() => {})
      setError(`No se completó la carga. Puedes intentarlo de nuevo. ${errorMessage(e, '')}`.trim())
    } finally { setUploadingDocuments(false) }
  }

  async function resumeContract(client) {
    if (resumingClient || saving || signing || uploadingDocuments || savingLocation || correctingExpediente || expedienteRefreshRequired || expedienteLocationDirty || Object.values(pdfTransfers).some(transfer => transfer.busy)) return
    setError(''); setMessage(''); setResumingClient(client.uuid)
    try {
      const [metadata, files] = await Promise.all([
        api.get(`/api/v1/admin/clients/${client.uuid}/expediente`),
        api.get(`/api/v1/admin/clients/${client.uuid}/documents`),
      ])
      const current = metadata.data, data = files.data
      if (!current || current.uuid !== client.uuid || !Array.isArray(data)) throw new Error('Respuesta de expediente no válida.')
      const complete = documentsComplete(data)
      if (current.contract_uuid) {
        releasePdfUrl(current.contract_uuid)
        setPdfTransfers(transfers => { const next = { ...transfers }; delete next[current.contract_uuid]; return next })
      }
      const signed = current.signature_status === 'firmado' || Boolean(current.has_holder_signature)
      setCreatedContract({ ...current, client_uuid: current.uuid, client_name: current.name,
        signature_status: signed ? 'firmado' : current.signature_status || 'pendiente_firma', documents: data, documents_uploaded: complete })
      const point = clientLocationPoint(current)
      setExpedienteLocation(point ? { ...point, accuracy_m: current.location_accuracy_m == null ? null : Number(current.location_accuracy_m),
        captured_at: current.location_captured_at, source: current.location_source || 'manual' } : null)
      setExpedienteLocationDirty(false); setExpedienteMapVisible(false); setExpedienteLocationError('')
      setClientLocation(null); setMapVisible(false); setLocationError('')
      setClientFiles({ ine_front: null, ine_back: null, proof_of_address: null })
      setFileInputReset(value => value + 1)
      setSignatureData(''); setSignatureReset(value => value + 1); setSignatureError('')
      setAcceptedTerms(false); setAcceptedPrivacyNotice(false); setClientDocuments(null)
      setMessage(signed ? `Expediente ${current.contract_number} abierto. Puedes completar la ubicación; el PDF firmado se conserva.`
        : `Expediente ${current.contract_number} abierto. Completa la ubicación, los documentos pendientes y la firma del titular.`)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (e) { setError(errorMessage(e, 'No se pudo abrir el expediente.')) }
    finally { setResumingClient('') }
  }

  async function refreshCorrectedExpediente(clientUuid, { preserveDrawing = false } = {}) {
    if (openedClient.current !== clientUuid) return
    setExpedienteRefreshRequired(true); setCorrectingExpediente(true)
    try {
      const [metadata, files] = await Promise.all([
        api.get(`/api/v1/admin/clients/${clientUuid}/expediente`), api.get(`/api/v1/admin/clients/${clientUuid}/documents`),
      ])
      if (openedClient.current !== clientUuid) return
      const current = metadata.data, documents = files.data
      if (!current || current.uuid !== clientUuid || !Array.isArray(documents)) throw new Error('Respuesta de expediente no válida.')
      if (current.contract_uuid) {
        releasePdfUrl(current.contract_uuid)
        setPdfTransfers(transfers => { const next = { ...transfers }; delete next[current.contract_uuid]; return next })
      }
      const signed = current.signature_status === 'firmado' || Boolean(current.has_holder_signature)
      setCreatedContract(previous => previous?.client_uuid === clientUuid ? { ...current, client_uuid: clientUuid,
        client_name: current.name, signature_status: signed ? 'firmado' : current.signature_status || 'pendiente_firma',
        documents, documents_uploaded: documentsComplete(documents), expected_document_sha256: undefined } : previous)
      setClients(rows => rows.map(row => row.uuid === clientUuid ? { ...row, ...current } : row))
      const point = clientLocationPoint(current)
      setExpedienteLocation(point ? { ...point, accuracy_m: current.location_accuracy_m == null ? null : Number(current.location_accuracy_m),
        captured_at: current.location_captured_at, source: current.location_source || 'manual' } : null)
      setExpedienteLocationDirty(false); setExpedienteMapVisible(false); setExpedienteLocationError('')
      setClientLocation(null); setMapVisible(false); setLocationError('')
      if (!preserveDrawing || signed) { setSignatureData(''); setSignatureReset(value => value + 1) }
      setSignatureError(''); setAcceptedTerms(false); setAcceptedPrivacyNotice(false)
      setClientFiles({ ine_front: null, ine_back: null, proof_of_address: null }); setFileInputReset(value => value + 1)
      setClientDocuments(null); setError(''); setExpedienteRefreshRequired(false)
      setMessage('Expediente actualizado. Completa los datos pendientes y revisa el PDF antes de recabar la firma del titular.')
    } catch (e) { setError(errorMessage(e, 'Actualiza el expediente para continuar con sus datos actuales.')); throw e }
    finally { if (openedClient.current === clientUuid) setCorrectingExpediente(false) }
  }

  function changeExpedienteLocation(point) {
    if (savingLocation || signing || uploadingDocuments || correctingExpediente || expedienteRefreshRequired || expedientePdfBusy) return
    setExpedienteLocation(point); setExpedienteLocationError('')
    const saved = clientLocationPoint(createdContract)
    const changed = Boolean(point) && (!saved || point.latitude !== saved.latitude || point.longitude !== saved.longitude)
    setExpedienteLocationDirty(changed)
    if (changed && !expedienteSigned) { setAcceptedTerms(false); setAcceptedPrivacyNotice(false) }
  }

  function discardExpedienteLocation() {
    if (savingLocation) return
    const point = clientLocationPoint(createdContract)
    setExpedienteLocation(point ? { ...point, accuracy_m: createdContract.location_accuracy_m == null ? null : Number(createdContract.location_accuracy_m),
      captured_at: createdContract.location_captured_at, source: createdContract.location_source || 'manual' } : null)
    setExpedienteLocationDirty(false); setExpedienteLocationError(''); setExpedienteMapVisible(false)
  }

  function continueExpedienteCapture() {
    const needsLocation = !clientLocationPoint(createdContract)
    if (needsLocation) setExpedienteMapVisible(true)
    const target = needsLocation ? 'expediente-ubicacion'
      : createdContract?.has_promoter_signature === false ? 'expediente-promotor' : 'expediente-firma-titular'
    document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  async function saveExpedienteLocation() {
    if (!createdContract || !expedienteLocationDirty || !expedienteLocation || locationSaveInFlight.current || signing || uploadingDocuments || correctingExpediente || expedienteRefreshRequired || expedientePdfBusy) return
    const clientUuid = createdContract.client_uuid, contractUuid = createdContract.contract_uuid
    locationSaveInFlight.current = true
    setSavingLocation(true); setExpedienteLocationError(''); setError(''); setMessage('')
    try {
      const { data } = await api.put(`/api/v1/admin/clients/${clientUuid}/location`, {
        latitude: expedienteLocation.latitude, longitude: expedienteLocation.longitude,
        accuracy_m: expedienteLocation.accuracy_m ?? null,
        captured_at: expedienteLocation.captured_at || new Date().toISOString(), source: expedienteLocation.source || 'manual',
      }, { timeout: 120000 })
      const point = clientLocationPoint(data)
      if (!point) throw new Error('El servidor no confirmó la ubicación guardada.')
      setCreatedContract(current => current?.client_uuid === clientUuid ? { ...current, ...data,
        signature_status: data.signature_status === 'firmado' || data.has_holder_signature ? 'firmado' : data.signature_status || current.signature_status } : current)
      setClients(current => current.map(row => row.uuid === clientUuid ? { ...row, ...data } : row))
      setExpedienteLocation({ ...point, accuracy_m: data.location_accuracy_m == null ? null : Number(data.location_accuracy_m),
        captured_at: data.location_captured_at, source: data.location_source || 'manual' })
      setExpedienteLocationDirty(false)
      if (!data.pdf_preserved) {
        setCreatedContract(current => current?.client_uuid === clientUuid ? { ...current, expected_document_sha256: undefined } : current)
        if (contractUuid) {
          releasePdfUrl(contractUuid)
          setPdfTransfers(current => { const next = { ...current }; delete next[contractUuid]; return next })
        }
        setSignatureData(''); setSignatureReset(value => value + 1); setSignatureError('')
        setAcceptedTerms(false); setAcceptedPrivacyNotice(false)
      }
      setMessage(data.pdf_preserved ? 'Ubicación guardada en la ficha del cliente. El PDF firmado original se conserva sin cambios.'
        : data.pdf_refreshed ? 'Ubicación guardada y expediente PDF actualizado. Revisa el PDF antes de capturar la firma del titular.'
          : 'Ubicación guardada en la ficha del cliente.')
    } catch (e) { setExpedienteLocationError(errorMessage(e, 'No se pudo guardar la ubicación. El pin sigue pendiente; vuelve a intentar.')) }
    finally { locationSaveInFlight.current = false; setSavingLocation(false) }
  }

  function nextStep() {
    setError('')
    if (formStep === 1) {
      if (!form.name.trim() || !form.contract_number.trim() || !form.identification_number.trim() || !form.address.trim() || !form.neighborhood.trim() || !form.city.trim()) {
        setError('Completa nombre, contrato, identificación y domicilio antes de continuar.')
        return
      }
      if (!clientFiles.ine_front || !clientFiles.ine_back || !clientFiles.proof_of_address) {
        setError('Adjunta el frente y reverso de la INE y un comprobante de domicilio.')
        return
      }
    }
    if (formStep === 2) {
      if (!form.product_id || !form.collector_uuid || !form.sales_promoter.trim()) {
        setError('Selecciona producto y cobrador, y captura el nombre del promotor.')
        return
      }
      if (!promoterSignatureData) {
        setError('Falta la firma digital del promotor en la solicitud.')
        return
      }
      if (!plan || (plan.frequency !== 'cash' && plan.financed <= 0)) {
        setError('Revisa el enganche y el precio del producto.')
        return
      }
      if (plan.frequency !== 'cash' && (plan.count < 1 || plan.payment < (plan.frequency === 'biweekly' ? 25000 : 50000) || plan.count > plan.maxPeriods)) {
        setError(plan.frequency === 'biweekly' ? `Cada quincena debe ser de al menos $250 ($500 al mes). Máximo: ${plan.maxPeriods} pagos.` : `Cada mensualidad debe ser de al menos $500. Máximo: ${plan.maxPeriods} mensualidades.`)
        return
      }
    }
    setFormStep(value => Math.min(3, value + 1))
  }

  async function reassign(client, collector_uuid) {
    setError(''); setMessage('')
    try { await api.put(`/api/v1/admin/clients/${client.uuid}/collector`, { collector_uuid }); setMessage(`Cartera de ${client.name} actualizada.`); await load() }
    catch (e) { setError(errorMessage(e, 'No se pudo cambiar el cobrador.')) }
  }
  async function captureClientLocation() {
    setLocating(true); setLocationError('')
    try { setClientLocation(await getBrowserLocation()); setMapVisible(false) }
    catch (e) { setLocationError(e.message) }
    finally { setLocating(false) }
  }
  function releasePdfUrl(contractUuid) {
    const previous = pdfObjectUrls.current.get(contractUuid)
    if (previous) URL.revokeObjectURL(previous)
    pdfObjectUrls.current.delete(contractUuid)
  }
  async function fetchContractPdf(contractUuid) {
    if (createdContract?.contract_uuid === contractUuid && (expedienteLocationDirty || savingLocation || correctingExpediente || expedienteRefreshRequired)) {
      setError('Guarda o descarta el cambio de ubicación antes de abrir el expediente PDF.')
      return null
    }
    if (pdfInFlight.current.has(contractUuid)) return null
    pdfInFlight.current.add(contractUuid)
    releasePdfUrl(contractUuid)
    setError('')
    setPdfTransfers(current => ({ ...current, [contractUuid]: { busy: true, loaded: 0, total: null, error: false } }))
    try {
      const { data, headers } = await api.get(`/api/v1/admin/contracts/${contractUuid}/pdf`, {
        responseType: 'blob', timeout: 120000,
        onDownloadProgress: progress => {
          const loaded = Math.max(0, Number(progress.loaded) || 0)
          const total = Number(progress.total) > 0 ? Number(progress.total) : null
          setPdfTransfers(current => !current[contractUuid]?.busy ? current : ({
            ...current, [contractUuid]: { busy: true, loaded, total, error: false },
          }))
        },
      })
      const reviewedHash = headers?.['x-contract-document-sha256']
      if (/^[a-f0-9]{64}$/.test(reviewedHash || '')) {
        // A drawing can be reused, but consent to one PDF must never carry
        // over to another version returned by this review request.
        if (createdContract?.contract_uuid === contractUuid && openedClient.current === createdContract.client_uuid
          && createdContract.expected_document_sha256 !== reviewedHash) {
          setAcceptedTerms(false); setAcceptedPrivacyNotice(false)
        }
        setCreatedContract(current => current?.contract_uuid === contractUuid ? { ...current, document_sha256: reviewedHash, expected_document_sha256: reviewedHash,
          signature_status: headers?.['x-contract-signature-status'] === 'firmado' ? 'firmado' : current.signature_status } : current)
        if (createdContract?.contract_uuid === contractUuid) setSignatureError('')
      }
      setPdfTransfers(current => ({ ...current, [contractUuid]: {
        busy: false, loaded: Number(data.size) || current[contractUuid]?.loaded || 0,
        total: Number(data.size) || current[contractUuid]?.total || null, error: false,
      } }))
      return data
    } catch (error) {
      setPdfTransfers(current => ({ ...current, [contractUuid]: { ...current[contractUuid], busy: false, error: true } }))
      throw error
    } finally { pdfInFlight.current.delete(contractUuid) }
  }
  async function openContractPdf(contractUuid, contractNumber) {
    if (pdfInFlight.current.has(contractUuid)) return
    const preview = window.open('about:blank', '_blank')
    if (preview?.document?.body) {
      preview.document.title = 'Preparando expediente PDF'
      preview.document.body.textContent = 'Preparando el expediente PDF. Puedes volver a Gestión de clientes para ver el progreso de la descarga.'
    }
    try {
      const data = await fetchContractPdf(contractUuid)
      if (!data) { preview?.close(); return }
      const url = URL.createObjectURL(data)
      const safeFolio = String(contractNumber || 'expediente').replace(/[^a-z0-9_-]/gi, '_')
      pdfObjectUrls.current.set(contractUuid, url)
      setPdfTransfers(current => ({ ...current, [contractUuid]: { ...current[contractUuid], downloadUrl: url, fileName: `contrato-${safeFolio}.pdf` } }))
      if (preview) preview.location = url
      else {
        const link = document.createElement('a')
        link.href = url; link.target = '_blank'; link.rel = 'noreferrer'; link.click()
      }
    } catch (e) { preview?.close(); setError(errorMessage(e, 'No se pudo abrir el PDF del contrato.')) }
  }
  async function downloadContractPdf(contractUuid, contractNumber) {
    if (pdfInFlight.current.has(contractUuid)) return
    try {
      const data = await fetchContractPdf(contractUuid)
      if (!data) return
      const url = URL.createObjectURL(data)
      const safeFolio = String(contractNumber).replace(/[^a-z0-9_-]/gi, '_')
      pdfObjectUrls.current.set(contractUuid, url)
      setPdfTransfers(current => ({ ...current, [contractUuid]: { ...current[contractUuid], downloadUrl: url, fileName: `contrato-${safeFolio}.pdf` } }))
      const link = document.createElement('a')
      link.href = url; link.download = `contrato-${safeFolio}.pdf`; link.click()
    } catch (e) { setError(errorMessage(e, 'No se pudo descargar el PDF del expediente.')) }
  }
  async function viewClientDocuments(client) {
    setError('')
    try {
      const { data } = await api.get(`/api/v1/admin/clients/${client.uuid}/documents`)
      setClientDocuments({ client, rows: data })
    } catch (e) { setError(errorMessage(e, 'No se pudieron consultar los documentos del expediente.')) }
  }
  async function downloadClientDocument(clientUuid, documentInfo) {
    try {
      const { data } = await api.get(`/api/v1/admin/clients/${clientUuid}/documents/${documentInfo.document_type}/${documentInfo.document_side}`, { responseType: 'blob' })
      const url = URL.createObjectURL(data)
      const link = document.createElement('a')
      link.href = url; link.download = documentInfo.file_name; link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (e) { setError(errorMessage(e, 'No se pudo descargar el documento.')) }
  }
  async function saveSignature(event) {
    event.preventDefault(); setError(''); setSignatureError(''); setMessage('')
    const reject = detail => { setError(detail); setSignatureError(detail) }
    if (correctingExpediente || expedienteRefreshRequired) return reject('Actualiza el expediente antes de continuar.')
    if (expedienteLocationDirty || savingLocation) return reject('Guarda o descarta el cambio de ubicación y revisa el PDF antes de firmar.')
    if (expedienteSigned || !expedienteCanSign) return reject('Este expediente no admite una nueva firma del titular.')
    if (!createdContract?.expected_document_sha256) return reject('Abre o descarga el expediente PDF actualizado antes de guardar la firma.')
    if (!createdContract || !signatureData) return reject('Falta la firma. Dibújala en el recuadro antes de continuar.')
    if (!acceptedTerms || !acceptedPrivacyNotice) return reject('El titular debe revisar y aceptar los documentos antes de guardar su firma.')
    setSigning(true)
    try {
      const documents = await refreshContractDocuments(createdContract.client_uuid)
      if (!documentsComplete(documents)) {
        reject('Completa los tres documentos del expediente antes de guardar la firma.')
        return
      }
      const { data } = await api.post(`/api/v1/admin/contracts/${createdContract.contract_uuid}/signature`, {
        signer_name: createdContract.client_name, signature_data: signatureData,
        expected_document_sha256: createdContract.expected_document_sha256,
        accepted_terms: acceptedTerms, accepted_privacy_notice: acceptedPrivacyNotice,
      }, { timeout: 120000 })
      releasePdfUrl(createdContract.contract_uuid)
      setPdfTransfers(current => { const next = { ...current }; delete next[createdContract.contract_uuid]; return next })
      setCreatedContract(current => ({ ...current, signature_status: 'firmado', has_holder_signature: true,
        document_sha256: /^[a-f0-9]{64}$/.test(data?.document_sha256 || '') ? data.document_sha256 : current.document_sha256,
        expected_document_sha256: undefined }))
      setMessage(`Contrato ${createdContract.contract_number} firmado y guardado. El PDF firmado está disponible.`)
      await load()
    } catch (e) {
      if (['EXPEDIENTE_CHANGED', 'DOCUMENT_REVIEW_REQUIRED'].includes(e.response?.data?.error?.code)) {
        setCreatedContract(current => ({ ...current, expected_document_sha256: undefined }))
        setAcceptedTerms(false); setAcceptedPrivacyNotice(false)
        releasePdfUrl(createdContract.contract_uuid)
        setPdfTransfers(current => { const next = { ...current }; delete next[createdContract.contract_uuid]; return next })
        await refreshCorrectedExpediente(createdContract.client_uuid, { preserveDrawing: true }).catch(() => {})
      }
      reject(errorMessage(e, 'No se pudo guardar la firma.'))
    }
    finally { setSigning(false) }
  }
  const set = key => event => setForm(current => ({ ...current, [key]: event.target.value }))
  const setFile = key => event => {
    const file = event.target.files?.[0] || null
    const rejectFile = message => {
      setClientFiles(current => ({ ...current, [key]: null }))
      setError(message)
      event.target.value = ''
    }
    if (file && file.size > 10 * 1024 * 1024) return rejectFile('Cada documento debe pesar 10 MB o menos.')
    if (file && !['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) return rejectFile('Usa archivos PDF, JPG o PNG.')
    setError(''); setClientFiles(current => ({ ...current, [key]: file }))
  }

  function startNewRecord() {
    if (savingLocation || signing || uploadingDocuments || correctingExpediente || expedienteRefreshRequired || expedientePdfBusy || resumingClient || expedienteLocationDirty) return
    setExpedienteLocation(null); setExpedienteLocationDirty(false); setExpedienteMapVisible(false); setExpedienteLocationError('')
    setClientLocation(null); setMapVisible(false); setLocationError('')
    setCreatedContract(null); setForm(current => ({ ...initial(), collector_uuid: current.collector_uuid, product_id: current.product_id }))
    setClientFiles({ ine_front: null, ine_back: null, proof_of_address: null }); setFormStep(1)
    setFileInputReset(value => value + 1)
    setPromoterSignatureData(''); setPromoterSignatureReset(value => value + 1); setSignatureData('')
    setAcceptedTerms(false); setAcceptedPrivacyNotice(false); setSignatureError(''); setMessage(''); setError('')
  }
  const setPaymentFrequency = event => {
    const payment_frequency = event.target.value
    setForm(current => {
      let count = Number(current.installment_count) || 0
      if (payment_frequency === 'cash') count = 0
      else if (current.payment_frequency === 'cash') count = payment_frequency === 'biweekly' ? 24 : 12
      else if (current.payment_frequency === 'monthly' && payment_frequency === 'biweekly') count = Math.min(240, Math.max(1, count * 2))
      else if (current.payment_frequency === 'biweekly' && payment_frequency === 'monthly') count = Math.max(1, Math.ceil(count / 2))
      return {
        ...current,
        payment_frequency,
        down_payment: payment_frequency === 'cash' ? String(product?.price || 0) : current.payment_frequency === 'cash' ? '0' : current.down_payment,
        installment_count: String(count),
      }
    })
  }
  const setProduct = event => {
    const selected = products.find(row => String(row.id) === event.target.value)
    setForm(current => ({ ...current, product_id: event.target.value, ...(current.payment_frequency === 'cash' ? { down_payment: String(selected?.price || 0) } : {}) }))
  }
  const visibleMessage = createdContract && message.startsWith('Expediente creado')
    ? createdContractMessage(createdContract, message.includes('ubicación guardada'))
    : message

  return <>
    <div className="page-heading heading-row"><div><p className="eyebrow">Administración</p><h1>Gestión de clientes</h1><p>Da de alta clientes, crea su calendario de cuotas y administra las carteras.</p></div><button className="button secondary" disabled={loading} onClick={() => setAttempt(x => x + 1)}>Actualizar</button></div>
    {error && <div className="error" role="alert">{error}</div>}{visibleMessage && <div className="notice" role="status">{visibleMessage}</div>}
    {!createdContract && <section className="panel admin-form-panel"><h2>Nuevo expediente</h2><p className="muted">El alta está dividida en tres pasos para reunir los documentos, preparar la contratación y revisar antes de generar.</p>
      <ol className="client-wizard-progress" aria-label="Pasos del expediente">{['Titular y documentos', 'Producto y promotor', 'Revisión y alta'].map((title, index) => <li key={title} className={formStep === index + 1 ? 'active' : formStep > index + 1 ? 'done' : ''}><span>{index + 1}</span>{title}</li>)}</ol>
      {formStep === 1 && <div className="client-wizard-step"><h3>1. Datos del titular y documentos</h3><div className="admin-client-form">
        <label>Nombre completo<input required minLength="2" maxLength="140" value={form.name} onChange={set('name')} /></label>
        <label>Número de contrato<input required maxLength="60" value={form.contract_number} onChange={set('contract_number')} /></label>
        <label>Teléfono<input maxLength="30" value={form.phone} onChange={set('phone')} /></label>
        <label>Correo electrónico<input type="email" maxLength="255" value={form.email} onChange={set('email')} /></label>
        <label>Tipo de identificación<select value={form.identification_type} onChange={set('identification_type')}><option value="INE">INE</option><option value="Pasaporte">Pasaporte</option><option value="Otra">Otra</option></select></label>
        <label>Folio o número de identificación<input required maxLength="80" value={form.identification_number} onChange={set('identification_number')} /></label>
        <label>Dirección<input required maxLength="255" value={form.address} onChange={set('address')} /></label>
        <label>Colonia<input required maxLength="120" value={form.neighborhood} onChange={set('neighborhood')} /></label>
        <label>Ciudad<input required maxLength="120" value={form.city} onChange={set('city')} /></label>
        <label>Estado<input maxLength="120" value={form.state} onChange={set('state')} /></label>
        <label>Código postal<input maxLength="12" value={form.postal_code} onChange={set('postal_code')} /></label>
        <label>Beneficiario designado<input maxLength="140" value={form.beneficiary_name} onChange={set('beneficiary_name')} /></label>
        <label>Parentesco o relación del beneficiario<input maxLength="80" value={form.beneficiary_relationship} onChange={set('beneficiary_relationship')} /></label>
        <label>Teléfono del beneficiario<input maxLength="30" value={form.beneficiary_phone} onChange={set('beneficiary_phone')} /></label>
        <label>INE · frente<input type="file" accept="application/pdf,image/jpeg,image/png" onChange={setFile('ine_front')} /></label>
        <label>INE · reverso<input type="file" accept="application/pdf,image/jpeg,image/png" onChange={setFile('ine_back')} /></label>
        <label>Comprobante de domicilio<input type="file" accept="application/pdf,image/jpeg,image/png" onChange={setFile('proof_of_address')} /></label>
      </div><p className="muted">Adjunta PDF, JPG o PNG de hasta 10 MB por archivo. Los documentos quedan guardados con acceso administrativo y se integran al PDF del expediente: INE frente, INE reverso y comprobante de domicilio.</p>
        <div className="client-location-field"><div className="location-heading"><span className="map-pin-icon" aria-hidden="true">📍</span><div><strong>Ubicación del cliente</strong><p className="muted">Puedes colocar y ajustar el pin sobre el mapa. Si queda pendiente, podrás completarlo después al abrir el expediente.</p></div></div><div className="location-address"><strong>Dirección del cliente</strong><span>{[form.address, form.neighborhood, form.city, form.state, form.postal_code].filter(Boolean).join(', ') || 'Escribe la dirección y ciudad para centrar el mapa.'}</span></div><div className="button-row"><button type="button" className="button secondary small" disabled={locating || saving} onClick={captureClientLocation}>{locating ? 'Obteniendo GPS…' : 'Usar GPS actual'}</button><button type="button" className="button secondary small" disabled={saving} onClick={() => setMapVisible(value => !value)}>{mapVisible ? 'Ocultar mapa' : clientLocation ? 'Ajustar pin en mapa' : 'Colocar pin en mapa'}</button></div>{mapVisible && <><p className="map-help">El mapa se aproxima al centro de la ciudad si se reconoce; de lo contrario inicia en el centro de México. Toca la calle correcta para colocar el pin o arrástralo para ajustarlo. La dirección exacta no se envía a un buscador externo.</p><EditableClientMap center={mapCenter} location={clientLocation} onLocationChange={setClientLocation} /><small className="map-attribution">Imágenes satelitales de Esri. El proveedor recibe la zona del mapa solicitada.</small></>}{clientLocation && <p className="location-status" role="status"><strong>Pin seleccionado:</strong> {clientLocation.latitude.toFixed(6)}, {clientLocation.longitude.toFixed(6)}{clientLocation.accuracy_m != null ? ` · precisión GPS ±${Math.round(clientLocation.accuracy_m)} m` : ' · colocado manualmente'}</p>}{clientLocation && <button type="button" className="button secondary small" disabled={saving} onClick={() => setClientLocation(null)}>Quitar pin</button>}{locationError && <small className="error-inline" role="alert">{locationError}</small>}</div>
      </div>}
      {formStep === 2 && <div className="client-wizard-step"><h3>2. Producto, pagos y promotor</h3><p className="muted">Elige contado, mensual o quincenal. Las mensualidades vencen el último día del mes; las quincenas, el día 15 y el último día del mes. El mínimo mensual es $500 ($250 por quincena).</p><div className="admin-client-form">
        <label>Producto<select required value={form.product_id} onChange={setProduct}><option value="">Selecciona producto</option>{products.map(row => <option key={row.id} value={row.id}>{row.name} · {money(row.price)}</option>)}</select></label>
        <label>Tipo o área del lote<input maxLength="120" placeholder={product?.name || 'Ej. Preferencial 1'} value={form.lot_type || product?.name || ''} onChange={set('lot_type')} /></label>
        <label>Clave del lote<input maxLength="80" value={form.lot_code} onChange={set('lot_code')} /></label>
        <label>Cobrador asignado<select required value={form.collector_uuid} onChange={set('collector_uuid')}><option value="">Selecciona cobrador</option>{collectors.map(row => <option key={row.uuid} value={row.uuid}>{row.name}</option>)}</select></label>
        <label>Nombre del promotor<input required minLength="2" maxLength="140" value={form.sales_promoter} onChange={set('sales_promoter')} /></label>
        <label>Modalidad de pago<select required value={form.payment_frequency} onChange={setPaymentFrequency}><option value="cash">Contado</option><option value="monthly">Mensual</option><option value="biweekly">Quincenal</option></select></label>
        <label>Inicio del contrato<input type="date" required value={form.start_date} onChange={set('start_date')} /></label>
        <label>{form.payment_frequency === 'cash' ? 'Pago total (MXN)' : 'Enganche (MXN)'}<input type="number" required min="0" step="0.01" disabled={form.payment_frequency === 'cash'} value={form.payment_frequency === 'cash' && product ? product.price : form.down_payment} onChange={set('down_payment')} /></label>
        {form.payment_frequency !== 'cash' && <label>{form.payment_frequency === 'biweekly' ? 'Número de pagos quincenales' : 'Número de mensualidades'}<input type="number" required min="1" max={plan?.maxPeriods || 240} value={form.installment_count} onChange={set('installment_count')} /></label>}
        <label>Observaciones<textarea maxLength="2000" rows="3" value={form.observations} onChange={set('observations')} /></label>
      </div>{plan && <div className="plan-preview"><strong>Resumen del plan</strong><span>Precio: {money(plan.total / 100)}</span><span>{plan.frequency === 'cash' ? 'Pago único al inicio:' : 'Financiado:'} {money((plan.frequency === 'cash' ? plan.total : plan.financed) / 100)}</span>{plan.frequency === 'cash' ? <span>Quedará como saldo por cobrar hasta que se registre el cobro.</span> : <><span>{plan.frequency === 'biweekly' ? 'Pago quincenal aproximado:' : 'Mensualidad aproximada:'} {money(plan.payment / 100)}</span><span>Máximo de pagos con mínimo: {plan.maxPeriods}</span></>}<span>Fin estimado: {contractEnd(form.start_date, plan.count, plan.frequency)}</span></div>}
        <div className="promoter-signature-box"><SignaturePad key={promoterSignatureReset} title="Firma digital del promotor" value={promoterSignatureData} onChange={setPromoterSignatureData} /><div className="button-row"><button type="button" className="button secondary" onClick={() => { setPromoterSignatureData(''); setPromoterSignatureReset(value => value + 1) }}>Limpiar firma del promotor</button></div></div>
      </div>}
      {formStep === 3 && <div className="client-wizard-step"><h3>3. Revisión antes de crear expediente</h3><div className="plan-preview"><strong>{form.name} · Contrato {form.contract_number}</strong><span>Domicilio: {[form.address, form.neighborhood, form.city, form.state, form.postal_code].filter(Boolean).join(', ')}</span><span>Producto: {product?.name || '—'} · {money(Number(product?.price || 0))}</span><span>Promotor: {form.sales_promoter || '—'} · firma capturada: {promoterSignatureData ? 'sí' : 'no'}</span><span>Documentos: INE frente ({clientFiles.ine_front?.name || 'falta'}), reverso ({clientFiles.ine_back?.name || 'falta'}), domicilio ({clientFiles.proof_of_address?.name || 'falta'})</span><span>Ubicación del cliente: {clientLocation ? `${clientLocation.latitude.toFixed(6)}, ${clientLocation.longitude.toFixed(6)}` : 'sin pin'}</span>{plan && <><span>Modalidad: {plan.frequency === 'cash' ? 'Contado' : plan.frequency === 'biweekly' ? 'Quincenal' : 'Mensual'}</span><span>Enganche: {money(plan.down / 100)} · Plazo: {plan.count} pagos · Importe aproximado: {money(plan.payment / 100)}</span><span>Fin estimado: {contractEnd(form.start_date, plan.count, plan.frequency)}</span></>}</div><p className="muted">Al continuar se guardan el expediente y los archivos cargados, y se genera un PDF que reúne la solicitud, el contrato, el mapa, el aviso de privacidad, la INE por ambos lados y el comprobante de domicilio. El titular revisará y firmará los documentos después.</p></div>}
      <div className="button-row client-wizard-actions">{formStep > 1 && <button type="button" className="button secondary" disabled={saving} onClick={() => { setError(''); setFormStep(value => value - 1) }}>Atrás</button>}{formStep < 3 ? <button type="button" className="button" disabled={saving || loading} onClick={nextStep}>Continuar</button> : <button type="button" className="button" disabled={saving || loading || uploadingDocuments} onClick={submit}>{saving || uploadingDocuments ? 'Guardando expediente…' : 'Crear expediente y generar documentos'}</button>}</div>
    </section>}
    {createdContract && <section className="panel signature-panel"><div className="heading-row"><div><p className="eyebrow">Expediente {createdContract.contract_number}</p><h2>Documentos generados · {createdContract.signature_status === 'firmado' ? 'Firmados' : 'Firma del titular pendiente'}</h2><p className="muted">El PDF reúne la solicitud con la firma del promotor, el contrato, el mapa, el aviso integral de privacidad, la INE por ambos lados y el comprobante de domicilio.</p></div><div className="button-row"><button type="button" className="button secondary" disabled={expedientePdfBusy || expedientePdfBlocked || expedienteBusy || !createdContract.contract_uuid || createdContract.contract_document_uuid === null} onClick={() => openContractPdf(createdContract.contract_uuid, createdContract.contract_number)}>Abrir expediente PDF</button><button type="button" className="button secondary" disabled={expedientePdfBusy || expedientePdfBlocked || expedienteBusy || !createdContract.contract_uuid || createdContract.contract_document_uuid === null} onClick={() => downloadContractPdf(createdContract.contract_uuid, createdContract.contract_number)}>Descargar expediente</button></div></div>
      <ol className="expediente-progress" aria-label="Pasos para completar el expediente">
        <li className={clientLocationPoint(createdContract) && !expedienteLocationDirty ? 'done' : ''}><strong>1. Ubicación</strong><span>{expedienteLocationDirty ? 'Pin sin guardar' : clientLocationPoint(createdContract) ? 'Guardada' : 'Sin pin · opcional'}</span><a href="#expediente-ubicacion">Ver ubicación</a></li>
        <li className={createdContract.has_promoter_signature !== false ? 'done' : ''}><strong>2. Promotor</strong><span>{createdContract.has_promoter_signature === false ? 'Firma pendiente' : 'Firma guardada'}</span>{createdContract.has_promoter_signature === false && <a href="#expediente-promotor">Capturar firma del promotor</a>}</li>
        <li className={expedienteSigned || createdContract.expected_document_sha256 ? 'done' : ''}><strong>3. Revisar PDF</strong><span>{expedienteSigned ? 'Documento firmado' : createdContract.expected_document_sha256 ? 'PDF actualizado abierto' : 'Pendiente de revisión'}</span>{!expedienteSigned && <button type="button" className="button secondary small" disabled={expedientePdfBusy || expedientePdfBlocked || expedienteBusy || !createdContract.contract_uuid || createdContract.contract_document_uuid === null} onClick={() => openContractPdf(createdContract.contract_uuid, createdContract.contract_number)}>Revisar PDF actualizado</button>}</li>
        <li className={expedienteSigned ? 'done' : ''}><strong>4. Titular</strong><span>{expedienteSigned ? 'Firma guardada' : 'Firma y aceptación pendientes'}</span>{expedienteCanSign && <a href="#expediente-firma-titular">Ir a firma del titular</a>}</li>
      </ol>
      {!expedientePdfBlocked && <PdfTransferStatus transfer={pdfTransfers[createdContract.contract_uuid]} />}
      <section id="expediente-ubicacion" className="client-location-field" aria-label="Completar ubicación del expediente">
        <div className="location-heading"><span className="map-pin-icon" aria-hidden="true">📍</span><div><h3>Ubicación del cliente</h3><p className="muted">{clientLocationPoint(createdContract) ? 'El domicilio ya tiene un pin guardado. Puedes ajustarlo si hace falta.' : 'Este expediente se guardó sin ubicación. Coloca el pin del domicilio y guarda el cambio.'}</p></div></div>
        <div className="location-address"><strong>Domicilio registrado</strong><span>{[createdContract.address, createdContract.neighborhood, createdContract.city, createdContract.state, createdContract.postal_code].filter(Boolean).join(', ') || 'Sin dirección registrada.'}</span></div>
        {expedienteSigned && <p className="muted">La ubicación se actualizará en la ficha y en «Ver mapa». El PDF firmado original conserva la información aceptada al firmar.</p>}
        <div className="button-row"><button type="button" className="button secondary" disabled={expedienteBusy || expedientePdfBusy} onClick={() => setExpedienteMapVisible(value => !value)}>{expedienteMapVisible ? 'Ocultar mapa' : clientLocationPoint(createdContract) ? 'Ver o ajustar ubicación' : 'Colocar ubicación en mapa'}</button>{clientLocationPoint(createdContract) && <a className="map-link" href={clientLocationPath(createdContract.client_uuid)} target="_blank" rel="noreferrer">Ver mapa guardado ↗</a>}</div>
        {expedienteMapVisible && <><p className="map-help">Toca el domicilio en el mapa híbrido o arrastra el pin. Guarda la ubicación antes de revisar el PDF y firmar.</p><EditableClientMap key={createdContract.client_uuid} center={clientLocationPoint(createdContract) ? [Number(createdContract.latitude), Number(createdContract.longitude)] : centerForCity(`${createdContract.address || ''} ${createdContract.city || ''}`)} location={expedienteLocation} onLocationChange={changeExpedienteLocation} readOnly={expedienteBusy || expedientePdfBusy} /></>}
        {expedienteLocation && <p className="location-status"><strong>{expedienteLocationDirty ? 'Pin pendiente de guardar' : 'Pin guardado'}:</strong> {expedienteLocation.latitude.toFixed(6)}, {expedienteLocation.longitude.toFixed(6)}</p>}
        {expedienteLocationDirty && <div className="notice" role="status">Hay un cambio de ubicación sin guardar. Guárdalo o descártalo antes de continuar con otro expediente.</div>}
        {(expedienteLocationDirty || savingLocation) && <div className="button-row"><button type="button" className="button" disabled={expedienteBusy || expedientePdfBusy} onClick={saveExpedienteLocation}>{savingLocation ? 'Guardando ubicación y preparando PDF…' : 'Guardar ubicación'}</button><button type="button" className="button secondary" disabled={expedienteBusy || expedientePdfBusy} onClick={discardExpedienteLocation}>Descartar cambio de ubicación</button></div>}
        {expedienteLocationError && <p className="error-inline" role="alert">{expedienteLocationError}</p>}
      </section>
      {createdContract.contract_document_uuid === null && <p className="notice">Este registro no tiene un PDF de contrato disponible. Puedes completar su ubicación; la firma requiere un contrato generado.</p>}
      <div className="plan-preview"><strong>{createdContract.client_name} · Contrato {createdContract.contract_number}</strong><span>Domicilio: {[createdContract.address, createdContract.neighborhood, createdContract.city, createdContract.state, createdContract.postal_code].filter(Boolean).join(', ') || '—'}</span><span>Producto: {createdContract.product_name || '—'}</span><span>Cobrador: {createdContract.collector_name || '—'}</span><span>Valor del contrato: {money(createdContract.total_amount)}</span><span>Enganche pactado: {money(createdContract.down_payment)}</span><span>Modalidad: {createdContract.payment_frequency === 'cash' ? 'Contado' : createdContract.payment_frequency === 'biweekly' ? 'Quincenal' : createdContract.payment_frequency === 'monthly' ? 'Mensual' : '—'} · Cuotas: {createdContract.installment_count ?? '—'}</span><span>Inicio: {dateOnly(createdContract.start_date)} · Fin: {dateOnly(createdContract.end_date || createdContract.contract_end_date)}</span></div>
      {!createdContract.documents_uploaded && !expedienteSigned && createdContract.contract_uuid && createdContract.contract_document_uuid !== null && <div className="notice"><p>El expediente ya está creado. Carga únicamente los archivos pendientes; no necesitas registrar otro contrato.</p><div className="admin-client-form">{documentSlots.map(slot => {
        const saved = storedDocument(createdContract.documents || [], slot)
        return <label key={`${createdContract.client_uuid}:${slot.key}:${fileInputReset}`}>{slot.label}{saved ? <><span className="muted">Guardado: {saved.file_name}</span><button type="button" className="button secondary small" onClick={() => downloadClientDocument(createdContract.client_uuid, saved)}>Descargar</button></> : <><input type="file" accept="application/pdf,image/jpeg,image/png" disabled={uploadingDocuments} onChange={setFile(slot.key)} /><span className="muted">{clientFiles[slot.key] ? `Seleccionado: ${clientFiles[slot.key].name}` : 'Pendiente de seleccionar'}</span></>}</label>
      })}</div><p className="muted">PDF, JPG o PNG de hasta 10 MB por archivo. Los documentos guardados se conservan.</p><button type="button" className="button secondary" disabled={expedienteBusy || expedientePdfBusy} onClick={retryDocumentUpload}>{uploadingDocuments ? 'Subiendo documentos…' : 'Reintentar carga de documentos'}</button></div>}
      <div className="button-row"><button type="button" className="button secondary" disabled={expedienteBusy || expedientePdfBusy || expedienteLocationDirty} onClick={startNewRecord}>Cerrar expediente</button></div>
      {expedienteRefreshRequired && <div className="notice" role="alert"><p>Es necesario volver a consultar el expediente antes de continuar.</p><button type="button" className="button secondary" disabled={correctingExpediente} onClick={() => refreshCorrectedExpediente(createdContract.client_uuid).catch(() => {})}>Actualizar expediente</button></div>}
      <ExpedientePromoterSignature key={createdContract.client_uuid + ':' + createdContract.has_promoter_signature} role={actorRole} contract={createdContract} disabled={expedienteBusy || expedientePdfBusy || expedienteLocationDirty} blockedReason={expedienteLocationDirty ? 'Guarda o descarta el pin pendiente antes de capturar la firma del promotor.' : expedientePdfBusy ? 'Espera a que termine de prepararse el PDF antes de capturar la firma.' : 'Espera a que termine la operación actual antes de capturar la firma.'} onBusyChange={setCorrectingExpediente} onChanged={refreshCorrectedExpediente} />
      <ExpedienteSuperadmin key={'reset:' + createdContract.client_uuid} role={actorRole} contract={createdContract} disabled={expedienteBusy || expedientePdfBusy || expedienteLocationDirty} onBusyChange={setCorrectingExpediente} onChanged={refreshCorrectedExpediente} onContinue={continueExpedienteCapture} />
      {createdContract.documents_uploaded && expedienteCanSign && <form id="expediente-firma-titular" className="signature-form" onSubmit={saveSignature}>
        <h3>Firma del titular</h3><label>Nombre del titular<input value={createdContract.client_name} readOnly /></label>
        {!signatureCaptureReady && <div className="notice" role="status"><p>{signatureBlockedReason}</p>{!createdContract.expected_document_sha256 && <button type="button" className="button secondary" disabled={expedienteBusy || expedientePdfBusy || expedientePdfBlocked} onClick={() => openContractPdf(createdContract.contract_uuid, createdContract.contract_number)}>Preparar PDF para firmar</button>}<p>La firma se captura después de guardar los cambios y abrir el PDF actualizado.</p></div>}
        {signatureCaptureReady && <SignaturePad key={signatureReset} title="Firma digital del titular" value={signatureData} onChange={value => { setSignatureData(value); setSignatureError('') }} />}
        <label className="signature-consent"><input type="checkbox" disabled={!signatureCaptureReady} checked={acceptedTerms} onChange={event => { setAcceptedTerms(event.target.checked); setSignatureError('') }} required /><span>El titular revisó la solicitud y el contrato, y manifiesta que los acepta.</span></label>
        <label className="signature-consent"><input type="checkbox" disabled={!signatureCaptureReady} checked={acceptedPrivacyNotice} onChange={event => { setAcceptedPrivacyNotice(event.target.checked); setSignatureError('') }} required /><span>El titular leyó el Aviso de Privacidad Integral y acepta el tratamiento descrito de sus datos personales.</span></label>
        <p id="holder-signature-status" className={signatureError ? 'error-inline' : 'muted'} role={signatureError ? 'alert' : 'status'}>{signatureError || signatureBlockedReason || 'Firma lista para guardar.'}</p>
        <div className="button-row"><button type="button" className="button secondary" disabled={expedienteBusy || expedientePdfBusy} onClick={() => { setSignatureData(''); setSignatureReset(value => value + 1); setSignatureError('') }}>Limpiar firma</button><button className="button" aria-describedby="holder-signature-status" disabled={expedienteBusy || expedientePdfBusy || expedientePdfBlocked || !createdContract.expected_document_sha256 || !signatureData || !acceptedTerms || !acceptedPrivacyNotice}>{signing ? 'Guardando firma…' : 'Guardar firmas del expediente'}</button></div>
      </form>}
      {createdContract.signature_status === 'firmado' && <div className="button-row"><button type="button" className="button secondary" disabled={expedientePdfBusy || expedientePdfBlocked || expedienteBusy || !createdContract.contract_uuid || createdContract.contract_document_uuid === null} onClick={() => openContractPdf(createdContract.contract_uuid, createdContract.contract_number)}>Abrir expediente firmado</button><button type="button" className="button" disabled={expedienteBusy || expedientePdfBusy || expedienteLocationDirty} onClick={startNewRecord}>Crear otro expediente</button></div>}
    </section>}
    <section className="panel admin-list-panel"><div className="heading-row"><div><h2>Clientes y cartera</h2><p className="muted">{filteredClients.length} de {clients.length} clientes</p></div></div>
      {loading ? <div className="empty-state" role="status">Cargando clientes…</div> : clients.length === 0 ? <div className="empty-state">Aún no hay clientes.</div> : <>
        <div className="admin-client-search"><label className="search-field" htmlFor="admin-client-search">Buscar cliente<input id="admin-client-search" type="search" placeholder="Nombre, contrato, teléfono, producto o cobrador" value={clientSearch} onChange={event => setClientSearch(event.target.value)} /></label><button type="button" className="button secondary small" disabled={!clientSearch} onClick={() => setClientSearch('')}>Limpiar</button></div>
        {filteredClients.length === 0 ? <div className="empty-state"><h2>Sin coincidencias</h2><p>Prueba con otro nombre, número de contrato, producto o cobrador.</p></div> : <div className="table-scroll"><table><thead><tr><th>Contrato</th><th>Cliente</th><th>Producto</th><th>Fin del contrato</th><th>Saldo</th><th>Documentos del expediente</th><th>PDF del contrato</th><th>Ubicación del cliente</th><th>Cobrador asignado</th></tr></thead><tbody>
          {filteredClients.map(row => <tr key={row.uuid}><td>{row.contract_number}</td><td className="client-name">{row.name}</td><td>{row.product_name || '—'}</td><td>{dateOnly(row.end_date)}</td><td>{money(row.current_balance)}</td><td><div className="button-row"><button type="button" className="button small" disabled={expedienteBusy || expedienteLocationDirty || Object.values(pdfTransfers).some(transfer => transfer.busy)} onClick={() => resumeContract(row)}>{resumingClient === row.uuid ? 'Abriendo…' : 'Abrir expediente'}</button><button type="button" className="button secondary small" onClick={() => viewClientDocuments(row)}>Ver archivos</button></div></td><td>{row.contract_document_uuid ? <><div className="button-row"><button type="button" className="button secondary small" disabled={Boolean(pdfTransfers[row.contract_uuid]?.busy) || (createdContract?.contract_uuid === row.contract_uuid && expedientePdfBlocked) || savingLocation} onClick={() => openContractPdf(row.contract_uuid, row.contract_number)}>{row.signature_status === 'firmado' ? 'Ver firmado' : 'Ver pendiente'}</button><button type="button" className="button secondary small" disabled={Boolean(pdfTransfers[row.contract_uuid]?.busy) || (createdContract?.contract_uuid === row.contract_uuid && expedientePdfBlocked) || savingLocation} onClick={() => downloadContractPdf(row.contract_uuid, row.contract_number)}>Descargar expediente</button></div>{!(createdContract?.contract_uuid === row.contract_uuid && expedientePdfBlocked) && <PdfTransferStatus transfer={pdfTransfers[row.contract_uuid]} />}</> : '—'}</td><td>{clientLocationPoint(row) ? <a className="map-link" href={clientLocationPath(row.uuid)} target="_blank" rel="noreferrer" referrerPolicy="no-referrer">📍 Ver mapa</a> : 'Sin ubicación'}</td><td><select aria-label={`Cobrador de ${row.name}`} value={row.collector_uuid} onChange={e => reassign(row, e.target.value)}>{collectors.map(user => <option key={user.uuid} value={user.uuid}>{user.name}</option>)}</select></td></tr>)}
        </tbody></table></div>}
      </>}
    </section>
    {clientDocuments && <section className="panel admin-list-panel"><div className="heading-row"><div><p className="eyebrow">Expediente {clientDocuments.client.contract_number}</p><h2>Archivos de {clientDocuments.client.name}</h2></div><button type="button" className="button secondary" onClick={() => setClientDocuments(null)}>Cerrar</button></div>{clientDocuments.rows.length ? <ul className="client-document-list">{clientDocuments.rows.map(file => <li key={file.uuid}><span>{file.document_type === 'ine' ? `INE · ${file.document_side === 'front' ? 'frente' : 'reverso'}` : 'Comprobante de domicilio'} · {file.file_name}</span><button type="button" className="button secondary small" onClick={() => downloadClientDocument(clientDocuments.client.uuid, file)}>Descargar</button></li>)}</ul> : <p className="muted">No hay archivos adjuntos en este expediente.</p>}</section>}
  </>
}
