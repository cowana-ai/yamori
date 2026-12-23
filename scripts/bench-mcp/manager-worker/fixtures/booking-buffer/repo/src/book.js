import { confirmation } from './notify.js';
import { isFree } from './slots.js';

/** Books a room when it is free; the list of bookings is not changed. */
export function book(bookings, booking) {
  if (!isFree(bookings, booking.start, booking.end)) return { booked: false, bookings };
  return { booked: true, bookings: [...bookings, booking], mail: confirmation(booking) };
}
