import { useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  ChefHat,
  Clock,
  Maximize,
  Minimize,
  Moon,
  Sun,
  MonitorUp,
  Settings2,
} from 'lucide-react';
import { desktop, isSecondaryLanClient, unwrap } from '../lib/api';
import { Button } from '../components/ui/button';
import { useAuth } from './auth/auth-boundary';
import { History } from './preparation';
import { KitchenSettings } from './kitchen-settings';
import { folio, message } from './cash-common';
import { prepNames, type PrepAction } from '../../shared/preparation';
import {
  minutesSince,
  urgency,
  isNewArrival,
  type Board,
  type BoardQuery,
  type ReadySummary,
} from '../../shared/kitchen';
import bellUrl from './kitchen-bell.wav?url';
import './kitchen.css';

const defaultQuery: BoardQuery = { state: 'active', station: 'all', page: 0 };
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
export function OrderKitchenSummary({ orderId }: { orderId: string }) {
  const [rows, setRows] = useState<ReadySummary[]>([]),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true,
      revision = 0;
    async function read() {
      const n = ++revision;
      try {
        const result = unwrap(await desktop().kdsSummary(orderId));
        if (live && n === revision) {
          setRows(result);
          setError('');
        }
      } catch (e) {
        if (live && n === revision) {
          setRows([]);
          setError(message(e));
        }
      }
    }
    void read();
    const off = desktop().onKitchenChange(() => void read());
    return () => {
      live = false;
      off();
    };
  }, [orderId]);
  return error ? (
    <p role="alert">{error}</p>
  ) : rows.length ? (
    <section aria-label="Estado de cocina">
      <strong>Cocina</strong>
      <p>{rows.map((r) => prepNames[r.state] + ' · ' + r.units).join(' / ')}</p>
    </section>
  ) : null;
}
export function KitchenScreen({ dedicated = false }: { dedicated?: boolean }) {
  const secondary = isSecondaryLanClient();
  const { identity, refresh } = useAuth(),
    canCook = identity.permissions.includes('prep.cook');
  const [query, setQuery] = useState<BoardQuery>(defaultQuery),
    [board, setBoard] = useState<Board>(),
    [error, fail] = useState(''),
    [notice, notify] = useState(''),
    [busy, setBusy] = useState(false),
    [revision, reload] = useState(0),
    [now, tick] = useState(Date.now),
    [config, configure] = useState(false),
    [full, fullscreen] = useState(false),
    [history, showHistory] = useState('');
  const sound = board?.alerts.sound ?? false,
    visual = board?.alerts.visual ?? true;
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  function toggleTheme() {
    const value = !dark;
    document.documentElement.classList.toggle('dark', value);
    localStorage.setItem('mesacloud-theme', value ? 'dark' : 'light');
    setDark(value);
  }
  const panel = useRef<HTMLElement>(null),
    audio = useRef<HTMLAudioElement>(null),
    watermark = useRef<{ station: string; value: number } | null>(null),
    lock = useRef(false);
  async function setAlert(kind: 'sound' | 'visual', enabled: boolean) {
    if (!board || lock.current) return;
    lock.current = true;
    setBusy(true);
    fail('');
    try {
      unwrap(await desktop().kdsAlerts({ kind, enabled, version: board.alerts.version }));
      if (kind === 'visual' && !enabled) notify('');
      if (kind === 'sound' && enabled && audio.current) {
        audio.current.currentTime = 0;
        await audio.current.play();
      }
    } catch (e) {
      fail(message(e));
    } finally {
      lock.current = false;
      setBusy(false);
      reload((v) => v + 1);
    }
  }
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    const changed = () => fullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', changed);
    return () => {
      clearInterval(timer);
      document.removeEventListener('fullscreenchange', changed);
    };
  }, []);
  useEffect(() => {
    if (!canCook) return;
    let live = true,
      n = 0;
    const read = async () => {
      const request = ++n;
      try {
        const result = unwrap(await desktop().kdsBoard(query));
        if (!live || request !== n) return;
        const previous = watermark.current;
        watermark.current = { station: query.station, value: result.latest };
        if (isNewArrival(previous?.station === query.station ? previous.value : null, result.latest)) {
          if (result.alerts.visual) notify('Nueva comanda recibida');
          if (result.alerts.sound && audio.current) {
            audio.current.currentTime = 0;
            void audio.current
              .play()
              .catch(() => fail('Activa el sonido desde esta pantalla para escuchar el aviso.'));
          }
        }
        setBoard(result);
      } catch (e) {
        if (live && n === request) {
          setBoard(undefined);
          fail(message(e));
        }
      }
    };
    const off = desktop().onKitchenChange(() => void read());
    void read();
    const timer = setInterval(() => void read(), 30000);
    return () => {
      live = false;
      off();
      clearInterval(timer);
    };
  }, [query, canCook, revision]);
  async function run(action: PrepAction) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    fail('');
    try {
      unwrap(await desktop().prepWrite({ requestId: crypto.randomUUID(), action }));
    } catch (e) {
      fail(message(e));
    } finally {
      lock.current = false;
      setBusy(false);
      reload((v) => v + 1);
    }
  }
  function filter(part: Partial<BoardQuery>) {
    setBoard(undefined);
    notify('');
    fail('');
    setQuery((q) => ({ ...q, page: 0, ...part }));
  }
  async function expand() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await panel.current?.requestFullscreen();
    } catch (e) {
      fail(message(e));
    }
  }
  const logout = async () => {
    try {
      unwrap(await desktop().logout());
      await refresh();
    } catch (e) {
      fail(message(e));
    }
  };
  if (!canCook)
    return (
      <section className="kds">
        <h1>Cocina</h1>
        <p>Inicia sesión con una cuenta de cocina o supervisión.</p>
        <Button onClick={() => void logout()}>Cerrar sesión</Button>
      </section>
    );
  return (
    <section className="kds" ref={panel} aria-label="Pantalla de cocina">
      <header className="kds-top">
        <div>
          <h1>
            <ChefHat aria-hidden="true" /> Cocina
          </h1>
          <span>{identity.user.displayName}</span>
        </div>
        <div className="kds-tools">
          {!dedicated && !secondary && (
            <Button
              variant="outline"
              onClick={() =>
                void desktop()
                  .openKitchen()
                  .then(unwrap)
                  .catch((e) => fail(message(e)))
              }
            >
              <MonitorUp />
              Abrir segunda pantalla
            </Button>
          )}
          <Button
            variant="outline"
            aria-label={full ? 'Salir de pantalla completa' : 'Pantalla completa'}
            onClick={() => void expand()}
          >
            {full ? <Minimize /> : <Maximize />}
          </Button>
          <Button
            variant="outline"
            aria-label={sound ? 'Silenciar sonido' : 'Activar sonido'}
            aria-pressed={sound}
            disabled={busy || !board}
            onClick={() => void setAlert('sound', !sound)}
          >
            {sound ? <Bell /> : <BellOff />}
          </Button>
          {!secondary && identity.permissions.includes('restaurant.write') && (
            <Button variant="outline" aria-expanded={config} onClick={() => configure(!config)}>
              <Settings2 />
              Configurar cocina
            </Button>
          )}
          {dedicated && (
            <Button
              variant="outline"
              aria-label={dark ? 'Activar modo claro' : 'Activar modo oscuro'}
              onClick={toggleTheme}
            >
              {dark ? <Sun /> : <Moon />}
            </Button>
          )}
          {dedicated && (
            <Button variant="ghost" onClick={() => void logout()}>
              Cerrar sesión
            </Button>
          )}
        </div>
      </header>
      <audio ref={audio} src={bellUrl} preload="auto" />
      <div className="kds-filters">
        <label>
          Estación
          <select
            aria-label="Estación"
            value={query.station}
            onChange={(e) => filter({ station: e.target.value })}
          >
            <option value="all">Todas las estaciones</option>
            <option value="none">Sin estación</option>
            {board?.stations.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Estado
          <select
            aria-label="Estado"
            value={query.state}
            onChange={(e) => filter({ state: e.target.value as BoardQuery['state'] })}
          >
            <option value="active">En servicio</option>
            {Object.entries(prepNames).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
            <option value="all">Historial completo</option>
          </select>
        </label>
        <label className="kds-check">
          <input
            type="checkbox"
            checked={visual}
            disabled={busy || !board}
            onChange={(e) => void setAlert('visual', e.target.checked)}
          />
          Aviso visual
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && (
        <div className="kds-notice" role="status">
          {notice}{' '}
          <Button variant="ghost" aria-label="Ocultar aviso" onClick={() => notify('')}>
            ×
          </Button>
        </div>
      )}
      {config && board && <KitchenSettings board={board} refresh={() => reload((n) => n + 1)} />}
      {!board && !error && <p>Consultando cocina…</p>}
      {board && !board.tickets.length && (
        <div className="kds-empty">
          <ChefHat />
          <h2>Sin comandas en esta vista</h2>
        </div>
      )}
      <div className="kds-grid">
        {board?.tickets.map((b) => {
          const age = minutesSince(b.opened, b.ended ? Date.parse(b.ended) : now),
            level = b.ended ? 'Finalizada' : urgency(age, board.warn, board.late),
            waiting = b.lines.filter((l) => l.state === 'waiting' && !l.request);
          return (
            <article className="kds-card" key={b.id}>
              <header>
                <div>
                  <strong>
                    {b.currentTable ? [b.currentArea, b.currentTable].join(' · ') : 'Mostrador'}
                  </strong>
                  <h2>
                    {folio(b.folio)} · Comanda {b.seq}
                  </h2>
                </div>
                <span className={'kds-priority p-' + level}>
                  <Clock size={16} />
                  {level} · {age} min
                </span>
              </header>
              <p>
                Recibida {clock(b.opened)} · {b.waiter ? 'Mesero: ' + b.waiter : 'Envió ' + b.actor}
              </p>
              {(b.tableName !== b.currentTable || b.area !== b.currentArea) && (
                <p>Origen: {b.tableName ? [b.area, b.tableName].join(' · ') : 'Mostrador'}</p>
              )}
              {b.closed && <p>Servicio cerrado</p>}
              {b.orderNote && <p className="kds-instruction">{b.orderNote}</p>}
              <p>
                {b.finished} de {b.units} unidades listas o entregadas
              </p>
              {waiting.length > 1 && (
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() =>
                    void run({
                      type: 'group',
                      batchId: b.id,
                      items: waiting.map((l) => ({ lineId: l.id, version: l.version })),
                      target: 'cooking',
                    })
                  }
                >
                  Iniciar pendientes ({waiting.length})
                </Button>
              )}
              <ul>
                {b.lines.map((l) => (
                  <li key={l.id}>
                    <div className="kds-line">
                      <strong>
                        {l.quantity} × {l.snapshot.name}
                      </strong>
                      <span className={'kds-state ' + l.state}>{prepNames[l.state]}</span>
                    </div>
                    {l.stationName && <small>{l.stationName}</small>}
                    {(l.snapshot.variant || l.snapshot.extras.length > 0) && (
                      <p>{[l.snapshot.variant, ...l.snapshot.extras].filter(Boolean).join(' · ')}</p>
                    )}
                    {l.note && <p className="kds-instruction">{l.note}</p>}
                    {l.note !== l.snapshot.note && (
                      <small>Original: {l.snapshot.note || 'Sin instrucción'}</small>
                    )}
                    {l.request && <p>Solicitud pendiente: {l.request}</p>}
                    <small>
                      {clock(l.since)}
                      {['waiting', 'cooking'].includes(l.state)
                        ? ' · ' + minutesSince(l.since, now) + ' min en este estado'
                        : ''}
                    </small>
                    <div className="kds-tools">
                      {!l.request &&
                        (l.state === 'waiting' ||
                          l.state === 'cooking' ||
                          (l.state === 'ready' && identity.permissions.includes('prep.serve'))) && (
                          <Button
                            disabled={busy}
                            onClick={() =>
                              void run({
                                type: 'advance',
                                lineId: l.id,
                                version: l.version,
                                target:
                                  l.state === 'waiting'
                                    ? 'cooking'
                                    : l.state === 'cooking'
                                      ? 'ready'
                                      : 'delivered',
                              })
                            }
                          >
                            {l.state === 'waiting'
                              ? 'Iniciar preparación'
                              : l.state === 'cooking'
                                ? 'Marcar listo'
                                : 'Confirmar entrega'}
                          </Button>
                        )}
                      <Button
                        variant="ghost"
                        aria-expanded={history === l.id}
                        onClick={() => showHistory(history === l.id ? '' : l.id)}
                      >
                        Historial
                      </Button>
                    </div>
                    {history === l.id && <History line={l} />}
                  </li>
                ))}
              </ul>
            </article>
          );
        })}
      </div>
      {(query.page > 0 || board?.more) && (
        <div className="kds-tools">
          <Button disabled={!query.page} onClick={() => filter({ page: query.page - 1 })}>
            Página anterior
          </Button>
          <Button disabled={!board?.more} onClick={() => filter({ page: query.page + 1 })}>
            Página siguiente
          </Button>
        </div>
      )}
    </section>
  );
}
