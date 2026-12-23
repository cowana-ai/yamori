const clock = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** The mail a guest gets. */
export function confirmation(booking) {
  return `Booked! ${clock(booking.start)}–${clock(booking.end)}, please leave 15 minutes for cleaning.`;
}
