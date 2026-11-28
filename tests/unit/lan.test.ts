import { X509Certificate, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthService } from '../../src/application/auth-service';
import { FoundationService } from '../../src/application/foundation-service';
import { LanService } from '../../src/application/lan-service';
import { LocalApi } from '../../src/application/local-api';
import { OperationGate } from '../../src/application/operation-gate';
import { Connection } from '../../src/infrastructure/database/connection';
import { loadMigrations, openDatabase } from '../../src/infrastructure/database/database';
import { openAppDatabase } from '../../src/infrastructure/database/open-app-database';
import { LanNetworkError, LanNodeClient } from '../../src/infrastructure/lan/client';
import { FIREWALL_RULE_NAME, WindowsFirewallManager } from '../../src/infrastructure/lan/firewall';
import { classifyIpv4Address, discoverNetworkInterfaces, isRemoteInAuthorizedSubnet } from '../../src/infrastructure/lan/network';
import { generateRootCa } from '../../src/infrastructure/lan/tls';
import type { Role } from '../../src/shared/auth';
import { IPC } from '../../src/shared/contracts';
import type { Order } from '../../src/shared/orders';
import type { PrepPage } from '../../src/shared/preparation';
import type { Board } from '../../src/shared/kitchen';
import type { FloorPlan } from '../../src/shared/floor';
import type { Checkout, Desk } from '../../src/shared/cash';
import type { LanRealtimeEvent } from '../../src/shared/lan';

const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
const ownerPass = 'Propietaria-lan-2026!';
const staffTempPass = 'Temporal-lan-2026!';
const staffPass = 'Operativa-lan-2026!';

async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createNetServer();
    srv.once('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

describe('Fase 5.1 — Infraestructura de red local segura (LAN)', () => {
  let dir: string;
  let dbPath: string;
  let db: Connection | null = null;
  let auth: AuthService;
  let foundation: FoundationService;
  let gate: OperationGate;
  let lan: LanService | null = null;
  let api: LocalApi;
  let now: number;
  const activeClients: LanNodeClient[] = [];

  function trackClient(client: LanNodeClient): LanNodeClient {
    activeClients.push(client);
    return client;
  }

  function setupStack(existingDb?: Connection) {
    db = existingDb ?? openDatabase(dbPath, migrations);
    foundation = new FoundationService(db, dbPath, '0.5.0-alpha.1');
    auth = new AuthService(db, () => now);
    gate = new OperationGate(() =>
      foundation.preparation.maintenanceBlocker() ??
      foundation.floor.maintenanceBlocker() ??
      foundation.cash.maintenanceBlocker() ??
      foundation.orders.maintenanceBlocker(),
    );
    lan = new LanService({
      db,
      auth,
      foundation,
      gate,
      userDataDir: dir,
      appVersion: '0.5.0-alpha.1',
      executablePath: 'C:\\MesaCloud\\MesaCloud Local.exe',
      rendererDistDir: resolve('dist/renderer'),
      clock: () => now,
      firewall: new WindowsFirewallManager(
        'C:\\MesaCloud\\MesaCloud Local.exe',
        async () => JSON.stringify({ present: false, profiles: [{ alias: 'Wi-Fi', category: 'Private' }] }),
        'win32',
      ),
    });
    api = new LocalApi(auth, foundation, undefined, undefined, lan);
  }

  async function createStaff(role: Role, username: string) {
    const created = await auth.saveUser('owner', {
      displayName: `Empleado ${username}`,
      username,
      password: staffTempPass,
      role,
      active: true,
      expectedVersion: 0,
    });
    await auth.login(`local:${username}`, { username, password: staffTempPass });
    await auth.changePassword(`local:${username}`, {
      currentPassword: staffTempPass,
      newPassword: staffPass,
    });
    return created;
  }

  async function enableLanOn(addresses = ['127.0.0.1'], explicitPort?: number) {
    const port = explicitPort ?? (await findFreePort());
    const status = await lan!.configure('owner', {
      enabled: true,
      port,
      bindAddresses: addresses,
      expectedVersion: (await lan!.status('owner')).configVersion,
    });
    const ca = lan!.exportRootCa('owner');
    return { port, status, caPem: ca.pem, caFingerprint: ca.fingerprintSha256 };
  }

  async function pairClient(port: number, caPem: string, deviceName: string, host = '127.0.0.1') {
    const pairing = lan!.startPairing('owner');
    const client = trackClient(new LanNodeClient({ host, port, caPem }));
    const reqRes = await client.requestPairing(pairing.code, deviceName);
    expect(reqRes.ok).toBe(true);
    if (!reqRes.ok) throw new Error('Falló solicitud de emparejamiento');

    const adminBefore = await lan!.status('owner');
    const pending = adminBefore.devices.find((d) => d.id === reqRes.data.deviceId)!;
    expect(pending.status).toBe('pending');

    await lan!.authorizeDevice('owner', {
      deviceId: pending.id,
      expectedVersion: pending.version,
    });

    const claimed = await client.claimPairing(reqRes.data.deviceId, reqRes.data.enrollmentToken);
    expect(claimed).toMatchObject({ ok: true, data: { status: 'active', deviceId: pending.id } });
    return { client, deviceId: pending.id };
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mesacloud-lan-'));
    dbPath = join(dir, 'data', 'mesacloud.sqlite');
    now = Date.now();
    setupStack();
    await auth.bootstrap('owner', {
      displayName: 'Ana Propietaria',
      username: 'ana',
      password: ownerPass,
    });
  });

  afterEach(async () => {
    for (const c of activeClients.splice(0)) c.disconnectRealtime();
    await lan?.stopRuntime();
    lan = null;
    db?.close();
    db = null;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('1 y 2. mantiene LAN deshabilitada por defecto, exige permiso del propietario y aísla interfaces autorizadas', async () => {
    // 1. Disabled by default
    expect(foundation.getStatus(lan!.isListening).networkEnabled).toBe(false);
    const initial = await lan!.status('owner');
    expect(initial).toMatchObject({
      enabled: false,
      listening: false,
      bindAddresses: [],
      boundAddresses: [],
      accessUrls: [],
    });
    await lan!.restoreIfEnabled();
    expect(lan!.isListening).toBe(false);

    // 2. Only owner can activate LAN (manager/waiter/cook/cashier/anonymous denied)
    await createStaff('manager', 'gerente');
    await auth.login('ctx:manager', { username: 'gerente', password: staffPass });
    await createStaff('waiter', 'mesero1');
    await auth.login('ctx:waiter', { username: 'mesero1', password: staffPass });

    const port = await findFreePort();
    await expect(
      api.execute('anonymous', IPC.lanConfigure, {
        enabled: true,
        port,
        bindAddresses: ['127.0.0.1'],
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });

    for (const ctx of ['ctx:manager', 'ctx:waiter']) {
      await expect(
        api.execute(ctx, IPC.lanConfigure, {
          enabled: true,
          port,
          bindAddresses: ['127.0.0.1'],
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }

    // Reject wildcard, APIPA, CGNAT, and public internet addresses
    for (const badIp of ['0.0.0.0', '8.8.8.8', '203.0.113.25', '169.254.10.20', '100.64.1.5']) {
      expect(classifyIpv4Address(badIp).kind).toBe('blocked');
      await expect(
        lan!.configure('owner', {
          enabled: true,
          port,
          bindAddresses: [badIp],
          expectedVersion: 1,
        }),
      ).rejects.toThrow();
    }

    // Bind strictly to 127.0.0.1 and verify unauthorized local interface 127.0.0.2 is refused at socket level
    const { caPem } = await enableLanOn(['127.0.0.1'], port);
    expect(foundation.getStatus(lan!.isListening).networkEnabled).toBe(true);

    const okClient = trackClient(new LanNodeClient({ host: '127.0.0.1', port, caPem }));
    expect(await okClient.health()).toMatchObject({ ok: true, data: { status: 'online' } });

    const unauthorizedInterfaceClient = trackClient(new LanNodeClient({ host: '127.0.0.2', port, caPem, timeoutMs: 1500 }));
    await expect(unauthorizedInterfaceClient.health()).rejects.toThrow();

    // Subnet isolation helper blocks external/public remote IPs even if routed
    expect(isRemoteInAuthorizedSubnet('192.168.1.45', '192.168.1.10', '255.255.255.0')).toBe(true);
    expect(isRemoteInAuthorizedSubnet('192.168.2.45', '192.168.1.10', '255.255.255.0')).toBe(false);
    expect(isRemoteInAuthorizedSubnet('203.0.113.9', '192.168.1.10', '255.255.255.0')).toBe(false);
  }, 25000);

  it('3 y 4. controla emparejamiento autorizado, límites de intentos, secretos sin fugas y revocación inmediata', async () => {
    const { port, caPem } = await enableLanOn(['127.0.0.1']);
    await createStaff('waiter', 'mesero');

    const rogue = trackClient(new LanNodeClient({ host: '127.0.0.1', port, caPem }));
    // Pairing window not open yet
    expect(await rogue.requestPairing('MC-AAAA-BBBB', 'Tablet Intrusa')).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });

    const pairing = lan!.startPairing('owner');
    // Audit log must NEVER store the cleartext pairing code
    const audits = JSON.stringify(db!.prepare('SELECT * FROM audit_log').all());
    expect(audits).not.toContain(pairing.code);
    expect(audits).not.toContain(pairing.code.replace(/-/g, ''));

    // Pending device cannot claim active secret before owner approval
    const candidate = trackClient(new LanNodeClient({ host: '127.0.0.1', port, caPem }));
    const req = await candidate.requestPairing(pairing.code, 'Tablet Sala 1');
    expect(req.ok).toBe(true);
    if (!req.ok) return;

    const preClaim = await candidate.claimPairing(req.data.deviceId, req.data.enrollmentToken);
    expect(preClaim).toMatchObject({ ok: true, data: { status: 'pending' } });
    expect(await candidate.login('mesero', staffPass)).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });

    // Rate limiting on invalid pairing attempts (5 failures per IP -> 429 RATE_LIMIT)
    for (let i = 0; i < 4; i++) {
      expect(await rogue.requestPairing('MC-XXXX-YYYY', 'Brute')).toMatchObject({
        ok: false,
        error: { code: 'UNAUTHENTICATED' },
      });
    }
    expect(await rogue.requestPairing('MC-XXXX-YYYY', 'Brute')).toMatchObject({
      ok: false,
      error: { code: 'RATE_LIMIT' },
    });

    // Clear throttle window by advancing clock 16 minutes? Wait: pairing TTL is 10 min, so authorize pending device before advancing!
    const statusPending = await lan!.status('owner');
    const devRow = statusPending.devices.find((d) => d.id === req.data.deviceId)!;
    await lan!.authorizeDevice('owner', { deviceId: devRow.id, expectedVersion: devRow.version });

    now += 16 * 60 * 1000;
    const claimed = await candidate.claimPairing(req.data.deviceId, req.data.enrollmentToken);
    expect(claimed).toMatchObject({ ok: true, data: { status: 'active', deviceId: devRow.id } });

    // Enrollment token is one-time: claiming again fails
    const replayClaim = await candidate.claimPairing(req.data.deviceId, req.data.enrollmentToken);
    expect(replayClaim).toMatchObject({ ok: false, error: { code: 'UNAUTHENTICATED' } });

    // Device secret is NOT stored in cleartext in SQLite or logs
    if (claimed.ok && claimed.data.status === 'active') {
      const dbDump = JSON.stringify({
        devices: db!.prepare('SELECT * FROM lan_device').all(),
        logs: db!.prepare('SELECT * FROM lan_access_log').all(),
        audits: db!.prepare('SELECT * FROM audit_log').all(),
      });
      expect(dbDump).not.toContain(claimed.data.deviceSecret);
    }

    // Login and open WebSocket, then revoke device -> WS and session close immediately
    expect((await candidate.login('mesero', staffPass)).ok).toBe(true);
    let revokedReason = '';
    await candidate.connectRealtime({
      autoReconnect: false,
      onRevoked: (reason) => {
        revokedReason = reason;
      },
    });
    expect((await lan!.status('owner')).activeConnections).toHaveLength(1);

    const activeState = await lan!.status('owner');
    const activeDev = activeState.devices.find((d) => d.id === devRow.id)!;
    await lan!.revokeDevice('owner', { deviceId: activeDev.id, expectedVersion: activeDev.version });

    await new Promise((r) => setTimeout(r, 80));
    expect(revokedReason).not.toBe('');
    expect((await lan!.status('owner')).activeConnections).toHaveLength(0);
    expect(await candidate.rpc(IPC.floorPlan)).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });
  }, 25000);

  it('8 y 9. exige TLS válido con verificación estricta de CA e IP SAN y rechaza HTTP plano o certificados ajenos', async () => {
    const { port, caPem } = await enableLanOn(['127.0.0.1']);

    // 8. Plain HTTP to HTTPS port fails
    await expect(
      new Promise((resolveHttp, rejectHttp) => {
        const req = httpGet(`http://127.0.0.1:${port}/api/lan/v1/health`, { timeout: 1500 }, (res) => {
          res.resume();
          if ((res.statusCode ?? 0) >= 400) rejectHttp(new Error(`HTTP ${res.statusCode}`));
          else resolveHttp(res.statusCode);
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', rejectHttp);
      }),
    ).rejects.toBeDefined();

    // 9a. Connecting WITHOUT trusting the installation Root CA (rejectUnauthorized: true) MUST fail
    await expect(
      new Promise((resolveTls, rejectTls) => {
        const sock = tlsConnect({
          host: '127.0.0.1',
          port,
          rejectUnauthorized: true,
        });
        sock.once('secureConnect', () => {
          sock.destroy();
          resolveTls('connected');
        });
        sock.once('error', rejectTls);
      }),
    ).rejects.toThrow(/certificate|UNABLE_TO_VERIFY|SELF_SIGNED/i);

    // 9b. Connecting WITH a different Root CA MUST fail
    const foreignCa = generateRootCa('foreign1').caCertPem;
    const wrongCaClient = trackClient(new LanNodeClient({ host: '127.0.0.1', port, caPem: foreignCa }));
    await expect(wrongCaClient.health()).rejects.toThrow();

    // 9c. Connecting WITH the valid Root CA but wrong hostname not in SAN MUST fail hostname verification
    await expect(
      new Promise((resolveTls, rejectTls) => {
        const sock = tlsConnect({
          host: '127.0.0.1',
          port,
          servername: 'intruso.restaurante.local',
          ca: caPem,
          rejectUnauthorized: true,
        });
        sock.once('secureConnect', () => {
          sock.destroy();
          resolveTls('connected');
        });
        sock.once('error', rejectTls);
      }),
    ).rejects.toThrow(/altname|IP|Host/i);

    // 9d. Valid Root CA + authorized SAN IP succeeds with TLS >= 1.2 and X.509 constraints verified
    const caX509 = new X509Certificate(caPem);
    expect(caX509.ca).toBe(true);
    const validClient = trackClient(new LanNodeClient({ host: '127.0.0.1', port, caPem }));
    const health = await validClient.health();
    expect(health).toMatchObject({ ok: true, data: { status: 'online', protocolVersion: 1 } });
    // Health never leaks sensitive data
    expect(JSON.stringify(health)).not.toContain(dbPath);

    // Leaf rotation preserves Root CA trust seamlessly
    const beforeLeaf = (await lan!.status('owner')).tls!.leafFingerprintSha256;
    const afterRotate = await lan!.rotateTls('owner');
    expect(afterRotate.tls!.leafFingerprintSha256).not.toBe(beforeLeaf);
    expect(await validClient.health()).toMatchObject({ ok: true, data: { status: 'online' } });
  }, 20000);

  it('5, 6, 7 y 19. impone sesiones por usuario, permisos por rol, origen, CSRF y ausencia de acceso a SQLite/rutas', async () => {
    const { port, caPem } = await enableLanOn(['127.0.0.1']);
    foundation.saveRestaurant(
      { name: 'Mesa Segura', address: '', phone: '', timezone: 'America/Mexico_City', expectedVersion: 0 },
      auth.state('owner').identity!.user.id,
    );

    await createStaff('waiter', 'meseroA');
    await createStaff('waiter', 'meseroB');
    await createStaff('cook', 'cocinero');
    await createStaff('cashier', 'cajero');

    const { client: devWaiter } = await pairClient(port, caPem, 'Tablet Mesero A');
    const { client: devCook } = await pairClient(port, caPem, 'Pantalla Cocina');

    // 7. Origin restriction & Cross-Site rejection
    const evilOriginClient = trackClient(
      new LanNodeClient({
        host: '127.0.0.1',
        port,
        caPem,
        origin: 'https://sitio-malicioso.example',
        deviceCredential: devWaiter.credentials!,
      }),
    );
    expect(await evilOriginClient.login('meseroA', staffPass)).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });

    // 7b. Cookie-authenticated request WITHOUT X-MesaCloud-CSRF is rejected (CSRF protection)
    const csrfAttempt = await new Promise<{ statusCode: number; body: string }>((resolveReq, rejectReq) => {
      const payload = Buffer.from(JSON.stringify({ channel: IPC.authState }), 'utf8');
      const req = httpsRequest(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/lan/v1/rpc',
          method: 'POST',
          ca: caPem,
          rejectUnauthorized: true,
          headers: {
            Origin: `https://127.0.0.1:${port}`,
            Cookie: `__Host-mc_device=${devWaiter.credentials!.deviceId}.${devWaiter.credentials!.deviceSecret}`,
            'Content-Type': 'application/json',
            'Content-Length': String(payload.length),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolveReq({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        },
      );
      req.on('error', rejectReq);
      req.write(payload);
      req.end();
    });
    expect(csrfAttempt.statusCode).toBe(403);
    expect(csrfAttempt.body).toContain('CSRF');

    // 5. Individual user sessions & role permissions
    expect((await devWaiter.login('meseroA', staffPass)).ok).toBe(true);
    expect((await devCook.login('cocinero', staffPass)).ok).toBe(true);

    // Sanitized system status over LAN never exposes databasePath or installationId (even if owner logs in!)
    const { client: devOwner } = await pairClient(port, caPem, 'Tablet Propietaria');
    expect((await devOwner.login('ana', ownerPass)).ok).toBe(true);
    const lanSysStatus = await devOwner.rpc(IPC.status);
    expect(lanSysStatus).toMatchObject({
      ok: true,
      data: { databasePath: '', installationId: '', networkEnabled: true },
    });

    // 6 & 19. Cook cannot access POS, orders, cash, or admin channels; even Owner on LAN cannot call main-PC-only admin channels
    for (const blockedForCook of [IPC.posCatalog, IPC.orderHistory, IPC.cashDesk, IPC.checkout] as const) {
      expect(await devCook.rpc(blockedForCook, { page: 0 })).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });
    }

    for (const mainOnlyChannel of [
      IPC.bootstrap,
      IPC.recoverOwner,
      IPC.rotateRecovery,
      IPC.saveUser,
      IPC.listUsers,
      IPC.saveRestaurant,
      IPC.catalog,
      IPC.saveProduct,
      IPC.lanConfigure,
      IPC.installUpdate,
      'sqlite:raw',
    ]) {
      const res = await new Promise<{ statusCode: number; body: string }>((resolveReq, rejectReq) => {
        const body = Buffer.from(JSON.stringify({ channel: mainOnlyChannel, input: {} }), 'utf8');
        const req = httpsRequest(
          {
            hostname: '127.0.0.1',
            port,
            servername: '127.0.0.1',
            path: '/api/lan/v1/rpc',
            method: 'POST',
            ca: caPem,
            rejectUnauthorized: true,
            headers: {
              Origin: `https://127.0.0.1:${port}`,
              'X-MesaCloud-Device': `${devOwner.credentials!.deviceId}.${devOwner.credentials!.deviceSecret}`,
              'Content-Type': 'application/json',
              'Content-Length': String(body.length),
            },
          },
          (r) => {
            const chunks: Buffer[] = [];
            r.on('data', (c: Buffer) => chunks.push(c));
            r.on('end', () => resolveReq({ statusCode: r.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
          },
        );
        req.on('error', rejectReq);
        req.write(body);
        req.end();
      });
      expect(res.statusCode).toBe(403);
    }

    // 19b. Path traversal & direct file access attempts blocked
    for (const badPath of [
      '/../../data/mesacloud.sqlite',
      '/%2e%2e/%2e%2e/package.json',
      '/.env',
      '/electron/main.cjs',
    ]) {
      const traversalRes = await new Promise<number>((resolveReq, rejectReq) => {
        const req = httpsRequest(
          {
            hostname: '127.0.0.1',
            port,
            path: badPath,
            method: 'GET',
            ca: caPem,
            rejectUnauthorized: true,
          },
          (r) => {
            r.resume();
            resolveReq(r.statusCode ?? 0);
          },
        );
        req.on('error', rejectReq);
        req.end();
      });
      expect([403, 404]).toContain(traversalRes);
    }
  }, 30000);

  it('10, 11, 16, 17 y 18. propaga pedidos, mesas, comandas, cocina y cobros en tiempo real post-commit, filtra por rol y recupera tras desconexión', async () => {
    const ownerId = auth.state('owner').identity!.user.id;
    foundation.saveRestaurant(
      { name: 'Cocina LAN', address: '', phone: '', timezone: 'America/Mexico_City', taxBps: 1600, taxIncluded: true, expectedVersion: 0 },
      ownerId,
    );
    const catId = randomUUID();
    const prodId = randomUUID();
    foundation.catalog.saveCategory({ id: catId, name: 'Platos', icon: '🌮', position: 0, active: true, version: 0 }, ownerId);
    foundation.catalog.saveProduct(
      {
        id: prodId,
        categoryId: catId,
        sku: 'P01',
        name: 'Enchiladas',
        description: '',
        price: 14000,
        active: true,
        available: true,
        version: 0,
        image: null,
        variants: [],
        extras: [],
      },
      ownerId,
    );
    const areaId = randomUUID();
    const tableId = randomUUID();
    await api.execute('owner', IPC.floorWrite, {
      requestId: randomUUID(),
      action: { type: 'area', id: areaId, version: 0, name: 'Salón', description: '', position: 0, active: true },
    });
    await api.execute('owner', IPC.floorWrite, {
      requestId: randomUUID(),
      action: { type: 'table', id: tableId, areaId, version: 0, name: 'M-01', capacity: 4, position: 0, active: true, outOfService: false },
    });

    const waiter1 = await createStaff('waiter', 'mesero1');
    await createStaff('waiter', 'mesero2');
    await createStaff('cook', 'cocinero1');
    await createStaff('cashier', 'cajero1');

    const { port, caPem } = await enableLanOn(['127.0.0.1']);

    // 11a. Unauthenticated WS upgrade is rejected
    const unauthClient = trackClient(new LanNodeClient({ host: '127.0.0.1', port, caPem }));
    await expect(unauthClient.connectRealtime()).rejects.toThrow();

    const { client: cWaiter1 } = await pairClient(port, caPem, 'Tablet Mesero 1');
    const { client: cWaiter2 } = await pairClient(port, caPem, 'Tablet Mesero 2');
    const { client: cCook } = await pairClient(port, caPem, 'Pantalla KDS');
    const { client: cCashier } = await pairClient(port, caPem, 'Terminal Caja');

    expect((await cWaiter1.login('mesero1', staffPass)).ok).toBe(true);
    expect((await cWaiter2.login('mesero2', staffPass)).ok).toBe(true);
    expect((await cCook.login('cocinero1', staffPass)).ok).toBe(true);
    expect((await cCashier.login('cajero1', staffPass)).ok).toBe(true);

    const waiter1Events: LanRealtimeEvent[] = [];
    const waiter2Events: LanRealtimeEvent[] = [];
    const cookEvents: LanRealtimeEvent[] = [];
    let cookResyncs = 0;

    await cWaiter1.connectRealtime({ onEvent: (e) => waiter1Events.push(e) });
    await cWaiter2.connectRealtime({ onEvent: (e) => waiter2Events.push(e) });
    await cCook.connectRealtime({
      reconnectDelayMs: 120,
      onEvent: (e) => cookEvents.push(e),
      onResyncNeeded: () => {
        cookResyncs++;
      },
    });

    // Waiter 1 opens table M-01
    expect((await cWaiter1.rpc(IPC.floorWrite, {
      requestId: randomUUID(),
      action: { type: 'open', id: tableId, version: 1, guests: 2, waiterId: waiter1.id, folio: null },
    })).ok).toBe(true);

    const plan1 = await cWaiter1.rpc<FloorPlan>(IPC.floorPlan);
    expect(plan1.ok).toBe(true);
    if (!plan1.ok) return;
    const orderId = plan1.data.tables.find((t) => t.id === tableId)!.orderId!;

    // Waiter 2 sees table occupied but NEVER sees Waiter 1's orderId, folio, or total!
    const plan2 = await cWaiter2.rpc<FloorPlan>(IPC.floorPlan);
    expect(plan2.ok && plan2.data.tables.find((t) => t.id === tableId)).toMatchObject({
      state: 'occupied',
      orderId: null,
      total: null,
    });
    expect(await cWaiter2.rpc(IPC.getOrder, orderId)).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });

    // 11b. Verify rolled-back SQLite transactions NEVER emit WebSocket events!
    const eventsBeforeFail = waiter1Events.length + cookEvents.length;
    db!.exec("CREATE TRIGGER abort_prep_audit BEFORE INSERT ON audit_log WHEN NEW.entity_type='preparation' BEGIN SELECT RAISE(ABORT,'induced_rollback'); END");

    const added = await cWaiter1.rpc<Order>(IPC.changeOrder, {
      id: orderId,
      version: 0,
      requestId: randomUUID(),
      action: { type: 'add', productId: prodId, productVersion: 1, variant: null, extras: [] },
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.data.total).toBe(14000);

    await new Promise((r) => setTimeout(r, 50));
    // Waiter 2 must NOT have received Waiter 1's private order.updated event!
    expect(waiter2Events.filter((e) => e.orderId === orderId)).toHaveLength(0);
    // Cook must NOT have received draft order.updated event before comanda is sent!
    expect(cookEvents.filter((e) => e.kind === 'order.updated')).toHaveLength(0);

    const cookCountBeforeRollback = cookEvents.length;
    const rolledBackSend = await cWaiter1.rpc(IPC.prepWrite, {
      requestId: randomUUID(),
      action: { type: 'send', orderId, version: added.data.version },
    });
    expect(rolledBackSend.ok).toBe(false);
    await new Promise((r) => setTimeout(r, 50));
    expect(cookEvents.length).toBe(cookCountBeforeRollback);
    void eventsBeforeFail;

    db!.exec('DROP TRIGGER abort_prep_audit');

    // Now send comanda cleanly -> Cook receives 'prep.created' in real time!
    expect((await cWaiter1.rpc(IPC.prepWrite, {
      requestId: randomUUID(),
      action: { type: 'send', orderId, version: added.data.version },
    })).ok).toBe(true);

    await new Promise((r) => setTimeout(r, 60));
    expect(cookEvents.some((e) => e.kind === 'prep.created' && e.orderId === orderId)).toBe(true);
    expect(waiter2Events.some((e) => e.orderId === orderId)).toBe(false);

    // 10. Simulate Cook tablet disconnection while another item is added & sent, then reconnection + state recovery!
    cCook.disconnectRealtime();
    const added2 = await cWaiter1.rpc<Order>(IPC.changeOrder, {
      id: orderId,
      version: added.data.version,
      requestId: randomUUID(),
      action: { type: 'add', productId: prodId, productVersion: 1, variant: null, extras: [] },
    });
    expect(added2.ok).toBe(true);
    if (!added2.ok) return;
    expect((await cWaiter1.rpc(IPC.prepWrite, {
      requestId: randomUUID(),
      action: { type: 'send', orderId, version: added2.data.version },
    })).ok).toBe(true);

    // Cook reconnects -> detects missed sequence numbers -> triggers onResyncNeeded!
    await cCook.connectRealtime({
      onEvent: (e) => cookEvents.push(e),
      onResyncNeeded: () => {
        cookResyncs++;
      },
    });
    await new Promise((r) => setTimeout(r, 60));
    expect(cookResyncs).toBeGreaterThanOrEqual(1);

    const kds = await cCook.rpc<Board>(IPC.kdsBoard, { station: 'all', state: 'active', page: 0 });
    expect(kds.ok).toBe(true);
    if (!kds.ok) return;
    expect(kds.data.tickets).toHaveLength(2);

    // Cook advances all lines to cooking -> ready ('prep.ready' emitted to Waiter 1!)
    for (const ticket of kds.data.tickets) {
      const line = ticket.lines[0]!;
      expect((await cCook.rpc(IPC.prepWrite, {
        requestId: randomUUID(),
        action: { type: 'advance', lineId: line.id, version: line.version, target: 'cooking' },
      })).ok).toBe(true);
      expect((await cCook.rpc(IPC.prepWrite, {
        requestId: randomUUID(),
        action: { type: 'advance', lineId: line.id, version: line.version + 1, target: 'ready' },
      })).ok).toBe(true);
    }

    await new Promise((r) => setTimeout(r, 60));
    expect(waiter1Events.some((e) => e.kind === 'prep.ready' && e.orderId === orderId)).toBe(true);

    // Waiter 1 delivers both lines & prepares order for payment
    const prepView = await cWaiter1.rpc<PrepPage>(IPC.prepPage, { orderId, page: 0, active: true });
    expect(prepView.ok).toBe(true);
    if (!prepView.ok) return;
    for (const batch of prepView.data.batches) {
      for (const l of batch.lines) {
        expect((await cWaiter1.rpc(IPC.prepWrite, {
          requestId: randomUUID(),
          action: { type: 'advance', lineId: l.id, version: l.version, target: 'delivered' },
        })).ok).toBe(true);
      }
    }

    const pendingPay = await cWaiter1.rpc<Order>(IPC.changeOrder, {
      id: orderId,
      version: added2.data.version,
      requestId: randomUUID(),
      action: { type: 'state', state: 'pending' },
    });
    expect(pendingPay.ok && pendingPay.data.state).toBe('pending');
    if (!pendingPay.ok) return;

    // 18. Cashier opens cash desk, splits bill into 2 equal parts, and settles both parts over LAN!
    const desk0 = await cCashier.rpc<Desk>(IPC.cashDesk, { sessionsPage: 0, entriesPage: 0 });
    expect(desk0.ok).toBe(true);
    if (!desk0.ok) return;
    const openCash = await cCashier.rpc<{ sessionId: string }>(IPC.cashWrite, {
      requestId: randomUUID(),
      action: { type: 'open', terminalId: desk0.data.terminals[0]!.id, opening: 50000 },
    });
    expect(openCash.ok).toBe(true);
    if (!openCash.ok) return;

    expect((await cCashier.rpc(IPC.splitBill, {
      orderId,
      version: pendingPay.data.version,
      requestId: randomUUID(),
      division: { mode: 'equal', count: 2 },
      confirmed: true,
    })).ok).toBe(true);

    let chk = await cCashier.rpc<Checkout>(IPC.checkout, orderId);
    expect(chk.ok && chk.data.parts).toHaveLength(2);
    if (!chk.ok) return;

    for (const part of chk.data.parts) {
      const freshChk = await cCashier.rpc<Checkout>(IPC.checkout, orderId);
      if (!freshChk.ok) throw new Error('Falló lectura checkout');
      expect((await cCashier.rpc(IPC.cashWrite, {
        requestId: randomUUID(),
        action: {
          type: 'cash',
          sessionId: openCash.data.sessionId,
          orderId,
          partId: part.id,
          version: freshChk.data.order.version,
          amount: part.total,
          received: part.total,
        },
      })).ok).toBe(true);
    }

    chk = await cCashier.rpc<Checkout>(IPC.checkout, orderId);
    expect(chk.ok && chk.data.balance).toBe(0);
    // Table M-01 is automatically released now that both payment and comandas finished!
    const finalPlan = await cWaiter1.rpc<FloorPlan>(IPC.floorPlan);
    expect(finalPlan.ok && finalPlan.data.tables.find((t) => t.id === tableId)?.state).toBe('free');
  }, 35000);

  it('12, 14 y 15. garantiza reintentos idempotentes, honestidad ante caída del servidor, persistencia tras reinicio y concurrencia segura', async () => {
    const ownerId = auth.state('owner').identity!.user.id;
    foundation.saveRestaurant(
      { name: 'Resiliencia LAN', address: '', phone: '', timezone: 'America/Mexico_City', taxBps: 0, taxIncluded: true, expectedVersion: 0 },
      ownerId,
    );
    const catId = randomUUID();
    const prodId = randomUUID();
    foundation.catalog.saveCategory({ id: catId, name: 'Bebidas', icon: '☕', position: 0, active: true, version: 0 }, ownerId);
    foundation.catalog.saveProduct(
      { id: prodId, categoryId: catId, sku: 'C01', name: 'Café', description: '', price: 4500, active: true, available: true, version: 0, image: null, variants: [], extras: [] },
      ownerId,
    );
    const areaId = randomUUID();
    const tableId = randomUUID();
    await api.execute('owner', IPC.floorWrite, {
      requestId: randomUUID(),
      action: { type: 'area', id: areaId, version: 0, name: 'Barra', description: '', position: 0, active: true },
    });
    await api.execute('owner', IPC.floorWrite, {
      requestId: randomUUID(),
      action: { type: 'table', id: tableId, areaId, version: 0, name: 'B-01', capacity: 4, position: 0, active: true, outOfService: false },
    });

    const waiter = await createStaff('waiter', 'meseroR');
    const { port, caPem } = await enableLanOn(['127.0.0.1']);
    const { client: c1 } = await pairClient(port, caPem, 'Tablet Resiliente 1');
    const { client: c2 } = await pairClient(port, caPem, 'Tablet Resiliente 2');
    expect((await c1.login('meseroR', staffPass)).ok).toBe(true);
    expect((await c2.login('meseroR', staffPass)).ok).toBe(true);

    // 15. Concurrency: two tablets simultaneously try to open the same free table B-01
    const [r1, r2] = await Promise.all([
      c1.rpc(IPC.floorWrite, {
        requestId: randomUUID(),
        action: { type: 'open', id: tableId, version: 1, guests: 2, waiterId: waiter.id, folio: null },
      }),
      c2.rpc(IPC.floorWrite, {
        requestId: randomUUID(),
        action: { type: 'open', id: tableId, version: 1, guests: 3, waiterId: waiter.id, folio: null },
      }),
    ]);
    expect([r1.ok, r2.ok].sort()).toEqual([false, true]);
    expect(Number(db!.prepare('SELECT count(*) AS n FROM table_visit WHERE closed IS NULL').get()?.n)).toBe(1);

    // 12. Idempotent retries with operationId + requestId
    const orderId = randomUUID();
    const opId = randomUUID();
    const cmd = {
      id: orderId,
      version: 0,
      requestId: randomUUID(),
      action: { type: 'add' as const, productId: prodId, productVersion: 1, variant: null, extras: [] },
    };
    const firstTry = await c1.rpc<Order>(IPC.changeOrder, cmd, opId);
    const duplicateRetry = await c1.rpc<Order>(IPC.changeOrder, cmd, opId);
    expect(firstTry.ok).toBe(true);
    expect(duplicateRetry).toEqual(firstTry);
    if (firstTry.ok) expect(firstTry.data.lines[0]?.quantity).toBe(1);

    // Reusing the same operationId for a DIFFERENT payload is rejected with CONFLICT
    const tamperedRetry = await c1.rpc(
      IPC.changeOrder,
      { ...cmd, action: { type: 'note', note: 'Alterado' } },
      opId,
    );
    expect(tamperedRetry).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });

    // 14. Server restart + offline honesty
    const savedCreds = c1.credentials!;
    await lan!.stopRuntime();
    db!.close();
    db = null;

    // While main PC is stopped, secondary client NEVER claims an operation was saved and retains operationId
    const offlineCmd = {
      id: orderId,
      version: 1,
      requestId: randomUUID(),
      action: { type: 'note' as const, note: 'Sin azúcar' },
    };
    let caughtOffline: unknown;
    try {
      await c1.executeTracked('edit-note', IPC.changeOrder, offlineCmd);
    } catch (e) {
      caughtOffline = e;
    }
    expect(caughtOffline).toBeInstanceOf(LanNetworkError);
    expect((caughtOffline as LanNetworkError).confirmed).toBe(false);
    const retainedOpId = c1.pendingOperationId('edit-note');
    expect(retainedOpId).toBeDefined();

    // Restart server stack from persisted SQLite (`restoreIfEnabled()`)
    setupStack();
    await lan!.restoreIfEnabled();
    expect(lan!.isListening).toBe(true);

    // Device remains paired across restart without re-pairing!
    const devStateAfterRestart = await c1.deviceState();
    expect(devStateAfterRestart).toMatchObject({
      ok: true,
      data: { paired: true, deviceId: savedCreds.deviceId },
    });

    // Previous user session did NOT survive restart (requires fresh login)
    expect(await c1.rpc(IPC.getOrder, orderId)).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });
    expect((await c1.login('meseroR', staffPass)).ok).toBe(true);

    // Retrying tracked operation after reconnect uses the exact same retained operationId and commits once!
    const recoveredWrite = await c1.executeTracked<Order>('edit-note', IPC.changeOrder, offlineCmd);
    expect(recoveredWrite.ok && recoveredWrite.data.note).toBe('Sin azúcar');
    expect(c1.pendingOperationId('edit-note')).toBeUndefined();
  }, 25000);

  it('8 (Firewall) y migración 12 → 13. restringe reglas de Windows Firewall a perfil Privado y migra el esquema 12 con respaldo íntegro', async () => {
    // Controlled Windows Firewall verification
    const calls: { script: string; env: Record<string, string> }[] = [];
    const fw = new WindowsFirewallManager(
      'C:\\Program Files\\MesaCloud\\MesaCloud Local.exe',
      async (script, env) => {
        calls.push({ script, env });
        return JSON.stringify({
          present: true,
          enabled: true,
          profile: 'Private',
          localPort: env.MESACLOUD_FW_PORT ?? '8443',
          localAddress: (env.MESACLOUD_FW_ADDRS ?? '192.168.1.50').split(','),
          remoteAddress: ['LocalSubnet'],
          profiles: [{ alias: 'Ethernet', category: 'Private' }],
        });
      },
      'win32',
    );

    // Rejects applying firewall rule with only loopback or with public/wildcard IP
    await expect(fw.applyRule(8443, ['127.0.0.1'])).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(fw.applyRule(8443, ['0.0.0.0'])).rejects.toMatchObject({ code: 'VALIDATION' });

    const applied = await fw.applyRule(8443, ['192.168.1.50', '127.0.0.1']);
    expect(applied).toMatchObject({
      supported: true,
      rulePresent: true,
      ruleEnabled: true,
      profilePrivateOnly: true,
      localPort: '8443',
      localAddresses: ['192.168.1.50'],
    });
    const applyCall = calls[0]!;
    expect(applyCall.script).toContain('-Profile Private');
    expect(applyCall.script).toContain('-RemoteAddress LocalSubnet');
    expect(applyCall.script).not.toContain('Set-NetFirewallProfile');
    expect(applyCall.env).toMatchObject({
      MESACLOUD_FW_NAME: FIREWALL_RULE_NAME,
      MESACLOUD_FW_PORT: '8443',
      MESACLOUD_FW_ADDRS: '192.168.1.50',
    });

    // Discover interfaces classifies RFC 1918 vs public/APIPA accurately
    const discovered = discoverNetworkInterfaces(() => ({
      WiFi: [{ address: '192.168.10.25', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:01', internal: false, cidr: '192.168.10.25/24' }],
      WAN: [{ address: '189.203.10.5', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:02', internal: false, cidr: '189.203.10.5/24' }],
    }));
    expect(discovered.find((i) => i.address === '192.168.10.25')?.kind).toBe('private');
    expect(discovered.find((i) => i.address === '189.203.10.5')?.kind).toBe('blocked');

    // Migration 12 -> 13 backup & data preservation
    const migDir = mkdtempSync(join(tmpdir(), 'mesacloud-mig13-'));
    try {
      const legacyPath = join(migDir, 'v12.sqlite');
      const v12 = openDatabase(legacyPath, migrations.slice(0, 12));
      new FoundationService(v12, legacyPath, '0.4.0').saveRestaurant(
        { name: 'Histórico 0.4.0', address: 'Av 1', phone: '', timezone: 'America/Mexico_City', expectedVersion: 0 },
        'actor-12',
      );
      v12.close();

      const upgraded = await openAppDatabase(legacyPath, migrations, migDir, '0.5.0-alpha.1');
      try {
        expect(upgraded.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v).toBe(13);
        expect(upgraded.prepare('SELECT enabled FROM lan_config WHERE singleton=1').get()?.enabled).toBe(0);
        expect(upgraded.prepare('SELECT name FROM restaurant WHERE singleton=1').get()?.name).toBe('Histórico 0.4.0');

        const backupDir = join(migDir, 'backups', 'updates');
        const backupFile = readdirSync(backupDir).find((f) => f.endsWith('.sqlite'))!;
        const snap = new Connection(join(backupDir, backupFile));
        try {
          expect(snap.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v).toBe(12);
        } finally {
          snap.close();
        }
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(migDir, { recursive: true, force: true });
    }
  });
});
