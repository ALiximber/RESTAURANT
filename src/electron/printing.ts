import { BrowserWindow, nativeImage } from 'electron';
import type { PrintQueue, PrintResult } from '../infrastructure/database/print-queue';
import { printHtml } from '../shared/thermal';
import type { PrintJob } from '../shared/receipts';
import type { OperationGate } from '../application/operation-gate';
export const printerDevices = (win: () => BrowserWindow | undefined) => ({
  list: async () => ((await win()?.webContents.getPrintersAsync()) ?? []).map((p) => p.name),
  normalize: (data: Buffer) => {
    const im = nativeImage.createFromBuffer(data);
    return im.isEmpty() ? Buffer.alloc(0) : im.toPNG();
  },
});
async function send(
  job: PrintJob,
  queue: PrintQueue,
  devices: () => Promise<string[]>,
): Promise<PrintResult> {
  let win: BrowserWindow | undefined,
    expired = false,
    submitted = false,
    timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<PrintResult>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve({
        status: submitted ? 'unknown' : 'error',
        error: submitted
          ? 'Windows no confirmó el envío a tiempo.'
          : 'No se pudo preparar el documento a tiempo.',
      });
    }, 45000);
  });
  async function dispatch(): Promise<PrintResult> {
    if (!job.printer || !(await devices()).includes(job.printer))
      return { status: 'error', error: 'Impresora sin configurar o no disponible en Windows.' };
    if (expired) throw Error('Tiempo de espera agotado.');
    const html = printHtml(job.receiptId ? queue.document(job.receiptId) : null, !!job.copy, job.paper);
    // File-output drivers can request a destination in their own Windows dialog.
    const needsDestination = /^Microsoft (Print to PDF|XPS Document Writer)$/i.test(job.printer);
    win = new BrowserWindow({
      show: needsDestination,
      title: 'Salida de impresión',
      autoHideMenuBar: true,
      width: Math.ceil((job.paper * 96) / 25.4),
      height: 300,
      webPreferences: {
        backgroundThrottling: false,
        partition: 'mesacloud-print',
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const pixels = await win.webContents.executeJavaScript(
      'document.querySelector("article").getBoundingClientRect().height',
    );
    if (expired) throw Error('Tiempo de espera agotado.');
    const contents = win.webContents;
    return await new Promise<PrintResult>((resolve) => {
      submitted = true;
      contents.print(
        {
          deviceName: job.printer,
          silent: true,
          printBackground: true,
          margins: { marginType: 'none' },
          copies: job.copies,
          pageSize: {
            width: job.paper * 1000,
            height: Math.max(30000, Math.ceil((pixels * 25400) / 96) + 1000),
          },
        },
        (success, reason) =>
          resolve(
            success
              ? { status: 'sent', error: '' }
              : { status: 'error', error: reason || 'Windows rechazó el trabajo.' },
          ),
      );
    });
  }
  try {
    return await Promise.race([dispatch(), deadline]);
  } catch (e) {
    return {
      status: submitted ? 'unknown' : 'error',
      error: e instanceof Error ? e.message : 'Error de impresión.',
    };
  } finally {
    clearTimeout(timer);
    if (win && !win.isDestroyed()) win.destroy();
  }
}
export function startPrinting(
  queue: PrintQueue,
  gate: OperationGate,
  devices: () => Promise<string[]>,
  log: (err: unknown) => void,
) {
  queue.recover();
  let busy = false,
    stopped = false;
  const timer = setInterval(() => {
    if (stopped || busy || !queue.pending()) return;
    try {
      gate.assertWritable();
    } catch {
      return;
    }
    busy = true;
    void gate
      .run(async () => {
        const job = queue.claim();
        if (!job) return;
        const result = await send(job, queue, devices);
        if (!stopped) queue.finish(job.id, result);
      })
      .catch(log)
      .finally(() => {
        busy = false;
      });
  }, 500);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
