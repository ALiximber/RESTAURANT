import { createPublicKey, verify, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import { releaseSchema, type SignedRelease, type UpdateChannel } from '../../shared/updates';
import { valid, gt, gte, prerelease } from 'semver';

export const updateConfigSchema = z.object({
  enabled: z.boolean(), mode: z.enum(['production', 'local-test']).default('production'),
  feeds: z.object({ stable: z.string(), beta: z.string() }),
  publicKeyPem: z.string(), publisherSubjects: z.array(z.string()), defaultChannel: z.enum(['stable', 'beta']).default('stable'),
}).strict();
export type UpdateConfig = z.infer<typeof updateConfigSchema>;
export const disabledConfig: UpdateConfig = { enabled: false, mode: 'production', feeds: { stable: '', beta: '' }, publicKeyPem: '', publisherSubjects: [], defaultChannel: 'stable' };
export function validateConfig(value: unknown, currentVersion: string, testProfile: boolean): UpdateConfig {
  const config = updateConfigSchema.parse(value);
  if (!config.enabled) return config;
  if (config.feeds.stable === config.feeds.beta) throw new Error('Producción y pruebas deben usar directorios de distribución distintos.');
  if (config.mode === 'local-test' && (!testProfile || !/^\d+\.\d+\.\d+-test\.\d+$/.test(currentVersion))) throw new Error('El modo de actualización de prueba exige versión -test y perfil aislado.');
  for (const url of Object.values(config.feeds)) {
    const parsed = new URL(url);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('El feed no admite secretos ni parámetros en URL.');
    if (config.mode === 'production' && parsed.protocol !== 'https:') throw new Error('Las actualizaciones comerciales requieren HTTPS.');
    if (config.mode === 'local-test' && (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1')) throw new Error('Las pruebas solo admiten loopback 127.0.0.1.');
  }
  if (config.mode === 'production' && !config.publisherSubjects.length) throw new Error('Falta configurar el firmante Authenticode.');
  if (createPublicKey(config.publicKeyPem).asymmetricKeyType !== 'ed25519') throw new Error('La clave de actualizaciones debe ser Ed25519.');
  return config;
}
export async function fetchManifest(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = (new URL(url).protocol === 'https:' ? httpsGet : httpGet)(url, { timeout: 15000, headers: { 'Cache-Control': 'no-cache' } }, response => {
      if (response.statusCode !== 200) { response.resume(); reject(new Error('No se pudo obtener el manifiesto. No se siguen redirecciones.')); return; }
      const chunks: Buffer[] = []; let size = 0;
      response.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 65536) { request.destroy(new Error('Manifiesto demasiado grande.')); return; } chunks.push(chunk); });
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('Tiempo de conexión agotado.'))); request.on('error', reject);
  });
}
export function verifyManifest(text: string, key: string, channel: UpdateChannel, currentVersion: string): SignedRelease {
  if (Buffer.byteLength(text) > 65536) throw new Error('Manifiesto demasiado grande.');
  const envelope = z.object({ payload: z.string().max(60000), signature: z.string().max(128) }).strict().parse(JSON.parse(text));
  const payload = Buffer.from(envelope.payload, 'base64');
  if (!verify(null, payload, createPublicKey(key), Buffer.from(envelope.signature, 'base64'))) throw new Error('Firma de actualización inválida.');
  const release = releaseSchema.parse(JSON.parse(payload.toString('utf8')));
  if (!valid(release.version) || !valid(release.minimumVersion) || !valid(currentVersion)) throw new Error('Versión inválida.');
  if (release.channel !== channel || (channel === 'stable' && prerelease(release.version))) throw new Error('El manifiesto pertenece a otro canal.');
  if (!gte(currentVersion, release.minimumVersion)) throw new Error('Esta actualización necesita una actualización intermedia.');
  if (gt(currentVersion, release.version)) throw new Error('No se admiten regresiones de versión.');
  return release;
}
export async function fileDigest(path: string, algorithm = 'sha512'): Promise<string> {
  const digest = createHash(algorithm);
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest(algorithm === 'sha512' ? 'base64' : 'hex');
}
export async function verifyInstaller(path: string, release: SignedRelease): Promise<void> {
  if ((await stat(path)).size !== release.size || await fileDigest(path) !== release.sha512) throw new Error('El instalador no coincide con la versión firmada.');
}
export async function verifyAuthenticode(path: string, subjects: string[]): Promise<void> {
  if (!subjects.length) throw new Error('No hay firmante autorizado.');
  // The file path is an environment value, never interpolated into shell source.
  const command = "$ErrorActionPreference='Stop'; $s=Get-AuthenticodeSignature -LiteralPath $env:MESACLOUD_VERIFY_FILE; @{Status=$s.Status.ToString(); Subject=$s.SignerCertificate.Subject} | ConvertTo-Json -Compress";
  const result = await new Promise<string>((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 30000, env: { ...process.env, MESACLOUD_VERIFY_FILE: path }, maxBuffer: 65536 }, (error, stdout) => error ? reject(error) : resolve(stdout)));
  const signature = JSON.parse(result.replace(/^\uFEFF/, '')) as { Status?: string; Subject?: string };
  if (signature.Status !== 'Valid' || !signature.Subject || !subjects.includes(signature.Subject)) throw new Error('La firma de Windows no pertenece a un firmante autorizado o no es válida.');
}
