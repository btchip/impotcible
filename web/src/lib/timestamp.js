// Creation timestamp of a proof. Taken from the prover's clock (so the prover
// may choose it), then bound to the proof as public inputs (created_at and
// created_zone): holders of the proof cannot change it.
//
// Stored as the generating computer's local wall time with its UTC offset
// (RFC 3339, e.g. "2026-12-06T15:42:10+01:00") plus its IANA time zone name,
// so it is always displayed as it read on that computer.

const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})([+-])(\d{2}):(\d{2})$/;
const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Local timestamp of this computer: { createdAt, timeZone }. */
export function localStamp(date = new Date()) {
  return {
    createdAt: stampFromParts(Math.floor(date.getTime() / 1000), -date.getTimezoneOffset()),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
  };
}

/** RFC 3339 string for a Unix time (seconds) seen at a UTC offset (minutes). */
export function stampFromParts(unixSeconds, offsetMinutes) {
  const d = new Date((unixSeconds + offsetMinutes * 60) * 1000); // wall time, read in UTC
  const sign = offsetMinutes < 0 ? '-' : '+';
  const off = Math.abs(offsetMinutes);
  return (
    `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` +
    `${sign}${pad(Math.floor(off / 60))}:${pad(off % 60)}`
  );
}

/** Parse a stored timestamp: { unixSeconds, offsetMinutes, wall: Date (wall time as UTC) } or null. */
export function parseStamp(createdAt) {
  const m = typeof createdAt === 'string' && ISO.exec(createdAt);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, sign, oh, om] = m;
  const offsetMinutes = (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om));
  if (Math.abs(offsetMinutes) > 18 * 60) return null;
  const wallMs = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  const wall = new Date(wallMs);
  // Reject impossible dates such as 2026-02-31.
  if (stampFromParts(wallMs / 1000 - offsetMinutes * 60, offsetMinutes) !== createdAt) return null;
  return { unixSeconds: wallMs / 1000 - offsetMinutes * 60, offsetMinutes, wall };
}
