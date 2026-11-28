import { randomUUID } from 'node:crypto';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import type { AuthState } from '../../shared/auth';
import { IPC, type Result } from '../../shared/contracts';
import {
  LAN_IDEMPOTENT_CHANNELS,
  type LanAllowedChannel,
  type LanClientDiagnostics,
  type LanDeviceStateResponse,
  type LanHealthResponse,
  type LanRealtimeEvent,
  type LanWireMessage,
} from '../../shared/lan';
import { LanTlsWebSocketClient } from './ws';

export interface LanNodeClientOptions {
  host: string;
  port: number;
  caPem: string;
  origin?: string;
  timeoutMs?: number;
  deviceCredential?: { deviceId: string; deviceSecret: string };
}

export interface RealtimeSubscriptionOptions {
  autoReconnect?: boolean;
  reconnectDelayMs?: number;
  onEvent?: (event: LanRealtimeEvent) => void;
  onResyncNeeded?: (info: { serverBootId: string; seq: number }) => void;
  onRevoked?: (reason: string) => void;
  onStateChange?: (state: 'connected' | 'reconnecting' | 'closed', closeCode?: number) => void;
}

export class LanNetworkError extends Error {
  readonly confirmed = false as const;
  constructor(message: string, public readonly operationId?: string) {
    super(message);
    this.name = 'LanNetworkError';
  }
}

export class LanNodeClient {
  private deviceCred: { deviceId: string; deviceSecret: string } | null;
  private sessionToken: string | null = null;
  private wsClient: LanTlsWebSocketClient | null = null;
  private lastBootId: string | null = null;
  private lastSeq = 0;
  private readonly pendingOps = new Map<string, { operationId: string; channel: LanAllowedChannel; input: unknown }>();

  constructor(private readonly options: LanNodeClientOptions) {
    this.deviceCred = options.deviceCredential ?? null;
  }

  get origin(): string {
    return this.options.origin ?? `https://${this.options.host}:${this.options.port}`;
  }

  get credentials(): { deviceId: string; deviceSecret: string } | null {
    return this.deviceCred ? { ...this.deviceCred } : null;
  }

  setDeviceCredentials(deviceId: string, deviceSecret: string): void {
    this.deviceCred = { deviceId, deviceSecret };
  }

  setSessionToken(token: string | null): void {
    this.sessionToken = token;
  }

  private async rawRequest<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
    operationId?: string,
  ): Promise<{ statusCode: number; headers: Record<string, string | string[] | undefined>; result: Result<T> }> {
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : undefined;
    const headers: Record<string, string> = {
      Origin: this.origin,
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}),
      ...(this.deviceCred ? { 'X-MesaCloud-Device': `${this.deviceCred.deviceId}.${this.deviceCred.deviceSecret}` } : {}),
      ...(this.sessionToken ? { 'X-MesaCloud-Session': this.sessionToken } : {}),
      ...extraHeaders,
    };

    const isIpLiteral = /^\d+\.\d+\.\d+\.\d+$/.test(this.options.host);
    // Security invariant: TLS certificate validation is ALWAYS enabled (rejectUnauthorized: true).
    const reqOptions: RequestOptions = {
      hostname: this.options.host,
      port: this.options.port,
      ...(isIpLiteral ? {} : { servername: this.options.host }),
      path,
      method,
      ca: this.options.caPem,
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
      timeout: this.options.timeoutMs ?? 8000,
      headers,
    };

    return new Promise((resolveReq, rejectReq) => {
      const req = httpsRequest(reqOptions, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            const parsed = JSON.parse(text) as Result<T>;
            resolveReq({
              statusCode: res.statusCode ?? 500,
              headers: res.headers,
              result: parsed,
            });
          } catch {
            rejectReq(new LanNetworkError('Respuesta incompleta del servidor principal.', operationId));
          }
        });
        res.on('error', (err) => {
          rejectReq(new LanNetworkError(`Conexión interrumpida: ${err.message}`, operationId));
        });
      });

      req.on('timeout', () => {
        req.destroy(new Error('Tiempo de espera agotado.'));
      });

      req.on('error', (err) => {
        // Preserve TLS verification error codes on the error object so security tests can inspect them.
        const netErr = new LanNetworkError(
          `Sin confirmación del servidor principal (${err.message}). No se asume guardada la operación.`,
          operationId,
        );
        if ('code' in err) Object.assign(netErr, { code: err.code });
        rejectReq(netErr);
      });

      if (payload) req.write(payload);
      req.end();
    });
  }

  async health(): Promise<Result<LanHealthResponse>> {
    const { result } = await this.rawRequest<LanHealthResponse>('GET', '/api/lan/v1/health');
    return result;
  }

  async deviceState(): Promise<Result<LanDeviceStateResponse>> {
    const { result } = await this.rawRequest<LanDeviceStateResponse>('GET', '/api/lan/v1/device/state');
    return result;
  }

  async diagnostics(): Promise<Result<LanClientDiagnostics>> {
    const { result } = await this.rawRequest<LanClientDiagnostics>('GET', '/api/lan/v1/diagnostics');
    return result;
  }

  async requestPairing(code: string, deviceName: string) {
    const { result } = await this.rawRequest<{
      deviceId: string;
      enrollmentToken: string;
      verificationCode: string;
      status: 'pending';
    }>('POST', '/api/lan/v1/pair/request', { code, deviceName });
    return result;
  }

  async claimPairing(deviceId: string, enrollmentToken: string) {
    const { result } = await this.rawRequest<
      | { status: 'pending'; verificationCode: string }
      | { status: 'active'; deviceId: string; deviceSecret: string; deviceName: string; csrfToken: string }
    >('POST', '/api/lan/v1/pair/claim', { deviceId, enrollmentToken });
    if (result.ok && result.data.status === 'active') {
      this.deviceCred = { deviceId: result.data.deviceId, deviceSecret: result.data.deviceSecret };
    }
    return result;
  }

  async login(username: string, password: string): Promise<Result<AuthState>> {
    const { headers, result } = await this.rawRequest<AuthState>('POST', '/api/lan/v1/rpc', {
      channel: IPC.login,
      input: { username, password },
    });
    const sessionHdr = headers['x-mesacloud-session-token'];
    if (result.ok && typeof sessionHdr === 'string') {
      this.sessionToken = sessionHdr;
    }
    return result;
  }

  async logout(): Promise<Result<AuthState>> {
    const { result } = await this.rawRequest<AuthState>('POST', '/api/lan/v1/rpc', {
      channel: IPC.logout,
    });
    if (result.ok) {
      this.sessionToken = null;
      this.disconnectRealtime();
    }
    return result;
  }

  async rpc<T = unknown>(
    channel: LanAllowedChannel,
    input?: unknown,
    explicitOperationId?: string,
    extraHeaders: Record<string, string> = {},
  ): Promise<Result<T>> {
    const needsOpId = LAN_IDEMPOTENT_CHANNELS.includes(channel);
    const operationId = explicitOperationId ?? (needsOpId ? randomUUID() : undefined);
    const { result } = await this.rawRequest<T>(
      'POST',
      '/api/lan/v1/rpc',
      {
        channel,
        ...(input !== undefined ? { input } : {}),
        ...(operationId ? { operationId } : {}),
      },
      extraHeaders,
      operationId,
    );
    return result;
  }

  /**
   * Executes a mutating operation with tracked operationId recovery:
   * If a network failure prevents server confirmation, the operationId is retained under `slotKey`
   * so calling `executeTracked(slotKey, ...)` again after reconnection safely deduplicates on the server.
   */
  async executeTracked<T = unknown>(slotKey: string, channel: LanAllowedChannel, input: unknown): Promise<Result<T>> {
    const existing = this.pendingOps.get(slotKey);
    const operationId = existing ? existing.operationId : randomUUID();
    this.pendingOps.set(slotKey, { operationId, channel, input });

    const result = await this.rpc<T>(channel, input, operationId);
    if (result.ok || result.error.code !== 'INTERNAL') {
      this.pendingOps.delete(slotKey);
    }
    return result;
  }

  pendingOperationId(slotKey: string): string | undefined {
    return this.pendingOps.get(slotKey)?.operationId;
  }

  async connectRealtime(options: RealtimeSubscriptionOptions = {}): Promise<void> {
    this.disconnectRealtime();
    if (!this.deviceCred || !this.sessionToken) {
      throw new Error('Se requiere dispositivo emparejado y sesión activa para abrir WebSocket.');
    }

    const ws = new LanTlsWebSocketClient({
      host: this.options.host,
      port: this.options.port,
      caPem: this.options.caPem,
      autoReconnect: options.autoReconnect ?? true,
      reconnectDelayMs: options.reconnectDelayMs ?? 250,
      headers: {
        Origin: this.origin,
        'X-MesaCloud-Device': `${this.deviceCred.deviceId}.${this.deviceCred.deviceSecret}`,
        'X-MesaCloud-Session': this.sessionToken,
      },
      onMessage: (message: LanWireMessage) => {
        if (message.type === 'hello') {
          const missedEvents =
            this.lastBootId !== null &&
            (message.serverBootId !== this.lastBootId || message.seq > this.lastSeq);
          this.lastBootId = message.serverBootId;
          this.lastSeq = message.seq;
          if (missedEvents) {
            options.onResyncNeeded?.({ serverBootId: message.serverBootId, seq: message.seq });
          }
        } else if (message.type === 'event') {
          const gap = this.lastBootId !== null && message.serverBootId !== this.lastBootId;
          this.lastBootId = message.serverBootId;
          if (message.event.seq > this.lastSeq + 1 || gap) {
            this.lastSeq = message.event.seq;
            options.onResyncNeeded?.({ serverBootId: message.serverBootId, seq: message.event.seq });
          } else {
            this.lastSeq = message.event.seq;
          }
          options.onEvent?.(message.event);
        } else if (message.type === 'session.revoked') {
          this.sessionToken = null;
          options.onRevoked?.(message.reason);
        }
      },
      onStateChange: (state, closeCode) => {
        if (closeCode === 4003) {
          this.sessionToken = null;
          this.deviceCred = null;
          options.onRevoked?.('Dispositivo revocado.');
        } else if (closeCode === 4001) {
          this.sessionToken = null;
          options.onRevoked?.('Sesión finalizada.');
        }
        options.onStateChange?.(state, closeCode);
      },
    });

    this.wsClient = ws;
    await ws.connect();
  }

  disconnectRealtime(): void {
    this.wsClient?.close();
    this.wsClient = null;
  }
}
