import { useEffect, useState } from 'react';
import {
  ArrowRight, ArrowUpRight, Check, CheckCheck, ChevronRight, CircleHelp, ClipboardList,
  Database, HardDrive, LayoutDashboard, LifeBuoy, LoaderCircle, LockKeyhole, Monitor,
  Moon, Network, PanelLeftClose, Settings2, ShieldCheck, ShoppingBag, SlidersHorizontal,
  Sparkles, Store, Sun, UsersRound, UtensilsCrossed, Wallet, WifiOff, LogOut, KeyRound, History,
} from 'lucide-react';
import type { SystemStatus } from '../shared/contracts';
import { roleLabels } from '../shared/auth';
import { useAuth, PasswordForm, RecoveryRotation, useSecondaryConnection } from './features/auth/auth-boundary';
import { UsersPage, AuditPage } from './features/users/users-page';
import { RestaurantForm } from './features/settings/restaurant-form';
import { Dialog } from './components/ui/dialog';
import { Button } from './components/ui/button';
import { desktop, isSecondaryLanClient, unwrap } from './lib/api';
import { formatDateTime } from './lib/format';
import { UpdatesPage } from './features/updates/updates-page';
import { LanPage } from './features/lan/lan-page';
import { Notification } from './components/ui/notification';
import type { UpdateState } from '../shared/updates';

import { Catalog } from './features/catalog';
import { CashPanel } from './features/cash-panel';
import { Pos } from './features/pos';
import {Operations,SalesPage} from './features/sales';
import {PrinterSettings} from './features/receipts';
import {KitchenScreen} from './features/kitchen';
import {ChefHat} from 'lucide-react';
import {PrepPanel} from './features/preparation';
import {FloorPage} from './features/floor';
import type {Order} from '../shared/orders';
type Page = 'kitchen' | 'prep' | 'floor' | 'sales' | 'cash' | 'pos' | 'catalog' | 'home' | 'settings' | 'system' | 'users' | 'audit' | 'updates' | 'lan';
const titles = {kitchen:'Cocina',prep:'Comandas',floor:'Mesas',sales:'Historial de ventas',cash:'Caja',pos:'Punto de venta', catalog: 'Catálogo', home: 'Inicio', settings: 'Mi establecimiento', system: 'Estado del sistema', users: 'Usuarios y permisos', audit: 'Registro de actividad', updates: 'Actualizaciones', lan: 'Red local' };
function errorMessage(error: unknown) { return error instanceof Error ? error.message : 'Ocurrió un error inesperado.'; }

export function App() {
  const secondary = isSecondaryLanClient();
  const lanSnap = useSecondaryConnection();
  const { identity, refresh: refreshAuth } = useAuth();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const can = (permission: typeof identity.permissions[number]) => identity.permissions.includes(permission);
  const [updateNotice, setUpdateNotice] = useState<UpdateState | null>(null);
  useEffect(() => {
    if (secondary || !identity.permissions.includes('system.read')) return;
    const poll = async () => { try { setUpdateNotice(unwrap(await desktop().updateStatus())); } catch { /* The page exposes actionable errors. */ } };
    void poll(); const interval = setInterval(() => void poll(), 30000); return () => clearInterval(interval);
  }, [identity.user.id, secondary]);
  const [initialOrder,startOrder]=useState<Order|null>(null);
  const [page, setPage] = useState<Page>(() => secondary ? (identity.permissions.includes('floor.read') ? 'floor' : identity.permissions.includes('prep.cook') ? 'kitchen' : 'home') : 'home');
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [dark, setDark] = useState(() => localStorage.getItem('mesacloud-theme') === 'dark');
  useEffect(() => { document.documentElement.classList.toggle('dark', dark); localStorage.setItem('mesacloud-theme', dark ? 'dark' : 'light'); }, [dark]);
  async function refresh() {
    setLoading(true); setError('');
    try { setStatus(unwrap(await desktop().getStatus())); }
    catch (caught) { setError(errorMessage(caught)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, []);
  const go = (destination: Page) => {
    if (secondary && ['catalog', 'settings', 'users', 'audit', 'system', 'updates', 'lan'].includes(destination)) return;
    if ((['sales','cash'].includes(destination) && !can('cash.work')) || (destination === 'pos' && !can('orders.work')) || (destination === 'catalog' && !can('catalog.manage')) || (destination === 'users' && !can('users.read')) || (destination === 'audit' && !can('audit.read')) || (['system', 'updates', 'lan'].includes(destination) && !can('system.read'))) return;
    if(destination==='floor'&&!can('floor.read'))return;
    startOrder(null);setPage(destination);
  };
  async function logout() { try { unwrap(await desktop().logout()); await refreshAuth(); } catch (caught) { setError(errorMessage(caught)); } }
  return <div className="app-shell"><a className="skip-link" href="#main-content">Ir al contenido</a>
    <aside className="sidebar" aria-label="Navegación principal">
      <a className="brand" href="#" onClick={event => { event.preventDefault(); go('home'); }} aria-label="MesaCloud Local, inicio">
        <span className="brand-icon"><UtensilsCrossed size={23} strokeWidth={2} /></span>
        <span>MesaCloud<span className="brand-local">LOCAL</span></span>
      </a>
      <div className="workspace-card"><span className="workspace-icon"><Store size={19} /></span><div><strong>{status?.restaurant?.name ?? 'Tu establecimiento'}</strong><span>{secondary ? (lanSnap?.deviceName ?? 'Dispositivo en red') : 'Equipo principal'}</span></div><ChevronRight size={15} /></div>
      <span className="nav-label">ESPACIO DE TRABAJO</span>
      <nav>
        <button className={`nav-item ${page === 'home' ? 'active' : ''}`} onClick={() => go('home')} aria-current={page === 'home' ? 'page' : undefined}><LayoutDashboard size={19} />Inicio</button>
        {can('orders.work') && <button className={`nav-item ${page==='pos'?'active':''}`} aria-current={page==='pos'?'page':undefined} onClick={()=>go('pos')}><ShoppingBag size={19}/>Punto de venta</button>}
        {can('cash.work') && <button className={`nav-item ${page === 'cash' ? 'active' : ''}`} aria-current={page==='cash'?'page':undefined} onClick={()=>go('cash')}><Wallet size={19}/>Caja</button>}
        {can('cash.work') && <button className={'nav-item '+(page==='sales'?'active':'')} onClick={()=>go('sales')}><History size={19}/>Historial de ventas</button>}
        {can('floor.read')&&<button className={'nav-item '+(page==='floor'?'active':'')} aria-current={page==='floor'?'page':undefined} onClick={()=>go('floor')}><UtensilsCrossed size={19}/>Mesas</button>}
        {can('prep.cook')&&<button className={'nav-item '+(page==='kitchen'?'active':'')} aria-current={page==='kitchen'?'page':undefined} onClick={()=>go('kitchen')}><ChefHat size={19}/>Cocina</button>}
        {can('prep.read') && identity.user.role!=='cashier' && <button className={'nav-item '+(page==='prep'?'active':'')} aria-current={page==='prep'?'page':undefined} onClick={()=>go('prep')}><ClipboardList size={19}/>Comandas</button>}
        {!secondary && can('catalog.manage') && <button className={`nav-item ${page === 'catalog' ? 'active' : ''}`} onClick={() => go('catalog')}><ShoppingBag size={19} />Catálogo</button>}
        {!secondary && <>
          <span className="nav-label second-label">ADMINISTRACIÓN</span>
          <button className={`nav-item ${page === 'settings' ? 'active' : ''}`} onClick={() => go('settings')} aria-current={page === 'settings' ? 'page' : undefined}><Settings2 size={19} />Establecimiento</button>
          <>{can('users.read') && <button className={`nav-item ${page === 'users' ? 'active' : ''}`} onClick={() => go('users')} aria-label="Usuarios y permisos" aria-current={page === 'users' ? 'page' : undefined}><UsersRound size={19} /><span>Usuarios y permisos</span></button>}{can('audit.read') && <button className={`nav-item ${page === 'audit' ? 'active' : ''}`} onClick={() => go('audit')} aria-label="Registro de actividad" aria-current={page === 'audit' ? 'page' : undefined}><History size={19} /><span>Actividad</span></button>}</>
          {can('system.read') && <button className={`nav-item ${page === 'lan' ? 'active' : ''}`} aria-label="Red local" onClick={() => go('lan')} aria-current={page === 'lan' ? 'page' : undefined}><Network size={19} /><span>Red local</span></button>}
          <>{can('system.read') && <button className={`nav-item ${page === 'system' ? 'active' : ''}`} onClick={() => go('system')} aria-current={page === 'system' ? 'page' : undefined}><Monitor size={19} />Sistema</button>}</>
          {can('system.read') && <button className={`nav-item ${page === 'updates' ? 'active' : ''}`} aria-label="Actualizaciones" onClick={() => go('updates')} aria-current={page === 'updates' ? 'page' : undefined}><ArrowUpRight size={19} /><span>Actualizaciones</span></button>}
        </>}
      </nav>
      <div className="sidebar-bottom"><div className="local-note"><span className="status-dot" /><strong>Diseñado para operar local</strong><p>{secondary ? 'Conectado al equipo principal sin internet.' : 'Tus datos se guardan en este equipo.'}</p></div><>{!secondary && can('system.read') && <button className="nav-item help" onClick={() => go('system')}><LifeBuoy size={18} />Información técnica<ArrowUpRight size={15} /></button>}</><div className="sidebar-version"><span>MesaCloud Local {status?.appVersion ?? ''}</span><PanelLeftClose size={15} /></div></div>
    </aside>
    <div className="main-shell">
      <header className="topbar"><div className="breadcrumb">Espacio de trabajo<ChevronRight size={14} /><strong>{titles[page]}</strong></div><div className="top-actions"><span className="offline-badge"><HardDrive size={14} />{secondary ? (lanSnap?.connectionPhase === 'online' ? 'Red local conectada' : 'Reconectando red local') : 'Almacenamiento local'}</span><button className="icon-button" aria-label={dark ? 'Activar modo claro' : 'Activar modo oscuro'} onClick={() => setDark(!dark)}>{dark ? <Sun size={19} /> : <Moon size={19} />}</button><span className="signed-user"><strong>{identity.user.displayName}</strong><small>{roleLabels[identity.user.role]}</small></span><Button variant="ghost" size="icon" aria-label="Cambiar contraseña" title="Cambiar contraseña" onClick={() => setPasswordOpen(true)}><KeyRound size={19} /></Button><Button variant="ghost" size="icon" aria-label="Cerrar sesión" title="Cerrar sesión" onClick={() => void logout()}><LogOut size={19} /></Button></div></header>
      <main id="main-content">
        {secondary && lanSnap && lanSnap.connectionPhase !== 'online' && <div className="lan-offline-strip" role="alert"><span><WifiOff size={16} /> Conexión interrumpida con el equipo principal. Ninguna operación se guarda sin confirmación del servidor.</span><Button variant="outline" onClick={() => void refresh()}>Reintentar</Button></div>}
        {!secondary && page !== 'updates' && updateNotice && ['available', 'ready'].includes(updateNotice.phase) && <Notification>Actualización {updateNotice.availableVersion}: {updateNotice.phase === 'ready' ? 'lista para instalar cuando lo autorices.' : 'disponible para descargar.'}<Button variant="outline" onClick={() => go('updates')}>Ver actualización</Button></Notification>}
        {error && <div className="error-banner" role="alert"><div><strong>No se pudo conectar con la aplicación</strong><p>{error}</p></div><Button variant="outline" onClick={() => void refresh()}>Reintentar</Button></div>}
        {loading && !status ? <div className="loading" role="status"><LoaderCircle className="spin" />Abriendo tu espacio de trabajo…</div> : status && <>
          {page==='kitchen'&&can('prep.cook')&&<KitchenScreen/>}
          {page==='prep' && can('prep.read') && identity.user.role!=='cashier' && <PrepPanel identity={identity}/>}
          {page==='sales'&&can('cash.work')&&<SalesPage zone={status.restaurant?.timezone??'America/Mexico_City'}/>}
          {page==='cash' && can('cash.work') && <CashPanel key={identity.user.id} identity={identity}/>}
          {page==='floor'&&can('floor.read')&&<FloorPage identity={identity} onOrder={o=>{startOrder(o);setPage('pos');}}/>}
          {page === 'pos' && can('orders.work') && <Pos key={initialOrder?.id??identity.user.id} initialOrder={initialOrder} identity={identity}/>}
          {!secondary && page === 'catalog' && can('catalog.manage') && <Catalog />}
          {page === 'home' && <Home status={status} go={go} />}
          {!secondary && page === 'settings' && <RestaurantForm status={status} onSaved={next => setStatus({ ...status, restaurant: next })} />}
          {!secondary && page==='settings'&&status.restaurant&&identity.user.role==='owner'&&<PrinterSettings restaurant={status.restaurant}/>}
          {!secondary && page === 'users' && can('users.read') && <UsersPage />}
          {!secondary && page === 'audit' && can('audit.read') && <AuditPage restaurant={status.restaurant} />}
          {!secondary && page === 'lan' && can('system.read') && <LanPage restaurant={status.restaurant} onNetworkChanged={() => void refresh()} />}
          {!secondary && page === 'updates' && can('system.read') && <UpdatesPage />}
          {!secondary && page === 'system' && can('system.read') && <System status={status} refreshing={loading} refresh={() => void refresh()} />}
        </>}
      </main>
      <footer className="page-footer"><span><ShieldCheck size={14} />{secondary ? 'Información almacenada exclusivamente en el equipo principal' : 'Información almacenada en este equipo'}</span><span>MesaCloud Local</span></footer>
    </div>
    <Dialog open={passwordOpen} title="Cambiar contraseña" description="Al guardar se cerrarán tus sesiones. Podrás entrar con la nueva contraseña." onClose={() => setPasswordOpen(false)}><PasswordForm onChanged={refreshAuth} />{!secondary && identity.user.role === 'owner' && <RecoveryRotation />}</Dialog>
  </div>;
}

function Home({ status, go }: { status: SystemStatus; go: (page: Page) => void }) {
  const configured = Boolean(status.restaurant);
  const { identity } = useAuth();
  if(status.restaurant&&identity.permissions.includes('cash.work'))return <Operations name={status.restaurant.name} zone={status.restaurant.timezone} own={!identity.permissions.includes('cash.supervise')} go={go}/>;
  return <>
    <div className="page-heading"><div><div className="eyebrow">TU RESTAURANTE, EN UN SOLO LUGAR</div><h1>{configured ? `Bienvenido a ${status.restaurant?.name}` : 'Un buen servicio empieza aquí.'}</h1><p>Prepara tu espacio de trabajo y comienza con una base sólida.</p></div><span className="pill"><span className="status-dot" />Equipo principal</span></div>
    <section className={`hero-card ${configured ? 'hero-compact' : ''}`}>
      <div className="hero-content"><span className="hero-label"><Sparkles size={15} />BIENVENIDO A MESACLOUD LOCAL</span><h2>{configured ? 'Tu restaurante, en tu equipo.' : <>Tu operación.<br />Siempre en tu equipo.</>}</h2><p>Una base local para tu restaurante, sin cuentas en la nube ni conexión a internet para guardar tu información.</p><Button onClick={() => go('settings')}>{configured ? 'Ver mi establecimiento' : 'Configurar mi establecimiento'}<ArrowRight size={17} /></Button><span className="hero-caption"><Check size={14} />La configuración se conserva al cerrar la aplicación</span></div>
      <div className="hero-art" aria-hidden="true"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="art-badge art-database"><Database size={22} /><span>SQLite local</span><span className="art-tick"><Check size={12} /></span></div><div className="store-illustration"><div className="store-roof"><i /><i /><i /><i /><i /></div><div className="store-body"><div className="store-sign">MESA<span>CLOUD</span></div><div className="store-windows"><span /><span /><div /></div></div><div className="store-ground" /></div><div className="art-badge art-offline"><WifiOff size={19} /><span>Sin depender de internet</span></div><div className="art-spark">✦</div></div>
    </section>
    <div className="status-grid"><StatusCard icon={Database} label="Base de datos" value="Conectada" detail={`SQLite · migración ${status.schemaVersion}`} /><StatusCard icon={ShieldCheck} label="Integridad" value="Verificada" detail="Comprobación local satisfactoria" /><StatusCard icon={Network} label="Acceso por red" value={status.networkEnabled ? 'Red local activa' : 'Deshabilitado'} detail={status.networkEnabled ? 'HTTPS/WSS en interfaces autorizadas' : 'Solo disponible en este equipo'} /></div>
    <div className="home-bottom"><section className="panel setup-panel"><div className="panel-heading"><div><h2>Prepara tu establecimiento</h2><p>El primer paso para hacer tuyo este espacio.</p></div><span className="step-counter">{configured ? '1' : '0'} de 1</span></div><div className="progress-track"><span style={{ width: configured ? '100%' : '0%' }} /></div><button className="setup-row" onClick={() => go('settings')}><span className={`step-icon ${configured ? 'complete' : ''}`}>{configured ? <CheckCheck size={21} /> : <Store size={21} />}</span><span><strong>Datos de tu restaurante</strong><small>{configured ? 'Configuración guardada en la base local' : 'Nombre comercial, contacto y zona horaria'}</small></span><ChevronRight size={19} /></button><div className="setup-foot"><LockKeyhole size={14} /><span>Los cobros se registran en una sesión de caja abierta.</span></div></section>
    <section className="panel phase-panel"><span className="phase-icon"><SlidersHorizontal size={21} /></span><span className="eyebrow">CONSTRUYENDO SOBRE UNA BASE REAL</span><h2>Tu equipo, con acceso controlado.</h2><p>Tu sesión local protege la configuración y la administración de usuarios. El punto de venta guarda los pedidos de los empleados autorizados.</p><>{identity.permissions.includes('system.read') && <button className="text-button" onClick={() => go('system')}>Consultar estado del sistema<ArrowRight size={16} /></button>}</></section></div>
  </>;
}
function StatusCard({ icon: Icon, label, value, detail }: { icon: typeof Database; label: string; value: string; detail: string }) {
  return <section className="status-card"><span className="status-icon"><Icon size={21} /></span><div><span className="status-label">{label}</span><strong>{value}</strong><small>{detail}</small></div></section>;
}

function System({ status, refreshing, refresh }: { status: SystemStatus; refreshing: boolean; refresh: () => void }) {
  const items = [
    ['Versión de la aplicación', status.appVersion], ['Versión del esquema', String(status.schemaVersion)],
    ['Integridad de SQLite', status.integrity], ['Modo de escritura', status.journalMode.toUpperCase()],
    ['Identificador de instalación', status.installationId], ['Archivo de datos', status.databasePath],
    ['Conexiones de red', status.networkEnabled ? 'Activas · servidor LAN HTTPS/WSS autorizado' : 'Deshabilitadas · no hay servidor LAN'],
    ['Última configuración guardada', status.restaurant ? formatDateTime(status.restaurant.updatedAt, status.restaurant) : 'Sin configurar'],
  ];
  return <><div className="page-heading"><div><div className="eyebrow">DIAGNÓSTICO LOCAL</div><h1>Todo comienza con una base confiable.</h1><p>Información real de esta instalación, consultada directamente en el equipo.</p></div><Button variant="outline" disabled={refreshing} onClick={refresh}>{refreshing && <LoaderCircle size={16} className="spin" />}Actualizar</Button></div><div className="status-grid"><StatusCard icon={Database} label="Persistencia" value="SQLite activa" detail="WAL · escritura transaccional" /><StatusCard icon={ShieldCheck} label="Ventana aislada" value="Sandbox" detail="Sin acceso directo a Node.js" /><StatusCard icon={HardDrive} label="Modo de trabajo" value="Local" detail="No requiere cuenta en la nube" /></div><section className="panel diagnostics"><div className="panel-heading"><div><h2>Detalles de la instalación</h2><p>Útiles para mantenimiento y soporte técnico.</p></div><Monitor size={24} /></div><dl>{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section><div className="info-banner"><CircleHelp size={20} /><p><strong>Aplicación base con acceso local.</strong> Los pedidos, cobros y comprobantes se conservan en SQLite en este equipo.</p></div></>;
}
