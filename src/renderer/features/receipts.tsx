import { useEffect, useState, useRef } from 'react';
import { printNames, type ReceiptDetail, type PrintJob, type PrintSettings } from '../../shared/receipts';
import { formatReceipt } from '../../shared/thermal';
import type { Restaurant } from '../../shared/contracts';
import { desktop, unwrap } from '../lib/api';
import { Button } from '../components/ui/button';
import { Field, SelectField } from '../components/ui/field';
import { message, currency } from './cash-common';
import './receipts.css';

function Paper({
  heading,
  logo,
  text,
  paper,
}: {
  heading: string;
  logo: string | null;
  text: string;
  paper: 58 | 80;
}) {
  return (
    <article
      className="thermal-paper"
      style={{ width: paper + 'mm' }}
      aria-label="Vista previa del comprobante"
    >
      {logo && <img src={logo} alt="Logotipo del establecimiento" />}
      <h3>{heading}</h3>
      <pre>{text}</pre>
    </article>
  );
}
function PrintActions({
  jobs,
  id,
  copy,
  refresh,
}: {
  jobs: PrintJob[];
  id: string | null;
  copy: boolean;
  refresh: () => void;
}) {
  const current = jobs[0],
    locked = useRef(false),
    [busy, setBusy] = useState(false),
    [copies, setCopies] = useState(1),
    [error, setError] = useState(''),
    [confirmed, setConfirmed] = useState(false);
  const active = current?.status === 'pending' || current?.status === 'sending';
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(refresh, 750);
    return () => clearTimeout(timer);
  }, [active, jobs, refresh]);
  async function submit() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      unwrap(
        await desktop().printReceipt({
          id: crypto.randomUUID(),
          receiptId: id,
          last: current?.id ?? null,
          previous: current && ['error', 'unknown'].includes(current.status) ? current.id : null,
          copies,
          copy,
        }),
      );
      setConfirmed(false);
      refresh();
    } catch (e) {
      setError(message(e));
      refresh();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="print-actions">
      <p>
        <b>Impresión</b> · {current ? printNames[current.status] : 'Sin envíos'}
      </p>
      {current?.error && (
        <p>
          {current.error}
          {id ? ' La venta sigue registrada.' : ''}
        </p>
      )}
      {current?.status === 'unknown' && (
        <label>
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />{' '}
          Confirmo un nuevo envío aunque la impresora pudo recibir el anterior.
        </label>
      )}
      <div className="pos-actions">
        <SelectField
          label="Número de copias"
          value={copies}
          onChange={(e) => setCopies(Number(e.target.value))}
        >
          {[1, 2, 3].map((i) => (
            <option key={i}>{i}</option>
          ))}
        </SelectField>
        <Button
          disabled={active || busy || (current?.status === 'unknown' && !confirmed)}
          onClick={() => void submit()}
        >
          {current && ['unknown', 'error'].includes(current.status)
            ? 'Reintentar impresión'
            : !id
              ? 'Impresión de prueba'
              : copy || current
                ? 'Reimprimir copia'
                : 'Imprimir ticket'}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {jobs.length > 0 && (
        <details>
          <summary>Trabajos de impresión</summary>
          <ul>
            {jobs.map((j) => (
              <li key={j.id}>
                Intento {j.attempt} · {j.employee} · {j.printer || 'Sin impresora'} · {j.paper} mm ·{' '}
                {j.copies} copia(s) · {new Date(j.created).toLocaleString('es-MX')} · {printNames[j.status]}{' '}
                {j.error}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
export function ReceiptPanel({ id, history = false }: { id: string; history?: boolean }) {
  const [individual, setIndividual] = useState<string | null>(null);
  const [r, setR] = useState<ReceiptDetail | null>(null),
    [rev, setRev] = useState(0),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    desktop()
      .receipt(id)
      .then(unwrap)
      .then((v) => {
        if (live) {
          setR(v);
          setError('');
        }
      })
      .catch((e) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, [id, rev]);
  if (!r || r.id !== id) return <p>{error || 'Consultando comprobante…'}</p>;
  return (
    <section className="receipt-view">
      <p>
        <b>Comprobante guardado</b> · {r.kind === 'sale' ? 'Total pagado' : 'Importe registrado'}{' '}
        {currency(r.amount)}
      </p>
      {r.body.payments.some((p) => p.received !== null) && (
        <p>
          Efectivo recibido {currency(r.body.payments.reduce((n, p) => n + (p.received ?? 0), 0))} · Cambio{' '}
          {currency(r.body.payments.reduce((n, p) => n + (p.changeDue ?? 0), 0))}
        </p>
      )}
      <details open={history || undefined}>
        <summary>Consultar comprobante</summary>
        <Paper {...formatReceipt(r, history, r.paper)} paper={r.paper} />
      </details>
      {r.related.length > 0 && (
        <p>
          Operaciones vinculadas ·{' '}
          {r.related.map((x) => receiptLabel(x.kind) + ' ' + currency(x.amount)).join(' · ')}
        </p>
      )}
      {r.kind === 'sale' &&
        r.related
          .filter((item) => item.kind === 'part')
          .map((item) => (
            <Button
              key={item.id}
              variant="outline"
              onClick={() => setIndividual(individual === item.id ? null : item.id)}
            >
              {item.partLabel} · {currency(item.amount)} · {item.id.slice(0, 8)}
            </Button>
          ))}
      {r.kind === 'sale' && individual && <ReceiptPanel key={individual} id={individual} history />}
      <PrintActions id={id} jobs={r.jobs} copy={history} refresh={() => setRev((n) => n + 1)} />
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
import { receiptNames as labels, type ReceiptKind } from '../../shared/receipts';
const receiptLabel = (kind: ReceiptKind) => labels[kind];
export function PrinterSettings({ restaurant }: { restaurant: Restaurant }) {
  const [settings, setSettings] = useState<PrintSettings | null>(null),
    [devices, setDevices] = useState<string[]>([]),
    [jobs, setJobs] = useState<PrintJob[]>([]),
    [rev, reload] = useState(0),
    [notice, setNotice] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    desktop()
      .printConfig()
      .then(unwrap)
      .then((v) => {
        if (live) {
          setSettings((s) => (s?.version === v.settings.version ? s : v.settings));
          setDevices(v.printers);
          setJobs(v.jobs);
        }
      })
      .catch((e) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, [rev]);
  async function save() {
    if (!settings) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setSettings(unwrap(await desktop().savePrintConfig(settings)));
      setNotice('Preferencias de impresión guardadas.');
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function file(f: File | undefined) {
    if (!f) return;
    setError('');
    try {
      if (f.type !== 'image/png') throw Error('Selecciona un archivo PNG.');
      if (f.size > 262144) throw Error('El PNG excede 256 KiB.');
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(f);
      });
      setSettings((s) => s && { ...s, logo: data });
    } catch (e) {
      setError(message(e));
    }
  }
  return (
    <section className="panel receipt-settings">
      <h2>Tickets e impresión</h2>
      {error && <p role="alert">{error}</p>}
      {settings && (
        <>
          <SelectField
            label="Impresora preferida"
            value={settings.printer}
            onChange={(e) => setSettings({ ...settings, printer: e.target.value })}
          >
            <option value="">Sin impresora</option>
            {[...new Set([...devices, ...(settings.printer ? [settings.printer] : [])])].map((d) => (
              <option key={d}>{d}</option>
            ))}
          </SelectField>
          <Button variant="ghost" onClick={() => reload((n) => n + 1)}>
            Detectar impresoras
          </Button>
          <SelectField
            label="Ancho del papel"
            value={settings.paper}
            onChange={(e) => setSettings({ ...settings, paper: Number(e.target.value) as 58 | 80 })}
          >
            <option value="58">58 mm</option>
            <option value="80">80 mm</option>
          </SelectField>
          <Field
            label="Logotipo PNG"
            hint="Hasta 512 × 512 píxeles y 256 KiB."
            type="file"
            accept="image/png"
            onChange={(e) => void file(e.target.files?.[0])}
          />
          {settings.logo && (
            <Button variant="ghost" onClick={() => setSettings({ ...settings, logo: null })}>
              Quitar logotipo
            </Button>
          )}
          <label>
            <input
              type="checkbox"
              checked={settings.automatic}
              onChange={(e) => setSettings({ ...settings, automatic: e.target.checked })}
            />{' '}
            Imprimir automáticamente al confirmar
          </label>
          <Button disabled={busy} onClick={() => void save()}>
            Guardar preferencias de impresión
          </Button>
          {notice && <p>{notice}</p>}
          <details>
            <summary>Vista previa de configuración</summary>
            <Paper
              heading={restaurant.name}
              logo={settings.logo}
              paper={settings.paper}
              text={[
                restaurant.address,
                restaurant.phone,
                'MUESTRA · ' + settings.paper + ' mm',
                restaurant.receiptFooter,
              ]
                .filter(Boolean)
                .join('\n')}
            />
          </details>
          <PrintActions id={null} jobs={jobs} copy={false} refresh={() => reload((n) => n + 1)} />
        </>
      )}
    </section>
  );
}
