import { gt } from 'semver';
import type { UpdateState, UpdateChannel, SignedRelease } from '../shared/updates';
import type { UpdateConfig } from '../infrastructure/updates/trust';
import { verifyManifest } from '../infrastructure/updates/trust';
import { AppError } from '../domain/errors';
import type { OperationGate } from './operation-gate';

export interface UpdateInfo { version: string; files: { url: string; sha512: string; size?: number }[] }
export interface UpdateEngine {
  check(): Promise<UpdateInfo | null>;
  download(progress: (percent: number) => void): Promise<string>;
  install(): void;
}
export interface UpdateDependencies {
  engine: (channel: UpdateChannel, url: string, onError: (error: unknown) => void) => UpdateEngine;
  manifest: (url: string) => Promise<string>;
  verifyFile: (path: string, release: SignedRelease) => Promise<void>;
  backup: (version: string) => Promise<string>;
  saveChannel: (channel: UpdateChannel, actorId: string) => void;
  log: (error: unknown) => void;
}
export class UpdateService {
  private state: UpdateState; private engine?: UpdateEngine; private release?: SignedRelease; private path?: string; private unlock?: () => void;
  private preparing = false; private preparationError: unknown;
  constructor(private readonly config: UpdateConfig, version: string, channel: UpdateChannel, private readonly gate: OperationGate, private readonly deps: UpdateDependencies) {
    this.state = { phase: config.enabled ? 'idle' : 'disabled', channel, currentVersion: version, availableVersion: null, percent: 0, message: config.enabled ? 'Busca nuevas versiones cuando tengas conexión.' : 'La distribución de actualizaciones aún no está configurada. La operación local sigue disponible.' };
  }
  status(): UpdateState { return { ...this.state }; }
  private assertIdle() {
    if (!this.config.enabled) throw new AppError('CONFLICT', 'Las actualizaciones no están configuradas.');
    if (['checking', 'downloading', 'installing'].includes(this.state.phase)) throw new AppError('CONFLICT', 'Ya hay una operación de actualización en curso.');
  }
  private fail(error: unknown) {
    this.deps.log(error); this.unlock?.(); this.unlock = undefined;
    this.state = { ...this.state, phase: 'error', percent: 0, message: 'No se pudo completar o verificar la actualización. Puedes seguir trabajando e intentar de nuevo. Consulta el registro local.' };
  }
  channel(channel: UpdateChannel, actorId: string): UpdateState {
    this.assertIdle(); this.deps.saveChannel(channel, actorId); this.release = undefined; this.path = undefined; this.engine = undefined;
    this.state = { ...this.state, channel, phase: 'idle', availableVersion: null, percent: 0, message: 'Canal cambiado. Busca actualizaciones para este canal.' }; return this.status();
  }
  async check(): Promise<UpdateState> {
    this.assertIdle(); if (this.state.phase === 'ready') return this.status();
    this.state = { ...this.state, phase: 'checking', message: 'Buscando una versión firmada…' };
    try {
      const url = this.config.feeds[this.state.channel].replace(/\/?$/, '/');
      const release = verifyManifest(await this.deps.manifest(`${url}manifest.json`), this.config.publicKeyPem, this.state.channel, this.state.currentVersion);
      if (!gt(release.version, this.state.currentVersion)) { this.state = { ...this.state, phase: 'current', availableVersion: null, message: 'Ya tienes la versión disponible en este canal.' }; return this.status(); }
      const engine = this.deps.engine(this.state.channel, url, error => {
        if (this.engine !== engine) return;
        // Keep writes blocked until an in-flight verification/backup has settled.
        if (this.preparing) this.preparationError = error ?? new Error('Error del instalador');
        else this.fail(error);
      });
      this.engine = engine; const info = await engine.check();
      if (!info || info.version !== release.version || info.files.length !== 1 || info.files[0]?.url !== release.filename || info.files[0]?.sha512 !== release.sha512 || info.files[0]?.size !== release.size) throw new Error('Los metadatos del proveedor no coinciden con el manifiesto firmado.');
      this.release = release; this.path = undefined;
      this.state = { ...this.state, phase: 'available', availableVersion: release.version, percent: 0, message: 'Hay una nueva versión disponible. Puedes descargarla sin interrumpir la operación.' };
    } catch (error) { this.fail(error); }
    return this.status();
  }
  async download(): Promise<UpdateState> {
    this.assertIdle(); if (this.state.phase !== 'available' || !this.engine || !this.release) throw new AppError('CONFLICT', 'Busca y verifica una actualización antes de descargar.');
    this.state = { ...this.state, phase: 'downloading', percent: 0, message: 'Descargando y verificando el instalador…' };
    try {
      const path = await this.engine.download(percent => { this.state.percent = Math.max(0, Math.min(100, percent)); });
      await this.deps.verifyFile(path, this.release); this.path = path;
      this.state = { ...this.state, phase: 'ready', percent: 100, message: 'Descarga verificada. Se instalará solo cuando autorices el reinicio.' };
    } catch (error) { this.fail(error); }
    return this.status();
  }
  async install(version: string, authorize: () => void): Promise<UpdateState> {
    authorize(); this.assertIdle();
    if (this.state.phase !== 'ready' || !this.release || !this.path || !this.engine || this.release.version !== version) throw new AppError('CONFLICT', 'La actualización autorizada ya no coincide con la descarga.');
    this.unlock = this.gate.enterMaintenance();
    this.preparing = true; this.preparationError = undefined;
    this.state = { ...this.state, phase: 'installing', message: 'Validando el instalador y creando un respaldo antes del reinicio…' };
    try {
      await this.deps.verifyFile(this.path, this.release); // Recheck cached bytes and Authenticode immediately before installation.
      if (this.preparationError) throw this.preparationError;
      await this.deps.backup(version);
      if (this.preparationError) throw this.preparationError;
      authorize(); this.preparing = false;
      this.engine.install();
    } catch (error) { this.fail(error); }
    finally { this.preparing = false; }
    return this.status();
  }
}
