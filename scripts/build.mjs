import { build as buildVite } from 'vite';
import { build } from 'esbuild';
import { mkdir, copyFile, readdir, access } from 'node:fs/promises';

export async function buildElectron() {
  await mkdir('dist/electron', { recursive: true });
  await build({
    entryPoints: ['src/electron/main.ts', 'src/electron/preload.ts'],
    bundle: true, platform: 'node', target: 'node22', format: 'cjs',
    outdir: 'dist/electron', outExtension: { '.js': '.cjs' },
    external: ['electron', 'electron-updater'], sourcemap: true,
  });
  await mkdir('dist/migrations', { recursive: true });
  for (const file of await readdir('src/infrastructure/database/migrations')) {
    if (/^\d{3}_[a-z_]+\.sql$/.test(file)) await copyFile(`src/infrastructure/database/migrations/${file}`, `dist/migrations/${file}`);
  }
  await mkdir('dist/config', { recursive: true });
  const config = await access('config/updates.json').then(() => 'config/updates.json').catch(() => 'config/updates.example.json');
  await copyFile(config, 'dist/config/updates.json');
}

if (process.argv[1]?.endsWith('build.mjs')) {
  await buildElectron();
  await buildVite();
}
