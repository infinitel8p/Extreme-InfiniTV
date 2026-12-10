import { isKindEnabled } from "@/scripts/lib/entry-kinds.ts"

export type RefreshKind = "live" | "vod" | "series"

export interface RefreshPlanEntry {
  _id: string
  type: string
  disabledKinds?: unknown
}

export interface RefreshPlanInput {
  kind: RefreshKind
  entries: RefreshPlanEntry[]
  allEntries?: RefreshPlanEntry[]
  activeId?: string | null
  customSourceIds?: ReadonlyMap<string, readonly string[]>
}

function isDownloadable(entry: RefreshPlanEntry, kind: RefreshKind): boolean {
  if (!isKindEnabled(entry, kind)) return false
  if (entry.type === "xtream") return true
  return kind === "live" && entry.type === "m3u"
}

/** Playlist ids to re-download for a kind: active first, customs mapped to their sources, local files skipped, no duplicates. */
export function planRefreshTargets(input: RefreshPlanInput): string[] {
  const { kind, entries, activeId, customSourceIds } = input
  const lookup = new Map<string, RefreshPlanEntry>()
  for (const entry of input.allEntries ?? []) lookup.set(entry._id, entry)
  for (const entry of entries) lookup.set(entry._id, entry)

  const ordered = [
    ...entries.filter((entry) => entry._id === activeId),
    ...entries.filter((entry) => entry._id !== activeId),
  ]

  const targets: string[] = []
  const seen = new Set<string>()
  const add = (entry: RefreshPlanEntry | undefined): void => {
    if (!entry || seen.has(entry._id) || !isDownloadable(entry, kind)) return
    seen.add(entry._id)
    targets.push(entry._id)
  }

  for (const entry of ordered) {
    if (entry.type !== "custom") {
      add(entry)
      continue
    }
    if (kind !== "live") continue
    for (const sourceId of customSourceIds?.get(entry._id) ?? []) add(lookup.get(sourceId))
  }
  return targets
}
