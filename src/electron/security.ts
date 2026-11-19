import { ZodError } from 'zod';
import { AppError } from '../domain/errors';
import type { Result } from '../shared/contracts';

export function isTrustedSender(senderUrl: string, trustedUrl: string, isMainFrame: boolean): boolean {
  if (!isMainFrame) return false;
  try {
    const sender = new URL(senderUrl);
    const trusted = new URL(trustedUrl);
    sender.hash = ''; trusted.hash = '';
    return sender.href === trusted.href;
  } catch { return false; }
}
export function safeResult<T>(operation: () => T, log: (error: unknown) => void): Result<T> {
  try { return { ok: true, data: operation() }; }
  catch (error) {
    if (error instanceof ZodError) return { ok: false, error: { code: 'VALIDATION', message: 'Revisa los campos. Hay datos inválidos o demasiado largos.' } };
    if (error instanceof AppError) return { ok: false, error: { code: error.code, message: error.message } };
    log(error);
    return { ok: false, error: { code: 'INTERNAL', message: 'No se pudo completar la operación. Tus datos no fueron reemplazados. Consulta el registro de errores.' } };
  }
}
export async function safeAsyncResult<T>(operation: () => Promise<T>, log: (error: unknown) => void): Promise<Result<T>> {
  try { return { ok: true, data: await operation() }; }
  catch (error) { return safeResult(() => { throw error; }, log); }
}
