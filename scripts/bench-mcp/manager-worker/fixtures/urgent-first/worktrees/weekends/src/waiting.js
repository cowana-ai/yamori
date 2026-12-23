const HOUR = 3600_000;

/** Hours a ticket has waited for an answer, weekends left out. */
export function hoursWaiting(ticket, now) {
  let hours = 0;
  for (let at = ticket.since; at + HOUR <= now; at += HOUR) if (new Date(at).getUTCDay() % 6 !== 0) hours++;
  return hours;
}
