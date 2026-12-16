// Operating hours: every day 4:30 p.m.–11:10 p.m. local time (confirmed by the owner, 16 Dec 2026).
// The server runs with TZ=America/Bogota (see Dockerfile).
const OPEN_MINUTE = 16 * 60 + 30;
const CLOSE_MINUTE = 23 * 60 + 10;

export function isOpen(date: Date): boolean {
  const minute = date.getHours() * 60 + date.getMinutes();
  return minute >= OPEN_MINUTE && minute < CLOSE_MINUTE;
}

export function hoursText(): string {
  return "Atendemos todos los días de 4:30 p.m. a 11:10 p.m.";
}
