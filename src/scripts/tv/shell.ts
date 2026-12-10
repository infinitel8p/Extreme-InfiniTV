// Boots the /tv/* shell: i18n, back handling, spatial nav, the rail's active state + playlist dialog, per-route focus memory, and the view router.

import { navigate } from "astro:transitions/client"
import { initI18n, t, LOCALE_EVENT, applyI18nDOM } from "@/scripts/lib/i18n"
import { mountBackHandler, handleBack } from "@/scripts/lib/back-handler"
import { mountTvInputGuard } from "@/scripts/lib/tv-input-guard"
import { initConnectivity } from "@/scripts/lib/connectivity.js"
import { attachDialogSpatialNav } from "@/scripts/lib/dialog-spatial-nav"
import { initUiSounds } from "@/scripts/lib/ui-sounds"
import { initHaptics } from "@/scripts/lib/haptics"
import { initPlaylistAccent } from "@/scripts/lib/playlist-accent"
import { registerMainFocusSection, NAV_SECTION_ID } from "@/scripts/tv/focus"
import { isElementVisibleForNav } from "@/scripts/lib/nav-visibility"
import { mountTvFocusGlide } from "@/scripts/tv/focus-glide"
import { getEntries, getActiveEntry, getMergedEntries } from "@/scripts/lib/creds.js"
import { getPlaylistListEmptyCopy } from "@/scripts/lib/playlist-rows.js"
import { renderTvPlaylistRow } from "@/scripts/tv/ui/playlist-row"
import { createActionSheet, type ActionSheetHandle } from "@/scripts/tv/ui/action-sheet"
import { ICON_X, ICON_PLAYLIST_ADD } from "@/scripts/lib/icons"
import { mountTvRouter, TV_VIEW_MOUNTED_EVENT } from "@/scripts/tv/router"
import { tvNavActiveHref, normalizePathname } from "@/scripts/lib/tv-routes"
import { mountTvWarmupIndicator } from "@/scripts/tv/ui/warmup-indicator"
import { mountRootFontSizeSync } from "@/scripts/tv/root-font-size"
import { mountExternalProgressRecorder } from "@/scripts/lib/external-progress"

function syncNavActiveState(): void {
  const activeHref = tvNavActiveHref(location.pathname)
  const items = document.querySelectorAll<HTMLAnchorElement>("#tv-nav a[data-tv-nav-item]")
  for (const item of items) {
    const href = item.getAttribute("href") || ""
    const active = href === activeHref
    item.dataset.tvNavActive = active ? "true" : "false"
    if (active) item.setAttribute("aria-current", "page")
    else item.removeAttribute("aria-current")
  }
}

function mountNavSync(): void {
  syncNavActiveState()
  document.addEventListener("astro:page-load", syncNavActiveState)
  document.addEventListener(LOCALE_EVENT, syncNavActiveState)
}

async function refreshPlaylistNavLabel(): Promise<void> {
  const markEl = document.getElementById("tv-nav-playlist-mark")
  const titleEl = document.getElementById("tv-nav-playlist-title")
  if (!markEl || !titleEl) return
  const active = await getActiveEntry()
  markEl.textContent = active?.emoji || (active?.title || "?").charAt(0).toUpperCase()
  const mergedCount = (await getMergedEntries()).length
  titleEl.textContent =
    (active?.title || t("tv.nav.playlist")) +
    (mergedCount > 1 ? t("tv.nav.mergedSuffix", { count: mergedCount - 1 }) : "")
}

let playlistDialogEl: HTMLDialogElement | null = null

function ensurePlaylistDialog(): HTMLDialogElement {
  if (playlistDialogEl?.isConnected) return playlistDialogEl
  const dialog = document.createElement("dialog")
  dialog.id = "tv-playlist-dialog"
  dialog.className =
    "m-auto max-h-[70vh] w-[28rem] max-w-[90vw] rounded-2xl border border-line bg-surface p-0 text-fg backdrop:bg-black/70"
  dialog.innerHTML = `
    <div class="flex items-center justify-between gap-4 border-b border-line px-6 py-4">
      <h2 class="text-lg font-semibold" data-i18n="tv.playlist.switchTitle">Switch playlist</h2>
      <button type="button" id="tv-playlist-dialog-close" class="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-fg-3 outline-none tv-focus-inset hover:bg-surface-2 hover:text-fg" aria-label="Close" data-i18n-attr="aria-label:common.close">
        <span class="inline-flex text-base">${ICON_X}</span>
      </button>
    </div>
    <div id="tv-playlist-dialog-list" class="flex max-h-[55vh] flex-col overflow-y-auto p-2"></div>
    <div class="border-t border-line p-2">
      <a href="/tv/login" class="flex min-h-11 items-center gap-2.5 rounded-xl px-4 py-2.5 text-sm font-medium text-accent outline-none hover:bg-surface-2 tv-focus-inset">
        <span class="inline-flex text-base">${ICON_PLAYLIST_ADD}</span>
        <span data-i18n="playlist.addCta"></span>
      </a>
    </div>
  `
  document.body.appendChild(dialog)
  applyI18nDOM(dialog)
  dialog.querySelector("#tv-playlist-dialog-close")?.addEventListener("click", () => dialog.close())
  attachDialogSpatialNav(dialog)
  playlistDialogEl = dialog
  return dialog
}

let playlistActionSheet: ActionSheetHandle | null = null

function ensurePlaylistActionSheet(): ActionSheetHandle {
  if (!playlistActionSheet) playlistActionSheet = createActionSheet("tv-playlist-actions")
  return playlistActionSheet
}

async function openPlaylistDialog(): Promise<void> {
  const dialog = ensurePlaylistDialog()
  const listEl = dialog.querySelector<HTMLElement>("#tv-playlist-dialog-list")
  const actionSheet = ensurePlaylistActionSheet()

  async function renderList(): Promise<void> {
    if (!listEl) return
    listEl.replaceChildren()
    const [entries, active] = await Promise.all([getEntries(), getActiveEntry()])
    if (!entries.length) {
      const empty = document.createElement("p")
      empty.className = "px-4 py-4 text-xs text-fg-3"
      empty.textContent = getPlaylistListEmptyCopy()
      listEl.appendChild(empty)
      return
    }
    for (const entry of entries) {
      listEl.appendChild(
        renderTvPlaylistRow({
          entry,
          isActive: active?._id === entry._id,
          onAfterSelect: async () => {
            dialog.close()
            try {
              await navigate(location.pathname + location.search, { history: "replace" })
            } catch {
              location.reload()
            }
          },
          onAfterChange: (changedEntryId, change) => renderListAndRefocus(changedEntryId, change),
          actionSheet,
          onBeforeNavigate: () => dialog.close(),
        })
      )
    }
  }

  async function renderListAndRefocus(changedEntryId: string, change: "refresh" | "remove"): Promise<void> {
    if (!listEl) return
    const rowsBefore = Array.from(listEl.querySelectorAll<HTMLElement>("[data-entry-id]"))
    const removedIndex = rowsBefore.findIndex((row) => row.dataset.entryId === changedEntryId)
    await renderList()
    if (change === "refresh") {
      const row = listEl.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(changedEntryId)}"]`)
      const target = row?.querySelector<HTMLElement>('[data-role="main"]')
      if (target) {
        target.focus()
        return
      }
    }
    const rowsAfter = Array.from(listEl.querySelectorAll<HTMLElement>("[data-entry-id]"))
    const successorRow = rowsAfter[Math.min(removedIndex, rowsAfter.length - 1)]
    const successorTarget = successorRow?.querySelector<HTMLElement>('[data-role="main"]')
    if (successorTarget) {
      successorTarget.focus()
      return
    }
    dialog.querySelector<HTMLElement>("a[href='/tv/login']")?.focus()
  }

  await renderList()
  if (typeof dialog.showModal === "function") dialog.showModal()
  const focusTarget =
    listEl?.querySelector<HTMLElement>('[data-tv-row-active="true"]') ||
    listEl?.querySelector<HTMLElement>('[data-role="main"]')
  focusTarget?.focus()
}

function mountNavPlaylistDialog(): void {
  document.getElementById("tv-nav-playlist-btn")?.addEventListener("click", () => {
    void openPlaylistDialog()
  })
  void refreshPlaylistNavLabel()
  document.addEventListener("xt:active-changed", () => void refreshPlaylistNavLabel())
  document.addEventListener("xt:entries-updated", () => void refreshPlaylistNavLabel())
  document.addEventListener("xt:merged-changed", () => void refreshPlaylistNavLabel())
}

function isNavigableElement(elem: Element): boolean {
  const fullscreenEl = document.fullscreenElement
  if (fullscreenEl && !fullscreenEl.contains(elem)) return false
  if (elem.closest("[inert]")) return false
  return isElementVisibleForNav(elem)
}

const VERTICAL_KEYS: Record<string, true> = { ArrowUp: true, ArrowDown: true, PageUp: true, PageDown: true }
let verticalMovePending = false

function mountNavDirectionGuard(): void {
  document.addEventListener(
    "keydown",
    (event) => {
      verticalMovePending = !!VERTICAL_KEYS[event.key]
    },
    true
  )
}

// Up/Down must never jump sideways into the nav; only Left may enter it.
function isNavigableNavItem(elem: Element): boolean {
  if (verticalMovePending && !document.activeElement?.closest("#tv-nav")) return false
  return isNavigableElement(elem)
}

let lastMainFocused: HTMLElement | null = null

// Each view section keeps its own last-focused element, so "@main" alone can't
// resume where the user left the page when they come back out of the nav.
function mountNavReturnMemory(): void {
  document.addEventListener("focusin", (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || target.closest("#tv-nav")) return
    if (!document.getElementById("tv-main")?.contains(target)) return
    lastMainFocused = target
  })

  document.addEventListener("sn:willmove", (event) => {
    const detail = (event as CustomEvent).detail
    if (!detail || detail.direction !== "right" || detail.sectionId !== NAV_SECTION_ID) return
    const target = lastMainFocused
    if (!target || !target.isConnected || (target.offsetWidth <= 0 && target.offsetHeight <= 0)) return
    event.preventDefault()
    target.focus()
  })
}

function initSpatialNavForMain(): void {
  const spatialNav = window.SpatialNavigation
  if (!spatialNav) return
  spatialNav.init()
  // The rail sits at the inline-start edge in both directions, so BACK/FORWARD swap under RTL.
  const isRtl = document.documentElement.dir === "rtl"
  // Registered before "main": the polyfill assigns an element to the first matching section.
  spatialNav.add({
    id: NAV_SECTION_ID,
    selector: "#tv-nav [data-tv-nav-item]",
    restrict: "self-only",
    enterTo: "last-focused",
    leaveFor: isRtl ? { left: "@main", right: "", up: "", down: "" } : { right: "@main", left: "", up: "", down: "" },
    navigableFilter: isNavigableNavItem,
  })
  // Registered through focus.ts so every later view section stays ahead of it.
  registerMainFocusSection({
    selector: "a, button, input, textarea, select, [tabindex]:not([tabindex='-1'])",
    root: document.getElementById("tv-main") || document.body,
    leaveFor: isRtl ? { right: `@${NAV_SECTION_ID}`, up: "", down: "" } : { left: `@${NAV_SECTION_ID}`, up: "", down: "" },
    navigableFilter: (elem: Element) => {
      if (elem.closest("#tv-nav")) return false
      return isNavigableElement(elem)
    },
  })
  spatialNav.makeFocusable()
}

function mountAmbientHandoffRefresh(): void {
  if (!(window.__TAURI_INTERNALS__ || window.__TAURI__)) return
  setTimeout(() => {
    let isAndroidTv = false
    try {
      isAndroidTv = !!window.AndroidDeviceInfo?.isTv?.()
    } catch {}
    if (!isAndroidTv) return
    Promise.all([
      import("@/scripts/lib/ambient-handoff"),
      import("@/scripts/lib/account-info.js"),
    ]).then(([{ maybeRefreshAmbientHandoff }, { getActivePlaylistIdSync }]) => {
      void maybeRefreshAmbientHandoff(() => getActivePlaylistIdSync() || null)
    })
  }, 60_000)
}

// astro:prefetch requires the `prefetch` config flag, which is off here.
// Views schedule their own warmup on mount, but a deep link straight into a
// view that doesn't (live, downloads, settings...) would otherwise never hydrate.
function scheduleBackgroundWarmup(): void {
  const idle = (fn: () => void) =>
    typeof window.requestIdleCallback === "function"
      ? window.requestIdleCallback(fn, { timeout: 2000 })
      : setTimeout(fn, 500)
  const warm = () =>
    idle(() => {
      import("@/scripts/lib/catalog.js")
        .then((mod) => mod.warmupMerged())
        .catch(() => {})
    })
  warm()
  document.addEventListener("xt:merged-changed", warm)
}

// A view's async mount can land after a Back press already moved `location`, so the key
// follows the route that actually mounted rather than the URL of the moment.
let mountedRoutePath = location.pathname

function focusKeyStorageKey(): string {
  return `xt_tv_focus:${mountedRoutePath}`
}

const RESTORE_FOCUS_WAIT_MS = 2500

let cancelRestoreWait: (() => void) | null = null
// Initial full loads never see a swap event, so they count as forward.
let lastSwapDirection = "forward"

function stopRestoreWait(): void {
  const cancel = cancelRestoreWait
  cancelRestoreWait = null
  cancel?.()
}

function focusFirstAvailable(main: HTMLElement): void {
  const target =
    main.querySelector<HTMLElement>("[data-tv-autofocus]") ||
    main.querySelector<HTMLElement>("[data-focus-key]")
  if (target) {
    target.focus()
    return
  }
  const navItems = Array.from(document.querySelectorAll<HTMLElement>("#tv-nav a[data-tv-nav-item]"))
  const visibleItems = navItems.filter((item) => item.offsetParent !== null)
  const activeItem = visibleItems.find((item) => item.dataset.tvNavActive === "true")
  ;(activeItem ?? visibleItems[0])?.focus()
}

function restoreFocus(): void {
  const main = document.getElementById("tv-main")
  if (!main) return
  stopRestoreWait()

  // Focus memory is a Back affordance; a forward visit always starts at the view's default.
  if (lastSwapDirection !== "back") {
    try {
      sessionStorage.removeItem(focusKeyStorageKey())
    } catch {}
    focusFirstAvailable(main)
    return
  }

  let storedKey = ""
  try {
    storedKey = sessionStorage.getItem(focusKeyStorageKey()) || ""
  } catch {}

  const storedSelector = storedKey ? `[data-focus-key="${CSS.escape(storedKey)}"]` : ""
  if (storedSelector) {
    const target = main.querySelector<HTMLElement>(storedSelector)
    if (target) {
      target.focus()
      return
    }
  }
  if (main.querySelector("[data-tv-autofocus]") || !storedSelector) {
    focusFirstAvailable(main)
    return
  }

  // Views populate asynchronously, so the stored row can land after the mount event.
  const focusAtWaitStart = document.activeElement
  let userInteracted = false
  const noteInteraction = (): void => {
    userInteracted = true
  }
  window.addEventListener("keydown", noteInteraction, true)
  window.addEventListener("pointerdown", noteInteraction, true)

  // One querySelector per frame, not per MutationObserver batch.
  let pendingRestoreFrame: number | null = null
  const observer = new MutationObserver(() => {
    if (pendingRestoreFrame != null) return
    pendingRestoreFrame = requestAnimationFrame(() => {
      pendingRestoreFrame = null
      const appeared = main.querySelector<HTMLElement>(storedSelector)
      if (!appeared) return
      stopRestoreWait()
      const active = document.activeElement
      // A view autofocusing its own first row is not the user moving on.
      const userMovedOn =
        userInteracted && active instanceof HTMLElement && main.contains(active) && active !== focusAtWaitStart
      if (!userMovedOn) appeared.focus()
    })
  })
  observer.observe(main, { childList: true, subtree: true })

  const timeoutId = window.setTimeout(() => {
    stopRestoreWait()
    const active = document.activeElement
    if (active instanceof HTMLElement && main.contains(active)) return
    focusFirstAvailable(main)
  }, RESTORE_FOCUS_WAIT_MS)

  cancelRestoreWait = () => {
    observer.disconnect()
    if (pendingRestoreFrame != null) {
      cancelAnimationFrame(pendingRestoreFrame)
      pendingRestoreFrame = null
    }
    window.clearTimeout(timeoutId)
    window.removeEventListener("keydown", noteInteraction, true)
    window.removeEventListener("pointerdown", noteInteraction, true)
  }
}

// Astro's swapRootAttributes replaces <html>'s attributes and TvLayout's pre-paint script doesn't re-run.
function mountRootAttributeCarryOver(): void {
  document.addEventListener("astro:before-swap", (event) => {
    const incoming = event.newDocument?.documentElement
    if (!incoming) return
    for (const attr of Array.from(document.documentElement.attributes)) {
      const name = attr.name
      if (name.startsWith("data-astro-transition")) continue
      if (name === "style" || name === "lang" || name === "dir" || name.startsWith("data-")) {
        incoming.setAttribute(name, attr.value)
      }
    }
  })
}

// Link-driven navigation from inside an open dialog must close it, not leave it stuck open.
function mountCloseDialogsOnSwap(): void {
  document.addEventListener("astro:before-swap", () => {
    for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) {
      try {
        dialog.close()
      } catch {}
    }
  })
}

function mountFocusMemory(): void {
  document.addEventListener("astro:before-swap", (event) => {
    lastSwapDirection = event.direction
    stopRestoreWait()
    const active = document.activeElement
    const focusKeyEl = active instanceof Element ? active.closest<HTMLElement>("[data-focus-key]") : null
    // Leaving via the rail must not overwrite a still-useful key.
    if (focusKeyEl && document.getElementById("tv-main")?.contains(focusKeyEl)) {
      try {
        sessionStorage.setItem(focusKeyStorageKey(), focusKeyEl.dataset.focusKey || "")
      } catch {}
    }
    lastMainFocused = null
  })

  document.addEventListener(TV_VIEW_MOUNTED_EVENT, (event) => {
    mountedRoutePath = (event as CustomEvent).detail?.path || location.pathname
    restoreFocus()
    const active = document.activeElement
    if (!active || active === document.body) {
      try {
        window.SpatialNavigation?.makeFocusable()
        window.SpatialNavigation?.focus()
      } catch {}
    }
  })
}

const DESKTOP_BACK_KEYS: ReadonlySet<string> = new Set(["Escape", "Backspace", "BrowserBack", "GoBack"])

function isEditableBackTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("input, textarea, [contenteditable='true'], [contenteditable='']")
}

// playback.ts owns Escape while the host is visible.
function isPlayerHostVisible(): boolean {
  const host = document.getElementById("tv-player-host")
  return !!host && !host.classList.contains("hidden")
}

// Real TVs route BACK through MainActivity; this is the desktop keyboard path.
function mountDesktopBackKey(): void {
  document.addEventListener("keydown", (event) => {
    if (document.documentElement.dataset.tv === "1") return
    if (event.defaultPrevented || !DESKTOP_BACK_KEYS.has(event.key)) return
    if (isEditableBackTarget(event.target)) return
    if (event.target instanceof Element && event.target.closest("dialog[open]")) return
    if (isPlayerHostVisible()) return
    event.preventDefault()
    if (handleBack()) return
    if (normalizePathname(location.pathname) !== "/tv" && history.length > 1) history.back()
  })
}

export function bootTvShell(): void {
  mountRootFontSizeSync()
  void initI18n()
  mountBackHandler()
  mountDesktopBackKey()
  mountTvInputGuard()
  initConnectivity()
  mountExternalProgressRecorder()
  initUiSounds()
  initHaptics()
  initPlaylistAccent()
  mountNavDirectionGuard()
  mountNavReturnMemory()
  initSpatialNavForMain()
  mountTvFocusGlide()
  mountRootAttributeCarryOver()
  mountAmbientHandoffRefresh()
  mountNavSync()
  mountNavPlaylistDialog()
  mountCloseDialogsOnSwap()
  mountFocusMemory()
  mountTvWarmupIndicator()
  scheduleBackgroundWarmup()
  mountTvRouter()
}
