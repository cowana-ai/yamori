import { hoursWaiting } from './waiting.js';

/** The open tickets, in the order to answer them: those waiting for us, urgent first, longest wait first. */
export function answerOrder(tickets, now) {
  const rank = (ticket) => (ticket.waitingOn === 'customer' ? 2 : 0) + (ticket.urgent ? 0 : 1);
  return tickets
    .filter((ticket) => ticket.open)
    .sort((a, b) => rank(a) - rank(b) || hoursWaiting(b, now) - hoursWaiting(a, now));
}
