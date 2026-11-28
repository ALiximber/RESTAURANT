import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server as HttpsServer } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { ZodError } from 'zod';
import type { AuthService } from '../../application/auth-service';
import type { FoundationService } from '../../application/foundation-service';
import type { LocalApi } from '../../application/local-api';
import type { OperationGate } from '../../application/operation-gate';
import { AppError } from '../../domain/errors';
import type { Identity } from '../../shared/auth';
import { IPC, type Result, type SystemStatus } from '../../shared/contracts';
import {
  LAN_ALLOWED_CHANNELS,
  LAN_IDEMPOTENT_CHANNELS,
  LAN_MUTATION_CHANNELS,
  LAN_PROTOCOL_VERSION,
  isAuthorizedLanIpv4,
  lanRpcSchema,
  pairingClaimSchema,
  pairingRequestSchema,
  type LanAllowedChannel,
  type LanClientDiagnostics,
  type LanConnectionSummary,
  type LanDeviceStateResponse,
  type LanHealthResponse,
  type LanRealtimeEvent,
} from '../../shared/lan';
import type { Connection } from '../database/connection';
import { discoverNetworkInterfaces, isRemoteInAuthorizedSubnet, normalizeRemoteIp, type OsInterfacesMap } from './network';
import type { TlsMaterials } from './tls';
import { acceptWebSocketUpgrade, type ServerWebSocket } from './ws';

const MAX_JSON_BYTES = 64 * 1024;
const THROTTLE_WINDOW_MS = 15 * 60 * 1000;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

interface LanSessionEntry {
  sessionId: string;
  contextKey: string;
  tokenDigest: Buffer;
  csrfToken: string;
  deviceId: string;
  createdAt: string;
  lastIp: string;
}

interface ActiveWsClient {
  connectionId: string;
  ws: ServerWebSocket;
  sessionId: string;
  contextKey: string;
  deviceId: string;
  deviceName: string;
  remoteIp: string;
  connectedAt: string;
}

interface DeviceRow {
  id: string;
  name: string;
  status: 'pending' | 'active' | 'revoked';
  verification_code: string;
  enrollment_digest: string | null;
  secret_digest: string | null;
  version: number;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sha256Buf(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function safeEqualHex(actualHex: string | null | undefined, expectedHex: string): boolean {
  if (!actualHex || actualHex.length !== 64 || expectedHex.length !== 64) return false;
  try {
    return timingSafeEqual(Buffer.from(actualHex, 'hex'), Buffer.from(expectedHex, 'hex'));
  } catch {
    return false;
  }
}

function safeEqualString(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false;
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function verificationCodeFromRandom(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) out += alphabet[bytes[i]! % alphabet.length];
  return out;
}

export interface LanServerDependencies {
  db: Connection;
  auth: AuthService;
  foundation: FoundationService;
  api: LocalApi;
  gate: OperationGate;
  appVersion: string;
  rendererDistDir?: string;
  clock?: () => number;
  interfacesProvider?: () => OsInterfacesMap;
  logError?: (error: unknown) => void;
}

export class LanServer {
  private listeners: { address: string; netmask: string; server: HttpsServer }[] = [];
  private rawSockets = new Set<Duplex>();
  private sessions = new Map<string, LanSessionEntry>();
  private preAuthCsrf = new Map<string, { token: string; expiresAt: number }>();
  private wsClients = new Map<string, ActiveWsClient>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribeChanges: (() => void) | null = null;
  private currentPort = 0;
  private allowedOrigins = new Set<string>();
  private currentTls: TlsMaterials | null = null;
  private serverBootId = randomUUID();
  private readonly clock: () => number;

  constructor(private readonly deps: LanServerDependencies) {
    this.clock = deps.clock ?? Date.now;
  }

  get isListening(): boolean {
    return this.listeners.length > 0;
  }

  get boundAddresses(): string[] {
    return this.listeners.map((l) => l.address);
  }

  get bootId(): string {
    return this.serverBootId;
  }

  countDeviceSessions(deviceId: string): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (session.deviceId === deviceId && this.deps.auth.state(session.contextKey).identity) {
        count++;
      }
    }
    return count;
  }

  countDeviceSockets(deviceId: string): number {
    let count = 0;
    for (const client of this.wsClients.values()) {
      if (client.deviceId === deviceId && !client.ws.isClosed) count++;
    }
    return count;
  }

  activeConnections(): LanConnectionSummary[] {
    const list: LanConnectionSummary[] = [];
    for (const client of this.wsClients.values()) {
      if (client.ws.isClosed) continue;
      const identity = this.deps.auth.state(client.contextKey).identity;
      if (!identity) continue;
      list.push({
        connectionId: client.connectionId,
        deviceId: client.deviceId,
        deviceName: client.deviceName,
        userId: identity.user.id,
        username: identity.user.username,
        displayName: identity.user.displayName,
        role: identity.user.role,
        remoteIp: client.remoteIp,
        connectedAt: client.connectedAt,
      });
    }
    return list;
  }

  private logAccess(
    event: string,
    outcome: 'ok' | 'denied' | 'rate_limit' | 'error',
    remoteIp: string,
    deviceId: string | null = null,
    username: string | null = null,
    detail = '',
  ) {
    try {
      this.deps.db
        .prepare(
          'INSERT INTO lan_access_log(id, created_at, event, outcome, remote_ip, device_id, username, detail) VALUES(?,?,?,?,?,?,?,?)',
        )
        .run(
          randomUUID(),
          new Date(this.clock()).toISOString(),
          event,
          outcome,
          remoteIp || 'unknown',
          deviceId,
          username,
          detail.slice(0, 240),
        );
    } catch (error) {
      this.deps.logError?.(error);
    }
  }

  private checkThrottle(keys: readonly [string, number][], remoteIp: string, eventName: string): void {
    const now = this.clock();
    this.deps.db
      .transaction(() => {
        this.deps.db
          .prepare('DELETE FROM lan_throttle WHERE window_start <= ? OR window_start > ?')
          .run(now - THROTTLE_WINDOW_MS, now);
        for (const [key, limit] of keys) {
          const row = this.deps.db.prepare('SELECT attempts FROM lan_throttle WHERE key=?').get(key);
          if (row && Number(row.attempts) >= limit) {
            this.logAccess(eventName, 'rate_limit', remoteIp, null, null, 'Límite de intentos excedido.');
            throw new AppError('RATE_LIMIT', 'Demasiados intentos desde este origen. Espera 15 minutos.');
          }
        }
      })
      .immediate();
  }

  private recordThrottleFailure(keys: readonly string[]) {
    const now = this.clock();
    this.deps.db
      .transaction(() => {
        for (const key of keys) {
          this.deps.db
            .prepare('INSERT INTO lan_throttle VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1')
            .run(key, now);
        }
      })
      .immediate();
  }

  async start(port: number, bindAddresses: string[], tls: TlsMaterials): Promise<void> {
    await this.stop(false);
    const uniqueAddresses = Array.from(new Set(bindAddresses));
    if (!uniqueAddresses.length) {
      throw new AppError('VALIDATION', 'No hay interfaces autorizadas configuradas para iniciar LAN.');
    }

    const discovered = discoverNetworkInterfaces(this.deps.interfacesProvider);
    const toBind: { address: string; netmask: string }[] = [];
    for (const address of uniqueAddresses) {
      if (!isAuthorizedLanIpv4(address)) {
        throw new AppError('FORBIDDEN', `Interfaz no autorizada rechazada: ${address}`);
      }
      const match = discovered.find((iface) => iface.address === address && (iface.kind === 'private' || iface.kind === 'loopback'));
      if (!match) {
        if (address.startsWith('127.0.0.')) {
          toBind.push({ address, netmask: '255.0.0.0' });
        } else {
          throw new AppError(
            'CONFLICT',
            `La dirección autorizada ${address} no está activa en este equipo. Revisa el router o las interfaces de red.`,
          );
        }
      } else {
        toBind.push({ address, netmask: match.netmask });
      }
    }

    this.serverBootId = randomUUID();
    this.currentPort = port;
    this.currentTls = tls;
    this.allowedOrigins = new Set(toBind.map((item) => `https://${item.address}:${port}`));
    if (toBind.some((item) => item.address === '127.0.0.1')) {
      this.allowedOrigins.add(`https://localhost:${port}`);
    }

    const started: { address: string; netmask: string; server: HttpsServer }[] = [];
    try {
      for (const target of toBind) {
        const server = createServer(
          {
            key: tls.leafKeyPem,
            cert: tls.leafCertPem,
            minVersion: 'TLSv1.2',
          },
          (req, res) => {
            void this.handleHttpRequest(req, res, target.address, target.netmask);
          },
        );

        server.on('connection', (socket: Duplex) => {
          this.rawSockets.add(socket);
          socket.once('close', () => this.rawSockets.delete(socket));
        });

        server.on('tlsClientError', (_err, tlsSocket) => {
          const remote = normalizeRemoteIp(tlsSocket.remoteAddress);
          this.logAccess('tls.handshake_failed', 'denied', remote, null, null, 'Handshake TLS inválido o sin confianza.');
          tlsSocket.destroy();
        });

        server.on('upgrade', (req, socket, head) => {
          this.handleWsUpgrade(req, socket, head, target.address, target.netmask);
        });

        await new Promise<void>((resolveListen, rejectListen) => {
          const onError = (err: Error) => {
            server.off('listening', onListening);
            rejectListen(err);
          };
          const onListening = () => {
            server.off('error', onError);
            resolveListen();
          };
          server.once('error', onError);
          server.once('listening', onListening);
          server.listen(port, target.address);
        });

        started.push({ address: target.address, netmask: target.netmask, server });
      }
    } catch (error) {
      for (const item of started) {
        try {
          item.server.close();
        } catch {
          // Ignore cleanup error.
        }
      }
      throw new AppError(
        'CONFLICT',
        error instanceof Error && 'code' in error && error.code === 'EADDRINUSE'
          ? `El puerto ${port} ya está ocupado por otro proceso. Elige otro puerto.`
          : 'No se pudo iniciar el servidor LAN en las interfaces seleccionadas.',
      );
    }

    this.listeners = started;
    this.unsubscribeChanges = this.deps.foundation.changes.subscribe((_orderId, event) => {
      if (event) this.broadcastEvent(event);
    });
    this.heartbeatTimer = setInterval(() => this.runHousekeeping(), 15000);
    this.heartbeatTimer.unref?.();
  }

  updateTlsCredentials(tls: TlsMaterials): void {
    this.currentTls = tls;
    for (const listener of this.listeners) {
      listener.server.setSecureContext({
        key: tls.leafKeyPem,
        cert: tls.leafCertPem,
        minVersion: 'TLSv1.2',
      });
    }
  }

  async stop(clearSessions = true): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.unsubscribeChanges) {
      this.unsubscribeChanges();
      this.unsubscribeChanges = null;
    }
    for (const client of this.wsClients.values()) {
      client.ws.close(1001, 'Servidor LAN detenido.');
    }
    this.wsClients.clear();

    if (clearSessions) {
      for (const session of this.sessions.values()) {
        this.deps.auth.clear(session.contextKey);
      }
      this.sessions.clear();
      this.preAuthCsrf.clear();
    }

    const closing = this.listeners.splice(0);
    for (const socket of this.rawSockets) {
      try {
        socket.destroy();
      } catch {
        // Ignore socket destroy error.
      }
    }
    this.rawSockets.clear();

    await Promise.all(
      closing.map(
        ({ server }) =>
          new Promise<void>((resolveClose) => {
            server.closeAllConnections?.();
            server.close(() => resolveClose());
          }),
      ),
    );
  }

  revokeDeviceRuntime(deviceId: string): void {
    for (const [sid, session] of this.sessions) {
      if (session.deviceId === deviceId) {
        this.deps.auth.clear(session.contextKey);
        this.sessions.delete(sid);
      }
    }
    for (const [cid, client] of this.wsClients) {
      if (client.deviceId === deviceId) {
        client.ws.sendJson({ type: 'session.revoked', reason: 'Dispositivo revocado por el propietario.' });
        client.ws.close(4003, 'Dispositivo revocado.');
        this.wsClients.delete(cid);
      }
    }
  }

  reconcileSessions(): void {
    for (const [sid, session] of this.sessions) {
      const identity = this.deps.auth.state(session.contextKey).identity;
      const device = this.activeDeviceById(session.deviceId);
      if (!identity || !device) {
        this.deps.auth.clear(session.contextKey);
        this.sessions.delete(sid);
      }
    }
    for (const [cid, client] of this.wsClients) {
      const identity = this.deps.auth.state(client.contextKey).identity;
      const device = this.activeDeviceById(client.deviceId);
      if (!identity || identity.user.mustChangePassword || !device) {
        client.ws.sendJson({ type: 'session.revoked', reason: 'Tu sesión terminó.' });
        client.ws.close(4001, 'Sesión revocada.');
        this.wsClients.delete(cid);
      }
    }
  }

  private runHousekeeping(): void {
    const now = this.clock();
    for (const [id, entry] of this.preAuthCsrf) {
      if (entry.expiresAt <= now) this.preAuthCsrf.delete(id);
    }
    this.reconcileSessions();
    for (const client of this.wsClients.values()) {
      if (!client.ws.isClosed) client.ws.ping();
    }
  }

  private activeDeviceById(deviceId: string): DeviceRow | undefined {
    const row = this.deps.db
      .prepare('SELECT id,name,status,verification_code,enrollment_digest,secret_digest,version FROM lan_device WHERE id=?')
      .get(deviceId) as unknown as DeviceRow | undefined;
    if (!row || row.status !== 'active' || !row.secret_digest) return undefined;
    return row;
  }

  private authenticateDevice(req: IncomingMessage, remoteIp: string): { device: DeviceRow; viaCookie: boolean } | null {
    const headerCred = req.headers['x-mesacloud-device'];
    const cookies = parseCookies(req.headers.cookie);
    const cookieCred = cookies['__Host-mc_device'];
    const raw = typeof headerCred === 'string' && headerCred ? headerCred : cookieCred;
    const viaCookie = !(typeof headerCred === 'string' && headerCred) && Boolean(cookieCred);
    if (!raw) return null;

    const dot = raw.indexOf('.');
    if (dot <= 0) return null;
    const deviceId = raw.slice(0, dot);
    const secret = raw.slice(dot + 1);
    if (!deviceId || secret.length !== 64) return null;

    const row = this.deps.db
      .prepare('SELECT id,name,status,verification_code,enrollment_digest,secret_digest,version FROM lan_device WHERE id=?')
      .get(deviceId) as unknown as DeviceRow | undefined;

    if (!row || row.status !== 'active' || !safeEqualHex(row.secret_digest, sha256Hex(secret))) {
      this.recordThrottleFailure([`cred:${remoteIp}`]);
      this.logAccess('device.auth_failed', 'denied', remoteIp, row?.id ?? null, null, row?.status === 'revoked' ? 'Dispositivo revocado.' : 'Credencial de dispositivo inválida.');
      return null;
    }
    return { device: row, viaCookie };
  }

  private authenticateSession(req: IncomingMessage, deviceId: string, remoteIp: string): { session: LanSessionEntry; identity: Identity; viaCookie: boolean } | null {
    const headerSession = req.headers['x-mesacloud-session'];
    const cookies = parseCookies(req.headers.cookie);
    const cookieSession = cookies['__Host-mc_session'];
    const raw = typeof headerSession === 'string' && headerSession ? headerSession : cookieSession;
    const viaCookie = !(typeof headerSession === 'string' && headerSession) && Boolean(cookieSession);
    if (!raw) return null;

    const dot = raw.indexOf('.');
    if (dot <= 0) return null;
    const sessionId = raw.slice(0, dot);
    const token = raw.slice(dot + 1);
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.deviceId !== deviceId) {
      this.recordThrottleFailure([`cred:${remoteIp}`]);
      this.logAccess('session.invalid', 'denied', remoteIp, deviceId, null, 'Sesión inexistente o de otro dispositivo.');
      return null;
    }
    const candidateDigest = sha256Buf(token);
    if (candidateDigest.length !== entry.tokenDigest.length || !timingSafeEqual(candidateDigest, entry.tokenDigest)) {
      this.recordThrottleFailure([`cred:${remoteIp}`]);
      this.logAccess('session.bad_token', 'denied', remoteIp, deviceId, null, 'Token de sesión inválido.');
      return null;
    }
    const authState = this.deps.auth.state(entry.contextKey);
    if (!authState.identity) {
      this.sessions.delete(sessionId);
      return null;
    }
    return { session: entry, identity: authState.identity, viaCookie };
  }

  private verifyOriginAndFetchSite(req: IncomingMessage, requireOrigin: boolean, remoteIp: string): void {
    const secFetch = req.headers['sec-fetch-site'];
    if (typeof secFetch === 'string' && (secFetch === 'cross-site' || secFetch === 'same-site')) {
      this.logAccess('security.sec_fetch_rejected', 'denied', remoteIp, null, null, `Sec-Fetch-Site=${secFetch}`);
      throw new AppError('FORBIDDEN', 'Solicitud entre sitios rechazada.');
    }
    const origin = req.headers.origin;
    if (requireOrigin && typeof origin !== 'string') {
      this.logAccess('security.missing_origin', 'denied', remoteIp, null, null, 'Falta cabecera Origin.');
      throw new AppError('FORBIDDEN', 'Origen no autorizado.');
    }
    if (typeof origin === 'string' && !this.allowedOrigins.has(origin)) {
      this.logAccess('security.origin_rejected', 'denied', remoteIp, null, null, `Origin=${origin.slice(0, 80)}`);
      throw new AppError('FORBIDDEN', 'Origen no autorizado.');
    }
  }

  private verifyCsrfIfBrowser(req: IncomingMessage, expectedCsrf: string | undefined, usesCookieAuth: boolean, remoteIp: string, deviceId: string | null): void {
    const hasCookies = Boolean(req.headers.cookie);
    if (!usesCookieAuth && !hasCookies) return;
    const provided = typeof req.headers['x-mesacloud-csrf'] === 'string' ? req.headers['x-mesacloud-csrf'] : undefined;
    if (!safeEqualString(provided, expectedCsrf)) {
      this.logAccess('security.csrf_rejected', 'denied', remoteIp, deviceId, null, 'Token CSRF inválido o ausente.');
      throw new AppError('FORBIDDEN', 'Solicitud rechazada por protección CSRF.');
    }
  }

  private issuePreAuthCsrf(res: ServerResponse): string {
    const id = randomUUID();
    const token = randomBytes(24).toString('hex');
    this.preAuthCsrf.set(id, { token, expiresAt: this.clock() + 60 * 60 * 1000 });
    res.appendHeader('Set-Cookie', `__Host-mc_precsrf=${id}.${token}; Path=/; HttpOnly; Secure; SameSite=Strict`);
    return token;
  }

  private readPreAuthCsrf(req: IncomingMessage): string | undefined {
    const cookies = parseCookies(req.headers.cookie);
    const raw = cookies['__Host-mc_precsrf'];
    if (!raw) return undefined;
    const dot = raw.indexOf('.');
    if (dot <= 0) return undefined;
    const id = raw.slice(0, dot);
    const token = raw.slice(dot + 1);
    const record = this.preAuthCsrf.get(id);
    if (!record || record.expiresAt <= this.clock()) return undefined;
    return safeEqualString(token, record.token) ? record.token : undefined;
  }

  private setSecurityHeaders(res: ServerResponse, isApi = true): void {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (isApi) res.setHeader('Cache-Control', 'no-store');
  }

  private sendJson<T>(res: ServerResponse, statusCode: number, body: Result<T>): void {
    this.setSecurityHeaders(res, true);
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', payload.length);
    res.end(payload);
  }

  private statusForError(code: AppError['code']): number {
    switch (code) {
      case 'UNAUTHENTICATED':
        return 401;
      case 'FORBIDDEN':
      case 'PASSWORD_CHANGE_REQUIRED':
        return 403;
      case 'VALIDATION':
        return 400;
      case 'CONFLICT':
        return 409;
      case 'RATE_LIMIT':
        return 429;
      default:
        return 500;
    }
  }

  private async readJsonBody(req: IncomingMessage): Promise<unknown> {
    const contentType = req.headers['content-type'] ?? '';
    if (!contentType.toLowerCase().startsWith('application/json')) {
      throw new AppError('VALIDATION', 'Se requiere formato JSON.');
    }
    return new Promise((resolveBody, rejectBody) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_JSON_BYTES) {
          req.destroy();
          rejectBody(new AppError('VALIDATION', 'La solicitud supera el límite permitido.'));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          resolveBody(text ? JSON.parse(text) : {});
        } catch {
          rejectBody(new AppError('VALIDATION', 'Cuerpo JSON mal formado.'));
        }
      });
      req.on('error', () => rejectBody(new AppError('VALIDATION', 'Lectura de solicitud interrumpida.')));
    });
  }

  private async handleHttpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    boundAddress: string,
    netmask: string,
  ): Promise<void> {
    const remoteIp = normalizeRemoteIp(req.socket.remoteAddress);
    if (!isRemoteInAuthorizedSubnet(remoteIp, boundAddress, netmask)) {
      this.logAccess('network.subnet_rejected', 'denied', remoteIp, null, null, `Fuera de subred ${boundAddress}`);
      req.socket.destroy();
      return;
    }

    try {
      const method = req.method ?? 'GET';
      const rawUrl = req.url ?? '/';
      if (rawUrl.includes('\0') || /%2e%2e|\.\./i.test(rawUrl)) {
        this.logAccess('security.path_rejected', 'denied', remoteIp, null, null, 'Ruta sospechosa bloqueada.');
        throw new AppError('FORBIDDEN', 'Ruta no autorizada.');
      }
      const parsedUrl = new URL(rawUrl, `https://${boundAddress}:${this.currentPort}`);
      const pathname = parsedUrl.pathname;

      if (pathname === '/api/lan/v1/health' && method === 'GET') {
        this.verifyOriginAndFetchSite(req, false, remoteIp);
        const health: LanHealthResponse = {
          status: 'online',
          protocolVersion: LAN_PROTOCOL_VERSION,
          serverTime: new Date(this.clock()).toISOString(),
        };
        this.sendJson(res, 200, { ok: true, data: health });
        return;
      }

      if (pathname === '/api/lan/v1/ca.crt' && method === 'GET') {
        this.verifyOriginAndFetchSite(req, false, remoteIp);
        if (!this.currentTls) throw new AppError('CONFLICT', 'Certificado raíz no disponible.');
        this.setSecurityHeaders(res, true);
        const pemBytes = Buffer.from(this.currentTls.caCertPem, 'utf8');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/x-x509-ca-cert');
        res.setHeader('Content-Disposition', 'attachment; filename="mesacloud-local-ca.crt"');
        res.setHeader('Content-Length', pemBytes.length);
        res.end(pemBytes);
        return;
      }

      if (pathname === '/api/lan/v1/device/state' && method === 'GET') {
        this.verifyOriginAndFetchSite(req, false, remoteIp);
        this.checkThrottle([[`cred:${remoteIp}`, 30]], remoteIp, 'device.state');
        const deviceAuth = this.authenticateDevice(req, remoteIp);
        const preCsrf = this.readPreAuthCsrf(req) ?? this.issuePreAuthCsrf(res);
        let csrfToken = preCsrf;
        if (deviceAuth) {
          const existingSession = this.authenticateSession(req, deviceAuth.device.id, remoteIp);
          if (existingSession) csrfToken = existingSession.session.csrfToken;
        }
        const state: LanDeviceStateResponse = {
          paired: Boolean(deviceAuth),
          deviceId: deviceAuth?.device.id ?? null,
          deviceName: deviceAuth?.device.name ?? null,
          csrfToken,
          protocolVersion: LAN_PROTOCOL_VERSION,
          serverBootId: this.serverBootId,
        };
        this.sendJson(res, 200, { ok: true, data: state });
        return;
      }

      if (pathname === '/api/lan/v1/pair/request' && method === 'POST') {
        this.verifyOriginAndFetchSite(req, true, remoteIp);
        this.verifyCsrfIfBrowser(req, this.readPreAuthCsrf(req), false, remoteIp, null);
        this.checkThrottle(
          [
            [`pair:${remoteIp}`, 5],
            ['pair:global', 15],
          ],
          remoteIp,
          'pair.request',
        );
        const body = pairingRequestSchema.parse(await this.readJsonBody(req));
        const normalizedCode = body.code.replace(/[^A-Z0-9]/g, '');
        const now = this.clock();

        const windowRow = this.deps.db
          .prepare('SELECT code_digest, expires_at FROM lan_pairing_window WHERE singleton=1')
          .get() as { code_digest?: string; expires_at?: number } | undefined;

        if (!windowRow || Number(windowRow.expires_at) <= now || !safeEqualHex(windowRow.code_digest, sha256Hex(normalizedCode))) {
          this.recordThrottleFailure([`pair:${remoteIp}`, 'pair:global']);
          this.logAccess('pair.failed', 'denied', remoteIp, null, null, `Solicitud rechazada para "${body.deviceName}"`);
          throw new AppError('UNAUTHENTICATED', 'Código de emparejamiento inválido o vencido.');
        }

        const enrollmentToken = randomBytes(32).toString('hex');
        const deviceId = randomUUID();
        const verificationCode = verificationCodeFromRandom();
        const nowIso = new Date(now).toISOString();
        const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 180);

        await this.deps.gate.run(async () => {
          this.deps.db
            .transaction(() => {
              this.deps.db
                .prepare(
                  `INSERT INTO lan_device(id,name,status,verification_code,enrollment_digest,secret_digest,requested_ip,last_ip,user_agent,created_at,version)
                   VALUES(?,?,'pending',?,?,NULL,?,?,?,?,1)`,
                )
                .run(deviceId, body.deviceName, verificationCode, sha256Hex(enrollmentToken), remoteIp, remoteIp, userAgent, nowIso);
            })
            .immediate();
        });

        this.logAccess('pair.requested', 'ok', remoteIp, deviceId, null, `Pendiente de autorización (${verificationCode})`);
        this.sendJson(res, 200, {
          ok: true,
          data: { deviceId, enrollmentToken, verificationCode, status: 'pending' as const },
        });
        return;
      }

      if (pathname === '/api/lan/v1/pair/claim' && method === 'POST') {
        this.verifyOriginAndFetchSite(req, true, remoteIp);
        this.verifyCsrfIfBrowser(req, this.readPreAuthCsrf(req), false, remoteIp, null);
        this.checkThrottle([[`cred:${remoteIp}`, 20]], remoteIp, 'pair.claim');
        const body = pairingClaimSchema.parse(await this.readJsonBody(req));

        const row = this.deps.db
          .prepare('SELECT id,name,status,verification_code,enrollment_digest,secret_digest,version FROM lan_device WHERE id=?')
          .get(body.deviceId) as unknown as DeviceRow | undefined;

        if (!row || !safeEqualHex(row.enrollment_digest, sha256Hex(body.enrollmentToken))) {
          this.recordThrottleFailure([`cred:${remoteIp}`]);
          this.logAccess('pair.claim_failed', 'denied', remoteIp, body.deviceId, null, 'Token de registro inválido.');
          throw new AppError('UNAUTHENTICATED', 'Solicitud de emparejamiento inválida o ya utilizada.');
        }

        if (row.status === 'revoked') {
          this.logAccess('pair.claim_revoked', 'denied', remoteIp, row.id, null, 'Dispositivo rechazado.');
          throw new AppError('FORBIDDEN', 'El propietario rechazó o revocó este dispositivo.');
        }

        if (row.status === 'pending') {
          this.sendJson(res, 200, {
            ok: true,
            data: { status: 'pending' as const, verificationCode: row.verification_code },
          });
          return;
        }

        const deviceSecret = randomBytes(32).toString('hex');
        const nowIso = new Date(this.clock()).toISOString();

        await this.deps.gate.run(async () => {
          this.deps.db
            .transaction(() => {
              const updated = this.deps.db
                .prepare(
                  `UPDATE lan_device
                   SET enrollment_digest=NULL, secret_digest=?, last_ip=?, last_seen_at=?, version=version+1
                   WHERE id=? AND status='active' AND enrollment_digest IS NOT NULL`,
                )
                .run(sha256Hex(deviceSecret), remoteIp, nowIso, row.id);
              if (!updated.changes) {
                throw new AppError('CONFLICT', 'La credencial del dispositivo ya fue reclamada.');
              }
            })
            .immediate();
        });

        const preCsrf = this.readPreAuthCsrf(req) ?? this.issuePreAuthCsrf(res);
        res.appendHeader(
          'Set-Cookie',
          `__Host-mc_device=${row.id}.${deviceSecret}; Path=/; HttpOnly; Secure; SameSite=Strict`,
        );
        this.logAccess('pair.claimed', 'ok', remoteIp, row.id, null, `Dispositivo "${row.name}" activado.`);
        this.sendJson(res, 200, {
          ok: true,
          data: {
            status: 'active' as const,
            deviceId: row.id,
            deviceSecret,
            deviceName: row.name,
            csrfToken: preCsrf,
          },
        });
        return;
      }

      if (pathname === '/api/lan/v1/diagnostics' && method === 'GET') {
        this.verifyOriginAndFetchSite(req, false, remoteIp);
        this.checkThrottle([[`cred:${remoteIp}`, 20]], remoteIp, 'diagnostics');
        const deviceAuth = this.authenticateDevice(req, remoteIp);
        if (!deviceAuth) throw new AppError('UNAUTHENTICATED', 'Dispositivo no autorizado o revocado.');
        const sessionAuth = this.authenticateSession(req, deviceAuth.device.id, remoteIp);
        if (!sessionAuth) throw new AppError('UNAUTHENTICATED', 'Inicia sesión para consultar diagnósticos.');

        const diagnostics: LanClientDiagnostics = {
          status: 'online',
          protocolVersion: LAN_PROTOCOL_VERSION,
          appVersion: this.deps.appVersion,
          serverTime: new Date(this.clock()).toISOString(),
          serverBootId: this.serverBootId,
          device: { id: deviceAuth.device.id, name: deviceAuth.device.name },
          session: { role: sessionAuth.identity.user.role, expiresAt: sessionAuth.identity.expiresAt },
          wsConnected: this.countDeviceSockets(deviceAuth.device.id) > 0,
        };
        this.sendJson(res, 200, { ok: true, data: diagnostics });
        return;
      }

      if (pathname === '/api/lan/v1/rpc' && method === 'POST') {
        this.verifyOriginAndFetchSite(req, true, remoteIp);
        this.checkThrottle([[`cred:${remoteIp}`, 20]], remoteIp, 'rpc');
        const deviceAuth = this.authenticateDevice(req, remoteIp);
        if (!deviceAuth) {
          throw new AppError('UNAUTHENTICATED', 'Este dispositivo no está emparejado o su acceso fue revocado.');
        }

        const rawBody = await this.readJsonBody(req);
        if (
          typeof rawBody === 'object' &&
          rawBody !== null &&
          'channel' in rawBody &&
          typeof rawBody.channel === 'string' &&
          !(LAN_ALLOWED_CHANNELS as readonly string[]).includes(rawBody.channel)
        ) {
          this.logAccess('rpc.forbidden_channel', 'denied', remoteIp, deviceAuth.device.id, null, `Canal bloqueado: ${rawBody.channel.slice(0, 50)}`);
          throw new AppError('FORBIDDEN', 'Operación reservada exclusivamente al equipo principal.');
        }

        const rpc = lanRpcSchema.parse(rawBody);
        const nowIso = new Date(this.clock()).toISOString();
        this.deps.db
          .prepare('UPDATE lan_device SET last_seen_at=?, last_ip=? WHERE id=?')
          .run(nowIso, remoteIp, deviceAuth.device.id);

        await this.executeLanRpc(req, res, rpc, deviceAuth.device, deviceAuth.viaCookie, remoteIp);
        return;
      }

      if (!pathname.startsWith('/api/') && (method === 'GET' || method === 'HEAD')) {
        this.verifyOriginAndFetchSite(req, false, remoteIp);
        if (this.serveRendererAsset(req, res, pathname, method === 'HEAD')) return;
      }

      this.logAccess('http.not_found', 'denied', remoteIp, null, null, `${method} ${pathname.slice(0, 60)}`);
      this.sendJson(res, 404, { ok: false, error: { code: 'FORBIDDEN', message: 'Recurso no disponible en la red local.' } });
    } catch (error) {
      if (error instanceof ZodError) {
        this.sendJson(res, 400, {
          ok: false,
          error: { code: 'VALIDATION', message: 'Revisa los datos enviados. Hay campos inválidos o fuera de rango.' },
        });
        return;
      }
      if (error instanceof AppError) {
        this.sendJson(res, this.statusForError(error.code), {
          ok: false,
          error: { code: error.code, message: error.message },
        });
        return;
      }
      this.deps.logError?.(error);
      this.logAccess('http.internal_error', 'error', remoteIp, null, null, 'Error interno controlado.');
      this.sendJson(res, 500, {
        ok: false,
        error: { code: 'INTERNAL', message: 'No se pudo completar la operación en el equipo principal.' },
      });
    }
  }

  private async executeLanRpc(
    req: IncomingMessage,
    res: ServerResponse,
    rpc: { channel: LanAllowedChannel; input?: unknown; operationId?: string },
    device: DeviceRow,
    deviceViaCookie: boolean,
    remoteIp: string,
  ): Promise<void> {
    const { channel, input, operationId } = rpc;

    if (channel === IPC.authState) {
      const sessionAuth = this.authenticateSession(req, device.id, remoteIp);
      const preCsrf = this.readPreAuthCsrf(req) ?? this.issuePreAuthCsrf(res);
      this.verifyCsrfIfBrowser(req, sessionAuth?.session.csrfToken ?? preCsrf, deviceViaCookie || Boolean(sessionAuth?.viaCookie), remoteIp, device.id);
      if (!sessionAuth) {
        const base = this.deps.auth.state('lan:anonymous');
        this.sendJson(res, 200, { ok: true, data: { needsSetup: base.needsSetup, identity: null } });
        return;
      }
      this.sendJson(res, 200, { ok: true, data: this.deps.auth.state(sessionAuth.session.contextKey) });
      return;
    }

    if (channel === IPC.login) {
      const preCsrf = this.readPreAuthCsrf(req);
      this.verifyCsrfIfBrowser(req, preCsrf, deviceViaCookie, remoteIp, device.id);
      const existing = this.authenticateSession(req, device.id, remoteIp);
      if (existing) {
        this.deps.auth.clear(existing.session.contextKey);
        this.sessions.delete(existing.session.sessionId);
      }

      const sessionId = randomUUID();
      const contextKey = `lan:${sessionId}`;
      const sessionToken = randomBytes(32).toString('hex');
      const csrfToken = randomBytes(24).toString('hex');

      try {
        const authState = (await this.deps.gate.run(() =>
          this.deps.api.execute(contextKey, IPC.login, input),
        )) as Awaited<ReturnType<AuthService['login']>>;

        this.sessions.set(sessionId, {
          sessionId,
          contextKey,
          tokenDigest: sha256Buf(sessionToken),
          csrfToken,
          deviceId: device.id,
          createdAt: new Date(this.clock()).toISOString(),
          lastIp: remoteIp,
        });

        res.appendHeader(
          'Set-Cookie',
          `__Host-mc_session=${sessionId}.${sessionToken}; Path=/; HttpOnly; Secure; SameSite=Strict`,
        );
        res.setHeader('X-MesaCloud-Session-Token', `${sessionId}.${sessionToken}`);
        res.setHeader('X-MesaCloud-CSRF', csrfToken);
        this.logAccess('auth.login', 'ok', remoteIp, device.id, authState.identity?.user.username ?? null, 'Inicio de sesión remoto.');
        this.sendJson(res, 200, { ok: true, data: authState });
        return;
      } catch (err) {
        this.deps.auth.clear(contextKey);
        const code = err instanceof AppError ? err.code : 'INTERNAL';
        this.logAccess('auth.login_failed', code === 'RATE_LIMIT' ? 'rate_limit' : 'denied', remoteIp, device.id, null, 'Credenciales rechazadas.');
        throw err;
      }
    }

    const sessionAuth = this.authenticateSession(req, device.id, remoteIp);
    if (!sessionAuth) {
      throw new AppError('UNAUTHENTICATED', 'Tu sesión terminó. Inicia sesión de nuevo.');
    }
    this.verifyCsrfIfBrowser(req, sessionAuth.session.csrfToken, deviceViaCookie || sessionAuth.viaCookie, remoteIp, device.id);

    if (channel === IPC.logout) {
      const result = await this.deps.gate.run(() =>
        this.deps.api.execute(sessionAuth.session.contextKey, IPC.logout),
      );
      this.sessions.delete(sessionAuth.session.sessionId);
      for (const [cid, wsClient] of this.wsClients) {
        if (wsClient.sessionId === sessionAuth.session.sessionId) {
          wsClient.ws.close(1000, 'Sesión cerrada.');
          this.wsClients.delete(cid);
        }
      }
      res.appendHeader('Set-Cookie', '__Host-mc_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict');
      const preCsrf = this.issuePreAuthCsrf(res);
      res.setHeader('X-MesaCloud-CSRF', preCsrf);
      this.logAccess('auth.logout', 'ok', remoteIp, device.id, sessionAuth.identity.user.username, 'Cierre de sesión remoto.');
      this.sendJson(res, 200, { ok: true, data: result });
      return;
    }

    if (channel === IPC.changePassword) {
      const result = await this.deps.gate.run(() =>
        this.deps.api.execute(sessionAuth.session.contextKey, IPC.changePassword, input),
      );
      this.reconcileSessions();
      res.appendHeader('Set-Cookie', '__Host-mc_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict');
      const preCsrf = this.issuePreAuthCsrf(res);
      res.setHeader('X-MesaCloud-CSRF', preCsrf);
      this.logAccess('auth.password_changed', 'ok', remoteIp, device.id, sessionAuth.identity.user.username, 'Cambio de contraseña remoto.');
      this.sendJson(res, 200, { ok: true, data: result });
      return;
    }

    const isMutation = LAN_MUTATION_CHANNELS.includes(channel);
    const isIdempotent = LAN_IDEMPOTENT_CHANNELS.includes(channel);

    if (isIdempotent) {
      if (!operationId) {
        throw new AppError('VALIDATION', 'Las operaciones de escritura por LAN requieren un identificador de operación.');
      }
      const digest = sha256Hex(JSON.stringify({ channel, input: input ?? null }));
      const prior = this.deps.db
        .prepare('SELECT device_id, actor_id, channel, digest, response_json FROM lan_operation WHERE id=?')
        .get(operationId) as
        | { device_id: string; actor_id: string; channel: string; digest: string; response_json: string }
        | undefined;

      if (prior) {
        if (
          prior.device_id !== device.id ||
          prior.actor_id !== sessionAuth.identity.user.id ||
          prior.channel !== channel ||
          prior.digest !== digest
        ) {
          throw new AppError('CONFLICT', 'Identificador de operación LAN ya utilizado con otros parámetros.');
        }
        const cached = JSON.parse(prior.response_json) as { hasValue: boolean; value?: unknown };
        this.sendJson(res, 200, { ok: true, data: cached.hasValue ? cached.value : undefined });
        return;
      }

      const data = await this.deps.gate.run(() =>
        this.deps.api.execute(sessionAuth.session.contextKey, channel, input),
      );
      const serialized = JSON.stringify(data === undefined ? { hasValue: false } : { hasValue: true, value: data });
      this.deps.db
        .prepare(
          'INSERT OR IGNORE INTO lan_operation(id,device_id,actor_id,channel,digest,response_json,created_at) VALUES(?,?,?,?,?,?,?)',
        )
        .run(
          operationId,
          device.id,
          sessionAuth.identity.user.id,
          channel,
          digest,
          serialized,
          new Date(this.clock()).toISOString(),
        );
      this.sendJson(res, 200, { ok: true, data });
      return;
    }

    const rawData = isMutation
      ? await this.deps.gate.run(() => this.deps.api.execute(sessionAuth.session.contextKey, channel, input))
      : await this.deps.api.execute(sessionAuth.session.contextKey, channel, input);

    if (channel === IPC.status) {
      const sanitized: SystemStatus = {
        ...(rawData as SystemStatus),
        databasePath: '',
        installationId: '',
        networkEnabled: true,
      };
      this.sendJson(res, 200, { ok: true, data: sanitized });
      return;
    }

    this.sendJson(res, 200, { ok: true, data: rawData });
  }

  private handleWsUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    boundAddress: string,
    netmask: string,
  ): void {
    const remoteIp = normalizeRemoteIp(req.socket.remoteAddress);
    const deny = (statusLine: string, reason: string) => {
      this.logAccess('ws.rejected', 'denied', remoteIp, null, null, reason);
      try {
        socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
      } catch {
        // Ignore write error.
      }
      socket.destroy();
    };

    if (!isRemoteInAuthorizedSubnet(remoteIp, boundAddress, netmask)) {
      deny('403 Forbidden', 'Subred no autorizada.');
      return;
    }

    try {
      const parsed = new URL(req.url ?? '/', `https://${boundAddress}:${this.currentPort}`);
      if (parsed.pathname !== '/api/lan/v1/ws') {
        deny('404 Not Found', 'Ruta WebSocket desconocida.');
        return;
      }
      this.verifyOriginAndFetchSite(req, true, remoteIp);
      this.checkThrottle([[`cred:${remoteIp}`, 20]], remoteIp, 'ws.connect');
    } catch (err) {
      deny(err instanceof AppError && err.code === 'RATE_LIMIT' ? '429 Too Many Requests' : '403 Forbidden', 'Origen o límite rechazado en WS.');
      return;
    }

    const deviceAuth = this.authenticateDevice(req, remoteIp);
    if (!deviceAuth) {
      deny('401 Unauthorized', 'Dispositivo no emparejado o revocado.');
      return;
    }
    const sessionAuth = this.authenticateSession(req, deviceAuth.device.id, remoteIp);
    if (!sessionAuth || sessionAuth.identity.user.mustChangePassword || !sessionAuth.identity.permissions.includes('workspace.read')) {
      deny('401 Unauthorized', 'Sesión de usuario inválida para WebSocket.');
      return;
    }

    const connectionId = randomUUID();
    const ws = acceptWebSocketUpgrade(req, socket, head, {
      onText: (text) => {
        try {
          const msg = JSON.parse(text) as { type?: string };
          if (msg.type === 'ping') {
            const current = this.deps.auth.state(sessionAuth.session.contextKey).identity;
            if (!current || !this.activeDeviceById(deviceAuth.device.id)) {
              ws?.sendJson({ type: 'session.revoked', reason: 'Sesión finalizada.' });
              ws?.close(4001, 'Sesión finalizada.');
              return;
            }
            ws?.sendJson({ type: 'pong', serverTime: new Date(this.clock()).toISOString() });
          }
        } catch {
          ws?.close(1003, 'Formato JSON inválido.');
        }
      },
      onClose: () => {
        this.wsClients.delete(connectionId);
      },
    });

    if (!ws) return;

    this.wsClients.set(connectionId, {
      connectionId,
      ws,
      sessionId: sessionAuth.session.sessionId,
      contextKey: sessionAuth.session.contextKey,
      deviceId: deviceAuth.device.id,
      deviceName: deviceAuth.device.name,
      remoteIp,
      connectedAt: new Date(this.clock()).toISOString(),
    });

    this.logAccess('ws.connected', 'ok', remoteIp, deviceAuth.device.id, sessionAuth.identity.user.username, 'Canal en tiempo real establecido.');
    ws.sendJson({
      type: 'hello',
      serverBootId: this.serverBootId,
      seq: this.deps.foundation.changes.currentSeq,
      serverTime: new Date(this.clock()).toISOString(),
    });
  }

  private canReceiveEvent(identity: Identity, event: LanRealtimeEvent): boolean {
    if (identity.user.mustChangePassword) return false;
    const perms = identity.permissions;

    if (event.kind === 'cash.updated') {
      return perms.includes('cash.work') || perms.includes('floor.read');
    }
    if (event.kind === 'catalog.updated') {
      return perms.includes('orders.work') || perms.includes('catalog.manage');
    }
    if (event.kind === 'kds.updated') {
      return perms.includes('prep.cook') || perms.includes('prep.read');
    }
    if (event.kind === 'floor.updated') {
      return perms.includes('floor.read') || perms.includes('prep.cook') || perms.includes('prep.read');
    }

    // Order and preparation events: enforce strict ownership for waiters and role permissions.
    const hasOperationalPerm = perms.includes('prep.read') || perms.includes('prep.cook') || perms.includes('orders.work') || perms.includes('cash.work');
    if (!hasOperationalPerm) return false;

    if (identity.user.role === 'cook' && (event.kind === 'order.created' || event.kind === 'order.updated')) {
      // Cooks only receive preparation, floor relocation, or order state cancellation signals — never draft order edits.
      return false;
    }

    if (event.orderId && identity.user.role === 'waiter') {
      try {
        this.deps.foundation.orders.read(event.orderId, identity);
      } catch {
        return false;
      }
    }
    return true;
  }

  private broadcastEvent(event: LanRealtimeEvent): void {
    for (const [cid, client] of this.wsClients) {
      if (client.ws.isClosed) {
        this.wsClients.delete(cid);
        continue;
      }
      const device = this.activeDeviceById(client.deviceId);
      const identity = this.deps.auth.state(client.contextKey).identity;
      if (!device || !identity || identity.user.mustChangePassword) {
        client.ws.sendJson({ type: 'session.revoked', reason: 'Acceso revocado o expirado.' });
        client.ws.close(device ? 4001 : 4003, 'Sesión revocada.');
        this.wsClients.delete(cid);
        continue;
      }
      if (!this.canReceiveEvent(identity, event)) continue;
      client.ws.sendJson({ type: 'event', serverBootId: this.serverBootId, event });
    }
  }

  private serveRendererAsset(req: IncomingMessage, res: ServerResponse, pathname: string, headOnly: boolean): boolean {
    const rootDir = this.deps.rendererDistDir ? resolve(this.deps.rendererDistDir) : null;
    if (!rootDir || !existsSync(rootDir)) return false;

    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (relative.endsWith('.map') || relative.split('/').some((seg) => seg.startsWith('.'))) return false;

    const candidate = resolve(rootDir, relative);
    if (candidate !== join(rootDir, 'index.html') && !candidate.startsWith(rootDir + sep)) return false;

    const targetPath = existsSync(candidate) && statSync(candidate).isFile() ? candidate : null;
    if (!targetPath) return false;

    const ext = extname(targetPath).toLowerCase();
    const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
    const hostHeader = typeof req.headers.host === 'string' && /^[\d.:localhost]+$/.test(req.headers.host)
      ? req.headers.host
      : `${this.boundAddresses[0] ?? '127.0.0.1'}:${this.currentPort}`;
    const csp = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' wss://${hostHeader}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

    this.setSecurityHeaders(res, false);
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Content-Type', mime);

    if (ext === '.html') {
      res.setHeader('Cache-Control', 'no-store');
      const html = readFileSync(targetPath, 'utf8').replace("connect-src 'none'", `connect-src 'self' wss://${hostHeader}`);
      const bytes = Buffer.from(html, 'utf8');
      res.statusCode = 200;
      res.setHeader('Content-Length', bytes.length);
      res.end(headOnly ? undefined : bytes);
      return true;
    }

    const bytes = readFileSync(targetPath);
    res.statusCode = 200;
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Length', bytes.length);
    res.end(headOnly ? undefined : bytes);
    return true;
  }
}
