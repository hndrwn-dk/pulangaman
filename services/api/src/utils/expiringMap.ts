export function dropExpired<V>(entries: Map<string, V>, isExpired: (entry: V) => boolean): void {
  for (const [key, entry] of entries) {
    if (isExpired(entry)) entries.delete(key);
  }
}

/** Clears out entries whose key never comes back. */
export function dropExpiredEveryMinute<V>(
  entries: Map<string, V>,
  isExpired: (entry: V) => boolean,
): void {
  setInterval(() => dropExpired(entries, isExpired), 60_000).unref();
}
