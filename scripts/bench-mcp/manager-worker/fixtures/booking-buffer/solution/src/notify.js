const clock = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** The mail a guest gets. */
export function confirmation(booking) {
  return `Your room is booked from ${clock(booking.start)} to ${clock(booking.end)}.`;
}
