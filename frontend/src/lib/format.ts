/** "12m 30s" — the duration format used across the dashboard, analytics and live session. */
export const formatDuration = (seconds: number): string =>
  `${Math.floor(seconds / 60)}m ${seconds % 60}s`;

/** Full date + time, in the viewer's locale. */
export const formatDateTime = (iso: string): string =>
  new Date(iso).toLocaleDateString(undefined, {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
