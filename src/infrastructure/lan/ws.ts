import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import type { LanWireMessage } from '../../shared/lan';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 16 * 1024;

function encodeFrame(opcode: number, payload: Buffer, maskClient = false): Buffer {
  const first = 0x80 | (opcode & 0x0f);
  const maskBit = maskClient ? 0x80 : 0x00;
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.from([first, maskBit | payload.length]);
  } else if (payload.length <= 0xffff) {
    header = Buffer.from([first, maskBit | 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
  } else {
    throw new Error('Mensaje WebSocket demasiado grande.');
  }
  if (!maskClient) return Buffer.concat([header, payload]);
  const mask = randomBytes(4);
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i]! ^ mask[i & 3]!;
  return Buffer.concat([header, mask, masked]);
}

function encodeClosePayload(code: number, reason = ''): Buffer {
  const reasonBytes = Buffer.from(reason.slice(0, 120), 'utf8');
  const buf = Buffer.allocUnsafe(2 + reasonBytes.length);
  buf.writeUInt16BE(code, 0);
  reasonBytes.copy(buf, 2);
  return buf;
}

export interface ServerWebSocket {
  sendJson(message: LanWireMessage): void;
  ping(): void;
  close(code?: number, reason?: string): void;
  readonly isClosed: boolean;
}

export interface ServerWsHandlers {
  onText?: (text: string) => void;
  onPong?: () => void;
  onClose?: () => void;
}

export function acceptWebSocketUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  handlers: ServerWsHandlers = {},
): ServerWebSocket | null {
  const upgrade = req.headers.upgrade;
  const key = req.headers['sec-websocket-key'];
  const version = req.headers['sec-websocket-version'];
  if (
    typeof upgrade !== 'string' ||
    upgrade.toLowerCase() !== 'websocket' ||
    typeof key !== 'string' ||
    !key.trim() ||
    version !== '13'
  ) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return null;
  }

  const accept = createHash('sha1')
    .update(key.trim() + WS_GUID)
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n'),
  );

  let closed = false;
  let buffer: Buffer = head.length ? Buffer.from(head) : Buffer.alloc(0);

  const finishClose = () => {
    if (closed) return;
    closed = true;
    handlers.onClose?.();
  };

  const ws: ServerWebSocket = {
    get isClosed() {
      return closed;
    },
    sendJson(message: LanWireMessage) {
      if (closed || socket.destroyed) return;
      const bytes = Buffer.from(JSON.stringify(message), 'utf8');
      socket.write(encodeFrame(0x1, bytes, false));
    },
    ping() {
      if (closed || socket.destroyed) return;
      socket.write(encodeFrame(0x9, Buffer.alloc(0), false));
    },
    close(code = 1000, reason = '') {
      if (closed) return;
      closed = true;
      try {
        if (!socket.destroyed) {
          socket.end(encodeFrame(0x8, encodeClosePayload(code, reason), false));
          setTimeout(() => {
            if (!socket.destroyed) socket.destroy();
          }, 250).unref();
        }
      } catch {
        socket.destroy();
      }
      handlers.onClose?.();
    },
  };

  function consumeFrames() {
    while (!closed && buffer.length >= 2) {
      const b0 = buffer[0]!;
      const b1 = buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (!fin || rsv !== 0 || !masked) {
        ws.close(1002, 'Trama WebSocket inválida.');
        return;
      }
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        ws.close(1009, 'Trama demasiado grande.');
        return;
      }
      if (length > MAX_FRAME_BYTES) {
        ws.close(1009, 'Trama demasiado grande.');
        return;
      }
      if (buffer.length < offset + 4 + length) return;

      const mask = buffer.subarray(offset, offset + 4);
      const data = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
      buffer = buffer.subarray(offset + 4 + length);
      for (let i = 0; i < data.length; i++) data[i] = data[i]! ^ mask[i & 3]!;

      if (opcode === 0x8) {
        ws.close(1000, '');
        return;
      } else if (opcode === 0x9) {
        if (!socket.destroyed) socket.write(encodeFrame(0x0a, data.subarray(0, 125), false));
      } else if (opcode === 0x0a) {
        handlers.onPong?.();
      } else if (opcode === 0x1) {
        handlers.onText?.(data.toString('utf8'));
      } else {
        ws.close(1003, 'Tipo de trama no soportado.');
        return;
      }
    }
  }

  socket.on('data', (chunk: Buffer) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    if (buffer.length > MAX_FRAME_BYTES * 2) {
      ws.close(1009, 'Exceso de datos en búfer.');
      return;
    }
    consumeFrames();
  });
  socket.on('error', () => {
    socket.destroy();
    finishClose();
  });
  socket.on('close', finishClose);
  socket.on('end', finishClose);

  if (buffer.length) consumeFrames();
  return ws;
}

export interface TlsWsClientOptions {
  host: string;
  port: number;
  path?: string;
  caPem: string;
  headers?: Record<string, string>;
  autoReconnect?: boolean;
  reconnectDelayMs?: number;
  onMessage?: (message: LanWireMessage) => void;
  onStateChange?: (state: 'connected' | 'reconnecting' | 'closed', closeCode?: number) => void;
}

export class LanTlsWebSocketClient {
  private socket: TLSSocket | null = null;
  private intentionallyClosed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;

  constructor(private readonly options: TlsWsClientOptions) {}

  async connect(): Promise<void> {
    this.intentionallyClosed = false;
    await this.openOnce();
  }

  private openOnce(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const key = randomBytes(16).toString('base64');
      const expectedAccept = createHash('sha1')
        .update(key + WS_GUID)
        .digest('base64');

      const isIpLiteral = /^\d+\.\d+\.\d+\.\d+$/.test(this.options.host);
      // Security invariant: TLS certificate validation is ALWAYS enabled (rejectUnauthorized: true).
      const tlsSocket = tlsConnect({
        host: this.options.host,
        port: this.options.port,
        ...(isIpLiteral ? {} : { servername: this.options.host }),
        ca: this.options.caPem,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      });
      this.socket = tlsSocket;

      tlsSocket.once('secureConnect', () => {
        const extraHeaders = Object.entries(this.options.headers ?? {})
          .map(([k, v]) => `${k}: ${v}`)
          .join('\r\n');
        const requestLines = [
          `GET ${this.options.path ?? '/api/lan/v1/ws'} HTTP/1.1`,
          `Host: ${this.options.host}:${this.options.port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          ...(extraHeaders ? [extraHeaders] : []),
          '\r\n',
        ];
        tlsSocket.write(requestLines.join('\r\n'));
      });

      let upgraded = false;
      let buffer: Buffer = Buffer.alloc(0);
      let closeCode: number | undefined;

      const parseFrames = () => {
        while (upgraded && buffer.length >= 2) {
          const b0 = buffer[0]!;
          const b1 = buffer[1]!;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let length = b1 & 0x7f;
          let offset = 2;
          if (length === 126) {
            if (buffer.length < 4) return;
            length = buffer.readUInt16BE(2);
            offset = 4;
          } else if (length === 127) {
            tlsSocket.destroy();
            return;
          }
          const maskBytes = masked ? 4 : 0;
          if (buffer.length < offset + maskBytes + length) return;
          const payload = Buffer.from(buffer.subarray(offset + maskBytes, offset + maskBytes + length));
          if (masked) {
            const mask = buffer.subarray(offset, offset + 4);
            for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ mask[i & 3]!;
          }
          buffer = buffer.subarray(offset + maskBytes + length);

          if (opcode === 0x8) {
            if (payload.length >= 2) closeCode = payload.readUInt16BE(0);
            tlsSocket.end();
            return;
          } else if (opcode === 0x9) {
            if (!tlsSocket.destroyed) tlsSocket.write(encodeFrame(0x0a, payload.subarray(0, 125), true));
          } else if (opcode === 0x1) {
            try {
              const parsed = JSON.parse(payload.toString('utf8')) as LanWireMessage;
              this.options.onMessage?.(parsed);
            } catch {
              // Ignore malformed message.
            }
          }
        }
      };

      tlsSocket.on('data', (chunk: Buffer) => {
        buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
        if (!upgraded) {
          const idx = buffer.indexOf('\r\n\r\n');
          if (idx === -1) {
            if (buffer.length > 8192) {
              tlsSocket.destroy();
              if (!settled) {
                settled = true;
                reject(new Error('Respuesta de cabecera WebSocket demasiado larga.'));
              }
            }
            return;
          }
          const headText = buffer.subarray(0, idx).toString('utf8');
          buffer = buffer.subarray(idx + 4);
          const [statusLine = '', ...lines] = headText.split('\r\n');
          if (!statusLine.startsWith('HTTP/1.1 101')) {
            tlsSocket.destroy();
            if (!settled) {
              settled = true;
              reject(new Error(`Rechazo en conexión WebSocket: ${statusLine}`));
            }
            return;
          }
          const acceptHeader = lines
            .find((line) => line.toLowerCase().startsWith('sec-websocket-accept:'))
            ?.split(':')[1]
            ?.trim();
          if (acceptHeader !== expectedAccept) {
            tlsSocket.destroy();
            if (!settled) {
              settled = true;
              reject(new Error('Validación Sec-WebSocket-Accept inválida.'));
            }
            return;
          }
          upgraded = true;
          this.attempt = 0;
          this.options.onStateChange?.('connected');
          if (!settled) {
            settled = true;
            resolve();
          }
        }
        parseFrames();
      });

      tlsSocket.once('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      tlsSocket.once('close', () => {
        if (this.socket === tlsSocket) this.socket = null;
        if (!settled) {
          settled = true;
          reject(new Error('Conexión TLS cerrada durante el arranque WebSocket.'));
        }
        if (this.intentionallyClosed || closeCode === 4001 || closeCode === 4003) {
          this.options.onStateChange?.('closed', closeCode);
          return;
        }
        if (this.options.autoReconnect) {
          this.options.onStateChange?.('reconnecting', closeCode);
          this.scheduleReconnect();
        } else {
          this.options.onStateChange?.('closed', closeCode);
        }
      });
    });
  }

  private scheduleReconnect() {
    if (this.intentionallyClosed || this.reconnectTimer) return;
    const base = this.options.reconnectDelayMs ?? 300;
    const delay = Math.min(base * 2 ** Math.min(this.attempt++, 5), 5000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.intentionallyClosed) return;
      void this.openOnce().catch(() => {
        if (!this.intentionallyClosed && this.options.autoReconnect) {
          this.scheduleReconnect();
        }
      });
    }, delay);
    this.reconnectTimer.unref?.();
  }

  sendPing(): void {
    if (!this.socket || this.socket.destroyed) return;
    this.socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify({ type: 'ping' }), 'utf8'), true));
  }

  close(): void {
    this.intentionallyClosed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket && !this.socket.destroyed) {
      try {
        this.socket.end(encodeFrame(0x8, encodeClosePayload(1000, ''), true));
        this.socket.destroy();
      } catch {
        this.socket.destroy();
      }
    }
    this.socket = null;
  }
}
