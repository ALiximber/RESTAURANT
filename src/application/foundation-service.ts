import {KitchenChanges} from './kitchen-changes';
import {Kitchen} from '../infrastructure/database/kitchen';
import { Preparation } from '../infrastructure/database/preparation';
import { Floor } from '../infrastructure/database/floor';
import { Sales } from '../infrastructure/database/sales';
import { PrintQueue } from '../infrastructure/database/print-queue';
import { CashRepository } from '../infrastructure/database/cash-repository';
import { Orders } from '../infrastructure/database/orders';
import { CatalogRepository } from '../infrastructure/database/catalog-repository';
import type { Connection } from '../infrastructure/database/connection';
import { restaurantInputSchema, type SystemStatus, type Restaurant } from '../shared/contracts';
import { RestaurantRepository } from '../infrastructure/database/restaurant-repository';

export class FoundationService {
  readonly changes=new KitchenChanges();
  readonly kitchen:Kitchen;
  readonly preparation:Preparation;
  readonly floor:Floor;
  readonly sales:Sales;
  readonly printing:PrintQueue;
  readonly cash: CashRepository;
  readonly orders: Orders;
  readonly catalog: CatalogRepository;
  private readonly restaurant: RestaurantRepository;
  constructor(private readonly db: Connection, private readonly databasePath: string, private readonly appVersion: string) {
    this.sales=new Sales(db);
    this.printing=new PrintQueue(db,this.sales);
    this.orders = new Orders(db);
    this.preparation = new Preparation(db,this.orders,(id,kind)=>this.changes.publish(id,kind??'prep.updated'));
    this.kitchen=new Kitchen(db,this.orders,()=>this.changes.publish(undefined,'kds.updated'));
    this.floor = new Floor(db,this.orders);
    this.cash = new CashRepository(db,this.orders);
    this.catalog = new CatalogRepository(db);
    this.restaurant = new RestaurantRepository(db);
  }
  getStatus(networkListening?: boolean): SystemStatus {
    if (this.db.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('Integridad de SQLite inválida.');
    const migration = this.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number };
    const installation = this.db.prepare('SELECT id FROM installation WHERE singleton = 1').get() as { id: string };
    const lanEnabled = migration.version >= 13
      ? Boolean(this.db.prepare('SELECT enabled FROM lan_config WHERE singleton = 1').get()?.enabled)
      : false;
    return {
      appVersion: this.appVersion, databasePath: this.databasePath, schemaVersion: migration.version,
      integrity: 'ok', journalMode: String(this.db.pragma('journal_mode', { simple: true })),
      installationId: installation.id, networkEnabled: networkListening ?? lanEnabled, restaurant: this.restaurant.get(),
    };
  }
  saveRestaurant(input: unknown, actorId: string): Restaurant { return this.restaurant.save(restaurantInputSchema.parse(input), actorId); }
}
