// Manual per-kind catalog refresh shared by the classic and TV Live TV controls.
import { t } from "@/scripts/lib/i18n.js"
import { getActiveEntry, getEntries, getMergedEntries } from "@/scripts/lib/creds.js"
import { loadCustomDoc, collectSourceEntryIds } from "@/scripts/lib/custom-playlist.ts"
import { planRefreshTargets, type RefreshKind } from "@/scripts/lib/refresh-targets.ts"
import { toastSuccess, toastError } from "@/scripts/lib/toast.ts"
import { classifyError, describeClassifiedError } from "@/scripts/lib/provider-error.js"
import { yieldToMainThread } from "@/scripts/lib/yield-main.ts"
import { log } from "@/scripts/lib/log.js"

export const CATALOG_REFRESH_EVENT = "xt:catalog-refresh-changed"

export interface CatalogRefreshState {
  running: boolean
  kind: RefreshKind | null
  current: number
  total: number
}

export interface CatalogRefreshFailure {
  playlistId: string
  title: string
  error: string
  httpStatus?: number
}

export interface CatalogRefreshOutcome {
  kind: RefreshKind
  total: number
  rowCount: number
  failed: CatalogRefreshFailure[]
}

const IDLE_STATE: CatalogRefreshState = { running: false, kind: null, current: 0, total: 0 }
let currentState: CatalogRefreshState = IDLE_STATE

function publish(next: CatalogRefreshState, outcome?: CatalogRefreshOutcome): void {
  currentState = next
  try {
    document.dispatchEvent(new CustomEvent(CATALOG_REFRESH_EVENT, { detail: { ...next, outcome } }))
  } catch {}
}

export function getCatalogRefreshState(): CatalogRefreshState {
  return currentState
}

async function resolveTargets(kind: RefreshKind, playlistId?: string) {
  const [mergedEntries, allEntries, activeEntry] = await Promise.all([getMergedEntries(), getEntries(), getActiveEntry()])
  const scopedEntries = playlistId ? allEntries.filter((entry: { _id: string }) => entry._id === playlistId) : mergedEntries
  const customSourceIds = new Map<string, string[]>()
  for (const entry of scopedEntries) {
    if (entry.type !== "custom") continue
    try {
      customSourceIds.set(entry._id, collectSourceEntryIds(await loadCustomDoc(entry._id)))
    } catch (error) {
      log.warn("[xt:refresh] custom doc read failed:", entry._id, error)
    }
  }
  const targets = planRefreshTargets({
    kind,
    entries: scopedEntries,
    allEntries,
    activeId: activeEntry?._id ?? null,
    customSourceIds,
  })
  const titleById = new Map<string, string>(allEntries.map((entry: { _id: string; title?: string }) => [entry._id, entry.title || ""]))
  return { targets, titleById }
}

/** False when the current view has nothing to download (e.g. only local files). */
export async function hasRefreshTargets(kind: RefreshKind, options: { playlistId?: string } = {}): Promise<boolean> {
  try {
    return (await resolveTargets(kind, options.playlistId)).targets.length > 0
  } catch {
    return false
  }
}

/** Re-downloads one kind for the merged set (or a single playlist), one playlist at a time. Resolves null when a refresh is already running. */
export async function refreshKindForView(
  kind: RefreshKind,
  options: { playlistId?: string } = {}
): Promise<CatalogRefreshOutcome | null> {
  if (currentState.running) return null
  publish({ running: true, kind, current: 0, total: 0 })
  const outcome: CatalogRefreshOutcome = { kind, total: 0, rowCount: 0, failed: [] }
  try {
    const { targets, titleById } = await resolveTargets(kind, options.playlistId)
    outcome.total = targets.length
    const { refreshCatalogKind } = await import("@/scripts/lib/catalog.js")
    for (let i = 0; i < targets.length; i++) {
      publish({ running: true, kind, current: i + 1, total: targets.length })
      const result = await refreshCatalogKind(targets[i], kind, { silent: true })
      if (result.skipped) {
        outcome.total -= 1
        continue
      }
      if (result.ok) outcome.rowCount += result.count
      else {
        outcome.failed.push({
          playlistId: targets[i],
          title: titleById.get(targets[i]) || "",
          error: result.error || "",
          httpStatus: result.httpStatus,
        })
      }
      await yieldToMainThread()
    }
  } catch (error) {
    log.warn("[xt:refresh] refresh aborted:", error)
    outcome.failed.push({ playlistId: "", title: "", error: String((error as Error)?.message || error) })
  } finally {
    publish(IDLE_STATE, outcome)
  }
  return outcome
}

export function refreshLiveForView(options: { playlistId?: string } = {}): Promise<CatalogRefreshOutcome | null> {
  return refreshKindForView("live", options)
}

function describeFailure(failure: CatalogRefreshFailure): string {
  return describeClassifiedError(classifyError({ error: new Error(failure.error), httpStatus: failure.httpStatus }))
}

const KIND_UPDATE_KEYS: Record<RefreshKind, string> = {
  live: "livetv.update",
  vod: "movies.update",
  series: "series.update",
}

export function announceKindRefresh(outcome: CatalogRefreshOutcome): void {
  if (!outcome.total && !outcome.failed.length) return
  const keyPrefix = KIND_UPDATE_KEYS[outcome.kind]
  const succeeded = outcome.total - outcome.failed.length
  if (succeeded <= 0) {
    toastError(t(`${keyPrefix}.failed`), { description: describeFailure(outcome.failed[0]) })
    return
  }
  toastSuccess(t(`${keyPrefix}.done`, { count: outcome.rowCount.toLocaleString() }))
  for (const failure of outcome.failed) {
    toastError(t("stream.mergedPartialError", { title: failure.title }), { description: describeFailure(failure) })
  }
}

export function announceLiveRefresh(outcome: CatalogRefreshOutcome): void {
  announceKindRefresh(outcome)
}

/** Label for a status line while a refresh of `kind` runs; empty when idle or another kind runs. */
export function refreshRunningLabel(kind: RefreshKind): string {
  const refreshState = currentState
  if (!refreshState.running || refreshState.kind !== kind) return ""
  const keyPrefix = KIND_UPDATE_KEYS[kind]
  return refreshState.total > 1
    ? t(`${keyPrefix}.progress`, { current: refreshState.current, total: refreshState.total })
    : t(`${keyPrefix}.running`)
}

/** Entry point for the buttons: refresh live, then toast the result. */
export async function updateChannelList(options: { playlistId?: string } = {}): Promise<void> {
  await updateCatalogKind("live", options)
}

/** Refresh one kind for the view, then toast the result. */
export async function updateCatalogKind(kind: RefreshKind, options: { playlistId?: string } = {}): Promise<void> {
  const outcome = await refreshKindForView(kind, options)
  if (outcome) announceKindRefresh(outcome)
}
