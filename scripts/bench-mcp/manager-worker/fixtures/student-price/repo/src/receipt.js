export function receipt(order, amount) {
  return { to: order.email, body: `You paid $${(amount / 100).toFixed(2)} for ${order.months} months of ${order.plan}.` };
}
