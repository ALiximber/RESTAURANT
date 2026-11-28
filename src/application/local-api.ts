import type { AuthService } from './auth-service';
import type { FoundationService } from './foundation-service';
import type { LanService } from './lan-service';
import { IPC } from '../shared/contracts';
import { AppError } from '../domain/errors';
import type { UpdateService } from './update-service';
import { installUpdateSchema, updateChannelSchema } from '../shared/updates';

/** All transports must enter here. The context is supplied by main or LanServer, never by renderer data. */
export class LocalApi {
  constructor(
    private readonly auth: AuthService,
    private readonly foundation: FoundationService,
    private readonly updates?: UpdateService,
    private readonly devices?: { list: () => Promise<string[]>; normalize: (b: Buffer) => Buffer },
    private readonly lan?: LanService,
  ) {
    this.lan?.attachApi(this);
  }

  async execute(context: string, channel: string, input?: unknown): Promise<unknown> {
    switch (channel) {
      case IPC.lanStatus:
        if (!this.lan) throw new AppError('FORBIDDEN', 'Módulo LAN no inicializado.');
        return this.lan.status(context);
      case IPC.lanConfigure:
        if (!this.lan) throw new AppError('FORBIDDEN', 'Módulo LAN no inicializado.');
        return this.lan.configure(context, input);
      case IPC.lanStartPairing:
        if (!this.lan) throw new AppError('FORBIDDEN', 'Módulo LAN no inicializado.');
        return this.lan.startPairing(context);
      case IPC.lanCancelPairing:
        if (!this.lan) throw new AppError('FORBIDDEN', 'Módulo LAN no inicializado.');
        return this.lan.cancelPairing(context);
      case IPC.lanAuthorizeDevice:
        if (!this.lan) throw new AppError('FORBIDDEN', 'Módulo LAN no inicializado.');
        return this.lan.authorizeDevice(context, input);
      case IPC.lanRevokeDevice:
        if (!this.lan) throw new AppError('FORBIDDEN', 'Módulo LAN no inicializado.');
        return this.lan.revokeDevice(context, input);
      case IPC.lanRotateTls:
        if (!this.lan) throw new AppError('FORBIDDEN', 'Módulo LAN no inicializado.');
        return this.lan.rotateTls(context);
      case IPC.lanExportCa:
        if (!this.lan) throw new AppError('FORBIDDEN', 'Módulo LAN no inicializado.');
        return this.lan.exportRootCa(context);
      case IPC.lanFirewall:
        if (!this.lan) throw new AppError('FORBIDDEN', 'Módulo LAN no inicializado.');
        return this.lan.configureFirewall(context, input);

      case IPC.kdsAlerts:
        return this.foundation.kitchen.setAlerts(input, this.auth.require(context, 'prep.cook'));
      case IPC.kdsBoard:
        return this.foundation.kitchen.board(input, this.auth.require(context, 'prep.cook', false));
      case IPC.kdsMappings:
        return this.foundation.kitchen.mappings(input, this.auth.require(context, 'restaurant.write', false));
      case IPC.kdsConfigure: {
        this.foundation.kitchen.configure(input, this.auth.require(context, 'restaurant.write'));
        this.foundation.changes.publish(undefined, 'kds.updated');
        return;
      }
      case IPC.kdsSummary:
        return this.foundation.kitchen.summary(input, this.auth.require(context, 'orders.work', false));
      case IPC.prepPage:
        return this.foundation.preparation.page(input, this.auth.require(context, 'prep.read', false));
      case IPC.prepEvents:
        return this.foundation.preparation.events(input, this.auth.require(context, 'prep.read', false));
      case IPC.prepWrite:
        return this.foundation.preparation.write(input, this.auth.require(context, 'prep.read'));
      case IPC.floorPlan:
        return this.foundation.floor.plan(this.auth.require(context, 'floor.read', false));
      case IPC.floorWrite: {
        this.foundation.floor.write(input, this.auth.require(context, 'floor.read'));
        this.foundation.changes.publish(undefined, 'floor.updated');
        return;
      }
      case IPC.salesHistory:
        return this.foundation.sales.history(input, this.auth.require(context, 'cash.work'));
      case IPC.receipt:
        return this.foundation.sales.detail(input, this.auth.require(context, 'cash.work'));
      case IPC.dashboard:
        return this.foundation.sales.dashboard(this.auth.require(context, 'cash.work', false));
      case IPC.printReceipt:
        return this.foundation.printing.enqueue(input, this.auth.require(context, 'cash.work'));
      case IPC.printConfig: {
        const config = this.foundation.printing.config(this.auth.require(context, 'restaurant.write'));
        return { ...config, printers: (await this.devices?.list()) ?? [] };
      }
      case IPC.savePrintConfig: {
        this.auth.require(context, 'restaurant.write');
        const printers = (await this.devices?.list()) ?? [];
        return this.foundation.printing.save(
          input,
          this.auth.require(context, 'restaurant.write'),
          printers,
          (b) => this.devices!.normalize(b),
        );
      }
      case IPC.cashDesk:
        return this.foundation.cash.desk(input, this.auth.require(context, 'cash.work'));
      case IPC.checkout:
        return this.foundation.cash.checkout(input, this.auth.require(context, 'cash.work'));
      case IPC.splitBill: {
        this.foundation.cash.split(input, this.auth.require(context, 'cash.work'));
        this.foundation.changes.publish(undefined, 'cash.updated');
        return;
      }
      case IPC.cashWrite: {
        const result = this.foundation.cash.execute(input, this.auth.require(context, 'cash.work'));
        this.foundation.changes.publish(undefined, 'cash.updated');
        return result;
      }
      case IPC.posCatalog:
        this.auth.require(context, 'orders.work');
        return this.foundation.catalog.list(input, true);
      case IPC.orderHistory:
        return this.foundation.orders.history(input, this.auth.require(context, 'orders.work'));
      case IPC.getOrder:
        return this.foundation.orders.read(input, this.auth.require(context, 'orders.work'));
      case IPC.changeOrder: {
        const order = this.foundation.orders.execute(input, this.auth.require(context, 'orders.work'));
        const isStateAction =
          typeof input === 'object' &&
          input !== null &&
          'action' in input &&
          typeof input.action === 'object' &&
          input.action !== null &&
          'type' in input.action &&
          input.action.type === 'state';
        const kind = order.version === 1 ? 'order.created' : isStateAction ? 'order.state_changed' : 'order.updated';
        this.foundation.changes.publish(order.id, kind);
        return order;
      }
      case IPC.catalog:
        this.auth.require(context, 'catalog.manage');
        return this.foundation.catalog.list(input);
      case IPC.saveCategory: {
        this.foundation.catalog.saveCategory(input, this.auth.require(context, 'catalog.manage').user.id);
        this.foundation.changes.publish(undefined, 'catalog.updated');
        return;
      }
      case IPC.saveProduct: {
        this.foundation.catalog.saveProduct(input, this.auth.require(context, 'catalog.manage').user.id);
        this.foundation.changes.publish(undefined, 'catalog.updated');
        return;
      }
      case IPC.authState:
        return this.auth.state(context);
      case IPC.bootstrap:
        return this.auth.bootstrap(context, input);
      case IPC.login:
        return this.auth.login(context, input);
      case IPC.logout:
        return this.auth.logout(context);
      case IPC.changePassword: {
        const next = await this.auth.changePassword(context, input);
        this.lan?.reconcileSessions();
        return next;
      }
      case IPC.listUsers:
        return this.auth.listUsers(context);
      case IPC.saveUser: {
        const saved = await this.auth.saveUser(context, input);
        this.lan?.reconcileSessions();
        return saved;
      }
      case IPC.recoverOwner: {
        await this.auth.recoverOwner(context, input);
        this.lan?.reconcileSessions();
        return;
      }
      case IPC.rotateRecovery:
        return this.auth.rotateRecovery(context, input);
      case IPC.listAudit:
        return this.auth.listAudit(context, input);
      case IPC.updateStatus:
        this.auth.require(context, 'system.read', false);
        return this.updates?.status();
      case IPC.checkUpdates:
        this.auth.require(context, 'updates.manage');
        return this.updates?.check();
      case IPC.downloadUpdate:
        this.auth.recordMaintenanceAction(context, 'updates.download_requested', {});
        return this.updates?.download();
      case IPC.setUpdateChannel: {
        const actor = this.auth.require(context, 'updates.manage');
        return this.updates?.channel(updateChannelSchema.parse(input), actor.user.id);
      }
      case IPC.installUpdate: {
        this.auth.require(context, 'updates.manage');
        const value = installUpdateSchema.parse(input);
        this.auth.recordMaintenanceAction(context, 'updates.install_authorized', { version: value.version });
        return this.updates?.install(value.version, () => {
          this.auth.require(context, 'updates.manage');
        });
      }
      case IPC.saveRestaurant: {
        const identity = this.auth.require(context, 'restaurant.write');
        return this.foundation.saveRestaurant(input, identity.user.id);
      }
      case IPC.status: {
        const identity = this.auth.require(context, 'workspace.read');
        const status = this.foundation.getStatus(this.lan?.isListening);
        return identity.permissions.includes('system.read')
          ? status
          : { ...status, databasePath: '', installationId: '' };
      }
      default:
        throw new AppError('FORBIDDEN', 'Operación no autorizada.');
    }
  }
}
