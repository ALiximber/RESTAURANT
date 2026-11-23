import { useState, useRef } from 'react';
import type { Order } from '../../shared/orders';
import type { Division } from '../../shared/split';
import { allocateBill } from '../../domain/split-bill';
import { Button } from '../components/ui/button';
import { SelectField, Field } from '../components/ui/field';
import { desktop, unwrap } from '../lib/api';
import { currency, message } from './cash-common';

export function SplitEditor({ order, saved }: { order: Order; saved: () => void }) {
  const [mode, setMode] = useState<'equal' | 'items'>('equal'),
    [count, setCount] = useState(2);
  const [assign, setAssign] = useState<Record<string, number[]>>({}),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const intent = useRef({ signature: '', id: '' }),
    lock = useRef(false);
  const allocations = order.lines.map((l) => ({
    lineId: l.id,
    quantities: Array.from({ length: count }, (_, i) => assign[l.id]?.[i] ?? 0),
  }));
  const division: Division = mode === 'equal' ? { mode, count } : { mode, count, allocations };
  let amounts: number[] = [],
    hint = '';
  try {
    amounts = allocateBill(order, division).map((p) => p.total);
  } catch (e) {
    hint = message(e);
  }
  async function confirm() {
    if (lock.current || !amounts.length) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const signature = JSON.stringify([order.version, division]);
      if (signature !== intent.current.signature) intent.current = { signature, id: crypto.randomUUID() };
      unwrap(
        await desktop().splitBill({
          orderId: order.id,
          version: order.version,
          division,
          confirmed: true,
          requestId: intent.current.id,
        }),
      );
      saved();
    } catch (e) {
      setError(message(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <details className="split-editor">
      <summary>Dividir cuenta</summary>
      <fieldset disabled={busy}>
        <SelectField
          label="Distribución"
          value={mode}
          onChange={(e) => setMode(e.target.value as typeof mode)}
        >
          <option value="equal">Partes iguales</option>
          <option value="items">Por productos</option>
        </SelectField>
        <SelectField
          label="Número de subcuentas"
          value={count}
          onChange={(e) => setCount(Number(e.target.value))}
        >
          {Array.from({ length: 31 }, (_, i) => (
            <option key={i} value={i + 2}>
              {i + 2}
            </option>
          ))}
        </SelectField>
        {mode === 'items' &&
          order.lines.map((l, index) => (
            <section key={l.id}>
              <strong>
                {l.quantity} × {l.name}
              </strong>
              <p>{[l.variant?.name, ...l.extras.map((x) => x.name), l.note].filter(Boolean).join(' · ')}</p>
              <div className="split-quantities">
                {allocations[index]!.quantities.map((qty, i) => (
                  <Field
                    key={i}
                    label={'Cuenta ' + (i + 1) + ' · ' + l.name}
                    type="number"
                    min={0}
                    max={l.quantity}
                    value={qty || ''}
                    placeholder="0"
                    onChange={(e) => {
                      const next = [...allocations[index]!.quantities];
                      next[i] = Math.max(0, Math.min(l.quantity, Math.trunc(Number(e.target.value) || 0)));
                      setAssign({ ...assign, [l.id]: next });
                    }}
                  />
                ))}
              </div>
            </section>
          ))}
        {hint ? (
          <p>{hint}</p>
        ) : (
          <ul>
            {amounts.map((n, i) => (
              <li key={i}>
                Subcuenta {i + 1} · {currency(n)}
              </li>
            ))}
          </ul>
        )}
        <p>Al confirmar, los importes y las asignaciones quedan fijos.</p>
        {error && <p role="alert">{error}</p>}
        <Button disabled={!amounts.length || busy} onClick={() => void confirm()}>
          Confirmar división
        </Button>
      </fieldset>
    </details>
  );
}
