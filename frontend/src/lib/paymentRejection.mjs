// Only these API rejections are guaranteed to precede payment insertion or
// explicitly roll back. Unknown failures must retain the operation reference.
const definitiveCodes = {
  400: new Set(['VALIDATION_ERROR', 'RECEIVABLE_REQUIRED', 'AMOUNT_EXCEEDS_RECEIVABLE']),
  404: new Set(['RECEIVABLE_NOT_FOUND', 'CLIENT_NOT_FOUND']),
  409: new Set(['CONTRACT_NOT_ACTIVE', 'NO_PENDING_RECEIVABLES']),
};

export function isDefinitivePaymentRejection(error) {
  const status = error?.response?.status;
  const detail = error?.response?.data?.error;
  if (status === 404 && detail === 'Client not found') return true;
  return Boolean(definitiveCodes[status]?.has(detail?.code));
}
