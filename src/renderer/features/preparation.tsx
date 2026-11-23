import { createPortal } from 'react-dom';
import { folio } from './cash-common';
import { useState, useEffect, useRef } from 'react';
import type { Identity } from '../../shared/auth';
import type { Order } from '../../shared/orders';
import {
  prepNames,
  type PrepAction,
  type PrepPage,
  type PrepLine,
  type PrepEvent,
} from '../../shared/preparation';
import { desktop, unwrap } from '../lib/api';
import { Button } from '../components/ui/button';
import './preparation.css';

const message = (e: unknown) => (e instanceof Error ? e.message : 'No se pudo consultar la preparación.');
const date = (iso: string) => new Date(iso).toLocaleString('es-MX');
const eventNames: Record<string, string> = {
  send: 'Envío',
  advance: 'Cambio de estado',
  request: 'Solicitud',
  amend: 'Corrección',
  cancel: 'Cancelación',
  dismiss: 'Solicitud rechazada',
};
export function History({ line }: { line: PrepLine }) {
  const [page, setPage] = useState(0),
    [rows, setRows] = useState<PrepEvent[]>([]),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    desktop()
      .prepEvents({ lineId: line.id, page })
      .then(unwrap)
      .then((r) => {
        if (live) {
          setRows(r);
          setError('');
        }
      })
      .catch((e) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, [line.id, line.version, page]);
  return (
    <>
      <ol>
        {rows.map((r, i) => (
          <li key={i}>
            <strong>{eventNames[r.kind]}</strong> · {r.actor} · {date(r.at)}
            {r.detail.to && <> · {prepNames[r.detail.to as keyof typeof prepNames]}</>}
            {r.detail.reason && <div>{r.detail.reason}</div>}
            {r.kind === 'amend' && (
              <div>
                {r.detail.oldNote || 'Sin nota'} → {r.detail.note || 'Sin nota'}
              </div>
            )}
            {r.kind === 'cancel' && (
              <div>{r.detail.deduct ? 'Unidades descontadas del pedido' : 'Sin ajuste a la cuenta'}</div>
            )}
          </li>
        ))}
      </ol>
      {error && <p role="alert">{error}</p>}
      {page > 0 && (
        <Button variant="ghost" onClick={() => setPage(page - 1)}>
          Cambios recientes
        </Button>
      )}
      {rows.length === 25 && (
        <Button variant="ghost" onClick={() => setPage(page + 1)}>
          Cambios anteriores
        </Button>
      )}
    </>
  );
}
function Item({
  line,
  identity,
  write,
  busy,
}: {
  line: PrepLine;
  identity: Identity;
  write: (a: PrepAction) => Promise<boolean>;
  busy: boolean;
}) {
  const [history, setHistory] = useState(false),
    [action, setAction] = useState(''),
    [editVersion, setEditVersion] = useState(line.version),
    [reason, setReason] = useState(''),
    [note, setNote] = useState(''),
    [deduct, setDeduct] = useState(false);
  const can = (p: Identity['permissions'][number]) => identity.permissions.includes(p),
    closed = ['delivered', 'cancelled'].includes(line.state),
    base = { lineId: line.id, version: line.version };
  const target = line.state === 'waiting' ? 'cooking' : line.state === 'cooking' ? 'ready' : 'delivered';
  async function submit() {
    let a: Extract<PrepAction,{reason:string}>;
    if (action === 'amend') a = { ...base, version:editVersion, type: 'amend', reason, note };
    else if (action === 'cancel') a = { ...base, version:editVersion, type: 'cancel', reason, deduct };
    else if (action === 'request' || action === 'dismiss') a = { ...base, version:editVersion, type: action, reason };
    else return;
    if (await write(a)) {
      setAction('');
      setReason('');
      setDeduct(false);
    }
  }
  return (
    <li className="prep-item">
      <div className="prep-head">
        <strong>
          {line.quantity} × {line.snapshot.name}
        </strong>
        <span className={'prep-state ' + line.state}>{prepNames[line.state]}</span>
      </div>
      {(line.snapshot.variant || line.snapshot.extras.length > 0) && (
        <p>{[line.snapshot.variant, ...line.snapshot.extras].filter(Boolean).join(' · ')}</p>
      )}
      {line.note && <p>Instrucción: {line.note}</p>}
      {line.note !== line.snapshot.note && (
        <small>Instrucción original: {line.snapshot.note || 'Sin nota'}</small>
      )}
      {line.request && <p>Solicitud pendiente: {line.request}</p>}
      <div className="prep-actions">
        {!closed && !line.request && can(target === 'delivered' ? 'prep.serve' : 'prep.cook') && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void write({ ...base, type: 'advance', target })}
          >
            {target === 'cooking'
              ? 'Iniciar preparación'
              : target === 'ready'
                ? 'Marcar listo'
                : 'Marcar entregado'}
          </Button>
        )}
        {!closed && can('prep.serve') && (
          <label>
            Modificar artículo
            <select
              disabled={busy}
              aria-label={'Operación para ' + line.snapshot.name}
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setEditVersion(line.version);
                setNote(line.note);
                setReason('');
                setDeduct(false);
              }}
            >
              <option value="">Elegir operación</option>
              {!line.request && <option value="request">Solicitar corrección o cancelación</option>}
              {can('prep.manage') && (
                <>
                  {line.state !== 'ready' && <option value="amend">Corregir instrucción</option>}
                  <option value="cancel">Cancelar preparación</option>
                  {line.request && <option value="dismiss">Rechazar solicitud</option>}
                </>
              )}
            </select>
          </label>
        )}
        {identity.user.role !== 'cashier' && (
          <Button variant="ghost" aria-expanded={history} onClick={() => setHistory(!history)}>
            Historial de cambios
          </Button>
        )}
      </div>
      {action && !closed && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label>
            Motivo
            <input required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          {action === 'amend' && (
            <label>
              Nueva instrucción
              <input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          )}
          {action === 'cancel' && (
            <label>
              <input type="checkbox" checked={deduct} onChange={(e) => setDeduct(e.target.checked)} />{' '}
              Descontar estas unidades de la cuenta abierta sin cobros
            </label>
          )}
          {editVersion !== line.version && (
            <p role="alert">
              El artículo cambió. Vuelve a elegir la operación para revisar la versión actual.
            </p>
          )}
          <Button type="submit" disabled={busy || !reason.trim() || editVersion !== line.version}>
            Confirmar operación
          </Button>
        </form>
      )}
      {history && <History line={line} />}
    </li>
  );
}
export function PrepPanel({
  identity,
  order,
  onOrder,
  sendTarget,
}: {
  identity: Identity;
  order?: Order;
  sendTarget?: HTMLDivElement | null;
  onOrder?: (order: Order) => void;
}) {
  const [page, setPage] = useState(0),
    [active, setActive] = useState(!order),
    [data, setData] = useState<PrepPage>(),
    [rev, refresh] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [readError, setReadError] = useState(''),
    [notice, setNotice] = useState('');
  const locked = useRef(false),
    mounted = useRef(true),
    retry = useRef<{ requestId: string; action: PrepAction } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let live = true,
      running = false;
    const read = async () => {
      if (running) return;
      running = true;
      try {
        const r = unwrap(await desktop().prepPage({ orderId: order?.id, page, active }));
        if (live) {
          setData(r);
          setReadError('');
        }
      } catch (e) {
        if (live) {
          setData(undefined);
          setReadError(message(e));
        }
      } finally {
        running = false;
      }
    };
    const off=desktop().onKitchenChange(()=>refresh(n=>n+1));
    void read();
    const timer = setInterval(() => void read(), 5000);
    return () => {
      live = false;
      off();clearInterval(timer);
    };
  }, [order?.id, order?.version, page, active, rev]);
  async function write(action: PrepAction) {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const cmd =
        JSON.stringify(retry.current?.action) === JSON.stringify(action)
          ? retry.current!
          : { action, requestId: crypto.randomUUID() };
      retry.current = cmd;
      unwrap(await desktop().prepWrite(cmd));
      retry.current = null;
      if (!mounted.current) return true;
      setNotice(action.type === 'send' ? 'Comanda registrada.' : 'Cambio registrado.');
      if (action.type === 'send') setPage(0);
      return true;
    } catch (e) {
      if (mounted.current) setError(message(e));
      return false;
    } finally {
      try {
        const latestPage=unwrap(await desktop().prepPage({orderId:order?.id,page,active}));
        if(mounted.current){setData(latestPage);setReadError('');}
        if (order && onOrder) {
          const latest = unwrap(await desktop().getOrder(order.id));
          if (mounted.current) onOrder(latest);
        }
      } catch (e) {
        if (mounted.current) setReadError(message(e));
      }
      locked.current = false;
      if (mounted.current) {
        refresh((n) => n + 1);
        setBusy(false);
      }
    }
  }
  const pending =
    order && data
      ? order.lines
          .map((l) => ({ id: l.id, name: l.name, n: l.quantity - (data.sent[l.id] ?? 0) }))
          .filter((l) => l.n > 0)
      : [];
  return (
    <section
      className={'prep-panel ' + (order ? 'prep-pos' : 'prep-board')}
      aria-label="Seguimiento de preparación"
    >
      {order ? <h3>Comandas del pedido</h3> : <h1>Comandas</h1>}
      {sendTarget &&
        order &&
        identity.permissions.includes('prep.send') &&
        order.state === 'open' &&
        createPortal(
          <div className="prep-send">
            <strong>Pendientes de envío</strong>
            {!data ? (
              <p>Consultando…</p>
            ) : pending.length ? (
              <ul>
                {pending.map((l) => (
                  <li key={l.id}>
                    {l.n} × {l.name}
                  </li>
                ))}
              </ul>
            ) : (
              <p>Todos los artículos están enviados.</p>
            )}
            <Button
              disabled={!pending.length || busy || !!readError}
              onClick={() => void write({ type: 'send', orderId: order.id, version: order.version })}
            >
              Enviar comanda
            </Button>
            {notice === 'Comanda registrada.' && <p role="status">{notice}</p>}
          </div>,
          sendTarget,
        )}
      {!order && (
        <label className="prep-filter">
          Mostrar
          <select
            value={active ? 'active' : 'all'}
            onChange={(e) => {
              setPage(0);
              setActive(e.target.value === 'active');
            }}
          >
            <option value="active">Comandas activas</option>
            <option value="all">Todas las comandas</option>
          </select>
        </label>
      )}
      {notice && !(sendTarget && notice === 'Comanda registrada.') && <p role="status">{notice}</p>}
      {(error || readError) && <p role="alert">{error || readError}</p>}
      {data?.batches.length === 0 && (
        <p>{active ? 'Sin comandas activas.' : 'Sin comandas registradas.'}</p>
      )}
      <div className="prep-grid">
        {data?.batches.map((b) => (
          <article key={b.id} className="prep-card">
            <div className="prep-heading">
              <strong>
                Comanda {b.seq} · {folio(b.folio)}
              </strong>
              <small>
                {date(b.opened)} · {b.actor}
              </small>
            </div>
            <p>
              {b.currentTable === b.tableName && !b.closed ? 'Servicio' : 'Origen'}:{' '}
              {b.tableName ? [b.area, b.tableName].join(' · ') : 'Mostrador'}
            </p>
            {b.currentTable && (b.closed || b.tableName !== b.currentTable || b.area !== b.currentArea) && (
              <p>
                {b.closed ? 'Servicio cerrado en' : 'Ubicación actual'}: {b.currentArea} · {b.currentTable}
              </p>
            )}
            {b.orderNote && <p>Nota del pedido: {b.orderNote}</p>}
            <ul className="prep-lines">
              {b.lines.map((line) => (
                <Item key={line.id} line={line} identity={identity} write={write} busy={busy} />
              ))}
            </ul>
          </article>
        ))}
      </div>
      {(page > 0 || data?.more) && (
        <div className="prep-actions">
          <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>
            Más recientes
          </Button>
          <Button variant="outline" disabled={!data?.more} onClick={() => setPage(page + 1)}>
            Anteriores
          </Button>
        </div>
      )}
    </section>
  );
}
