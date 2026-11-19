import { z } from 'zod';

const name = z.string().trim().min(1).max(100);
const cents = z.number().int().min(0).max(999999999);
const identity = { id: z.string().uuid(), version: z.number().int().nonnegative() };
export const icons = ['🍽️', '🍔', '🌮', '🥤', '🍰', '☕', '🥗'] as const;
export const categorySchema = z
  .object({
    ...identity,
    name,
    icon: z.enum(icons),
    position: z.number().int().min(0).max(99999),
    active: z.boolean(),
  })
  .strict();
const options = z
  .array(z.object({ name, cents }).strict())
  .max(32)
  .refine((items) => new Set(items.map((item) => item.name.toLowerCase())).size === items.length);
export const productSchema = z
  .object({
    ...identity,
    name,
    description: z.string().trim().max(1000),
    categoryId: z.string().uuid(),
    sku: z.string().trim().toUpperCase().min(1).max(64),
    price: cents,
    taxRate: z.number().int().min(0).max(10000).nullable().optional(),
    active: z.boolean(),
    available: z.boolean(),
    image: z
      .string()
      .max(180000)
      .regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/)
      .nullable(),
    variants: options,
    extras: options,
  })
  .strict();
export const filterSchema = z
  .object({
    favorites: z.array(z.string().uuid()).max(500).optional(),
    search: z.string().trim().max(100),
    category: z.string().uuid().or(z.literal('')),
    status: z.enum(['all', 'active', 'inactive', 'available']),
    page: z.number().int().min(0).max(1000000),
  })
  .strict();
export type Category = z.infer<typeof categorySchema>;
export type Product = z.infer<typeof productSchema>;
export type CatalogFilter = z.infer<typeof filterSchema>;
export interface CatalogPage {
  categories: Category[];
  products: Product[];
  total: number;
}
export const pageSize = 20;
