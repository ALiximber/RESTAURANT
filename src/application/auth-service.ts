import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Connection } from '../infrastructure/database/connection';
import { hashPassword, verifyPassword } from '../infrastructure/auth/passwords';
import { AppError } from '../domain/errors';
import { recoverSchema, rotateSchema, auditCursorSchema, type BootstrapResult, bootstrapSchema, loginSchema, saveUserSchema, changePasswordSchema, type AuthState, type Identity, type Permission, type UserSummary, type Role, type AuditEntry } from '../shared/auth';

interface UserRow { recovery_digest: string | null; id: string; username: string; display_name: string; password_hash: string; role_id: Role; active: number; must_change_password: number; version: number }
interface Session { userId: string; version: number; createdAt: number; lastActive: number }
const IDLE_MS = 30 * 60 * 1000; const MAX_MS = 8 * 60 * 60 * 1000; const WINDOW_MS = 15 * 60 * 1000;
const summary = (row: UserRow): UserSummary => ({ id: row.id, username: row.username, displayName: row.display_name, role: row.role_id, active: row.active === 1, version: row.version, mustChangePassword: row.must_change_password === 1 });

export class AuthService {
  private readonly sessions = new Map<string, Session>();
  private readonly generations = new Map<string, number>();
  private guardContext(context: string) {
    this.state(context);
    const generation = this.generations.get(context);
    const deadline = this.clock() + IDLE_MS;
    return () => {
      this.state(context);
      if (generation !== this.generations.get(context) || this.clock() >= deadline)
        throw new AppError('UNAUTHENTICATED', 'La operación de acceso caducó. Intenta de nuevo.');
    };
  }
  private busy = false;
  constructor(private readonly db: Connection, private readonly clock: () => number = Date.now) {}
  private row(id: string) { return this.db.prepare('SELECT * FROM app_user WHERE id=?').get(id) as unknown as UserRow | undefined; }
  private audit(actor: string | null, action: string, entityId: string, detail: object = {}) {
    this.db.prepare('INSERT INTO audit_log(id, actor_id, action, entity_type, entity_id, detail_json, created_at) VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(), actor, action, 'user', entityId, JSON.stringify(detail), new Date(this.clock()).toISOString());
  }
  private userEvent(user: UserSummary, action: string) {
    // Never synchronize password hashes, sessions, or login secrets.
    this.db.prepare(`INSERT INTO sync_outbox(id, aggregate_type, aggregate_id, aggregate_version, event_type, payload_json, created_at) VALUES(?,'user',?,?,?,?,?)`)
      .run(randomUUID(), user.id, user.version, action, JSON.stringify(user), new Date(this.clock()).toISOString());
  }
  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.busy) throw new AppError('RATE_LIMIT', 'Hay otra operación de acceso en curso. Intenta de nuevo en un momento.');
    this.busy = true;
    try { return await operation(); } finally { this.busy = false; }
  }
  state(context: string): AuthState {
    const needsSetup = !this.db.prepare('SELECT id FROM app_user LIMIT 1').get();
    const session = this.sessions.get(context);
    if (!session) return { needsSetup, identity: null };
    const user = this.row(session.userId); const now = this.clock();
    if (!user || !user.active || user.version !== session.version || now - session.lastActive >= IDLE_MS || now - session.createdAt >= MAX_MS) {
      this.clear(context); return { needsSetup, identity: null };
    }
    const permissions = this.db.prepare('SELECT permission_id FROM role_permission WHERE role_id=?').all(user.role_id).map(row => String(row.permission_id) as Permission);
    return { needsSetup, identity: { user: summary(user), permissions, expiresAt: new Date(Math.min(session.lastActive + IDLE_MS, session.createdAt + MAX_MS)).toISOString() } };
  }
  require(context: string, permission?: Permission, touch = true): Identity {
    const identity = this.state(context).identity;
    if (!identity) throw new AppError('UNAUTHENTICATED', 'Tu sesión terminó. Inicia sesión de nuevo.');
    if (identity.user.mustChangePassword) throw new AppError('PASSWORD_CHANGE_REQUIRED', 'Cambia tu contraseña temporal para continuar.');
    if (permission && !identity.permissions.includes(permission)) throw new AppError('FORBIDDEN', 'Tu rol no tiene permiso para realizar esta acción.');
    const session = this.sessions.get(context)!; if (touch) session.lastActive = this.clock();
    return identity;
  }
  private establish(context: string, user: UserRow): AuthState {
    const now = this.clock(); this.sessions.set(context, { userId: user.id, version: user.version, createdAt: now, lastActive: now });
    return this.state(context);
  }
  private revoke(userId: string) { for (const [key, value] of this.sessions) if (value.userId === userId) this.clear(key); }
  clear(context: string) {
    this.sessions.delete(context);
    this.generations.set(context, (this.generations.get(context) ?? 0) + 1);
  }
  private issueRecoveryKey(userId: string) {
    const key = randomBytes(32).toString('hex');
    this.db.prepare('UPDATE app_user SET recovery_digest=? WHERE id=?').run(createHash('sha256').update(key).digest('hex'), userId);
    return key;
  }
  recordMaintenanceAction(context: string, action: string, detail: object): void {
    const identity = this.require(context, 'updates.manage');
    this.db.prepare("INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,?,'installation','local',?,?)")
      .run(randomUUID(), identity.user.id, action, JSON.stringify(detail), new Date(this.clock()).toISOString());
  }

  async bootstrap(context: string, input: unknown): Promise<BootstrapResult> {
    const value = bootstrapSchema.parse(input);
    return this.exclusive(async () => {
      if (!this.state(context).needsSetup) throw new AppError('CONFLICT', 'Ya existe un propietario. Inicia sesión.');
      const validate = this.guardContext(context);
      const encoded = await hashPassword(value.password);
      validate();
      const user = this.db.transaction(() => {
        if (this.db.prepare('SELECT id FROM app_user LIMIT 1').get()) throw new AppError('CONFLICT', 'Ya existe un propietario.');
        const id = randomUUID(); const now = new Date(this.clock()).toISOString();
        this.db.prepare(`INSERT INTO app_user(id,username,display_name,password_hash,role_id,active,must_change_password,version,created_at,updated_at) VALUES(?,?,?,?,'owner',1,0,1,?,?)`).run(id, value.username, value.displayName, encoded, now, now);
        const created = this.row(id)!; this.audit(id, 'user.bootstrap', id); this.userEvent(summary(created), 'user.created'); return { created, recoveryKey: this.issueRecoveryKey(id) };
      }).immediate();
      return { ...this.establish(context, user.created), recoveryKey: user.recoveryKey };
    });
  }
  private checkAttempts(username: string) {
    const now = this.clock(); const account = createHash('sha256').update(username).digest('hex');
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM auth_throttle WHERE window_start <= ? OR window_start > ?').run(now - WINDOW_MS, now);
      for (const [key, limit] of [[account, 5], ['global', 20]] as const) {
        const row = this.db.prepare('SELECT attempts FROM auth_throttle WHERE key=?').get(key);
        if (row && Number(row.attempts) >= limit) throw new AppError('RATE_LIMIT', 'Demasiados intentos. Espera 15 minutos antes de volver a intentar.');
      }

    }).immediate();
    return account;
  }
  private recordFailure(account: string) {
    this.db.transaction(() => {
      const now = this.clock();
      for (const key of [account, 'global']) {
        this.db.prepare('INSERT INTO auth_throttle VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1').run(key, now);
      }
      this.audit(null, 'auth.failed', 'local', { account });
    }).immediate();
  }
  async login(context: string, input: unknown): Promise<AuthState> {
    const value = loginSchema.parse(input);
    return this.exclusive(async () => {
      const validate = this.guardContext(context);
      const account = this.checkAttempts(value.username);
      const user = this.db.prepare('SELECT * FROM app_user WHERE username=?').get(value.username) as unknown as UserRow | undefined;
      const valid = await verifyPassword(value.password, user?.password_hash);
      validate();
      const latest = user ? this.row(user.id) : undefined;
      if (!valid || !latest?.active || latest.version !== user?.version) {
        this.recordFailure(account);
        throw new AppError('UNAUTHENTICATED', 'Usuario o contraseña incorrectos.');
      }
      this.db.transaction(() => { this.db.prepare('DELETE FROM auth_throttle WHERE key=?').run(account); this.audit(latest.id, 'auth.login', latest.id); }).immediate();
      return this.establish(context, latest);
    });
  }
  logout(context: string): AuthState {
    const session = this.sessions.get(context); this.clear(context);
    if (session) this.audit(session.userId, 'auth.logout', session.userId);
    return this.state(context);
  }
  listUsers(context: string): UserSummary[] {
    this.require(context, 'users.read');
    return (this.db.prepare('SELECT * FROM app_user ORDER BY display_name COLLATE NOCASE, id').all() as unknown as UserRow[]).map(summary);
  }
  async saveUser(context: string, input: unknown): Promise<UserSummary> {
    this.require(context, 'users.manage'); const value = saveUserSchema.parse(input);
    return this.exclusive(async () => {
      // Check target authorization before spending work on hashing.
      const authorize = () => {
        const actor = this.require(context, 'users.manage'); const previous = value.id ? this.row(value.id) : undefined;
        if (value.id && !previous) throw new AppError('CONFLICT', 'El usuario ya no está disponible.');
        if (actor.user.role !== 'owner' && (['owner', 'manager'].includes(value.role) || (previous && ['owner', 'manager'].includes(previous.role_id)))) throw new AppError('FORBIDDEN', 'Solo un propietario puede administrar propietarios y gerentes.');
        if ((previous?.version ?? 0) !== value.expectedVersion) throw new AppError('CONFLICT', 'El usuario cambió. Recarga la lista antes de guardar.');
        if (previous?.id === actor.user.id && (!value.active || value.role !== actor.user.role)) throw new AppError('FORBIDDEN', 'No puedes desactivar tu propia cuenta ni cambiar tu propio rol.');
        if (previous?.role_id === 'owner' && previous.active && (!value.active || value.role !== 'owner')) {
          const count = this.db.prepare("SELECT COUNT(*) AS count FROM app_user WHERE role_id='owner' AND active=1").get();
          if (Number(count?.count) <= 1) throw new AppError('CONFLICT', 'Debe existir al menos un propietario activo.');
        }
        if (!previous && !value.password) throw new AppError('VALIDATION', 'Asigna una contraseña temporal de al menos 12 caracteres.');
        if (previous?.id === actor.user.id && value.password) throw new AppError('FORBIDDEN', 'Usa Cambiar contraseña para modificar tu propia contraseña.');
        return { actor, previous };
      };
      authorize();
      const encoded = value.password ? await hashPassword(value.password) : undefined;
      const saved = this.db.transaction(() => {
        const { actor, previous } = authorize();
        const duplicate = this.db.prepare('SELECT id FROM app_user WHERE username=?').get(value.username);
        if (duplicate && duplicate.id !== previous?.id) throw new AppError('CONFLICT', 'Ese nombre de usuario ya está en uso.');
        const id = previous?.id ?? randomUUID(); const now = new Date(this.clock()).toISOString();
        if (previous) this.db.prepare(`UPDATE app_user SET username=?,display_name=?,role_id=?,active=?,password_hash=?,must_change_password=?,version=version+1,updated_at=? WHERE id=?`)
          .run(value.username, value.displayName, value.role, Number(value.active), encoded ?? previous.password_hash, encoded ? 1 : previous.must_change_password, now, id);
        else this.db.prepare(`INSERT INTO app_user(id,username,display_name,password_hash,role_id,active,must_change_password,version,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,?,?)`)
          .run(id, value.username, value.displayName, encoded!, value.role, Number(value.active), now, now);
        if (previous && (encoded || !value.active || value.role !== previous.role_id))
          this.db.prepare('UPDATE app_user SET recovery_digest=NULL WHERE id=?').run(id);
        const result = summary(this.row(id)!); this.audit(actor.user.id, previous ? 'user.updated' : 'user.created', id, { role: result.role, active: result.active, passwordReset: Boolean(encoded) }); this.userEvent(result, previous ? 'user.updated' : 'user.created'); return result;
      }).immediate();
      this.revoke(saved.id); return saved;
    });
  }
  async changePassword(context: string, input: unknown): Promise<AuthState> {
    const value = changePasswordSchema.parse(input);
    return this.exclusive(async () => {
      const identity = this.state(context).identity;
      if (!identity) throw new AppError('UNAUTHENTICATED', 'Inicia sesión de nuevo.');
      if (value.currentPassword === value.newPassword) throw new AppError('VALIDATION', 'Elige una contraseña distinta a la actual.');
      const account = this.checkAttempts(identity.user.username);
      const previous = this.row(identity.user.id)!;
      if (!await verifyPassword(value.currentPassword, previous.password_hash)) {
        this.recordFailure(account);
        throw new AppError('UNAUTHENTICATED', 'La contraseña actual es incorrecta.');
      }
      const encoded = await hashPassword(value.newPassword);
      this.db.transaction(() => {
        const current = this.state(context).identity;
        if (!current || current.user.id !== identity.user.id || current.user.version !== previous.version) throw new AppError('UNAUTHENTICATED', 'La sesión cambió. Inicia sesión de nuevo.');
        this.db.prepare('UPDATE app_user SET password_hash=?,must_change_password=0,version=version+1,updated_at=? WHERE id=?').run(encoded, new Date(this.clock()).toISOString(), previous.id);
        this.audit(previous.id, 'user.password_changed', previous.id); this.userEvent(summary(this.row(previous.id)!), 'user.password_changed');
        this.db.prepare('DELETE FROM auth_throttle WHERE key=?').run(account);
      }).immediate();
      this.revoke(previous.id); return this.state(context);
    });
  }
  async rotateRecovery(context: string, input: unknown): Promise<string> {
    const { currentPassword } = rotateSchema.parse(input);
    return this.exclusive(async () => {
      const { user } = this.require(context);
      if (user.role !== 'owner') throw new AppError('FORBIDDEN', 'Se requiere una cuenta propietaria.');
      const account = this.checkAttempts(user.username);
      const validate = this.guardContext(context);
      if (!await verifyPassword(currentPassword, this.row(user.id)!.password_hash)) {
        this.recordFailure(account);
        throw new AppError('UNAUTHENTICATED', 'La contraseña actual es incorrecta.');
      }
      return this.db.transaction(() => {
        validate();
        const current = this.require(context).user;
        if (current.id !== user.id || current.version !== user.version) throw new AppError('CONFLICT', 'La cuenta cambió.');
        this.audit(user.id, 'user.recovery_rotated', user.id);
        this.db.prepare('DELETE FROM auth_throttle WHERE key=?').run(account);
        return this.issueRecoveryKey(user.id);
      }).immediate();
    });
  }
  async recoverOwner(context: string, input: unknown): Promise<void> {
    const value = recoverSchema.parse(input);
    return this.exclusive(async () => {
      const validate = this.guardContext(context);
      const account = this.checkAttempts(value.username);
      const soleOwner = () => this.db.prepare(`SELECT * FROM app_user WHERE username=? AND active=1 AND role_id='owner'
        AND (SELECT COUNT(*) FROM app_user WHERE active=1 AND role_id='owner')=1`).get(value.username) as unknown as UserRow | undefined;
      const owner = soleOwner();
      const digest = createHash('sha256').update(value.key.toLowerCase()).digest();
      if (!timingSafeEqual(digest, Buffer.from(owner?.recovery_digest ?? '0'.repeat(64), 'hex')) || !owner?.recovery_digest) {
        this.recordFailure(account);
        throw new AppError('UNAUTHENTICATED', 'Datos de recuperación incorrectos.');
      }
      const passwordHash = await hashPassword(value.newPassword);
      this.db.transaction(() => {
        validate();
        const latest = soleOwner();
        if (latest?.id !== owner.id || latest.version !== owner.version || latest.recovery_digest !== owner.recovery_digest)
          throw new AppError('CONFLICT', 'La cuenta cambió durante la recuperación.');
        this.db.prepare('UPDATE app_user SET password_hash=?, recovery_digest=NULL, must_change_password=0, version=version+1, updated_at=? WHERE id=?')
          .run(passwordHash, new Date(this.clock()).toISOString(), owner.id);
        this.audit(owner.id, 'user.recovered', owner.id, { method: 'offline_key' });
        this.userEvent(summary(this.row(owner.id)!), 'user.password_changed');
        this.db.prepare('DELETE FROM auth_throttle WHERE key=?').run(account);
      }).immediate();
      this.revoke(owner.id);
    });
  }
  listAudit(context: string, input?: unknown): AuditEntry[] {
    this.require(context, 'audit.read');
    const cursor = auditCursorSchema.optional().parse(input);
    const query = `SELECT id,action,actor_name AS actor,actor_id AS actorId,entity_type AS entityType,
      entity_id AS entityId, detail_json AS detail,created_at AS createdAt FROM audit_log
      ${cursor ? 'WHERE (created_at,id) < (?,?)' : ''} ORDER BY created_at DESC,id DESC LIMIT 100`;
    return this.db.prepare(query).all(...(cursor ? [cursor.createdAt, cursor.id] : [])) as unknown as AuditEntry[];
  }
}
