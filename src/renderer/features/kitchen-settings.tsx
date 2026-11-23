import { useState, useEffect, useRef } from 'react';
import type { Board, KitchenConfig, Mapping, MappingQuery } from '../../shared/kitchen';
import { desktop, unwrap } from '../lib/api';
import { Button } from '../components/ui/button';
import { message } from './cash-common';
export function KitchenSettings({ board, refresh }: { board: Board; refresh: () => void }) {
  const [warn, setWarn] = useState(board.warn),
    [late, setLate] = useState(board.late),
    [name, setName] = useState(''),
    [station, choose] = useState(''),
    [query, filter] = useState<MappingQuery>({ kind: 'category', search: '', page: 0 }),
    [rows, list] = useState<Mapping[]>([]),
    [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [notice, notify] = useState('');
  const submitting = useRef(false),
    [editing, startEdit] = useState(board.version);
  useEffect(() => {
    setWarn(board.warn);
    setLate(board.late);
    choose('');
    setName('');
    startEdit(board.version);
  }, [board.version, board.warn, board.late]);
  useEffect(() => {
    let live = true;
    desktop()
      .kdsMappings(query)
      .then(unwrap)
      .then((r) => {
        if (live) list(r);
      })
      .catch((e) => {
        if (live) fail(message(e));
      });
    return () => {
      live = false;
    };
  }, [query, board.version]);
  async function save(action: KitchenConfig['action']) {
    if (submitting.current) return;
    submitting.current = true;
    lock(true);
    fail('');
    notify('');
    try {
      unwrap(await desktop().kdsConfigure({ requestId: crypto.randomUUID(), version: editing, action }));
      notify('Configuración guardada.');
    } catch (e) {
      fail(message(e));
    } finally {
      submitting.current = false;
      lock(false);
      refresh();
    }
  }
  return (
    <section className="kds-settings">
      <h2>Configuración de cocina</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save({ type: 'time', warn, late });
        }}
      >
        <label>
          Advertencia (min)
          <input
            type="number"
            min="1"
            max="1439"
            required
            value={warn || ''}
            onChange={(e) => setWarn(e.target.valueAsNumber)}
          />
        </label>
        <label>
          Retraso (min)
          <input
            type="number"
            min={warn + 1}
            max="1440"
            required
            value={late || ''}
            onChange={(e) => setLate(e.target.valueAsNumber)}
          />
        </label>
        <Button type="submit" disabled={busy}>
          Guardar tiempos
        </Button>
      </form>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save({ type: 'station', id: station || crypto.randomUUID(), name });
        }}
      >
        <label>
          Editar estación
          <select
            value={station}
            onChange={(e) => {
              choose(e.target.value);
              setName(board.stations.find((s) => s.id === e.target.value)?.name ?? '');
            }}
          >
            <option value="">Nueva estación</option>
            {board.stations.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Nombre de estación
          <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <Button type="submit" disabled={busy}>
          Guardar estación
        </Button>
      </form>
      <h3>Asignaciones para próximos envíos</h3>
      <p>
        La asignación del producto tiene prioridad sobre la categoría. Los artículos ya enviados conservan
        su estación.
      </p>
      <div className="kds-filters">
        <label>
          Asignar por
          <select
            value={query.kind}
            onChange={(e) => filter({ kind: e.target.value as MappingQuery['kind'], page: 0, search: '' })}
          >
            <option value="category">Categoría</option>
            <option value="product">Producto</option>
          </select>
        </label>
        <label>
          Buscar en catálogo
          <input
            maxLength={100}
            value={query.search}
            onChange={(e) => filter({ ...query, search: e.target.value, page: 0 })}
          />
        </label>
      </div>
      {rows.slice(0, 20).map((r) => (
        <label key={r.id} className="kds-map">
          {r.name}
          <select
            disabled={busy}
            value={r.station ?? ''}
            onChange={(e) =>
              void save({ type: 'route', kind: query.kind, id: r.id, station: e.target.value || null })
            }
          >
            <option value="">{query.kind === 'product' ? 'Usar categoría' : 'Sin estación'}</option>
            {board.stations.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      ))}
      {(query.page > 0 || rows.length > 20) && (
        <div>
          <Button disabled={!query.page} onClick={() => filter({ ...query, page: query.page - 1 })}>
            Anterior
          </Button>
          <Button disabled={rows.length < 21} onClick={() => filter({ ...query, page: query.page + 1 })}>
            Siguiente
          </Button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
