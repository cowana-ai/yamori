import { hoursWaiting } from './waiting.js';

/** The open tickets, in the order to answer them. */
export function answerOrder(tickets, now) {
  return tickets
    .filter((ticket) => ticket.open)
    .sort((a, b) => hoursWaiting(b, now) - hoursWaiting(a, now));
}
