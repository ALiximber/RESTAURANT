import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Pencil, RefreshCw } from 'lucide-react';
import { roleLabels, type Role, type UserSummary, type SaveUserInput, type AuditEntry } from '../../../shared/auth';
import { useAuth, messageOf } from '../auth/auth-boundary';
import { desktop, unwrap } from '../../lib/api';
import { Field, SelectField } from '../../components/ui/field';
import { Button } from '../../components/ui/button';
import { DataTable } from '../../components/ui/table';
import { Dialog } from '../../components/ui/dialog';
import { Notification } from '../../components/ui/notification';
import { formatDateTime } from '../../lib/format';
import type { Restaurant } from '../../../shared/contracts';

export function UsersPage() {
  const { identity, refresh } = useAuth(); const [users, setUsers] = useState<UserSummary[]>([]);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<UserSummary | 'new' | null>(null); const [query, setQuery] = useState('');
  async function load() { setLoading(true); try { setUsers(unwrap(await desktop().listUsers())); setError(''); } catch (caught) { setError(messageOf(caught)); } finally { setLoading(false); } }
  useEffect(() => { void load(); }, []);
  const canEdit = (user: UserSummary) => identity.permissions.includes('users.manage') && (identity.user.role === 'owner' || !['owner', 'manager'].includes(user.role));
  return <><div className="page-heading"><div><span className="eyebrow">ACCESO Y EQUIPO</span><h1>Usuarios y permisos</h1><p>Cada persona, con el acceso que necesita.</p></div><Button onClick={() => setEditing('new')}><Plus size={18} />Agregar usuario</Button></div>
    <div className="user-toolbar"><Field label="Buscar usuarios" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Nombre o usuario" /><Button variant="outline" busy={loading} onClick={() => void load()}><RefreshCw size={17} />Actualizar lista</Button></div>
    {notice && <Notification tone="success" onDismiss={() => setNotice('')}>{notice}</Notification>}{error && <Notification tone="error">{error}</Notification>}
    {loading && !users.length ? <p role="status">Cargando usuarios…</p> : <DataTable caption="Personas con acceso a este equipo" rows={users.filter(user => `${user.displayName} ${user.username}`.toLowerCase().includes(query.toLowerCase()))} rowKey={user => user.id} columns={[
      { key: 'name', label: 'Persona', cell: user => <><strong>{user.displayName}</strong><span className="table-detail">{user.username}</span></> },
      { key: 'role', label: 'Rol', cell: user => roleLabels[user.role] },
      { key: 'active', label: 'Acceso', cell: user => <><span className={`badge ${user.active ? '' : 'badge-inactive'}`}>{user.active ? 'Activo' : 'Inactivo'}</span>{user.mustChangePassword && <span className="table-detail">Contraseña temporal</span>}</> },
      { key: 'actions', label: 'Acciones', cell: user => canEdit(user) ? <Button variant="outline" aria-label={`Editar a ${user.displayName}`} onClick={() => setEditing(user)}><Pencil size={16} />Editar</Button> : <span className="muted">Solo propietario</span> },
    ]} />}
    <section className="panel roles-panel"><h2>Permisos de esta fase</h2><dl><div><dt>Propietario</dt><dd>Configuración, usuarios de todos los roles, sistema y auditoría.</dd></div><div><dt>Gerente</dt><dd>Usuarios operativos, sistema y auditoría. No puede administrar propietarios o gerentes.</dd></div><div><dt>Cajero</dt><dd>Consulta cuentas y registra cobros en caja.</dd></div><div><dt>Mesero</dt><dd>Gestiona sus pedidos y mesas, envía comandas, solicita correcciones y confirma entregas.</dd></div><div><dt>Cocinero</dt><dd>Consulta las comandas, inicia la preparación y marca los artículos listos.</dd></div></dl></section>
    <Dialog open={editing !== null} title={editing === 'new' ? 'Agregar usuario' : 'Editar usuario'} description="Los cambios de acceso cierran las sesiones del usuario. Las cuentas se desactivan, sin borrar su historial." onClose={() => setEditing(null)}>{editing && <UserForm key={editing === 'new' ? 'new' : editing.id} user={editing === 'new' ? null : editing} onCancel={() => setEditing(null)} onSaved={async () => { setEditing(null); setNotice('Usuario guardado. Sus permisos ya están actualizados.'); await refresh(); await load(); }} />}</Dialog>
  </>;
}
function UserForm({ user, onSaved, onCancel }: { user: UserSummary | null; onSaved: () => Promise<void>; onCancel: () => void }) {
  const { identity } = useAuth(); const [form, setForm] = useState<SaveUserInput>({ id: user?.id, displayName: user?.displayName ?? '', username: user?.username ?? '', role: user?.role ?? 'cashier', active: user?.active ?? true, expectedVersion: user?.version ?? 0 });
  const [password, setPassword] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [confirming, setConfirming] = useState(false);
  const roles = Object.keys(roleLabels) as Role[]; const isSelf = user?.id === identity.user.id;
  async function persist() { setBusy(true); setError(''); try { unwrap(await desktop().saveUser({ ...form, ...(password ? { password } : {}) })); await onSaved(); } catch (caught) { setError(messageOf(caught)); setConfirming(false); } finally { setBusy(false); } }
  function submit(event: FormEvent) { event.preventDefault(); if (user && ((user.active && !form.active) || user.role !== form.role || password)) setConfirming(true); else void persist(); }
  if (confirming) return <><Notification>Vas a modificar el acceso de <strong>{form.displayName}</strong>. Se cerrarán sus sesiones; los registros históricos se conservarán.</Notification>{error && <Notification tone="error">{error}</Notification>}<div className="dialog-actions"><Button variant="outline" disabled={busy} onClick={() => setConfirming(false)}>Volver</Button><Button variant={!form.active ? 'danger' : 'default'} busy={busy} onClick={() => void persist()}>Confirmar cambios de acceso</Button></div></>;
  return <form onSubmit={submit}><fieldset disabled={busy}><Field label="Nombre de la persona" required minLength={2} maxLength={80} value={form.displayName} onChange={event => setForm({ ...form, displayName: event.target.value })} /><Field label="Nombre de usuario" autoComplete="off" autoCapitalize="none" required minLength={3} maxLength={40} value={form.username} onChange={event => setForm({ ...form, username: event.target.value })} /><SelectField label="Rol" disabled={isSelf} value={form.role} onChange={event => setForm({ ...form, role: event.target.value as Role })}>{roles.filter(role => identity.user.role === 'owner' || !['owner', 'manager'].includes(role)).map(role => <option key={role} value={role}>{roleLabels[role]}</option>)}</SelectField><SelectField label="Estado de acceso" disabled={isSelf} value={form.active ? 'active' : 'inactive'} onChange={event => setForm({ ...form, active: event.target.value === 'active' })}><option value="active">Activo</option><option value="inactive">Inactivo</option></SelectField>{!isSelf && <Field label={user ? 'Nueva contraseña temporal' : 'Contraseña temporal'} type="password" autoComplete="new-password" required={!user} minLength={12} maxLength={128} value={password} onChange={event => setPassword(event.target.value)} hint={user ? 'Déjala vacía para conservar la actual. Si la cambias, se exigirá una nueva al entrar.' : 'Al menos 12 caracteres. La persona deberá cambiarla al entrar.'} />}</fieldset>{error && <Notification tone="error">{error}</Notification>}<div className="dialog-actions"><Button variant="outline" disabled={busy} onClick={onCancel}>Cancelar</Button><Button type="submit" busy={busy}>Guardar usuario</Button></div></form>;
}
export function AuditPage({ restaurant }: { restaurant: Restaurant | null }) {
  const [rows, setRows] = useState<AuditEntry[]>([]); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  async function load(older = false) { setBusy(true); try {
    const last = older ? rows.at(-1) : undefined;
    const page = unwrap(await desktop().listAudit(last ? { id: last.id, createdAt: last.createdAt } : undefined));
    setRows(older ? [...rows, ...page] : page); setHasMore(page.length === 100); setError('');
  } catch (caught) { setError(messageOf(caught)); } finally { setBusy(false); } }
  useEffect(() => { void load(); }, []);
  return <><div className="page-heading"><div><span className="eyebrow">TRAZABILIDAD LOCAL</span><h1>Registro de actividad</h1><p>Accesos y cambios en orden cronológico inverso.</p></div><Button variant="outline" busy={busy} onClick={() => void load()}>Actualizar actividad</Button></div>{error && <Notification tone="error">{error}</Notification>}<DataTable caption="Accesos y cambios administrativos" rows={rows} rowKey={row => row.id} columns={[{ key: 'date', label: 'Fecha local', cell: row => formatDateTime(row.createdAt, restaurant) }, { key: 'actor', label: 'Responsable', cell: row => <>{row.actor ?? (row.actorId ? 'Nombre histórico desconocido' : 'Sistema / sin sesión')}<small className="table-detail">{row.actorId}</small></> }, { key: 'action', label: 'Acción registrada', cell: row => row.action }, { key: 'entity', label: 'Registro', cell: row => <>{row.entityType}<small className="table-detail">{row.entityId}</small></> }, { key: 'detail', label: 'Detalle', cell: row => row.detail }]} />{hasMore && <Button disabled={busy} onClick={() => void load(true)}>Cargar anteriores</Button>}</>;
}
