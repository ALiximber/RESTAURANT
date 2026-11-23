import { receiptNames, type ReceiptDetail } from './receipts';
export function formatReceipt(r: ReceiptDetail | null, copy: boolean, paper: 58 | 80) {
  if (!r)
    return {
      logo: null,
      heading: 'MesaCloud Local',
      text:
        'PRUEBA DE IMPRESIÓN\nPapel de ' +
        paper +
        ' mm\n0123456789 ABCDEFGHIJKLMN\nAcentos: á é í ó ú ñ\nFin de prueba',
    };
  const b = r.body,
    money = (v: number) =>
      new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(v / 100);
  const lines = [
    b.address,
    b.phone,
    receiptNames[r.kind].toUpperCase(),
    copy ? 'COPIA · REIMPRESIÓN' : 'ORIGINAL',
    'Folio P-' + String(r.folio).padStart(6, '0'),
    new Date(r.issued).toLocaleString('es-MX', { timeZone: b.zone }),
    'Responsable: ' + r.employee,
    r.id,
  ];
  if(b.part) lines.push('Mesa '+b.table,b.part,...(r.kind==='part' && !b.lines.length?['Parte igual del consumo']:[]));
  if (r.original) lines.push('Comprobante original: ' + r.original);
  if (b.source) lines.push('Movimiento corregido: ' + b.source);
  if (b.reason) lines.push('Motivo: ' + b.reason);
  if (r.kind === 'sale' || r.kind === 'part') {
    if (!b.itemsKnown) lines.push('Desglose histórico no disponible');
    for (const l of b.lines)
      lines.push(
        l.name,
        [l.variant?.name, ...l.extras.map((e) => e.name)].filter(Boolean).join(' · '),
        l.quantity + ' × ' + money(l.unit) + ' = ' + money(l.listed),
      );
    if (b.subtotal !== null)
      lines.push(
        'Subtotal ' + money(b.subtotal),
        'Descuento ' + money(b.discount ?? 0),
        ...b.taxes.map((t) => 'Impuesto ' + t.rate / 100 + '% ' + money(t.tax)),
      );
  }
  lines.push(((r.kind === 'sale' || r.kind === 'part') ? 'TOTAL ' : 'Importe de la operación ') + money(r.amount));
  for (const p of b.payments) {
    lines.push(
      {
        cash: 'Efectivo aplicado',
        card: 'Tarjeta · registro manual',
        transfer: 'Transferencia · registro manual',
      }[p.method] +
        ' ' +
        money(p.amount),
    );
    if (p.received !== null) lines.push('Recibido ' + money(p.received), 'Cambio ' + money(p.changeDue ?? 0));
  }
  lines.push(b.footer, 'Comprobante comercial. No sustituye una factura fiscal.');
  return { logo: r.logo, heading: b.store, text: lines.filter(Boolean).join('\n') };
}
function escape(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
export function printHtml(r: ReceiptDetail | null, copy: boolean, paper: 58 | 80) {
  const data = formatReceipt(r, copy, paper);
  return (
    '<!doctype html><html lang="es"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src ' +
    "'none'; img-src data:;style-src 'unsafe-inline'" +
    '"><style>@page{margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0}article{width:' +
    paper +
    'mm;padding:3mm;font:10pt monospace;color:black;overflow-wrap:anywhere}img{display:block;max-width:70%;max-height:24mm;margin:auto}h1{font: bold 13pt sans-serif;text-align:center}pre{font:inherit;white-space:pre-wrap;margin:0}</style><article>' +
    (data.logo ? '<img alt="" src="' + escape(data.logo) + '">' : '') +
    '<h1>' +
    escape(data.heading) +
    '</h1><pre>' +
    escape(data.text) +
    '</pre></article></html>'
  );
}
