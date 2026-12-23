const BUFFER = 15;

/** Whether a room is free from start to end (minutes since midnight), with time to clean on both sides. */
export function isFree(bookings, start, end) {
  return bookings.every((one) => end + BUFFER <= one.start || start >= one.end + BUFFER);
}
