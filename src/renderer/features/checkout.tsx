import { useState, useEffect } from 'react';
import type { Checkout, Method } from '../../shared/cash';
import { bucketNames } from '../../shared/cash';
import type { Order } from '../../shared/orders';
import { parsePesos } from '../../domain/money';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Field, SelectField } from '../components/ui/field';
import { Notification } from '../components/ui/notification';
import { desktop, unwrap } from '../lib/api';
import { currency, decimal, folio, message, preview, useCashMutation, EntryList } from './cash-common';
import './cash.css';
import {ReceiptPanel} from './receipts';

export function CheckoutDialog({
  id,
  close,
  onOrder,newSale,
}: {
  id: string;
  close: () => void;
  newSale:()=>void;
  onOrder: (o: Order) => void;
}) {
  const [view, setView] = useState<Checkout | null>(null),
    [revision, reload] = useState(0),
    [loading, setLoading] = useState(true);
  const [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [session, setSession] = useState(''),
    [method, setMethod] = useState<Method>('cash'),
    [amount, setAmount] = useState(''),
    [received, setReceived] = useState(''),
    [ref, setRef] = useState(''),
    [external, setExternal] = useState(false);
  const mutation = useCashMutation();
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    desktop()
      .checkout(id)
      .then(unwrap)
      .then((v) => {
        if (!live) return;
        setView(v);
        onOrder(v.order);
        setSession(
          (s) => v.order.cashSessionId ?? (v.active.some((a) => a.id === s) ? s : (v.active[0]?.id ?? '')),
        );
        setAmount(decimal(v.balance));
        setReceived('');
        setExternal(false);
        setRef('');
      })
      .catch((e) => {
        if (live) {
          setError(message(e));
          setView(null);
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [id, revision, onOrder]);
  const applied = preview(amount),
    tender = preview(received),
    change = applied !== null && tender !== null && tender >= applied ? tender - applied : null;
  const eligible =
    view?.active.filter((s) => !view.order.cashSessionId || view.order.cashSessionId === s.id) ?? [];
  return (
    <Dialog
      open
      title={view ? 'Cobro · ' + folio(view.order.folio) : 'Cobro del pedido'}
      busy={mutation.busy}
      onClose={close}
    >
      <div className="cash-form">
        {loading && <p role="status">Consultando saldo…</p>}
        {notice && <Notification>{notice}</Notification>}
        {(error || mutation.error) && <Notification tone="error">{error || mutation.error}</Notification>}
        {view && (
          <div className="checkout-layout">
            <section className="checkout-summary" aria-label="Resumen del pedido">
              <ul className="checkout-lines">
                {view.order.lines.map((l) => (
                  <li key={l.id}>
                    <span>
                      {l.quantity} × {l.name}
                      {[l.variant?.name, ...l.extras.map((extra) => extra.name)]
                        .filter(Boolean)
                        .map((name) => ' · ' + name)
                        .join('')}
                    </span>
                    <b>{currency(l.listed)}</b>
                  </li>
                ))}
              </ul>
              <dl className="cash-totals">
                {Object.entries({
                  Subtotal: view.order.subtotal,
                  Descuento: view.order.discount,
                  Impuestos: view.order.tax,
                  'Total del pedido': view.order.total,
                  'Pagos netos': view.paid,
                  'Saldo pendiente': view.balance,
                }).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{currency(v)}</dd>
                  </div>
                ))}
              </dl>
              {view.entries.length > 0 && (
                <details>
                  <summary>Pagos y correcciones ({view.entries.length})</summary>
                  <EntryList entries={view.entries} />
                </details>
              )}
            </section>
            {view.order.state === 'paid' ? (
              <section><h3>Venta registrada correctamente</h3><strong>Pedido pagado</strong>{view.receiptId&&<ReceiptPanel id={view.receiptId}/>}<Button onClick={newSale}>Nueva venta</Button></section>
            ) : (
              view.order.state === 'pending' &&
              (!eligible.length ? (
                <p>
                  {view.order.cashSessionId
                    ? 'El saldo está asignado a otra sesión. Solicita el cobro al responsable de esa caja o a un supervisor.'
                    : 'Abre una sesión en Caja para registrar este pago.'}
                </p>
              ) : (
                <form
                  className="cash-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setNotice('');
                    void mutation.submit(
                      () => {
                        const base = {
                          orderId: id,
                          sessionId: session,
                          version: view.order.version,
                          amount: parsePesos(amount),
                        };
                        if (method === 'cash')
                          return { ...base, type: 'cash', received: parsePesos(received) };
                        if (!external) throw Error('Confirma la operación externa.');
                        return { ...base, type: method, reference: ref, externalConfirmed: true };
                      },
                      () => {
                        setLoading(true);
                        setNotice('Pago registrado en caja.');
                        reload((n) => n + 1);
                      },
                    );
                  }}
                >
                  <fieldset disabled={loading || mutation.busy}>
                    <SelectField
                      label="Sesión de cobro"
                      value={session}
                      onChange={(e) => setSession(e.target.value)}
                    >
                      {eligible.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.terminal} · {s.employee}
                        </option>
                      ))}
                    </SelectField>
                    <SelectField
                      label="Método de pago"
                      value={method}
                      onChange={(e) => {
                        setMethod(e.target.value as Method);
                        setExternal(false);
                      }}
                    >
                      {(['cash', 'card', 'transfer'] as const).map((m) => (
                        <option key={m} value={m}>
                          {bucketNames[m]}
                        </option>
                      ))}
                    </SelectField>
                    <Field
                      label="Importe a aplicar (MXN)"
                      required
                      inputMode="decimal"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      hint="Para un pago mixto, registra cada parte con su método."
                    />
                    {method === 'cash' ? (
                      <>
                        <Field
                          label="Efectivo recibido (MXN)"
                          required
                          inputMode="decimal"
                          value={received}
                          onChange={(e) => setReceived(e.target.value)}
                        />
                        <p>
                          Cambio a devolver <strong>{change === null ? '—' : currency(change)}</strong>
                        </p>
                      </>
                    ) : (
                      <>
                        <Field
                          label="Referencia externa (opcional)"
                          maxLength={100}
                          value={ref}
                          onChange={(e) => setRef(e.target.value)}
                        />
                        <label className="cash-check">
                          <input
                            type="checkbox"
                            required
                            checked={external}
                            onChange={(e) => setExternal(e.target.checked)}
                          />
                          Confirmo que el pago se realizó por el medio externo.
                        </label>
                      </>
                    )}
                    <Button
                      type="submit"
                      busy={mutation.busy}
                      disabled={!eligible.some((s) => s.id === session)}
                    >
                      Confirmar pago
                    </Button>
                  </fieldset>
                </form>
              ))
            )}
          </div>
        )}
        <div className="pos-actions">
          <Button variant="outline" disabled={mutation.busy || loading} onClick={() => reload((n) => n + 1)}>
            Actualizar saldo
          </Button>
          <Button variant="ghost" disabled={mutation.busy} onClick={close}>
            {view?.order.state === 'paid' ? 'Terminar' : 'Salir del cobro'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
