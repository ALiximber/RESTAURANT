import { useState, useEffect } from 'react';
import { receiptNames, type Dashboard, type SaleRow, type SalesQuery } from '../../shared/receipts';
import { bucketNames } from '../../shared/cash';
import { desktop, unwrap } from '../lib/api';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Field, SelectField } from '../components/ui/field';
import { ReceiptPanel } from './receipts';
import { message, currency, folio } from './cash-common';
function Rows({ rows, select, zone }: { rows: SaleRow[]; select: (id: string) => void; zone: string }) {
  return rows.length ? (
    <ul className="sale-list">
      {rows.map((r) => (
        <li key={r.id}>
          <Button variant="ghost" onClick={() => select(r.id)}>
            {folio(r.folio)} · {receiptNames[r.kind]} · {currency(r.amount)}
            <br />
            {new Date(r.issued).toLocaleString('es-MX', { timeZone: zone })} · {r.employee}
            {r.affected ? ' · Con corrección' : ''}
          </Button>
        </li>
      ))}
    </ul>
  ) : (
    <p>Aún no hay ventas para esta consulta.</p>
  );
}
function Detail({ id, close }: { id: string; close: () => void }) {
  return (
    <Dialog open title="Detalle de venta" onClose={close}>
      <ReceiptPanel key={id} id={id} history />
    </Dialog>
  );
}
export function SalesPage({ zone }: { zone: string }) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const [q, set] = useState<SalesQuery>({ from: today, to: today, page: 0 }),
    [rows, setRows] = useState<SaleRow[]>([]),
    [error, setError] = useState(''),
    [id, select] = useState('');
  useEffect(() => {
    let live = true;
    setError('');
    desktop()
      .salesHistory(q)
      .then(unwrap)
      .then((r) => {
        if (live) setRows(r);
      })
      .catch((e) => {
        if (live) {
          setError(message(e));
          setRows([]);
        }
      });
    return () => {
      live = false;
    };
  }, [q]);
  const filter = (values: Partial<SalesQuery>) => set({ ...q, ...values, page: 0 });
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Historial de ventas</h1>
          <p>Comprobantes y correcciones registrados en caja.</p>
        </div>
      </div>
      <section className="panel sales-panel">
        <div className="sales-filters">
          <Field
            label="Desde"
            type="date"
            value={q.from ?? ''}
            onChange={(e) => filter({ from: e.target.value || undefined })}
          />
          <Field
            label="Hasta"
            type="date"
            value={q.to ?? ''}
            onChange={(e) => filter({ to: e.target.value || undefined })}
          />
          <Field
            label="Folio de venta"
            type="number"
            min={1}
            value={q.folio ?? ''}
            onChange={(e) => filter({ folio: Number(e.target.value) || undefined })}
          />
          <Field
            label="Empleado"
            maxLength={80}
            value={q.employee ?? ''}
            onChange={(e) => filter({ employee: e.target.value })}
          />
          <SelectField
            label="Método de pago"
            value={q.method ?? ''}
            onChange={(e) => filter({ method: (e.target.value as SalesQuery['method']) || undefined })}
          >
            <option value="">Todos</option>
            {(['cash', 'card', 'transfer'] as const).map((m) => (
              <option key={m} value={m}>
                {bucketNames[m]}
              </option>
            ))}
          </SelectField>
          <SelectField
            label="Estado de venta"
            value={q.kind ?? ''}
            onChange={(e) => filter({ kind: (e.target.value as SalesQuery['kind']) || undefined })}
          >
            <option value="">Todos</option>
            {Object.entries({ ...receiptNames, affected: 'Venta con corrección' }).filter(([k])=>k!=='part').map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </SelectField>
        </div>
        {error && <p role="alert">{error}</p>}
        <Rows rows={rows} select={select} zone={zone} />
        <div className="pos-actions">
          <Button variant="outline" disabled={!q.page} onClick={() => set({ ...q, page: (q.page ?? 0) - 1 })}>
            Anterior
          </Button>
          <span>Página {(q.page ?? 0) + 1}</span>
          <Button
            variant="outline"
            disabled={rows.length < 25}
            onClick={() => set({ ...q, page: (q.page ?? 0) + 1 })}
          >
            Siguiente
          </Button>
        </div>
      </section>
      {id && <Detail id={id} close={() => select('')} />}
    </>
  );
}
export function Operations({
  name,
  zone,
  own,
  go,
}: {
  name: string;
  zone: string;
  own: boolean;
  go: (p: 'cash' | 'pos' | 'sales' | 'settings') => void;
}) {
  const [d, set] = useState<Dashboard | null>(null),
    [error, fail] = useState(''),
    [id, select] = useState('');
  useEffect(() => {
    let live = true;
    async function refresh() {
      try {
        const data = unwrap(await desktop().dashboard());
        if (live) {
          set(data);
          fail('');
        }
      } catch (e) {
        if (live) fail(message(e));
      }
    }
    void refresh();
    const t = setInterval(() => void refresh(), 30000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">OPERACIÓN DEL DÍA</div>
          <h1>Operación de {name}</h1>
          <p>
            {d?.day} · {zone} · {own ? 'Mis ventas y cajas' : 'Todas las cajas'}
          </p>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {d && (
        <>
          <div className="sales-metrics">
            {Object.entries({
              'Ventas brutas': currency(d.gross),
              Devoluciones: currency(d.refund),
              Anulaciones: currency(d.voided),
              'Saldos recuperados': currency(d.restored),
              'Ventas netas': currency(d.net),
              'Ventas completadas': d.count,
              'Ticket promedio': currency(d.average),
              'Pedidos pendientes del local': d.pending,
              'Cajas abiertas': d.openCash,
            }).map(([k, v]) => (
              <article className="panel" key={k}>
                <small>{k}</small>
                <strong>{v}</strong>
              </article>
            ))}
          </div>
          <section className="panel sales-panel">
            <h2>Cobros netos por método</h2>
            <div className="sales-metrics">
              {(['cash', 'card', 'transfer'] as const).map((m) => (
                <div key={m}>
                  {bucketNames[m]} <b>{currency(d.methods[m])}</b>
                </div>
              ))}
            </div>
            <p>Incluye abonos y correcciones del día.</p>
          </section>
          <section className="panel sales-panel">
            <h2>Últimas ventas</h2>
            <Rows rows={d.recent} select={select} zone={zone} />
          </section>
        </>
      )}
      <div className="pos-actions">
        <Button onClick={() => go('pos')}>Nueva venta</Button>
        <Button variant="outline" onClick={() => go('sales')}>
          Ver historial
        </Button>
        <Button variant="outline" onClick={() => go('settings')}>
          Ver mi establecimiento
        </Button>
      </div>
      {id && <Detail id={id} close={() => select('')} />}
    </>
  );
}
