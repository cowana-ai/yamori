const HOUR = 3600_000;

/** Hours a ticket has waited for an answer. */
export function hoursWaiting(ticket, now) {
  return Math.floor((now - ticket.since) / HOUR);
}
