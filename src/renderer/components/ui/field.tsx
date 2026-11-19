import { useId, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes, type ReactNode } from 'react';

type Common = { label: string; hint?: string; error?: string };
export function Field({ label, hint, error, id: suppliedId, ...props }: Common & InputHTMLAttributes<HTMLInputElement>) {
  const generatedId = useId(); const id = suppliedId ?? generatedId;
  return <div className="field"><label htmlFor={id}>{label}</label><input {...props} id={id} aria-invalid={Boolean(error)} aria-describedby={error || hint ? `${id}-help` : undefined} />{(error || hint) && <p id={`${id}-help`} className={error ? 'field-error' : 'field-hint'}>{error ?? hint}</p>}</div>;
}
export function SelectField({ label, hint, error, children, ...props }: Common & SelectHTMLAttributes<HTMLSelectElement> & { children: ReactNode }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label><select {...props} id={id} aria-invalid={Boolean(error)} aria-describedby={error || hint ? `${id}-help` : undefined}>{children}</select>{(error || hint) && <p id={`${id}-help`} className={error ? 'field-error' : 'field-hint'}>{error ?? hint}</p>}</div>;
}
export function TextAreaField({ label, hint, error, ...props }: Common & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label><textarea {...props} id={id} aria-invalid={Boolean(error)} aria-describedby={error || hint ? `${id}-help` : undefined} />{(error || hint) && <p id={`${id}-help`} className={error ? 'field-error' : 'field-hint'}>{error ?? hint}</p>}</div>;
}
