import { catalogUnitPrice } from '../../src/domain/catalog-price';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase, loadMigrations, migrate } from '../../src/infrastructure/database/database';
import type { Connection } from '../../src/infrastructure/database/connection';
import { AuthService } from '../../src/application/auth-service';
import { LocalApi } from '../../src/application/local-api';
import { FoundationService } from '../../src/application/foundation-service';
import { IPC } from '../../src/shared/contracts';
import type { Role } from '../../src/shared/auth';

const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
const password = 'Prueba-local-2026!'; const changedPassword = 'Nueva-frase-local-2026!';
const owner = { displayName: 'Ana Propietaria', username: 'ana', password };
let db: Connection; let directory: string; let auth: AuthService; let api: LocalApi; let now: number;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mesa-auth-')); db = openDatabase(join(directory, 'test.sqlite'), migrations);
  now = Date.now(); auth = new AuthService(db, () => now); api = new LocalApi(auth, new FoundationService(db, 'test', '0.2.0'));
});
afterEach(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
async function createOperational(role: Role, username = role) {
  const user = await auth.saveUser('owner', { displayName: `Persona ${role}`, username, password, role, active: true, expectedVersion: 0 });
  await auth.login(username, { username, password });
  await auth.changePassword(username, { currentPassword: password, newPassword: changedPassword });
  await auth.login(username, { username, password: changedPassword });
  return { ...user, version: user.version + 1 };
}

describe('autenticación y autorización local', () => {
  it('exige sesión en todos los endpoints protegidos y niega operaciones desconocidas', async () => {
    for (const channel of [IPC.splitBill,IPC.cashDesk,IPC.cashWrite,IPC.checkout,IPC.posCatalog,IPC.getOrder,IPC.orderHistory,IPC.changeOrder,IPC.catalog, IPC.saveCategory, IPC.saveProduct, IPC.status, IPC.saveRestaurant, IPC.listUsers, IPC.saveUser, IPC.listAudit, IPC.updateStatus, IPC.checkUpdates, IPC.downloadUpdate, IPC.installUpdate, IPC.setUpdateChannel]) {
      await expect(api.execute('anonymous', channel, {})).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    }
    await expect(api.execute('anonymous', 'db:execute', 'DROP TABLE app_user')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('crea un propietario una sola vez, con sal y sin filtrar credenciales', async () => {
    const state = await auth.bootstrap('owner', owner);
    expect(state).toMatchObject({ needsSetup: false, identity: { user: { role: 'owner', active: true, mustChangePassword: false } } });
    await expect(auth.bootstrap('other', owner)).rejects.toMatchObject({ code: 'CONFLICT' });
    const row = db.prepare('SELECT password_hash FROM app_user').get();
    expect(row?.password_hash).toMatch(/^scrypt\$131072\$8\$1\$/);
    expect(JSON.stringify(state)).not.toContain(password);
    expect(JSON.stringify(auth.listUsers('owner'))).not.toContain('password_hash');
    expect(JSON.stringify(db.prepare('SELECT * FROM sync_outbox').all())).not.toContain('scrypt$');
    expect(JSON.stringify(db.prepare('SELECT * FROM audit_log').all())).not.toContain(password);
  });
  it('conserva cuentas al reiniciar pero nunca restaura una sesión autenticada', async () => {
    await auth.bootstrap('owner', owner); db.close(); db = openDatabase(join(directory, 'test.sqlite'), migrations);
    auth = new AuthService(db); expect(auth.state('owner')).toEqual({ needsSetup: false, identity: null });
    expect((await auth.login('owner', { username: 'ANA', password })).identity?.user.username).toBe('ana');
    auth.logout('owner'); expect(auth.state('owner').identity).toBeNull();
  });
  it('limita intentos fallidos persistentemente y habilita acceso al vencer la ventana', async () => {
    await auth.bootstrap('owner', owner);
    for (let i = 0; i < 5; i++) await expect(auth.login('other', { username: 'ana', password: 'incorrecta' })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    auth = new AuthService(db, () => now);
    await expect(auth.login('other', { username: 'ana', password })).rejects.toMatchObject({ code: 'RATE_LIMIT' });
    now += 15 * 60 * 1000 + 1;
    expect((await auth.login('other', { username: 'ana', password })).identity?.user.role).toBe('owner');
  }, 15000);
  it('expira sesiones por inactividad; consultar estado no extiende el plazo', async () => {
    await auth.bootstrap('owner', owner); now += 29 * 60 * 1000;
    expect(auth.state('owner').identity).not.toBeNull(); now += 60 * 1000;
    expect(() => auth.require('owner', 'restaurant.write')).toThrow('sesión terminó');
  });
  it('obliga cambiar contraseñas temporales y revoca todas las sesiones al hacerlo', async () => {
    await auth.bootstrap('owner', owner);
    await auth.saveUser('owner', { displayName: 'Caja', username: 'caja', password, role: 'cashier', active: true, expectedVersion: 0 });
    await auth.login('a', { username: 'caja', password }); await auth.login('b', { username: 'caja', password });
    await expect(api.execute('a', IPC.status)).rejects.toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED' });
    await auth.changePassword('a', { currentPassword: password, newPassword: changedPassword });
    expect(auth.state('a').identity).toBeNull(); expect(auth.state('b').identity).toBeNull();
    await expect(auth.login('a', { username: 'caja', password })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect((await auth.login('a', { username: 'caja', password: changedPassword })).identity?.user.mustChangePassword).toBe(false);
  }, 15000);
  it.each(['cashier', 'waiter', 'cook'] as const)('niega permisos administrativos en backend al rol %s', async role => {
    await auth.bootstrap('owner', owner); await createOperational(role);
    if(role==='waiter') for(const channel of [IPC.splitBill,IPC.cashDesk,IPC.cashWrite,IPC.checkout]) await expect(api.execute(role,channel,{})).rejects.toMatchObject({code:'FORBIDDEN'});
    if(role==='cashier') expect(await api.execute(role,IPC.cashDesk,{})).toMatchObject({active:[]});
    if(role==='cook'){
      for(const channel of [IPC.splitBill,IPC.cashDesk,IPC.cashWrite,IPC.checkout,IPC.posCatalog,IPC.getOrder,IPC.orderHistory,IPC.changeOrder]) await expect(api.execute(role,channel,{})).rejects.toMatchObject({code:'FORBIDDEN'});
    }else expect(await api.execute(role,IPC.orderHistory,{page:0})).toEqual([]);
    expect(await api.execute(role, IPC.status)).toMatchObject({ databasePath: '', installationId: '' });
    for (const channel of [IPC.catalog, IPC.saveCategory, IPC.saveProduct, IPC.saveRestaurant, IPC.saveUser, IPC.listUsers, IPC.listAudit, IPC.checkUpdates, IPC.downloadUpdate, IPC.installUpdate]) await expect(api.execute(role, channel, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }, 15000);
  it('limita gerente a usuarios operativos sin elevar privilegios', async () => {
    await auth.bootstrap('owner', owner); await createOperational('manager');
    await expect(auth.saveUser('manager', { displayName: 'Ataque', username: 'attack', role: 'owner', active: true, password, expectedVersion: 0 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(auth.state('manager').identity?.permissions).toEqual(expect.arrayContaining(['cash.work','cash.supervise']));
    const first = auth.listUsers('manager').find(user => user.role === 'owner')!;
    await expect(auth.saveUser('manager', { id: first.id, username: first.username, displayName: first.displayName, role: first.role, active: true, expectedVersion: first.version })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(api.execute('manager', IPC.saveRestaurant, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await auth.saveUser('manager', { displayName: 'Cocina', username: 'cocina', role: 'cook', active: true, password, expectedVersion: 0 })).role).toBe('cook');
  }, 15000);
  it('rechaza duplicados y conflictos, revoca acceso al desactivar y preserva el último propietario', async () => {
    await auth.bootstrap('owner', owner); const user = await createOperational('cashier');
    await expect(auth.saveUser('owner', { displayName: 'Duplicado', username: 'ANA', role: 'cook', active: true, password, expectedVersion: 0 })).rejects.toMatchObject({ code: 'CONFLICT' });
    const input = { id: user.id, displayName: user.displayName, username: user.username, role: user.role, active: false, expectedVersion: user.version };
    await auth.saveUser('owner', input); expect(auth.state('cashier').identity).toBeNull();
    await expect(auth.saveUser('owner', input)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(auth.login('cashier', { username: user.username, password: changedPassword })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const first = auth.state('owner').identity!.user;
    await expect(auth.saveUser('owner', { id: first.id, displayName: first.displayName, username: first.username, role: 'owner', active: false, expectedVersion: first.version })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(() => db.prepare('UPDATE app_user SET active=0 WHERE id=?').run(first.id)).toThrow('last_active_owner');
  }, 15000);
  it('revalida la sesión después del hash y revierte creación si falla outbox', async () => {
    await auth.bootstrap('owner', owner);
    const input = { displayName: 'Nueva', username: 'nueva', role: 'cook', active: true, password, expectedVersion: 0 };
    const pending = auth.saveUser('owner', input); auth.logout('owner');
    await expect(pending).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await auth.login('owner', { username: owner.username, password });
    db.exec("CREATE TRIGGER reject_users BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT,'failure'); END");
    await expect(auth.saveUser('owner', input)).rejects.toThrow('failure');
    expect(auth.listUsers('owner')).toHaveLength(1);
  }, 15000);
  it('audita la configuración con actor y guarda extensiones reales', async () => {
    const state = await auth.bootstrap('owner', owner);
    const result = await api.execute('owner', IPC.saveRestaurant, { name: 'Restaurante real', address: '', phone: '', timezone: 'America/Mexico_City', expectedVersion: 0, taxBps: 1600, receiptFooter: 'Gracias', hours: 'Lunes a viernes', dateFormat: 'yyyy-MM-dd' });
    expect(result).toMatchObject({ taxBps: 1600, receiptFooter: 'Gracias', hours: 'Lunes a viernes', dateFormat: 'yyyy-MM-dd' });
    expect(db.prepare("SELECT actor_id FROM audit_log WHERE action='restaurant.created'").get()?.actor_id).toBe(state.identity?.user.id);
  });
});

it('permite al gerente editar el catálogo y valida SKU, versiones, filtros y auditoría', async () => {
  await auth.bootstrap('owner',owner);
  await createOperational('manager');
  const category = { id:crypto.randomUUID(),version:0,name:'Comida',position:5,icon:'🌮',active:true };
  await api.execute('manager',IPC.saveCategory,category);
  const product = { id:crypto.randomUUID(),version:0,name:'Taco',sku:'ta-1',description:'',categoryId:category.id,
    active:true,available:true,image:null,price:8500,variants:[{name:'Doble',cents:11500}],extras:[{name:'Queso',cents:1500}] };
  await api.execute('manager',IPC.saveProduct,product);
  expect(catalogUnitPrice(product,'Doble',['Queso'])).toBe(13000);
  expect(catalogUnitPrice(product,null,['Queso'])).toBe(10000);
  expect(()=>catalogUnitPrice(product,null,['Queso','Queso'])).toThrow();
  await expect(api.execute('manager',IPC.saveProduct,{...product,id:crypto.randomUUID()})).rejects.toMatchObject({code:'CONFLICT'});
  await expect(api.execute('manager',IPC.saveProduct,{...product,price:-1})).rejects.toThrow();
  await expect(api.execute('manager',IPC.saveProduct,{...product,categoryId:crypto.randomUUID(),version:1})).rejects.toMatchObject({code:'VALIDATION'});
  const filter = {category:category.id,search:'ta-1',page:0,status:'available'};
  expect(await api.execute('owner',IPC.catalog,filter)).toMatchObject({total:1,products:[{sku:'TA-1',price:8500,variants:product.variants,extras:product.extras}]});
  await api.execute('manager',IPC.saveCategory,{...category,active:false,version:1});
  expect(await api.execute('owner',IPC.catalog,filter)).toMatchObject({total:0});
  await api.execute('owner',IPC.saveProduct,{...product,active:false,price:9000,version:1});
  await expect(api.execute('manager',IPC.saveProduct,product)).rejects.toMatchObject({code:'CONFLICT'});
  expect(await api.execute('owner',IPC.catalog,{...filter,status:'inactive'})).toMatchObject({total:1,products:[{price:9000,active:false,version:2}]});
  expect(auth.listAudit('owner').find(row=>row.action==='product.created')).toMatchObject({entityId:product.id,actor:'Persona manager'});
}, 20000);

it('pagina productos y revierte un cambio si falla la auditoría', async () => {
  await auth.bootstrap('owner',owner);
  const category = { id:crypto.randomUUID(),version:0,name:'Postres',position:0,icon:'🍰',active:true };
  await api.execute('owner',IPC.saveCategory,category);
  for (let n=0;n<21;n++) {
    await api.execute('owner',IPC.saveProduct,{id:crypto.randomUUID(),version:0,categoryId:category.id,name:'Postre',
      sku:'P'+n,price:100+n,image:null,description:'',active:true,available:true,variants:[],extras:[]});
  }
  const filter = {category:'',search:'',status:'all',page:0} as const;
  const catalog = new FoundationService(db,'test','3.1').catalog;
  const first = catalog.list(filter), last = catalog.list({...filter,page:1});
  expect(first.total).toBe(21); expect(first.products).toHaveLength(20);
  expect(last.products).toHaveLength(1);
  expect(first.products.some(row=>row.id===last.products[0]!.id)).toBe(false);
  db.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT,'test rollback'); END;");
  expect(()=>catalog.saveCategory({...category,name:'Cambio',version:1},auth.require('owner').user.id)).toThrow();
  expect(catalog.list(filter).categories[0]?.name).toBe('Postres');
});

it('admite 100 accesos consecutivos correctos sin consumir el presupuesto global', async () => {
  await auth.bootstrap('owner', owner);
  for (let i = 0; i < 100; i++) {
    const result = await auth.login('turno', { username: owner.username, password });
    expect(result.identity?.user.role).toBe('owner');
    auth.logout('turno');
  }
  expect(db.prepare('SELECT * FROM auth_throttle').all()).toHaveLength(0);
}, 180000);

it('mantiene fallos globales de otras cuentas tras accesos correctos y permite acceso al vencer la ventana', async () => {
  await auth.bootstrap('owner', owner);
  for (let i = 0; i < 20; i++) {
    await expect(auth.login('other', { username: 'empleado' + i, password })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    if (i === 10) await auth.login('owner', { username: owner.username, password });
  }
  await expect(auth.login('owner', { username: owner.username, password })).rejects.toMatchObject({ code: 'RATE_LIMIT' });
  now += 15 * 60 * 1000;
  expect((await auth.login('owner', { username: owner.username, password })).identity).toBeTruthy();
}, 60000);

it.each(['logout', 'lock', 'expiry', 'credential'])('invalida autenticación pendiente por %s', async reason => {
  await auth.bootstrap('owner', owner);
  const pending = auth.login('owner', { username: owner.username, password });
  if (reason === 'logout') auth.logout('owner');
  if (reason === 'lock') auth.clear('owner');
  if (reason === 'expiry') now += 30 * 60 * 1000;
  if (reason === 'credential') db.prepare('UPDATE app_user SET version=version+1').run();
  await expect(pending).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect(auth.state('owner').identity).toBeNull();
});

it('rota, consume y audita la clave offline sin guardarla en claro', async () => {
  const setup = await auth.bootstrap('owner', owner);
  const recoveryKey = await auth.rotateRecovery('owner', { currentPassword: password });
  const reset = { username: owner.username, key: recoveryKey, newPassword: changedPassword };
  await expect(auth.recoverOwner('login', { ...reset, key: setup.recoveryKey })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect(JSON.stringify(db.prepare('SELECT * FROM app_user').all())).not.toContain(recoveryKey);
  await auth.recoverOwner('login', reset);
  expect(auth.state('owner').identity).toBeNull();
  await expect(auth.recoverOwner('login', reset)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  await expect(auth.login('owner', { username: owner.username, password })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  await auth.login('owner', { username: owner.username, password: changedPassword });
  const audit = auth.listAudit('owner');
  expect(audit.find(row => row.action === 'user.recovered')?.actorId).toBe(setup.identity!.user.id);
  expect(JSON.stringify(audit)).not.toContain(recoveryKey);
  expect(JSON.stringify(db.prepare('SELECT * FROM sync_outbox').all())).not.toContain(recoveryKey);
}, 15000);

it('exige reautenticación del propietario y restringe recuperación al único propietario activo', async () => {
  const setup = await auth.bootstrap('owner', owner);
  await expect(auth.rotateRecovery('anonymous', { currentPassword: password })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  await expect(auth.rotateRecovery('owner', { currentPassword: 'incorrecta' })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  await createOperational('manager');
  await expect(auth.rotateRecovery('manager', { currentPassword: changedPassword })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await auth.saveUser('owner', { displayName: 'Segunda propietaria', username: 'otra', role: 'owner', active: true, expectedVersion: 0, password });
  await expect(auth.recoverOwner('anon', { username: owner.username, key: setup.recoveryKey, newPassword: changedPassword })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
}, 15000);

it('cancela alta inicial y recuperación pendientes al bloquear', async () => {
  const first = auth.bootstrap('owner', owner);
  auth.clear('owner');
  await expect(first).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect(auth.state('owner').needsSetup).toBe(true);
  const setup = await auth.bootstrap('owner', owner);
  const pending = auth.recoverOwner('login', { username: owner.username, key: setup.recoveryKey, newPassword: changedPassword });
  auth.clear('login');
  await expect(pending).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect(auth.state('owner').identity?.user.version).toBe(1);
});

it('conserva nombre histórico y pagina eventos con fechas iguales', async () => {
  const setup = await auth.bootstrap('owner', owner);
  const user = setup.identity!.user;
  for (let i = 0; i < 105; i++) auth.recordMaintenanceAction('owner', 'test.event', { i });
  await auth.saveUser('owner', { id: user.id, displayName: 'Otro nombre', username: user.username, active: true, role: 'owner', expectedVersion: user.version });
  await auth.login('owner', { username: user.username, password });
  const page = auth.listAudit('owner');
  const last = page[99]!;
  const entries = [...page, ...auth.listAudit('owner', { id: last.id, createdAt: last.createdAt })];
  expect(new Set(entries.map(row => row.id)).size).toBe(108);
  expect(entries.find(row => row.action === 'user.bootstrap')).toMatchObject({ actor: owner.displayName, actorId: user.id, entityId: user.id });
});

it('migra una base 0.1 conservando identidad, restaurante, auditoría y outbox', () => {
  const legacy = openDatabase(join(directory, 'legacy.sqlite'), migrations.slice(0, 1));
  try {
    const id = legacy.prepare('SELECT id FROM installation').get()?.id;
    legacy.prepare("INSERT INTO restaurant(singleton,id,name,address,phone,currency,timezone,version,created_at,updated_at) VALUES(1,'legacy','Mi negocio','','','MXN','America/Mexico_City',3,'2026-01-01','2026-01-01')").run();
    legacy.prepare("INSERT INTO audit_log VALUES ('old', 'legacy-actor', 'old.event', 'restaurant', 'legacy', '{}', '2026-01-01')").run();
    migrate(legacy, migrations);
    expect(legacy.prepare("SELECT actor_id,actor_name FROM audit_log WHERE id='old'").get()).toMatchObject({ actor_id: 'legacy-actor', actor_name: null });
    expect(legacy.prepare('SELECT id FROM installation').get()?.id).toBe(id);
    expect(legacy.prepare('SELECT name,version,tax_bps FROM restaurant').get()).toMatchObject({ name: 'Mi negocio', version: 3, tax_bps: 0 });
    expect(new AuthService(legacy).state('new').needsSetup).toBe(true);
    expect(legacy.pragma('integrity_check', { simple: true })).toBe('ok');
  } finally { legacy.close(); }
});
