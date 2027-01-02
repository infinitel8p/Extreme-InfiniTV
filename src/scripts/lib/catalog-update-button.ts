import { CATALOG_REFRESH_EVENT, getCatalogRefreshState, hasRefreshTargets, refreshRunningLabel, updateCatalogKind } from "@/scripts/lib/catalog-refresh.ts"
import { KINDS_CHANGED_EVENT } from "@/scripts/lib/entry-kinds.ts"
import type { RefreshKind } from "@/scripts/lib/refresh-targets.ts"

const AVAILABILITY_EVENTS = ["xt:entries-updated", "xt:active-changed", "xt:merged-changed", KINDS_CHANGED_EVENT]

/** Wires an Update button to one kind's refresh; returns a cleanup. */
export function mountCatalogUpdateButton(
  button: HTMLButtonElement,
  kind: RefreshKind,
  options: { statusEl?: HTMLElement | null; onRefreshEnd?: () => void } = {}
): () => void {
  const { statusEl, onRefreshEnd } = options
  let destroyed = false
  let labelShown = false

  const syncBusy = (): void => {
    const state = getCatalogRefreshState()
    const running = state.running
    button.setAttribute("aria-disabled", String(running))
    button.setAttribute("aria-busy", String(running && state.kind === kind))
    button.dataset.busy = String(running && state.kind === kind)
    if (!statusEl) return
    const label = refreshRunningLabel(kind)
    if (label) {
      labelShown = true
      statusEl.textContent = label
    } else if (labelShown) {
      labelShown = false
      onRefreshEnd?.()
    }
  }

  const syncAvailability = async (): Promise<void> => {
    const available = await hasRefreshTargets(kind)
    if (!destroyed) button.hidden = !available
  }

  const onClick = (): void => {
    if (getCatalogRefreshState().running) return
    void updateCatalogKind(kind)
  }

  button.addEventListener("click", onClick)
  document.addEventListener(CATALOG_REFRESH_EVENT, syncBusy)
  for (const eventName of AVAILABILITY_EVENTS) document.addEventListener(eventName, syncAvailability)
  void syncAvailability()
  syncBusy()

  return () => {
    destroyed = true
    button.removeEventListener("click", onClick)
    document.removeEventListener(CATALOG_REFRESH_EVENT, syncBusy)
    for (const eventName of AVAILABILITY_EVENTS) document.removeEventListener(eventName, syncAvailability)
  }
}
