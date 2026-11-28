import { z } from 'zod';
export const roleSchema = z.enum(['owner', 'manager', 'cashier', 'waiter', 'cook']);
export type Role = z.infer<typeof roleSchema>;
export const roleLabels: Record<Role, string> = { owner: 'Propietario', manager: 'Gerente', cashier: 'Cajero', waiter: 'Mesero', cook: 'Cocinero' };
export const permissions = ['lan.manage','prep.read','prep.send','prep.cook','prep.serve','prep.manage','floor.read','floor.serve','floor.manage','cash.work','cash.supervise','orders.work','orders.supervise','catalog.manage', 'workspace.read', 'restaurant.write', 'users.read', 'users.manage', 'system.read', 'audit.read', 'updates.manage'] as const;
export type Permission = typeof permissions[number];
export const usernameSchema = z.string().trim().toLowerCase().min(3).max(40).regex(/^[a-z0-9._-]+$/, 'Usa letras sin acentos, números, punto, guion o guion bajo.');
export const passwordSchema = z.string().min(12, 'Usa al menos 12 caracteres.').max(128, 'Usa como máximo 128 caracteres.');
export const bootstrapSchema = z.object({ displayName: z.string().trim().min(2).max(80), username: usernameSchema, password: passwordSchema }).strict();
export const loginSchema = z.object({ username: usernameSchema, password: z.string().min(1).max(128) }).strict();
export const saveUserSchema = z.object({
  id: z.string().uuid().optional(), displayName: z.string().trim().min(2).max(80), username: usernameSchema,
  role: roleSchema, active: z.boolean(), expectedVersion: z.number().int().nonnegative(), password: passwordSchema.optional(),
}).strict();
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema }).strict();
export type BootstrapInput = z.infer<typeof bootstrapSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type SaveUserInput = z.infer<typeof saveUserSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export interface UserSummary { id: string; displayName: string; username: string; role: Role; active: boolean; version: number; mustChangePassword: boolean }
export interface Identity { user: UserSummary; permissions: Permission[]; expiresAt: string }
export interface AuthState { needsSetup: boolean; identity: Identity | null }
export const recoverSchema = z.object({ username: usernameSchema, key: z.string().trim().regex(/^[a-f0-9]{64}$/i), newPassword: passwordSchema }).strict();
export const rotateSchema = z.object({ currentPassword: loginSchema.shape.password }).strict();
export const auditCursorSchema = z.object({ createdAt: z.string().max(64), id: z.string().max(128) }).strict();
export type AuditCursor = z.infer<typeof auditCursorSchema>;
export type RecoveryInput = z.infer<typeof recoverSchema>;
export interface BootstrapResult extends AuthState { recoveryKey: string }
export interface AuditEntry { id: string; action: string; actor: string | null; actorId: string | null; entityId: string; detail: string; entityType: string; createdAt: string }
