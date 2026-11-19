import { z } from 'zod';
export const updateChannelSchema = z.enum(['stable', 'beta']);
export type UpdateChannel = z.infer<typeof updateChannelSchema>;
export interface UpdateState {
  phase: 'disabled' | 'idle' | 'checking' | 'available' | 'current' | 'downloading' | 'ready' | 'installing' | 'error';
  channel: UpdateChannel; currentVersion: string; availableVersion: string | null; percent: number; message: string;
}
export const installUpdateSchema = z.object({ version: z.string().max(64), approved: z.literal(true) }).strict();
export const releaseSchema = z.object({
  version: z.string().max(64), channel: updateChannelSchema,
  filename: z.string().regex(/^[a-zA-Z0-9._-]+\.exe$/), sha512: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
  size: z.number().int().positive().max(2 * 1024 * 1024 * 1024),
  minimumVersion: z.string().max(64),
}).strict();
export type SignedRelease = z.infer<typeof releaseSchema>;
