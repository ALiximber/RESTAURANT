import type { DesktopApi, Result } from '../../shared/contracts';
import { createBrowserDesktopApi } from './lan-browser-client';

let lanApiSingleton: DesktopApi | null = null;

export function isSecondaryLanClient(): boolean {
  return typeof window !== 'undefined' && !window.mesaCloud && window.location.protocol === 'https:';
}

export function desktop(): DesktopApi {
  if (window.mesaCloud) return window.mesaCloud;
  if (isSecondaryLanClient()) {
    lanApiSingleton ??= createBrowserDesktopApi();
    return lanApiSingleton;
  }
  if (typeof window !== 'undefined' && window.location.port === '5173') {
    throw new Error(
      'El puerto 5173 es exclusivo del servidor interno de desarrollo de Electron. Para conectar un navegador o tablet secundaria, activa primero "Red local" en la ventana de MesaCloud Local y abre la dirección https://<IP>:8443 que aparece ahí.',
    );
  }
  throw new Error(
    'Abre MesaCloud Local desde la aplicación de escritorio o mediante una dirección HTTPS verificada de tu red local.',
  );
}

export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) {
    if (result.error.code === 'UNAUTHENTICATED' || result.error.code === 'PASSWORD_CHANGE_REQUIRED') {
      window.dispatchEvent(new Event('mesacloud-session'));
    }
    throw new Error(result.error.message);
  }
  return result.data;
}
