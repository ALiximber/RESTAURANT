import { useEffect, useState } from 'react';
import { Download, RefreshCw, ShieldCheck } from 'lucide-react';
import type { UpdateState, UpdateChannel } from '../../../shared/updates';
import { useAuth, messageOf } from '../auth/auth-boundary';
import { desktop, unwrap } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { SelectField } from '../../components/ui/field';
import { Dialog } from '../../components/ui/dialog';
import { Notification } from '../../components/ui/notification';

export function UpdatesPage() {
  const { identity } = useAuth(); const manage = identity.permissions.includes('updates.manage');
  const [state, setState] = useState<UpdateState | null>(null); const [error, setError] = useState(''); const [confirm, setConfirm] = useState(false); const [busy, setBusy] = useState(false);
  useEffect(() => {
    let mounted = true;
    const poll = async () => { try { const result = unwrap(await desktop().updateStatus()); if (mounted) setState(result); } catch (caught) { if (mounted) setError(messageOf(caught)); } };
    void poll(); const interval = setInterval(() => void poll(), 1000);
    return () => { mounted = false; clearInterval(interval); };
  }, []);
  async function action(operation: () => Promise<UpdateState>) { setBusy(true); setError(''); try { setState(await operation()); } catch (caught) { setError(messageOf(caught)); } finally { setBusy(false); } }
  const working = busy || Boolean(state && ['checking', 'downloading', 'installing'].includes(state.phase));
  return <><div className="page-heading"><div><span className="eyebrow">MANTENIMIENTO DEL EQUIPO</span><h1>Actualizaciones</h1><p>Descarga cuando tengas conexión. Reinicia cuando tu operación lo permita.</p></div><ShieldCheck size={28} /></div>
    <section className="panel form-panel"><div className="panel-heading"><div><h2>Versión instalada: {state?.currentVersion ?? 'Consultando…'}</h2><p>La base de datos y la configuración permanecen en AppData.</p></div></div>
    {state && <><Notification tone={state.phase === 'error' ? 'error' : state.phase === 'ready' ? 'success' : 'info'}>{state.message}</Notification><SelectField label="Canal de actualizaciones" disabled={!manage || working || state.phase === 'disabled'} value={state.channel} hint="Estable para operación habitual; pruebas para validar versiones previas. No se permiten regresiones de versión." onChange={event => void action(async () => unwrap(await desktop().setUpdateChannel(event.target.value as UpdateChannel)))}><option value="stable">Producción · estable</option><option value="beta">Pruebas · beta</option></SelectField>
    {state.availableVersion && <p>Versión disponible: <strong>{state.availableVersion}</strong></p>}
    {state.phase === 'downloading' && <div className="update-progress"><label htmlFor="update-progress">Descarga: {Math.round(state.percent)} %</label><progress id="update-progress" max={100} value={state.percent} /></div>}
    <div className="toolbar"><Button variant="outline" disabled={!manage || working || state.phase === 'disabled'} onClick={() => void action(async () => unwrap(await desktop().checkUpdates()))}><RefreshCw size={18} />Buscar actualizaciones</Button>{state.phase === 'available' && <Button disabled={!manage || working} onClick={() => void action(async () => unwrap(await desktop().downloadUpdate()))}><Download size={18} />Descargar actualización</Button>}{state.phase === 'ready' && <Button disabled={!manage || working} onClick={() => setConfirm(true)}>Reiniciar e instalar</Button>}</div></>}
    {error && <Notification tone="error">{error}</Notification>}
    </section><section className="panel note-panel update-notes"><h2>Tu información permanece local</h2><p>Antes de instalar se vuelve a verificar el archivo y se crea una copia íntegra de SQLite. Si hay operaciones pendientes o falla el respaldo, el reinicio se bloquea.</p><p>Sin internet puedes continuar usando MesaCloud. Una descarga nunca se instala por cerrar la ventana: siempre requiere autorización de un propietario.</p><p>Esta fase aún no incluye ventas. Al incorporar módulos financieros se deberá conectar su estado de actividad antes de habilitar sus actualizaciones.</p></section>
    <Dialog open={confirm} title="Autorizar reinicio e instalación" description="Se cerrará MesaCloud y tendrás que iniciar sesión de nuevo. Guarda tus cambios antes de continuar. Se verificará un respaldo local; si falla, no se instalará." busy={working} onClose={() => setConfirm(false)}><div className="dialog-actions"><Button variant="outline" disabled={working} onClick={() => setConfirm(false)}>Cancelar</Button><Button busy={working} onClick={() => void action(async () => { const result = unwrap(await desktop().installUpdate({ version: state!.availableVersion!, approved: true })); setConfirm(false); return result; })}>Autorizar reinicio</Button></div></Dialog>
  </>;
}
