import { useRef, useState } from 'react';
import { parsePesos } from '../../domain/money';
import { type CashAction, type CashEntry, kindNames, bucketNames } from '../../shared/cash';
import { desktop, unwrap } from '../lib/api';
import { Button } from '../components/ui/button';

const whole = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 });
export function currency(cents: number) {
  const n = BigInt(cents),
    abs = n < 0n ? -n : n;
  return (n < 0n ? '−$' : '$') + whole.format(abs / 100n) + '.' + String(abs % 100n).padStart(2, '0');
}
export function decimal(cents: number) {
  const n = BigInt(cents);
  return String(n / 100n) + '.' + String(n % 100n).padStart(2, '0');
}
export function preview(value: string) {
  try {
    return parsePesos(value);
  } catch {
    return null;
  }
}
export const message = (e: unknown) => (e instanceof Error ? e.message : 'No se pudo consultar la caja.');
export const folio = (n: number) => 'P-' + String(n).padStart(6, '0');
export function useCashMutation() {
  const locked = useRef(false),
    intent = useRef({ signature: '', id: '' });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function submit(create: () => CashAction, confirmed: (sessionId: string) => void) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const action = create(),
        signature = JSON.stringify(action);
      if (intent.current.signature !== signature) intent.current = { signature, id: crypto.randomUUID() };
      const receipt = unwrap(await desktop().cashWrite({ requestId: intent.current.id, action }));
      confirmed(receipt.sessionId);
    } catch (e) {
      setError(message(e));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return { busy, error, submit };
}
export function EntryList({
  entries,
  onCorrect,
}: {
  entries: CashEntry[];
  onCorrect?: (e: CashEntry) => void;
}) {
  if (!entries.length) return <p>Esta consulta aún no tiene movimientos.</p>;
  return (
    <ul className="cash-entries">
      {entries.map((e) => (
        <li key={e.id}>
          <div>
            <strong>
              {kindNames[e.kind]} · {bucketNames[e.bucket]}
            </strong>
            <b>{currency(e.amount)}</b>
          </div>
          <small>
            {e.folio ? folio(e.folio) + ' · ' : ''}
            {e.actor} · {new Date(e.created).toLocaleString('es-MX')}
          </small>
          {e.received !== null && (
            <small>
              Recibido {currency(e.received)} · Cambio {currency(e.changeDue ?? 0)}
            </small>
          )}
          {e.reference && <small>Referencia {e.reference}</small>}
          {e.reason && <small>Motivo · {e.reason}</small>}
          <details>
            <summary>Detalle del movimiento</summary>
            <small>Operación {e.id}</small>
            <small>Sesión {e.sessionId}</small>
            {e.original && <small>Movimiento original {e.original}</small>}
            {e.corrected && <small>Corrección {e.corrected}</small>}
          </details>
          {onCorrect && !e.original && !e.corrected && (
            <Button variant="ghost" onClick={() => onCorrect(e)}>
              Corregir movimiento
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
