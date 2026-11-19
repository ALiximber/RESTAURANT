import { useState, type FormEvent } from 'react';
import { Store, ShieldCheck } from 'lucide-react';
import { restaurantInputSchema, type RestaurantInput, type SystemStatus } from '../../../shared/contracts';
import { desktop, unwrap } from '../../lib/api';
import { messageOf, useAuth } from '../auth/auth-boundary';
import { Field, SelectField, TextAreaField } from '../../components/ui/field';
import { Button } from '../../components/ui/button';
import { Notification } from '../../components/ui/notification';

const timezones = [['America/Mexico_City', 'Ciudad de México'], ['America/Cancun', 'Cancún'], ['America/Tijuana', 'Tijuana'], ['America/Hermosillo', 'Hermosillo'], ['America/Mazatlan', 'Mazatlán'], ['America/Chihuahua', 'Chihuahua']] as const;
export function RestaurantForm({ status, onSaved }: { status: SystemStatus; onSaved: (restaurant: NonNullable<SystemStatus['restaurant']>) => void }) {
  const { identity } = useAuth(); const restaurant = status.restaurant;
  const canWrite = identity.permissions.includes('restaurant.write');
  const [fields, setFields] = useState<RestaurantInput>({ name: restaurant?.name ?? '', address: restaurant?.address ?? '', phone: restaurant?.phone ?? '', timezone: restaurant?.timezone ?? 'America/Mexico_City', expectedVersion: restaurant?.version ?? 0, receiptFooter: restaurant?.receiptFooter ?? '', hours: restaurant?.hours ?? '', taxBps: restaurant?.taxBps ?? 0, taxIncluded: restaurant?.taxIncluded ?? true, dateFormat: restaurant?.dateFormat ?? 'dd/MM/yyyy' });
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState(''); const [error, setError] = useState('');
  const update = <K extends keyof RestaurantInput>(key: K, value: RestaurantInput[K]) => { setFields(current => ({ ...current, [key]: value })); setMessage(''); setError(''); };
  async function save(event: FormEvent) {
    event.preventDefault(); setMessage(''); setError('');
    const parsed = restaurantInputSchema.safeParse(fields); if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? 'Revisa los datos.'); return; }
    setBusy(true); try { const result = unwrap(await desktop().saveRestaurant(parsed.data)); onSaved(result); setFields({ ...parsed.data, expectedVersion: result.version }); setMessage('Los datos de tu establecimiento se guardaron correctamente.'); } catch (caught) { setError(messageOf(caught)); } finally { setBusy(false); }
  }
  return <><div className="page-heading"><div><div className="eyebrow">CONFIGURACIÓN GENERAL</div><h1>Mi establecimiento</h1><p>La información de tu negocio, guardada en este equipo.</p></div><span className="pill"><Store size={16} />Local Caja</span></div>{!canWrite && <Notification>Tu rol permite consultar esta información. Solo un propietario puede modificarla.</Notification>}<div className="settings-layout"><form className="panel form-panel" onSubmit={event => void save(event)}><div className="panel-heading"><div><h2>Información del negocio</h2><p>Los cambios se registran con tu usuario.</p></div><Store size={24} /></div><fieldset disabled={busy || !canWrite}>
    <Field label="Nombre comercial" autoComplete="organization" required minLength={2} maxLength={100} value={fields.name} onChange={event => update('name', event.target.value)} />
    <TextAreaField label="Dirección" autoComplete="street-address" maxLength={250} rows={3} value={fields.address} onChange={event => update('address', event.target.value)} />
    <div className="form-grid"><Field label="Teléfono" type="tel" autoComplete="tel" maxLength={30} value={fields.phone} onChange={event => update('phone', event.target.value)} /><Field label="Moneda" value="MXN · Peso mexicano" readOnly /></div>
    <SelectField label="Zona horaria" value={fields.timezone} onChange={event => update('timezone', event.target.value as RestaurantInput['timezone'])}>{timezones.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</SelectField>
    <SelectField label="Formato de fecha" value={fields.dateFormat} onChange={event => update('dateFormat', event.target.value as RestaurantInput['dateFormat'])}><option value="dd/MM/yyyy">Día / mes / año</option><option value="yyyy-MM-dd">Año-mes-día</option></SelectField>
    <TextAreaField label="Horarios de atención" maxLength={400} rows={2} hint="Texto informativo. Ejemplo: lunes a sábado de 9:00 a 20:00." value={fields.hours} onChange={event => update('hours', event.target.value)} />
    <TextAreaField label="Mensaje al pie del ticket" maxLength={200} rows={2} hint="Se utilizará cuando esté disponible el módulo de impresión." value={fields.receiptFooter} onChange={event => update('receiptFooter', event.target.value)} />
    <div className="form-grid"><SelectField label="Tasa de impuesto" value={fields.taxBps} onChange={event => update('taxBps', Number(event.target.value))}><option value={0}>0 % / por configurar</option><option value={800}>8 %</option><option value={1600}>16 %</option>{![0, 800, 1600].includes(fields.taxBps ?? 0) && <option value={fields.taxBps}>{(fields.taxBps ?? 0) / 100} %</option>}</SelectField><SelectField label="Tratamiento del impuesto" value={fields.taxIncluded ? 'included' : 'added'} onChange={event => update('taxIncluded', event.target.value === 'included')}><option value="included">Incluido en el precio</option><option value="added">Se agrega al precio</option></SelectField></div>
    </fieldset>{error && <Notification tone="error">{error}</Notification>}{message && <Notification tone="success">{message}</Notification>}<div className="form-actions"><span>El nombre comercial es obligatorio</span>{canWrite && <Button type="submit" busy={busy}>Guardar cambios</Button>}</div></form><aside className="settings-notes"><div className="panel note-panel"><ShieldCheck size={26} /><h3>Acceso controlado</h3><p>Tu sesión y tus permisos se comprueban antes de cada cambio. La información anterior se conserva al actualizar la aplicación.</p><div className="note-divider" /><h3>Preparando la operación</h3><p>El impuesto y el texto del ticket se guardan como configuración. Los cálculos de venta y la impresión aún no están implementados.</p><p>Logotipo e impresoras se incorporarán con el módulo de tickets.</p></div></aside></div></>;
}
