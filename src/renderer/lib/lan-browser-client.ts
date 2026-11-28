import { IPC, type DesktopApi, type ErrorCode, type Result } from '../../shared/contracts';
import {
  LAN_ALLOWED_CHANNELS,
  LAN_IDEMPOTENT_CHANNELS,
  type LanAllowedChannel,
  type LanDeviceStateResponse,
  type LanWireMessage,
} from '../../shared/lan';

export type SecondaryPairingPhase = 'checking' | 'unpaired' | 'pending_approval' | 'paired';
export type SecondaryConnectionPhase = 'online' | 'reconnecting' | 'offline';

export interface SecondaryClientSnapshot {
  pairingPhase: SecondaryPairingPhase;
  connectionPhase: SecondaryConnectionPhase;
  deviceName: string | null;
  verificationCode: string | null;
  lastError: string;
}

class BrowserLanController {
  private snapshot: SecondaryClientSnapshot = {
    pairingPhase: 'checking',
    connectionPhase: 'online',
    deviceName: null,
    verificationCode: null,
    lastError: '',
  };
  private csrfToken = '';
  private pendingEnrollment: { deviceId: string; enrollmentToken: string } | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private ws: WebSocket | null = null;
  private wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wsAttempt = 0;
  private wsWanted = false;
  private lastBootId: string | null = null;
  private lastSeq = 0;
  private readonly changeListeners = new Set<() => void>();
  private readonly statusListeners = new Set<() => void>();
  private readonly pendingOperations = new Map<string, string>();

  getState(): SecondaryClientSnapshot {
    return this.snapshot;
  }

  subscribeStatus(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  subscribeKitchenChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private emitStatus(patch: Partial<SecondaryClientSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.statusListeners) listener();
  }

  private emitDataInvalidation(): void {
    for (const listener of this.changeListeners) listener();
  }

  async refreshDeviceState(): Promise<void> {
    try {
      const response = await fetch('/api/lan/v1/device/state', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      const json = (await response.json()) as Result<LanDeviceStateResponse>;
      if (!json.ok) {
        this.emitStatus({ pairingPhase: 'unpaired', lastError: json.error.message });
        return;
      }
      this.csrfToken = json.data.csrfToken;
      if (this.lastBootId && this.lastBootId !== json.data.serverBootId) {
        this.lastBootId = json.data.serverBootId;
        window.dispatchEvent(new Event('mesacloud-session'));
        this.emitDataInvalidation();
      } else {
        this.lastBootId = json.data.serverBootId;
      }

      if (json.data.paired) {
        this.stopEnrollmentPolling();
        this.emitStatus({
          pairingPhase: 'paired',
          connectionPhase: 'online',
          deviceName: json.data.deviceName,
          verificationCode: null,
          lastError: '',
        });
      } else if (this.pendingEnrollment) {
        this.emitStatus({ pairingPhase: 'pending_approval', connectionPhase: 'online' });
      } else {
        this.stopRealtime();
        this.emitStatus({
          pairingPhase: 'unpaired',
          connectionPhase: 'online',
          deviceName: null,
          verificationCode: null,
        });
      }
    } catch {
      this.emitStatus({
        connectionPhase: 'offline',
        lastError: 'Sin conexión con el equipo principal. Comprueba que esté encendido y en la misma red local.',
      });
      this.ensureOfflineRecoveryTimer();
    }
  }

  async submitPairing(deviceName: string, code: string): Promise<void> {
    if (!this.csrfToken) await this.refreshDeviceState();
    const response = await fetch('/api/lan/v1/pair/request', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-MesaCloud-CSRF': this.csrfToken,
      },
      body: JSON.stringify({ deviceName, code }),
    });
    const json = (await response.json()) as Result<{
      deviceId: string;
      enrollmentToken: string;
      verificationCode: string;
      status: 'pending';
    }>;
    if (!json.ok) {
      throw new Error(json.error.message);
    }
    this.pendingEnrollment = {
      deviceId: json.data.deviceId,
      enrollmentToken: json.data.enrollmentToken,
    };
    this.emitStatus({
      pairingPhase: 'pending_approval',
      connectionPhase: 'online',
      deviceName,
      verificationCode: json.data.verificationCode,
      lastError: '',
    });
    this.startEnrollmentPolling();
  }

  cancelPendingEnrollment(): void {
    this.stopEnrollmentPolling();
    this.pendingEnrollment = null;
    this.emitStatus({ pairingPhase: 'unpaired', verificationCode: null, lastError: '' });
  }

  private startEnrollmentPolling(): void {
    this.stopEnrollmentPolling();
    const check = async () => {
      if (!this.pendingEnrollment) return;
      try {
        const res = await fetch('/api/lan/v1/pair/claim', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-MesaCloud-CSRF': this.csrfToken,
          },
          body: JSON.stringify(this.pendingEnrollment),
        });
        const json = (await res.json()) as Result<
          | { status: 'pending'; verificationCode: string }
          | { status: 'active'; deviceId: string; deviceSecret: string; deviceName: string; csrfToken: string }
        >;
        if (!json.ok) {
          this.stopEnrollmentPolling();
          this.pendingEnrollment = null;
          this.emitStatus({ pairingPhase: 'unpaired', verificationCode: null, lastError: json.error.message });
          return;
        }
        if (json.data.status === 'active') {
          this.csrfToken = json.data.csrfToken;
          this.pendingEnrollment = null;
          this.stopEnrollmentPolling();
          this.emitStatus({
            pairingPhase: 'paired',
            connectionPhase: 'online',
            deviceName: json.data.deviceName,
            verificationCode: null,
            lastError: '',
          });
          window.dispatchEvent(new Event('mesacloud-session'));
        }
      } catch {
        this.emitStatus({ connectionPhase: 'reconnecting' });
      }
    };
    void check();
    this.pollTimer = setInterval(() => void check(), 1500);
  }

  private stopEnrollmentPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private ensureOfflineRecoveryTimer(): void {
    if (this.healthTimer) return;
    this.healthTimer = setInterval(async () => {
      try {
        const res = await fetch('/api/lan/v1/health', { cache: 'no-store' });
        if (res.ok) {
          if (this.healthTimer) {
            clearInterval(this.healthTimer);
            this.healthTimer = null;
          }
          await this.refreshDeviceState();
          if (this.wsWanted) this.openWebSocket();
          this.emitDataInvalidation();
        }
      } catch {
        // Still offline; keep waiting for router or main PC.
      }
    }, 2500);
  }

  private startRealtime(): void {
    this.wsWanted = true;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this.openWebSocket();
  }

  private stopRealtime(): void {
    this.wsWanted = false;
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000);
      } catch {
        // Ignore close error.
      }
      this.ws = null;
    }
  }

  private openWebSocket(): void {
    if (!this.wsWanted) return;
    try {
      const socket = new WebSocket(`wss://${window.location.host}/api/lan/v1/ws`);
      this.ws = socket;

      socket.onopen = () => {
        this.wsAttempt = 0;
        this.emitStatus({ connectionPhase: 'online', lastError: '' });
      };

      socket.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as LanWireMessage;
          if (msg.type === 'hello') {
            const changedBoot = this.lastBootId !== null && this.lastBootId !== msg.serverBootId;
            const missed = this.lastBootId !== null && msg.seq > this.lastSeq;
            this.lastBootId = msg.serverBootId;
            this.lastSeq = msg.seq;
            if (changedBoot || missed) {
              this.emitDataInvalidation();
            }
          } else if (msg.type === 'event') {
            this.lastBootId = msg.serverBootId;
            this.lastSeq = msg.event.seq;
            this.emitDataInvalidation();
          } else if (msg.type === 'session.revoked') {
            this.stopRealtime();
            void this.refreshDeviceState();
            window.dispatchEvent(new Event('mesacloud-session'));
          }
        } catch {
          // Ignore malformed WS message.
        }
      };

      socket.onclose = (ev) => {
        if (this.ws === socket) this.ws = null;
        if (ev.code === 4003) {
          this.stopRealtime();
          this.emitStatus({
            pairingPhase: 'unpaired',
            deviceName: null,
            lastError: 'El acceso de este dispositivo fue revocado en el equipo principal.',
          });
          window.dispatchEvent(new Event('mesacloud-session'));
          return;
        }
        if (ev.code === 4001) {
          this.stopRealtime();
          window.dispatchEvent(new Event('mesacloud-session'));
          return;
        }
        if (!this.wsWanted) return;
        this.emitStatus({ connectionPhase: 'reconnecting' });
        this.ensureOfflineRecoveryTimer();
        const delay = Math.min(400 * 2 ** Math.min(this.wsAttempt++, 4), 4000);
        this.wsReconnectTimer = setTimeout(() => {
          this.wsReconnectTimer = null;
          this.openWebSocket();
        }, delay);
      };
    } catch {
      this.emitStatus({ connectionPhase: 'offline' });
      this.ensureOfflineRecoveryTimer();
    }
  }

  async invoke<T>(channel: string, input?: unknown): Promise<Result<T>> {
    if (!(LAN_ALLOWED_CHANNELS as readonly string[]).includes(channel)) {
      return {
        ok: false,
        error: { code: 'FORBIDDEN', message: 'Esta operación administrativa solo está disponible en el equipo principal.' },
      };
    }
    const typedChannel = channel as LanAllowedChannel;
    if (!this.csrfToken) {
      await this.refreshDeviceState();
    }

    const isIdempotent = LAN_IDEMPOTENT_CHANNELS.includes(typedChannel);
    const opKey = isIdempotent ? `${typedChannel}:${JSON.stringify(input ?? null)}` : '';
    const operationId = isIdempotent
      ? (this.pendingOperations.get(opKey) ?? crypto.randomUUID())
      : undefined;
    if (isIdempotent && operationId) {
      this.pendingOperations.set(opKey, operationId);
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      let res: Response;
      try {
        res = await fetch('/api/lan/v1/rpc', {
          method: 'POST',
          credentials: 'same-origin',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            'X-MesaCloud-CSRF': this.csrfToken,
          },
          body: JSON.stringify({
            channel: typedChannel,
            ...(input !== undefined ? { input } : {}),
            ...(operationId ? { operationId } : {}),
          }),
        });
      } finally {
        clearTimeout(timeout);
      }

      const nextCsrf = res.headers.get('X-MesaCloud-CSRF');
      if (nextCsrf) this.csrfToken = nextCsrf;

      const parsed = (await res.json()) as Result<T>;
      this.emitStatus({ connectionPhase: 'online', lastError: '' });

      if (isIdempotent && (parsed.ok || parsed.error.code !== 'INTERNAL')) {
        this.pendingOperations.delete(opKey);
      }

      if (!parsed.ok && res.status === 401 && typedChannel !== IPC.login) {
        await this.refreshDeviceState();
      }

      if (parsed.ok && (typedChannel === IPC.authState || typedChannel === IPC.login)) {
        const authData = parsed.data as { identity?: { user?: { mustChangePassword?: boolean } } | null };
        if (authData?.identity && !authData.identity.user?.mustChangePassword) {
          this.startRealtime();
        } else {
          this.stopRealtime();
        }
      } else if (parsed.ok && typedChannel === IPC.logout) {
        this.stopRealtime();
      }

      return parsed;
    } catch {
      // Never claim an operation succeeded if the main PC did not confirm it.
      this.emitStatus({
        connectionPhase: 'offline',
        lastError: 'Se perdió la comunicación con el equipo principal.',
      });
      this.ensureOfflineRecoveryTimer();
      const errorCode: ErrorCode = 'CONFLICT';
      return {
        ok: false,
        error: {
          code: errorCode,
          message: isIdempotent
            ? 'Sin confirmación del equipo principal. No se guardó ni confirmó la operación; al recuperar la red local podrás reintentar sin duplicar registros.'
            : 'Sin conexión con el equipo principal. Comprueba que la red local esté activa.',
        },
      };
    }
  }
}

export const browserLan = new BrowserLanController();

function unsupported(): Promise<{ ok: false; error: { code: ErrorCode; message: string } }> {
  return Promise.resolve({
    ok: false,
    error: { code: 'FORBIDDEN', message: 'Operación disponible únicamente en el equipo principal.' },
  });
}

export function createBrowserDesktopApi(): DesktopApi {
  const api: DesktopApi = {
    lanStatus: () => unsupported(),
    lanConfigure: () => unsupported(),
    lanStartPairing: () => unsupported(),
    lanCancelPairing: () => unsupported(),
    lanAuthorizeDevice: () => unsupported(),
    lanRevokeDevice: () => unsupported(),
    lanRotateTls: () => unsupported(),
    lanExportCa: () => unsupported(),
    lanFirewall: () => unsupported(),
    openKitchen: () => unsupported(),
    onKitchenChange: (listener: () => void) => browserLan.subscribeKitchenChange(listener),
    kdsAlerts: (input) => browserLan.invoke(IPC.kdsAlerts, input),
    kdsBoard: (input) => browserLan.invoke(IPC.kdsBoard, input),
    kdsMappings: () => unsupported(),
    kdsConfigure: () => unsupported(),
    kdsSummary: (input) => browserLan.invoke(IPC.kdsSummary, input),
    prepPage: (input) => browserLan.invoke(IPC.prepPage, input),
    prepEvents: (input) => browserLan.invoke(IPC.prepEvents, input),
    prepWrite: (input) => browserLan.invoke(IPC.prepWrite, input),
    floorPlan: () => browserLan.invoke(IPC.floorPlan),
    floorWrite: (input) => browserLan.invoke(IPC.floorWrite, input),
    salesHistory: (input) => browserLan.invoke(IPC.salesHistory, input),
    receipt: (input) => browserLan.invoke(IPC.receipt, input),
    dashboard: () => browserLan.invoke(IPC.dashboard),
    printConfig: () => unsupported(),
    savePrintConfig: () => unsupported(),
    printReceipt: (input) => browserLan.invoke(IPC.printReceipt, input),
    cashDesk: (input) => browserLan.invoke(IPC.cashDesk, input),
    checkout: (input) => browserLan.invoke(IPC.checkout, input),
    splitBill: (input) => browserLan.invoke(IPC.splitBill, input),
    cashWrite: (input) => browserLan.invoke(IPC.cashWrite, input),
    posCatalog: (input) => browserLan.invoke(IPC.posCatalog, input),
    orderHistory: (input) => browserLan.invoke(IPC.orderHistory, input),
    getOrder: (input) => browserLan.invoke(IPC.getOrder, input),
    changeOrder: (input) => browserLan.invoke(IPC.changeOrder, input),
    catalog: () => unsupported(),
    saveCategory: () => unsupported(),
    saveProduct: () => unsupported(),
    getStatus: () => browserLan.invoke(IPC.status),
    saveRestaurant: () => unsupported(),
    authState: () => browserLan.invoke(IPC.authState),
    bootstrap: () => unsupported(),
    login: (input) => browserLan.invoke(IPC.login, input),
    logout: () => browserLan.invoke(IPC.logout),
    listUsers: () => unsupported(),
    saveUser: () => unsupported(),
    changePassword: (input) => browserLan.invoke(IPC.changePassword, input),
    recoverOwner: () => unsupported(),
    rotateRecovery: () => unsupported(),
    listAudit: () => unsupported(),
    updateStatus: () => unsupported(),
    checkUpdates: () => unsupported(),
    downloadUpdate: () => unsupported(),
    installUpdate: () => unsupported(),
    setUpdateChannel: () => unsupported(),
  };
  return Object.freeze(api);
}
