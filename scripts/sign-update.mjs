import { readFile, writeFile, mkdir, copyFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { resolve, basename, sep } from 'node:path';
import { valid } from 'semver';

// Offline signing tool. Private keys must remain outside the feed and packaged resources.
const [installerArg, outputArg, version, channel, minimumVersion, keyArg] = process.argv.slice(2);
if (!installerArg || !outputArg || !keyArg || !valid(version) || !valid(minimumVersion) || !['stable', 'beta'].includes(channel)) throw new Error('Uso: node scripts/sign-update.mjs <exe> <feed-dir> <version> <stable|beta> <minimum-version> <private-key-path>');
const installer = resolve(installerArg); const output = resolve(outputArg); const keyPath = resolve(keyArg);
if (keyPath.startsWith(output + sep)) throw new Error('La clave privada no puede estar en el directorio de distribución.');
const filename = basename(installer); if (!/^[a-zA-Z0-9._-]+\.exe$/.test(filename)) throw new Error('Nombre de instalador inválido.');
const digest = createHash('sha512'); for await (const chunk of createReadStream(installer)) digest.update(chunk);
const sha512 = digest.digest('base64'); const size = (await stat(installer)).size;
const payload = Buffer.from(JSON.stringify({ version, channel, filename, sha512, size, minimumVersion }));
const privateKey = createPrivateKey(await readFile(keyPath)); if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Se requiere Ed25519.');
const signature = sign(null, payload, privateKey).toString('base64');
await mkdir(output, { recursive: true });
if (resolve(output, filename) !== installer) await copyFile(installer, resolve(output, filename));
await writeFile(resolve(output, channel === 'stable' ? 'latest.yml' : 'beta.yml'), `version: ${version}\nfiles:\n  - url: ${filename}\n    sha512: ${sha512}\n    size: ${size}\npath: ${filename}\nsha512: ${sha512}\nreleaseDate: '${new Date().toISOString()}'\n`);
await writeFile(resolve(output, 'manifest.json'), JSON.stringify({ payload: payload.toString('base64'), signature }, null, 2));
console.log(`Feed ${channel} firmado y preparado localmente en ${output}. No se publicó ningún archivo.`);
