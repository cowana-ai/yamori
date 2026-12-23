/** Whether a room is free from start to end (minutes since midnight). Nothing is free when closed. */
export function isFree(bookings, start, end, closed = false) {
  if (closed) return false;
  return bookings.every((one) => end <= one.start || start >= one.end);
}
