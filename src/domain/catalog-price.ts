import type { Product } from '../shared/catalog';
import { AppError } from './errors';
import { sumCents } from './money';

/** Unit price before discounts and taxes. A variant replaces the base price. */
export function catalogUnitPrice(product: Pick<Product,'variants'|'extras'|'price'>, variant: string | null, extras: readonly string[]): number {
  if (new Set(extras).size !== extras.length) throw new AppError('VALIDATION', 'Complemento repetido.');
  function priceOf(options: Product['variants'], name: string) {
    const option = options.find(item => item.name === name);
    if (!option) throw new AppError('VALIDATION', 'Opción de producto desconocida.');
    return option.cents;
  }
  return sumCents([variant === null ? product.price : priceOf(product.variants, variant),
    ...extras.map(name => priceOf(product.extras, name))]);
}
