// No decimal arithmetic in monetary operations. Parse user text to safe cents.
export function parsePesos(value: string): number {
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) throw new Error('Importe inválido. Usa hasta dos decimales.');
  const [whole = '0', decimal = ''] = value.split('.');
  const cents = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) throw new Error('Importe fuera de rango.');
  return cents;
}
export function sumCents(values: readonly number[]): number {
  return values.reduce((sum, value) => {
    if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(sum + value)) throw new Error('Importe fuera de rango.');
    return sum + value;
  }, 0);
}
