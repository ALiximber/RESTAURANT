import { createHash, randomUUID } from 'node:crypto';
import { AppError } from '../../domain/errors';
import { jobSchema, settingsSchema, type PrintJob } from '../../shared/receipts';
import type { Identity } from '../../shared/auth';
import type { Connection } from './connection';
import { Sales, jobCols } from './sales';

function conflict(message: string): never {
  throw new AppError('CONFLICT', message);
}
export function requirePrinterOwner(actor: Identity) {
  if (actor.user.role !== 'owner' || !actor.permissions.includes('restaurant.write'))
    throw new AppError('FORBIDDEN', 'Solo el propietario configura impresoras.');
}
export type PrintResult = { status: 'sent' | 'error' | 'unknown'; error: string };
export class PrintQueue {
  constructor(
    private db: Connection,
    private sales: Sales,
  ) {}
  private audit(action: string, id: string, actor: Identity, data: object, now: string) {
    this.db
      .prepare(
        "INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,?,'receipt',?,?,?)",
      )
      .run(randomUUID(), actor.user.id, action, id, JSON.stringify(data), now);
  }
  config(actor: Identity) {
    requirePrinterOwner(actor);
    return {
      settings: this.sales.settings(),
      jobs: this.db
        .prepare(
          'SELECT ' + jobCols + ' FROM print_job WHERE coalesce(receipt_id,part_receipt_id) IS NULL ORDER BY rowid DESC LIMIT 10',
        )
        .all() as unknown as PrintJob[],
    };
  }
  save(input: unknown, actor: Identity, devices: string[], normalize: (data: Buffer) => Buffer) {
    requirePrinterOwner(actor);
    const s = settingsSchema.parse(input);
    if (s.printer && !devices.includes(s.printer)) conflict('La impresora elegida no está disponible.');
    let logo: string | null = null,
      data: string | null = null;
    if (s.logo) {
      if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(s.logo))
        conflict('Selecciona un archivo PNG válido.');
      const png = Buffer.from(s.logo.slice(22), 'base64');
      if (
        png.length < 33 ||
        png.length > 262144 ||
        png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        png.readUInt32BE(8) !== 13 ||
        png.toString('ascii', 12, 16) !== 'IHDR' ||
        [16, 20].some((i) => png.readUInt32BE(i) < 1 || png.readUInt32BE(i) > 512)
      )
        conflict('PNG de hasta 512 × 512 píxeles y 256 KiB.');
      const clean = normalize(png);
      if (!clean.length || clean.length > 262144) conflict('Imagen PNG no válida o demasiado grande.');
      data = 'data:image/png;base64,' + clean.toString('base64');
      logo = createHash('sha256').update(clean).digest('hex');
    }
    return this.db
      .transaction(() => {
        if (data) this.db.prepare('INSERT OR IGNORE INTO receipt_logo VALUES(?,?)').run(logo, data);
        if (
          !this.db
            .prepare(
              'UPDATE receipt_settings SET paper=?,printer=?,automatic=?,logo=?,version=version+1 WHERE singleton=1 AND version=?',
            )
            .run(s.paper, s.printer, +s.automatic, logo, s.version).changes
        )
          conflict('La configuración cambió. Actualiza la página.');
        this.audit(
          'receipt.settings',
          '1',
          actor,
          { paper: s.paper, printer: s.printer, automatic: s.automatic, logo },
          new Date().toISOString(),
        );
        return this.sales.settings();
      })
      .immediate();
  }
  enqueue(input: unknown, actor: Identity) {
    const q = jobSchema.parse(input);
    return this.db
      .transaction(() => {
        const doc=q.receiptId?this.sales.detail(q.receiptId,actor):null;
        if(!doc) requirePrinterOwner(actor);
        const digest = createHash('sha256').update(JSON.stringify(q)).digest('hex');
        const prior = this.db.prepare('SELECT actor,digest FROM print_job WHERE id=?').get(q.id);
        if (prior) {
          if (prior.actor !== actor.user.id || prior.digest !== digest)
            conflict('Solicitud de impresión en uso.');
          return q.id;
        }
        const latest = this.db
          .prepare('SELECT * FROM print_job WHERE coalesce(receipt_id,part_receipt_id) IS ? ORDER BY rowid DESC LIMIT 1')
          .get(q.receiptId);
        if ((latest?.id ?? null) !== q.last || latest?.status === 'sending' || latest?.status === 'pending')
          conflict('Consulta el estado del último trabajo antes de imprimir.');
        if (
          q.previous &&
          (q.previous !== latest?.id || !['error', 'unknown'].includes(String(latest.status)))
        )
          conflict('El trabajo no admite reintento.');
        if (latest?.status === 'unknown' && !q.previous)
          conflict('Confirma el reintento del envío con resultado desconocido.');
        const s = this.sales.settings(),
          now = new Date().toISOString(),
          copy = Boolean(q.copy || latest || q.copies > 1);
        this.db
          .prepare("INSERT INTO print_job(id,receipt_id,previous,actor,employee,created,updated,printer,paper,copies,copy,attempt,status,error,digest,part_receipt_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'pending','',?,?)")
          .run(
            q.id,
            doc?.kind==='part'?null:q.receiptId,
            q.previous,
            actor.user.id,
            actor.user.displayName,
            now,
            now,
            s.printer,
            s.paper,
            q.copies,
            +copy,
            Number(latest?.attempt ?? 0) + 1,
            digest,doc?.kind==='part'?q.receiptId:null,
          );
        this.audit(
          !q.receiptId ? 'receipt.test' : copy ? 'receipt.reprint' : 'receipt.print',
          q.receiptId ?? q.id,
          actor,
          { job: q.id, previous: q.previous, copies: q.copies },
          now,
        );
        return q.id;
      })
      .immediate();
  }
  recover() {
    this.db
      .prepare(
        "UPDATE print_job SET status='unknown',error='La aplicación se cerró durante el envío.',updated=? WHERE status='sending'",
      )
      .run(new Date().toISOString());
  }
  pending() {
    return !!this.db.prepare("SELECT 1 FROM print_job WHERE status='pending' LIMIT 1").get();
  }
  claim() {
    return this.db
      .transaction(() => {
        const job = this.db
          .prepare('SELECT ' + jobCols + " FROM print_job WHERE status='pending' ORDER BY rowid LIMIT 1")
          .get() as unknown as PrintJob | undefined;
        if (job)
          this.db
            .prepare("UPDATE print_job SET status='sending',updated=? WHERE id=?")
            .run(new Date().toISOString(), job.id);
        return job;
      })
      .immediate();
  }
  document(id: string) {
    const r = this.db
      .prepare('SELECT r.*,l.image logo FROM receipt_document r LEFT JOIN receipt_logo l ON l.id=r.logo WHERE r.id=?')
      .get(id)!;
    return {
      ...r,
      body: JSON.parse(String(r.body)),
    } as unknown as import('../../shared/receipts').ReceiptDetail;
  }
  finish(id: string, result: PrintResult) {
    this.db
      .prepare("UPDATE print_job SET status=?,error=?,updated=? WHERE id=? AND status='sending'")
      .run(result.status, result.error.slice(0, 300), new Date().toISOString(), id);
  }
}
