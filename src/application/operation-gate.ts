import { AppError } from '../domain/errors';
export class OperationGate {
  private active = 0; private maintenance = false;
  constructor(private readonly blocker: () => string | null = () => null) {}
  assertWritable(): void {
    if (this.maintenance) throw new AppError('CONFLICT', 'El equipo está preparando una actualización. Espera a que termine.');
  }
  async run<T>(work: () => Promise<T>): Promise<T> {
    this.assertWritable();
    this.active++;
    try { return await work(); } finally { this.active--; }
  }
  enterMaintenance(): () => void {
    if (this.maintenance || this.active > 0) throw new AppError('CONFLICT', 'Hay operaciones en curso. Termínalas antes de actualizar.');
    const reason = this.blocker(); if (reason) throw new AppError('CONFLICT', reason);
    this.maintenance = true; return () => { this.maintenance = false; };
  }
}
