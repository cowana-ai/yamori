import { priceOf } from './price.js';
import { receipt } from './receipt.js';

/** Charges an order: { plan, months, email }. */
export function checkout(order) {
  const amount = priceOf(order.plan, order.months);
  return { amount, mail: receipt(order, amount) };
}
