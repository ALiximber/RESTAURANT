import type { ButtonHTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';
import { LoaderCircle } from 'lucide-react';

// Local shadcn-style component: native semantics, variants and owned source.
const buttonVariants = cva('button', {
  variants: {
    variant: { default: 'button-primary', outline: 'button-outline', ghost: 'button-ghost', danger: 'button-danger' },
    size: { default: '', icon: 'button-icon', touch: 'button-touch' },
  },
  defaultVariants: { variant: 'default', size: 'default' },
});
type Props = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants> & { busy?: boolean };
export function Button({ className, variant, size, type = 'button', busy = false, disabled, children, ...props }: Props) {
  return <button type={type} className={cn(buttonVariants({ variant, size }), className)} disabled={disabled || busy} aria-busy={busy} {...props}>{busy && <LoaderCircle className="spin" size={18} aria-hidden="true" />}{children}</button>;
}
