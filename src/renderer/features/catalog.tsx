import { useEffect, useState, type FormEvent } from 'react';
import { Package, Plus } from 'lucide-react';
import {
  icons,
  pageSize,
  type CatalogFilter,
  type CatalogPage,
  type Category,
  type Product,
} from '../../shared/catalog';
import { catalogUnitPrice } from '../../domain/catalog-price';
import { parsePesos } from '../../domain/money';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Field, SelectField, TextAreaField } from '../components/ui/field';
import { Notification } from '../components/ui/notification';
import { desktop, unwrap } from '../lib/api';
import './catalog.css';

const pesos = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const message = (error: unknown) => (error instanceof Error ? error.message : 'Error al guardar.');
const decimal = (cents: number) => (cents / 100).toFixed(2);
const blankCategory = (): Category => ({
  id: crypto.randomUUID(),
  version: 0,
  name: '',
  icon: '🍽️',
  position: 0,
  active: true,
});
const blankProduct = (categoryId: string): Product => ({
  id: crypto.randomUUID(),
  version: 0,
  categoryId,
  name: '',
  description: '',
  sku: '',
  price: 0,
  image: null,
  active: true,
  available: true,
  variants: [],
  extras: [],
});
type Item = Category | Product;

async function thumbnail(file: File) {
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 4 * 1024 * 1024)
    throw new Error('Elige una imagen JPG o PNG de hasta 4 MB.');
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 320 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    bitmap.close();
  }
}

function Editor({
  initial,
  categories,
  close,
  saved,
}: {
  initial: Item;
  categories: Category[];
  close: () => void;
  saved: () => void;
}) {
  const [item, set] = useState(initial);
  const product = 'sku' in item ? item : null;
  const [price, setPrice] = useState(product ? decimal(product.price) : '');
  const [taxPercent, setTaxPercent] = useState(product?.taxRate == null ? '' : decimal(product.taxRate));
  const [options, setOptions] = useState(() => ({
    variants: product?.variants.map((o) => ({ name: o.name, amount: decimal(o.cents) })) ?? [],
    extras: product?.extras.map((o) => ({ name: o.name, amount: decimal(o.cents) })) ?? [],
  }));
  const changeOptions = (next: typeof options) => {
    setOptions(next);
    setConfirm(false);
  };
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [confirm, setConfirm] = useState(false);
  const title = product ? 'producto' : 'categoría';
  function update(patch: Partial<Product> | Partial<Category>) {
    set({ ...item, ...patch });
    setConfirm(false);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    try {
      const convert = (list: typeof options.extras) =>
        list.map((o) => ({ name: o.name, cents: parsePesos(o.amount) }));
      const payload = product
        ? {
            ...product,
            price: parsePesos(price),
            taxRate: taxPercent === '' ? null : Math.round(Number(taxPercent) * 100),
            variants: convert(options.variants),
            extras: convert(options.extras),
          }
        : null;
      if (initial.version && !confirm) {
        setConfirm(true);
        return;
      }
      setBusy(true);
      if (payload) unwrap(await desktop().saveProduct(payload));
      else unwrap(await desktop().saveCategory(item as Category));
      saved();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      title={(initial.version ? 'Editar ' : 'Nueva alta de ') + title}
      description=""
      busy={busy}
      onClose={close}
    >
      <form className="catalog-editor" onSubmit={submit} onChange={() => setConfirm(false)}>
        <fieldset disabled={busy}>
          <Field
            label="Nombre"
            required
            maxLength={100}
            value={item.name}
            onChange={(e) => update({ name: e.target.value })}
          />
          {'icon' in item ? (
            <>
              <SelectField
                label="Icono"
                value={item.icon}
                onChange={(e) => update({ icon: e.target.value as Category['icon'] })}
              >
                {icons.map((i) => (
                  <option key={i}>{i}</option>
                ))}
              </SelectField>
              <Field
                label="Orden"
                type="number"
                min="0"
                max="99999"
                required
                value={item.position}
                onChange={(e) => update({ position: Number(e.target.value) })}
              />
            </>
          ) : (
            <>
              <SelectField
                label="Categoría"
                value={item.categoryId}
                onChange={(e) => update({ categoryId: e.target.value })}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {!c.active ? ' (inactiva)' : ''}
                  </option>
                ))}
              </SelectField>
              <Field
                label="SKU"
                required
                maxLength={64}
                value={item.sku}
                onChange={(e) => update({ sku: e.target.value })}
              />
              <Field
                label="Impuesto del producto (%)"
                hint="Deja el campo vacío para usar la tasa del establecimiento."
                type="number" min="0" max="100" step="0.01"
                value={taxPercent} onChange={e=>setTaxPercent(e.target.value)}
              />
              <Field label="Precio en pesos"
                required
                inputMode="decimal"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
              <TextAreaField
                label="Descripción"
                maxLength={1000}
                value={item.description}
                onChange={(e) => update({ description: e.target.value })}
              />
              <Field
                label="Imagen del producto"
                type="file"
                accept="image/jpeg,image/png"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setBusy(true);
                  try {
                    update({ image: await thumbnail(file) });
                  } catch (caught) {
                    setError(message(caught));
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              {item.image && (
                <>
                  <img width="72" src={item.image} alt="Imagen seleccionada" />
                  <Button variant="ghost" onClick={() => update({ image: null })}>
                    Quitar imagen
                  </Button>
                </>
              )}
              {(['variants', 'extras'] as const).map((key) => (
                <section key={key}>
                  <h3>
                    {key === 'variants' ? 'Variantes · precio de venta' : 'Complementos · importe adicional'}
                  </h3>
                  {options[key].map((o, i) => (
                    <div className="catalog-option" key={i}>
                      {(['name', 'amount'] as const).map((prop) => (
                        <Field
                          key={prop}
                          label={prop === 'name' ? 'Nombre de opción' : 'Pesos'}
                          required
                          value={o[prop]}
                          onChange={(e) =>
                            changeOptions({
                              ...options,
                              [key]: options[key].map((v, n) =>
                                n === i ? { ...v, [prop]: e.target.value } : v,
                              ),
                            })
                          }
                        />
                      ))}
                      <Button
                        variant="ghost"
                        onClick={() =>
                          changeOptions({ ...options, [key]: options[key].filter((_, n) => n !== i) })
                        }
                      >
                        Quitar
                      </Button>
                    </div>
                  ))}
                  <Button
                    variant="outline"
                    disabled={options[key].length >= 32}
                    onClick={() =>
                      changeOptions({ ...options, [key]: [...options[key], { name: '', amount: '' }] })
                    }
                  >
                    {key === 'variants' ? 'Agregar variante' : 'Agregar complemento'}
                  </Button>
                </section>
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={item.available}
                  onChange={(e) => update({ available: e.target.checked })}
                />{' '}
                Disponible para venta
              </label>
            </>
          )}
          <label>
            <input
              type="checkbox"
              checked={item.active}
              onChange={(e) => update({ active: e.target.checked })}
            />{' '}
            Activo
          </label>
        </fieldset>
        {error && <Notification tone="error">{error}</Notification>}
        {confirm && <Notification>Confirma los cambios de {item.name}.</Notification>}
        <Button type="submit" busy={busy}>
          {confirm ? 'Confirmar cambios' : 'Guardar'}
        </Button>
      </form>
    </Dialog>
  );
}

export function Catalog() {
  const [tab, setTab] = useState<'products' | 'categories'>('products');
  const [filter, setFilter] = useState<CatalogFilter>({ search: '', category: '', status: 'all', page: 0 });
  const [data, setData] = useState<CatalogPage>({ products: [], categories: [], total: 0 });
  const [editor, setEditor] = useState<Item | null>(null),
    [revision, reload] = useState(0);
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [loading, setLoading] = useState(true);
  function change(patch: Partial<CatalogFilter>) {
    setFilter({ ...filter, page: 0, ...patch });
  }
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError('');
    desktop()
      .catalog(filter)
      .then(unwrap)
      .then((page) => {
        if (current) setData(page);
      })
      .catch((e) => {
        if (current) setError(message(e));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [filter, revision]);
  const products = tab === 'products';
  const matches = data.categories.filter((c) => c.name.toLowerCase().includes(filter.search.toLowerCase()));
  return (
    <section className="panel catalog-page">
      <div className="catalog-bar">
        <h1>Catálogo</h1>
        <Button
          disabled={products && !data.categories.length}
          onClick={() =>
            setEditor(products ? blankProduct(filter.category || data.categories[0]!.id) : blankCategory())
          }
        >
          <Plus size={18} />
          {products ? 'Nuevo producto' : 'Nueva categoría'}
        </Button>
      </div>
      <div className="catalog-bar">
        <div>
          {(['products', 'categories'] as const).map((t) => (
            <Button
              key={t}
              variant={tab === t ? 'default' : 'outline'}
              aria-pressed={tab === t}
              onClick={() => {
                setTab(t);
                change({ search: '', category: '', status: 'all' });
              }}
            >
              {t === 'products' ? 'Productos' : 'Categorías'}
            </Button>
          ))}
        </div>
      </div>
      <div className="catalog-filters">
        <Field
          label={products ? 'Buscar por nombre o SKU' : 'Buscar categoría'}
          maxLength={100}
          value={filter.search}
          onChange={(e) => change({ search: e.target.value })}
        />
        {products && (
          <>
            <SelectField
              label="Filtrar categoría"
              value={filter.category}
              onChange={(e) => change({ category: e.target.value })}
            >
              <option value="">Todas</option>
              {data.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Estado"
              value={filter.status}
              onChange={(e) => change({ status: e.target.value as CatalogFilter['status'] })}
            >
              {Object.entries({
                all: 'Todos',
                active: 'Activos',
                inactive: 'Inactivos',
                available: 'Disponibles para venta',
              }).map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </SelectField>
          </>
        )}
      </div>
      {error && (
        <Notification tone="error">
          {error}
          <Button onClick={() => reload(revision + 1)}>Reintentar</Button>
        </Notification>
      )}
      {notice && <p role="status">{notice}</p>}
      {products ? (
        <>
          <div className="catalog-grid" aria-busy={loading}>
            {data.products.map((p) => {
              const category = data.categories.find((c) => c.id === p.categoryId);
              return (
                <button key={p.id} className="catalog-card" onClick={() => setEditor(p)}>
                  {p.image ? <img src={p.image} alt="" /> : <Package size={30} />}
                  <small>
                    {category?.name} · {p.sku}
                  </small>
                  <strong>{p.name}</strong>
                  <span>{pesos.format(catalogUnitPrice(p, null, []) / 100)}</span>
                  {p.variants.length > 0 && <small>{p.variants.length} variante(s)</small>}
                  <small>
                    {!p.active
                      ? 'Inactivo'
                      : p.available && category?.active
                        ? 'Disponible'
                        : 'No disponible'}
                  </small>
                </button>
              );
            })}
          </div>
          {!loading && !data.products.length && (
            <p>
              {data.categories.length
                ? 'Sin productos para esta búsqueda.'
                : 'Crea una categoría para registrar el primer producto.'}
            </p>
          )}
          {data.total > pageSize && (
            <div className="catalog-bar">
              <Button disabled={!filter.page} onClick={() => change({ page: filter.page - 1 })}>
                Anterior
              </Button>
              <span>
                Página {filter.page + 1} de {Math.ceil(data.total / pageSize)}
              </span>
              <Button
                disabled={(filter.page + 1) * pageSize >= data.total}
                onClick={() => change({ page: filter.page + 1 })}
              >
                Siguiente
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className="catalog-grid">
          {!loading && !matches.length && <p>Sin categorías para mostrar.</p>}
          {matches.map((c) => (
            <button className="catalog-card" key={c.id} onClick={() => setEditor(c)}>
              <span>{c.icon}</span>
              <strong>{c.name}</strong>
              <small>
                Orden {c.position} · {c.active ? 'Activa' : 'Inactiva'}
              </small>
            </button>
          ))}
        </div>
      )}
      {editor && (
        <Editor
          initial={editor}
          categories={data.categories}
          close={() => setEditor(null)}
          saved={() => {
            setEditor(null);
            setNotice('Cambios guardados en el catálogo.');
            change({ page: 0 });
            reload(revision + 1);
          }}
        />
      )}
    </section>
  );
}
