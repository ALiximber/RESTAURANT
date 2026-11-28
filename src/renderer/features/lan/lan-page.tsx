import { useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  Download,
  KeyRound,
  Laptop,
  Network,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  XCircle,
} from 'lucide-react';
import { roleLabels } from '../../../shared/auth';
import type { Restaurant } from '../../../shared/contracts';
import type { LanAdminStatus, LanDeviceRecord } from '../../../shared/lan';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { Field } from '../../components/ui/field';
import { Notification } from '../../components/ui/notification';
import { desktop, unwrap } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { messageOf, useAuth } from '../auth/auth-boundary';
import './lan.css';

export function LanPage({
  restaurant,
  onNetworkChanged,
}: {
  restaurant: Restaurant | null;
  onNetworkChanged: () => void;
}) {
  const { identity } = useAuth();
  const canManage = identity.permissions.includes('lan.manage');

  const [state, setState] = useState<LanAdminStatus | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [port, setPort] = useState('8443');
  const [selectedIps, setSelectedIps] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);

  const [pairingCode, setPairingCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [confirmDisable, setConfirmDisable] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<LanDeviceRecord | null>(null);
  const [firewallPrompt, setFirewallPrompt] = useState<'apply' | 'remove' | null>(null);

  async function load(syncForm = false) {
    try {
      const next = unwrap(await desktop().lanStatus());
      setState(next);
      if (syncForm || !dirty) {
        setEnabled(next.enabled);
        setPort(String(next.port));
        setSelectedIps(next.bindAddresses);
      }
      if (!next.pairing.active) setPairingCode(null);
    } catch (caught) {
      setError(messageOf(caught));
    }
  }

  useEffect(() => {
    void load(true);
    const interval = setInterval(() => void load(false), 4000);
    return () => clearInterval(interval);
  }, []);

  function toggleIp(ip: string) {
    setDirty(true);
    setSelectedIps((prev) => (prev.includes(ip) ? prev.filter((item) => item !== ip) : [...prev, ip]));
  }

  async function runAction(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  async function applyConfiguration(targetEnabled: boolean) {
    if (!state) return;
    const numericPort = Number(port);
    await runAction(async () => {
      const next = unwrap(
        await desktop().lanConfigure({
          enabled: targetEnabled,
          port: numericPort,
          bindAddresses: selectedIps,
          expectedVersion: state.configVersion,
        }),
      );
      setState(next);
      setEnabled(next.enabled);
      setPort(String(next.port));
      setSelectedIps(next.bindAddresses);
      setDirty(false);
      setConfirmDisable(false);
      if (!next.enabled) setPairingCode(null);
      setNotice(
        next.enabled
          ? 'Servidor LAN activo en las interfaces autorizadas.'
          : 'Servidor LAN desactivado. Se cerraron las sesiones y conexiones remotas.',
      );
      onNetworkChanged();
    });
  }

  function handleToggleEnabled(checked: boolean) {
    setDirty(true);
    setEnabled(checked);
    if (checked && selectedIps.length === 0 && state) {
      const physicalPrivate = state.interfaces
        .filter((i) => i.kind === 'private' && !i.virtual)
        .map((i) => i.address);
      const loopback = state.interfaces.find((i) => i.address === '127.0.0.1')?.address;
      const defaults = [...physicalPrivate, ...(loopback ? [loopback] : [])];
      if (defaults.length > 0) {
        setSelectedIps(Array.from(new Set(defaults)));
      }
    }
  }

  function handleSaveForm(event: FormEvent) {
    event.preventDefault();
    if (!state) return;
    if (enabled && selectedIps.length === 0) {
      setError('Marca al menos una interfaz autorizada (por ejemplo Wi-Fi o Loopback 127.0.0.1) para activar la red local.');
      return;
    }
    const numericPort = Number(port);
    if (!Number.isInteger(numericPort) || numericPort < 1024 || numericPort > 65535 || numericPort === 5173) {
      setError('Ingresa un puerto HTTPS entero entre 1024 y 65535 (el puerto 5173 está reservado para desarrollo).');
      return;
    }
    if (state.enabled && !enabled) {
      setConfirmDisable(true);
      return;
    }
    void applyConfiguration(enabled);
  }

  async function exportRootCertificate() {
    await runAction(async () => {
      const exported = unwrap(await desktop().lanExportCa());
      const blob = new Blob([exported.pem], { type: 'application/x-x509-ca-cert' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = exported.filename;
      anchor.click();
      URL.revokeObjectURL(url);
      setNotice(`Certificado raíz ${exported.filename} preparado para instalar en tus dispositivos.`);
    });
  }

  const eligibleInterfaces = state?.interfaces.filter((i) => i.kind === 'private' || i.kind === 'loopback') ?? [];
  const blockedInterfaces = state?.interfaces.filter((i) => i.kind === 'blocked') ?? [];
  const pendingDevices = state?.devices.filter((d) => d.status === 'pending') ?? [];
  const knownDevices = state?.devices.filter((d) => d.status !== 'pending') ?? [];

  const fmtDate = (iso: string | null) =>
    iso ? (restaurant ? formatDateTime(iso, restaurant) : new Date(iso).toLocaleString('es-MX')) : 'Sin registro';

  return (
    <div className="lan-layout">
      <div className="page-heading">
        <div>
          <span className="eyebrow">CONECTIVIDAD INTERNA DEL RESTAURANTE</span>
          <h1>Red local</h1>
          <p>
            Conecta pantallas de cocina y tablets dentro del restaurante sobre HTTPS/WSS, manteniendo SQLite únicamente
            en este equipo principal.
          </p>
        </div>
        <Button variant="outline" disabled={busy} onClick={() => void load(false)}>
          <RefreshCw size={16} />
          Actualizar diagnóstico
        </Button>
      </div>

      {error && <Notification tone="error">{error}</Notification>}
      {notice && <Notification tone="success">{notice}</Notification>}
      {state?.lastError && <Notification tone="error">{state.lastError}</Notification>}

      {state && (
        <>
          <div className="status-grid">
            <section className="status-card">
              <span className="status-icon">
                <Network size={21} />
              </span>
              <div>
                <span className="status-label">Servidor local</span>
                <strong>{state.listening ? 'Activo · HTTPS/WSS' : 'Deshabilitado'}</strong>
                <small>
                  {state.listening
                    ? `Puerto ${state.port} · ${state.boundAddresses.length} interfaz(ces)`
                    : 'Solo accesible físicamente en este equipo'}
                </small>
              </div>
            </section>
            <section className="status-card">
              <span className="status-icon">
                <Laptop size={21} />
              </span>
              <div>
                <span className="status-label">Equipos autorizados</span>
                <strong>{state.devices.filter((d) => d.status === 'active').length}</strong>
                <small>{pendingDevices.length} solicitud(es) pendiente(s)</small>
              </div>
            </section>
            <section className="status-card">
              <span className="status-icon">
                <Wifi size={21} />
              </span>
              <div>
                <span className="status-label">Conexiones en tiempo real</span>
                <strong>{state.activeConnections.length}</strong>
                <small>Sin depender de internet externo</small>
              </div>
            </section>
          </div>

          <div className="lan-grid-two">
            <section className="panel lan-section" aria-labelledby="lan-config-heading">
              <h2 id="lan-config-heading">Configuración y acceso local</h2>
              <p>
                Por seguridad, la red local permanece apagada hasta que el propietario elija interfaces privadas y la
                autorice explícitamente.
              </p>

              <form onSubmit={handleSaveForm}>
                <fieldset disabled={!canManage || busy}>
                  <label className="lan-check-row">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => handleToggleEnabled(e.target.checked)}
                    />
                    <span className="lan-check-body">
                      <strong>Habilitar servidor LAN en este equipo principal</strong>
                      <small>
                        Al desactivarlo se cierran todas las conexiones WebSocket y sesiones remotas activas.
                      </small>
                    </span>
                  </label>

                  <Field
                    label="Puerto HTTPS local"
                    type="number"
                    min={1024}
                    max={65535}
                    required
                    value={port}
                    onChange={(e) => {
                      setDirty(true);
                      setPort(e.target.value);
                    }}
                    hint="Rango permitido: 1024 a 65535 (recomendado 8443)."
                  />

                  <div className="lan-check-list" role="group" aria-label="Interfaces IPv4 autorizadas">
                    <strong>Interfaces autorizadas para escuchar</strong>
                    {eligibleInterfaces.map((iface) => (
                      <label key={`${iface.name}-${iface.address}`} className="lan-check-row">
                        <input
                          type="checkbox"
                          checked={selectedIps.includes(iface.address)}
                          onChange={() => toggleIp(iface.address)}
                        />
                        <span className="lan-check-body">
                          <strong>
                            {iface.name} · {iface.address}
                          </strong>
                          <small>
                            {iface.cidr} ·{' '}
                            {iface.kind === 'private'
                              ? iface.virtual
                                ? 'Adaptador virtual del equipo (WSL / Hyper-V — usa Wi-Fi o Ethernet para tablets)'
                                : 'Red local privada recomendada (RFC 1918)'
                              : 'Pruebas locales en este mismo equipo (Loopback)'}
                          </small>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                {canManage ? (
                  <div className="lan-actions-row">
                    <Button type="submit" busy={busy}>
                      <Check size={16} />
                      Guardar configuración LAN
                    </Button>
                  </div>
                ) : (
                  <p className="lan-muted">Solo una cuenta propietaria puede activar o modificar la red local.</p>
                )}
              </form>

              {state.accessUrls.length > 0 && (
                <div>
                  <h3>Direcciones locales activas</h3>
                  <ul className="lan-url-list">
                    {state.accessUrls.map((url) => (
                      <li key={url}>
                        <span>{url}</span>
                        <span className="lan-badge lan-badge-ok">TLS activo</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {blockedInterfaces.length > 0 && (
                <details>
                  <summary>Interfaces bloqueadas automáticamente ({blockedInterfaces.length})</summary>
                  <ul className="lan-url-list">
                    {blockedInterfaces.map((iface) => (
                      <li key={`${iface.name}-${iface.address}`}>
                        <span>
                          {iface.name} · {iface.address}
                        </span>
                        <small>{iface.reason}</small>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>

            <section className="panel lan-section" aria-labelledby="lan-tls-heading">
              <h2 id="lan-tls-heading">Certificados TLS y emparejamiento</h2>
              <p>
                Instala el certificado raíz local en cada tablet y comprueba su huella SHA-256 antes de confiar en él.
                Sin verificar el certificado, la conexión no debe considerarse autenticada.
              </p>

              {state.tls ? (
                <dl>
                  <div>
                    <dt>Huella SHA-256 CA raíz</dt>
                    <dd className="lan-mono">{state.tls.caFingerprintSha256}</dd>
                  </div>
                  <div>
                    <dt>IPs cubiertas (SAN)</dt>
                    <dd className="lan-mono">{state.tls.sanAddresses.join(', ')}</dd>
                  </div>
                  <div>
                    <dt>Vigencia certificado servidor</dt>
                    <dd>{fmtDate(state.tls.leafValidUntil)}</dd>
                  </div>
                </dl>
              ) : (
                <p className="lan-muted">
                  El par de certificados locales se generará automáticamente al activar la red local por primera vez.
                </p>
              )}

              {canManage && (
                <div className="lan-actions-row">
                  <Button variant="outline" disabled={busy} onClick={() => void exportRootCertificate()}>
                    <Download size={16} />
                    Exportar certificado raíz (.crt)
                  </Button>
                  {state.tls && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void runAction(async () => {
                          setState(unwrap(await desktop().lanRotateTls()));
                          setNotice('Certificado hoja del servidor regenerado.');
                        })
                      }
                    >
                      <KeyRound size={16} />
                      Regenerar certificado servidor
                    </Button>
                  )}
                </div>
              )}

              <div className="note-divider" />

              <h3>Emparejar nuevo dispositivo</h3>
              <p className="lan-muted">
                Genera un código temporal de 10 minutos, introdúcelo en el equipo secundario y luego autorízalo en esta
                pantalla.
              </p>

              {pairingCode && (
                <div className="lan-code-box" role="status">
                  <span>Código temporal de emparejamiento</span>
                  <strong>{pairingCode.code}</strong>
                  <small>Vence: {fmtDate(pairingCode.expiresAt)}</small>
                </div>
              )}

              {!pairingCode && state.pairing.active && (
                <p className="lan-muted">
                  Ventana de emparejamiento activa ({state.pairing.codeHint}) hasta {fmtDate(state.pairing.expiresAt)}.
                </p>
              )}

              {canManage && (
                <div className="lan-actions-row">
                  <Button
                    disabled={busy || !state.listening}
                    onClick={() =>
                      void runAction(async () => {
                        const created = unwrap(await desktop().lanStartPairing());
                        setPairingCode(created);
                        await load(false);
                      })
                    }
                  >
                    Generar código de emparejamiento
                  </Button>
                  {state.pairing.active && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void runAction(async () => {
                          setState(unwrap(await desktop().lanCancelPairing()));
                          setPairingCode(null);
                          setNotice('Ventana de emparejamiento cerrada.');
                        })
                      }
                    >
                      Cancelar emparejamiento
                    </Button>
                  )}
                </div>
              )}
            </section>
          </div>

          {pendingDevices.length > 0 && (
            <section className="panel lan-section" aria-labelledby="lan-pending-heading">
              <h2 id="lan-pending-heading">Solicitudes pendientes de autorización</h2>
              <p>Verifica que el código de 6 caracteres coincida con el mostrado en la pantalla de la tablet.</p>
              <div className="lan-card-list">
                {pendingDevices.map((dev) => (
                  <article key={dev.id} className="lan-device-card">
                    <div className="lan-device-meta">
                      <strong>{dev.name}</strong>
                      <small>
                        Código de verificación: <strong className="lan-mono">{dev.verificationCode}</strong> · IP:{' '}
                        {dev.requestedIp}
                      </small>
                      <small className="lan-mono">ID: {dev.id}</small>
                    </div>
                    {canManage && (
                      <div className="lan-actions-row">
                        <Button
                          disabled={busy}
                          onClick={() =>
                            void runAction(async () => {
                              setState(
                                unwrap(
                                  await desktop().lanAuthorizeDevice({
                                    deviceId: dev.id,
                                    expectedVersion: dev.version,
                                  }),
                                ),
                              );
                              setNotice(`Equipo "${dev.name}" autorizado.`);
                            })
                          }
                        >
                          <ShieldCheck size={16} />
                          Autorizar equipo
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            void runAction(async () => {
                              setState(
                                unwrap(
                                  await desktop().lanRevokeDevice({
                                    deviceId: dev.id,
                                    expectedVersion: dev.version,
                                  }),
                                ),
                              );
                              setNotice(`Solicitud de "${dev.name}" rechazada.`);
                            })
                          }
                        >
                          <XCircle size={16} />
                          Rechazar
                        </Button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )}

          <div className="lan-grid-two">
            <section className="panel lan-section" aria-labelledby="lan-active-conn-heading">
              <h2 id="lan-active-conn-heading">Conexiones activas</h2>
              <p>Sesiones remotas conectadas al canal en tiempo real.</p>
              {state.activeConnections.length === 0 ? (
                <p className="lan-muted">No hay conexiones remotas activas en este momento.</p>
              ) : (
                <div className="lan-card-list">
                  {state.activeConnections.map((conn) => (
                    <article key={conn.connectionId} className="lan-device-card">
                      <div className="lan-device-meta">
                        <strong>
                          {conn.displayName} ({roleLabels[conn.role]})
                        </strong>
                        <small>
                          Equipo: {conn.deviceName} · IP: {conn.remoteIp}
                        </small>
                        <small>Conectado: {fmtDate(conn.connectedAt)}</small>
                      </div>
                      <span className="lan-badge lan-badge-ok">En línea</span>
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className="panel lan-section" aria-labelledby="lan-fw-heading">
              <h2 id="lan-fw-heading">Firewall de Windows</h2>
              <p>
                MesaCloud nunca abre puertos públicos ni desactiva el firewall. La regla opcional limita el acceso a
                Red privada y subred local (`LocalSubnet`).
              </p>

              {state.firewall.warning && <Notification tone="error">{state.firewall.warning}</Notification>}

              <dl>
                <div>
                  <dt>Estado de la regla</dt>
                  <dd>
                    {state.firewall.rulePresent && state.firewall.ruleEnabled
                      ? 'Activa (solo perfil Privado · LocalSubnet)'
                      : 'Sin regla configurada'}
                  </dd>
                </div>
                {state.firewall.localPort && (
                  <div>
                    <dt>Puerto y direcciones</dt>
                    <dd className="lan-mono">
                      TCP {state.firewall.localPort} · {state.firewall.localAddresses.join(', ')}
                    </dd>
                  </div>
                )}
              </dl>

              {canManage && state.firewall.supported && (
                <div className="lan-actions-row">
                  <Button variant="outline" disabled={busy} onClick={() => setFirewallPrompt('apply')}>
                    Autorizar regla en Firewall (red privada)
                  </Button>
                  {state.firewall.rulePresent && (
                    <Button variant="ghost" disabled={busy} onClick={() => setFirewallPrompt('remove')}>
                      Retirar regla de Firewall
                    </Button>
                  )}
                </div>
              )}
            </section>
          </div>

          <section className="panel lan-section" aria-labelledby="lan-devices-heading">
            <h2 id="lan-devices-heading">Dispositivos conocidos</h2>
            <p>Equipos autorizados o revocados en esta instalación. Revocar cierra sesiones y conexiones al instante.</p>
            {knownDevices.length === 0 ? (
              <p className="lan-muted">Todavía no hay dispositivos registrados.</p>
            ) : (
              <div className="lan-card-list">
                {knownDevices.map((dev) => (
                  <article key={dev.id} className="lan-device-card">
                    <div className="lan-device-meta">
                      <strong>{dev.name}</strong>
                      <small className="lan-mono">ID: {dev.id}</small>
                      <small>
                        IP: {dev.lastIp ?? dev.requestedIp} · Última actividad: {fmtDate(dev.lastSeenAt)} · Sesiones:{' '}
                        {dev.activeSessions}
                      </small>
                    </div>
                    <div className="lan-actions-row">
                      <span className={`lan-badge ${dev.status === 'active' ? 'lan-badge-ok' : 'lan-badge-danger'}`}>
                        {dev.status === 'active' ? 'Autorizado' : 'Revocado'}
                      </span>
                      {canManage && dev.status === 'active' && (
                        <Button variant="outline" disabled={busy} onClick={() => setRevokeTarget(dev)}>
                          <ShieldAlert size={16} />
                          Revocar acceso
                        </Button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="panel lan-section" aria-labelledby="lan-logs-heading">
            <h2 id="lan-logs-heading">Diagnóstico y registro de accesos de red</h2>
            <p>Eventos recientes de conexión, emparejamiento y seguridad (sin contraseñas ni tokens secretos).</p>
            {state.recentLogs.length === 0 ? (
              <p className="lan-muted">Sin eventos de red registrados.</p>
            ) : (
              <div className="lan-table-wrap">
                <table className="lan-table">
                  <thead>
                    <tr>
                      <th scope="col">Fecha</th>
                      <th scope="col">Evento</th>
                      <th scope="col">Resultado</th>
                      <th scope="col">IP remota</th>
                      <th scope="col">Equipo / Usuario</th>
                      <th scope="col">Detalle</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.recentLogs.map((entry) => (
                      <tr key={entry.id}>
                        <td>{fmtDate(entry.createdAt)}</td>
                        <td className="lan-mono">{entry.event}</td>
                        <td>
                          <span
                            className={`lan-badge ${
                              entry.outcome === 'ok'
                                ? 'lan-badge-ok'
                                : entry.outcome === 'denied' || entry.outcome === 'rate_limit'
                                  ? 'lan-badge-danger'
                                  : 'lan-badge-warn'
                            }`}
                          >
                            {entry.outcome}
                          </span>
                        </td>
                        <td className="lan-mono">{entry.remoteIp}</td>
                        <td>{[entry.deviceName, entry.username].filter(Boolean).join(' · ') || '—'}</td>
                        <td>{entry.detail || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <Dialog
        open={confirmDisable}
        title="Desactivar servidor de red local"
        description="Se cerrarán de inmediato todas las sesiones remotas y conexiones en tiempo real de tablets y pantallas secundarias. La operación local en este equipo continuará sin interrupción."
        busy={busy}
        onClose={() => setConfirmDisable(false)}
      >
        <div className="dialog-actions">
          <Button variant="outline" disabled={busy} onClick={() => setConfirmDisable(false)}>
            Cancelar
          </Button>
          <Button busy={busy} onClick={() => void applyConfiguration(false)}>
            Confirmar desactivación
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(revokeTarget)}
        title="Revocar acceso del dispositivo"
        description={
          revokeTarget
            ? `El equipo "${revokeTarget.name}" perderá acceso de inmediato y se cerrarán sus sesiones activas. Necesitará un nuevo emparejamiento autorizado para volver a conectarse.`
            : ''
        }
        busy={busy}
        onClose={() => setRevokeTarget(null)}
      >
        <div className="dialog-actions">
          <Button variant="outline" disabled={busy} onClick={() => setRevokeTarget(null)}>
            Cancelar
          </Button>
          <Button
            busy={busy}
            onClick={() =>
              revokeTarget &&
              void runAction(async () => {
                setState(
                  unwrap(
                    await desktop().lanRevokeDevice({
                      deviceId: revokeTarget.id,
                      expectedVersion: revokeTarget.version,
                    }),
                  ),
                );
                setNotice(`Acceso revocado para "${revokeTarget.name}".`);
                setRevokeTarget(null);
              })
            }
          >
            Confirmar revocación
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(firewallPrompt)}
        title={
          firewallPrompt === 'apply'
            ? 'Autorizar regla en Firewall de Windows'
            : 'Retirar regla del Firewall de Windows'
        }
        description={
          firewallPrompt === 'apply'
            ? `Se configurará la regla entrante MesaCloudLocal-LAN-In exclusivamente para el perfil Red privada, subred local (LocalSubnet), protocolo TCP en el puerto ${state?.port ?? ''} y este ejecutable. Nunca se abre al perfil Público ni se desactiva el firewall.`
            : 'Se eliminará la regla entrante MesaCloudLocal-LAN-In del Firewall de Windows.'
        }
        busy={busy}
        onClose={() => setFirewallPrompt(null)}
      >
        <div className="dialog-actions">
          <Button variant="outline" disabled={busy} onClick={() => setFirewallPrompt(null)}>
            Cancelar
          </Button>
          <Button
            busy={busy}
            onClick={() =>
              firewallPrompt &&
              void runAction(async () => {
                const action = firewallPrompt;
                const fw = unwrap(await desktop().lanFirewall({ action, approved: true }));
                setFirewallPrompt(null);
                setState((prev) => (prev ? { ...prev, firewall: fw } : prev));
                setNotice(
                  action === 'apply'
                    ? 'Regla de red privada aplicada en el Firewall de Windows.'
                    : 'Regla retirada del Firewall de Windows.',
                );
              })
            }
          >
            Autorizar cambio en Firewall
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
