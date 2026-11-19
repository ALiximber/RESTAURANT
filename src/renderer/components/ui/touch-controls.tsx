import { Minus, Plus } from 'lucide-react';
import { Button } from './button';
export function QuantityStepper({ value, onChange, min = 1, max = 999, disabled = false, label = 'Cantidad' }: {
  value: number; onChange: (value: number) => void; min?: number; max?: number; disabled?: boolean; label?: string;
}) {
  return <div className="quantity-stepper" role="group" aria-label={label}><Button size="touch" variant="outline" aria-label={`Disminuir ${label.toLowerCase()}`} disabled={disabled || value <= min} onClick={() => onChange(Math.max(min, value - 1))}><Minus size={22} /></Button><output aria-label={label} aria-live="polite">{value}</output><Button size="touch" variant="outline" aria-label={`Aumentar ${label.toLowerCase()}`} disabled={disabled || value >= max} onClick={() => onChange(Math.min(max, value + 1))}><Plus size={22} /></Button></div>;
}
export function ProductTile({ name, priceCents, disabled, onSelect }: { name: string; priceCents: number; disabled?: boolean; onSelect: () => void }) {
  return <button className="product-tile" disabled={disabled} onClick={onSelect}><strong>{name}</strong><span>{new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(priceCents / 100)}</span>{disabled && <small>No disponible</small>}</button>;
}
