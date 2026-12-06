export function resetPayload(contract, selection, reason, confirmation) {
  const signed = contract?.signature_status === 'firmado' || Boolean(contract?.has_holder_signature)
  const resetPromoter = Boolean(selection.promoter)
  const resetLocation = Boolean(selection.location)
  const resetHolder = Boolean(selection.holder || (signed && (resetPromoter || resetLocation)))
  if (!resetHolder && !resetPromoter && !resetLocation) throw new Error('Selecciona qué necesitas retirar del expediente.')
  if (reason.trim().length < 10 || reason.trim().length > 1000) throw new Error('Describe el motivo con entre 10 y 1000 caracteres.')
  if (confirmation.trim() !== contract?.contract_number) throw new Error('Escribe exactamente el número de contrato para confirmar.')
  if (!/^[a-f0-9]{64}$/.test(contract?.document_sha256 || '')) throw new Error('Actualiza el expediente antes de confirmar este cambio.')
  return { reset_holder_signature: resetHolder, reset_promoter_signature: resetPromoter, reset_location: resetLocation,
    reason: reason.trim(), confirmation_contract_number: confirmation.trim(), expected_document_sha256: contract.document_sha256 }
}
