export type ContentKind = "live" | "vod" | "series"

export const CONTENT_KINDS: readonly ContentKind[] = ["live", "vod", "series"]

export const KINDS_CHANGED_EVENT = "xt:kinds-changed"

interface KindsEntry {
  type?: string
  disabledKinds?: unknown
}

export function isContentKind(value: unknown): value is ContentKind {
  return value === "live" || value === "vod" || value === "series"
}

/** Unknown values dropped, duplicates removed, never all three, only Xtream carries a list. */
export function sanitizeDisabledKinds(value: unknown, entryType: string | undefined): ContentKind[] {
  if (entryType !== "xtream" || !Array.isArray(value)) return []
  const kinds: ContentKind[] = []
  for (const candidate of value) {
    if (isContentKind(candidate) && !kinds.includes(candidate)) kinds.push(candidate)
  }
  return kinds.length >= CONTENT_KINDS.length ? [] : kinds
}

export function isKindEnabled(entry: KindsEntry | null | undefined, kind: ContentKind): boolean {
  if (!entry || entry.type !== "xtream" || !Array.isArray(entry.disabledKinds)) return true
  return !entry.disabledKinds.includes(kind)
}

export function enabledKindsOf(entry: KindsEntry | null | undefined): ContentKind[] {
  return CONTENT_KINDS.filter((kind) => isKindEnabled(entry, kind))
}

/** Next stored list after toggling one kind; null when it would leave no kind on. */
export function nextDisabledKinds(
  entry: KindsEntry | null | undefined,
  kind: ContentKind,
  enabled: boolean,
): ContentKind[] | null {
  const current = sanitizeDisabledKinds(entry?.disabledKinds, entry?.type)
  const remaining = current.filter((candidate) => candidate !== kind)
  if (enabled) return remaining
  const next = [...remaining, kind]
  return next.length >= CONTENT_KINDS.length ? null : next
}

/** True when every playlist in the set has the kind off (an empty set hides nothing). */
export function isKindOffEverywhere(entries: readonly KindsEntry[], kind: ContentKind): boolean {
  if (!entries.length) return false
  for (const entry of entries) {
    if (isKindEnabled(entry, kind)) return false
  }
  return true
}

/** A kind that is off counts as ready; otherwise ready once cached. */
export function isKindReadyFor(enabled: boolean, cached: boolean): boolean {
  return !enabled || cached
}
