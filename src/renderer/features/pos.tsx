import { useEffect, useRef, useState } from 'react';
import { Star, ShoppingBag, Plus, Minus, Search, History, Utensils, Trash2 } from 'lucide-react';
import type { CatalogPage, Product } from '../../shared/catalog';
import { pageSize } from '../../shared/catalog';
import type { Identity } from '../../shared/auth';
import {
  stateNames,
  type Order,
  type Action,
  type OrderSummary,
  type Command,
  type Line,
  type OrderState,
} from '../../shared/orders';
import { desktop, unwrap } from '../lib/api';
import { Button } from '../components/ui/button';
import { Field, SelectField, TextAreaField } from '../components/ui/field';
import { Dialog } from '../components/ui/dialog';
import { Notification } from '../components/ui/notification';
import {CheckoutDialog} from './checkout';
import './pos.css';
const fmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const money = (n: number) => fmt.format(n / 100);
const folio = (n: number) => 'P-' + String(n).padStart(6, '0');
const msg = (error: unknown) => (error instanceof Error ? error.message : 'Error de operación.');
type Popup = 'history' | 'line' | 'note' | 'discount' | 'cancelled' | 'pending' | 'remove' | null;

import {OrderKitchenSummary} from './kitchen';
import {PrepPanel} from './preparation';

export function Pos({ identity,initialOrder }: { identity: Identity;initialOrder:Order|null }) {
  const [checkoutOpen,setCheckoutOpen]=useState(false);
  const [sendTarget,setSendTarget]=useState<HTMLDivElement|null>(null);
  const supervisor = identity.permissions.includes('orders.supervise');
  const [order, setOrder] = useState<Order | null>(initialOrder);
  const draftId = useRef(crypto.randomUUID() as string),
    lock = useRef(false);
  const retry = useRef<Command | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [search, setSearch] = useState(''),
    [category, setCategory] = useState(''),
    [available, setAvailable] = useState(false),
    [page, setPage] = useState(0);
  const [favOnly, setFavOnly] = useState(false);
  const favoriteKey = 'pos-favorites-' + identity.user.id;
  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const list: unknown = JSON.parse(localStorage.getItem(favoriteKey) ?? '[]');
      return Array.isArray(list) ? list.filter((v) => typeof v === 'string').slice(0, 500) : [];
    } catch {
      return [];
    }
  });
  const [catalog, setCatalog] = useState<CatalogPage>({ categories: [], products: [], total: 0 }),
    [refresh, refreshCatalog] = useState(0);
  const [selected, setSelected] = useState<Product | null>(null),
    [variant, setVariant] = useState(''),
    [extras, setExtras] = useState<string[]>([]);
  const [popup, setPopup] = useState<Popup>(null),
    [line, setLine] = useState<Line | null>(null),
    [input, setInput] = useState(''),
    [qty, setQty] = useState(1);
  const [history, setHistory] = useState<OrderSummary[]>([]),
    [historyPage, setHistoryPage] = useState(0),
    [historyState, setHistoryState] = useState<OrderState | ''>('');
  useEffect(() => {
    let live = true;
    desktop()
      .posCatalog({
        search,
        category,
        page,
        status: available ? 'available' : 'active',
        ...(favOnly ? { favorites } : {}),
      })
      .then(unwrap)
      .then((value) => {
        if (live) setCatalog(value);
      })
      .catch((e) => {
        if (live) setError(msg(e));
      });
    return () => {
      live = false;
    };
  }, [search, category, page, available, favOnly, favorites, refresh]);
  useEffect(() => {
    if (popup !== 'history') return;
    let live = true;
    desktop()
      .orderHistory({ page: historyPage, ...(historyState ? { state: historyState } : {}) })
      .then(unwrap)
      .then((rows) => {
        if (live) setHistory(rows);
      })
      .catch((e) => {
        if (live) setError(msg(e));
      });
    return () => {
      live = false;
    };
  }, [popup, historyPage, historyState]);
  const open = !order || order.state === 'open';
  const cashierTable=!!order?.serviceTable && identity.user.role==='cashier';
  const editItems = !cashierTable && open && (!order?.discountBps || supervisor);
  async function write(action: Action) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    const id = order?.id ?? draftId.current,
      version = order?.version ?? 0;
    const old = retry.current;
    const cmd =
      old && old.id === id && old.version === version && JSON.stringify(old.action) === JSON.stringify(action)
        ? old
        : { id, version, action, requestId: crypto.randomUUID() };
    retry.current = cmd;
    try {
      const saved = unwrap(await desktop().changeOrder(cmd));
      setOrder(saved);
      retry.current = null;
      setSelected(null);
      setPopup(null);
      setNotice(folio(saved.folio) + ' · Guardado');
    } catch (e) {
      setError(msg(e));
      refreshCatalog((v) => v + 1);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function choose(p: Product) {
    if (p.variants.length || p.extras.length) {
      setVariant('');
      setExtras([]);
      setSelected(p);
    } else void write({ type: 'add', productId: p.id, productVersion: p.version, variant: null, extras: [] });
  }
  function editLine(l: Line) {
    setLine(l);
    setQty(l.quantity);
    setInput(l.note);
    setPopup('line');
  }
  async function recover(id: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const saved = unwrap(await desktop().getOrder(id));
      setOrder(saved);
      draftId.current = id;
      retry.current = null;
      setPopup(null);
      setError('');
      setNotice('Pedido recuperado');
    } catch (e) {
      setError(msg(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function favorite(id: string) {
    const next = favorites.includes(id) ? favorites.filter((x) => x !== id) : [...favorites, id];
    if (next.length > 500) {
      setError('Límite de 500 favoritos.');
      return;
    }
    localStorage.setItem(favoriteKey, JSON.stringify(next));
    setFavorites(next);
    setPage(0);
  }
  return (
    <section className="pos">
      <header className="pos-head">
        <div>
          <h1>Punto de venta</h1><p>{order?.serviceTable?order.serviceTable.area+' · '+order.serviceTable.name:'Venta de mostrador'}</p>
        </div>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setHistoryPage(0);
            setPopup('history');
          }}
        >
          <History size={18} />
          Pedidos e historial
        </Button>
      </header>
      {error && (
        <Notification tone="error" onDismiss={() => setError('')}>
          {error}
        </Notification>
      )}
      <div className="pos-layout">
        <aside className="pos-nav">
          <Field
            label="Buscar producto o SKU"
            type="search"
            maxLength={100}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
          />
          <button
            aria-pressed={favOnly}
            onClick={() => {
              setFavOnly(!favOnly);
              setPage(0);
            }}
          >
            <Star size={17} />
            Favoritos
          </button>
          <label className="pos-available">
            <input
              type="checkbox"
              checked={available}
              onChange={(e) => {
                setAvailable(e.target.checked);
                setPage(0);
              }}
            />{' '}
            Solo disponibles
          </label>
          <h2>Categorías</h2>
          {[{ id: '', name: 'Todas', icon: '▫' }, ...catalog.categories].map((c) => (
            <button
              key={c.id}
              aria-pressed={category === c.id}
              onClick={() => {
                setCategory(c.id);
                setPage(0);
              }}
            >
              <span>{c.icon}</span>
              {c.name}
            </button>
          ))}
        </aside>
        <section className="pos-products">
          <h2>
            {catalog.categories.find((c) => c.id === category)?.name ?? 'Productos'}{' '}
            <small>{catalog.total}</small>
          </h2>
          <div className="pos-grid">
            {catalog.products.map((p) => (
              <article className="pos-card" key={p.id}>
                <button
                  className="pos-pick"
                  disabled={busy || !editItems || !p.available}
                  onClick={(e) => {
                    if (e.detail <= 1) choose(p);
                  }}
                >
                  {p.image ? (
                    <img alt="" src={p.image} />
                  ) : (
                    <span className="pos-placeholder">
                      <Utensils size={30} />
                    </span>
                  )}
                  <strong>{p.name}</strong>
                  <span>{money(p.price)}</span>
                  <small>
                    {!p.available
                      ? 'Agotado'
                      : p.variants.length || p.extras.length
                        ? 'Elegir opciones'
                        : 'Agregar'}
                  </small>
                </button>
                <button
                  className="pos-star"
                  aria-label={'Favorito ' + p.name}
                  aria-pressed={favorites.includes(p.id)}
                  onClick={() => favorite(p.id)}
                >
                  <Star size={17} />
                </button>
              </article>
            ))}
          </div>
          {!catalog.products.length && (
            <p>
              <Search size={17} /> Sin productos para esta selección.
            </p>
          )}
          {catalog.total > pageSize && (
            <div className="pos-actions">
              <Button disabled={!page} onClick={() => setPage(page - 1)}>
                Anterior
              </Button>
              <span>{page + 1}</span>
              <Button disabled={(page + 1) * pageSize >= catalog.total} onClick={() => setPage(page + 1)}>
                Siguiente
              </Button>
            </div>
          )}
        </section>
        <aside className="pos-ticket">
          <header>
            <ShoppingBag size={20} />
            <h2>{order ? folio(order.folio) : 'Pedido actual'}</h2>
            {order && <small>{stateNames[order.state]}</small>}
          </header>
          {!order?.lines.length && <p>Selecciona un producto para agregarlo al pedido.</p>}
          {order?.lines.map((l) => (
            <section className="pos-line" key={l.id}>
              <strong>{l.name}</strong>
              <b>{money(l.listed)}</b>
              <small>
                {[l.variant?.name, ...l.extras.map((x) => x.name)].filter(Boolean).join(' · ')}{' '}
                {money(l.unit)} c/u
              </small>
              <small>{l.note}</small>
              <div className="pos-actions">
                <Button
                  variant="outline"
                  aria-label={'Restar ' + l.name}
                  disabled={!editItems || busy || l.quantity === 1}
                  onClick={() =>
                    void write({ type: 'line', lineId: l.id, quantity: l.quantity - 1, note: l.note })
                  }
                >
                  <Minus size={16} />
                </Button>
                {l.quantity}
                <Button
                  variant="outline"
                  aria-label={'Sumar ' + l.name}
                  disabled={!editItems || busy || l.quantity >= 999}
                  onClick={() =>
                    void write({ type: 'line', lineId: l.id, quantity: l.quantity + 1, note: l.note })
                  }
                >
                  <Plus size={16} />
                </Button>
                <Button variant="ghost" disabled={!editItems || busy} onClick={() => editLine(l)}>
                  Editar
                </Button>
                <Button
                  variant="ghost"
                  aria-label={'Quitar ' + l.name}
                  disabled={!editItems || busy}
                  onClick={() => {
                    setLine(l);
                    setPopup('remove');
                  }}
                >
                  <Trash2 size={16} />
                </Button>
              </div>
            </section>
          ))}
          <div ref={setSendTarget}/>
          <dl>
            {[
              ['Subtotal', order?.subtotal],
              ['Descuento', order?.discount],
              ['Impuestos', order?.tax],
              ['Total', order?.total],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{money(Number(v ?? 0))}</dd>
              </div>
            ))}
          </dl>
          {order && (
            <>
              <small>
                {order.included ? 'Precios con impuesto incluido' : 'Impuesto agregado al precio'}
              </small>
              <p>{order.note}</p>
            </>
          )}
          <div className="pos-actions">
            {order && open && (
              <>
                <Button disabled={busy||!order.lines.length} onClick={() => setPopup('pending')}>
                  Preparar para cobro
                </Button>
                <Button
                  variant="outline"
                  disabled={busy||cashierTable}
                  onClick={() => void write({ type: 'state', state: 'suspended' })}
                >
                  Suspender
                </Button>
                <Button
                  variant="outline"
                  disabled={busy||cashierTable}
                  onClick={() => {
                    setInput(order.note);
                    setPopup('note');
                  }}
                >
                  Nota del pedido
                </Button>
                {supervisor && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setInput(String(order.discountBps / 100));
                      setPopup('discount');
                    }}
                  >
                    Descuento
                  </Button>
                )}
              </>
            )}
            {order && identity.permissions.includes('cash.work') && (order.state==='pending'||order.state==='paid') && <Button disabled={busy} onClick={()=>setCheckoutOpen(true)}>{order.state==='paid'?'Detalle de cobro':'Cobrar pedido'}</Button>}
            {order && !cashierTable && !order.cashSessionId && (order.state === 'suspended' || (order.state === 'pending' && supervisor)) && (
              <Button disabled={busy} onClick={() => void write({ type: 'state', state: 'open' })}>
                Reabrir
              </Button>
            )}
            {order && !order.cashSessionId && supervisor && order.state !== 'paid' && order.state !== 'cancelled' && (
              <Button variant="ghost" disabled={busy} onClick={() => setPopup('cancelled')}>
                Cancelar pedido
              </Button>
            )}
            {order && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  draftId.current = crypto.randomUUID();
                  setOrder(null);
                  setNotice('');
                  setError('');
                  retry.current = null;
                }}
              >
                Nuevo pedido
              </Button>
            )}
          </div>
          <small role="status">{notice}</small>
        </aside>
      </div>
      {order&&identity.user.role==='cashier'&&<OrderKitchenSummary key={order.id} orderId={order.id}/>}
{order && identity.permissions.includes('prep.read') && <PrepPanel key={order.id} sendTarget={sendTarget} identity={identity} order={order} onOrder={next=>setOrder(current=>current?.id===next.id && current.version<=next.version?next:current)}/>}
      {checkoutOpen&&order&&<CheckoutDialog id={order.id} close={()=>setCheckoutOpen(false)} onOrder={setOrder} newSale={()=>{setCheckoutOpen(false);draftId.current=crypto.randomUUID();setOrder(null);setNotice('');setError('');retry.current=null;}}/>}
      <Dialog
        open={!!selected}
        title={selected?.name ?? 'Opciones'}
        description=""
        busy={busy}
        onClose={() => setSelected(null)}
      >
        {selected && (
          <>
            <SelectField label="Variante" value={variant} onChange={(e) => setVariant(e.target.value)}>
              <option value="">Base · {money(selected.price)}</option>
              {selected.variants.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name} · {money(v.cents)}
                </option>
              ))}
            </SelectField>
            {selected.extras.map((x) => (
              <label className="pos-option" key={x.name}>
                <input
                  type="checkbox"
                  checked={extras.includes(x.name)}
                  onChange={(e) =>
                    setExtras(e.target.checked ? [...extras, x.name] : extras.filter((n) => n !== x.name))
                  }
                />
                {x.name} +{money(x.cents)}
              </label>
            ))}
            <Button
              busy={busy}
              onClick={() =>
                void write({
                  type: 'add',
                  productId: selected.id,
                  productVersion: selected.version,
                  variant: variant || null,
                  extras,
                })
              }
            >
              Agregar al pedido
            </Button>
            {error && <Notification tone="error">{error}</Notification>}
          </>
        )}
      </Dialog>
      <Dialog
        open={popup !== null}
        title={
          popup === 'history'
            ? 'Pedidos e historial'
            : popup === 'line'
              ? 'Editar artículo'
              : popup === 'discount'
                ? 'Descuento autorizado'
                : popup === 'note'
                  ? 'Observaciones del pedido'
                  : 'Confirmar operación'
        }
        description=""
        busy={busy}
        onClose={() => setPopup(null)}
      >
        {popup === 'history' ? (
          <>
            <SelectField
              label="Estado del pedido"
              value={historyState}
              onChange={(e) => {
                setHistoryState(e.target.value as OrderState | '');
                setHistoryPage(0);
              }}
            >
              <option value="">Todos</option>
              {Object.entries(stateNames).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </SelectField>
            {history.map((o) => (
              <button className="pos-history" disabled={busy} key={o.id} onClick={() => void recover(o.id)}>
                <strong>
                  {folio(o.folio)} · {stateNames[o.state]}
                </strong>
                <span>
                  {o.employee} · {new Date(o.updated).toLocaleString('es-MX')} · {money(o.total)}
                </span>
              </button>
            ))}
            {!history.length && <p>Sin pedidos.</p>}
            <div className="pos-actions">
              <Button disabled={!historyPage} onClick={() => setHistoryPage(historyPage - 1)}>
                Anterior
              </Button>
              <Button disabled={history.length < 25} onClick={() => setHistoryPage(historyPage + 1)}>
                Siguiente
              </Button>
            </div>
          </>
        ) : popup === 'note' || popup === 'line' || popup === 'discount' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (popup === 'line' && line)
                void write({ type: 'line', lineId: line.id, quantity: qty, note: input });
              else if (popup === 'note') void write({ type: 'note', note: input });
              else void write({ type: 'discount', bps: Math.round(Number(input) * 100) });
            }}
          >
            {popup === 'line' && (
              <Field
                label="Cantidad"
                type="number"
                min="1"
                max="999"
                required
                value={qty}
                onChange={(e) => setQty(Number(e.target.value))}
              />
            )}
            {popup === 'discount' ? (
              <Field
                label="Descuento (%)"
                type="number"
                step=".01"
                min="0"
                max="100"
                required
                value={input}
                onChange={(e) => setInput(e.target.value)}
              />
            ) : (
              <TextAreaField
                label="Observaciones"
                maxLength={300}
                value={input}
                onChange={(e) => setInput(e.target.value)}
              />
            )}
            <Button type="submit" busy={busy}>
              Guardar cambios
            </Button>
          </form>
        ) : (
          popup && (
            <>
              <p>
                {popup === 'remove'
                  ? 'Quitar ' + line?.name + ' de este pedido'
                  : popup === 'pending'
                    ? 'Dejar el pedido pendiente de pago'
                    : 'Cancelar definitivamente este pedido'}{' '}
                · {order && folio(order.folio)}
              </p>
              <Button
                busy={busy}
                onClick={() => {
                  if (popup === 'remove' && line) void write({ type: 'remove', lineId: line.id });
                  else if (popup === 'pending' || popup === 'cancelled')
                    void write({ type: 'state', state: popup });
                }}
              >
                Confirmar
              </Button>
            </>
          )
        )}
        {error && <Notification tone="error">{error}</Notification>}
      </Dialog>
    </section>
  );
}
