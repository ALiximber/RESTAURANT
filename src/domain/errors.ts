import type { ErrorCode } from '../shared/contracts';
export class AppError extends Error {
  constructor(public readonly code: ErrorCode, message: string) { super(message); }
}
