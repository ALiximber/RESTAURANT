import type { ReactNode } from 'react';
import { CheckCircle2, CircleAlert, Info, X } from 'lucide-react';
import { Button } from './button';

export function Notification({ tone = 'info', children, onDismiss }: { tone?: 'info' | 'success' | 'error'; children: ReactNode; onDismiss?: () => void }) {
  const Icon = tone === 'error' ? CircleAlert : tone === 'success' ? CheckCircle2 : Info;
  return <div className={`notification notification-${tone}`} role={tone === 'error' ? 'alert' : 'status'} aria-atomic="true"><Icon size={20} /><div>{children}</div>{onDismiss && <Button variant="ghost" size="icon" aria-label="Cerrar aviso" onClick={onDismiss}><X size={18} /></Button>}</div>;
}
