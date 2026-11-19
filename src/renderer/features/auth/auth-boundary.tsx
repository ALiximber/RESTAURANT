import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { LoaderCircle, Moon, ShieldCheck, Sun, UtensilsCrossed } from 'lucide-react';
import type { AuthState, Identity } from '../../../shared/auth';
import { desktop, unwrap } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { Field } from '../../components/ui/field';
import { Notification } from '../../components/ui/notification';

const AuthContext = createContext<{ identity: Identity; refresh: () => Promise<void> } | null>(null);
export function useAuth() {
  const context = useContext(AuthContext); if (!context) throw new Error('Sesión no disponible.'); return context;
}
export const messageOf = (error: unknown) => error instanceof Error ? error.message : 'No se pudo completar la operación.';
function ThemeToggle() {
  const [dark, setDark] = useState(() => localStorage.getItem('mesacloud-theme') === 'dark');
  useEffect(() => { document.documentElement.classList.toggle('dark', dark); localStorage.setItem('mesacloud-theme', dark ? 'dark' : 'light'); }, [dark]);
  return <Button variant="ghost" size="icon" aria-label={dark ? 'Activar modo claro' : 'Activar modo oscuro'} onClick={() => setDark(!dark)}>{dark ? <Sun size={20} /> : <Moon size={20} />}</Button>;
}
export function AuthBoundary({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState | null>(null); const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const revision = useRef(0);
  async function refresh() {
    const request = ++revision.current;
    try {
      const next = unwrap(await desktop().authState());
      if (request !== revision.current) return;
      if (!next.identity) setKey('');
      setState(next); setError('');
    } catch (caught) {
      if (request === revision.current) { setKey(''); setState(null); setError(messageOf(caught)); }
    }
  }
  useEffect(() => {
    void refresh(); const interval = setInterval(() => void refresh(), 30000);
    const listener = () => void refresh(); window.addEventListener('mesacloud-session', listener);
    return () => { clearInterval(interval); window.removeEventListener('mesacloud-session', listener); };
  }, []);
  if (state?.identity && key) return <main className="auth-main"><section className="panel auth-card"><RecoveryKey value={key} /><Button onClick={() => setKey('')}>Ya guardé mi clave</Button></section></main>;
  if (state?.identity && !state.identity.user.mustChangePassword) return <AuthContext.Provider value={{ identity: state.identity, refresh }}>{children}</AuthContext.Provider>;
  return <div className="auth-shell"><header className="auth-header"><div className="brand"><span className="brand-icon"><UtensilsCrossed size={23} /></span><span>MesaCloud<span className="brand-local">LOCAL</span></span></div><ThemeToggle /></header>
    <main className="auth-main">{error ? <Notification tone="error">{error}<Button variant="outline" onClick={() => void refresh()}>Reintentar</Button></Notification> : !state ? <div className="loading" role="status"><LoaderCircle className="spin" />Abriendo tu espacio…</div> : state.identity?.user.mustChangePassword ? <section className="panel auth-card"><span className="eyebrow">PROTEGE TU CUENTA</span><h1>Cambia tu contraseña temporal</h1><p className="muted">Antes de continuar, elige una contraseña que solo tú conozcas.</p><PasswordForm onChanged={refresh} /><Button variant="ghost" onClick={async () => { unwrap(await desktop().logout()); await refresh(); }}>Cerrar sesión</Button></section> : <AccessForm needsSetup={state.needsSetup} onAuthenticated={async recoveryKey => { setKey(recoveryKey ?? ''); await refresh(); }} />}</main>
    <footer className="auth-footer"><ShieldCheck size={18} />Acceso local · Tus datos permanecen en este equipo</footer>
  </div>;
}
function AccessForm({ needsSetup, onAuthenticated }: { needsSetup: boolean; onAuthenticated: (recoveryKey?: string) => Promise<void> }) {
  const [recovering, setRecovering] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState('');
  const [notice, setNotice] = useState('');
  const [displayName, setName] = useState(''); const [username, setUsername] = useState('');
  const [password, setPassword] = useState(''); const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    if ((needsSetup || recovering) && password !== confirmation) { setError('Las contraseñas no coinciden.'); return; }
    setBusy(true);
    try {
      if (recovering) {
        unwrap(await desktop().recoverOwner({ username, key: recoveryKey, newPassword: password }));
        setRecoveryKey(''); setRecovering(false);
        setNotice('Contraseña restablecida. Entra y genera otra clave desde Cambiar contraseña.');
      } else if (needsSetup) {
        const result = unwrap(await desktop().bootstrap({ displayName, username, password }));
        await onAuthenticated(result.recoveryKey);
      } else {
        unwrap(await desktop().login({ username, password }));
        await onAuthenticated();
      }
      setPassword(''); setConfirmation('');
    }
    catch (caught) { setError(messageOf(caught)); } finally { setBusy(false); }
  }
  return <section className="panel auth-card"><span className="eyebrow">{needsSetup ? 'TU ESPACIO, BAJO TU CONTROL' : 'BIENVENIDO DE NUEVO'}</span><h1>{needsSetup ? 'Crea la cuenta propietaria' : recovering ? 'Recupera tu cuenta' : 'Inicia sesión'}</h1><p className="muted">{needsSetup ? 'Configura el acceso a este equipo. Los datos existentes del restaurante se conservarán.' : 'Entra con tu usuario local para continuar.'}</p><form onSubmit={event => void submit(event)}><fieldset disabled={busy}>{needsSetup && <Field label="Tu nombre" autoComplete="name" required minLength={2} maxLength={80} value={displayName} onChange={event => setName(event.target.value)} />}
    <Field label="Usuario" autoComplete="username" autoCapitalize="none" spellCheck={false} required minLength={3} maxLength={40} value={username} onChange={event => setUsername(event.target.value)} hint={needsSetup ? 'Letras sin acentos, números, punto o guion. Ejemplo: ana.garcia' : undefined} />
    {recovering && <Field label="Clave de recuperación" type="password" required autoComplete="off" value={recoveryKey} onChange={event => setRecoveryKey(event.target.value)} />}
    <Field label={recovering ? 'Nueva contraseña' : 'Contraseña'} type="password" autoComplete={needsSetup || recovering ? 'new-password' : 'current-password'} required minLength={needsSetup || recovering ? 12 : 1} maxLength={128} value={password} onChange={event => setPassword(event.target.value)} hint={needsSetup ? 'Usa una frase de al menos 12 caracteres. No se guarda como texto.' : undefined} />
    {(needsSetup || recovering) && <Field label="Confirma la contraseña" type="password" autoComplete="new-password" required maxLength={128} value={confirmation} onChange={event => setConfirmation(event.target.value)} />}</fieldset>
    {error && <Notification tone="error">{error}</Notification>}<Button className="full-width" type="submit" busy={busy}>{needsSetup ? 'Crear cuenta propietaria' : recovering ? 'Restablecer contraseña' : 'Entrar'}</Button></form>{notice && <Notification>{notice}</Notification>}{!needsSetup && <Button variant="ghost" disabled={busy} onClick={() => { setRecovering(!recovering); setError(''); setPassword(''); setRecoveryKey(''); setConfirmation(''); }}>{recovering ? 'Volver al acceso' : 'Recuperar cuenta propietaria'}</Button>}<p className="auth-footnote">{needsSetup ? 'Esta cuenta podrá administrar usuarios y configuración. No hay contraseñas predeterminadas.' : 'Si olvidaste tu contraseña, solicita un restablecimiento a un propietario. No existe recuperación por correo.'}</p></section>;
}
function RecoveryKey({ value }: { value: string }) {
  return <><h2>Clave de recuperación</h2><p>Guarda esta clave fuera del equipo. Permite cambiar la contraseña del único propietario activo una vez.</p><code style={{ overflowWrap: 'anywhere', userSelect: 'all' }}>{value}</code></>;
}
export function RecoveryRotation() {
  const [password, setPassword] = useState('');
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function rotate(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { setKey(unwrap(await desktop().rotateRecovery({ currentPassword: password }))); setPassword(''); }
    catch (caught) { setError(messageOf(caught)); } finally { setBusy(false); }
  }
  if (key) return <RecoveryKey value={key} />;
  return <form onSubmit={event => void rotate(event)}><h2>Recuperación sin internet</h2><Field label="Contraseña para reemplazar la clave" type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} />
    <Button type="submit" variant="outline" busy={busy}>Reemplazar clave de recuperación</Button>{error && <Notification tone="error">{error}</Notification>}</form>;
}
export function PasswordForm({ onChanged }: { onChanged: () => Promise<void> }) {
  const [currentPassword, setCurrent] = useState(''); const [newPassword, setNew] = useState(''); const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    if (newPassword !== confirm) { setError('Las contraseñas no coinciden.'); return; }
    setBusy(true);
    try { unwrap(await desktop().changePassword({ currentPassword, newPassword })); await onChanged(); }
    catch (caught) { setError(messageOf(caught)); } finally { setBusy(false); }
  }
  return <form onSubmit={event => void submit(event)}><fieldset disabled={busy}><Field label="Contraseña actual" type="password" autoComplete="current-password" required maxLength={128} value={currentPassword} onChange={event => setCurrent(event.target.value)} /><Field label="Nueva contraseña" type="password" autoComplete="new-password" required minLength={12} maxLength={128} hint="Al menos 12 caracteres. Al guardarla se cerrarán tus sesiones." value={newPassword} onChange={event => setNew(event.target.value)} /><Field label="Confirma la nueva contraseña" type="password" autoComplete="new-password" required maxLength={128} value={confirm} onChange={event => setConfirm(event.target.value)} /></fieldset>{error && <Notification tone="error">{error}</Notification>}<Button type="submit" busy={busy}>Guardar contraseña</Button></form>;
}
