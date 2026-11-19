import type { Restaurant } from '../../shared/contracts';
export function formatDateTime(value: string, preferences: Pick<Restaurant, 'timezone' | 'dateFormat'> | null) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('es-MX', { timeZone: preferences?.timezone ?? 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value)).map(part => [part.type, part.value]));
  const date = preferences?.dateFormat === 'yyyy-MM-dd' ? `${parts.year}-${parts.month}-${parts.day}` : `${parts.day}/${parts.month}/${parts.year}`;
  return `${date} ${parts.hour}:${parts.minute}`;
}
