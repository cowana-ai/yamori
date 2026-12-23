import { hoursWaiting } from './waiting.js';

/** The team's board: how many tickets are late (over 24 hours). */
export function lateCount(tickets, now) {
  return tickets.filter((ticket) => ticket.open && hoursWaiting(ticket, now) > 24).length;
}
