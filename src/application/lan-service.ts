import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AppError } from '../domain/errors';
import {
  deviceDecisionSchema,
  firewallCommandSchema,
  isAuthorizedLanIpv4,
  lanConfigInputSchema,
  lanPortSchema,
  type FirewallStatus,
  type LanAccessLogEntry,
  type LanAdminStatus,
  type LanDeviceRecord,
  type PairingStartResult,
  type RootCaExport,
} from '../shared/lan';
import type { Connection } from '../infrastructure/database/connection';
import { WindowsFirewallManager } from '../infrastructure/lan/firewall';
import { discoverNetworkInterfaces, type OsInterfacesMap } from '../infrastructure/lan/network';
import { LanServer } from '../infrastructure/lan/server';
import { LocalPkiStore } from '../infrastructure/lan/tls';
import type { AuthService } from './auth-service';
import type { FoundationService } from './foundation-service';
import type { LocalApi } from './local-api';
import type { OperationGate } from './operation-gate';

const PAIRING_TTL_MS = 10 * 60 * 1000;

interface LanConfigRow {
  enabled: number;
  port: number;
  bind_addresses: string;
  version: number;
}

function generatePairingCode(): { displayCode: string; normalized: string; hint: string } {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i++) raw += alphabet[bytes[i]! % alphabet.length];
  const displayCode = `MC-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
  const normalized = `MC${raw}`;
  const hint = `MC-••••-${raw.slice(4, 8)}`;
  return { displayCode, normalized, hint };
}

export interface LanServiceOptions {
  db: Connection;
  auth: AuthService;
  foundation: FoundationService;
  gate: OperationGate;
  userDataDir: string;
  appVersion: string;
  executablePath?: string;
  rendererDistDir?: string;
  clock?: () => number;
  interfacesProvider?: () => OsInterfacesMap;
  firewall?: WindowsFirewallManager;
  logError?: (error: unknown) => void;
}

export class LanService {
  private readonly pki: LocalPkiStore;
  private readonly firewall: WindowsFirewallManager;
  private readonly clock: () => number;
  private server: LanServer | null = null;
  private lastError: string | null = null;

  constructor(private readonly options: LanServiceOptions) {
    this.clock = options.clock ?? Date.now;
    const installation = options.db.prepare('SELECT id FROM installation WHERE singleton=1').get() as { id: string };
    this.pki = new LocalPkiStore(options.userDataDir, installation.id, this.clock);
    this.firewall = options.firewall ?? new WindowsFirewallManager(options.executablePath ?? process.execPath);
  }

  attachApi(api: LocalApi): void {
    this.server = new LanServer({
      db: this.options.db,
      auth: this.options.auth,
      foundation: this.options.foundation,
      api,
      gate: this.options.gate,
      appVersion: this.options.appVersion,
      rendererDistDir: this.options.rendererDistDir,
      clock: this.clock,
      interfacesProvider: this.options.interfacesProvider,
      logError: this.options.logError,
    });
  }

  get isListening(): boolean {
    return Boolean(this.server?.isListening);
  }

  private ensureServer(): LanServer {
    if (!this.server) throw new Error('LanServer aún no está vinculado a LocalApi.');
    return this.server;
  }

  private readConfig(): { enabled: boolean; port: number; bindAddresses: string[]; version: number } {
    const row = this.options.db
      .prepare('SELECT enabled, port, bind_addresses, version FROM lan_config WHERE singleton=1')
      .get() as unknown as LanConfigRow;
    return {
      enabled: row.enabled === 1,
      port: Number(row.port),
      bindAddresses: JSON.parse(row.bind_addresses) as string[],
      version: Number(row.version),
    };
  }

  private audit(actorId: string, action: string, entityId: string, detail: object) {
    this.options.db
      .prepare(
        "INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,?,'lan',?,?,?)",
      )
      .run(randomUUID(), actorId, action, entityId, JSON.stringify(detail), new Date(this.clock()).toISOString());
  }

  async restoreIfEnabled(): Promise<void> {
    const cfg = this.readConfig();
    if (!cfg.enabled) return;
    try {
      const tls = this.pki.ensureMaterials(cfg.bindAddresses);
      await this.ensureServer().start(cfg.port, cfg.bindAddresses, tls);
      this.lastError = null;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : 'No se pudo reactivar el servidor LAN al iniciar.';
      this.options.logError?.(error);
    }
  }

  async stopRuntime(): Promise<void> {
    await this.server?.stop(true);
  }

  reconcileSessions(): void {
    this.server?.reconcileSessions();
  }

  async status(context: string): Promise<LanAdminStatus> {
    this.options.auth.require(context, 'system.read', false);
    return this.buildAdminStatus();
  }

  private async buildAdminStatus(): Promise<LanAdminStatus> {
    const cfg = this.readConfig();
    const srv = this.ensureServer();
    const interfaces = discoverNetworkInterfaces(this.options.interfacesProvider);
    const now = this.clock();

    const pairingRow = this.options.db
      .prepare('SELECT code_hint, expires_at FROM lan_pairing_window WHERE singleton=1')
      .get() as { code_hint?: string; expires_at?: number } | undefined;
    const pairingActive = Boolean(pairingRow && Number(pairingRow.expires_at) > now);

    const deviceRows = this.options.db
      .prepare(
        `SELECT id, name, status, verification_code, requested_ip, last_ip, created_at,
                authorized_at, revoked_at, last_seen_at, version
         FROM lan_device
         ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, created_at DESC`,
      )
      .all() as Record<string, unknown>[];

    const devices: LanDeviceRecord[] = deviceRows.map((r) => {
      const id = String(r.id);
      return {
        id,
        name: String(r.name),
        status: r.status as LanDeviceRecord['status'],
        verificationCode: String(r.verification_code),
        requestedIp: String(r.requested_ip),
        lastIp: r.last_ip ? String(r.last_ip) : null,
        createdAt: String(r.created_at),
        authorizedAt: r.authorized_at ? String(r.authorized_at) : null,
        revokedAt: r.revoked_at ? String(r.revoked_at) : null,
        lastSeenAt: r.last_seen_at ? String(r.last_seen_at) : null,
        activeSessions: srv.countDeviceSessions(id),
        activeSockets: srv.countDeviceSockets(id),
        version: Number(r.version),
      };
    });

    const logRows = this.options.db
      .prepare(
        `SELECT l.id, l.created_at AS createdAt, l.event, l.outcome, l.remote_ip AS remoteIp,
                l.device_id AS deviceId, d.name AS deviceName, l.username, l.detail
         FROM lan_access_log l
         LEFT JOIN lan_device d ON d.id = l.device_id
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT 40`,
      )
      .all() as unknown as LanAccessLogEntry[];

    const bound = srv.boundAddresses;
    const firewall = await this.firewall.status();

    return {
      enabled: cfg.enabled,
      listening: srv.isListening,
      port: cfg.port,
      bindAddresses: cfg.bindAddresses,
      boundAddresses: bound,
      accessUrls: bound.map((ip) => `https://${ip}:${cfg.port}`),
      configVersion: cfg.version,
      interfaces,
      pairing: {
        active: pairingActive,
        expiresAt: pairingActive ? new Date(Number(pairingRow!.expires_at)).toISOString() : null,
        codeHint: pairingActive ? String(pairingRow!.code_hint) : null,
      },
      tls: this.pki.readInfoIfPresent(),
      firewall,
      devices,
      activeConnections: srv.activeConnections(),
      recentLogs: logRows,
      lastError: this.lastError,
    };
  }

  async configure(context: string, input: unknown): Promise<LanAdminStatus> {
    const actor = this.options.auth.require(context, 'lan.manage');
    const parsed = lanConfigInputSchema.parse(input);
    const portCheck = lanPortSchema.safeParse(parsed.port);
    if (!portCheck.success) {
      throw new AppError(
        'VALIDATION',
        portCheck.error.issues[0]?.message ?? 'Usa un puerto HTTPS válido entre 1024 y 65535 (distinto de 5173).',
      );
    }
    const uniqueAddresses = Array.from(new Set(parsed.bindAddresses));
    for (const ip of uniqueAddresses) {
      if (!isAuthorizedLanIpv4(ip)) {
        throw new AppError(
          'VALIDATION',
          `La dirección ${ip} no es válida. Solo se permiten direcciones IPv4 privadas de red local o 127.0.0.1.`,
        );
      }
    }
    if (parsed.enabled && uniqueAddresses.length === 0) {
      throw new AppError(
        'VALIDATION',
        'Selecciona al menos una interfaz autorizada (por ejemplo tu red Wi-Fi/Ethernet o 127.0.0.1) antes de guardar.',
      );
    }
    const srv = this.ensureServer();

    if (parsed.enabled) {
      const discovered = discoverNetworkInterfaces(this.options.interfacesProvider);
      for (const ip of uniqueAddresses) {
        const eligible = discovered.some(
          (iface) => iface.address === ip && (iface.kind === 'private' || iface.kind === 'loopback'),
        );
        if (!eligible && !ip.startsWith('127.0.0.')) {
          throw new AppError(
            'VALIDATION',
            `La dirección ${ip} no corresponde a una interfaz privada activa de este equipo.`,
          );
        }
      }
    }

    const current = this.readConfig();
    if (current.version !== parsed.expectedVersion) {
      throw new AppError('CONFLICT', 'La configuración de red local cambió. Recarga la pantalla antes de guardar.');
    }

    if (parsed.enabled) {
      const tls = this.pki.ensureMaterials(uniqueAddresses);
      await srv.start(parsed.port, uniqueAddresses, tls);
      this.lastError = null;
    } else {
      await srv.stop(true);
      this.lastError = null;
    }

    const nowIso = new Date(this.clock()).toISOString();
    this.options.db
      .transaction(() => {
        const changed = this.options.db
          .prepare(
            'UPDATE lan_config SET enabled=?, port=?, bind_addresses=?, version=version+1, updated_at=?, updated_by=? WHERE singleton=1 AND version=?',
          )
          .run(Number(parsed.enabled), parsed.port, JSON.stringify(uniqueAddresses), nowIso, actor.user.id, parsed.expectedVersion);
        if (!changed.changes) {
          throw new AppError('CONFLICT', 'La configuración de red local cambió durante la operación.');
        }
        if (!parsed.enabled) {
          this.options.db.prepare('DELETE FROM lan_pairing_window').run();
        }
        this.audit(actor.user.id, parsed.enabled ? 'lan.enabled' : 'lan.disabled', 'config', {
          port: parsed.port,
          bindAddresses: uniqueAddresses,
        });
      })
      .immediate();

    return this.buildAdminStatus();
  }

  startPairing(context: string): PairingStartResult {
    const actor = this.options.auth.require(context, 'lan.manage');
    const cfg = this.readConfig();
    if (!cfg.enabled || !this.isListening) {
      throw new AppError('CONFLICT', 'Activa primero el servidor LAN para habilitar el emparejamiento de equipos.');
    }
    const { displayCode, normalized, hint } = generatePairingCode();
    const now = this.clock();
    const expiresAtMs = now + PAIRING_TTL_MS;
    const expiresAt = new Date(expiresAtMs).toISOString();
    const digest = createHash('sha256').update(normalized).digest('hex');

    this.options.db
      .transaction(() => {
        this.options.db
          .prepare(
            `INSERT INTO lan_pairing_window(singleton, code_digest, code_hint, expires_at, created_by, created_at)
             VALUES(1, ?, ?, ?, ?, ?)
             ON CONFLICT(singleton) DO UPDATE SET
               code_digest=excluded.code_digest,
               code_hint=excluded.code_hint,
               expires_at=excluded.expires_at,
               created_by=excluded.created_by,
               created_at=excluded.created_at`,
          )
          .run(digest, hint, expiresAtMs, actor.user.id, new Date(now).toISOString());
        // Never persist the pairing code in plaintext in audit_log.
        this.audit(actor.user.id, 'lan.pairing_started', 'pairing', { codeHint: hint, expiresAt });
      })
      .immediate();

    return { code: displayCode, expiresAt };
  }

  async cancelPairing(context: string): Promise<LanAdminStatus> {
    const actor = this.options.auth.require(context, 'lan.manage');
    this.options.db
      .transaction(() => {
        this.options.db.prepare('DELETE FROM lan_pairing_window').run();
        this.audit(actor.user.id, 'lan.pairing_cancelled', 'pairing', {});
      })
      .immediate();
    return this.buildAdminStatus();
  }

  async authorizeDevice(context: string, input: unknown): Promise<LanAdminStatus> {
    const actor = this.options.auth.require(context, 'lan.manage');
    const { deviceId, expectedVersion } = deviceDecisionSchema.parse(input);
    const nowIso = new Date(this.clock()).toISOString();

    this.options.db
      .transaction(() => {
        const existing = this.options.db
          .prepare('SELECT id, name, status, version FROM lan_device WHERE id=?')
          .get(deviceId) as { id: string; name: string; status: string; version: number } | undefined;
        if (!existing) throw new AppError('CONFLICT', 'El dispositivo solicitado no existe.');
        if (existing.version !== expectedVersion) {
          throw new AppError('CONFLICT', 'El estado del dispositivo cambió. Actualiza la lista.');
        }
        if (existing.status !== 'pending') {
          throw new AppError('CONFLICT', 'Solo se pueden autorizar solicitudes pendientes.');
        }
        this.options.db
          .prepare(
            `UPDATE lan_device
             SET status='active', authorized_at=?, authorized_by=?, version=version+1
             WHERE id=? AND version=?`,
          )
          .run(nowIso, actor.user.id, deviceId, expectedVersion);
        this.audit(actor.user.id, 'lan.device_authorized', deviceId, { name: existing.name });
      })
      .immediate();

    return this.buildAdminStatus();
  }

  async revokeDevice(context: string, input: unknown): Promise<LanAdminStatus> {
    const actor = this.options.auth.require(context, 'lan.manage');
    const { deviceId, expectedVersion } = deviceDecisionSchema.parse(input);
    const nowIso = new Date(this.clock()).toISOString();

    this.options.db
      .transaction(() => {
        const existing = this.options.db
          .prepare('SELECT id, name, status, version FROM lan_device WHERE id=?')
          .get(deviceId) as { id: string; name: string; status: string; version: number } | undefined;
        if (!existing) throw new AppError('CONFLICT', 'El dispositivo indicado no existe.');
        if (existing.version !== expectedVersion) {
          throw new AppError('CONFLICT', 'El dispositivo cambió. Actualiza la lista antes de revocar.');
        }
        if (existing.status === 'revoked') {
          throw new AppError('CONFLICT', 'Este dispositivo ya está revocado.');
        }
        this.options.db
          .prepare(
            `UPDATE lan_device
             SET status='revoked', enrollment_digest=NULL, secret_digest=NULL, revoked_at=?, revoked_by=?, version=version+1
             WHERE id=? AND version=?`,
          )
          .run(nowIso, actor.user.id, deviceId, expectedVersion);
        this.audit(actor.user.id, 'lan.device_revoked', deviceId, { name: existing.name });
      })
      .immediate();

    this.ensureServer().revokeDeviceRuntime(deviceId);
    return this.buildAdminStatus();
  }

  async rotateTls(context: string): Promise<LanAdminStatus> {
    const actor = this.options.auth.require(context, 'lan.manage');
    const cfg = this.readConfig();
    const tls = this.pki.ensureMaterials(cfg.bindAddresses, true);
    if (this.server?.isListening) {
      this.server.updateTlsCredentials(tls);
    }
    this.audit(actor.user.id, 'lan.tls_rotated', 'tls', {
      leafFingerprintSha256: tls.info.leafFingerprintSha256,
      sanAddresses: tls.info.sanAddresses,
    });
    return this.buildAdminStatus();
  }

  exportRootCa(context: string): RootCaExport {
    const actor = this.options.auth.require(context, 'lan.manage');
    const { caCertPem, fingerprintSha256 } = this.pki.exportRootCa();
    this.audit(actor.user.id, 'lan.ca_exported', 'tls', { fingerprintSha256 });
    return {
      filename: 'mesacloud-local-ca.crt',
      pem: caCertPem,
      fingerprintSha256,
    };
  }

  async configureFirewall(context: string, input: unknown): Promise<FirewallStatus> {
    const actor = this.options.auth.require(context, 'lan.manage');
    const cmd = firewallCommandSchema.parse(input);
    const cfg = this.readConfig();
    const status =
      cmd.action === 'apply'
        ? await this.firewall.applyRule(cfg.port, cfg.bindAddresses)
        : await this.firewall.removeRule();

    this.audit(
      actor.user.id,
      cmd.action === 'apply' ? 'lan.firewall_applied' : 'lan.firewall_removed',
      'firewall',
      { port: cfg.port, bindAddresses: cfg.bindAddresses, ruleEnabled: status.ruleEnabled },
    );
    return status;
  }
}
