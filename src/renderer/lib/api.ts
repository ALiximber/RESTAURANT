import type { Result } from '../../shared/contracts';
export function desktop() {
  if (!window.mesaCloud) throw new Error('Abre MesaCloud Local desde la aplicación de escritorio. La conexión local no está disponible en un navegador independiente.');
  return window.mesaCloud;
}
export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) {
    if (result.error.code === 'UNAUTHENTICATED' || result.error.code === 'PASSWORD_CHANGE_REQUIRED') window.dispatchEvent(new Event('mesacloud-session'));
    throw new Error(result.error.message);
  }
  return result.data;
}
