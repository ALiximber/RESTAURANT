import { useEffect, useState } from 'react';
import { Wallet, History, RefreshCw } from 'lucide-react';
import type { Desk, CashEntry, CashSession } from '../../shared/cash';
import { bucketNames } from '../../shared/cash';
import type { Identity } from '../../shared/auth';
import { parsePesos } from '../../domain/money';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Field, SelectField } from '../components/ui/field';
import { Notification } from '../components/ui/notification';
import { desktop, unwrap } from '../lib/api';
import { currency, message, preview, useCashMutation, EntryList } from './cash-common';
import './cash.css';

type Form = 'open' | 'close' | 'income' | 'withdrawal' | 'correct';
const titles: Record<Form, string> = {
  open: 'Abrir caja',
  close: 'Cerrar caja',
  income: 'Ingreso manual',
  withdrawal: 'Retiro autorizado',
  correct: 'Corregir movimiento',
};
function CashForm({
  form,
  desk,
  entry,
  done,
  close,
}: {
  form: Form;
  desk: Desk;
  entry: CashEntry | null;
  done: (id: string) => void;
  close: () => void;
}) {
  const free = desk.terminals.filter((t) => !t.occupied),
    selected = desk.selected;
  const [target, setTarget] = useState(
    form === 'open'
      ? (free[0]?.id ?? '')
      : form === 'correct' && selected?.closed
        ? (desk.active[0]?.id ?? '')
        : (selected?.id ?? ''),
  );
  const [amount, setAmount] = useState(''),
    [reason, setReason] = useState(''),
    [kind, setKind] = useState<'void' | 'refund'>('void'),
    [confirmed, setConfirmed] = useState(false);
  const mutation = useCashMutation(),
    counted = preview(amount);
  return (
    <Dialog open title={titles[form]} busy={mutation.busy} onClose={close}>
      <form
        className="cash-form"
        onSubmit={(e) => {
          e.preventDefault();
          void mutation.submit(() => {
            if (form === 'open') return { type: 'open', terminalId: target, opening: parsePesos(amount) };
            const s = desk.active.find((x) => x.id === target);
            if (!s) throw Error('Selecciona una sesión abierta.');
            const base = { sessionId: s.id, version: s.version };
            if (form === 'close') return { ...base, type: 'close', counted: parsePesos(amount) };
            if (form === 'correct') {
              if (!entry || !confirmed) throw Error('Confirma la corrección.');
              return { ...base, type: kind, original: entry.id, reason, confirmed: true };
            }
            return { ...base, type: form, amount: parsePesos(amount), reason };
          }, done);
        }}
      >
        {mutation.error && <Notification tone="error">{mutation.error}</Notification>}
        <fieldset disabled={mutation.busy}>
          {form === 'open' ? (
            <SelectField
              label="Caja o terminal"
              required
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              {free.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </SelectField>
          ) : form === 'correct' ? (
            <>
              <SelectField
                label="Registrar corrección en"
                required
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              >
                {desk.active
                  .filter((s) => selected?.closed || s.id === selected?.id)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.terminal} · {s.employee}
                    </option>
                  ))}
              </SelectField>
              <p>
                Movimiento original · {entry && bucketNames[entry.bucket]} ·{' '}
                <strong>{currency(entry?.amount ?? 0)}</strong>
              </p>
              <SelectField
                label="Operación correctiva"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as 'void' | 'refund');
                  setConfirmed(false);
                }}
              >
                <option value="void">Anular registro incorrecto</option>
                {entry?.kind === 'payment' && <option value="refund">Registrar devolución manual</option>}
              </SelectField>
            </>
          ) : (
            <strong>
              {selected?.terminal} · {selected?.employee}
            </strong>
          )}
          {form === 'close' && (
            <p>
              Efectivo esperado <strong>{currency(desk.summary!.expected)}</strong>
            </p>
          )}
          {form !== 'correct' && (
            <Field
              label={
                form === 'close'
                  ? 'Efectivo contado (MXN)'
                  : form === 'open'
                    ? 'Fondo inicial (MXN)'
                    : 'Importe (MXN)'
              }
              inputMode="decimal"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          )}
          {form === 'close' && counted !== null && (
            <p>
              Diferencia de caja <strong>{currency(counted - desk.summary!.expected)}</strong>
            </p>
          )}
          {['correct', 'withdrawal', 'income'].includes(form) && (
            <Field
              label="Motivo"
              maxLength={200}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
          {form === 'correct' && (
            <label className="cash-check">
              <input
                type="checkbox"
                required
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              {kind === 'refund'
                ? 'Confirmo que la devolución ya se realizó manualmente.'
                : 'Confirmo la anulación por el importe íntegro del registro.'}
            </label>
          )}
          <div className="pos-actions">
            <Button type="submit" disabled={!target} busy={mutation.busy}>
              Confirmar{' '}
              {form === 'open'
                ? 'apertura'
                : form === 'close'
                  ? 'cierre'
                  : form === 'correct'
                    ? 'corrección'
                    : 'movimiento'}
            </Button>
            <Button variant="ghost" onClick={close}>
              Cancelar
            </Button>
          </div>
        </fieldset>
      </form>
    </Dialog>
  );
}
function SessionName({ s }: { s: CashSession }) {
  return (
    <>
      <strong>{s.terminal}</strong>
      <small>
        {s.employee} · {new Date(s.opened).toLocaleString('es-MX')}
      </small>
    </>
  );
}
export function CashPanel({ identity }: { identity: Identity }) {
  const supervisor = identity.permissions.includes('cash.supervise');
  const [data, setData] = useState<Desk | null>(null),
    [id, setId] = useState<string>(),
    [sessionsPage, setSessionsPage] = useState(0),
    [entriesPage, setEntriesPage] = useState(0),
    [revision, reload] = useState(0),
    [loading, setLoading] = useState(true);
  const [form, setForm] = useState<Form | null>(null),
    [entry, setEntry] = useState<CashEntry | null>(null);
  const [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    desktop()
      .cashDesk({ sessionId: id, sessionsPage, entriesPage })
      .then(unwrap)
      .then((v) => {
        if (live) setData(v);
      })
      .catch((e) => {
        if (live) {
          setError(message(e));
          setData(null);
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [id, sessionsPage, entriesPage, revision]);
  function select(sessionId: string) {
    setId(sessionId);
    setEntriesPage(0);
    setNotice('');
  }
  function done(sessionId: string) {
    setNotice('Operación confirmada en caja.');
    setForm(null);
    setId(sessionId);
    setSessionsPage(0);
    setEntriesPage(0);
    reload((n) => n + 1);
  }
  const s = data?.selected,
    summary = data?.summary;
  return (
    <section className="cash-page">
      <header className="pos-head">
        <h1>Caja</h1>
        <div className="pos-actions">
          <Button
            variant="outline"
            aria-label="Actualizar caja"
            disabled={loading}
            onClick={() => reload((n) => n + 1)}
          >
            <RefreshCw size={17} />
          </Button>
          <Button
            disabled={loading || !data?.terminals.some((t) => !t.occupied)}
            onClick={() => setForm('open')}
          >
            <Wallet size={18} />
            Abrir caja
          </Button>
        </div>
      </header>
      {error && <Notification tone="error">{error}</Notification>}
      {notice && <Notification>{notice}</Notification>}
      {loading && <p role="status">Consultando caja…</p>}
      {data && (
        <div className="cash-layout">
          <aside className="cash-box">
            <h2>
              <History size={18} />
              Sesiones
            </h2>
            {!data.sessions.length && <p>Aún no hay sesiones registradas.</p>}
            {data.sessions.map((row) => (
              <button
                className="cash-session"
                key={row.id}
                aria-pressed={row.id === s?.id}
                onClick={() => select(row.id)}
              >
                <SessionName s={row} />
                <small>{row.closed ? 'Cerrada' : 'Abierta'}</small>
              </button>
            ))}
            {(sessionsPage > 0 || data.sessions.length === 25) && (
              <div className="pos-actions">
                <Button disabled={!sessionsPage} onClick={() => setSessionsPage((n) => n - 1)}>
                  Anteriores
                </Button>
                <Button disabled={data.sessions.length < 25} onClick={() => setSessionsPage((n) => n + 1)}>
                  Siguientes
                </Button>
              </div>
            )}
          </aside>
          <div className="cash-body">
            {s && summary ? (
              <>
                <section className="cash-box">
                  <header className="pos-head">
                    <div>
                      <h2>
                        {s.terminal} · {s.closed ? 'Cerrada' : 'Abierta'}
                      </h2>
                      <small>
                        {s.employee} · Apertura {new Date(s.opened).toLocaleString('es-MX')}
                      </small>
                    </div>
                    {!s.closed && (
                      <Button variant="outline" disabled={loading} onClick={() => setForm('close')}>
                        Cerrar caja
                      </Button>
                    )}
                  </header>
                  <div className="cash-cards">
                    {Object.entries({
                      'Efectivo esperado': summary.expected,
                      'Fondo inicial': s.opening,
                      'Cobros en efectivo netos': summary.cash,
                      'Tarjetas externas': summary.card,
                      Transferencias: summary.transfer,
                      'Ingresos manuales': summary.income,
                      Retiros: summary.withdrawal,
                    }).map(([label, v]) => (
                      <div key={label}>
                        <small>{label}</small>
                        <strong>{currency(v)}</strong>
                      </div>
                    ))}
                  </div>
                  <p>
                    {summary.operations} movimientos · {summary.pending} pedidos con saldo asignado
                  </p>
                  {data.closure && (
                    <div className="cash-cut">
                      <strong>Corte confirmado</strong>
                      <p>
                        Contado {currency(data.closure.counted)} · Diferencia{' '}
                        {currency(data.closure.difference)}
                      </p>
                      <small>
                        {data.closure.actor} · {new Date(data.closure.created).toLocaleString('es-MX')}
                      </small>
                    </div>
                  )}
                  {!s.closed && supervisor && (
                    <div className="pos-actions">
                      <Button variant="outline" disabled={loading} onClick={() => setForm('income')}>
                        Ingreso manual
                      </Button>
                      <Button variant="outline" disabled={loading} onClick={() => setForm('withdrawal')}>
                        Retiro autorizado
                      </Button>
                    </div>
                  )}
                </section>
                <section className="cash-box">
                  <h2>Historial de movimientos</h2>
                  <EntryList
                    entries={data.entries}
                    onCorrect={
                      supervisor && data.active.length && !loading
                        ? (e) => {
                            setEntry(e);
                            setForm('correct');
                          }
                        : undefined
                    }
                  />
                  {(entriesPage > 0 || data.entries.length === 25) && (
                    <div className="pos-actions">
                      <Button disabled={!entriesPage} onClick={() => setEntriesPage((n) => n - 1)}>
                        Más recientes
                      </Button>
                      <Button
                        disabled={data.entries.length < 25}
                        onClick={() => setEntriesPage((n) => n + 1)}
                      >
                        Más antiguos
                      </Button>
                    </div>
                  )}
                </section>
              </>
            ) : (
              <div className="cash-box">
                <h2>Apertura de turno</h2>
                <p>Selecciona Abrir caja para registrar el fondo inicial y comenzar a cobrar.</p>
              </div>
            )}
          </div>
        </div>
      )}
      {form && data && (
        <CashForm form={form} desk={data} entry={entry} done={done} close={() => setForm(null)} />
      )}
    </section>
  );
}
