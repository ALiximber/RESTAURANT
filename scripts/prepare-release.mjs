import { readFile } from 'node:fs/promises';
import { build, Platform, Arch } from 'electron-builder';
const config = JSON.parse(await readFile('config/updates.json', 'utf8'));
const channel = process.argv[2] ?? 'stable';
if (!['stable', 'beta'].includes(channel) || !config.enabled || config.mode !== 'production' || !config.publisherSubjects?.length || !config.publicKeyPem) throw new Error('Configura feeds, clave pública y firmantes de producción antes de preparar la distribución.');
if (!Object.values(config.feeds).every(url => new URL(url).protocol === 'https:')) throw new Error('Los feeds comerciales requieren HTTPS.');
await build({ targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), publish: 'never', config: {
  extends: './electron-builder.yml', forceCodeSigning: true,
  publish: [{ provider: 'generic', url: config.feeds[channel], channel: channel === 'stable' ? 'latest' : 'beta' }],
  win: { publisherName: config.publisherSubjects },
} });
console.log('Paquete firmado preparado localmente. Falta firmar manifest.json y autorizar su publicación.');
