import { selectEntry, removeEntry, loadCreds, getActiveEntry, setEntryMergedVisible, getEntryById, setEntryKindEnabled } from "./creds.js"
import { isKindEnabled } from "./entry-kinds.ts"
import { getNewestCacheTime } from "./cache.js"
import { readCachedLiveChannels } from "./live-catalog.ts"
import { buildLiveStreamUrl } from "./stream-urls.ts"
import {
  ICON_TRASH,
  ICON_PENCIL,
  ICON_CHECK,
  ICON_INFO,
  ICON_DOWNLOAD,
  ICON_STACK_2,
  ICON_FILE_DOWNLOAD,
} from "./icons.js"
import { escapeHtml, fmtAge } from "./format.js"
import { dnsShortLabel } from "./dns-test.ts"
import { t } from "./i18n.js"
import { redactUrl, log } from "./log.js"
import { classifyError, describeClassifiedError } from "./provider-error.js"
import { supportsRawPlaylist } from "./raw-playlist.ts"
import { confirmDialog } from "./confirm-dialog.ts"
import { toast, toastSuccess, toastError } from "./toast.ts"
import {
  getPlaylistHealth,
  refreshPlaylistHealth,
  fmtAgo,
  fmtAbsDate,
} from "./playlist-health.ts"

function editHrefFor(entry) {
  return entry.type === "custom"
    ? `/playlist-editor?id=${encodeURIComponent(entry._id)}`
    : `/login?edit=${encodeURIComponent(entry._id)}`
}

/** The playlist editor is a classic-only surface (see tv-routes.ts); custom playlists have no other edit path. */
function editUnreachableOnTv(entry) {
  return entry.type === "custom" && document.documentElement.dataset.tvUi === "1"
}

const expandedHealthEntryIds = new Set()
let pendingKindFocus = null

function takeKindFocusTarget(entryId, previousPanel) {
  const active = document.activeElement
  if (active instanceof HTMLElement && previousPanel?.contains(active) && active.dataset.role === "kind-toggle") {
    return active.dataset.kind || null
  }
  const pending = pendingKindFocus
  if (!pending || pending.entryId !== entryId || Date.now() - pending.at > 5000) return null
  if (active && active !== document.body && !previousPanel?.contains(active)) return null
  return pending.kind
}

const COMPACT_ICON_ACTION_CLASS =
  "inline-flex items-center justify-center rounded-lg border border-line bg-bg h-8 w-8 text-fg-2 hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2 focus-visible:border-accent transition-colors outline-none"

/** Resolve `entry`'s live catalog and save it as an .m3u file. */
export async function exportEntryM3U(entry) {
  try {
    const [{ buildM3UEntriesForEntry, saveM3UText, sanitizeFilename }, { serializeM3U }] = await Promise.all([
      import("./export-m3u.ts"),
      import("./m3u-serializer.ts"),
    ])
    const { entries, skippedCount } = await buildM3UEntriesForEntry(entry)
    if (!entries.length) {
      toastError(t("editor.toastExportEmpty"))
      return
    }
    const text = serializeM3U(entries, { epgUrl: entry.epgUrl || null })
    const filename = `${sanitizeFilename(entry.title || "playlist")}.m3u`
    const outcome = await saveM3UText(filename, text)
    if (outcome.cancelled) return
    toastSuccess(t("editor.toastExportDone"), {
      description: outcome.savedTo || undefined,
    })
    if (skippedCount > 0) {
      toastError(t("editor.toastExportSkipped", { count: skippedCount }))
    }
  } catch (e) {
    log.error("[xt:playlist-rows] export failed:", e)
    toastError(t("editor.toastExportFail"), { description: (e && e.message) || undefined })
  }
}

/** Save the provider's untouched playlist (all kinds) as an .m3u file. */
export async function downloadRawPlaylist(entry) {
  const dismissPending = toast({ title: t("playlist.rawDownloading"), duration: 0 })
  try {
    const [{ fetchRawPlaylistText }, { saveM3UText, sanitizeFilename }] = await Promise.all([
      import("./raw-playlist.ts"),
      import("./export-m3u.ts"),
    ])
    const text = await fetchRawPlaylistText(entry)
    dismissPending()
    if (!text) {
      toastError(t("playlist.rawEmpty"))
      return
    }
    const filename = `${sanitizeFilename(entry.title || "playlist")}-raw.m3u`
    const outcome = await saveM3UText(filename, text)
    if (outcome.cancelled) return
    toastSuccess(t("playlist.rawDone"), { description: outcome.savedTo || undefined })
  } catch (e) {
    dismissPending()
    log.error("[xt:playlist-rows] raw download failed:", e)
    const classified = classifyError({ error: e, httpStatus: e && e.status })
    toastError(t("playlist.rawFail"), { description: describeClassifiedError(classified) })
  }
}

/** First cached channel's stream URL, so "Run diagnostic" can probe playback without an extra catalog fetch. Checks "live" then falls back to "m3u", same as playlist-health.ts. */
export function resolveSampleStreamUrl(entry) {
  try {
    const firstChannel = readCachedLiveChannels(entry._id)[0] || null
    if (!firstChannel) return null
    if (typeof firstChannel.url === "string" && firstChannel.url) return firstChannel.url
    if (firstChannel.id != null && entry.type === "xtream") {
      return buildLiveStreamUrl(
        { host: entry.serverUrl, port: "", user: entry.username, pass: entry.password },
        firstChannel.id,
        entry.liveContainer
      )
    }
    return null
  } catch {
    return null
  }
}

function buildExportButton(entry, isCompact) {
  const btn = document.createElement("button")
  btn.type = "button"
  btn.dataset.role = "export"
  btn.title = t("editor.exportM3uAction")
  btn.setAttribute("aria-label", t("editor.exportM3uAria", { title: entry.title }))
  btn.className = isCompact
    ? COMPACT_ICON_ACTION_CLASS
    : "shrink-0 self-center rounded-md size-10 p-0 text-fg-3 hover:text-fg hover:bg-surface focus:text-fg focus:bg-surface inline-flex items-center justify-center transition-colors outline-none"
  btn.innerHTML = `<span class="inline-flex text-sm">${ICON_DOWNLOAD}</span>`
  btn.addEventListener("click", async (ev) => {
    ev.stopPropagation()
    if (btn.disabled) return
    btn.disabled = true
    await exportEntryM3U(entry)
    btn.disabled = false
  })
  return btn
}

function buildRawDownloadButton(entry, isCompact) {
  const btn = document.createElement("button")
  btn.type = "button"
  btn.dataset.role = "raw-download"
  btn.title = t("playlist.rawAction")
  btn.setAttribute("aria-label", t("playlist.rawAria", { title: entry.title }))
  btn.className = isCompact
    ? COMPACT_ICON_ACTION_CLASS
    : "shrink-0 self-center rounded-md size-10 p-0 text-fg-3 hover:text-fg hover:bg-surface focus:text-fg focus:bg-surface inline-flex items-center justify-center transition-colors outline-none"
  btn.innerHTML = `<span class="inline-flex text-sm">${ICON_FILE_DOWNLOAD}</span>`
  btn.addEventListener("click", async (ev) => {
    ev.stopPropagation()
    if (btn.disabled) return
    btn.disabled = true
    await downloadRawPlaylist(entry)
    btn.disabled = false
  })
  return btn
}

function buildMergedToggle(entry, isActive, isCompact) {
  const isOn = isActive || !!entry.mergedVisible
  const btn = document.createElement("button")
  btn.type = "button"
  btn.dataset.role = "merged-toggle"
  btn.setAttribute("role", "switch")
  btn.setAttribute("aria-checked", isOn ? "true" : "false")
  const label = isActive ? t("playlist.mergedActiveAlways") : t("playlist.mergedToggle")
  btn.title = label
  btn.setAttribute(
    "aria-label",
    isActive ? label : t("playlist.mergedToggleAria", { title: entry.title })
  )
  const toneClass = isOn
    ? "text-accent bg-accent-soft"
    : "text-fg-3 hover:text-fg hover:bg-surface focus:text-fg focus:bg-surface"
  btn.className = isCompact
    ? `inline-flex items-center justify-center rounded-lg border h-8 w-8 transition-colors outline-none focus-visible:border-accent ${
        isOn ? "border-accent/40 text-accent bg-accent-soft" : "border-line bg-bg text-fg-2 hover:bg-surface-2 hover:text-fg"
      }`
    : `shrink-0 self-center rounded-md size-10 p-0 ${toneClass} inline-flex items-center justify-center transition-colors outline-none`
  if (isActive) {
    btn.disabled = true
    btn.classList.add("opacity-60")
  }
  btn.innerHTML = `<span class="inline-flex ${isCompact ? "text-sm" : "text-base"}">${ICON_STACK_2}</span>`
  btn.addEventListener("click", async (ev) => {
    ev.stopPropagation()
    if (btn.disabled) return
    btn.disabled = true
    const next = !entry.mergedVisible
    try {
      await setEntryMergedVisible(entry._id, next)
      toastSuccess(t(next ? "playlist.toast.mergedOn" : "playlist.toast.mergedOff", { title: entry.title }))
    } catch (e) {
      log.error("[xt:playlist-rows] merged toggle failed:", e)
    }
    btn.disabled = false
  })
  return btn
}

/**
 * @param {{
 *   entry: any,
 *   isActive: boolean,
 *   density?: "compact" | "full",
 *   onAfterSelect?: () => void | Promise<void>,
 *   onAfterRemove?: () => void | Promise<void>,
 * }} opts
 */
export function renderPlaylistRow({
  entry,
  isActive,
  density = "compact",
  onAfterSelect,
  onAfterRemove,
}) {
  const isCompact = density === "compact"
  const ageLabel = fmtAge(getNewestCacheTime(entry._id))
  const dnsLabel = entry.dns ? dnsShortLabel(entry.dns) : null

  // Outer wrapper holds the visible row + the (initially hidden)
  // expandable health panel beneath it. Caller appends `outer` and gets
  // both for free.
  const outer = document.createElement("div")
  outer.className = "flex flex-col"

  const row = document.createElement("div")
  row.className = isCompact
    ? "relative flex items-stretch gap-0.5 pl-3 pr-1 transition-colors hover:bg-surface-2 focus-within:bg-surface-2"
    : "relative flex items-stretch gap-1 pl-4 pr-2 py-1 transition-colors hover:bg-surface-2 focus-within:bg-surface-2"

  if (isActive) {
    const rule = document.createElement("span")
    rule.className =
      "absolute left-0 top-2 bottom-2 w-0.5 rounded-full bg-accent"
    rule.setAttribute("aria-hidden", "true")
    row.appendChild(rule)
  }

  const subtitle = isCompact
    ? ""
    : entry.type === "xtream"
    ? `${entry.serverUrl} · ${entry.username}`
    : entry.type === "local-m3u"
    ? entry.sourceName || ""
    : entry.url || ""

  const showMergedBadge = !!entry.mergedVisible && !isActive

  const badgeSize = isCompact
    ? "h-5 min-w-10 px-1.5"
    : "h-6 min-w-12 px-2 tracking-wide"

  const badgeLabel =
    entry.type === "xtream"
      ? "XT"
      : entry.type === "local-m3u"
      ? "FILE"
      : entry.type === "custom"
      ? "CUST"
      : "M3U"

  const pick = document.createElement("button")
  pick.type = "button"
  pick.className = isCompact
    ? "flex flex-1 items-center gap-2.5 py-2.5 text-start min-w-0 min-h-11 outline-none"
    : "flex flex-1 items-center gap-3 py-2 text-start min-w-0 min-h-11 outline-none"
  pick.dataset.id = entry._id
  pick.innerHTML = `
    <span class="inline-flex items-center justify-center rounded-md text-label font-semibold uppercase ring-1 shrink-0 ${badgeSize} ${
      entry.type === "xtream"
        ? "ring-accent/40 text-accent bg-accent-soft"
        : "ring-line text-fg-2 bg-surface-2"
    }">${badgeLabel}</span>
    <span class="flex flex-col min-w-0 flex-1 ${isCompact ? "" : "gap-0.5"}">
      <span class="flex items-center gap-1 min-w-0">
        ${
          entry.emoji
            ? `<span class="shrink-0 text-sm leading-none" aria-hidden="true">${escapeHtml(entry.emoji)}</span>`
            : ""
        }
        <span class="truncate text-sm flex-1 min-w-0 ${
          isActive ? "text-fg font-medium" : "text-fg-2"
        }">${escapeHtml(entry.title)}</span>
        ${
          showMergedBadge
            ? `<span class="shrink-0 rounded-md ring-1 ring-accent/40 bg-accent-soft text-accent text-2xs px-1.5 leading-5">${escapeHtml(t("playlist.mergedBadge"))}</span>`
            : ""
        }
      </span>
      ${
        subtitle
          ? `<span class="truncate text-2xs text-fg-3 font-mono">${escapeHtml(subtitle)}</span>`
          : ""
      }
      <span class="flex items-center gap-1.5 min-w-0">
        <span class="min-w-0 truncate text-2xs text-fg-3 ${isCompact ? "" : "shrink-0"} ${
          ageLabel ? "tabular-nums" : "italic"
        }"${
          isCompact && dnsLabel ? ` title="${escapeHtml(entry.dns)}"` : ""
        }">${escapeHtml(ageLabel ? t("playlist.updatedAgo", { age: ageLabel }) : t("playlist.notLoaded"))}${
          isCompact && dnsLabel ? ` · ${escapeHtml(t("dns.chip", { server: dnsLabel }))}` : ""
        }</span>
        ${
          !isCompact && dnsLabel
            ? `<span class="min-w-0 truncate rounded-md ring-1 ring-line bg-surface-2 text-fg-3 text-2xs px-1.5 font-mono" title="${escapeHtml(
                entry.dns
              )}" aria-label="${escapeHtml(t("dns.chipAria", { server: dnsLabel }))}">${escapeHtml(
                t("dns.chip", { server: dnsLabel })
              )}</span>`
            : ""
        }
      </span>
    </span>
    ${
      isActive
        ? `<span class="check-draw text-accent shrink-0 inline-flex ${
            isCompact ? "text-sm" : "text-base"
          }">${ICON_CHECK}</span>`
        : ""
    }
  `
  pick.addEventListener("click", async () => {
    await selectEntry(entry._id)
    if (onAfterSelect) await onAfterSelect()
  })

  // Health panel below the row
  const panel = document.createElement("div")
  panel.id = `playlist-health-${entry._id}`
  panel.className = "hidden border-t border-line/50 bg-bg/40 px-4 py-3"
  panel.setAttribute("role", "region")
  panel.setAttribute("aria-label", t("playlist.healthAria", { title: entry.title }))

  const info = document.createElement("button")
  info.type = "button"
  info.title = t("playlist.healthToggle")
  info.setAttribute("aria-label", t("playlist.healthAria", { title: entry.title }))
  info.setAttribute("aria-expanded", "false")
  info.setAttribute("aria-controls", panel.id)
  info.className =
    "shrink-0 self-center rounded-md size-10 p-0 text-fg-3 hover:text-fg hover:bg-surface focus:text-fg focus:bg-surface inline-flex items-center justify-center transition-colors outline-none aria-expanded:text-fg"
  info.innerHTML = `<span class="inline-flex text-base">${ICON_INFO}</span>`
  info.addEventListener("click", async (ev) => {
    ev.stopPropagation()
    const expanded = info.getAttribute("aria-expanded") === "true"
    if (expanded) {
      panel.classList.add("hidden")
      info.setAttribute("aria-expanded", "false")
      expandedHealthEntryIds.delete(entry._id)
      return
    }
    panel.classList.remove("hidden")
    info.setAttribute("aria-expanded", "true")
    if (!isCompact) expandedHealthEntryIds.add(entry._id)
    // Keyboard/D-pad clicks carry detail 0; TV builds always move focus into the panel.
    const isKeyboardActivation =
      ev.detail === 0 ||
      document.documentElement.dataset.tvUi === "1"
    paintPlaylistHealthInto(panel, entry, {
      isCompact,
      isActive,
      onAfterRemove,
    })
    if (isKeyboardActivation) {
      const firstAction = panel.querySelector('[data-role="refresh"]')
      if (firstAction instanceof HTMLElement) {
        firstAction.focus({ preventScroll: true })
        firstAction.scrollIntoView({ block: "nearest" })
      }
    }
  })

  if (!isCompact) {
    const exportBtn = buildExportButton(entry, false)
    const rawBtn = supportsRawPlaylist(entry) ? buildRawDownloadButton(entry, false) : null
    const mergedToggle = buildMergedToggle(entry, isActive, false)

    const del = document.createElement("button")
    del.type = "button"
    del.title = "Remove"
    del.setAttribute("aria-label", t("playlist.removeAria", { title: entry.title }))
    del.className =
      "shrink-0 self-center rounded-md size-10 p-0 text-fg-3 hover:text-bad hover:bg-bad/10 focus:text-bad focus:bg-bad/10 inline-flex items-center justify-center transition-colors outline-none"
    del.innerHTML = `<span class="inline-flex text-base">${ICON_TRASH}</span>`
    del.addEventListener("click", async (ev) => {
      ev.stopPropagation()
      const messageLines = []
      if (isActive) messageLines.push(t("playlist.removeConfirmActive"))
      messageLines.push(t("playlist.removeConfirm", { title: entry.title }))
      messageLines.push(t("playlist.removeConfirmDetail"))
      const ok = await confirmDialog({
        title: t("playlist.removeAria", { title: entry.title }),
        message: messageLines.join("\n"),
        confirmLabel: t("common.remove"),
        destructive: true,
      })
      if (!ok) return
      await removeEntry(entry._id)
      if (onAfterRemove) await onAfterRemove()
    })
    if (editUnreachableOnTv(entry)) {
      row.append(pick, mergedToggle, info, ...(rawBtn ? [rawBtn] : []), exportBtn, del)
    } else {
      const edit = document.createElement("a")
      edit.href = editHrefFor(entry)
      edit.title = t("common.edit")
      edit.setAttribute("aria-label", t("playlist.editAria", { title: entry.title }))
      edit.className =
        "shrink-0 self-center rounded-md size-10 p-0 text-fg-3 hover:text-fg hover:bg-surface focus:text-fg focus:bg-surface inline-flex items-center justify-center transition-colors outline-none"
      edit.innerHTML = `<span class="inline-flex text-base">${ICON_PENCIL}</span>`
      row.append(pick, mergedToggle, info, edit, ...(rawBtn ? [rawBtn] : []), exportBtn, del)
    }
  } else {
    row.append(pick, info)
  }

  outer.append(row, panel)
  if (!isCompact && expandedHealthEntryIds.has(entry._id)) {
    const kindToFocus = takeKindFocusTarget(entry._id, document.getElementById(panel.id))
    panel.classList.remove("hidden")
    info.setAttribute("aria-expanded", "true")
    paintPlaylistHealthInto(panel, entry, { isCompact, isActive, onAfterRemove })
    if (kindToFocus) {
      queueMicrotask(() => {
        const toggleEl = panel.querySelector(`[data-role="kind-toggle"][data-kind="${kindToFocus}"]`)
        if (toggleEl instanceof HTMLElement) toggleEl.focus({ preventScroll: true })
      })
    }
  }
  if (!isCompact && editUnreachableOnTv(entry)) {
    const editNote = document.createElement("p")
    editNote.className = "px-4 pb-2 text-2xs text-fg-3"
    editNote.textContent = t("playlist.editOnOtherDevice")
    outer.append(editNote)
  }
  return outer
}

/**
 * Returns the empty-state copy for a playlist list, translated to the active
 * locale. Keep as a function so the value re-evaluates on locale change.
 */
export function getPlaylistListEmptyCopy() {
  return t("list.noPlaylistsCta")
}

// ---------------------------------------------------------------------------
// Health panel rendering (inline, per-row).
// ---------------------------------------------------------------------------

function fmtCount(n) {
  return Number.isFinite(n) ? n.toLocaleString() : "-"
}

function healthRow(label, value, tone, title) {
  const row = document.createElement("div")
  row.className =
    "flex items-center justify-between gap-3 py-1.5 border-b border-line/40 last:border-b-0 text-2xs"
  const dt = document.createElement("dt")
  dt.className = "text-fg-3"
  dt.textContent = label
  const dd = document.createElement("dd")
  dd.className =
    "tabular-nums text-end " +
    (tone === "good"
      ? "text-good"
      : tone === "warn"
      ? "text-warn"
      : tone === "bad"
      ? "text-bad"
      : tone === "unmeasured"
      ? "text-fg-3 italic"
      : "text-fg-2")
  if (value && typeof value === "object" && "nodeType" in value) {
    dd.appendChild(value)
  } else {
    dd.textContent = String(value ?? "-")
  }
  if (title) dd.title = title
  row.append(dt, dd)
  return row
}

/**
 * Render the eight-row health snapshot for `entry` into `panel`. Replaces
 * the panel's children. Wires a Refresh button that re-runs ensureUserInfo
 * and repaints. In compact mode (sidebar switcher) also surfaces Edit +
 * Delete buttons here, since the row no longer renders them inline.
 *
 * @param {HTMLElement} panel
 * @param {any} entry
 * @param {{ isCompact?: boolean, isActive?: boolean, onAfterRemove?: () => void | Promise<void> }} [opts]
 */
function paintPlaylistHealthInto(panel, entry, opts = {}) {
  const { isCompact = false, isActive = false, onAfterRemove } = opts
  // Remember the focused footer control so replaceChildren() does not drop focus to body.
  const focusedEl =
    document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)
      ? document.activeElement
      : null
  const focusedRole = focusedEl?.dataset.role || null
  const focusedKind = focusedEl?.dataset.kind || null
  const h = getPlaylistHealth(entry._id)

  const accountTone =
    h.account.status === "active"
      ? "good"
      : h.account.status === "expired"
      ? "bad"
      : h.account.status === "inactive"
      ? "warn"
      : "neutral"
  const accountLabel =
    h.account.status === "active"
      ? t("settings.health.accountActive")
      : h.account.status === "expired"
      ? t("settings.health.accountExpired")
      : h.account.status === "inactive"
      ? t("settings.health.accountInactive")
      : t("settings.health.accountUnknown")

  const conns =
    h.account.activeConnections != null && h.account.maxConnections != null
      ? `${h.account.activeConnections} / ${h.account.maxConnections}`
      : "-"
  const connsTone =
    h.account.maxConnections && h.account.activeConnections != null
      ? h.account.activeConnections >= h.account.maxConnections
        ? "warn"
        : "good"
      : "neutral"

  let expiryText = "-"
  let expiryTone = "neutral"
  if (h.account.expDateMs) {
    const days = h.account.daysUntilExpiry
    const date = fmtAbsDate(h.account.expDateMs)
    if (days != null && days < 0) {
      expiryText = t("settings.health.expiredOn", { date })
      expiryTone = "bad"
    } else if (days != null && days <= 7) {
      expiryText = t("settings.health.expiresInDays", { days, date })
      expiryTone = "warn"
    } else if (days != null) {
      expiryText = t("settings.health.expiresInDays", { days, date })
      expiryTone = "good"
    } else {
      expiryText = date
      expiryTone = "neutral"
    }
  }

  const liveText = h.catalog.live.fetchedAt
    ? `${fmtCount(h.catalog.live.itemCount)} · ${fmtAgo(h.catalog.live.fetchedAt)}`
    : "-"
  const vodText = h.catalog.vod.fetchedAt
    ? `${fmtCount(h.catalog.vod.itemCount)} · ${fmtAgo(h.catalog.vod.fetchedAt)}`
    : "-"
  const seriesText = h.catalog.series.fetchedAt
    ? `${fmtCount(h.catalog.series.itemCount)} · ${fmtAgo(h.catalog.series.fetchedAt)}`
    : "-"

  const epgText = h.epg.fetchedAt
    ? `${fmtCount(h.epg.channelsWithProgrammes)} · ${fmtAgo(h.epg.fetchedAt)}`
    : "-"

  const provText =
    h.provider.successes || h.provider.failures
      ? `${h.provider.successes} ok · ${h.provider.failures} fail · ${t(
          "settings.health.lastOk"
        )} ${fmtAgo(h.provider.lastSuccessAt)}`
      : "-"
  const provTone =
    h.provider.failures > 0 &&
    h.provider.lastFailureAt > h.provider.lastSuccessAt
      ? "warn"
      : h.provider.successes
      ? "good"
      : "unmeasured"

  // No i18n key for "not loaded on this page" - reuse the panel helper copy as a tooltip.
  const notLoadedHereTitle = t("settings.health.helper")

  const list = document.createElement("dl")
  list.className = "flex flex-col gap-0"

  list.appendChild(healthRow(t("settings.health.account"), accountLabel, accountTone))
  list.appendChild(healthRow(t("settings.health.connections"), conns, connsTone))
  list.appendChild(healthRow(t("settings.health.expiry"), expiryText, expiryTone))
  const repaintWithFreshEntry = async () => {
    const fresh = await getEntryById(entry._id)
    paintPlaylistHealthInto(panel, fresh || entry, opts)
  }
  const kindRow = (kind, labelKey, text) => {
    const enabled = isKindEnabled(entry, kind)
    const tone = enabled && h.catalog[kind].fetchedAt ? "good" : "neutral"
    if (entry.type !== "xtream") return healthRow(t(labelKey), text, tone)
    const value = document.createElement("span")
    value.className = "inline-flex items-center gap-2"
    const valueText = document.createElement("span")
    valueText.textContent = enabled ? text : t("kinds.off")
    const toggle = document.createElement("button")
    toggle.type = "button"
    toggle.dataset.role = "kind-toggle"
    toggle.dataset.kind = kind
    toggle.setAttribute("role", "switch")
    toggle.setAttribute("aria-checked", String(enabled))
    toggle.setAttribute("aria-label", t(labelKey))
    toggle.textContent = enabled ? t("kinds.turnOff") : t("kinds.turnOn")
    toggle.className =
      "inline-flex min-h-11 items-center whitespace-nowrap rounded-lg border border-line bg-bg px-3 text-xs text-fg-2 hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:border-accent transition-colors"
    toggle.addEventListener("click", async (ev) => {
      ev.stopPropagation()
      pendingKindFocus = { entryId: entry._id, kind, at: Date.now() }
      toggle.disabled = true
      const current = await getEntryById(entry._id)
      const result = await setEntryKindEnabled(entry._id, kind, !isKindEnabled(current || entry, kind))
      if (!result.ok && result.reason === "last-kind") toastError(t("kinds.lastOne"))
      await repaintWithFreshEntry()
    })
    value.append(valueText, toggle)
    return healthRow(t(labelKey), value, tone)
  }
  list.appendChild(kindRow("live", "settings.health.live", liveText))
  list.appendChild(kindRow("vod", "settings.health.vod", vodText))
  list.appendChild(kindRow("series", "settings.health.series", seriesText))
  list.appendChild(
    healthRow(
      t("settings.health.epg"),
      epgText,
      h.epg.fetchedAt ? "good" : "unmeasured",
      h.epg.fetchedAt ? undefined : notLoadedHereTitle
    )
  )
  list.appendChild(
    healthRow(
      t("settings.health.provider"),
      provText,
      provTone,
      provTone === "unmeasured" ? notLoadedHereTitle : undefined
    )
  )
  if (h.provider.lastError && h.provider.failures > 0) {
    const errEl = document.createElement("span")
    errEl.className = "text-bad break-all"
    errEl.textContent = redactUrl(h.provider.lastError)
    list.appendChild(healthRow(t("settings.health.lastError"), errEl, "bad"))
  }

  const refresh = document.createElement("button")
  refresh.type = "button"
  refresh.dataset.role = "refresh"
  refresh.textContent = t("settings.health.refresh")
  refresh.className =
    "inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-bg h-8 px-3 text-xs text-fg-2 hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:border-accent transition-colors"
  refresh.addEventListener("click", async (ev) => {
    ev.stopPropagation()
    refresh.setAttribute("disabled", "")
    refresh.classList.add("opacity-60")
    try {
      const active = await getActiveEntry()
      if (active?._id === entry._id) {
        const creds = await loadCreds()
        await refreshPlaylistHealth(entry._id, creds)
      }
    } catch {}
    refresh.removeAttribute("disabled")
    refresh.classList.remove("opacity-60")
    paintPlaylistHealthInto(panel, entry, opts)
  })

  // Per-playlist "Run diagnostic" button. Shown for xtream and m3u entries
  // (local-m3u has nothing remote to probe). Result renders inside the
  // health panel below the existing rows so the user doesn't lose context.
  //
  // Reuse the previous result element across repaints (Refresh button calls
  // paintPlaylistHealthInto again, which would otherwise drop the diagnostic
  // panel the user just ran).
  const supportsDiagnostic = entry.type === "xtream" || entry.type === "m3u"
  let diagnosticResultEl = panel.querySelector("[data-diagnostic-result]")
  if (!diagnosticResultEl) {
    diagnosticResultEl = document.createElement("div")
    diagnosticResultEl.setAttribute("data-diagnostic-result", "")
    diagnosticResultEl.setAttribute("role", "status")
    diagnosticResultEl.setAttribute("aria-live", "polite")
    diagnosticResultEl.setAttribute("aria-atomic", "false")
    diagnosticResultEl.className = "mt-3 hidden"
  }
  let diagnostic = null
  if (supportsDiagnostic) {
    diagnostic = document.createElement("button")
    diagnostic.type = "button"
    diagnostic.dataset.role = "diagnostic"
    diagnostic.textContent = t("diagnostic.runFull")
    diagnostic.className = refresh.className
    diagnostic.addEventListener("click", async (ev) => {
      ev.stopPropagation()
      diagnostic.setAttribute("disabled", "")
      diagnostic.classList.add("opacity-60")
      diagnosticResultEl.classList.remove("hidden")
      diagnosticResultEl.className =
        "mt-3 flex flex-col gap-2.5 rounded-xl border border-line bg-surface px-3.5 py-3 text-sm leading-relaxed text-fg-2"
      diagnosticResultEl.textContent = t("diagnostic.running")
      try {
        const { runXtreamDiagnostic, runM3UDiagnostic, renderDiagnosticInto } =
          await import("./diagnostic.ts")
        // Same incremental render as the login page so users see rows
        // trickle in rather than staring at "Running…" for 10 seconds.
        const onProgress = (partialSteps) => {
          renderDiagnosticInto(diagnosticResultEl, {
            steps: partialSteps,
            verdict: "running",
            verdictMessage: t("diagnostic.running"),
          })
        }
        const runOptions = {
          onProgress,
          entry: {
            epgUrl: entry.epgUrl,
            additionalEpgUrls: entry.additionalEpgUrls,
            disableProviderEpg: entry.disableProviderEpg,
            liveContainer: entry.liveContainer,
            type: entry.type,
            dns: entry.dns,
          },
          sampleStreamUrl: resolveSampleStreamUrl(entry) || undefined,
        }
        let result
        if (entry.type === "xtream") {
          result = await runXtreamDiagnostic({
            serverUrl: entry.serverUrl,
            username: entry.username,
            password: entry.password,
          }, runOptions)
        } else {
          result = await runM3UDiagnostic(entry.url, runOptions)
        }
        renderDiagnosticInto(diagnosticResultEl, result)
      } catch (error) {
        diagnosticResultEl.textContent = redactUrl(error?.message || error)
      } finally {
        diagnostic.removeAttribute("disabled")
        diagnostic.classList.remove("opacity-60")
        // Repaint so the rows above reflect the requests the diagnostic just made.
        paintPlaylistHealthInto(panel, entry, opts)
      }
    })
  }

  const footer = document.createElement("div")
  footer.className = "mt-3 flex flex-wrap items-center gap-2"
  const footerLeft = document.createElement("div")
  footerLeft.className = "inline-flex items-center gap-2"
  footerLeft.appendChild(refresh)
  if (diagnostic) footerLeft.appendChild(diagnostic)
  footer.appendChild(footerLeft)

  if (isCompact) {
    const actions = document.createElement("div")
    actions.className = "ms-auto inline-flex items-center gap-2"

    const editUnreachable = editUnreachableOnTv(entry)
    const edit = editUnreachable ? null : document.createElement("a")
    if (edit) {
      edit.href = editHrefFor(entry)
      edit.dataset.role = "edit"
      edit.title = t("playlist.editAria", { title: entry.title })
      edit.setAttribute("aria-label", t("playlist.editAria", { title: entry.title }))
      edit.className = COMPACT_ICON_ACTION_CLASS
      edit.innerHTML = `<span class="inline-flex text-sm">${ICON_PENCIL}</span>`
    }

    const exportBtn = buildExportButton(entry, true)
    const rawBtn = supportsRawPlaylist(entry) ? buildRawDownloadButton(entry, true) : null

    const del = document.createElement("button")
    del.type = "button"
    del.dataset.role = "delete"
    del.title = t("playlist.removeAria", { title: entry.title })
    del.setAttribute("aria-label", t("playlist.removeAria", { title: entry.title }))
    del.className =
      "inline-flex items-center justify-center rounded-lg border border-line bg-bg h-8 w-8 text-fg-2 hover:bg-bad/10 hover:text-bad hover:border-bad/40 focus-visible:bg-bad/10 focus-visible:text-bad focus-visible:border-bad/40 transition-colors outline-none"
    del.innerHTML = `<span class="inline-flex text-sm">${ICON_TRASH}</span>`
    del.addEventListener("click", async (ev) => {
      ev.stopPropagation()
      const activeEntry = await getActiveEntry()
      const isActiveEntry = activeEntry?._id === entry._id
      const messageLines = []
      if (isActiveEntry) messageLines.push(t("playlist.removeConfirmActive"))
      messageLines.push(t("playlist.removeConfirm", { title: entry.title }))
      messageLines.push(t("playlist.removeConfirmDetail"))
      const ok = await confirmDialog({
        title: t("playlist.removeAria", { title: entry.title }),
        message: messageLines.join("\n"),
        confirmLabel: t("common.remove"),
        destructive: true,
      })
      if (!ok) return
      await removeEntry(entry._id)
      if (onAfterRemove) await onAfterRemove()
    })

    const mergedToggle = buildMergedToggle(entry, isActive, true)
    if (edit) actions.append(mergedToggle, edit)
    else actions.append(mergedToggle)
    if (rawBtn) actions.append(rawBtn)
    actions.append(exportBtn, del)
    footer.appendChild(actions)

    if (editUnreachable) {
      const editNote = document.createElement("p")
      editNote.className = "w-full text-2xs text-fg-3"
      editNote.textContent = t("playlist.editOnOtherDevice")
      footer.appendChild(editNote)
    }
  }

  if (supportsDiagnostic) {
    panel.replaceChildren(list, footer, diagnosticResultEl)
  } else {
    panel.replaceChildren(list, footer)
  }

  if (focusedRole) {
    const kindSelector = focusedKind ? `[data-kind="${focusedKind}"]` : ""
    const refocusEl = panel.querySelector(`[data-role="${focusedRole}"]${kindSelector}`)
    if (refocusEl instanceof HTMLElement) refocusEl.focus({ preventScroll: true })
  }
}
