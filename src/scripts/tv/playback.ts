// Local-playback orchestrator for the Android TV browse UI, using the receiver's engine pair.
import {
  createAndroidNativeReceiverEngine,
  createEmbeddedReceiverEngine,
  normalizeReportedDuration,
  type EmbeddedEngineDom,
  type ReceiverEngine,
  type ReceiverEngineCallbacks,
  type ReceiverPlaybackState,
  type ReceiverPlayOptions,
  type ReceiverStatePartial,
} from "@/scripts/receiver/engines"
import {
  playWithFallback,
  selectEngine,
  type EngineRegistry,
  type PlaybackControls,
  type ReceiverEnginePreference,
} from "@/scripts/receiver/engine-select"
import {
  buildVodCastDescriptor,
  isCastableSrc,
  type CastDescriptorV1,
} from "@/scripts/lib/tv-cast-descriptor"
import {
  resolveLiveChannelCastDescriptor,
  resolvePlaylistCreds,
} from "@/scripts/lib/tv-cast-live.js"
import { getPlaylistDnsOverride, getEntries, xtreamCandidatesFor } from "@/scripts/lib/creds.js"
import { resolveCatchupCastDescriptor } from "@/scripts/lib/tv-cast-catchup.ts"
import type { CatchupRequestChannel } from "@/scripts/lib/catchup-resolve.ts"
import { buildMovieStreamUrl, buildSeriesStreamUrl, buildLiveStreamUrl } from "@/scripts/lib/stream-urls.ts"
import { scheduleLiveRecent, settleLiveRecent } from "@/scripts/lib/live-recent.ts"
import { markCompleted, setProgress, getTrackPrefs } from "@/scripts/lib/preferences.js"
import { beginExternalSession, externalSrcKey } from "@/scripts/lib/external-progress.ts"
import { getPlayerBackend, getReceiverEngine, getSubtitleAutoSearch, getSubtitleScale, setSubtitleScale } from "@/scripts/lib/app-settings.js"
import { opensubtitlesAvailable } from "@/scripts/lib/opensubtitles.ts"
import type { SubtitleSearchContext } from "@/scripts/lib/opensubtitles-params.ts"
import {
  attachSubtitleSearch,
  resolveExternalSubtitleFiles,
  seedSubtitleTrackPrefs,
  subtitlePickKey,
  type SubtitleSearchController,
} from "@/scripts/lib/subtitle-fetch.ts"
import { androidNativePlayerAvailable } from "@/scripts/lib/android-video-launcher.js"
import { registerBackInterceptor } from "@/scripts/lib/back-handler"
import { setKeepScreenOn } from "@/scripts/lib/keep-screen-on"
import {
  externalPlayersAvailable,
  getExternalLauncher,
  stopExternalPlayback,
  subscribeExternalPlayerExit,
  type ExternalPlayerKind,
} from "@/scripts/lib/player-runtime.js"
import { surfaceLaunchErrorFallback } from "@/scripts/lib/external-player-button.js"
import { t } from "@/scripts/lib/i18n.js"
import { toast } from "@/scripts/lib/toast.js"
import { log } from "@/scripts/lib/log.js"
import {
  createThrottledProgressWriter,
  siblingsToLiveContext,
  type SiblingChannelInput,
  type ThrottledProgressWriter,
} from "@/scripts/tv/playback-progress"
import { createOsd, type OsdHandle, type OsdLiveChannel } from "@/scripts/tv/ui/osd"
import { openChoiceDialog } from "@/scripts/tv/ui/settings-list"
import { SUBTITLE_SCALE_SIZES, SUBTITLE_SCALE_LABEL_KEYS, type SubtitleScale } from "@/scripts/lib/subtitle-scale"
import { SUBTITLE_DELAY_STEPS_MS, formatDelayStepLabel, formatDelayValue } from "@/scripts/lib/subtitle-delay-steps"
import { createActionSheet, type ActionSheetHandle, type ActionSheetItem } from "@/scripts/tv/ui/action-sheet"
import { resolveZapTarget } from "@/scripts/tv/osd-zap"
import { WHEEL_STEP_THROTTLE_MS, WHEEL_STEP_THRESHOLD } from "./focus"

const PROGRESS_WRITE_INTERVAL_MS = 5000
const SEEK_STEP_SECONDS = 10
const ZAP_IDLE_COMMIT_MS = 1500
// Guards against a runaway digit buffer; no real channel list needs more than this many digits.
const ZAP_MAX_DIGITS = 6
const RETRY_BASE_DISABLE_MS = 2000
const RETRY_MAX_DISABLE_MS = 16000
const CURSOR_HIDE_MS = 2500

/** Escalating backoff for the retry button: 2s, 4s, 8s, 16s (capped) per consecutive failure of the same descriptor. */
export function retryDisableMsForStreak(failureStreak: number): number {
  return Math.min(RETRY_BASE_DISABLE_MS * 2 ** Math.max(0, failureStreak), RETRY_MAX_DISABLE_MS)
}

export interface TvLiveChannel {
  id: string | number
  name: string
  logo?: string | null
  url?: string | null
  userAgent?: string | null
  referer?: string | null
  tvgId?: string | null
  tvgShift?: number | null
  chno?: number | null
  playlistId?: string
  /** Custom-playlist reference whose source channel could no longer be found. */
  unresolved?: true
}

export interface TvPlayLiveInput {
  playlistId: string
  channel: TvLiveChannel
  siblings: TvLiveChannel[]
  /** Identifies the siblings list's source group so the resolution cache can key on it; optional for callers with no stable group (e.g. search results). */
  groupKey?: string | null
}

export interface TvPlayVodInput {
  playlistId: string
  movieId: string | number
  title: string
  logo?: string | null
  containerExt?: string | null
  resumeSeconds?: number
  durationSeconds?: number
  subtitleContext?: SubtitleSearchContext
}

export interface TvPlayEpisodeInput {
  playlistId: string
  seriesId: string | number
  season: number
  episodeNum: number
  episodeId: string | number
  title: string
  seriesName?: string
  logo?: string | null
  containerExt?: string | null
  resumeSeconds?: number
  subtitleContext?: SubtitleSearchContext
}

export interface TvPlayCatchupInput {
  playlistId: string
  channel: CatchupRequestChannel
  startUtcMs: number
  stopUtcMs: number
  title: string
  catchupId?: string | null
  kind?: "programme" | "timeshift"
  timelineStartUtcMs?: number | null
  timelineStopUtcMs?: number | null
  timeshiftAnchorWindow?: { startUtcMs: number; stopUtcMs: number } | null
  seekSeconds?: number
  logo?: string | null
  headers?: { userAgent?: string | null; referer?: string | null }
}

export interface TvPlaybackEvents {
  onLiveChannelChanged?(channelId: string, channelName: string): void
  onEnded?(): void
}

interface ActiveProgressTarget {
  writer: ThrottledProgressWriter
}

interface LiveSiblingInfo {
  name: string
  logo: string | null
  playlistId: string
  id: string | number
  viewKey: string
}

interface ActiveLiveTarget {
  playlistId: string
  initialChannelId: string
  currentChannelId: string
  siblingsById: Map<string, LiveSiblingInfo>
  channels: TvLiveChannel[]
  channelInfo: OsdLiveChannel
  groupKey: string | null
}

let playerDom: EmbeddedEngineDom | null = null
let osd: OsdHandle | null = null
let zapDigits = ""
let zapIdleTimer: ReturnType<typeof setTimeout> | null = null
let registryInstance: EngineRegistry | null = null
let activeEngine: ReceiverEngine | null = null
let startingEngine: ReceiverEngine | null = null
let startingGeneration: number | null = null
let lastPlayAttempt: (() => Promise<boolean>) | null = null
// Identifies what lastPlayAttempt targets, so the retry button's backoff can tell a
// repeat failure against the same descriptor from a fresh one (see retryDisableMsForStreak).
let lastPlayAttemptKey: string | null = null
let focusedElementBeforePlayback: HTMLElement | null = null
let focusedKeyBeforePlayback: string | null = null
let currentEvents: TvPlaybackEvents | null = null
let currentIsLive = false
let currentPlaybackState: ReceiverPlaybackState = "idle"
let currentPositionSeconds = 0
let currentKnownDurationSeconds: number | undefined
let activeProgressTarget: ActiveProgressTarget | null = null
let activeLiveTarget: ActiveLiveTarget | null = null
let sessionErrorToasted = false
let embeddedPresentationActive = false
let externalPlaybackActive = false
let externalPlaybackKind: ExternalPlayerKind | null = null
let externalPlayerExitUnsubscribe: (() => void) | null = null
let playGeneration = 0
// Consecutive-failure streak for the retry button's escalating backoff, keyed to whatever
// lastPlayAttemptKey last errored - reset once a different descriptor starts or succeeds.
let retryFailureKey: string | null = null
let retryFailureStreak = 0
let retryReenableTimer: ReturnType<typeof setTimeout> | null = null
let cursorHideTimer: ReturnType<typeof setTimeout> | null = null
let playbackOptionsSheet: ActionSheetHandle | null = null
let playbackOptionsCleanup: (() => void) | null = null
let subtitleController: SubtitleSearchController | null = null

function disposeSubtitleSearch(): void {
  subtitleController?.dispose()
  subtitleController = null
}

const PLAYBACK_RATE_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const
const SELECTED_MARK = "✓ "

// Re-enables the retry button and drops its backoff timer immediately - called whenever
// a fresh play attempt targets a different descriptor, so its disabled state never outlives
// the failure that caused it.
function clearRetryButtonDisable(): void {
  if (retryReenableTimer) {
    clearTimeout(retryReenableTimer)
    retryReenableTimer = null
  }
  if (playerDom?.errorRetryEl instanceof HTMLButtonElement) setRetryCooldown(playerDom.errorRetryEl, false)
}

// aria-disabled keeps D-pad focus on the button during the cooldown; a real `disabled` would blur it and strand focus.
function setRetryCooldown(button: HTMLButtonElement, active: boolean): void {
  if (active) button.setAttribute("aria-disabled", "true")
  else button.removeAttribute("aria-disabled")
}

function setLastPlayAttempt(attempt: () => Promise<boolean>, key: string): void {
  if (key !== lastPlayAttemptKey) clearRetryButtonDisable()
  lastPlayAttempt = attempt
  lastPlayAttemptKey = key
}

function beginPlayAttempt(): number {
  return ++playGeneration
}

function isStalePlayAttempt(generation: number): boolean {
  return generation !== playGeneration
}

function isEmbeddedActive(): boolean {
  return !!activeEngine && !!registryInstance && activeEngine === registryInstance.embedded
}

function showLiveBannerForCurrentChannel(): void {
  if (!activeLiveTarget) return
  osd?.showLiveBanner(activeLiveTarget.playlistId, activeLiveTarget.channelInfo)
}

function clearZapIdleTimer(): void {
  if (zapIdleTimer) {
    clearTimeout(zapIdleTimer)
    zapIdleTimer = null
  }
}

function cancelZap(): void {
  clearZapIdleTimer()
  zapDigits = ""
  osd?.hideZap()
}

function commitZap(): void {
  clearZapIdleTimer()
  const digits = zapDigits
  zapDigits = ""
  if (!digits || !activeLiveTarget) return
  const resolved = resolveZapTarget(digits, activeLiveTarget.channels)
  if (!resolved) {
    osd?.showZapMiss(digits)
    return
  }
  osd?.hideZap()
  if (resolved.unresolved) {
    toast({
      title: t("stream.error.cantPlay", { channel: resolved.name || `#${resolved.id}` }),
      description: t("stream.error.checkConnection"),
      variant: "error",
    })
    return
  }
  const events = currentEvents ?? {}
  void playLive(
    {
      playlistId: resolved.playlistId ?? activeLiveTarget.playlistId,
      channel: resolved,
      siblings: activeLiveTarget.channels,
      groupKey: activeLiveTarget.groupKey,
    },
    events
  )
}

function appendZapDigit(digit: string): void {
  osd?.hideLiveBanner()
  zapDigits = (zapDigits + digit).slice(-ZAP_MAX_DIGITS)
  osd?.showZapDigits(zapDigits)
  clearZapIdleTimer()
  zapIdleTimer = setTimeout(commitZap, ZAP_IDLE_COMMIT_MS)
}

// Cancels a play attempt that is still mounting (no activeEngine yet), so BACK during the gap works.
function cancelStartingPlayback(): void {
  playGeneration++
  startingEngine?.teardown()
  startingEngine = null
  startingGeneration = null
  currentEvents = null
  activeProgressTarget = null
  activeLiveTarget = null
  disposeSubtitleSearch()
  embeddedPresentationActive = false
  currentIsLive = false
  cancelZap()
  osd?.hideAll()
  const cancelDom = ensureDom()
  cancelDom.playerViewEl?.classList.add("hidden")
  if (cancelDom.playerViewEl) showCursor(cancelDom.playerViewEl)
  restoreFocusAfterPlayback()
}

function isDesktopUiMode(): boolean {
  return document.documentElement.dataset.tv !== "1"
}

// Backspace is a desktop-only back key (see shell.ts's DESKTOP_BACK_KEYS); real TV remotes never send it.
function isBackKey(key: string): boolean {
  return key === "Escape" || key === "GoBack" || key === "BrowserBack" || (key === "Backspace" && isDesktopUiMode())
}

function clearCursorHideTimer(): void {
  if (cursorHideTimer) {
    clearTimeout(cursorHideTimer)
    cursorHideTimer = null
  }
}

function showCursor(host: HTMLElement): void {
  clearCursorHideTimer()
  host.removeAttribute("data-cursor-hidden")
}

function scheduleCursorHide(host: HTMLElement): void {
  clearCursorHideTimer()
  cursorHideTimer = setTimeout(() => {
    cursorHideTimer = null
    const errorVisible = !!playerDom?.errorEl && !playerDom.errorEl.classList.contains("hidden")
    if (errorVisible || osd?.liveBannerVisible() || osd?.vodScrubVisible()) return
    host.setAttribute("data-cursor-hidden", "true")
  }, CURSOR_HIDE_MS)
}

function togglePlayPause(): void {
  if (!activeEngine) return
  activeEngine.control(currentPlaybackState === "paused" ? "resume" : "pause")
  if (isEmbeddedActive()) {
    if (currentIsLive) showLiveBannerForCurrentChannel()
    else osd?.showVodScrub(currentPositionSeconds, currentKnownDurationSeconds)
  }
}

function seekVodTo(targetSeconds: number, flashDeltaSeconds?: number): void {
  if (!activeEngine || currentIsLive) return
  const target = Math.max(0, targetSeconds)
  activeEngine.control("seek", target)
  if (isEmbeddedActive()) osd?.showVodScrub(target, currentKnownDurationSeconds, flashDeltaSeconds)
}

function seekVodBy(deltaSeconds: number): void {
  seekVodTo(currentPositionSeconds + deltaSeconds, deltaSeconds)
}

const SUBTITLE_DELAY_RESET_ID = "reset"

async function openSubtitleDelayChooser(controls: PlaybackControls): Promise<void> {
  let currentSeconds = controls.nudgeSubtitleDelay?.(0)
  while (currentSeconds != null) {
    const picked = await openChoiceDialog({
      title: t("player.subtitleDelay", { value: formatDelayValue(currentSeconds, t) }),
      options: [
        ...SUBTITLE_DELAY_STEPS_MS.map((deltaMs) => ({ id: String(deltaMs), label: formatDelayStepLabel(deltaMs, t) })),
        { id: SUBTITLE_DELAY_RESET_ID, label: t("player.controls.reset") },
      ],
    })
    if (picked == null) return
    if (picked === SUBTITLE_DELAY_RESET_ID) {
      const resetSeconds = controls.nudgeSubtitleDelay?.(0)
      currentSeconds = resetSeconds == null ? null : controls.nudgeSubtitleDelay?.(-resetSeconds)
    } else {
      currentSeconds = controls.nudgeSubtitleDelay?.(Number(picked) / 1000)
    }
  }
}

async function openSubtitleSizeChooser(): Promise<void> {
  const picked = await openChoiceDialog({
    title: t("player.subtitleSize"),
    selectedId: getSubtitleScale(),
    options: SUBTITLE_SCALE_SIZES.map((size) => ({ id: size, label: t(SUBTITLE_SCALE_LABEL_KEYS[size]) })),
  })
  if (picked != null) setSubtitleScale(picked as SubtitleScale)
}

function buildPlaybackOptionsItems(controls: PlaybackControls | null): ActionSheetItem[] {
  const items: ActionSheetItem[] = []
  const searchController = subtitleController
  if (searchController && opensubtitlesAvailable()) {
    items.push({
      label: t("player.subtitles.search"),
      onSelect: () => { void searchController.openDialog() },
    })
  }
  if (!controls) return items

  const audioTracks = controls.listAudioTracks()
  if (audioTracks.length) {
    items.push({ label: t("player.audio"), header: true })
    for (const track of audioTracks) {
      items.push({
        label: track.selected ? `${SELECTED_MARK}${track.label}` : track.label,
        onSelect: () => { void controls.selectAudioTrack(track.id) },
      })
    }
  }

  const subtitleTracks = controls.listSubtitleTracks()
  if (subtitleTracks.length) {
    const subtitlesOff = !subtitleTracks.some((track) => track.selected)
    items.push({ label: t("player.subtitles"), header: true })
    items.push({
      label: subtitlesOff ? `${SELECTED_MARK}${t("player.subtitles.off")}` : t("player.subtitles.off"),
      onSelect: () => { void controls.selectSubtitleTrack(null) },
    })
    for (const track of subtitleTracks) {
      items.push({
        label: track.selected ? `${SELECTED_MARK}${track.label}` : track.label,
        onSelect: () => { void controls.selectSubtitleTrack(track.id) },
      })
    }
  }

  const currentDelaySeconds = controls.nudgeSubtitleDelay?.(0)
  if (currentDelaySeconds != null) {
    items.push({
      label: t("player.subtitleDelay", { value: formatDelayValue(currentDelaySeconds, t) }),
      onSelect: () => { void openSubtitleDelayChooser(controls) },
    })
  }
  items.push({
    label: t("player.subtitleSizeWithValue", { value: t(SUBTITLE_SCALE_LABEL_KEYS[getSubtitleScale() as SubtitleScale]) }),
    onSelect: () => { void openSubtitleSizeChooser() },
  })

  items.push({ label: t("player.controls.speed"), header: true })
  const currentRate = controls.getPlaybackRate()
  for (const rate of PLAYBACK_RATE_OPTIONS) {
    const label = t("player.controls.speedOption", { value: `${rate}x` })
    items.push({
      label: Math.abs(currentRate - rate) < 0.01 ? `${SELECTED_MARK}${label}` : label,
      onSelect: () => controls.setPlaybackRate(rate),
    })
  }

  return items
}

function openPlaybackOptionsSheet(controls: PlaybackControls | null): void {
  if (!playbackOptionsSheet) playbackOptionsSheet = createActionSheet("tv-playback-options")
  const sheet = playbackOptionsSheet
  playbackOptionsCleanup?.()

  const render = () => sheet.open(t("tv.playbackOptions.title"), buildPlaybackOptionsItems(controls))
  render()

  const unsubscribeTracks = controls ? controls.onTracksChanged(render) : () => {}
  const unsubscribeClose = sheet.onClose(() => {
    unsubscribeTracks()
    unsubscribeClose()
    playbackOptionsCleanup = null
  })
  playbackOptionsCleanup = () => {
    unsubscribeTracks()
    unsubscribeClose()
  }
}

function handleKeydown(event: KeyboardEvent): void {
  const key = event.key
  // Zapping stays live through the mount gap, when the player is on screen but has no engine yet.
  if (!activeEngine && embeddedPresentationActive && currentIsLive && /^[0-9]$/.test(key)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    appendZapDigit(key)
    return
  }
  if (!activeEngine && (startingEngine || embeddedPresentationActive || externalPlaybackActive) && isBackKey(key)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (externalPlaybackActive) stopPlayback()
    else cancelStartingPlayback()
    return
  }
  if (!activeEngine) return
  if (document.activeElement === playerDom?.errorRetryEl) return
  // While open, the dialog's own focus/Escape handling owns input (see attachDialogSpatialNav).
  if (playbackOptionsSheet?.isOpen()) return
  const embeddedLive = isEmbeddedActive() && currentIsLive

  if (!zapDigits && (key === "ContextMenu" || key === "Menu" || key === "o" || key === "O")) {
    const controls = activeEngine?.getPlaybackControls?.() ?? null
    if (controls || subtitleController) {
      event.preventDefault()
      event.stopImmediatePropagation()
      openPlaybackOptionsSheet(controls)
      return
    }
  }
  if (embeddedLive && /^[0-9]$/.test(key)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    appendZapDigit(key)
    return
  }
  if (embeddedLive && zapDigits && (key === "Enter" || key === " ")) {
    event.preventDefault()
    event.stopImmediatePropagation()
    commitZap()
    return
  }
  if (embeddedLive && zapDigits && isBackKey(key)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    cancelZap()
    return
  }
  if (key === "Enter" || key === " " || key === "MediaPlayPause") {
    event.preventDefault()
    event.stopImmediatePropagation()
    togglePlayPause()
    return
  }
  if (!currentIsLive && (key === "ArrowLeft" || key === "ArrowRight")) {
    event.preventDefault()
    event.stopImmediatePropagation()
    seekVodBy(key === "ArrowLeft" ? -SEEK_STEP_SECONDS : SEEK_STEP_SECONDS)
    return
  }
  if (embeddedLive && !zapDigits && (key === "ArrowUp" || key === "ArrowDown")) {
    event.preventDefault()
    event.stopImmediatePropagation()
    showLiveBannerForCurrentChannel()
    return
  }
  if (isBackKey(key)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    stopPlayback()
  }
}

function isInteractiveHostTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('button, a, input, [role="button"], [data-role="vod-progress-hit"]')
}

function ensureDom(): EmbeddedEngineDom {
  if (playerDom) return playerDom
  const host = document.getElementById("tv-player-host")
  if (!host) throw new Error("[xt:tv-playback] #tv-player-host missing")

  host.innerHTML = `
    <video id="tv-player-video" class="h-full w-full" playsinline></video>
    <div id="tv-player-title-wrap" class="pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/70 via-black/35 to-transparent pb-10 opacity-0 transition-opacity duration-500">
      <div id="tv-player-title" class="px-6 pt-5 text-xl sm:text-2xl font-medium text-white/95"></div>
    </div>
    <div id="tv-player-loading" class="hidden absolute inset-0 flex flex-col items-center justify-center gap-5 bg-black/40">
      <div id="tv-player-loading-spinner" class="size-10 rounded-full border-2 border-white/20 border-t-white/90 animate-spin motion-reduce:animate-none" aria-hidden="true"></div>
      <p id="tv-player-loading-title" class="max-w-lg px-6 text-center text-lg text-white/85"></p>
      <p id="tv-player-loading-hint" class="hidden mt-2 max-w-lg px-6 text-center text-sm text-white/60" data-i18n="tv.player.externalBackHint">Press Back or Escape to return</p>
    </div>
    <div id="tv-player-paused" class="hidden absolute inset-0 flex items-center justify-center">
      <div class="flex size-24 items-center justify-center rounded-full bg-black/50">
        <svg viewBox="0 0 24 24" class="size-10 text-white/90" aria-hidden="true">
          <rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"></rect>
          <rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"></rect>
        </svg>
      </div>
    </div>
    <div id="tv-player-error" class="hidden absolute inset-0 flex items-center justify-center px-6">
      <div class="flex max-w-md flex-col items-center gap-3 rounded-2xl border border-line bg-surface p-8 text-center">
        <p id="tv-player-error-title" class="text-xl font-semibold text-fg"></p>
        <p id="tv-player-error-message" class="text-base text-fg-3"></p>
        <button id="tv-player-error-retry" type="button" class="mt-2 inline-flex min-h-11 items-center justify-center rounded-xl bg-fg px-5 py-2 text-sm font-semibold text-bg transition-opacity hover:opacity-90 aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"></button>
      </div>
    </div>
  `

  const errorTitleEl = host.querySelector<HTMLElement>("#tv-player-error-title")
  if (errorTitleEl) errorTitleEl.textContent = t("receiver.error.title")
  const errorRetryEl = host.querySelector<HTMLButtonElement>("#tv-player-error-retry")
  if (errorRetryEl) errorRetryEl.textContent = t("receiver.error.retry")
  errorRetryEl?.addEventListener("click", () => {
    if (errorRetryEl.getAttribute("aria-disabled") === "true") return
    const disableMs = retryDisableMsForStreak(retryFailureStreak)
    setRetryCooldown(errorRetryEl, true)
    if (retryReenableTimer) clearTimeout(retryReenableTimer)
    retryReenableTimer = setTimeout(() => {
      setRetryCooldown(errorRetryEl, false)
      retryReenableTimer = null
    }, disableMs)
    void lastPlayAttempt?.()
  })

  osd = createOsd(host, {
    onScrubSeek: (ratio) => {
      if (!currentKnownDurationSeconds) return
      seekVodTo(ratio * currentKnownDurationSeconds)
    },
  })

  playerDom = {
    idleEl: null,
    playerViewEl: host,
    videoEl: host.querySelector<HTMLVideoElement>("#tv-player-video"),
    titleWrapEl: host.querySelector<HTMLElement>("#tv-player-title-wrap"),
    titleEl: host.querySelector<HTMLElement>("#tv-player-title"),
    loadingEl: host.querySelector<HTMLElement>("#tv-player-loading"),
    loadingTitleEl: host.querySelector<HTMLElement>("#tv-player-loading-title"),
    pausedEl: host.querySelector<HTMLElement>("#tv-player-paused"),
    errorEl: host.querySelector<HTMLElement>("#tv-player-error"),
    errorMessageEl: host.querySelector<HTMLElement>("#tv-player-error-message"),
    errorCountdownEl: null,
    errorRetryEl,
  }

  // Bound to the host, not videoEl: artplayer detaches videoEl at mount and mpv-embedded hides it.
  if (isDesktopUiMode()) {
    host.addEventListener("click", (event) => {
      showCursor(host)
      scheduleCursorHide(host)
      if (externalPlaybackActive || isInteractiveHostTarget(event.target)) return
      togglePlayPause()
    })
    let lastSeekWheelAt = 0
    host.addEventListener(
      "wheel",
      (event) => {
        if (externalPlaybackActive || currentIsLive || !activeEngine) return
        event.preventDefault()
        event.stopPropagation()
        if (Math.abs(event.deltaY) < WHEEL_STEP_THRESHOLD) return
        const now = performance.now()
        if (now - lastSeekWheelAt < WHEEL_STEP_THROTTLE_MS) return
        lastSeekWheelAt = now
        seekVodBy(event.deltaY < 0 ? SEEK_STEP_SECONDS : -SEEK_STEP_SECONDS)
      },
      { passive: false }
    )
    let lastOsdRevealAt = 0
    host.addEventListener("mousemove", () => {
      showCursor(host)
      scheduleCursorHide(host)
      if (!activeEngine || !isEmbeddedActive()) return
      const now = performance.now()
      if (now - lastOsdRevealAt < 200) return
      lastOsdRevealAt = now
      if (currentIsLive) {
        if (osd?.liveBannerVisible()) osd.pokeLiveBanner()
        else showLiveBannerForCurrentChannel()
      } else if (osd?.vodScrubVisible()) {
        osd.pokeVodScrub()
      } else {
        osd?.showVodScrub(currentPositionSeconds, currentKnownDurationSeconds)
      }
    })
  }

  document.addEventListener("keydown", handleKeydown, true)
  registerBackInterceptor(() => {
    if (playbackOptionsSheet?.isOpen()) {
      playbackOptionsSheet.close()
      return true
    }
    if (activeEngine || externalPlaybackActive) {
      stopPlayback()
      return true
    }
    if (startingEngine || embeddedPresentationActive) {
      cancelStartingPlayback()
      return true
    }
    return false
  })

  return playerDom
}

function handleReport(partial: ReceiverStatePartial): void {
  if (partial.state) {
    currentPlaybackState = partial.state
    setKeepScreenOn(partial.state === "playing" || partial.state === "loading" || partial.state === "buffering")
  }
  // idle/error report a reset-to-zero position from teardown, not a real playback
  // position; keeping the last tick lets handleSessionEnded's own write below persist it.
  if (typeof partial.positionSeconds === "number" && partial.state !== "idle" && partial.state !== "error") {
    currentPositionSeconds = partial.positionSeconds
  }
  const durationSeconds = normalizeReportedDuration(partial.durationSeconds)
  if (durationSeconds !== undefined) currentKnownDurationSeconds = durationSeconds
  activeProgressTarget?.writer.observe({
    state: partial.state ?? currentPlaybackState,
    positionSeconds: currentPositionSeconds,
    durationSeconds,
  })
  if (partial.state === "error" && activeEngine && !sessionErrorToasted) {
    const isNativeEngine = activeEngine === registryInstance?.native
    const errorPanelVisible = !!playerDom?.errorEl && !playerDom.errorEl.classList.contains("hidden")
    // Embedded engine paints its own error panel; only toast when nothing else told the user.
    if (isNativeEngine || !errorPanelVisible) {
      sessionErrorToasted = true
      toast({ title: t("receiver.error.title"), variant: "error" })
    }
  }
  if (partial.state === "error" && lastPlayAttemptKey) {
    retryFailureStreak = lastPlayAttemptKey === retryFailureKey ? retryFailureStreak + 1 : 1
    retryFailureKey = lastPlayAttemptKey
  } else if (partial.state === "playing" && lastPlayAttemptKey && lastPlayAttemptKey === retryFailureKey) {
    retryFailureKey = null
    retryFailureStreak = 0
  }
}

function restoreFocusAfterPlayback(): void {
  const target = focusedElementBeforePlayback
  const key = focusedKeyBeforePlayback
  focusedElementBeforePlayback = null
  focusedKeyBeforePlayback = null
  if (target && document.contains(target)) {
    target.focus()
    return
  }
  if (!key) return
  document.querySelector<HTMLElement>(`#tv-main [data-focus-key="${CSS.escape(key)}"]`)?.focus()
}

function handleSessionEnded(): void {
  // A mid-resolve attempt has already claimed the next generation; don't bump past it.
  if (startingEngine !== null || activeEngine !== null) playGeneration++
  startingEngine = null
  startingGeneration = null
  if (activeProgressTarget && currentPlaybackState !== "ended" && currentPositionSeconds > 0) {
    activeProgressTarget.writer.observe({
      state: "paused",
      positionSeconds: currentPositionSeconds,
      durationSeconds: currentKnownDurationSeconds,
    })
  }
  activeEngine = null
  activeProgressTarget = null
  activeLiveTarget = null
  disposeSubtitleSearch()
  embeddedPresentationActive = false
  currentIsLive = false
  currentPlaybackState = "idle"
  currentKnownDurationSeconds = undefined
  setKeepScreenOn(false)
  cancelZap()
  osd?.hideAll()
  playbackOptionsSheet?.close()
  if (playerDom?.playerViewEl) showCursor(playerDom.playerViewEl)
  const events = currentEvents
  currentEvents = null
  restoreFocusAfterPlayback()
  events?.onEnded?.()
}

function handleLiveChannelChanged(channelId: string, channelName: string): void {
  if (!activeLiveTarget) return
  activeLiveTarget.currentChannelId = channelId
  const sibling = activeLiveTarget.siblingsById.get(channelId)
  if (sibling) {
    activeLiveTarget.playlistId = sibling.playlistId
    activeLiveTarget.channelInfo = {
      ...activeLiveTarget.channelInfo,
      id: sibling.id,
      name: channelName || sibling.name,
      logo: sibling.logo,
    }
  }
  if (sibling) {
    scheduleLiveRecent({
      playlistId: sibling.playlistId,
      id: sibling.id,
      name: channelName || sibling.name || "",
      logo: sibling.logo ?? null,
    })
  }
  currentEvents?.onLiveChannelChanged?.(sibling?.viewKey ?? channelId, channelName)
}

function handleFinished(finalChannelId: string | null): void {
  settleLiveRecent()
  if (!activeLiveTarget || !finalChannelId) return
  if (finalChannelId !== activeLiveTarget.initialChannelId) {
    const finalSibling = activeLiveTarget.siblingsById.get(finalChannelId)
    currentEvents?.onLiveChannelChanged?.(finalSibling?.viewKey ?? finalChannelId, "")
  }
}

const engineCallbacks: ReceiverEngineCallbacks = {
  report: handleReport,
  onSessionEnded: handleSessionEnded,
  onLiveChannelChanged: handleLiveChannelChanged,
  onFinished: handleFinished,
}

function ensureRegistry(): EngineRegistry {
  if (registryInstance) return registryInstance
  const dom = ensureDom()
  // Singleton engines: only the owning attempt's reports count.
  const embedded: ReceiverEngine = createEmbeddedReceiverEngine(
    dom,
    {
      ...engineCallbacks,
      report: (partial) => { if (embedded === activeEngine || embedded === startingEngine) handleReport(partial) },
    },
    { localInput: true },
  )
  let native: ReceiverEngine | null = null
  if (androidNativePlayerAvailable) {
    native = createAndroidNativeReceiverEngine({
      ...engineCallbacks,
      report: (partial) => { if (native === activeEngine || native === startingEngine) handleReport(partial) },
    })
  }
  registryInstance = { embedded, native }
  return registryInstance
}

function failPlayback(): boolean {
  toast({ title: t("tv.player.unavailable"), variant: "error" })
  return false
}

async function guardPlayback(action: () => Promise<boolean>): Promise<boolean> {
  try {
    return await action()
  } catch (err) {
    log.warn("[xt:tv-playback] play failed:", err)
    return failPlayback()
  }
}

interface SubtitleSessionInput {
  context: SubtitleSearchContext
  pickKey: string
}

interface ExternalTrackContext {
  playlistId: string
  contentKind: "vod" | "episode"
  contentId: string
  extras: Record<string, unknown>
}

interface StartSessionInput {
  events: TvPlaybackEvents
  progressTarget?: ActiveProgressTarget
  liveTarget?: ActiveLiveTarget
  playOptions?: ReceiverPlayOptions
  /** False for catch-up: its embedded-only timeline offset has no external-player equivalent. */
  allowExternal?: boolean
  /** Feeds the mpv external-progress recorder; unset for live/catch-up. */
  externalTrackContext?: ExternalTrackContext
  subtitle?: SubtitleSessionInput
}

function setExternalBackHintVisible(visible: boolean): void {
  const hintEl = document.getElementById("tv-player-loading-hint")
  if (!hintEl) return
  if (visible) hintEl.textContent = t("tv.player.externalBackHint")
  hintEl.classList.toggle("hidden", !visible)
}

function externalPlaybackBackend(): ExternalPlayerKind | null {
  if (!externalPlayersAvailable) return null
  const backend = getPlayerBackend()
  return backend === "mpv" || backend === "vlc" || backend === "iina" ? backend : null
}

// Runs the shared external-session teardown, from a user-initiated stop or the process exiting on its own.
function teardownExternalSession(stopProcess: boolean): void {
  if (externalPlayerExitUnsubscribe) {
    externalPlayerExitUnsubscribe()
    externalPlayerExitUnsubscribe = null
  }
  const kind = externalPlaybackKind
  externalPlaybackKind = null
  externalPlaybackActive = false
  if (kind && stopProcess) void stopExternalPlayback(kind).catch(() => {})
  setKeepScreenOn(false)
  setExternalBackHintVisible(false)
  const teardownDom = ensureDom()
  teardownDom.playerViewEl?.classList.add("hidden")
  if (teardownDom.playerViewEl) showCursor(teardownDom.playerViewEl)
  const events = currentEvents
  currentEvents = null
  activeProgressTarget = null
  activeLiveTarget = null
  disposeSubtitleSearch()
  restoreFocusAfterPlayback()
  events?.onEnded?.()
}

function handleExternalPlayerExited(exitedKind: ExternalPlayerKind): void {
  if (exitedKind !== externalPlaybackKind) return
  teardownExternalSession(false)
}

/** Launches mpv/vlc for local TV-UI playback; resolves false to fall through to the embedded engine. */
async function tryStartExternalPlayback(
  descriptor: CastDescriptorV1,
  backend: ExternalPlayerKind,
  generation: number,
  trackContext?: ExternalTrackContext,
): Promise<boolean> {
  const dom = ensureDom()
  const spinnerEl = dom.loadingEl?.querySelector<HTMLElement>("#tv-player-loading-spinner")
  dom.errorEl?.classList.add("hidden")
  dom.pausedEl?.classList.add("hidden")
  dom.playerViewEl?.classList.remove("hidden")
  dom.loadingEl?.classList.remove("hidden")
  spinnerEl?.classList.add("hidden")
  if (dom.loadingTitleEl) dom.loadingTitleEl.textContent = t("tv.player.externalPlaying", { player: backend.toUpperCase() })
  setExternalBackHintVisible(false)

  const trackPrefs = trackContext
    ? getTrackPrefs(trackContext.playlistId, trackContext.contentKind, trackContext.contentId)
    : null
  const subtitleFiles = trackContext
    ? await resolveExternalSubtitleFiles(
        subtitlePickKey(trackContext.playlistId, trackContext.contentKind, trackContext.contentId)
      )
    : []
  const rememberedTracks = trackPrefs
    ? { audioLang: trackPrefs.audioLang, subLang: trackPrefs.subLang, subOff: trackPrefs.subOff }
    : null
  let launchResult: { sessionId: string | null; src: string }
  try {
    launchResult = await getExternalLauncher(backend).launch(descriptor.src, {
      userAgent: descriptor.headers?.userAgent ?? null,
      referer: descriptor.headers?.referer ?? null,
      resumeSeconds: descriptor.resumeSeconds,
      tracks: trackContext ? seedSubtitleTrackPrefs(rememberedTracks) : rememberedTracks,
      isLive: descriptor.isLive,
      title: descriptor.title,
      subtitleFiles: subtitleFiles.length ? subtitleFiles : undefined,
    })
  } catch (err) {
    surfaceLaunchErrorFallback(err, backend, "[xt:tv-playback]")
    dom.loadingEl?.classList.add("hidden")
    spinnerEl?.classList.remove("hidden")
    return false
  }
  if (isStalePlayAttempt(generation)) {
    void stopExternalPlayback(backend).catch(() => {})
    spinnerEl?.classList.remove("hidden")
    return false
  }
  if (launchResult.sessionId && backend === "mpv" && trackContext) {
    beginExternalSession({
      sessionId: launchResult.sessionId,
      kind: "mpv",
      srcKey: externalSrcKey(launchResult.src),
      playlistId: trackContext.playlistId,
      contentKind: trackContext.contentKind,
      contentId: trackContext.contentId,
      extras: trackContext.extras,
      startedAt: Date.now(),
    })
  }
  // Loading panel stays up (spinner hidden) as the "playing externally" label - the host has no video otherwise.
  externalPlaybackKind = backend
  externalPlaybackActive = true
  setKeepScreenOn(true)
  setExternalBackHintVisible(true)
  externalPlayerExitUnsubscribe = subscribeExternalPlayerExit(handleExternalPlayerExited)
  return true
}

let startChain: Promise<void> = Promise.resolve()

/** Serializes runStartSession so two overlapping starts never mount the shared engine at once. */
function startSession(descriptor: CastDescriptorV1, session: StartSessionInput): Promise<boolean> {
  const generation = playGeneration
  const run = startChain.then(() => {
    if (isStalePlayAttempt(generation)) return false
    return runStartSession(descriptor, session)
  })
  startChain = run.then(() => undefined, () => undefined)
  return run
}

async function runStartSession(descriptor: CastDescriptorV1, session: StartSessionInput): Promise<boolean> {
  const registry = ensureRegistry()
  const generation = playGeneration
  focusedElementBeforePlayback = document.activeElement instanceof HTMLElement ? document.activeElement : null
  focusedKeyBeforePlayback = focusedElementBeforePlayback?.closest<HTMLElement>("[data-focus-key]")?.dataset.focusKey ?? null

  activeEngine?.teardown()
  activeEngine = null
  startingEngine?.teardown()
  startingEngine = null
  startingGeneration = null
  if (externalPlaybackKind) {
    const previousExternalKind = externalPlaybackKind
    if (externalPlayerExitUnsubscribe) {
      externalPlayerExitUnsubscribe()
      externalPlayerExitUnsubscribe = null
    }
    externalPlaybackKind = null
    externalPlaybackActive = false
    setKeepScreenOn(false)
    setExternalBackHintVisible(false)
    void stopExternalPlayback(previousExternalKind).catch(() => {})
  }
  cancelZap()
  disposeSubtitleSearch()
  playbackOptionsSheet?.close()
  currentEvents = session.events
  activeProgressTarget = session.progressTarget ?? null
  activeLiveTarget = session.liveTarget ?? null
  currentIsLive = descriptor.isLive
  currentPlaybackState = "loading"
  currentPositionSeconds = 0
  currentKnownDurationSeconds = undefined
  sessionErrorToasted = false

  const wantedExternalBackend = session.allowExternal !== false && !descriptor.drm
    ? externalPlaybackBackend()
    : null
  if (wantedExternalBackend) {
    const launched = await tryStartExternalPlayback(
      descriptor,
      wantedExternalBackend,
      generation,
      session.externalTrackContext,
    )
    if (isStalePlayAttempt(generation)) return false
    if (launched) return true
    // Launch failed - fall through to the normal embedded/native path below.
  }

  const subtitleSession = session.subtitle ?? null
  const playOptions: ReceiverPlayOptions | undefined = subtitleSession
    ? {
        ...session.playOptions,
        subtitleLookup: { context: subtitleSession.context, pickKey: subtitleSession.pickKey },
        onSubtitleSearch: () => { void subtitleController?.openDialog() },
      }
    : session.playOptions
  const preference = getReceiverEngine() as ReceiverEnginePreference
  // The embedded engine only unhides the host once artplayer/hls.js have mounted, which is seconds
  // on a TV: reveal up front so the tune shows its loading state and banner right away.
  if (selectEngine(registry, descriptor, preference) === registry.embedded) {
    embeddedPresentationActive = true
    const dom = ensureDom()
    dom.playerViewEl?.classList.remove("hidden")
    if (currentIsLive) showLiveBannerForCurrentChannel()
    if (isDesktopUiMode() && dom.playerViewEl) scheduleCursorHide(dom.playerViewEl)
  }

  let started = false
  try {
    started = (await playWithFallback(registry, descriptor, {
      preference,
      start: async (engine, candidateDescriptor, playOptions) => {
        if (isStalePlayAttempt(generation)) return false
        startingEngine = engine
        startingGeneration = generation
        const success = await engine.play(candidateDescriptor, playOptions)
        const stillOwnsStarting = startingEngine === engine && startingGeneration === generation
        if (isStalePlayAttempt(generation)) {
          if (success && stillOwnsStarting) {
            // Orphaned: no newer attempt claimed this instance, so make it the controllable one.
            activeEngine = engine
          } else if (success && engine !== activeEngine) {
            engine.teardown()
          }
          if (stillOwnsStarting) {
            startingEngine = null
            startingGeneration = null
          }
          return false
        }
        if (success) activeEngine = engine
        if (stillOwnsStarting) {
          startingEngine = null
          startingGeneration = null
        }
        return success
      },
      playOptions,
      onFallback: () => {
        if (!isStalePlayAttempt(generation)) {
          log.warn("[xt:tv-playback] native playback unavailable, falling back to embedded playback")
        }
      },
    })).started
  } catch (err) {
    // Catch here so the cleanup below still resets embeddedPresentationActive.
    log.warn("[xt:tv-playback] play failed:", err)
  }
  if (isStalePlayAttempt(generation)) return false
  if (started) {
    const embeddedHandle = isEmbeddedActive() ? ((activeEngine as ReceiverEngine | null)?.getHandle?.() ?? null) : null
    if (subtitleSession && embeddedHandle && opensubtitlesAvailable()) {
      subtitleController = attachSubtitleSearch(embeddedHandle, subtitleSession.context, {
        pickKey: subtitleSession.pickKey,
        autoSearch: getSubtitleAutoSearch(),
      })
    }
    return true
  }

  // Not stale, so a leftover startingEngine (e.g. from a throw) is ours to clear.
  const danglingEngine = startingEngine as ReceiverEngine | null
  danglingEngine?.teardown()
  startingEngine = null
  startingGeneration = null
  currentEvents = null
  activeProgressTarget = null
  activeLiveTarget = null
  disposeSubtitleSearch()
  embeddedPresentationActive = false
  osd?.hideAll()
  const failDom = ensureDom()
  failDom.playerViewEl?.classList.add("hidden")
  if (failDom.playerViewEl) showCursor(failDom.playerViewEl)
  restoreFocusAfterPlayback()
  return failPlayback()
}

// Playlist creds are resolved once per playLive() call (see playLive) and threaded through
// here, instead of every sibling in the window re-fetching them via resolveChannelSrc.
async function resolveSiblingStreamUrl(channel: TvLiveChannel, creds: any | null): Promise<string | null> {
  if (channel.url) return channel.url
  if (!creds?.host || !creds.user || !creds.pass) return null
  return buildLiveStreamUrl(creds, String(channel.id), creds.liveContainer || null)
}

// Every other xtream candidate for the same entry (mirrors + backup accounts), pinned one excluded.
async function resolveBackupCreds(playlistId: string, creds: any | null): Promise<any[]> {
  if (!creds?.host || !creds.user || !creds.pass) return []
  const entries = await getEntries()
  const entry = entries.find((candidate: any) => candidate?._id === playlistId)
  if (!entry) return []
  return xtreamCandidatesFor(entry).filter(
    (candidate) => !(candidate.host === creds.host && candidate.user === creds.user && candidate.pass === creds.pass)
  )
}

function buildSiblingBackupUrls(
  channel: TvLiveChannel,
  backupCreds: any[],
  primaryStreamUrl: string | null,
  creds: any | null
): string[] {
  if (channel.url || !backupCreds.length) return []
  const seen = new Set<string>(primaryStreamUrl ? [primaryStreamUrl] : [])
  const urls: string[] = []
  for (const candidate of backupCreds) {
    const url = buildLiveStreamUrl(candidate, String(channel.id), candidate.liveContainer || creds?.liveContainer || null)
    if (seen.has(url)) continue
    seen.add(url)
    urls.push(url)
  }
  return urls
}

interface PlaylistLiveCreds {
  creds: any | null
  backupCreds: any[]
}

async function resolveSiblingChannel(
  channel: TvLiveChannel,
  creds: any | null,
  backupCreds: any[],
  outputId: string | number = channel.id
): Promise<SiblingChannelInput> {
  let streamUrl: string | null = null
  try {
    streamUrl = await resolveSiblingStreamUrl(channel, creds)
  } catch (err) {
    log.warn("[xt:tv-playback] sibling channel resolution failed:", channel.id, err)
  }
  const backupUrls = buildSiblingBackupUrls(channel, backupCreds, streamUrl, creds)
  return {
    id: outputId,
    name: channel.name || "",
    logo: channel.logo ?? null,
    streamUrl,
    ua: channel.userAgent ?? null,
    referer: channel.referer ?? null,
    tvgId: channel.tvgId ?? null,
    tvgShift: channel.tvgShift ?? null,
    ...(backupUrls.length ? { backupUrls } : {}),
  }
}

// Reuses the resolved sibling list (creds fetch + per-channel URL build) across repeat
// playLive() calls for the same (playlistId, groupKey) as long as the exact same siblings
// array is handed back in - e.g. a retry, or a native-engine fallback to embedded for the
// same tune. Cleared whenever the underlying catalog or active playlist could have changed.
interface SiblingResolutionCacheEntry {
  siblingsRef: TvLiveChannel[]
  resolved: SiblingChannelInput[]
}
const siblingResolutionCache = new Map<string, SiblingResolutionCacheEntry>()

function siblingResolutionCacheKey(
  playlistId: string,
  groupKey: string | null | undefined,
  mergedIds: string
): string {
  return `${playlistId}::${groupKey ?? ""}::${mergedIds}`
}

function siblingPlaylistId(sibling: TvLiveChannel, fallbackPlaylistId: string): string {
  return sibling.playlistId ?? fallbackPlaylistId
}

function needsCompositeIds(siblings: TvLiveChannel[], playlistId: string): boolean {
  const seenIds = new Set<string>()
  for (const sibling of siblings) {
    if (siblingPlaylistId(sibling, playlistId) !== playlistId) return true
    const id = String(sibling.id)
    if (seenIds.has(id)) return true
    seenIds.add(id)
  }
  return false
}

function liveRowKey(sibling: TvLiveChannel, playlistId: string): string {
  return `${siblingPlaylistId(sibling, playlistId)}:${sibling.id}`
}

if (typeof document !== "undefined") {
  document.addEventListener("xt:catalog-warmed", () => siblingResolutionCache.clear())
  document.addEventListener("xt:active-changed", () => siblingResolutionCache.clear())
}

export function tvPlaybackAvailable(): boolean {
  return typeof document !== "undefined" && !!document.getElementById("tv-player-host")
}

export function isPlaybackActive(): boolean {
  return activeEngine !== null || externalPlaybackActive
}

export function stopPlayback(): void {
  playGeneration++
  settleLiveRecent()
  if (externalPlaybackActive) {
    teardownExternalSession(true)
    return
  }
  activeEngine?.control("stop")
}

export async function playLive(input: TvPlayLiveInput, events: TvPlaybackEvents = {}): Promise<boolean> {
  setLastPlayAttempt(() => playLive(input, events), `live:${input.playlistId}:${input.channel.id}`)
  const generation = beginPlayAttempt()
  return guardPlayback(async () => {
    const resolved = await resolveLiveChannelCastDescriptor(input.playlistId, input.channel.id)
    if (isStalePlayAttempt(generation)) return false
    if (!resolved) return failPlayback()

    scheduleLiveRecent({
      playlistId: input.playlistId,
      id: input.channel.id,
      name: input.channel.name || resolved.channel?.name || "",
      logo: input.channel.logo || resolved.channel?.logo || null,
    })

    const composite = needsCompositeIds(input.siblings, input.playlistId)
    const distinctPlaylistIds = [
      ...new Set(input.siblings.map((sibling) => siblingPlaylistId(sibling, input.playlistId))),
    ]
    const cacheKey = siblingResolutionCacheKey(input.playlistId, input.groupKey, distinctPlaylistIds.join("+"))
    const cachedResolution = siblingResolutionCache.get(cacheKey)
    let siblingInputs: SiblingChannelInput[]
    if (cachedResolution && cachedResolution.siblingsRef === input.siblings) {
      siblingInputs = cachedResolution.resolved
    } else {
      const credsByPlaylist = new Map<string, PlaylistLiveCreds>()
      for (const siblingPlaylist of distinctPlaylistIds) {
        const siblingCreds = await resolvePlaylistCreds(siblingPlaylist)
        if (isStalePlayAttempt(generation)) return false
        const backupCreds = await resolveBackupCreds(siblingPlaylist, siblingCreds)
        if (isStalePlayAttempt(generation)) return false
        credsByPlaylist.set(siblingPlaylist, { creds: siblingCreds, backupCreds })
      }
      siblingInputs = await Promise.all(
        input.siblings.map((sibling) => {
          const playlistCreds = credsByPlaylist.get(siblingPlaylistId(sibling, input.playlistId))
          return resolveSiblingChannel(
            sibling,
            playlistCreds?.creds ?? null,
            playlistCreds?.backupCreds ?? [],
            composite ? liveRowKey(sibling, input.playlistId) : sibling.id
          )
        })
      )
      siblingResolutionCache.set(cacheKey, { siblingsRef: input.siblings, resolved: siblingInputs })
    }
    if (isStalePlayAttempt(generation)) return false
    const initialId = composite ? liveRowKey(input.channel, input.playlistId) : input.channel.id
    const liveContextResult = siblingsToLiveContext(siblingInputs, {
      id: initialId,
      name: input.channel.name || "",
    })

    const siblingIndex = input.siblings.findIndex((candidate) => String(candidate.id) === String(input.channel.id))
    const channelNumber = input.channel.chno ?? (siblingIndex >= 0 ? siblingIndex + 1 : null)

    const liveTarget: ActiveLiveTarget = {
      playlistId: input.playlistId,
      initialChannelId: String(initialId),
      currentChannelId: String(initialId),
      siblingsById: new Map(
        siblingInputs.map((channel, index) => {
          const source = input.siblings[index]
          const entry: [string, LiveSiblingInfo] = [
            String(channel.id),
            {
              name: channel.name,
              logo: channel.logo ?? null,
              playlistId: siblingPlaylistId(source, input.playlistId),
              id: source.id,
              viewKey: source.playlistId ? liveRowKey(source, input.playlistId) : String(source.id),
            },
          ]
          return entry
        })
      ),
      groupKey: input.groupKey ?? null,
      channels: input.siblings,
      channelInfo: {
        id: input.channel.id,
        name: input.channel.name || resolved.channel?.name || "",
        logo: input.channel.logo ?? resolved.channel?.logo ?? null,
        number: channelNumber,
        tvgId: input.channel.tvgId ?? null,
        tvgShift: input.channel.tvgShift ?? null,
      },
    }

    const started = await startSession(resolved.descriptor, {
      events,
      liveTarget,
      playOptions: liveContextResult ? { liveContext: liveContextResult } : undefined,
    })
    if (started && isEmbeddedActive() && !osd?.liveBannerVisible()) showLiveBannerForCurrentChannel()
    return started
  })
}

export async function playVod(input: TvPlayVodInput, events: TvPlaybackEvents = {}): Promise<boolean> {
  setLastPlayAttempt(() => playVod(input, events), `vod:${input.playlistId}:${input.movieId}`)
  const generation = beginPlayAttempt()
  return guardPlayback(async () => {
    const creds = await resolvePlaylistCreds(input.playlistId)
    if (isStalePlayAttempt(generation)) return false
    if (!creds?.host || !creds.user || !creds.pass) return failPlayback()
    const src = buildMovieStreamUrl(creds, input.movieId, input.containerExt ?? null)
    if (typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent || "")) {
      const { findDownloadForCatalog, inferExt } = await import("@/scripts/lib/downloads.js")
      const { playDownloadedItem, localPlaybackAvailable } = await import("@/scripts/tv/playback-local")
      const local = findDownloadForCatalog({ url: src, title: input.title, ext: input.containerExt || inferExt(src), source: { kind: "vod", playlistId: input.playlistId, id: input.movieId, logo: input.logo } })
      if (isStalePlayAttempt(generation)) return false
      if (localPlaybackAvailable() && local?.status === "done" && local.recovery && await playDownloadedItem(local, () => isStalePlayAttempt(generation))) return true
      if (isStalePlayAttempt(generation)) return false
    }
    if (!isCastableSrc(src)) return failPlayback()

    const descriptor = buildVodCastDescriptor({
      src,
      title: input.title,
      logo: input.logo ?? undefined,
      resumeSeconds: input.resumeSeconds,
      durationSeconds: input.durationSeconds,
    })
    descriptor.dns = (await getPlaylistDnsOverride(input.playlistId))?.raw ?? null

    const progressTarget: ActiveProgressTarget = {
      writer: createThrottledProgressWriter({
        intervalMs: PROGRESS_WRITE_INTERVAL_MS,
        write: (positionSeconds, durationSeconds, state) => {
          if (positionSeconds < 1) return
          setProgress(input.playlistId, "vod", input.movieId, positionSeconds, durationSeconds || 0, {
            name: input.title,
            logo: input.logo ?? null,
          })
          if (state === "ended") markCompleted(input.playlistId, "vod", input.movieId, { duration: durationSeconds || 0 })
        },
      }),
    }

    return startSession(descriptor, {
      events,
      progressTarget,
      playOptions: { trackMemory: { playlistId: input.playlistId, kind: "vod", id: String(input.movieId) } },
      subtitle: input.subtitleContext
        ? { context: input.subtitleContext, pickKey: subtitlePickKey(input.playlistId, "vod", input.movieId) }
        : undefined,
      externalTrackContext: {
        playlistId: input.playlistId,
        contentKind: "vod",
        contentId: String(input.movieId),
        extras: { name: input.title, logo: input.logo ?? null },
      },
    })
  })
}

export async function playEpisode(input: TvPlayEpisodeInput, events: TvPlaybackEvents = {}): Promise<boolean> {
  setLastPlayAttempt(() => playEpisode(input, events), `episode:${input.playlistId}:${input.episodeId}`)
  const generation = beginPlayAttempt()
  return guardPlayback(async () => {
    const creds = await resolvePlaylistCreds(input.playlistId)
    if (isStalePlayAttempt(generation)) return false
    if (!creds?.host || !creds.user || !creds.pass) return failPlayback()
    const src = buildSeriesStreamUrl(creds, input.episodeId, input.containerExt ?? null)
    if (typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent || "")) {
      const title = (input.seriesName ? input.seriesName + " - " : "") + `S${input.season}E${input.episodeNum}` + (input.title ? " - " + input.title : "")
      const { findDownloadForCatalog, inferExt } = await import("@/scripts/lib/downloads.js")
      const { playDownloadedItem, localPlaybackAvailable } = await import("@/scripts/tv/playback-local")
      const local = findDownloadForCatalog({ url: src, title, ext: input.containerExt || inferExt(src), source: { kind: "episode", playlistId: input.playlistId, id: input.episodeId, seriesId: input.seriesId, seriesName: input.seriesName, season: input.season, episode: input.episodeNum, logo: input.logo } })
      if (isStalePlayAttempt(generation)) return false
      if (localPlaybackAvailable() && local?.status === "done" && local.recovery && await playDownloadedItem(local, () => isStalePlayAttempt(generation))) return true
      if (isStalePlayAttempt(generation)) return false
    }
    if (!isCastableSrc(src)) return failPlayback()

    const descriptor = buildVodCastDescriptor({
      src,
      title: input.title,
      logo: input.logo ?? undefined,
      resumeSeconds: input.resumeSeconds,
    })
    descriptor.dns = (await getPlaylistDnsOverride(input.playlistId))?.raw ?? null

    const progressExtras = {
      seriesId: input.seriesId,
      season: input.season,
      episodeNum: input.episodeNum,
      episodeTitle: input.title,
      seriesName: input.seriesName ?? "",
      seriesLogo: input.logo ?? null,
    }
    const progressTarget: ActiveProgressTarget = {
      writer: createThrottledProgressWriter({
        intervalMs: PROGRESS_WRITE_INTERVAL_MS,
        write: (positionSeconds, durationSeconds, state) => {
          if (positionSeconds < 1) return
          setProgress(input.playlistId, "episode", input.episodeId, positionSeconds, durationSeconds || 0, progressExtras)
          if (state === "ended") {
            markCompleted(input.playlistId, "episode", input.episodeId, { duration: durationSeconds || 0, ...progressExtras })
          }
        },
      }),
    }

    return startSession(descriptor, {
      events,
      progressTarget,
      playOptions: { trackMemory: { playlistId: input.playlistId, kind: "episode", id: String(input.episodeId) } },
      subtitle: input.subtitleContext
        ? {
            context: input.subtitleContext,
            pickKey: subtitlePickKey(input.playlistId, "episode", input.episodeId),
          }
        : undefined,
      externalTrackContext: {
        playlistId: input.playlistId,
        contentKind: "episode",
        contentId: String(input.episodeId),
        extras: progressExtras,
      },
    })
  })
}

export async function playCatchup(input: TvPlayCatchupInput, events: TvPlaybackEvents = {}): Promise<boolean> {
  setLastPlayAttempt(
    () => playCatchup(input, events),
    `catchup:${input.playlistId}:${input.catchupId ?? input.channel.id}:${input.startUtcMs}`
  )
  const generation = beginPlayAttempt()
  return guardPlayback(async () => {
    const creds = await resolvePlaylistCreds(input.playlistId)
    if (isStalePlayAttempt(generation)) return false
    if (!creds?.host || !creds.user || !creds.pass) return failPlayback()

    const descriptor = await resolveCatchupCastDescriptor({
      playlistId: input.playlistId,
      creds,
      channel: input.channel,
      startUtcMs: input.startUtcMs,
      stopUtcMs: input.stopUtcMs,
      catchupId: input.catchupId,
      kind: input.kind,
      timelineStartUtcMs: input.timelineStartUtcMs,
      timelineStopUtcMs: input.timelineStopUtcMs,
      timeshiftAnchorWindow: input.timeshiftAnchorWindow,
      seekSeconds: input.seekSeconds,
      title: input.title,
      logo: input.logo,
      headers: input.headers,
    })
    if (isStalePlayAttempt(generation)) return false
    if (!descriptor) return failPlayback()

    return startSession(descriptor, { events, allowExternal: false })
  })
}

window.addEventListener("pagehide", () => setKeepScreenOn(false))
