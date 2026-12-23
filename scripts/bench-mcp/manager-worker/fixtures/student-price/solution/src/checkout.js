import { priceOf } from './price.js';
import { receipt } from './receipt.js';

/** Charges an order: { plan, months, email, student }. */
export function checkout(order) {
  const amount = priceOf(order.plan, order.months, { student: order.student === true });
  return { amount, mail: receipt(order, amount) };
}
