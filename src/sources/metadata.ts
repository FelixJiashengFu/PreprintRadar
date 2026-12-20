/** Shared checks for external metadata. Never turn a missing date into a new recommendation. */
export function validDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return;
  if (!Number.isFinite(Date.parse(value))) return;
  const day = value.slice(0, 10);
  if (new Date(day).toISOString().slice(0, 10) === day) return value;
}

/** The upstream filters work in whole UTC days or minutes. Apply the exact interval locally. */
export function within(iso: string, from?: Date, to?: Date) {
  const time = Date.parse(iso);
  return (!from || time >= from.getTime()) && (!to || time <= to.getTime());
}

export function webUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !/^https?:\/\//i.test(raw)) return;
  try {
    const url = new URL(raw);
    if (!url.username && !url.password) return url.href;
  } catch {
    // A malformed link should not discard a valid paper.
  }
}
