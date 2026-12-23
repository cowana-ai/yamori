/** Whether a room is free from start to end (minutes since midnight). */
export function isFree(bookings, start, end) {
  return bookings.every((one) => end <= one.start || start >= one.end);
}
