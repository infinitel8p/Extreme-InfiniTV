// TV Settings: a single scrollable row list covering playlists, display, playback, receiver and support.
import type { TvView, TvViewContext } from "@/scripts/tv/router"
import { navigate } from "astro:transitions/client"
import { t, LOCALE_EVENT, getActiveLocale, getAvailableLocales, setLocale } from "@/scripts/lib/i18n"
import { registerFocusSection, keepFocusedInView, remPx } from "@/scripts/tv/focus"
import { applyRootFontSizePx } from "@/scripts/tv/root-font-size"
import { getEntries, getActiveEntry, getMergedEntries, loadCreds, isLocalM3UHost, isCustomHost, isTauri } from "@/scripts/lib/creds.js"
import { getPlaylistListEmptyCopy } from "@/scripts/lib/playlist-rows.js"
import { getUiMode, setUiMode, type UiMode } from "@/scripts/lib/ui-mode"
import { classicRouteFor } from "@/scripts/lib/tv-routes"
import { renderTvPlaylistRow } from "@/scripts/tv/ui/playlist-row"
import { createActionSheet, type ActionSheetHandle } from "@/scripts/tv/ui/action-sheet"
import { attachDialogSpatialNav } from "@/scripts/lib/dialog-spatial-nav"
import { confirmDialog } from "@/scripts/lib/confirm-dialog"
import {
  createSettingsList,
  openChoiceDialog,
  type SettingsRow,
  type SettingsListHandle,
  type ChoiceOption,
} from "@/scripts/tv/ui/settings-list"
import {
  getReceiverBootEnabled,
  setReceiverBootEnabled,
  getReceiverDeviceName,
  setReceiverDeviceName,
  getUpdateChannel,
  setUpdateChannel,
  getTvOverscan,
  setTvOverscan,
  TV_OVERSCAN_EVENT,
  TV_OVERSCAN_VALUES,
  getAccent,
  setAccent,
  ACCENT_PRESETS,
  ACCENT_RANDOM_ID,
  ACCENT_RANDOM_SWATCH,
  getLanguageGroupingEnabled,
  setLanguageGroupingEnabled,
  getContentLanguage,
  setContentLanguage,
  getGlobalDns,
  setGlobalDns,
  getPerfMode,
  setPerfMode,
  getHubMarqueeEnabled,
  setHubMarqueeEnabled,
  getSubtitleScale,
  setSubtitleScale,
} from "@/scripts/lib/app-settings.js"
import { SUBTITLE_SCALE_SIZES, SUBTITLE_SCALE_LABEL_KEYS, type SubtitleScale } from "@/scripts/lib/subtitle-scale"
import { getOffsetSetting, setOffsetSetting } from "@/scripts/lib/epg-data.js"
import { parseDnsServer } from "@/scripts/lib/dns-config.ts"
import { dnsProxyAvailable } from "@/scripts/lib/dns-proxy.ts"
import {
  runDnsCheck,
  describeDnsError,
  formatDnsOutcome,
  dnsOutcomeTone,
  dnsShortLabel,
  hostnameOf,
} from "@/scripts/lib/dns-test.ts"
import { LANGUAGE_TOKENS, languageTagLabel } from "@/scripts/lib/language-tags.ts"
import { isLanguageGroupingExplicitlyEnabled } from "@/scripts/lib/language-groups.ts"
import { memoryConservative, resetEffectTierCache, type EffectTier } from "@/scripts/tv/motion"
import { checkForUpdate, isPlayStoreInstall, getPlayStoreUrl, getCurrentAppVersion } from "@/scripts/lib/update-check"
import { openExternal } from "@/scripts/lib/external-link"
import { collectDiagnosticBundle } from "@/scripts/lib/diagnostic-bundle"
import { clearAll as clearAllCache } from "@/scripts/lib/cache.js"
import { clearNativeDownloads } from "@/scripts/lib/downloads.js"
import { clearImageCache } from "@/scripts/lib/img-cache"
import { saveBackupSnapshot, loadBackupSnapshot, hasBackupSnapshot } from "@/scripts/lib/backup-snapshot"
import { pickAndRestoreBackup, restoreBackupText } from "@/scripts/lib/restore-backup"
import { exportBackupWithToasts } from "@/scripts/lib/export-backup"
import { toastSuccess, toastError } from "@/scripts/lib/toast"
import { log } from "@/scripts/lib/log"
import {
  ICON_X,
  ICON_LIST_DETAILS,
  ICON_WORLD,
  ICON_CLOCK_EDIT,
  ICON_ASPECT_RATIO,
  ICON_DEVICE_TV,
  ICON_USER,
  ICON_EXTERNAL_LINK,
  ICON_REFRESH,
  ICON_COPY,
  ICON_DOWNLOAD,
  ICON_TRASH,
  ICON_ALERT_TRIANGLE,
  ICON_PLAYLIST_ADD,
  ICON_FOLDER_PLUS,
  ICON_PALETTE,
  ICON_TEXT_SIZE,
  ICON_LANGUAGE,
  ICON_ARROWS_SHUFFLE,
  ICON_SPARKLES,
  ICON_BOLT,
} from "@/scripts/lib/icons"

const SETTINGS_SECTION_ID = "tv-settings"
const KEEP_IN_VIEW_REM = 7.5

const THEME_KEY = "xt_theme"
const FONT_SCALE_KEY = "xt_font_scale"
const FONT_SCALE_PRESETS: Array<{ value: number; labelKey: string }> = [
  { value: 0.875, labelKey: "tv.settings.interfaceSize.smaller" },
  { value: 1, labelKey: "tv.settings.interfaceSize.default" },
  { value: 1.125, labelKey: "tv.settings.interfaceSize.medium" },
  { value: 1.25, labelKey: "tv.settings.interfaceSize.large" },
  { value: 1.5, labelKey: "tv.settings.interfaceSize.largest" },
]

function readTheme(): string {
  try {
    return localStorage.getItem(THEME_KEY) || "system"
  } catch {
    return "system"
  }
}

function themeLabelKey(theme: string): string {
  if (theme === "light") return "settings.theme.light"
  if (theme === "dark") return "settings.theme.dark"
  return "settings.theme.system"
}

function accentLabelKey(accent: string): string {
  return `settings.accent.${accent}`
}

function uiModeLabelKey(mode: UiMode): string {
  if (mode === "tv") return "settings.uiMode.tv"
  if (mode === "desktop") return "settings.uiMode.desktop"
  return "settings.uiMode.auto"
}

// Mirrors settings.astro's commitTheme(), minus the view-transition sweep.
function applyTheme(theme: string): void {
  const root = document.documentElement
  if (theme === "light") {
    root.style.colorScheme = "light"
    root.setAttribute("data-theme", "light")
  } else if (theme === "dark") {
    root.style.colorScheme = "dark"
    root.setAttribute("data-theme", "dark")
  } else {
    root.style.colorScheme = ""
    root.removeAttribute("data-theme")
  }
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {}
}

function readFontScale(): number {
  try {
    const stored = parseFloat(localStorage.getItem(FONT_SCALE_KEY) || "1")
    return Number.isFinite(stored) && stored >= 0.75 && stored <= 2 ? stored : 1
  } catch {
    return 1
  }
}

function fontScaleLabelKey(scale: number): string {
  const preset = FONT_SCALE_PRESETS.find((entry) => Math.abs(entry.value - scale) < 0.001)
  return preset?.labelKey || "tv.settings.interfaceSize.default"
}

function applyFontScale(scale: number): void {
  document.documentElement.style.setProperty("--xt-font-scale", String(scale))
  applyRootFontSizePx()
  try {
    if (scale === 1) localStorage.removeItem(FONT_SCALE_KEY)
    else localStorage.setItem(FONT_SCALE_KEY, String(scale))
  } catch {}
}

const TV_EFFECTS_KEY = "xt_tv_effects"

/** "" means auto (classifyEffectTier decides); otherwise the user's forced tier. */
function readVisualEffectsOverride(): "" | EffectTier {
  try {
    const stored = localStorage.getItem(TV_EFFECTS_KEY)
    return stored === "full" || stored === "lite" ? stored : ""
  } catch {
    return ""
  }
}

function visualEffectsLabelKey(override: "" | EffectTier): string {
  if (override === "full") return "tv.settings.visualEffects.full"
  if (override === "lite") return "tv.settings.visualEffects.lite"
  return "tv.settings.visualEffects.auto"
}

function applyVisualEffectsOverride(override: "" | EffectTier): void {
  try {
    if (override) localStorage.setItem(TV_EFFECTS_KEY, override)
    else localStorage.removeItem(TV_EFFECTS_KEY)
  } catch {}
  // effectTier() is memoized per session; drop the cache so lite/full-gated code and
  // the html[data-tv-effects] attribute reflect the new override immediately.
  resetEffectTierCache()
}

function isRealAndroidTv(): boolean {
  try {
    return window.AndroidDeviceInfo?.isTv?.() === true
  } catch {
    return false
  }
}

function formatUtcOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+"
  const abs = Math.abs(minutes)
  const hours = Math.floor(abs / 60)
  const remainder = abs % 60
  return `UTC${sign}${String(hours).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
}

function shareLogsAvailable(): boolean {
  return typeof window.AndroidLog?.shareNewestLog === "function"
}

// Lite tier skips the multi-map grouping index unless the user explicitly opted in.
function languageGroupingAllowed(): boolean {
  return memoryConservative() ? isLanguageGroupingExplicitlyEnabled() : getLanguageGroupingEnabled()
}

let snapshotAvailable = false

const view: TvView = {
  mount(root: HTMLElement, _ctx: TvViewContext) {
    const state = {
      destroyed: false,
      playlistId: "",
      currentVersion: "",
    }

    const unsubs: Array<() => void> = []
    let list: SettingsListHandle | null = null
    let playlistsDialogEl: HTMLDialogElement | null = null
    let playlistActionSheet: ActionSheetHandle | null = null
    let deviceNameDialogEl: HTMLDialogElement | null = null
    let dnsDialogEl: HTMLDialogElement | null = null

    async function renderRows(): Promise<void> {
      if (state.destroyed || !list) return
      const activeEntry = await getActiveEntry()
      const mergedEntries = await getMergedEntries()
      if (state.destroyed || !list) return
      state.playlistId = activeEntry?._id || ""

      const rows: SettingsRow[] = []

      rows.push({
        id: "playlists",
        icon: ICON_LIST_DETAILS,
        label: t("tv.settings.playlists"),
        value:
          activeEntry && mergedEntries.length > 1
            ? t("tv.settings.playlistsMergedValue", { title: activeEntry.title, count: mergedEntries.length - 1 })
            : activeEntry?.title || t("list.noPlaylistSelected"),
        kind: "action",
        onActivate: () => void openPlaylistsDialog(),
      })

      rows.push({
        id: "theme",
        icon: ICON_PALETTE,
        label: t("settings.theme.label"),
        value: t(themeLabelKey(readTheme())),
        kind: "choice",
        onActivate: () => void pickTheme(),
      })

      const effectiveAccentId =
        typeof activeEntry?.accent === "string" && ACCENT_PRESETS.includes(activeEntry.accent)
          ? activeEntry.accent
          : getAccent()
      rows.push({
        id: "accent",
        icon: ICON_PALETTE,
        label: t("tv.settings.accent"),
        value: t(accentLabelKey(effectiveAccentId)),
        kind: "choice",
        onActivate: () => void pickAccent(),
      })

      rows.push({
        id: "interface-size",
        icon: ICON_TEXT_SIZE,
        label: t("tv.settings.interfaceSize"),
        value: t(fontScaleLabelKey(readFontScale())),
        kind: "choice",
        onActivate: () => void pickInterfaceSize(),
      })

      if (!isRealAndroidTv()) {
        rows.push({
          id: "ui-mode",
          icon: ICON_DEVICE_TV,
          label: t("settings.uiMode.label"),
          value: t(uiModeLabelKey(getUiMode())),
          kind: "choice",
          onActivate: () => void pickUiMode(),
        })
      }

      rows.push({
        id: "language",
        icon: ICON_WORLD,
        label: t("settings.language.label"),
        value: languageValueLabel(),
        kind: "choice",
        onActivate: () => void pickLanguage(),
      })

      rows.push({
        id: "lang-grouping",
        icon: ICON_LANGUAGE,
        label: t("settings.langGrouping.title"),
        kind: "toggle",
        checked: languageGroupingAllowed(),
        onActivate: () => {
          setLanguageGroupingEnabled(!languageGroupingAllowed())
          void renderRows()
        },
      })

      rows.push({
        id: "content-language",
        icon: ICON_LANGUAGE,
        label: t("settings.contentLang.title"),
        value: contentLanguageValueLabel(),
        kind: "choice",
        onActivate: () => void pickContentLanguage(),
      })

      rows.push({
        id: "epg-offset",
        icon: ICON_CLOCK_EDIT,
        label: t("settings.epgTimezone.title"),
        value: epgOffsetValueLabel(),
        kind: "choice",
        disabled: !state.playlistId,
        onActivate: () => void pickEpgOffset(),
      })

      if (dnsProxyAvailable()) {
        rows.push({
          id: "dns",
          icon: ICON_WORLD,
          label: t("settings.network.dnsLabel"),
          value: dnsShortLabel(getGlobalDns()) || t("dns.notSet"),
          kind: "action",
          onActivate: () => openDnsDialog(),
        })
      }

      rows.push({
        id: "subtitle-size",
        icon: ICON_TEXT_SIZE,
        label: t("settings.subtitles.scale"),
        value: t(SUBTITLE_SCALE_LABEL_KEYS[getSubtitleScale() as SubtitleScale]),
        kind: "choice",
        onActivate: () => void pickSubtitleScale(),
      })

      const overscan = getTvOverscan()
      rows.push({
        id: "overscan",
        icon: ICON_ASPECT_RATIO,
        label: t("settings.tvOverscan.title"),
        value: overscan > 0 ? `${overscan}%` : t("settings.tvOverscan.off"),
        kind: "choice",
        onActivate: () => void pickOverscan(),
      })

      rows.push({
        id: "perf-mode",
        icon: ICON_BOLT,
        label: t("settings.perfMode.title"),
        kind: "toggle",
        checked: getPerfMode(),
        onActivate: () => {
          setPerfMode(!getPerfMode())
          void renderRows()
        },
      })

      rows.push({
        id: "hub-marquee",
        icon: ICON_SPARKLES,
        label: t("settings.hubMarquee.title"),
        kind: "toggle",
        checked: getHubMarqueeEnabled(),
        onActivate: () => {
          setHubMarqueeEnabled(!getHubMarqueeEnabled())
          void renderRows()
        },
      })

      rows.push({
        id: "visual-effects",
        icon: ICON_SPARKLES,
        label: t("tv.settings.visualEffects"),
        value: t(visualEffectsLabelKey(readVisualEffectsOverride())),
        kind: "choice",
        onActivate: () => void pickVisualEffects(),
      })

      if (isTauri) {
        rows.push({
          id: "receiver-boot",
          icon: ICON_DEVICE_TV,
          label: t("settings.receiver.boot.title"),
          kind: "toggle",
          checked: getReceiverBootEnabled(),
          onActivate: () => {
            setReceiverBootEnabled(!getReceiverBootEnabled())
            void renderRows()
          },
        })

        rows.push({
          id: "device-name",
          icon: ICON_USER,
          label: t("settings.receiver.deviceName"),
          value: getReceiverDeviceName() || t("settings.receiver.deviceNamePlaceholder"),
          kind: "action",
          onActivate: () => openDeviceNameDialog(),
        })

        rows.push({
          id: "open-receiver",
          icon: ICON_EXTERNAL_LINK,
          label: t("settings.receiver.openScreen"),
          kind: "action",
          onActivate: () => {
            location.href = "/receiver"
          },
        })
      }

      rows.push({
        id: "updates",
        icon: ICON_REFRESH,
        label: t("settings.about.checkUpdate"),
        value: state.currentVersion ? `v${state.currentVersion}` : "",
        kind: "action",
        onActivate: () => void runUpdateCheck(),
      })

      const updateChannel = getUpdateChannel()
      rows.push({
        id: "update-channel",
        label: t("settings.update.channel"),
        value: t(updateChannel === "beta" ? "settings.update.channelBeta" : "settings.update.channelStable"),
        kind: "choice",
        onActivate: () => void pickUpdateChannel(),
      })

      if (shareLogsAvailable()) {
        rows.push({
          id: "share-logs",
          icon: ICON_COPY,
          label: t("settings.storage.shareLogs"),
          kind: "action",
          onActivate: () => void shareLogs(),
        })
      }

      rows.push({
        id: "export-diagnostics",
        icon: ICON_DOWNLOAD,
        label: t("settings.help.exportDiagnostics"),
        kind: "action",
        onActivate: () => void exportDiagnostics(),
      })

      rows.push({
        id: "export-backup",
        icon: ICON_DOWNLOAD,
        label: t("settings.backup.export"),
        kind: "action",
        onActivate: () => void exportBackup(),
      })

      rows.push({
        id: "import-backup",
        icon: ICON_FOLDER_PLUS,
        label: t("settings.backup.import"),
        kind: "action",
        onActivate: () =>
          void pickAndRestoreBackup({
            fileInput: null,
            logTag: "tv:settings:restore",
            onRestored,
          }),
      })

      rows.push({
        id: "clear-cache",
        icon: ICON_TRASH,
        label: t("settings.storage.clear"),
        kind: "action",
        onActivate: () => void clearCache(),
      })

      rows.push({
        id: "reset-everything",
        icon: ICON_ALERT_TRIANGLE,
        label: t("settings.danger.resetAll"),
        kind: "action",
        onActivate: () => void resetEverything(),
      })

      if (snapshotAvailable) {
        rows.push({
          id: "restore-last",
          label: t("settings.danger.restoreLast"),
          kind: "action",
          onActivate: () => void restoreLastBackup(),
        })
      }

      list.setRows(rows)
    }

    async function onRestored(): Promise<void> {
      if (state.destroyed) return
      void renderRows()
    }

    async function restoreLastBackup(): Promise<void> {
      const text = await loadBackupSnapshot()
      if (state.destroyed) return
      if (!text) {
        toastError(t("settings.toast.backupRestoreFail"), {
          description: t("settings.danger.restoreLastMissing"),
        })
        return
      }
      await restoreBackupText(text, {
        logTag: "tv:settings:restore-last",
        successDuration: 6000,
        onRestored,
      })
    }

    async function exportBackup(): Promise<void> {
      const written = await exportBackupWithToasts({ logTag: "tv:settings:export" })
      if (written) void refreshSnapshotAvailability()
    }

    async function refreshSnapshotAvailability(): Promise<void> {
      const available = await hasBackupSnapshot()
      if (state.destroyed || available === snapshotAvailable) return
      snapshotAvailable = available
      void renderRows()
    }

    function languageValueLabel(): string {
      const active = getActiveLocale()
      const meta = getAvailableLocales().find((locale) => locale.code === active)
      return meta ? `${meta.nativeName} (${meta.code})` : active
    }

    async function pickTheme(): Promise<void> {
      const picked = await openChoiceDialog({
        title: t("settings.theme.label"),
        selectedId: readTheme(),
        options: [
          { id: "system", label: t("settings.theme.system") },
          { id: "light", label: t("settings.theme.light") },
          { id: "dark", label: t("settings.theme.dark") },
        ],
      })
      if (!picked) return
      applyTheme(picked)
      void renderRows()
    }

    async function pickAccent(): Promise<void> {
      const options: ChoiceOption[] = ACCENT_PRESETS.map((id: string) => ({
        id,
        label: t(accentLabelKey(id)),
        swatch: `var(--accent-swatch-${id})`,
      }))
      options.push({
        id: ACCENT_RANDOM_ID,
        label: t(accentLabelKey(ACCENT_RANDOM_ID)),
        swatch: ACCENT_RANDOM_SWATCH,
        icon: ICON_ARROWS_SHUFFLE,
      })
      const picked = await openChoiceDialog({
        title: t("tv.settings.accent"),
        selectedId: getAccent(),
        options,
      })
      if (!picked) return
      setAccent(picked)
      void renderRows()
    }

    async function pickInterfaceSize(): Promise<void> {
      const options: ChoiceOption[] = FONT_SCALE_PRESETS.map((preset) => ({
        id: String(preset.value),
        label: t(preset.labelKey),
      }))
      const picked = await openChoiceDialog({
        title: t("tv.settings.interfaceSize"),
        selectedId: String(readFontScale()),
        options,
      })
      if (!picked) return
      applyFontScale(parseFloat(picked))
      void renderRows()
    }

    async function pickUiMode(): Promise<void> {
      const picked = await openChoiceDialog({
        title: t("settings.uiMode.label"),
        selectedId: getUiMode(),
        options: [
          { id: "auto", label: t("settings.uiMode.auto") },
          { id: "tv", label: t("settings.uiMode.tv") },
          { id: "desktop", label: t("settings.uiMode.desktop") },
        ],
      })
      if (!picked) return
      const mode = picked as UiMode
      setUiMode(mode)
      if (mode === "desktop" || (mode === "auto" && document.documentElement.dataset.tv !== "1")) {
        window.location.href = classicRouteFor(location.pathname, location.search) ?? "/"
        return
      }
      void renderRows()
    }

    async function pickLanguage(): Promise<void> {
      const options: ChoiceOption[] = [
        { id: "__system", label: t("settings.language.system") },
        ...getAvailableLocales().map((locale) => ({
          id: locale.code,
          label: `${locale.nativeName} (${locale.code})`,
        })),
      ]
      const picked = await openChoiceDialog({
        title: t("settings.language.label"),
        selectedId: getActiveLocale(),
        options,
      })
      if (!picked) return
      await setLocale(picked === "__system" ? null : picked)
      void renderRows()
    }

    function contentLanguageValueLabel(): string {
      const tag = getContentLanguage()
      if (!tag) return t("settings.contentLang.auto")
      const locale = getActiveLocale()
      const label = languageTagLabel(tag, locale)
      return `${label} (${tag})`
    }

    async function pickContentLanguage(): Promise<void> {
      const locale = getActiveLocale()
      const options: ChoiceOption[] = [
        { id: "", label: t("settings.contentLang.auto") },
        ...Object.keys(LANGUAGE_TOKENS)
          .map((tag) => ({ tag, label: languageTagLabel(tag, locale) }))
          .sort((first, second) => first.label.localeCompare(second.label, locale))
          .map((entry) => ({ id: entry.tag, label: `${entry.label} (${entry.tag})` })),
      ]
      const picked = await openChoiceDialog({
        title: t("settings.contentLang.title"),
        selectedId: getContentLanguage(),
        options,
      })
      if (picked == null) return
      setContentLanguage(picked)
      void renderRows()
    }

    function epgOffsetValueLabel(): string {
      if (!state.playlistId) return t("list.noPlaylistSelected")
      const setting = getOffsetSetting(state.playlistId)
      return setting === "auto" ? t("epg.timezoneAutoDetect") : formatUtcOffset(Number(setting))
    }

    async function pickEpgOffset(): Promise<void> {
      if (!state.playlistId) return
      const options: ChoiceOption[] = [{ id: "auto", label: t("epg.timezoneAutoDetect") }]
      for (let minutes = -12 * 60; minutes <= 14 * 60; minutes += 30) {
        options.push({ id: String(minutes), label: formatUtcOffset(minutes) })
      }
      const setting = getOffsetSetting(state.playlistId)
      const picked = await openChoiceDialog({
        title: t("settings.epgTimezone.title"),
        selectedId: setting === "auto" ? "auto" : String(setting),
        options,
      })
      if (picked == null) return
      setOffsetSetting(state.playlistId, picked === "auto" ? "auto" : Number(picked))
      void renderRows()
    }

    async function pickSubtitleScale(): Promise<void> {
      const options: ChoiceOption[] = SUBTITLE_SCALE_SIZES.map((size) => ({
        id: size,
        label: t(SUBTITLE_SCALE_LABEL_KEYS[size]),
      }))
      const picked = await openChoiceDialog({
        title: t("settings.subtitles.scale"),
        selectedId: getSubtitleScale(),
        options,
      })
      if (picked == null) return
      setSubtitleScale(picked as SubtitleScale)
      void renderRows()
    }

    async function pickOverscan(): Promise<void> {
      const options: ChoiceOption[] = (TV_OVERSCAN_VALUES as number[]).map((value) => ({
        id: String(value),
        label: value === 0 ? t("settings.tvOverscan.off") : `${value}%`,
      }))
      const picked = await openChoiceDialog({
        title: t("settings.tvOverscan.title"),
        selectedId: String(getTvOverscan()),
        options,
      })
      if (picked == null) return
      setTvOverscan(Number(picked))
      void renderRows()
    }

    async function pickVisualEffects(): Promise<void> {
      const options: ChoiceOption[] = [
        { id: "", label: t("tv.settings.visualEffects.auto") },
        { id: "full", label: t("tv.settings.visualEffects.full") },
        { id: "lite", label: t("tv.settings.visualEffects.lite") },
      ]
      const picked = await openChoiceDialog({
        title: t("tv.settings.visualEffects"),
        selectedId: readVisualEffectsOverride(),
        options,
      })
      if (picked == null) return
      applyVisualEffectsOverride(picked === "full" || picked === "lite" ? picked : "")
      void renderRows()
    }

    function ensureDeviceNameDialog(): HTMLDialogElement {
      if (deviceNameDialogEl) return deviceNameDialogEl
      const dialog = document.createElement("dialog")
      dialog.id = "tv-settings-device-name-dialog"
      dialog.className =
        "m-auto w-[26rem] max-w-[90vw] rounded-2xl border border-line bg-surface p-6 text-fg backdrop:bg-black/70"

      const heading = document.createElement("h2")
      heading.dataset.role = "title"
      heading.className = "text-lg font-semibold"

      const input = document.createElement("input")
      input.type = "text"
      input.dataset.role = "input"
      input.className = "field-input mt-4 w-full"

      const actions = document.createElement("div")
      actions.className = "mt-4 flex justify-end gap-2"
      const cancelButton = document.createElement("button")
      cancelButton.type = "button"
      cancelButton.dataset.role = "cancel"
      cancelButton.className = "btn"
      const saveButton = document.createElement("button")
      saveButton.type = "button"
      saveButton.dataset.role = "save"
      saveButton.className = "btn-primary"
      actions.append(cancelButton, saveButton)

      dialog.append(heading, input, actions)
      document.body.appendChild(dialog)

      cancelButton.addEventListener("click", () => dialog.close())
      saveButton.addEventListener("click", () => {
        setReceiverDeviceName(input.value.trim())
        dialog.close()
        void renderRows()
      })
      attachDialogSpatialNav(dialog, { defaultElement: `#${dialog.id} [data-role="input"]` })

      deviceNameDialogEl = dialog
      return dialog
    }

    function openDeviceNameDialog(): void {
      const dialog = ensureDeviceNameDialog()
      const heading = dialog.querySelector<HTMLElement>('[data-role="title"]')
      const input = dialog.querySelector<HTMLInputElement>('[data-role="input"]')
      const cancelButton = dialog.querySelector<HTMLElement>('[data-role="cancel"]')
      const saveButton = dialog.querySelector<HTMLElement>('[data-role="save"]')
      if (heading) heading.textContent = t("settings.receiver.deviceName")
      if (input) {
        input.value = getReceiverDeviceName()
        input.placeholder = t("settings.receiver.deviceNamePlaceholder")
      }
      if (cancelButton) cancelButton.textContent = t("common.cancel")
      if (saveButton) saveButton.textContent = t("common.save")
      if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal()
    }

    function setDnsStatus(status: HTMLElement, tone: "text-bad" | "text-warn" | "text-good", message: string): void {
      status.classList.remove("hidden", "text-bad", "text-warn", "text-good", "text-fg-3")
      status.classList.add(tone)
      status.textContent = message
    }

    async function testDnsDialogInput(dialog: HTMLDialogElement): Promise<void> {
      const input = dialog.querySelector<HTMLInputElement>('[data-role="input"]')
      const status = dialog.querySelector<HTMLElement>('[data-role="status"]')
      const testButton = dialog.querySelector<HTMLButtonElement>('[data-role="test"]')
      if (!input || !status || !testButton) return
      const server = parseDnsServer(input.value.trim())
      if (!server) {
        setDnsStatus(status, "text-bad", t("dns.invalid"))
        return
      }
      const creds = await loadCreds()
      if (state.destroyed) return
      const rawHost = creds?.host || ""
      if (!rawHost || isLocalM3UHost(rawHost) || isCustomHost(rawHost)) {
        setDnsStatus(status, "text-bad", t("dns.noActivePlaylist"))
        return
      }
      testButton.disabled = true
      testButton.textContent = t("dns.testing")
      try {
        const outcome = await runDnsCheck(server, hostnameOf(rawHost), rawHost)
        if (state.destroyed) return
        setDnsStatus(status, dnsOutcomeTone(outcome) === "good" ? "text-good" : "text-warn", formatDnsOutcome(outcome))
      } catch (error) {
        if (state.destroyed) return
        setDnsStatus(status, "text-bad", describeDnsError(error))
      } finally {
        if (!state.destroyed) {
          testButton.disabled = false
          testButton.textContent = t("dns.test")
        }
      }
    }

    function ensureDnsDialog(): HTMLDialogElement {
      if (dnsDialogEl) return dnsDialogEl
      const dialog = document.createElement("dialog")
      dialog.id = "tv-settings-dns-dialog"
      dialog.className =
        "m-auto w-[26rem] max-w-[90vw] rounded-2xl border border-line bg-surface p-6 text-fg backdrop:bg-black/70"

      const heading = document.createElement("h2")
      heading.dataset.role = "title"
      heading.className = "text-lg font-semibold"

      const input = document.createElement("input")
      input.type = "text"
      input.dataset.role = "input"
      input.autocapitalize = "off"
      input.spellcheck = false
      input.inputMode = "url"
      input.className = "field-input font-mono mt-4 w-full"

      const status = document.createElement("p")
      status.dataset.role = "status"
      status.setAttribute("role", "status")
      status.setAttribute("aria-live", "polite")
      status.className = "hidden mt-2 text-sm"

      const actions = document.createElement("div")
      actions.className = "mt-4 flex justify-end gap-2"
      const cancelButton = document.createElement("button")
      cancelButton.type = "button"
      cancelButton.dataset.role = "cancel"
      cancelButton.className = "btn"
      const testButton = document.createElement("button")
      testButton.type = "button"
      testButton.dataset.role = "test"
      testButton.className = "btn"
      const saveButton = document.createElement("button")
      saveButton.type = "button"
      saveButton.dataset.role = "save"
      saveButton.className = "btn-primary"
      actions.append(cancelButton, testButton, saveButton)

      dialog.append(heading, input, status, actions)
      document.body.appendChild(dialog)

      cancelButton.addEventListener("click", () => dialog.close())
      testButton.addEventListener("click", () => void testDnsDialogInput(dialog))
      saveButton.addEventListener("click", () => {
        const raw = input.value.trim()
        if (!raw) {
          setGlobalDns(null)
          dialog.close()
          void renderRows()
          return
        }
        if (!parseDnsServer(raw)) {
          setDnsStatus(status, "text-bad", t("dns.invalid"))
          return
        }
        setGlobalDns(raw)
        dialog.close()
        void renderRows()
      })
      attachDialogSpatialNav(dialog, { defaultElement: `#${dialog.id} [data-role="input"]` })

      dnsDialogEl = dialog
      return dialog
    }

    function openDnsDialog(): void {
      const dialog = ensureDnsDialog()
      const heading = dialog.querySelector<HTMLElement>('[data-role="title"]')
      const input = dialog.querySelector<HTMLInputElement>('[data-role="input"]')
      const status = dialog.querySelector<HTMLElement>('[data-role="status"]')
      const cancelButton = dialog.querySelector<HTMLElement>('[data-role="cancel"]')
      const testButton = dialog.querySelector<HTMLElement>('[data-role="test"]')
      const saveButton = dialog.querySelector<HTMLElement>('[data-role="save"]')
      if (heading) heading.textContent = t("dns.label")
      if (input) {
        input.value = getGlobalDns() || ""
        input.placeholder = t("dns.placeholder")
      }
      if (status) {
        status.classList.add("hidden")
        status.textContent = ""
      }
      if (cancelButton) cancelButton.textContent = t("common.cancel")
      if (testButton) testButton.textContent = t("dns.test")
      if (saveButton) saveButton.textContent = t("common.save")
      if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal()
    }

    async function runUpdateCheck(): Promise<void> {
      const status = await checkForUpdate()
      if (state.destroyed) return
      if (!status) {
        toastError(t("tv.settings.updateCheckFailed"))
        return
      }
      if (!status.updateAvailable) {
        toastSuccess(t("settings.about.upToDate"))
        return
      }
      const opened = await confirmDialog({
        title: t("settings.about.updateAvailable", { version: status.latest }),
        message: status.publishedAt
          ? t("settings.update.releasedOn", { date: new Date(status.publishedAt).toLocaleDateString() })
          : t("settings.update.updateAvailableMsg"),
        confirmLabel: t("tv.settings.openDownloadPage"),
        cancelLabel: t("common.close"),
      })
      if (!opened) return
      const target = isPlayStoreInstall() ? getPlayStoreUrl() : status.latestUrl
      await openExternal(target)
    }

    async function pickUpdateChannel(): Promise<void> {
      const picked = await openChoiceDialog({
        title: t("settings.update.channel"),
        selectedId: getUpdateChannel(),
        options: [
          { id: "stable", label: t("settings.update.channelStable") },
          { id: "beta", label: t("settings.update.channelBeta") },
        ],
      })
      if (!picked) return
      setUpdateChannel(picked)
      void renderRows()
    }

    async function shareLogs(): Promise<void> {
      try {
        const { appLogDir } = await import("@tauri-apps/api/path")
        const dir = await appLogDir()
        const bridge = window.AndroidLog
        const shared = typeof bridge?.shareNewestLog === "function" ? bridge.shareNewestLog(dir) : false
        if (!shared) toastError(t("settings.storage.noLogs"))
      } catch (error) {
        log.warn("[tv:settings] share logs failed:", error)
        toastError(t("settings.storage.shareLogsFail"))
      }
    }

    async function exportDiagnostics(): Promise<void> {
      try {
        const bundle = await collectDiagnosticBundle()
        const isAndroidEnv = /Android/i.test(navigator.userAgent || "")
        let savedTo = ""
        if (isAndroidEnv) {
          const androidFs = await import("@/scripts/lib/android-fs.js")
          let pickerError: unknown = null
          try {
            const written = await androidFs.saveBinaryFile(bundle.filename, bundle.bytes, "application/zip")
            if (!written) return
            try {
              await androidFs.shareFile(written)
            } catch (shareError) {
              log.warn("[tv:settings] diagnostics share failed:", shareError)
            }
          } catch (error) {
            pickerError = error
          }
          if (pickerError) {
            try {
              savedTo = (await androidFs.savePublicBinaryFile(bundle.filename, bundle.bytes, "application/zip")) || ""
            } catch (publicError) {
              log.error("[tv:settings] diagnostics public save failed:", publicError)
              toastError(t("settings.toast.diagnosticsExportFail"))
              return
            }
          }
        } else {
          const { save } = await import("@tauri-apps/plugin-dialog")
          const target = await save({ defaultPath: bundle.filename, filters: [{ name: "ZIP", extensions: ["zip"] }] })
          if (!target) return
          const { writeFile } = await import("@tauri-apps/plugin-fs")
          await writeFile(target, bundle.bytes)
          savedTo = target
        }
        toastSuccess(t("settings.toast.diagnosticsExported"), { description: savedTo || undefined })
      } catch (error) {
        log.error("[tv:settings] export diagnostics failed:", error)
        toastError(t("settings.toast.diagnosticsExportFail"))
      }
    }

    async function clearCache(): Promise<void> {
      const confirmed = await confirmDialog({
        title: t("settings.storage.clear"),
        message: t("settings.storage.helperLong"),
        confirmLabel: t("settings.storage.clear"),
      })
      if (!confirmed) return
      try {
        await clearAllCache()
        await clearImageCache()
        toastSuccess(t("settings.toast.cacheCleared"))
      } catch (error) {
        log.error("[tv:settings] clear cache failed:", error)
        toastError(t("settings.toast.cacheClearFail"))
      }
    }

    async function resetEverything(): Promise<void> {
      const confirmed = await confirmDialog({
        title: t("settings.danger.resetAll"),
        message: t("settings.danger.resetConfirm"),
        confirmLabel: t("settings.danger.resetAll"),
        destructive: true,
      })
      if (!confirmed) return
      try {
        await saveBackupSnapshot()
        void refreshSnapshotAvailability()
      } catch (error) {
        log.warn("[tv:settings] reset backup snapshot failed:", error)
      }
      try {
        await clearAllCache()
      } catch {}
      try {
        clearNativeDownloads()
      } catch {}
      try {
        localStorage.clear()
      } catch {}
      try {
        sessionStorage.clear()
      } catch {}
      try {
        for (const cookie of document.cookie.split(";")) {
          const eqIndex = cookie.indexOf("=")
          const name = (eqIndex > -1 ? cookie.slice(0, eqIndex) : cookie).trim()
          if (!name) continue
          document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
        }
      } catch {}
      try {
        const { Store } = await import("@tauri-apps/plugin-store")
        const store = await Store.load(".xtream.creds.json")
        const keys = await store.keys()
        for (const key of keys) await store.delete(key)
        await store.save()
      } catch (error) {
        log.warn("[tv:settings] reset tauri store failed:", error)
      }
      location.href = "/tv"
    }

    function ensurePlaylistsDialog(): HTMLDialogElement {
      if (playlistsDialogEl) return playlistsDialogEl
      const dialog = document.createElement("dialog")
      dialog.id = "tv-settings-playlists-dialog"
      dialog.className =
        "m-auto max-h-[70vh] w-[28rem] max-w-[90vw] rounded-2xl border border-line bg-surface p-0 text-fg backdrop:bg-black/70"

      const header = document.createElement("div")
      header.className = "flex items-center justify-between gap-4 border-b border-line px-6 py-4"
      const heading = document.createElement("h2")
      heading.dataset.role = "title"
      heading.className = "text-lg font-semibold"
      const closeButton = document.createElement("button")
      closeButton.type = "button"
      closeButton.dataset.role = "close"
      closeButton.className =
        "inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-fg-3 outline-none tv-focus-inset hover:bg-surface-2 hover:text-fg"
      const closeIcon = document.createElement("span")
      closeIcon.className = "inline-flex text-base"
      closeIcon.innerHTML = ICON_X
      closeButton.appendChild(closeIcon)
      closeButton.addEventListener("click", () => dialog.close())
      header.append(heading, closeButton)

      const listEl = document.createElement("div")
      listEl.dataset.role = "list"
      listEl.className = "flex max-h-[45vh] flex-col overflow-y-auto p-2"

      const footer = document.createElement("div")
      footer.className = "border-t border-line p-2"
      const addLink = document.createElement("a")
      addLink.href = "/tv/login"
      addLink.className =
        "flex min-h-11 items-center gap-2.5 rounded-xl px-4 py-2.5 text-sm font-medium text-accent outline-none " +
        "hover:bg-surface-2 tv-focus-inset"
      const addIcon = document.createElement("span")
      addIcon.className = "inline-flex text-base"
      addIcon.innerHTML = ICON_PLAYLIST_ADD
      const addLabel = document.createElement("span")
      addLabel.dataset.role = "add-label"
      addLink.append(addIcon, addLabel)
      footer.appendChild(addLink)

      dialog.append(header, listEl, footer)
      document.body.appendChild(dialog)
      dialog.addEventListener("close", () => void renderRows())
      attachDialogSpatialNav(dialog)

      playlistsDialogEl = dialog
      return dialog
    }

    function ensurePlaylistActionSheet(): ActionSheetHandle {
      if (!playlistActionSheet) playlistActionSheet = createActionSheet("tv-settings-playlist-actions")
      return playlistActionSheet
    }

    async function openPlaylistsDialog(): Promise<void> {
      const dialog = ensurePlaylistsDialog()
      const actionSheet = ensurePlaylistActionSheet()
      const heading = dialog.querySelector<HTMLElement>('[data-role="title"]')
      const closeButton = dialog.querySelector<HTMLElement>('[data-role="close"]')
      const addLabel = dialog.querySelector<HTMLElement>('[data-role="add-label"]')
      if (heading) heading.textContent = t("tv.playlist.switchTitle")
      if (closeButton) closeButton.setAttribute("aria-label", t("common.close"))
      if (addLabel) addLabel.textContent = t("playlist.addCta")
      const listEl = dialog.querySelector<HTMLElement>('[data-role="list"]')

      async function renderList(): Promise<void> {
        if (!listEl) return
        const [entries, active] = await Promise.all([getEntries(), getActiveEntry()])
        listEl.replaceChildren()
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
                  await navigate(location.href, { history: "replace" })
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
        void renderRows()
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
        dialog.querySelector<HTMLElement>('a[href="/tv/login"]')?.focus()
      }

      await renderList()
      if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal()
      const focusTarget =
        listEl?.querySelector<HTMLElement>('[data-tv-row-active="true"]') ||
        listEl?.querySelector<HTMLElement>('[data-role="main"]')
      focusTarget?.focus()
    }

    function onRefreshEvent(): void {
      void renderRows()
    }

    async function loadVersion(): Promise<void> {
      const version = await getCurrentAppVersion()
      if (state.destroyed) return
      state.currentVersion = version || ""
      void renderRows()
    }

    function buildShell(): void {
      root.replaceChildren()

      const heading = document.createElement("h1")
      heading.className = "text-xl font-semibold text-fg"
      heading.textContent = t("nav.settings")

      const scroller = document.createElement("div")
      scroller.id = SETTINGS_SECTION_ID
      // overflow-hidden: keepFocusedInView owns the scrolling, so no native scrollbar.
      scroller.className = "mt-4 min-h-0 flex-1 overflow-hidden"

      list = createSettingsList({ focusSectionId: "tv-settings-rows" })
      scroller.appendChild(list.el)

      const wrap = document.createElement("div")
      wrap.className = "flex h-full flex-col"
      wrap.append(heading, scroller)
      root.appendChild(wrap)

      unsubs.push(registerFocusSection(SETTINGS_SECTION_ID, scroller, { enterTo: "last-focused" }))
      unsubs.push(keepFocusedInView(scroller, "y", () => remPx(KEEP_IN_VIEW_REM)))

      document.addEventListener(LOCALE_EVENT, onRefreshEvent)
      document.addEventListener("xt:active-changed", onRefreshEvent)
      document.addEventListener("xt:entries-updated", onRefreshEvent)
      document.addEventListener(TV_OVERSCAN_EVENT, onRefreshEvent)
    }

    async function boot(): Promise<void> {
      buildShell()
      await renderRows()
      if (state.destroyed || !list) return
      list.el.querySelector<HTMLElement>("[data-focus-key]")?.focus()
      void loadVersion()
      void refreshSnapshotAvailability()
    }

    void boot()

    return () => {
      state.destroyed = true
      document.removeEventListener(LOCALE_EVENT, onRefreshEvent)
      document.removeEventListener("xt:active-changed", onRefreshEvent)
      document.removeEventListener("xt:entries-updated", onRefreshEvent)
      document.removeEventListener(TV_OVERSCAN_EVENT, onRefreshEvent)
      for (const unsub of unsubs) unsub()
      list?.destroy()
      try {
        playlistsDialogEl?.close()
      } catch {}
      playlistsDialogEl?.remove()
      playlistActionSheet?.destroy()
      try {
        deviceNameDialogEl?.close()
      } catch {}
      deviceNameDialogEl?.remove()
      try {
        dnsDialogEl?.close()
      } catch {}
      dnsDialogEl?.remove()
      root.replaceChildren()
    }
  },
}

export default view
