/** Offline timezone lookup from coordinates. No request leaves the server. */

// The "all" data set keeps zones that differed before 1970, which matters for older births.
import { find } from 'geo-tz/all';

export function timezoneAt(lat: number, lng: number): string | null {
  const zones = find(lat, lng);
  // Xinjiang returns two zones. Birth records there use official Beijing time.
  const zone = zones.includes('Asia/Shanghai') ? 'Asia/Shanghai' : zones[0];
  if (!zone) return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}
