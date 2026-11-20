import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { randomBytes } from 'node:crypto';

export default defineConfig(({ command }) => {
  const nonce = randomBytes(24).toString('base64');
  return {
    base: './',
    html: command === 'serve' ? { cspNonce: nonce } : undefined,
    plugins: [react(), tailwindcss(), {
      name: 'mesacloud-csp',
      transformIndexHtml: {
        order: 'post',
        handler: html => command === 'serve'
          ? html.replace("script-src 'self'", `script-src 'self' 'nonce-${nonce}'`)
          : html.replace("connect-src 'self' ws://127.0.0.1:5173", "connect-src 'none'"),
      },
    }],
    build: { outDir: 'dist/renderer', emptyOutDir: true },
    optimizeDeps: { entries: ['index.html'] },
    server: {
      host: '127.0.0.1', port: 5173, strictPort: true,
      watch: { ignored: ['**/artifacts/**', '**/release/**', '**/dist/**', '**/playwright-report/**', '**/test-results/**'] },
    },
  };
});
