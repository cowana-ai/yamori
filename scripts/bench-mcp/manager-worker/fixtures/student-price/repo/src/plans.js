const PLANS = { basic: 1099, pro: 2499 };

export function loadPlan(id) {
  if (!PLANS[id]) throw new Error(`No plan ${id}`);
  return { id, monthly: PLANS[id] };
}
