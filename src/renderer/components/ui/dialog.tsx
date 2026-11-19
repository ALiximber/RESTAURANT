import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from './button';

export function Dialog({ open, title, description, children, onClose, busy = false }: {
  open: boolean; title: string; description?: string; children: ReactNode; onClose: () => void; busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null); const id = useId();
  useEffect(() => {
    const element = ref.current;
    if (!element || !open) return;
    const previous = document.activeElement;
    element.showModal();
    return () => { element.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [open]);
  return <dialog ref={ref} className="ds-dialog" aria-labelledby={`${id}-title`} aria-describedby={description ? `${id}-description` : undefined} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="dialog-heading"><h2 id={`${id}-title`}>{title}</h2><Button variant="ghost" size="icon" disabled={busy} onClick={onClose} aria-label="Cerrar diálogo"><X size={20} /></Button></div>
    {description && <p id={`${id}-description`} className="dialog-description">{description}</p>}{open && children}
  </dialog>;
}
