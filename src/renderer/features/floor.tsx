import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Armchair,
  Check,
  CircleOff,
  Clock,
  MapPin,
  Plus,
  ReceiptText,
  Settings2,
  UsersRound,
} from 'lucide-react';
import type { Identity } from '../../shared/auth';
import type { Order } from '../../shared/orders';
import {
  tableStates,
  type Area,
  type Table,
  type FloorAction,
  type FloorPlan,
  type TableState,
} from '../../shared/floor';
import {OrderKitchenSummary} from './kitchen';
import { desktop, unwrap } from '../lib/api';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Field, SelectField } from '../components/ui/field';
import { Notification } from '../components/ui/notification';
import { currency, folio, message } from './cash-common';
import './floor.css';

type Editor =
  | { kind: 'area'; area?: Area }
  | { kind: 'table'; table?: Table }
  | { kind: 'service'; table: Table };
type Submit = (action: FloorAction) => void;
const icons = { free: Check, occupied: UsersRound, bill: ReceiptText, out: CircleOff };
function elapsed(date: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 60000));
  return minutes >= 60 ? Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min' : minutes + ' min';
}
function AreaForm({ area, submit, busy }: { area?: Area; submit: Submit; busy: boolean }) {
  const [name, setName] = useState(area?.name ?? ''),
    [description, describe] = useState(area?.description ?? ''),
    [position, sort] = useState(area?.position ?? 0),
    [active, activate] = useState(area?.active ?? true);
  return (
    <form
      className="floor-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit({
          type: 'area',
          id: area?.id ?? crypto.randomUUID(),
          version: area?.version ?? 0,
          name,
          description,
          position,
          active,
        });
      }}
    >
      <Field
        label="Nombre del área"
        required
        maxLength={60}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label="Descripción"
        maxLength={240}
        value={description}
        onChange={(e) => describe(e.target.value)}
      />
      <Field
        label="Orden de visualización"
        required
        type="number"
        min={0}
        max={9999}
        value={position}
        onChange={(e) => sort(e.target.valueAsNumber || 0)}
      />
      <label>
        <input type="checkbox" checked={active} onChange={(e) => activate(e.target.checked)} /> Área activa
      </label>
      <Button type="submit" busy={busy}>
        {area ? 'Confirmar cambios de área' : 'Crear área'}
      </Button>
    </form>
  );
}
function TableForm({
  table,
  areaId,
  areas,
  submit,
  busy,
}: {
  table?: Table;
  areaId: string;
  areas: Area[];
  submit: Submit;
  busy: boolean;
}) {
  const [name, setName] = useState(table?.name ?? ''),
    [area, select] = useState(table?.areaId ?? areaId),
    [capacity, setCapacity] = useState(table?.capacity ?? 4),
    [position, sort] = useState(table?.position ?? 0),
    [active, activate] = useState(table?.active ?? true),
    [out, setOut] = useState(table?.outOfService ?? false);
  return (
    <form
      className="floor-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit({
          type: 'table',
          id: table?.id ?? crypto.randomUUID(),
          version: table?.version ?? 0,
          name,
          capacity,
          areaId: area,
          position,
          active,
          outOfService: out,
        });
      }}
    >
      <Field
        label="Nombre o número de mesa"
        required
        maxLength={60}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <SelectField label="Área de la mesa" value={area} onChange={(e) => select(e.target.value)}>
        {areas
          .filter((a) => a.active || a.id === table?.areaId)
          .map((a) => (
            <option value={a.id} key={a.id}>
              {a.name}
            </option>
          ))}
      </SelectField>
      <div className="form-grid">
        <Field
          label="Capacidad"
          type="number"
          required
          min={1}
          max={100}
          value={capacity || ''}
          onChange={(e) => setCapacity(e.target.valueAsNumber || 0)}
        />
        <Field
          label="Posición en la cuadrícula"
          type="number"
          required
          min={0}
          max={9999}
          value={position}
          onChange={(e) => sort(e.target.valueAsNumber || 0)}
        />
      </div>
      <label>
        <input type="checkbox" checked={active} onChange={(e) => activate(e.target.checked)} /> Mesa activa
      </label>
      <label>
        <input type="checkbox" checked={out} onChange={(e) => setOut(e.target.checked)} /> Fuera de servicio
      </label>
      <Button type="submit" busy={busy}>
        {table ? 'Confirmar cambios de mesa' : 'Crear mesa'}
      </Button>
    </form>
  );
}
function Service({
  table: t,
  plan,
  identity,
  submit,
  busy,
  openPos,
}: {
  table: Table;
  plan: FloorPlan;
  identity: Identity;
  submit: Submit;
  busy: boolean;
  openPos: (id: string) => void;
}) {
  const manage = identity.permissions.includes('floor.manage'),
    serve = identity.permissions.includes('floor.serve');
  const [guests, setGuests] = useState(1),
    [waiter, setWaiter] = useState(t.waiterId ?? plan.waiters[0]?.id ?? ''),
    [link, setLink] = useState('');
  const [targetId, setTarget] = useState('');
  const destinations = plan.tables.filter((row) => row.state === 'free' && row.capacity >= (t.guests ?? 0));
  const [peerId, setPeer] = useState('');
  const peers = plan.tables.filter((row) => row.id !== t.id && row.movable);
  const peer = peers.find((row) => row.id === peerId);
  const target = destinations.find((row) => row.id === targetId);
  function occupy(e: FormEvent) {
    e.preventDefault();
    submit({
      id: t.id,
      version: t.version,
      type: 'open',
      guests,
      waiterId: waiter,
      folio: link ? Number(link) : null,
    });
  }
  const selectWaiter = (
    <SelectField
      label="Mesero asignado"
      required
      value={waiter}
      onChange={(e) => setWaiter(e.target.value)}
    >
      {plan.waiters.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
        </option>
      ))}
    </SelectField>
  );
  if (t.state === 'free')
    return (
      <form className="floor-form" onSubmit={occupy}>
        <p>Disponible · {t.capacity} plazas</p>
        <Field
          type="number"
          label="Comensales"
          min={1}
          max={t.capacity}
          required
          value={guests || ''}
          onChange={(e) => setGuests(e.target.valueAsNumber || 0)}
        />
        {selectWaiter}
        {!plan.waiters.length && (
          <p>Registra un empleado activo con el rol Mesero en Usuarios y permisos para abrir la mesa.</p>
        )}
        <details>
          <summary>Vincular pedido abierto de mostrador</summary>
          <Field
            label="Folio existente"
            type="number"
            min={1}
            value={link}
            onChange={(e) => setLink(e.target.value)}
            hint="Déjalo vacío para iniciar un pedido nuevo."
          />
        </details>
        <Button type="submit" disabled={!waiter || !serve} busy={busy}>
          Confirmar apertura
        </Button>
      </form>
    );
  return (
    <div className="floor-form">
      <p>
        {tableStates[t.state]} · {t.guests} comensales · {t.waiter}
      </p>
      {t.folio && (
        <p>
          {folio(t.folio)} · {currency(t.total ?? 0)}
        </p>
      )}
      {t.joined && <p>Servicio unido con {t.joined}. Ambas mesas se liberan al terminar el servicio.</p>}
      {t.splitRequested && !t.parts?.length && <p>División solicitada a caja</p>}
      {t.parts?.map((p) => (
        <p key={p.number}>
          Subcuenta {p.number} · {p.balance ? currency(p.balance) + ' pendiente' : 'Liquidada'}
        </p>
      ))}
      {serve && t.canRequestSplit && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => submit({ type: 'bill', id: t.id, version: t.version, split: true })}
        >
          Solicitar división a caja
        </Button>
      )}
      {t.movable && peers.length > 0 && (
        <details>
          <summary>Unir servicios de mesa</summary>
          <SelectField label="Mesa para unir" value={peerId} onChange={(e) => setPeer(e.target.value)}>
            <option value="">Seleccionar mesa ocupada</option>
            {peers.map((p) => (
              <option key={p.id} value={p.id}>
                {plan.areas.find((a) => a.id === p.areaId)?.name} · {p.name} · {folio(p.folio!)}
              </option>
            ))}
          </SelectField>
          <p>
            Los dos folios conservan sus consumos y se cobran por separado. Las mesas permanecerán juntas
            hasta concluir ambos servicios.
          </p>
          <Button
            disabled={busy || !peer}
            onClick={() =>
              peer &&
              submit({
                type: 'join',
                id: t.id,
                version: t.version,
                destination: peer.id,
                destinationVersion: peer.version,
                sourceOrderVersion: t.orderVersion!,
                destinationOrderVersion: peer.orderVersion!,
                confirmed: true,
              })
            }
          >
            Confirmar unión
          </Button>
        </details>
      )}
      {t.orderId && <OrderKitchenSummary key={t.orderId} orderId={t.orderId} />}
      {t.orderId && (
        <Button busy={busy} onClick={() => openPos(t.orderId!)}>
          Abrir pedido en POS
        </Button>
      )}
      {serve && t.state === 'occupied' && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => submit({ type: 'bill', id: t.id, version: t.version })}
        >
          Confirmar solicitud de cuenta
        </Button>
      )}
      {t.movable && (
        <details>
          <summary>Trasladar mesa</summary>
          <SelectField label="Mesa de destino" value={targetId} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Seleccionar mesa disponible</option>
            {destinations.map((row) => (
              <option key={row.id} value={row.id}>
                {plan.areas.find((a) => a.id === row.areaId)?.name} · {row.name}
              </option>
            ))}
          </SelectField>
          <Button
            disabled={!target || busy}
            onClick={() =>
              target &&
              submit({
                type: 'move',
                id: t.id,
                version: t.version,
                destination: target.id,
                destinationVersion: target.version,
              })
            }
          >
            Confirmar traslado
          </Button>
        </details>
      )}
      {manage && (
        <details>
          <summary>Cambiar mesero</summary>
          {selectWaiter}
          <Button
            variant="outline"
            disabled={busy || !waiter || waiter === t.waiterId}
            onClick={() => submit({ type: 'assign', id: t.id, version: t.version, waiterId: waiter })}
          >
            Confirmar reasignación
          </Button>
        </details>
      )}
    </div>
  );
}
export function FloorPage({ identity, onOrder }: { identity: Identity; onOrder: (o: Order) => void }) {
  const [plan, setPlan] = useState<FloorPlan | null>(null),
    [selected, select] = useState(''),
    [config, configure] = useState(false),
    [editor, edit] = useState<Editor | null>(null),
    [error, fail] = useState(''),
    [loadError, failLoad] = useState(''),
    [busy, setBusy] = useState(false),
    [revision, reload] = useState(0);
  const lock = useRef(false),
    manage = identity.permissions.includes('floor.manage'),
    serve = identity.permissions.includes('floor.serve');
  useEffect(() => {
    let live = true;
    let fetching = false;
    async function fetchPlan() {
      if (fetching) return;
      fetching = true;
      try {
        const next = unwrap(await desktop().floorPlan());
        if (live) {
          setPlan(next);
          failLoad('');
        }
      } catch (e) {
        if (live) failLoad(message(e));
      } finally {
        fetching = false;
      }
    }
    void fetchPlan();
    const off = desktop().onKitchenChange(() => void fetchPlan());
    const tick = setInterval(() => void fetchPlan(), 15000);
    return () => {
      live = false;
      off();
      clearInterval(tick);
    };
  }, [revision]);
  const retryCmd = useRef<{ requestId: string; action: FloorAction } | null>(null);
  function show(value: Editor) {
    fail('');
    edit(value);
  }
  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    fail('');
    try {
      await task();
    } catch (e) {
      fail(message(e));
    } finally {
      lock.current = false;
      setBusy(false);
      reload((n) => n + 1);
    }
  }
  const save: Submit = (action) =>
    void run(async () => {
      const cmd =
        retryCmd.current && JSON.stringify(retryCmd.current.action) === JSON.stringify(action)
          ? retryCmd.current
          : { requestId: crypto.randomUUID(), action };
      retryCmd.current = cmd;
      unwrap(await desktop().floorWrite(cmd));
      retryCmd.current = null;
      if (action.type === 'area') select(action.id);
      edit(null);
    });
  const areas = plan?.areas.filter((a) => config || a.active) ?? [],
    area = areas.find((a) => a.id === selected) ?? areas[0],
    tables = plan?.tables.filter((t) => t.areaId === area?.id && (config || t.active)) ?? [];
  return (
    <section className="floor-page">
      <header className="pos-head">
        <div>
          <h1>Plano de mesas</h1>
        </div>
        {manage && (
          <Button variant="outline" aria-pressed={config} onClick={() => configure(!config)}>
            <Settings2 size={18} />
            {config ? 'Volver al servicio' : 'Administrar plano'}
          </Button>
        )}
      </header>
      {loadError && <Notification tone="error">{loadError}</Notification>}
      {!plan && !loadError && <p role="status">Consultando mesas…</p>}
      {plan && (
        <>
          <div className="floor-areas" aria-label="Áreas del restaurante">
            {areas.map((a) => (
              <Button
                key={a.id}
                variant={a.id === area?.id ? 'default' : 'outline'}
                aria-pressed={a.id === area?.id}
                onClick={() => select(a.id)}
              >
                <MapPin size={16} />
                {a.name}
                {!a.active ? ' · Inactiva' : ''}
              </Button>
            ))}
            {config && (
              <Button variant="ghost" onClick={() => show({ kind: 'area' })}>
                <Plus size={18} />
                Nueva área
              </Button>
            )}
          </div>
          {area ? (
            <section className="panel floor-zone">
              <header>
                <div>
                  <h2>{area.name}</h2>
                  {area.description && <p>{area.description}</p>}
                </div>
                {config && (
                  <div className="pos-actions">
                    <Button variant="outline" onClick={() => show({ kind: 'area', area })}>
                      Editar área
                    </Button>
                    {area.active && (
                      <Button onClick={() => show({ kind: 'table' })}>
                        <Plus size={16} />
                        Nueva mesa
                      </Button>
                    )}
                  </div>
                )}
              </header>
              <div className="floor-summary">
                {(Object.keys(tableStates) as TableState[]).map((state) => (
                  <span key={state}>
                    {tableStates[state]} <b>{tables.filter((t) => t.state === state).length}</b>
                  </span>
                ))}
              </div>
              <div className="floor-grid">
                {tables.map((t) => {
                  const Icon = icons[t.state];
                  const allowed = config
                    ? !t.orderId && (t.state === 'free' || t.state === 'out')
                    : t.state === 'free'
                      ? serve
                      : !!t.orderId;
                  return (
                    <button
                      key={t.id}
                      className={'floor-card floor-' + t.state}
                      disabled={!allowed}
                      onClick={() =>
                        show(config ? { kind: 'table', table: t } : { kind: 'service', table: t })
                      }
                    >
                      <span className="floor-status">
                        <Icon size={16} />
                        {t.active ? tableStates[t.state] : 'Inactiva'}
                      </span>
                      <strong>{t.name}</strong>
                      {t.joined && <span>Unida con {t.joined}</span>}
                      {t.splitRequested && !t.parts?.length && <span>División solicitada</span>}
                      {!!t.parts?.length && <span>Subcuentas liquidadas {t.parts.filter(p=>p.balance===0).length} / {t.parts.length}</span>}
                      <span>
                        <Armchair size={17} />
                        {t.guests !== null
                          ? t.guests + ' / ' + t.capacity + ' comensales'
                          : t.capacity + ' plazas'}
                      </span>
                      {t.waiter && (
                        <span>
                          <UsersRound size={16} />
                          {t.waiter}
                        </span>
                      )}
                      {t.opened && (
                        <span>
                          <Clock size={16} />
                          {elapsed(t.opened)}
                          {t.total !== null && <b>{currency(t.total)}</b>}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {!tables.length && <p>Esta área aún no tiene mesas {config ? 'registradas' : 'activas'}.</p>}
            </section>
          ) : (
            <section className="panel floor-zone">
              <h2>Sin áreas activas</h2>
              <p>
                {manage
                  ? 'Crea un área y agrega sus mesas desde Administrar plano.'
                  : 'El plano estará disponible cuando se configure un área.'}
              </p>
            </section>
          )}
        </>
      )}
      <Dialog
        open={!!editor}
        title={
          editor?.kind === 'area'
            ? editor.area
              ? 'Editar área'
              : 'Nueva área'
            : editor?.kind === 'table'
              ? editor.table
                ? 'Editar mesa'
                : 'Nueva mesa'
              : (editor?.table.name ?? 'Mesa')
        }
        busy={busy}
        onClose={() => edit(null)}
      >
        {error && <Notification tone="error">{error}</Notification>}
        {editor?.kind === 'area' && <AreaForm area={editor.area} submit={save} busy={busy} />}
        {editor?.kind === 'table' && area && (
          <TableForm table={editor.table} areaId={area.id} areas={areas} submit={save} busy={busy} />
        )}
        {editor?.kind === 'service' && plan && (
          <Service
            table={editor.table}
            plan={plan}
            identity={identity}
            busy={busy}
            submit={save}
            openPos={(id) => void run(async () => onOrder(unwrap(await desktop().getOrder(id))))}
          />
        )}
      </Dialog>
    </section>
  );
}
