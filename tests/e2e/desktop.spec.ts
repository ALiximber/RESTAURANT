import { test, expect, _electron as electron, chromium, type ElectronApplication, type Page } from '@playwright/test';
import { createHash, X509Certificate } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { printHtml } from '../../src/shared/thermal';
import { mkdtemp, rm,writeFile,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';

const ownerPassword = 'Propietaria-prueba-2026!';

let profile: string;
let application: ElectronApplication | undefined;
const rendererErrors: string[] = [];
async function launch(authenticate = true) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && key !== 'MESACLOUD_DEV_URL' && value !== undefined)) as Record<string, string>;
  const executablePath = process.env.MESACLOUD_PACKAGED_EXE;
  if (executablePath) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
    env.Path = join(process.env.SystemRoot!, 'System32');
  }
  application = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : [resolve('.')]), `--mesacloud-test-profile=${profile}`],
    env,
  });
  const page = await application.firstWindow();
  page.on('pageerror', error => rendererErrors.push(error.message));
  await expect(page.getByRole('heading', { name: /Crea la cuenta propietaria|Inicia sesión/ })).toBeVisible();
  if (authenticate) {
    if (await page.getByRole('heading', { name: 'Crea la cuenta propietaria' }).isVisible()) {
      await page.getByLabel('Tu nombre', { exact: true }).fill('Ana Propietaria');
      await page.getByLabel('Usuario', { exact: true }).fill('ana');
      await page.getByLabel('Contraseña', { exact: true }).fill(ownerPassword);
      await page.getByLabel('Confirma la contraseña', { exact: true }).fill(ownerPassword);
      await page.getByRole('button', { name: 'Crear cuenta propietaria' }).click();
      await page.getByRole('button', { name: 'Ya guardé mi clave' }).click();
    } else await signIn(page, 'ana', ownerPassword);
    await expect(page.getByRole('heading', { name: /Un buen servicio|Operación de/ })).toBeVisible();
  }
  return page;
}
test.beforeEach(async () => { profile = await mkdtemp(join(tmpdir(), 'mesacloud-e2e-')); rendererErrors.length = 0; });
test.afterEach(async () => {
  await application?.close().catch(() => {}); application = undefined;
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  expect(rendererErrors).toEqual([]);
});

test('administra el catálogo offline y conserva producto, categoría y opciones al reiniciar', async ({}, testInfo) => {
  let page=await launch();
  await page.context().setOffline(true);
  await page.getByRole('button',{name:'Catálogo',exact:true}).click();
  await page.getByRole('button',{name:'Categorías',exact:true}).click();
  await page.getByRole('button',{name:'Nueva categoría',exact:true}).click();
  await page.getByLabel('Nombre',{exact:true}).fill('Comida');
  await page.getByRole('button',{name:'Guardar',exact:true}).click();
  await page.getByRole('button',{name:'Productos',exact:true}).click();
  await page.getByRole('button',{name:'Nuevo producto'}).click();
  await page.getByLabel('Nombre',{exact:true}).fill('Taco de prueba');
  await page.getByLabel('SKU',{exact:true}).fill('T01');
  await page.getByLabel('Precio en pesos').fill('85.50');
  await page.getByLabel('Impuesto del producto (%)').fill('8.25');
  const png = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width=8; canvas.height=8; return canvas.toDataURL().split(',')[1]!; });
  await page.getByLabel('Imagen del producto').setInputFiles({ name:'prueba.png', mimeType:'image/png', buffer:Buffer.from(png,'base64') });
  await expect(page.getByAltText('Imagen seleccionada')).toBeVisible();
  await page.getByRole('button',{name:'Agregar variante'}).click();
  await page.getByLabel('Nombre de opción').fill('Doble');
  await page.getByLabel('Pesos',{exact:true}).fill('115.50');
  await page.getByRole('button',{name:'Guardar',exact:true}).click();
  await expect(page.getByRole('button',{name:/Taco de prueba/})).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({path:testInfo.outputPath('catalogo.png'),fullPage:true});
  await application!.close(); page=await launch();
  await page.getByRole('button',{name:'Catálogo',exact:true}).click();
  await page.getByLabel('Buscar por nombre o SKU').fill('t01');
  await page.getByRole('button',{name:/Taco de prueba/}).click();
  await expect(page.getByLabel('Nombre de opción')).toHaveValue('Doble');
  await expect(page.getByLabel('Impuesto del producto (%)')).toHaveValue('8.25');
  await page.getByLabel('Activo',{exact:true}).uncheck();
  await page.getByRole('button',{name:'Guardar',exact:true}).click();
  await page.getByRole('button',{name:'Confirmar cambios'}).click();
  await expect(page.getByRole('button',{name:/Taco de prueba/})).toContainText('Inactivo');
});

test('opera POS offline, recupera el pedido tras cierre inesperado y lo prepara para pago', async ({}, info) => {
  let page = await launch();
  await page.context().setOffline(true);
  const seeded = await page.evaluate(async () => {
    const api = window.mesaCloud!,
      categoryId = crypto.randomUUID();
    const results = [
      await api.saveRestaurant({
        name: 'Comedor de prueba',
        address: '',
        phone: '',
        timezone: 'America/Mexico_City',
        taxIncluded: false,
        taxBps: 1600,
        expectedVersion: 0,
      }),
      await api.saveCategory({
        id: categoryId,
        name: 'Cocina',
        position: 0,
        icon: '🌮',
        active: true,
        version: 0,
      }),
      await api.saveProduct({
        id: crypto.randomUUID(),
        categoryId,
        sku: 'T01',
        name: 'Taco',
        price: 1000,
        version: 0,
        description: '',
        active: true,
        available: true,
        image: null,
        variants: [{ name: 'Grande', cents: 1500 }],
        extras: [{ name: 'Queso', cents: 200 }],
      }),
      await api.saveProduct({
        id: crypto.randomUUID(),
        categoryId,
        sku: 'A01',
        name: 'Agua',
        price: 1200,
        taxRate: 0,
        version: 0,
        description: '',
        active: true,
        available: true,
        image: null,
        variants: [],
        extras: [],
      }),
    ];
    return results.every((r) => r.ok);
  });
  expect(seeded).toBe(true);
  const pos = () => page.getByRole('button', { name: 'Punto de venta', exact: true }).click();
  await pos();
  await page.getByRole('button', { name: 'Favorito Taco', exact: true }).click();
  await page.getByRole('button', { name: 'Favoritos', exact: true }).click();
  await page.getByLabel('Buscar producto o SKU').fill('T01');
  await page.getByRole('button', { name: /Taco.*Elegir opciones/ }).click();
  await page.getByLabel('Variante', { exact: true }).selectOption('Grande');
  await page.getByLabel(/Queso/).check();
  await page.getByRole('button', { name: 'Agregar al pedido' }).click();
  await page.getByRole('button', { name: 'Sumar Taco' }).click();
  await expect(page.locator('.pos-ticket dd').last()).toHaveText('$39.44');
  await page.getByRole('button', { name: 'Descuento', exact: true }).click();
  await page.getByLabel('Descuento (%)', { exact: true }).fill('10');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.locator('.pos-ticket dd').last()).toHaveText('$35.50');
  await page.getByRole('button', { name: 'Nota del pedido' }).click();
  await page.getByLabel('Observaciones', { exact: true }).fill('Para llevar');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await page.getByRole('button', { name: 'Suspender', exact: true }).click();
  await expect(page.locator('.pos-ticket header')).toContainText('Suspendido');
  const proc = application!.process(),
    exited = new Promise<void>((r) => proc.once('exit', () => r()));
  if (process.platform === 'win32')
    execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
  else proc.kill('SIGKILL');
  await exited;
  application = undefined;
  page = await launch();
  await page.context().setOffline(true);
  await pos();
  await page.getByRole('button', { name: 'Pedidos e historial' }).click();
  await page.getByRole('button', { name: /P-000001 · Suspendido/ }).click();
  await expect(page.locator('.pos-ticket')).toContainText('Para llevar');
  await page.getByRole('button', { name: 'Reabrir', exact: true }).click();
  await expect(page.locator('.pos-ticket header')).toContainText('Abierto');
  await checkAccessibility(page);
  await page.screenshot({ path: info.outputPath('punto-de-venta.png'), fullPage: true });
  await page.getByRole('button', { name: 'Preparar para cobro' }).click();
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.locator('.pos-ticket header')).toContainText('Pendiente de pago');
  await expect(page.locator('.pos-ticket dd').last()).toHaveText('$35.50');
  await page.getByRole('button', { name: 'Activar modo oscuro' }).click();
  await page.setViewportSize({ width: 820, height: 720 });
  await checkAccessibility(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('pedido-pendiente-oscuro.png'), fullPage: true });
  await page.getByRole('button', { name: 'Nuevo pedido', exact: true }).click();
  await page.getByRole('button', { name: /Agua.*Agregar/ }).dblclick();
  await expect(page.locator('.pos-line')).toHaveCount(1);
  await expect(page.locator('.pos-ticket header')).toContainText('P-000002');
  await expect(page.locator('.pos-ticket dd').last()).toHaveText('$12.00');
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await page.getByLabel('Cantidad', { exact: true }).fill('3');
  await page.getByLabel('Observaciones', { exact: true }).fill('Sin hielo');
  await page.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
  await expect(page.locator('.pos-line')).toContainText('Sin hielo');
  await expect(page.locator('.pos-ticket dd').last()).toHaveText('$36.00');
  await page.getByRole('button', { name: 'Quitar Agua' }).click();
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.locator('.pos-line')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancelar pedido', exact: true }).click();
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.locator('.pos-ticket header')).toContainText('Cancelado');
});

test('cobra sin internet, recupera un abono después de un cierre forzado y conserva el corte', async ({}, info) => {
  test.setTimeout(100000);
  let page = await launch();
  await page.context().setOffline(true);
  const seeded = await page.evaluate(async () => {
    const api = window.mesaCloud!,
      categoryId = crypto.randomUUID();
    const restaurant = await api.saveRestaurant({
      name: 'Café de pruebas',
      address: '',
      phone: '',
      timezone: 'America/Mexico_City',
      taxIncluded: true,
      taxBps: 1600,
      expectedVersion: 0,
    });
    const cat = await api.saveCategory({
      id: categoryId,
      name: 'Especiales',
      active: true,
      position: 0,
      icon: '🌮',
      version: 0,
    });
    const product = await api.saveProduct({
      id: crypto.randomUUID(),
      categoryId,
      name: 'Menú completo',
      sku: 'M35',
      price: 35000,
      active: true,
      available: true,
      image: null,
      variants: [],
      extras: [],
      description: '',
      version: 0,
    });
    return restaurant.ok && cat.ok && product.ok;
  });
  expect(seeded).toBe(true);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Caja');
  await click('Abrir caja');
  await page.getByLabel('Fondo inicial (MXN)').fill('100');
  await click('Confirmar apertura');
  await expect(page.getByRole('heading', { name: 'Caja principal · Abierta' })).toBeVisible();
  await click('Punto de venta');
  await page.getByRole('button', { name: /Menú completo.*Agregar/ }).click();
  await click('Preparar para cobro');
  await click('Confirmar');
  await click('Cobrar pedido');
  const saldo = () => page.locator('.cash-totals dd').last();
  await expect(saldo()).toHaveText('$350.00');
  await page.getByLabel('Importe a aplicar (MXN)').fill('150');
  await page.getByLabel('Efectivo recibido (MXN)').fill('200');
  await expect(page.getByText('Cambio a devolver')).toContainText('$50.00');
  await page.getByRole('button', { name: 'Confirmar pago' }).dblclick();
  await expect(saldo()).toHaveText('$200.00');
  const proc = application!.process(),
    exited = new Promise<void>((r) => proc.once('exit', () => r()));
  if (process.platform === 'win32')
    execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
  else proc.kill('SIGKILL');
  await exited;
  application = undefined;
  page = await launch();
  await page.context().setOffline(true);
  await click('Punto de venta');
  await click('Pedidos e historial');
  await page.getByRole('button', { name: /P-000001 · Pendiente/ }).click();
  await click('Cobrar pedido');
  await expect(saldo()).toHaveText('$200.00');
  await page.getByLabel('Método de pago').selectOption('card');
  await page.getByLabel('Referencia externa (opcional)').fill('EXT-10');
  await page.getByLabel('Confirmo que el pago').check();
  await checkAccessibility(page);
  await page.screenshot({ path: info.outputPath('pago-mixto.png') });
  await click('Confirmar pago');
  await expect(page.getByText('Pedido pagado', { exact: true })).toBeVisible();
  await expect(saldo()).toHaveText('$0.00');
  await click('Terminar');
  await click('Caja');
  await expect(page.locator('.cash-entries li')).toHaveCount(2);
  await click('Cerrar caja');
  await page.getByLabel('Efectivo contado (MXN)').fill('249.50');
  await click('Confirmar cierre');
  await expect(page.locator('.cash-cut')).toContainText('Diferencia −$0.50');
  await checkAccessibility(page);
  await page.screenshot({ path: info.outputPath('corte.png'), fullPage: true });
  await application!.close();
  application = undefined;
  page = await launch();
  await page.context().setOffline(true);
  await click('Caja');
  await expect(page.locator('.cash-cut')).toContainText('Diferencia −$0.50');
  await expect(page.locator('.cash-entries li')).toHaveCount(2);
  await click('Abrir caja');
  await page.getByLabel('Fondo inicial (MXN)').fill('50');
  await click('Confirmar apertura');
  await expect(page.getByRole('heading', { name: 'Caja principal · Abierta' })).toBeVisible();
  await page.getByRole('button', { name: /Caja principal.*Cerrada/ }).click();
  const card = page.locator('.cash-entries li').filter({ hasText: 'Tarjeta externa' });
  await card.getByRole('button', { name: 'Corregir movimiento' }).click();
  await page.getByLabel('Operación correctiva').selectOption('refund');
  await page.getByLabel('Motivo', { exact: true }).fill('Devolución realizada en terminal');
  await page.getByLabel('Confirmo que la devolución').check();
  await click('Confirmar corrección');
  await expect(page.locator('.cash-entries')).toContainText('Devolución manual');
  await click('Punto de venta');
  await click('Pedidos e historial');
  await page.getByRole('button', { name: /P-000001 · Pendiente/ }).click();
  await click('Cobrar pedido');
  await expect(saldo()).toHaveText('$200.00');
  await page.getByLabel('Efectivo recibido (MXN)').fill('220');
  await click('Confirmar pago');
  await expect(saldo()).toHaveText('$0.00');
  await click('Terminar');
  await click('Caja');
  await click('Activar modo oscuro');
  await checkAccessibility(page);
  await expect(page.locator('.cash-cards').getByText('$250.00', { exact: true })).toBeVisible();
  const docs=await page.evaluate(()=>window.mesaCloud!.salesHistory({folio:1}));expect(docs.ok&&docs.data.map(r=>r.kind)).toEqual(['settlement','refund','sale']);
});

test('cajero offline conserva un solo cobro, ticket térmico y corte de $850 al reiniciar', async ({}, info) => {
  test.setTimeout(100000);
  let page = await launch();
  await page.context().setOffline(true);
  const setup = await page.evaluate(async () => {
    const api = window.mesaCloud!,
      categoryId = crypto.randomUUID(),
      productId = crypto.randomUUID();
    return [
      (
        await api.saveRestaurant({
          name: 'Café del Centro',
          phone: '5555555555',
          address: 'Centro 8',
          receiptFooter: 'Gracias por su visita',
          timezone: 'America/Mexico_City',
          expectedVersion: 0,
        })
      ).ok,
      (
        await api.saveCategory({
          id: categoryId,
          name: 'Comida',
          position: 0,
          active: true,
          icon: '🌮',
          version: 0,
        })
      ).ok,
      (
        await api.saveProduct({
          id: productId,
          categoryId,
          name: 'Menú del día',
          sku: 'DIA',
          price: 35000,
          active: true,
          available: true,
          image: null,
          variants: [],
          extras: [],
          description: '',
          version: 0,
        })
      ).ok,
      (
        await api.saveUser({
          username: 'caja.local',
          displayName: 'Caja local',
          role: 'cashier',
          active: true,
          expectedVersion: 0,
          password: 'Temporal-local-2026!',
        })
      ).ok,
    ];
  });
  expect(setup).toEqual([true, true, true, true]);
  const preferences = await page.evaluate(async () => {
    const api = window.mesaCloud!,
      conf = await api.printConfig();
    if (!conf.ok) throw Error(conf.error.message);
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const saved = await api.savePrintConfig({
      ...conf.data.settings,
      paper: 58,
      logo: canvas.toDataURL('image/png'),
    });
    if (!saved.ok) throw Error(saved.error.message);
    return { paper: saved.data.paper, printers: conf.data.printers };
  });
  expect(preferences.paper).toBe(58);
  await info.attach('impresoras-detectadas', {
    body: JSON.stringify(preferences),
    contentType: 'application/json',
  });
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Cerrar sesión');
  await signIn(page, 'caja.local', 'Temporal-local-2026!');
  await page.getByLabel('Contraseña actual', { exact: true }).fill('Temporal-local-2026!');
  await page.getByLabel('Nueva contraseña', { exact: true }).fill('Caja-personal-2026!');
  await page.getByLabel('Confirma la nueva contraseña').fill('Caja-personal-2026!');
  await click('Guardar contraseña');
  await signIn(page, 'caja.local', 'Caja-personal-2026!');
  await click('Caja');
  await click('Abrir caja');
  await page.getByLabel('Fondo inicial (MXN)').fill('500');
  await click('Confirmar apertura');
  await expect(page.getByRole('heading', { name: 'Caja principal · Abierta' })).toBeVisible();
  await click('Punto de venta');
  await page.getByRole('button', { name: /Menú del día.*Agregar/ }).click();
  await click('Preparar para cobro');
  await click('Confirmar');
  await click('Cobrar pedido');
  await page.getByLabel('Efectivo recibido (MXN)').fill('400');
  await expect(page.getByText('Cambio a devolver')).toContainText('$50.00');
  await click('Confirmar pago');
  await expect(page.getByRole('heading', { name: 'Venta registrada correctamente' })).toBeVisible();
  await page.getByText('Consultar comprobante', { exact: true }).click();
  await expect(page.locator('.thermal-paper')).toContainText('Cambio $50.00');
  await click('Imprimir ticket');
  await expect(page.locator('.print-actions')).toContainText('La venta sigue registrada');
  await page.screenshot({ path: info.outputPath('confirmacion.png') });
  const receipt = await page.evaluate(async () => {
    const api = window.mesaCloud!,
      rows = await api.salesHistory({ folio: 1 });
    if (!rows.ok || rows.data.length !== 1) throw Error('Folio');
    const r = await api.receipt(rows.data[0]!.id);
    if (!r.ok) throw Error('Ticket');
    return r.data;
  });
  expect(receipt.body.payments).toMatchObject([{ received: 40000, amount: 35000, changeDue: 5000 }]);
  expect(receipt.jobs).toHaveLength(1);
  for (const paper of [58, 80] as const) {
    const html = printHtml(receipt, true, paper);
    const base64 = await application!.evaluate(
      async ({ BrowserWindow }, { html, paper }) => {
        const w = new BrowserWindow({
          show: false,
          webPreferences: {
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true,
            partition: 'test-thermal',
          },
        });
        try {
          await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
          return (
            await w.webContents.printToPDF({
              pageSize: { width: paper / 25.4, height: 9 },
              margins: { top: 0, bottom: 0, left: 0, right: 0 },
            })
          ).toString('base64');
        } finally {
          w.destroy();
        }
      },
      { html, paper },
    );
    const pdf = Buffer.from(base64, 'base64'),
      box = pdf.toString('latin1').match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)/);
    expect(Math.abs(Number(box?.[1]) - (paper * 72) / 25.4)).toBeLessThan(2);
    await writeFile(info.outputPath('ticket-' + paper + '.pdf'), pdf);
  }
  await application!.close();
  application = undefined;
  page = await launch(false);
  await page.context().setOffline(true);
  await signIn(page, 'caja.local', 'Caja-personal-2026!');
  await click('Historial de ventas');
  await page.getByRole('button', { name: /P-000001 · Venta pagada/ }).click();
  await expect(page.locator('.thermal-paper')).toContainText('COPIA');
  await click('Reintentar impresión');
  await expect(page.locator('.print-actions')).toContainText('Intento 2');
  await expect(page.locator('.print-actions')).toContainText('La venta sigue registrada');
  const recovered = await page.evaluate(async (id) => {
    const api = window.mesaCloud!,
      doc = await api.receipt(id),
      summary = await api.dashboard();
    if (!doc.ok || !summary.ok) throw Error('Consulta');
    return { doc: doc.data, summary: summary.data };
  }, receipt.id);
  expect(recovered.doc.jobs.map((j) => [j.status, j.copy])).toEqual([
    ['error', 1],
    ['error', 0],
  ]);
  expect(recovered.doc.body).toEqual(receipt.body);
  expect(recovered.summary).toMatchObject({
    gross: 35000,
    count: 1,
    average: 35000,
    net: 35000,
    methods: { cash: 35000 },
  });
  await page.keyboard.press('Escape');
  await click('Caja');
  await expect(page.locator('.cash-entries li')).toHaveCount(1);
  await click('Cerrar caja');
  await page.getByLabel('Efectivo contado (MXN)').fill('850');
  await click('Confirmar cierre');
  await expect(page.locator('.cash-cut')).toContainText('$850.00');
  await expect(page.locator('.cash-cut')).toContainText('Diferencia $0.00');
  await page.screenshot({ path: info.outputPath('corte-850.png') });
  if (process.env.MESACLOUD_TEST_PDF_QUEUE && process.env.MESACLOUD_TEST_PDF_FILE) {
    const device = process.env.MESACLOUD_TEST_PDF_QUEUE;
    expect(device).toMatch(/^MesaCloud review [0-9a-f-]{36}$/);
    await click('Cerrar sesión');
    await signIn(page, 'ana', ownerPassword);
    await expect(page.getByText('Ventas brutas', { exact: true })).toBeVisible();
    const selected = await page.evaluate(async (printer) => {
      const api = window.mesaCloud!,
        config = await api.printConfig();
      if (!config.ok) throw Error('Configuración');
      return api.savePrintConfig({ ...config.data.settings, printer });
    }, device);
    expect(selected.ok).toBe(true);
    await click('Historial de ventas');
    await page.getByRole('button', { name: /P-000001 · Venta pagada/ }).click();
    const file = process.env.MESACLOUD_TEST_PDF_FILE;
    await click('Reintentar impresión');
    await expect(page.locator('.print-actions p').first()).toHaveText(/Enviado al sistema de impresión/, {
      timeout: 50000,
    });
    await expect
      .poll(async () => {
        try {
          const pdf = await readFile(file);
          return pdf.includes(Buffer.from('%%EOF')) ? pdf.toString('ascii', 0, 5) : '';
        } catch {
          return '';
        }
      })
      .toBe('%PDF-');
    await writeFile(info.outputPath('copia-controlador-windows.pdf'), await readFile(file));
    const printed = await page.evaluate(async (id) => window.mesaCloud!.receipt(id), receipt.id);
    expect(printed.ok && printed.data.jobs[0]).toMatchObject({
      status: 'sent',
      copy: 1,
      printer: device,
      attempt: 3,
    });
  }
});

async function seedDiningRoom(page:Page){
  const seeded = await page.evaluate(async () => {
    const api = window.mesaCloud!,
      cat = crypto.randomUUID();
    return [
      await api.saveRestaurant({
        name: 'Casa del Patio',
        address: '',
        phone: '',
        timezone: 'America/Mexico_City',
        expectedVersion: 0,
      }),
      await api.saveUser({
        username: 'luz.sala',
        displayName: 'Luz Sala',
        password: 'Temporal-mesas-2026!',
        role: 'waiter',
        active: true,
        expectedVersion: 0,
      }),
      await api.saveCategory({ id: cat, name: 'Bebidas', icon: '☕', position: 1, active: true, version: 0 }),
      await api.saveProduct({
        id: crypto.randomUUID(),
        categoryId: cat,
        name: 'Café de olla',
        sku: 'CAF',
        price: 4500,
        description: '',
        version: 0,
        active: true,
        available: true,
        variants: [],
        extras: [],
        image: null,
      }),
    ].map((r) => r.ok);
  });
  expect(seeded).toEqual([true, true, true, true]);
}

test('opera el plano offline, asigna una mesa y recupera el pedido del mesero tras reiniciar', async ({}, info) => {
  test.setTimeout(100000);
  let page = await launch();
  await page.context().setOffline(true);
  await seedDiningRoom(page);
  const click = (label: string) => page.getByRole('button', { name: label, exact: true }).click();
  let tableName = 'T-01';
  const card = () => page.locator('.floor-card').filter({ hasText: tableName });
  await click('Mesas');
  await click('Administrar plano');
  await click('Nueva área');
  await page.getByLabel('Nombre del área').fill('Terraza');
  await page.getByLabel('Descripción', { exact: true }).fill('Patio exterior');
  await click('Crear área');
  await click('Nueva mesa');
  await page.getByLabel('Nombre o número de mesa').fill('T-01');
  await click('Crear mesa');
  await click('Nueva mesa');
  await page.getByLabel('Nombre o número de mesa').fill('T-02');
  await click('Crear mesa');
  await click('Volver al servicio');
  await expect(card()).toContainText('Disponible');
  await card().click();
  await page.getByLabel('Comensales', { exact: true }).fill('3');
  await expect(page.getByLabel('Mesero asignado')).toContainText('Luz Sala');
  await click('Confirmar apertura');
  await expect(card()).toContainText('Ocupada');
  await card().click();
  await click('Abrir pedido en POS');
  await expect(page.getByText('Terraza · T-01', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Café de olla.*Agregar/ }).click();
  await expect(page.locator('.pos-line')).toContainText('Café de olla');
  await click('Mesas');
  await expect(card()).toContainText('$45.00');
  await expect(card()).toContainText('3 / 4');
  await expect(card()).toContainText('Luz Sala');
  await card().click();
  await page.getByText('Trasladar mesa', { exact: true }).click();
  await page.getByLabel('Mesa de destino').selectOption({ label: 'Terraza · T-02' });
  await click('Confirmar traslado');
  await expect(card()).toContainText('Disponible');
  tableName = 'T-02';
  await expect(card()).toContainText('$45.00');
  await checkAccessibility(page);
  await page.screenshot({ path: info.outputPath('plano-terraza.png'), fullPage: true });
  const before = await page.evaluate(async () => {
    const r = await window.mesaCloud!.floorPlan();
    if (!r.ok) throw Error(r.error.message);
    return r.data.tables.find((t) => t.name === 'T-02')!;
  });
  await application!.close();
  application = undefined;
  page = await launch(false);
  await page.context().setOffline(true);
  await signIn(page, 'luz.sala', 'Temporal-mesas-2026!');
  await page.getByLabel('Contraseña actual', { exact: true }).fill('Temporal-mesas-2026!');
  await page.getByLabel('Nueva contraseña', { exact: true }).fill('Personal-mesas-2026!');
  await page.getByLabel('Confirma la nueva contraseña').fill('Personal-mesas-2026!');
  await click('Guardar contraseña');
  await signIn(page, 'luz.sala', 'Personal-mesas-2026!');
  await click('Mesas');
  await expect(page.getByRole('button', { name: 'Administrar plano' })).toHaveCount(0);
  const recovered = await page.evaluate(async () => {
    const r = await window.mesaCloud!.floorPlan();
    if (!r.ok) throw Error(r.error.message);
    return r.data.tables.find((t) => t.name === 'T-02')!;
  });
  expect(recovered).toEqual({ ...before, movable: false });
  await card().click();
  await click('Abrir pedido en POS');
  await expect(page.locator('.pos-line')).toContainText('Café de olla');
  await page.getByRole('button', { name: /Café de olla.*Agregar/ }).click();
  await expect(page.locator('.pos-line')).toHaveCount(2);
  await click('Mesas');
  await expect(card()).toContainText('$90.00');
  await card().click();
  await click('Confirmar solicitud de cuenta');
  await expect(card()).toContainText('Cuenta solicitada');
  await click('Activar modo oscuro');
  await page.setViewportSize({ width: 390, height: 850 });
  await checkAccessibility(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('mesa-cuenta-oscuro.png'), fullPage: true });
  const denied = await page.evaluate(() =>
    window.mesaCloud!.floorWrite({
      requestId: crypto.randomUUID(),
      action: {
        id: crypto.randomUUID(),
        version: 0,
        type: 'area',
        name: 'Restringida',
        description: '',
        position: 0,
        active: true,
      },
    }),
  );
  expect(denied).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
});

async function openSol(page:Page,guests=2){
  return page.evaluate(async (guests) => {
    const api = window.mesaCloud!,
      areaId = crypto.randomUUID(),
      id = crypto.randomUUID(),
      plan = await api.floorPlan();
    if (!plan.ok) throw Error(plan.error.message);
    const waiterId = plan.data.waiters.find((w) => w.name === 'Luz Sala')!.id;
    const actions = [
      { type: 'area', id: areaId, name: 'Patio', description: '', position: 1, active: true, version: 0 },
      {
        type: 'table',
        id,
        name: 'Sol',
        capacity: 4,
        position: 0,
        active: true,
        outOfService: false,
        version: 0,
        areaId,
      },
      { type: 'open', id, version: 1, guests, waiterId, folio: null },
    ] as const;
    for (const action of actions) {
      const r = await api.floorWrite({ requestId: crypto.randomUUID(), action });
      if (!r.ok) throw Error(r.error.message);
    }
    const r = await api.floorPlan();
    if (!r.ok) throw Error(r.error.message);
    return r.data.tables[0]!.orderId!;
  },guests);
}

test('envía dos comandas de mesa offline y recupera preparación y cobro tras cierre forzado', async ({}, info) => {
  test.setTimeout(100000);
  let page = await launch();
  await page.context().setOffline(true);
  await seedDiningRoom(page);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const orderId = await openSol(page);
  const recover = async () => {
    await click('Mesas');
    await page.locator('.floor-card').filter({ hasText: 'Sol' }).click();
    await click('Abrir pedido en POS');
  };
  const add = () => page.getByRole('button', { name: /Café de olla.*Agregar/ }).click();
  await click('Caja');
  await click('Abrir caja');
  await page.getByLabel('Fondo inicial (MXN)').fill('100');
  await click('Confirmar apertura');
  await expect(page.getByRole('heading', { name: 'Caja principal · Abierta' })).toBeVisible();
  await recover();
  await add();
  await click('Editar');
  await page.getByLabel('Observaciones', { exact: true }).fill('Sin azúcar');
  await click('Guardar cambios');
  await page.getByRole('button', { name: 'Enviar comanda' }).dblclick();
  await expect(page.getByText('Comanda registrada.', { exact: true })).toBeVisible();
  await expect(page.locator('.prep-card')).toHaveCount(1);
  await click('Comandas');
  await click('Iniciar preparación');
  await expect(page.locator('.prep-state')).toHaveText('En preparación');
  await page.getByLabel('Operación para Café de olla').selectOption('amend');
  await page.getByLabel('Motivo', { exact: true }).fill('Indicaciones del cliente');
  await page.getByLabel('Nueva instrucción', { exact: true }).fill('Sin azúcar, bien caliente');
  await click('Confirmar operación');
  await expect(page.getByText('Instrucción original: Sin azúcar', { exact: true })).toBeVisible();
  await click('Historial de cambios');
  await expect(page.locator('.prep-item ol')).toContainText('Indicaciones del cliente');
  await click('Historial de cambios');
  await click('Marcar listo');
  await expect(page.locator('.prep-state')).toHaveText('Listo');
  await checkAccessibility(page);
  await page.screenshot({ path: info.outputPath('comandas-operacion.png'), fullPage: true });
  await recover();
  await add();
  await click('Enviar comanda');
  await expect(page.locator('.prep-card')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Enviar comanda' })).toBeDisabled();
  const persisted = () =>
    page.evaluate(async (id) => {
      const r = await window.mesaCloud!.prepPage({ orderId: id, page: 0, active: false });
      if (!r.ok) throw Error(r.error.message);
      return r.data;
    }, orderId);
  const before = await persisted();
  expect(before.batches.map((b) => b.lines.map((l) => [l.quantity, l.state, l.note]))).toEqual([
    [[1, 'waiting', '']],
    [[1, 'ready', 'Sin azúcar, bien caliente']],
  ]);
  const proc = application!.process(),
    exited = new Promise<void>((resolve) => proc.once('exit', () => resolve()));
  if (process.platform === 'win32')
    execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
  else proc.kill('SIGKILL');
  await exited;
  application = undefined;
  page = await launch();
  await page.context().setOffline(true);
  await recover();
  expect(await persisted()).toEqual(before);
  await expect(page.locator('.prep-card')).toHaveCount(2);
  await click('Marcar entregado');
  await expect(page.locator('.prep-state').last()).toHaveText('Entregado');
  await page.screenshot({ path: info.outputPath('comandas-pos.png'), fullPage: true });
  await click('Preparar para cobro');
  await click('Confirmar');
  await click('Cobrar pedido');
  await expect(page.locator('.cash-totals dd').last()).toHaveText('$90.00');
  await page.getByLabel('Efectivo recibido (MXN)').fill('100');
  await click('Confirmar pago');
  await expect(page.locator('.cash-totals dd').last()).toHaveText('$0.00');
  const after = await persisted();
  expect(after.batches.map((b) => b.id)).toEqual(before.batches.map((b) => b.id));
  expect(after.batches.every((b) => !b.closed)).toBe(true); // La segunda comanda todavía está pendiente.
});
test('KDS offline entre dos ventanas: estaciones, avisos, preparación, recuperación y cobro', async ({}, info) => {
  test.setTimeout(150000);
  let page = await launch();
  await page.context().setOffline(true);
  await seedDiningRoom(page);
  const orderId = await openSol(page);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const recover = async () => {
    await click('Mesas');
    await page.locator('.floor-card').filter({ hasText: 'Sol' }).click();
    await click('Abrir pedido en POS');
  };
  const add = (name: string) => page.getByRole('button', { name: new RegExp(name + '.*Agregar') }).click();
  const seeded = await page.evaluate(async () => {
    const api = window.mesaCloud!,
      cat = crypto.randomUUID(),
      cold = crypto.randomUUID(),
      pass = 'Temporal-cocina-2026!';
    const results = [
      await api.saveUser({
        username: 'chef',
        displayName: 'Chef de turno',
        role: 'cook',
        active: true,
        expectedVersion: 0,
        password: pass,
      }),
      await api.saveCategory({
        id: cat,
        name: 'Platos',
        position: 2,
        active: true,
        version: 0,
        icon: '🍔',
      }),
    ];
    const rows = await api.catalog({ search: '', status: 'all', category: '', page: 0 });
    if (!rows.ok) throw Error(rows.error.message);
    const drinks = rows.data.categories.find((c) => c.name === 'Bebidas')!.id;
    for (const [name, sku, price, categoryId] of [
      ['Hamburguesa', 'HAM', 9000, cat],
      ['Refresco', 'REF', 3000, drinks],
      ['Flan', 'FLA', 5000, cat],
    ] as const) {
      const r = await api.saveProduct({
        id: crypto.randomUUID(),
        name,
        sku,
        price,
        categoryId,
        description: '',
        variants: [],
        extras: [],
        image: null,
        available: true,
        active: true,
        version: 0,
      });
      if (!r.ok) throw Error(r.error.message);
    }
    const st = await api.kdsConfigure({
      requestId: crypto.randomUUID(),
      version: 1,
      action: { type: 'station', id: cold, name: 'Barra' },
    });
    const route = await api.kdsConfigure({
      requestId: crypto.randomUUID(),
      version: 2,
      action: { type: 'route', kind: 'category', id: drinks, station: cold },
    });
    return results.every((r) => r.ok) && st.ok && route.ok;
  });
  expect(seeded).toBe(true);
  await click('Cocina');
  await click('Configurar cocina');
  await page.getByLabel('Advertencia (min)').fill('4');
  await page.getByLabel('Retraso (min)').fill('9');
  await click('Guardar tiempos');
  await expect(page.getByText('Configuración guardada.')).toBeVisible();
  await click('Configurar cocina');
  const nextWindow = application!.waitForEvent('window');
  await click('Abrir segunda pantalla');
  const k = await nextWindow;
  k.on('pageerror', (e) => rendererErrors.push(e.message));
  await k.context().setOffline(true);
  const denied = await k.evaluate(() =>
    window.mesaCloud!.kdsBoard({ station: 'all', state: 'active', page: 0 }),
  );
  expect(denied).toMatchObject({ ok: false, error: { code: 'UNAUTHENTICATED' } });
  await signIn(k, 'chef', 'Temporal-cocina-2026!');
  await k.getByLabel('Contraseña actual', { exact: true }).fill('Temporal-cocina-2026!');
  await k.getByLabel('Nueva contraseña', { exact: true }).fill('Cocina-personal-2026!');
  await k.getByLabel('Confirma la nueva contraseña').fill('Cocina-personal-2026!');
  await k.getByRole('button', { name: 'Guardar contraseña' }).click();
  await signIn(k, 'chef', 'Cocina-personal-2026!');
  await expect(k.getByText('Sin comandas en esta vista')).toBeVisible();
  expect(await k.evaluate(() => window.mesaCloud!.cashDesk({}))).toMatchObject({
    ok: false,
    error: { code: 'FORBIDDEN' },
  });
  await k.getByRole('button', { name: 'Pantalla completa', exact: true }).click();
  await expect(k.getByRole('button', { name: 'Salir de pantalla completa' })).toBeVisible();
  await k.getByRole('button', { name: 'Salir de pantalla completa' }).click();
  await k.getByRole('button', { name: 'Activar sonido' }).click();
  await expect.poll(() => k.locator('audio').evaluate((a: HTMLAudioElement) => a.ended)).toBe(true);
  await k.locator('audio').evaluate((a) => {
    a.dataset.plays = '0';
    a.addEventListener('playing', () => (a.dataset.plays = String(Number(a.dataset.plays) + 1)));
  });
  await click('Caja');
  await click('Abrir caja');
  await page.getByLabel('Fondo inicial (MXN)').fill('100');
  await click('Confirmar apertura');
  await expect(page.getByRole('heading', { name: 'Caja principal · Abierta' })).toBeVisible();
  await click('Cerrar sesión');
  await signIn(page, 'luz.sala', 'Temporal-mesas-2026!');
  await page.getByLabel('Contraseña actual', { exact: true }).fill('Temporal-mesas-2026!');
  await page.getByLabel('Nueva contraseña', { exact: true }).fill('Personal-sala-2026!');
  await page.getByLabel('Confirma la nueva contraseña').fill('Personal-sala-2026!');
  await click('Guardar contraseña');
  await signIn(page, 'luz.sala', 'Personal-sala-2026!');
  await recover();
  await add('Hamburguesa');
  await click('Sumar Hamburguesa');
  await add('Refresco');
  await expect(page.locator('.pos-ticket dd').last()).toHaveText('$210.00');
  await click('Enviar comanda');
  const card = k.locator('.kds-card');
  await expect(card).toHaveCount(1, { timeout: 3500 });
  await expect(card).toContainText('2 × Hamburguesa');
  await expect(card).toContainText('Luz Sala');
  await expect(k.getByText('Nueva comanda recibida')).toBeVisible();
  await expect(k.locator('audio')).toHaveAttribute('data-plays', '1');
  await k.getByRole('button', { name: 'Iniciar pendientes (2)' }).click();
  await k.getByLabel('Estación', { exact: true }).selectOption({ label: 'Barra' });
  await expect(card.locator('li')).toHaveCount(1);
  await expect(card).toContainText('Refresco');
  await k.getByRole('button', { name: 'Marcar listo' }).click();
  await expect(page.locator('.prep-item').filter({ hasText: 'Refresco' })).toContainText('Listo', {
    timeout: 3500,
  });
  await k.getByLabel('Estación', { exact: true }).selectOption('all');
  await expect(card).toContainText('1 de 3 unidades listas');
  await k.getByRole('button', { name: 'Marcar listo' }).click();
  await expect(card).toContainText('3 de 3 unidades listas');
  await expect(k.locator('audio')).toHaveAttribute('data-plays', '1');
  await checkAccessibility(k);
  await k.screenshot({ path: info.outputPath('cocina-listos.png') });
  await k.clock.install();
  await k.clock.fastForward(5 * 60000);
  await expect(card.locator('.kds-priority')).toContainText('Advertencia');
  await k.clock.fastForward(5 * 60000);
  await expect(card.locator('.kds-priority')).toContainText('Retraso');
  await k.getByRole('button', { name: 'Activar modo oscuro' }).click();
  await k.setViewportSize({ width: 800, height: 700 });
  expect(await k.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await checkAccessibility(k);
  await k.screenshot({ path: info.outputPath('cocina-tablet-oscura.png') });
  await click('Mesas');
  await page.locator('.floor-card').filter({ hasText: 'Sol' }).click();
  await expect(page.getByLabel('Estado de cocina')).toContainText('Listo · 3');
  await click('Abrir pedido en POS');
  for (const name of ['Refresco', 'Hamburguesa'])
    await page
      .locator('.prep-item')
      .filter({ hasText: name })
      .getByRole('button', { name: 'Marcar entregado' })
      .click();
  await expect(card).toHaveCount(0);
  await k.getByRole('button', { name: 'Silenciar sonido' }).click();
  await add('Flan');
  await click('Enviar comanda');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Comanda 2');
  await expect(card.locator('li')).toHaveCount(1);
  await expect(card).toContainText('Flan');
  await expect(k.locator('audio')).toHaveAttribute('data-plays', '1');
  const read = () =>
    page.evaluate(async (id) => {
      const r = await window.mesaCloud!.prepPage({ orderId: id, page: 0, active: false });
      if (!r.ok) throw Error(r.error.message);
      return r.data;
    }, orderId);
  await k.getByRole('button', { name:'Activar sonido' }).click();
  await expect(k.locator('audio')).toHaveAttribute('data-plays','2');
  const before = await read();
  const proc = application!.process(),
    exited = new Promise<void>((r) => proc.once('exit', () => r()));
  if (process.platform === 'win32')
    execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
  else proc.kill('SIGKILL');
  await exited;
  application = undefined;
  page = await launch();
  await page.context().setOffline(true);
  await click('Cocina');
  await expect(page.locator('.kds-card')).toContainText('Flan');
  await expect(page.getByText('Nueva comanda recibida')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Silenciar sonido'})).toBeVisible();
  expect(await page.locator('audio').evaluate((audio:HTMLAudioElement)=>audio.currentTime)).toBe(0);
  await page.getByLabel('Estado', { exact: true }).selectOption('all');
  await expect(page.locator('.kds-card')).toHaveCount(2);
  expect(await read()).toEqual(before);
  await recover();
  await expect(page.locator('.pos-ticket dd').last()).toHaveText('$260.00');
  await click('Preparar para cobro');
  await click('Confirmar');
  await click('Cobrar pedido');
  await page.getByLabel('Efectivo recibido (MXN)').fill('300');
  await click('Confirmar pago');
  await expect(page.getByText('Pedido pagado', { exact: true })).toBeVisible();
  await expect(page.locator('.cash-totals dd').last()).toHaveText('$0.00');
  const after = await read();
  expect(after.batches.map((b) => b.lines)).toEqual(before.batches.map((b) => b.lines));
});
test('une dos servicios desde el plano y solicita la división desde sala', async()=>{
  const page=await launch();
  await page.context().setOffline(true);
  await seedDiningRoom(page);
  await openSol(page);
  const second=await page.evaluate(async()=>{
    const api=window.mesaCloud!,plan=await api.floorPlan();
    if(!plan.ok)throw Error(plan.error.message);
    const id=crypto.randomUUID(),first=plan.data.tables[0]!;
    for(const action of [
      {type:'table',id,version:0,areaId:first.areaId,name:'Luna',capacity:4,position:2,active:true,outOfService:false},
      {type:'open',id,version:1,guests:2,waiterId:first.waiterId!,folio:null}
    ] as const){
      const r=await api.floorWrite({requestId:crypto.randomUUID(),action});
      if(!r.ok)throw Error(r.error.message);
    }
    return id;
  });
  await page.getByRole('button',{name:'Mesas',exact:true}).click();
  const sol=page.locator('.floor-card').filter({has:page.getByText('Sol',{exact:true})});
  await sol.click();
  await page.getByText('Unir servicios de mesa',{exact:true}).click();
  await page.getByLabel('Mesa para unir').selectOption(second);
  await page.getByRole('button',{name:'Confirmar unión'}).click();
  await expect(sol).toContainText('Unida con Luna');
  await sol.click();await page.getByRole('button',{name:'Solicitar división a caja'}).click();
  await expect(sol).toContainText('División solicitada');
  const plan=await page.evaluate(()=>window.mesaCloud!.floorPlan());
  expect(plan.ok && plan.data.tables.map(t=>t.folio)).toEqual([1,2]);
});
test('divide $480 por productos, recupera los abonos offline y cuadra venta y corte', async ({}, info) => {
  test.setTimeout(110000);
  let page = await launch();
  await page.context().setOffline(true);
  await seedDiningRoom(page);
  const id = await openSol(page, 3);
  const session = await page.evaluate(async (id) => {
    const api = window.mesaCloud!;
    function ok<T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }) {
      if (!r.ok) throw Error(r.error.message);
      return r.data;
    }
    const catalog = ok(await api.catalog({ search: '', category: '', status: 'all', page: 0 }));
    let order = ok(await api.getOrder(id));
    for (const [name, price, qty] of [
      ['Menú', 15000, 2],
      ['Especial', 18000, 1],
    ] as const) {
      const productId = crypto.randomUUID();
      ok(
        await api.saveProduct({
          id: productId,
          categoryId: catalog.categories[0]!.id,
          name,
          sku: name,
          price,
          taxRate: 0,
          available: true,
          active: true,
          description: '',
          variants: [],
          extras: [],
          image: null,
          version: 0,
        }),
      );
      order = ok(
        await api.changeOrder({
          id,
          version: order.version,
          requestId: crypto.randomUUID(),
          action: { type: 'add', productId, productVersion: 1, variant: null, extras: [] },
        }),
      );
      if (qty > 1)
        order = ok(
          await api.changeOrder({
            id,
            version: order.version,
            requestId: crypto.randomUUID(),
            action: { type: 'line', lineId: order.lines.at(-1)!.id, quantity: qty, note: '' },
          }),
        );
    }
    ok(
      await api.prepWrite({
        requestId: crypto.randomUUID(),
        action: { type: 'send', orderId: id, version: order.version },
      }),
    );
    const batch = ok(await api.prepPage({ orderId: id, active: true, page: 0 })).batches[0]!;
    for (const line of batch.lines) {
      let version = line.version;
      for (const target of ['cooking', 'ready', 'delivered'] as const)
        ok(
          await api.prepWrite({
            requestId: crypto.randomUUID(),
            action: { type: 'advance', lineId: line.id, version: version++, target },
          }),
        );
    }
    ok(
      await api.changeOrder({
        id,
        requestId: crypto.randomUUID(),
        version: order.version,
        action: { type: 'state', state: 'pending' },
      }),
    );
    const terminal = ok(await api.cashDesk({})).terminals[0]!;
    return ok(
      await api.cashWrite({
        requestId: crypto.randomUUID(),
        action: { type: 'open', terminalId: terminal.id, opening: 0 },
      }),
    ).sessionId;
  }, id);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const checkout = async () => {
    await click('Mesas');
    await page.locator('.floor-card').filter({ hasText: 'Sol' }).click();
    await click('Abrir pedido en POS');
    await click('Cobrar pedido');
  };
  await checkout();
  await page.getByText('Dividir cuenta', { exact: true }).click();
  await page.getByLabel('Distribución', { exact: true }).selectOption('items');
  await page.getByLabel('Número de subcuentas').selectOption('3');
  for (const label of ['Cuenta 1 · Menú', 'Cuenta 3 · Menú', 'Cuenta 2 · Especial'])
    await page.getByLabel(label, { exact: true }).fill('1');
  await click('Confirmar división');
  const choose = (n: number) =>
    page.getByRole('button', { name: new RegExp('^Subcuenta ' + n + ' ·') }).click();
  await choose(1);
  await expect(page.getByLabel('Importe a aplicar (MXN)')).toHaveValue('150.00');
  await page.getByLabel('Efectivo recibido (MXN)').fill('200');
  await click('Confirmar pago');
  await expect(page.getByRole('button', { name: 'Subcuenta 1 · Liquidada' })).toBeVisible();
  await choose(2);
  await page.getByLabel('Método de pago').selectOption('card');
  await page.getByLabel('Confirmo que el pago se realizó por el medio externo.').check();
  await click('Confirmar pago');
  await expect(page.getByRole('button', { name: 'Subcuenta 2 · Liquidada' })).toBeVisible();
  await expect(page.locator('.cash-totals dd').last()).toHaveText('$150.00');
  await page.screenshot({ path: info.outputPath('subcuentas-pendientes.png') });
  const proc = application!.process(),
    exit = new Promise<void>((r) => proc.once('exit', () => r()));
  if (process.platform === 'win32')
    execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
  else proc.kill('SIGKILL');
  await exit;
  application = undefined;
  page = await launch();
  await page.context().setOffline(true);
  await checkout();
  await expect(page.getByRole('button', { name: /Subcuenta .*Liquidada/ })).toHaveCount(2);
  await choose(3);
  await expect(page.getByLabel('Importe a aplicar (MXN)')).toHaveValue('150.00');
  await page.getByLabel('Efectivo recibido (MXN)').fill('150');
  await click('Confirmar pago');
  await expect(page.locator('.cash-totals dd').last()).toHaveText('$0.00');
  const result = await page.evaluate(
    async ({ id, session }) => {
      const api = window.mesaCloud!;
      function ok<T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }) {
        if (!r.ok) throw Error(r.error.message);
        return r.data;
      }
      const v = ok(await api.checkout(id)),
        records = [];
      for (const part of v.parts) {
        const r = ok(await api.receipt(part.receipts[0]!));
        records.push([r.amount, r.body.part, r.body.table, r.body.payments[0]!.method]);
      }
      const reports = ok(await api.dashboard()),
        floor = ok(await api.floorPlan()),
        desk = ok(await api.cashDesk({ sessionId: session }));
      ok(
        await api.cashWrite({
          requestId: crypto.randomUUID(),
          action: { type: 'close', sessionId: session, version: desk.selected!.version, counted: 30000 },
        }),
      );
      const cut = ok(await api.cashDesk({ sessionId: session })).closure;
      const audit=ok(await api.listAudit()).map(e=>e.action);
      return {
        actions:audit.filter(a=>['order.split','cash.cash','cash.card','floor.close','cash.close'].includes(a)).sort(),
        records,
        count: reports.count,
        net: reports.net,
        methods: reports.methods,
        state: floor.tables[0]!.state,
        cut: cut?.difference,
        batches: ok(await api.prepPage({ orderId: id, page: 0, active: false })).batches.length,
      };
    },
    { id, session },
  );
  expect(result).toEqual({
    records: [
      [15000, 'Subcuenta 1', 'Patio · Sol', 'cash'],
      [18000, 'Subcuenta 2', 'Patio · Sol', 'card'],
      [15000, 'Subcuenta 3', 'Patio · Sol', 'cash'],
    ],
    count: 1,
    actions:['cash.card','cash.cash','cash.cash','cash.close','floor.close','order.split'],
    net: 48000,
    methods: { cash: 30000, card: 18000, transfer: 0 },
    state: 'free',
    cut: 0,
    batches: 1,
  });
  await page.screenshot({ path: info.outputPath('subcuentas-liquidadas.png') });
  const printer=process.env.MESACLOUD_TEST_PDF_QUEUE,file=process.env.MESACLOUD_TEST_PDF_FILE;
  if(printer && file){
    expect(printer).toMatch(/^MesaCloud review [0-9a-f-]{36}$/);
    const previous=await readFile(file).catch(()=>Buffer.alloc(0));
    async function printedAfter(prior:Buffer) {
      let document=Buffer.alloc(0);
      await expect.poll(async()=>{
        document=await readFile(file!).catch(()=>Buffer.alloc(0));
        return document.includes(Buffer.from('%%EOF')) && !document.equals(prior);
      },{timeout:30000}).toBe(true);
      return document;
    }
    const saved=await page.evaluate(async printer=>{
      const api=window.mesaCloud!,cfg=await api.printConfig();
      if(!cfg.ok)throw Error(cfg.error.message);
      return api.savePrintConfig({...cfg.data.settings,printer});
    },printer); expect(saved.ok).toBe(true);
    const panel=page.locator('.split-accounts .receipt-view');
    await panel.getByText('Consultar comprobante',{exact:true}).click();
    await expect(panel.locator('.thermal-paper')).toContainText('Subcuenta 3');
    await panel.getByRole('button',{name:'Imprimir ticket'}).click();
    await expect(panel.locator('.print-actions p').first()).toHaveText(/Enviado al sistema de impresión/,{timeout:50000});
    const original=await printedAfter(previous);
    await writeFile(info.outputPath('subcuenta-3-original.pdf'),original);
    await panel.getByRole('button',{name:'Reimprimir copia'}).click();
    await expect(panel.locator('.print-actions p').first()).toHaveText(/Enviado al sistema de impresión/,{timeout:50000});
    await expect(panel.locator('.print-actions')).toContainText('Intento 2');
    await writeFile(info.outputPath('subcuenta-3-controlador.pdf'),await printedAfter(original));
  }
});
test('guarda datos reales sin internet y los conserva tras reiniciar', async ({}, testInfo) => {
  let page = await launch();
  await page.context().setOffline(true);
  await expect(page.getByText('Conectada', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Punto de venta' })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('inicio.png'), fullPage: true });
  await page.getByRole('button', { name: 'Configurar mi establecimiento' }).click();
  await page.getByLabel('Nombre comercial').fill('Café de integración');
  await page.getByLabel('Dirección', { exact: true }).fill('Av. México 123');
  await page.getByLabel('Teléfono', { exact: true }).fill('55 1234 5678');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('status')).toHaveText('Los datos de tu establecimiento se guardaron correctamente.');
  await application!.close(); application = undefined;
  page = await launch();
  await expect(page.getByRole('heading', { name: 'Operación de Café de integración' })).toBeVisible();
  await expect(page.getByText('Ventas brutas',{exact:true})).toBeVisible();
  await page.getByRole('button', { name: 'Ver mi establecimiento' }).click();
  await expect(page.getByLabel('Dirección', { exact: true })).toHaveValue('Av. México 123');
  await page.getByRole('button', { name: 'Sistema', exact: true }).click();
  await expect(page.getByText('WAL', { exact: true })).toBeVisible();
  await expect(page.getByText(join(profile, 'data', 'mesacloud.sqlite'), { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('sistema.png'), fullPage: true });
});

test('mantiene sandbox, bloquea entradas inválidas y muestra el tema oscuro', async ({}, testInfo) => {
  const page = await launch();
  const sandboxedRenderers = await application!.evaluate(({ app }) => app.getAppMetrics().filter(process => process.type === 'Tab').map(process => process.sandboxed));
  expect(sandboxedRenderers.length).toBeGreaterThan(0);
  expect(sandboxedRenderers.every(Boolean)).toBe(true);
  expect(await page.evaluate(() => ({ node: typeof Reflect.get(window, 'require'), api: Object.keys(window.mesaCloud ?? {}) }))).toEqual({ node: 'undefined', api: ['lanStatus','lanConfigure','lanStartPairing','lanCancelPairing','lanAuthorizeDevice','lanRevokeDevice','lanRotateTls','lanExportCa','lanFirewall','kdsAlerts','openKitchen','onKitchenChange','kdsBoard','kdsMappings','kdsConfigure','kdsSummary','prepPage','prepEvents','prepWrite','floorPlan','floorWrite','salesHistory','receipt','dashboard','printConfig','savePrintConfig','printReceipt','cashDesk','checkout','splitBill','cashWrite','posCatalog','orderHistory','getOrder','changeOrder','catalog', 'saveCategory', 'saveProduct', 'getStatus', 'saveRestaurant', 'authState', 'bootstrap', 'login', 'logout', 'listUsers', 'saveUser', 'changePassword', 'recoverOwner', 'rotateRecovery', 'listAudit', 'updateStatus', 'checkUpdates', 'downloadUpdate', 'installUpdate', 'setUpdateChannel'] });
  const result = await page.evaluate(() => window.mesaCloud!.saveRestaurant({ name: '', address: '', phone: '', timezone: 'America/Mexico_City', expectedVersion: 0 }));
  expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
  const state = await page.evaluate(() => window.mesaCloud!.getStatus());
  expect(state).toMatchObject({ ok: true, data: { restaurant: null } });
  await page.getByRole('button', { name: 'Activar modo oscuro' }).click();
  await expect(page.locator('html')).toHaveClass('dark');
  await page.screenshot({ path: testInfo.outputPath('oscuro.png'), fullPage: true });
  await page.setViewportSize({ width: 820, height: 720 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('compacto.png'), fullPage: true });
});

test('recupera el último guardado tras terminar el proceso inesperadamente', async () => {
  let page = await launch();
  await page.getByRole('button', { name: 'Configurar mi establecimiento' }).click();
  await page.getByLabel('Nombre comercial').fill('Persistencia ante cierre');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('status')).toBeVisible();
  const process = application!.process();
  const exited = new Promise<void>(resolve => process.once('exit', () => resolve()));
  // On Windows Playwright may wrap Electron; terminate this test's complete tree.
  if (globalThis.process.platform === 'win32') execFileSync('taskkill', ['/PID', String(process.pid), '/T', '/F'], { windowsHide: true });
  else process.kill('SIGKILL');
  await exited;
  application = undefined;
  page = await launch();
  await expect(page.getByRole('heading', { name: 'Operación de Persistencia ante cierre' })).toBeVisible();
  const result = await page.evaluate(() => window.mesaCloud!.getStatus());
  expect(result).toMatchObject({ ok: true, data: { integrity: 'ok', restaurant: { name: 'Persistencia ante cierre', version: 1 } } });
});

async function signIn(page: Page, username: string, password: string) {
  await expect(page.getByRole('heading', { name: 'Inicia sesión' })).toBeVisible();
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
}
async function checkAccessibility(page: Page) {
  // Electron has a single frameless renderer; no auxiliary browser target is supported.
  const result = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(result.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => ({ target: node.target, message: node.failureSummary })) }))).toEqual([]);
}

test('acceso inicial y controles protegidos sin sesión', async ({}, testInfo) => {
  const page = await launch(false);
  await checkAccessibility(page);
  expect(await page.evaluate(() => window.mesaCloud!.getStatus())).toMatchObject({ ok: false, error: { code: 'UNAUTHENTICATED' } });
  expect(await page.evaluate(() => window.mesaCloud!.listUsers())).toMatchObject({ ok: false, error: { code: 'UNAUTHENTICATED' } });
  await page.screenshot({ path: testInfo.outputPath('alta-propietario.png'), fullPage: true });
  await page.getByRole('button', { name: 'Activar modo oscuro' }).click();
  await checkAccessibility(page);
});

test('administra un usuario real, obliga cambiar contraseña y aplica permisos', async ({}, testInfo) => {
  const page = await launch();
  await page.context().setOffline(true);
  await page.getByRole('button', { name: 'Usuarios y permisos', exact: true }).click();
  await page.getByRole('button', { name: 'Agregar usuario', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByLabel('Nombre de la persona', { exact: true }).fill('Luis Caja');
  await page.getByLabel('Nombre de usuario', { exact: true }).fill('luis.caja');
  await page.getByLabel('Contraseña temporal', { exact: true }).fill('Temporal-local-2026!');
  await page.getByRole('button', { name: 'Guardar usuario' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByRole('cell', { name: 'Luis Caja luis.caja' })).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('usuarios.png'), fullPage: true });
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await signIn(page, 'luis.caja', 'Temporal-local-2026!');
  await expect(page.getByRole('heading', { name: 'Cambia tu contraseña temporal' })).toBeVisible();
  expect(await page.evaluate(() => window.mesaCloud!.getStatus())).toMatchObject({ ok: false, error: { code: 'PASSWORD_CHANGE_REQUIRED' } });
  await page.getByLabel('Contraseña actual', { exact: true }).fill('Temporal-local-2026!');
  await page.getByLabel('Nueva contraseña', { exact: true }).fill('Mi-frase-personal-2026!');
  await page.getByLabel('Confirma la nueva contraseña', { exact: true }).fill('Mi-frase-personal-2026!');
  await page.getByRole('button', { name: 'Guardar contraseña' }).click();
  await signIn(page, 'luis.caja', 'Mi-frase-personal-2026!');
  await expect(page.getByRole('heading', { name: 'Un buen servicio empieza aquí.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Usuarios y permisos', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.mesaCloud!.saveRestaurant({ name: 'Intento sin permiso', address: '', phone: '', timezone: 'America/Mexico_City', expectedVersion: 0 }))).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  await page.getByRole('button', { name: 'Establecimiento', exact: true }).click();
  await expect(page.getByLabel('Nombre comercial')).toBeDisabled();
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await signIn(page, 'ana', ownerPassword);
  await page.getByRole('button', { name: 'Usuarios y permisos', exact: true }).click();
  await page.getByRole('button', { name: 'Editar a Luis Caja' }).click();
  await page.getByLabel('Estado de acceso').selectOption('inactive');
  await page.getByRole('button', { name: 'Guardar usuario' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar cambios de acceso' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar cambios de acceso' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByRole('cell', { name: 'Inactivo', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Registro de actividad' }).click();
  await expect(page.getByRole('cell', { name: 'user.updated', exact: true })).toBeVisible();
});

test('recupera al propietario con la clave inicial estando sin conexión', async () => {
  const page = await launch(false);
  await page.context().setOffline(true);
  await page.getByLabel('Tu nombre', { exact: true }).fill('Propietaria local');
  await page.getByLabel('Usuario', { exact: true }).fill('propietaria');
  await page.getByLabel('Contraseña', { exact: true }).fill(ownerPassword);
  await page.getByLabel('Confirma la contraseña', { exact: true }).fill(ownerPassword);
  await page.getByRole('button', { name: 'Crear cuenta propietaria' }).click();
  const key = await page.locator('code').innerText();
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  await page.getByRole('button', { name: 'Ya guardé mi clave' }).click();
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await page.getByRole('button', { name: 'Recuperar cuenta propietaria' }).click();
  await page.getByLabel('Usuario', { exact: true }).fill('propietaria');
  await page.getByLabel('Clave de recuperación', { exact: true }).fill(key);
  const replacement = 'Credencial-recuperada-2026!';
  await page.getByLabel('Nueva contraseña', { exact: true }).fill(replacement);
  await page.getByLabel('Confirma la contraseña', { exact: true }).fill(replacement);
  await page.getByRole('button', { name: 'Restablecer contraseña' }).click();
  await signIn(page, 'propietaria', replacement);
  await expect(page.getByRole('heading', { name: 'Un buen servicio empieza aquí.' })).toBeVisible();
});

test('legibilidad, teclado, diálogos y resoluciones con ambos temas', async ({}, testInfo) => {
  const page = await launch();
  await checkAccessibility(page);
  await page.getByRole('button', { name: 'Configurar mi establecimiento' }).click();
  await checkAccessibility(page);
  await page.getByLabel('Nombre comercial').fill('MesaCloud de prueba');
  await page.getByLabel('Horarios de atención').fill('Lunes a sábado, 9:00 a 20:00');
  await page.getByLabel('Mensaje al pie del ticket').fill('Gracias por tu visita');
  await page.getByLabel('Formato de fecha').selectOption('yyyy-MM-dd');
  await page.getByLabel('Tasa de impuesto').selectOption('1600');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('status')).toContainText('se guardaron correctamente');
  await page.getByRole('button', { name: 'Inicio', exact: true }).click();
  await expect(page.getByText('Ventas brutas',{exact:true})).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('inicio-configurado.png'), fullPage: true });
  for (const dark of [false, true]) {
    if (dark) await page.getByRole('button', { name: 'Activar modo oscuro' }).click();
    for (const width of [1440, 1024, 820, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await checkAccessibility(page);
      if (width === 390 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`${dark ? 'oscuro' : 'claro'}-${width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.getByRole('button', { name: 'Usuarios y permisos', exact: true }).click();
  const opener = page.getByRole('button', { name: 'Agregar usuario', exact: true });
  await opener.click(); await checkAccessibility(page);
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => Boolean(document.querySelector('dialog[open]')?.contains(document.activeElement)))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible(); await expect(opener).toBeFocused();
  await page.getByRole('button', { name: 'Sistema', exact: true }).click();
  await checkAccessibility(page);
  expect(await page.evaluate(() => window.mesaCloud!.getStatus())).toMatchObject({ ok: true, data: { restaurant: { taxBps: 1600, receiptFooter: 'Gracias por tu visita', dateFormat: 'yyyy-MM-dd' } } });
  await page.getByRole('button', { name: 'Actualizaciones', exact: true }).click();
  await expect(page.getByText('La distribución de actualizaciones aún no está configurada.', { exact: false })).toBeVisible();
  await checkAccessibility(page);
});

test('administra LAN segura, empareja una tablet secundaria, propaga comandas en tiempo real sin internet y revoca el dispositivo', async ({}, testInfo) => {
  const page = await launch();
  await page.context().setOffline(true);

  const port = await new Promise<number>((resolvePort, rejectPort) => {
    const s = createNetServer();
    s.once('error', rejectPort);
    s.listen(0, '127.0.0.1', () => {
      const address = s.address();
      const chosen = typeof address === 'object' && address ? address.port : 0;
      s.close(() => resolvePort(chosen));
    });
  });

  const seeded = await page.evaluate(async () => {
    const api = window.mesaCloud!;
    const catId = crypto.randomUUID();
    const prodId = crypto.randomUUID();
    const areaId = crypto.randomUUID();
    const tableId = crypto.randomUUID();
    const r1 = await api.saveRestaurant({
      name: 'Restaurante LAN',
      address: 'Calle Local 10',
      phone: '',
      timezone: 'America/Mexico_City',
      taxBps: 1600,
      taxIncluded: true,
      expectedVersion: 0,
    });
    const r2 = await api.saveCategory({ id: catId, name: 'Cocina', icon: '🌮', position: 0, active: true, version: 0 });
    const r3 = await api.saveProduct({
      id: prodId,
      categoryId: catId,
      sku: 'TL01',
      name: 'Taco LAN',
      description: '',
      price: 12000,
      active: true,
      available: true,
      version: 0,
      image: null,
      variants: [],
      extras: [],
    });
    const r4 = await api.floorWrite({
      requestId: crypto.randomUUID(),
      action: { type: 'area', id: areaId, version: 0, name: 'Terraza', description: '', position: 0, active: true },
    });
    const r5 = await api.floorWrite({
      requestId: crypto.randomUUID(),
      action: { type: 'table', id: tableId, areaId, version: 0, name: 'T-01', capacity: 4, position: 0, active: true, outOfService: false },
    });
    const r6 = await api.saveUser({
      displayName: 'Elena Sala',
      username: 'elena.sala',
      password: 'Temporal-lan-2026!',
      role: 'waiter',
      active: true,
      expectedVersion: 0,
    });
    return [r1, r2, r3, r4, r5, r6].every((r) => r.ok);
  });
  expect(seeded).toBe(true);

  await page.getByRole('button', { name: 'Red local', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Red local', exact: true })).toBeVisible();
  await expect(page.getByText('Deshabilitado', { exact: true })).toBeVisible();
  await checkAccessibility(page);

  await page.getByLabel(/Habilitar servidor LAN/).check();
  await page.getByLabel('Puerto HTTPS local').fill(String(port));
  await page.getByLabel(/127\.0\.0\.1/).check();
  await page.getByRole('button', { name: 'Guardar configuración LAN' }).click();
  await expect(page.getByText(`https://127.0.0.1:${port}`)).toBeVisible();

  await page.getByRole('button', { name: 'Generar código de emparejamiento' }).click();
  const pairingCode = (await page.locator('.lan-code-box strong').innerText()).trim();
  expect(pairingCode).toMatch(/^MC-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await page.screenshot({ path: testInfo.outputPath('lan-administracion.png'), fullPage: true });

  // Verify TLS certificate enforcement directly against the running Electron LAN server:
  // 1) Unverified connection without installation Root CA MUST fail.
  const exportedCa = await page.evaluate(() => window.mesaCloud!.lanExportCa());
  expect(exportedCa.ok).toBe(true);
  if (!exportedCa.ok) return;

  await expect(
    new Promise((res, rej) => {
      const s = tlsConnect({ host: '127.0.0.1', port, rejectUnauthorized: true });
      s.once('secureConnect', () => { s.destroy(); res(true); });
      s.once('error', rej);
    }),
  ).rejects.toBeDefined();

  // 2) Verified connection with installation Root CA succeeds and yields the server SPKI pin for Chromium.
  const leafSpkiPin = await new Promise<string>((res, rej) => {
    const s = tlsConnect({ host: '127.0.0.1', port, ca: exportedCa.data.pem, rejectUnauthorized: true }, () => {
      const peer = s.getPeerX509Certificate();
      s.end();
      if (!peer) { rej(new Error('Sin certificado TLS')); return; }
      const spkiDer = new X509Certificate(peer.raw).publicKey.export({ type: 'spki', format: 'der' });
      res(createHash('sha256').update(spkiDer).digest('base64'));
    });
    s.once('error', rej);
  });

  const tabletBrowser = await chromium.launch({
    channel: 'msedge',
    args: [`--ignore-certificate-errors-spki-list=${leafSpkiPin}`],
  });
  try {
    const tabletContext = await tabletBrowser.newContext({
      ignoreHTTPSErrors: false,
      viewport: { width: 1024, height: 768 },
    });
    // Simulate internet loss while local router keeps 127.0.0.1 LAN active.
    await tabletContext.route('**/*', (route) => {
      const target = new URL(route.request().url());
      if (target.hostname !== '127.0.0.1') return route.abort('internetdisconnected');
      return route.continue();
    });

    const tablet = await tabletContext.newPage();
    tablet.on('pageerror', (err) => rendererErrors.push(err.message));
    await tablet.goto(`https://127.0.0.1:${port}/`);
    await expect(tablet.getByRole('heading', { name: 'Emparejar este equipo' })).toBeVisible();
    await checkAccessibility(tablet);

    await tablet.getByLabel('Nombre de este dispositivo').fill('Tablet Terraza');
    await tablet.getByLabel('Código de emparejamiento').fill(pairingCode);
    await tablet.getByRole('button', { name: 'Solicitar emparejamiento' }).click();

    await expect(tablet.getByRole('heading', { name: 'Confirma en el equipo principal' })).toBeVisible();
    const verifyCode = (await tablet.locator('.lan-code-box strong').innerText()).trim();
    expect(verifyCode).toHaveLength(6);

    // Owner authorizes the pending tablet on the Main PC
    await page.getByRole('button', { name: 'Actualizar diagnóstico' }).click();
    await expect(page.getByText(verifyCode, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Autorizar equipo' }).click();

    // Secondary tablet automatically claims credential and shows login
    await signIn(tablet, 'elena.sala', 'Temporal-lan-2026!');
    await expect(tablet.getByRole('heading', { name: 'Cambia tu contraseña temporal' })).toBeVisible();
    await tablet.getByLabel('Contraseña actual', { exact: true }).fill('Temporal-lan-2026!');
    await tablet.getByLabel('Nueva contraseña', { exact: true }).fill('Elena-segura-2026!');
    await tablet.getByLabel('Confirma la nueva contraseña', { exact: true }).fill('Elena-segura-2026!');
    await tablet.getByRole('button', { name: 'Guardar contraseña' }).click();
    await signIn(tablet, 'elena.sala', 'Elena-segura-2026!');

    // Administrative modules are hidden on secondary devices
    await expect(tablet.getByRole('button', { name: 'Red local', exact: true })).toHaveCount(0);
    await expect(tablet.getByRole('button', { name: 'Usuarios y permisos', exact: true })).toHaveCount(0);

    // Waiter opens table T-01 on the secondary tablet, adds Taco LAN, and sends comanda
    await expect(tablet.getByRole('heading', { name: 'Plano de mesas' })).toBeVisible();
    await tablet.getByRole('button', { name: /T-01/ }).click();
    await tablet.getByLabel('Comensales').fill('2');
    await tablet.getByRole('button', { name: 'Confirmar apertura' }).click();
    await tablet.getByRole('button', { name: /T-01/ }).click();
    await tablet.getByRole('button', { name: 'Abrir pedido en POS' }).click();

    await tablet.getByRole('button', { name: /Taco LAN.*Agregar/ }).dblclick();
    await expect(tablet.locator('.pos-ticket dd').last()).toHaveText('$120.00');
    await tablet.getByRole('button', { name: 'Enviar comanda' }).click();
    await expect(tablet.getByText('Comanda registrada.')).toBeVisible();
    await tablet.screenshot({ path: testInfo.outputPath('tablet-pos-comanda.png'), fullPage: true });

    // Main PC Kitchen screen sees the comanda immediately and marks it Ready
    await page.getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.locator('.kds-card')).toContainText('Taco LAN');
    await page.getByRole('button', { name: 'Iniciar preparación' }).click();
    await page.getByRole('button', { name: 'Marcar listo' }).click();

    // Tablet receives real-time WSS notification and marks item Delivered right from the tablet!
    await expect(tablet.getByRole('button', { name: 'Marcar entregado' })).toBeVisible();
    await tablet.getByRole('button', { name: 'Marcar entregado' }).click();
    await expect(tablet.getByLabel('Seguimiento de preparación')).toContainText('Entregado');

    // Main PC revokes the tablet -> Tablet immediately loses access and returns to pairing screen
    await page.getByRole('button', { name: 'Red local', exact: true }).click();
    await checkAccessibility(page);
    await page.getByRole('button', { name: 'Activar modo oscuro' }).click();
    await checkAccessibility(page);
    await page.getByRole('button', { name: 'Revocar acceso' }).click();
    await page.getByRole('button', { name: 'Confirmar revocación' }).click();

    await expect(tablet.getByRole('heading', { name: 'Emparejar este equipo' })).toBeVisible();
  } finally {
    await tabletBrowser.close();
  }
});
