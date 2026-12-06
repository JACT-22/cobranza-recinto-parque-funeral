const iso = date => [
  date.getUTCFullYear(),
  String(date.getUTCMonth() + 1).padStart(2, '0'),
  String(date.getUTCDate()).padStart(2, '0'),
].join('-');

export function installmentAmountsFor({ financedCents, installmentCount }) {
  if (!Number.isSafeInteger(financedCents) || financedCents < 0 ||
      !Number.isSafeInteger(installmentCount) || installmentCount < 1) {
    throw new Error('El importe y el número de cuotas no son válidos.');
  }
  const baseCents = Math.floor(financedCents / installmentCount);
  return Array.from({ length: installmentCount }, (_, index) =>
    index === installmentCount - 1
      ? financedCents - baseCents * (installmentCount - 1)
      : baseCents);
}

export function dueDatesFor({ startDate, frequency, installmentCount }) {
  if (frequency === 'cash') return [startDate];
  const [year, month, day] = startDate.split('-').map(Number);
  if (frequency === 'monthly') {
    return Array.from({ length: installmentCount }, (_, index) => iso(new Date(Date.UTC(year, month - 1 + index + 1, 0))));
  }
  const dates = [];
  let offset = 0;
  while (dates.length < installmentCount && offset < 241) {
    const currentMonth = new Date(Date.UTC(year, month - 1 + offset, 1));
    const endDay = new Date(Date.UTC(currentMonth.getUTCFullYear(), currentMonth.getUTCMonth() + 1, 0)).getUTCDate();
    for (const dueDay of [15, endDay]) {
      const candidate = new Date(Date.UTC(currentMonth.getUTCFullYear(), currentMonth.getUTCMonth(), dueDay));
      const candidateIso = iso(candidate);
      if (candidateIso >= startDate && (!dates.length || dates.at(-1) !== candidateIso)) dates.push(candidateIso);
      if (dates.length === installmentCount) break;
    }
    offset += 1;
  }
  if (dates.length !== installmentCount) throw new Error('No se pudo completar el calendario quincenal.');
  return dates;
}
