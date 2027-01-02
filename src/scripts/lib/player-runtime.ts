// Unified mount surface for the playback backends; the external MPV/VLC ones are desktop only.

import { log, redactUrl } from "@/scripts/lib/log.js"
import { DEFAULT_BROWSER_UA } from "@/scripts/lib/provider-fetch.js"
import { splitUrlAuth } from "@/scripts/lib/url-auth.js"
import { clearKeyAvailable, isParseFailureDetail } from "@/scripts/lib/codec-hints"
import type { StartFailureKind } from "@/scripts/lib/codec-hints"
import { t } from "@/scripts/lib/i18n.js"
import { escapeHtml } from "@/scripts/lib/format.js"
import { ICON_BADGE_CC, ICON_TEXT_SIZE } from "@/scripts/lib/icons.js"
import {
  createSubtitleManager,
  createNativeTrackRegistrar,
  createVideoJsTrackRegistrar,
  createHlsSubtitleSource,
  attachArtplayerHlsSubtitleControl,
  type SubtitleManager,
} from "@/scripts/lib/subtitle-tracks.js"
import { parseSubtitleText } from "@/scripts/lib/subtitle-parse.ts"
import type { SubtitleCue } from "@/scripts/lib/mp4-subtitles.js"
import {
  createHlsAudioSource,
  createShakaAudioSource,
  attachVideoJsAudioMenu,
  attachArtplayerAudioControl,
  type AudioTrackSource,
} from "@/scripts/lib/audio-tracks.js"
import {
  getPlayerBackend,
  getPlayerPath,
  getPlayerExtraArgs,
  getPlayerReuseInstance,
  getUserAgent,
  getNetworkTimeoutSeconds,
  getPerfMode,
  getSubtitleScale,
  SUBTITLE_SCALE_EVENT,
  EXTERNAL_PLAYER_BACKENDS,
} from "@/scripts/lib/app-settings.js"
import { applyVideoJsSubtitleScale, observeSubtitleScale } from "@/scripts/lib/subtitle-scale.ts"
import { classifyEffectTier } from "@/scripts/tv/motion"
import { getAndroidMemoryClassMb } from "@/scripts/lib/tv-detect.ts"
import { bindMonoAudio, bindMonoAudioMpv, noteMonoSourceChange } from "@/scripts/lib/audio-effects.js"
import { sandboxRuntimeSync } from "@/scripts/lib/sandbox.ts"
import {
  createPlaybackTelemetry,
  type EngineEvent,
  type EngineStats,
  type PlaybackTelemetry,
  type ResolvedEngine,
} from "@/scripts/lib/player-telemetry.js"
import { dnsProxyAvailable, ensureDnsProxy, cachedDnsProxyBase } from "@/scripts/lib/dns-proxy.ts"
import { wrapProxyUrlKeepingUserinfo, unwrapProxyUrl } from "@/scripts/lib/dns-proxy-url.ts"
import type { DnsServer } from "@/scripts/lib/dns-config.ts"
import { isNativeVideoBackend } from "@/scripts/lib/player-backend.ts"
import type { PlayerBackend, ExternalPlayerKind } from "@/scripts/lib/player-backend.ts"
import type { MpvSubtitleStyle } from "@/scripts/lib/mpv-embedded.ts"
import type { TrackMemoryContext } from "@/scripts/lib/track-memory.ts"
import { chooseSubtitleTrackId, rememberSubtitleTrack } from "@/scripts/lib/track-memory.ts"

export type { PlayerBackend, ExternalPlayerKind }
export { isNativeVideoBackend }

export const RESUME_MIN_SECONDS_DEFAULT = 5

export interface PlaybackCodecInfo {
  videoCodec: string | null
  audioCodec: string | null
  errorDetail: string | null
}

export interface DrmOptions {
  manifestType?: string | null
  drmScheme?: string | null
  licenseKey?: string | null
}

export interface VjsLikeHandle {
  /** Mounts a source; `trackMemory` identifies the title for per-title audio/subtitle track restore+persist. */
  src(opts: { src: string; type: string; drm?: DrmOptions | null; isLive?: boolean; durationSeconds?: number; timelineOffsetSeconds?: number; /** mpv-embedded only: per-load start position, ignored by other backends. */ startSeconds?: number; subtitles?: { sourceUrl: string; mkvSession?: import("@/scripts/lib/vod-proxy.js").MkvSubtitleSession | null } | null; audio?: AudioTrackSource | null; preferNativeHls?: boolean; title?: string; trackMemory?: TrackMemoryContext | null }): void
  /** Wires a caller-supplied audio track source into the current mount without remounting; a no-op on engines/mounts that don't use caller-supplied tracks (e.g. hls.js/shaka, which source their own). Lets background VOD audio-track discovery attach a switcher after the source is already playing. */
  setAudioSource?(source: AudioTrackSource | null): void
  play(): Promise<unknown> | void
  pause(): void
  paused?(): boolean
  muted?(value?: boolean): boolean | void
  /** Normalized 0..1, matching the native `<video>` element's `volume`. */
  volume?(value?: number): number | void
  /** Clamped 0.25-4; omit `value` to read the current rate. */
  playbackRate?(value?: number): number | void
  reset?(): void
  dispose?(): void | Promise<void>
  duration?(): number
  currentTime?(value?: number): number
  /** Whether the current source is live (vs. a finite/seekable catch-up mount). */
  isLive?(): boolean
  /** Live rewind window bounds and current position (seconds); null unless live and the window is usable. */
  liveWindow?(): { start: number; end: number; position: number } | null
  /** Seconds behind the live edge; null when there is no usable live window. */
  behindLiveSeconds?(): number | null
  /** Seeks to the live edge and resumes if paused. */
  seekLive?(): void
  on(event: string, fn: (...args: unknown[]) => void): void
  off?(event: string, fn: (...args: unknown[]) => void): void
  one?(event: string, fn: (...args: unknown[]) => void): void
  el?(): HTMLElement
  error?(): unknown
  requestFullscreen?(): Promise<void> | void
  isFullscreen?(): boolean
  exitFullscreen?(): void
  /** mpv-embedded only: fills the app window, no Fullscreen API. */
  requestWebFullscreen?(): void
  exitWebFullscreen?(): void
  isWebFullscreen?(): boolean
  /** Saves the current frame to disk and resolves the saved file path, or null on failure. */
  screenshot?(): Promise<string | null>
  requestPip?(): Promise<void> | void
  exitPip?(): Promise<void> | void
  isPip?(): boolean
  userActive?(active: boolean): void
  /** What we learned about the current stream - feeds failure classification. */
  codecInfo?(): PlaybackCodecInfo
  /** The actual <video> element rendering playback - artplayer/shaka mount their own, distinct from the element passed to mountPlayer(). */
  getMediaElement?(): HTMLVideoElement | null
  /** Shifts subtitle timing by delta seconds; null if no subtitle track showing. */
  subtitleDelay?(deltaSeconds: number): number | null
  /** Live engine snapshot (bitrate, level, buffered) for a stats overlay; null for native <video src> playback. */
  engineStats?(): EngineStats | null
  /** Subscribes to engine lifecycle events (variant switches, errors, recoveries) for a stream-health log. */
  onEngineEvent?(listener: (event: EngineEvent) => void): () => void
  setProperty?(name: string, value: unknown): Promise<void>
  /** Starts recording the current live source to disk; resolves the saved file path. */
  startRecording?(): Promise<string>
  /** Stops an in-progress recording. */
  stopRecording?(): Promise<void>
  /** Path of the file currently being recorded, or null when not recording. */
  recordingPath?(): string | null
  /** Reads the persisted subtitle style, optionally applying and persisting a patch first. */
  subtitleStyle?(patch?: Partial<MpvSubtitleStyle>): MpvSubtitleStyle
  /** Reads the current audio-delay offset (seconds); an optional delta adjusts and persists it for the session. */
  audioDelay?(deltaSeconds?: number): number
  /** mpv-embedded only; for callers without the HTML control bar. */
  listAudioTracks?(): { id: number; label: string; selected: boolean }[]
  /** mpv-embedded only: embedded subtitle tracks; "off" has no selected entry. */
  listSubtitleTracks?(): { id: number; label: string; selected: boolean }[]
  selectAudioTrack?(id: number): Promise<void>
  /** mpv-embedded: mpv track id; other backends: external track id. null turns subtitles off. */
  selectSubtitleTrack?(id: number | null): Promise<void>
  addSubtitleTrack?(track: { label: string; language: string; load: () => Promise<{ cues?: SubtitleCue[]; text?: string }> }): Promise<number>
  removeSubtitleTracks?(): void
}

export interface ExternalLaunchOptions {
  userAgent?: string | null
  referer?: string | null
  resumeSeconds?: number
  tracks?: { audioLang: string | null; subLang: string | null; subOff: boolean } | null
  isLive?: boolean
  title?: string | null
  subtitleFiles?: string[]
}

export interface ExternalLauncher {
  /** Spawn the external player or reuse an existing window. Resolves once the IPC / spawn returns. */
  launch(
    src: string,
    options?: ExternalLaunchOptions,
  ): Promise<{ pid: number; reused: boolean; sessionId: string | null; src: string }>
  kind: ExternalPlayerKind
  path: string
}

export type Mounted =
  | { kind: "embedded"; backend: "videojs" | "artplayer" | "shaka" | "mpv-embedded"; handle: VjsLikeHandle }
  | { kind: "external"; backend: ExternalPlayerKind; launcher: ExternalLauncher }

export interface MountOptions {
  liveui?: boolean
  fluid?: boolean
  aspectRatio?: string
  preload?: string
  autoplay?: boolean
  /** Hide Video.js's built-in PiP toggle when an Android native bridge handles it. */
  pictureInPictureToggle?: boolean
  controlBar?: Record<string, unknown>
  html5?: Record<string, unknown>
  userAgent?: string | null
  referer?: string | null
  /** mpv-embedded only: mounts its own control bar. Defaults to true. */
  mpvControls?: boolean
  onSubtitleSearch?: () => void
  onOpenSubtitles?: () => void
}

export function subtitlesControlSpec() {
  return { name: "xtSubtitlesDialog", position: "right", index: 7, icon: ICON_TEXT_SIZE, label: t("player.subtitles") } as const
}

export const isTauri =
  typeof window !== "undefined" &&
  (!!(window as any).__TAURI_INTERNALS__ || !!(window as any).__TAURI__)

const isAndroid = (() => {
  if (typeof navigator === "undefined") return false
  return /Android/i.test(navigator.userAgent || "")
})()

export const isMacOS = (() => {
  if (typeof navigator === "undefined") return false
  const platform = (navigator as any).platform || ""
  return /Mac/i.test(platform) || /Macintosh|Mac OS X/i.test(navigator.userAgent || "")
})()

export const isWindows = (() => {
  if (typeof navigator === "undefined") return false
  return /Windows/i.test(navigator.userAgent || "")
})()

export const desktopPlatform = isTauri && !isAndroid

/** False on desktop when Snap/Flatpak confinement blocks host binaries. */
export const externalPlayersAvailable = desktopPlatform && !sandboxRuntimeSync()

export const androidExternalAvailable =
  isTauri &&
  isAndroid &&
  typeof window !== "undefined" &&
  !!(window as any).AndroidIntent

// Dynamic import dodges a static import cycle with creds.js.
let cachedGetActiveDnsOverride: (() => DnsServer | null) | null = null
type CredsDnsModule = { ensureDnsProxyReady: () => Promise<unknown> } | null
let credsDnsModule: Promise<CredsDnsModule> | null = null
if (isTauri) {
  credsDnsModule = import("@/scripts/lib/creds.js")
    .then((mod) => {
      cachedGetActiveDnsOverride = mod.getActiveDnsOverride as (() => DnsServer | null)
      return mod as unknown as CredsDnsModule
    })
    .catch((error) => {
      log.warn("[xt:player] creds.js import for dns override failed:", error)
      return null
    })
}

/** Awaits the active playlist's proxy session so the first sync src() wrap already has one. */
export async function ensurePlaybackDnsReady(): Promise<void> {
  if (!credsDnsModule || !dnsProxyAvailable()) return
  try {
    const mod = await credsDnsModule
    await mod?.ensureDnsProxyReady()
  } catch (error) {
    log.warn("[xt:player] dns proxy warm failed:", error)
  }
}

// creds.js warms the proxy session on active-playlist changes; this set only
// tracks sessions that still raced ahead of that, so the diagnosis is greppable.
const warnedDirectDnsSessions = new Set<string>()

// Wraps via an existing proxy session; else registers one for next time.
function wrapForDnsProxySync(url: string): string {
  if (!dnsProxyAvailable() || !cachedGetActiveDnsOverride) return url
  let override: DnsServer | null = null
  try {
    override = cachedGetActiveDnsOverride()
  } catch {
    return url
  }
  if (!override) return url
  const sessionKey = `dns:${override.raw}`
  const base = cachedDnsProxyBase(sessionKey)
  if (base) {
    try {
      return wrapProxyUrlKeepingUserinfo(base, url)
    } catch {
      return url
    }
  }
  if (!warnedDirectDnsSessions.has(sessionKey)) {
    warnedDirectDnsSessions.add(sessionKey)
    log.warn("[xt:player] dns proxy not ready yet, first request went direct:", sessionKey)
  }
  void ensureDnsProxy(sessionKey, override)
  return url
}

// External-player DNS-proxy wrap; re-embeds userinfo for MPV/VLC basic auth.
export async function wrapForDnsProxyExternal(url: string): Promise<string> {
  if (!dnsProxyAvailable() || !cachedGetActiveDnsOverride) return url
  let override: DnsServer | null = null
  try {
    override = cachedGetActiveDnsOverride()
  } catch {
    return url
  }
  if (!override) return url
  const sessionKey = `dns:${override.raw}`
  const base = await ensureDnsProxy(sessionKey, override)
  if (!base) return url
  try {
    return wrapProxyUrlKeepingUserinfo(base, url)
  } catch {
    return url
  }
}

let invokePromise: Promise<((cmd: string, args: unknown) => Promise<unknown>) | null> | null = null
async function getInvoke() {
  if (!externalPlayersAvailable) return null
  if (!invokePromise) {
    invokePromise = import("@tauri-apps/api/core")
      .then((mod) => mod.invoke as (cmd: string, args: unknown) => Promise<unknown>)
      .catch((error) => {
        log.warn("[xt:player] @tauri-apps/api/core import failed:", error)
        return null
      })
  }
  return invokePromise
}

// ---------------------------------------------------------------------------
// Argv builders (pure, unit-testable)
// ---------------------------------------------------------------------------
export interface ArgvInput {
  src: string
  userAgent?: string | null
  referer?: string | null
  resumeSeconds?: number
  extraArgs?: string[]
  /** Resume threshold; below this we don't pass a seek arg (avoids restart-from-credits glitch). */
  resumeMinSeconds?: number
  tracks?: { audioLang: string | null; subLang: string | null; subOff: boolean } | null
  isLive?: boolean
  title?: string | null
  subtitleFiles?: string[]
}

export function resolveReuseSubOff(options: { tracks?: { subOff: boolean } | null; subtitleFiles?: string[] }): boolean {
  return (options.tracks?.subOff ?? false) && cleanPaths(options.subtitleFiles).length === 0
}

function cleanTitle(title: string | null | undefined): string {
  return (title ?? "").replace(/[\0\r\n]+/g, " ").trim()
}

function cleanPaths(paths: string[] | undefined): string[] {
  return (paths ?? []).filter((path) => path && !/[\0\r\n]/.test(path))
}

export function buildMpvArgs(input: ArgvInput): string[] {
  const minResume = input.resumeMinSeconds ?? RESUME_MIN_SECONDS_DEFAULT
  const out: string[] = ["--force-window=immediate", "--no-terminal"]
  if (input.userAgent) out.push(`--user-agent=${input.userAgent}`)
  if (input.referer) out.push(`--referrer=${input.referer}`)
  if (/^rtsp:\/\//i.test(input.src)) {
    out.push("--demuxer-lavf-o=rtsp_transport=udp+tcp")
  }
  const resume = Number(input.resumeSeconds || 0)
  if (Number.isFinite(resume) && resume > minResume) {
    out.push(`--start=${Math.floor(resume)}`)
  }
  if (input.tracks?.audioLang) out.push(`--alang=${input.tracks.audioLang}`)
  const subtitleFiles = cleanPaths(input.subtitleFiles)
  if (input.tracks?.subOff && !subtitleFiles.length) out.push("--sid=no")
  else if (input.tracks?.subLang) out.push(`--slang=${input.tracks.subLang}`)
  for (const file of subtitleFiles) out.push(`--sub-file=${file}`)
  const title = cleanTitle(input.title)
  if (title) out.push(`--force-media-title=${title}`)
  for (const arg of input.extraArgs || []) {
    if (arg && arg.trim()) out.push(arg)
  }
  out.push(input.src)
  return out
}

export function buildVlcArgs(input: ArgvInput): string[] {
  const minResume = input.resumeMinSeconds ?? RESUME_MIN_SECONDS_DEFAULT

  const out: string[] = isMacOS
    ? ["--no-fullscreen"]
    : ["--no-qt-minimal-view", "--no-fullscreen", "--no-qt-error-dialogs"]
  if (input.isLive) out.push("--http-reconnect")
  else out.push("--play-and-exit")
  if (input.userAgent) out.push(`--http-user-agent=${input.userAgent}`)
  if (input.referer) out.push(`--http-referrer=${input.referer}`)
  const resume = Number(input.resumeSeconds || 0)
  if (Number.isFinite(resume) && resume > minResume) {
    out.push(`--start-time=${Math.floor(resume)}`)
  }
  if (input.tracks?.audioLang) out.push(`--audio-language=${input.tracks.audioLang}`)
  if (input.tracks?.subOff) out.push("--no-spu")
  else if (input.tracks?.subLang) out.push(`--sub-language=${input.tracks.subLang}`)
  const [firstSubtitleFile] = cleanPaths(input.subtitleFiles)
  if (firstSubtitleFile) out.push(`--sub-file=${firstSubtitleFile}`)
  const title = cleanTitle(input.title)
  if (title) out.push(`--meta-title=${title}`)
  for (const arg of input.extraArgs || []) {
    if (arg && arg.trim()) out.push(arg)
  }
  out.push(input.src)
  return out
}

export function buildArgsFor(kind: ExternalPlayerKind, input: ArgvInput): string[] {
  // IINA embeds mpv; the Rust launcher rewrites these to iina-cli's --mpv- form.
  return kind === "vlc" ? buildVlcArgs(input) : buildMpvArgs(input)
}

// ---------------------------------------------------------------------------
// External launcher
// ---------------------------------------------------------------------------
export class PlayerNotConfiguredError extends Error {
  constructor(public readonly kind: ExternalPlayerKind) {
    super(`No path configured for ${kind}`)
    this.name = "PlayerNotConfiguredError"
  }
}

export class PlayerLaunchError extends Error {
  constructor(
    message: string,
    public readonly code: "NOT_FOUND" | "PERMISSION" | "TIMEOUT" | "OTHER",
    public readonly kind: ExternalPlayerKind,
    public readonly path: string,
  ) {
    super(message)
    this.name = "PlayerLaunchError"
  }
}

export function classifyError(raw: unknown, kind: ExternalPlayerKind, path: string): PlayerLaunchError {
  const msg = typeof raw === "string" ? raw : (raw as Error)?.message || String(raw)
  const code = msg.startsWith("NOT_FOUND")
    ? "NOT_FOUND"
    : msg.startsWith("PERMISSION")
      ? "PERMISSION"
      : msg.startsWith("TIMEOUT")
        ? "TIMEOUT"
        : "OTHER"
  return new PlayerLaunchError(msg, code, kind, path)
}

/** MPV has no Android build, so an mpv backend hands off to the system chooser there. */
export function androidHandoffKindFor(kind: ExternalPlayerKind): AndroidHandoffKind {
  return kind === "vlc" ? "vlc" : "system"
}

export function getExternalLauncher(kind: ExternalPlayerKind): ExternalLauncher {
  const path = getPlayerPath(kind)
  return {
    kind,
    path,
    async launch(src, options = {}) {
      // A desktop-only backend can reach Android through a restored backup; Intent handoff
      // is the only external path there, and it needs no configured binary path.
      if (androidExternalAvailable) {
        await getAndroidHandoffLauncher(androidHandoffKindFor(kind)).launch(src, {
          userAgent: options.userAgent ?? null,
          referer: options.referer ?? null,
        })
        return { pid: 0, reused: false, sessionId: null, src }
      }
      if (!path) throw new PlayerNotConfiguredError(kind)
      const invoke = await getInvoke()
      if (!invoke) {
        throw new PlayerLaunchError(
          "OTHER:Tauri invoke unavailable",
          "OTHER",
          kind,
          path,
        )
      }
      const playbackSrc = await wrapForDnsProxyExternal(src)
      const args = buildArgsFor(kind, {
        src: playbackSrc,
        userAgent: options.userAgent ?? getUserAgent() ?? null,
        referer: options.referer ?? null,
        resumeSeconds: options.resumeSeconds,
        extraArgs: getPlayerExtraArgs(kind),
        tracks: options.tracks ?? null,
        isLive: options.isLive ?? false,
        title: options.title ?? null,
        subtitleFiles: options.subtitleFiles,
      })
      const reuse = {
        kind,
        enabled: getPlayerReuseInstance(kind),
        url: playbackSrc,
        alang: options.tracks?.audioLang ?? null,
        slang: options.tracks?.subLang ?? null,
        subOff: resolveReuseSubOff(options),
        mediaTitle: cleanTitle(options.title) || null,
        subFiles: cleanPaths(options.subtitleFiles),
      }
      try {
        const result = (await invoke("launch_external_player", {
          path,
          args,
          mode: "launch",
          reuse,
        })) as { pid?: number; reused?: boolean; sessionId?: string | null }
        return {
          pid: Number(result?.pid) || 0,
          reused: !!result?.reused,
          sessionId: result?.sessionId ?? null,
          src: playbackSrc,
        }
      } catch (raw) {
        throw classifyError(raw, kind, path)
      }
    },
  }
}

export const EXTERNAL_PLAYER_EXITED_EVENT = "xt:external-player-exited"

export interface ExternalPlayerExitPayload {
  kind: ExternalPlayerKind
}

/** Fires when a launched MPV/VLC process dies. No-op on web/Android. */
export function subscribeExternalPlayerExit(
  handler: (kind: ExternalPlayerKind) => void,
): () => void {
  if (!externalPlayersAvailable) return () => {}
  let unlisten: (() => void) | null = null
  let disposed = false
  void (async () => {
    try {
      const { listen } = await import("@tauri-apps/api/event")
      const stopListening = await listen<ExternalPlayerExitPayload>(
        EXTERNAL_PLAYER_EXITED_EVENT,
        (event) => {
          if (event.payload?.kind) handler(event.payload.kind)
        },
      )
      if (disposed) stopListening()
      else unlisten = stopListening
    } catch (err) {
      log.warn("[xt:player] failed to subscribe to external-player-exit events:", err)
    }
  })()
  return () => {
    disposed = true
    try { unlisten?.() } catch (err) { log.warn("[xt:player] unlisten failed:", err) }
  }
}

export const EXTERNAL_PLAYER_STATE_EVENT = "xt:external-player-state"

export interface ExternalPlayerStateFrame {
  sessionId: string
  kind: "mpv"
  path: string | null
  position: number | null
  duration: number | null
  audio: { id: number; lang: string | null; title: string | null } | null
  sub: { id: number; lang: string | null; title: string | null } | null
  subOff: boolean
  tracks: Array<{ type: "audio" | "sub"; id: number; lang: string | null; title: string | null; selected: boolean }> | null
  eof: boolean
  final: boolean
}

/** Fires as the launched mpv process reports position/track/eof state. No-op on web/Android. */
export function subscribeExternalPlayerState(
  handler: (frame: ExternalPlayerStateFrame) => void,
): () => void {
  if (!externalPlayersAvailable) return () => {}
  let unlisten: (() => void) | null = null
  let disposed = false
  void (async () => {
    try {
      const { listen } = await import("@tauri-apps/api/event")
      const stopListening = await listen<ExternalPlayerStateFrame>(
        EXTERNAL_PLAYER_STATE_EVENT,
        (event) => {
          if (event.payload) handler(event.payload)
        },
      )
      if (disposed) stopListening()
      else unlisten = stopListening
    } catch (err) {
      log.warn("[xt:player] failed to subscribe to external-player-state events:", err)
    }
  })()
  return () => {
    disposed = true
    try { unlisten?.() } catch (err) { log.warn("[xt:player] unlisten failed:", err) }
  }
}

/** Sets an mpv property on a running external session (aid/sid/pause). Swallows failures. */
export async function setExternalPlayerProperty(
  kind: ExternalPlayerKind,
  sessionId: string,
  name: "aid" | "sid" | "pause",
  value: unknown,
): Promise<void> {
  const invoke = await getInvoke()
  if (!invoke) return
  try {
    await invoke("external_player_set_property", { kind, sessionId, name, value })
  } catch (err) {
    log.warn("[xt:player] external_player_set_property failed:", err)
  }
}

// ---------------------------------------------------------------------------
// Android external handoff (parallel API to getExternalLauncher)
// ---------------------------------------------------------------------------
// The Android path doesn't spawn processes - it fires an Intent.ACTION_VIEW
// through the AndroidIntent bridge in MainActivity.kt. Two kinds:
//   "system"  - createChooser() so the user picks (Android remembers their
//               choice once they hit "Always").
//   "vlc"     - direct package-pinned launch to org.videolan.vlc. The UI
//               should only offer this when isVlcInstalled() returns true.

export type AndroidHandoffKind = "system" | "vlc"

interface AndroidIntentBridge {
  isVlcInstalled?: () => boolean
  isMxPlayerInstalled?: () => boolean
  viewStream?: (
    url: string,
    mime: string,
    userAgent: string,
    referer: string,
    title: string,
  ) => boolean
  openInVlc?: (
    url: string,
    mime: string,
    userAgent: string,
    referer: string,
    title: string,
  ) => boolean
  listVideoPlayerApps?: (url: string, mime: string) => string
  openInPackage?: (
    pkg: string,
    activity: string,
    url: string,
    mime: string,
    userAgent: string,
    referer: string,
    title: string,
  ) => boolean
}

export interface AndroidVideoApp {
  pkg: string
  label: string
  activity: string
  icon: string
}

function androidIntent(): AndroidIntentBridge | null {
  if (typeof window === "undefined") return null
  const bridge = (window as any).AndroidIntent as AndroidIntentBridge | undefined
  return bridge || null
}

export function isVlcInstalledOnAndroid(): boolean {
  try {
    return !!androidIntent()?.isVlcInstalled?.()
  } catch (err) {
    log.warn("[xt:player] AndroidIntent.isVlcInstalled threw:", err)
    return false
  }
}

export function isMxPlayerInstalledOnAndroid(): boolean {
  try {
    return !!androidIntent()?.isMxPlayerInstalled?.()
  } catch (err) {
    log.warn("[xt:player] AndroidIntent.isMxPlayerInstalled threw:", err)
    return false
  }
}

// Pick a sensible MIME hint for the Android Intent.
export function androidMimeForUrl(url: string | null | undefined): string {
  if (!url) return "video/*"
  const path = (url.split("?")[0] ?? "").toLowerCase()
  if (path.endsWith(".m3u8")) return "application/vnd.apple.mpegurl"
  if (path.endsWith(".ts")) return "video/mp2t"
  if (path.endsWith(".mp4") || path.endsWith(".m4v")) return "video/mp4"
  if (path.endsWith(".mkv")) return "video/x-matroska"
  if (path.endsWith(".webm")) return "video/webm"
  if (path.endsWith(".mov")) return "video/quicktime"
  if (path.endsWith(".avi")) return "video/x-msvideo"
  if (path.endsWith(".mpd")) return "application/dash+xml"
  if (/\/live\/[^/]+\/[^/]+\/\d+$/i.test(path)) {
    return "application/vnd.apple.mpegurl"
  }
  return "video/*"
}

export class AndroidHandoffError extends Error {
  constructor(
    message: string,
    public readonly code: "NO_BRIDGE" | "NO_HANDLER" | "VLC_MISSING" | "OTHER",
    public readonly kind: AndroidHandoffKind,
  ) {
    super(message)
    this.name = "AndroidHandoffError"
  }
}

export interface AndroidHandoffOptions {
  userAgent?: string | null
  referer?: string | null
  title?: string | null
  mime?: string | null
}

export interface AndroidHandoffLauncher {
  kind: AndroidHandoffKind
  available(): boolean
  launch(src: string, options?: AndroidHandoffOptions): Promise<void>
}

export function getAndroidHandoffLauncher(kind: AndroidHandoffKind): AndroidHandoffLauncher {
  return {
    kind,
    available() {
      if (!androidExternalAvailable) return false
      if (kind === "vlc") return isVlcInstalledOnAndroid()
      return true
    },
    async launch(rawSrc, options = {}) {
      const bridge = androidIntent()
      if (!bridge) {
        throw new AndroidHandoffError(
          "AndroidIntent bridge not available",
          "NO_BRIDGE",
          kind,
        )
      }
      const src = await wrapForDnsProxyExternal(rawSrc)
      const mime = options.mime || androidMimeForUrl(src)
      const userAgent = options.userAgent || getUserAgent() || ""
      const referer = options.referer || ""
      const title = options.title || ""
      try {
        let ok = false
        if (kind === "vlc") {
          if (!bridge.isVlcInstalled?.()) {
            throw new AndroidHandoffError(
              "VLC for Android is not installed",
              "VLC_MISSING",
              kind,
            )
          }
          ok = !!bridge.openInVlc?.(src, mime, userAgent, referer, title)
        } else {
          ok = !!bridge.viewStream?.(src, mime, userAgent, referer, title)
        }
        if (!ok) {
          throw new AndroidHandoffError(
            kind === "vlc"
              ? "VLC refused to open the stream"
              : "No app on this device can handle this stream",
            kind === "vlc" ? "OTHER" : "NO_HANDLER",
            kind,
          )
        }
      } catch (err) {
        if (err instanceof AndroidHandoffError) throw err
        log.warn("[xt:player] AndroidIntent threw:", err)
        throw new AndroidHandoffError(String(err), "OTHER", kind)
      }
    },
  }
}

// Pre-resolve the chooser candidates so the UI can present its own picker.
// Used to dodge a long-standing VLC-on-Android quirk where chooser-routed
// intents resolve to the wrong activity inside VLC (its playback service
// starts but the player activity never foregrounds). Pairs with
// openStreamInAndroidPackage(), which launches via setPackage() - the same
// reliable path the dedicated VLC button uses.
export function listAndroidVideoPlayerApps(
  url: string,
  mime?: string | null,
): AndroidVideoApp[] {
  const bridge = androidIntent()
  if (!bridge?.listVideoPlayerApps) return []
  const resolvedMime = mime || androidMimeForUrl(url)
  try {
    const json = bridge.listVideoPlayerApps(url, resolvedMime)
    if (!json) return []
    const parsed = JSON.parse(json)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((entry) => ({
        pkg: typeof entry?.pkg === "string" ? entry.pkg : "",
        label: typeof entry?.label === "string" ? entry.label : "",
        activity: typeof entry?.activity === "string" ? entry.activity : "",
        icon: typeof entry?.icon === "string" ? entry.icon : "",
      }))
      .filter((entry) => entry.pkg.length > 0)
  } catch (err) {
    log.warn("[xt:player] listVideoPlayerApps parse failed:", err)
    return []
  }
}

export interface AndroidPackageLaunchOptions extends AndroidHandoffOptions {
  /** Optional explicit activity component (from listAndroidVideoPlayerApps). */
  activity?: string | null
}

export async function openStreamInAndroidPackage(
  pkg: string,
  rawSrc: string,
  options: AndroidPackageLaunchOptions = {},
): Promise<void> {
  const bridge = androidIntent()
  if (!bridge?.openInPackage) {
    throw new AndroidHandoffError(
      "AndroidIntent bridge not available",
      "NO_BRIDGE",
      "system",
    )
  }
  const src = await wrapForDnsProxyExternal(rawSrc)
  const mime = options.mime || androidMimeForUrl(src)
  const userAgent = options.userAgent || getUserAgent() || ""
  const referer = options.referer || ""
  const title = options.title || ""
  const activity = options.activity || ""
  let ok = false
  try {
    ok = !!bridge.openInPackage(
      pkg,
      activity,
      src,
      mime,
      userAgent,
      referer,
      title,
    )
  } catch (err) {
    log.warn("[xt:player] AndroidIntent.openInPackage threw:", err)
    throw new AndroidHandoffError(String(err), "OTHER", "system")
  }
  if (!ok) {
    throw new AndroidHandoffError(
      `Couldn't launch ${pkg}`,
      "OTHER",
      "system",
    )
  }
}

export async function discoverExternalPlayers(): Promise<{ mpv: string[]; vlc: string[]; iina: string[] }> {
  const invoke = await getInvoke()
  if (!invoke) return { mpv: [], vlc: [], iina: [] }
  try {
    const result = (await invoke("discover_external_players", {})) as {
      mpv?: string[]
      vlc?: string[]
      iina?: string[]
    }
    return { mpv: result?.mpv || [], vlc: result?.vlc || [], iina: result?.iina || [] }
  } catch (error) {
    log.warn("[xt:player] discover_external_players failed:", error)
    return { mpv: [], vlc: [], iina: [] }
  }
}

export async function detectPlayer(
  kind: ExternalPlayerKind,
  candidatePath: string,
): Promise<{ ok: true; version: string } | { ok: false; error: PlayerLaunchError }> {
  if (!candidatePath) {
    return {
      ok: false,
      error: new PlayerLaunchError("NOT_FOUND:empty path", "NOT_FOUND", kind, ""),
    }
  }
  const invoke = await getInvoke()
  if (!invoke) {
    return {
      ok: false,
      error: new PlayerLaunchError(
        "OTHER:Tauri invoke unavailable",
        "OTHER",
        kind,
        candidatePath,
      ),
    }
  }
  // iina-cli has no --version; running it would open IINA.
  const detectMode = kind === "mpv" ? "detect" : "exists"
  try {
    const result = (await invoke("launch_external_player", {
      path: candidatePath,
      args: [],
      mode: detectMode,
    })) as { version?: string }
    return { ok: true, version: String(result?.version || "").trim() }
  } catch (raw) {
    return { ok: false, error: classifyError(raw, kind, candidatePath) }
  }
}

// ---------------------------------------------------------------------------
// Container detection
// ---------------------------------------------------------------------------
// Two paths: a synchronous hint from URL extension or supplied MIME, and an
// async Content-Type probe used when the URL has no useful extension (e.g.
// Dispatcharr's `/proxy/ts/stream/<uuid>` or Xtream's bare `/live/<u>/<p>/<id>`
// which the server can serve as either HLS or raw TS).

type StreamKind = "hls" | "ts" | "native" | "dash"

function streamKindHint(src: string, type?: string): StreamKind | "unknown" {
  // URL extension wins: Live TV callers pass a stock
  // "application/x-mpegURL" MIME regardless of the real container, so
  // a contradicting extension overrides the MIME.
  if (/\.m3u8(\?|$)/i.test(src)) return "hls"
  if (/\.mpd(\?|$)/i.test(src)) return "dash"
  if (/\.ts(\?|$)/i.test(src)) return "ts"
  if (/\.(mp4|m4v|mkv|webm|mov|avi|m4a|mp3|aac|flac|ogg)(\?|$)/i.test(src)) return "native"

  const mime = (type || "").toLowerCase()
  if (mime.includes("dash+xml")) return "dash"
  if (mime === "video/mp2t" || mime === "video/mpeg") return "ts"
  if (mime.startsWith("video/") || mime.startsWith("audio/")) return "native"
  return "unknown"
}

function isDashSource(drm: DrmOptions | null | undefined, src: string, type?: string): boolean {
  const manifest = (drm?.manifestType || "").toLowerCase()
  if (manifest === "mpd" || manifest === "dash") return true
  return streamKindHint(src, type) === "dash"
}

const containerProbeCache = new Map<string, StreamKind>()

// Unambiguous manifest extensions only; .ts and progressive extensions still
// probe (some panels serve HLS playlists from .ts paths).
export function manifestKindFromExtension(src: string): StreamKind | null {
  let pathname: string
  try {
    pathname = new URL(src).pathname.toLowerCase()
  } catch {
    return null
  }
  if (/\.m3u8?$/.test(pathname)) return "hls"
  if (/\.mpd$/.test(pathname)) return "dash"
  return null
}

async function probeContainer(src: string): Promise<StreamKind> {
  // Never spend a provider request on a question the URL extension already answers.
  const fromExtension = manifestKindFromExtension(src)
  if (fromExtension) return fromExtension

  let origin: string
  try {
    origin = new URL(src).origin
  } catch {
    return "hls"
  }
  const cached = containerProbeCache.get(origin)
  if (cached) return cached
  try {
    const { providerFetch } = await import("@/scripts/lib/provider-fetch.js")
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), 4000) : null
    let kind: StreamKind = "hls"
    try {
      const response = await providerFetch(src, {
        method: "GET",
        headers: { Range: "bytes=0-0" },
        signal: controller?.signal,
        logKind: "media",
      })
      const contentType = (response.headers.get("content-type") || "").toLowerCase()
      if (contentType.includes("dash+xml") || /\.mpd(\?|$)/i.test(response.url || "")) {
        kind = "dash"
      } else if (
        contentType.includes("mp2t") ||
        contentType.includes("mpeg-ts") ||
        contentType.includes("mpegts")
      ) {
        kind = "ts"
      } else if (
        contentType.startsWith("video/") ||
        contentType.startsWith("audio/")
      ) {
        kind = "native"
      }
      try {
        void response.body?.cancel?.()?.catch?.(() => {})
      } catch {}
    } finally {
      if (timer) clearTimeout(timer)
    }
    containerProbeCache.set(origin, kind)
    return kind
  } catch {
    return "hls"
  }
}

const tsSourcesServingHls = new Set<string>()
const tsSourcesNotHls = new Set<string>()

async function readBodyStart(response: Response, maxBytes: number): Promise<string> {
  const body = response.body
  if (!body || typeof body.getReader !== "function") {
    const text = await response.text()
    return text.slice(0, maxBytes)
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength) {
        chunks.push(value)
        total += value.byteLength
      }
    }
  } finally {
    try { await reader.cancel() } catch {}
  }
  if (!total) return ""
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged.subarray(0, maxBytes))
}

// Confirm whether a .ts source is really an HLS playlist before flipping a
// failed mpegts load over to hls.js. Tri-state: "inconclusive" (empty read,
// timeout, or network error) must NOT be memoized as a negative, or a slow but
// valid HLS-over-.ts channel gets permanently locked out of recovery.
async function tsSourceIsActuallyHls(
  src: string,
): Promise<"hls" | "not-hls" | "inconclusive"> {
  try {
    const { providerFetch } = await import("@/scripts/lib/provider-fetch.js")
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), 4000) : null
    try {
      const response = await providerFetch(src, {
        method: "GET",
        headers: { Range: "bytes=0-511" },
        signal: controller?.signal,
        logKind: "media",
      })
      const contentType = (response.headers.get("content-type") || "").toLowerCase()
      if (contentType.includes("mpegurl")) {
        try { void response.body?.cancel?.()?.catch?.(() => {}) } catch {}
        return "hls"
      }
      const head = await readBodyStart(response, 64)
      if (!head) return "inconclusive"
      return /^\uFEFF?\s*#EXTM3U/.test(head) ? "hls" : "not-hls"
    } finally {
      if (timer) clearTimeout(timer)
    }
  } catch {
    return "inconclusive"
  }
}

async function resolveTsRecovery(
  src: string,
  isCurrent: () => boolean,
): Promise<"hls" | "error"> {
  if (!isCurrent()) return "error"
  if (tsSourcesServingHls.has(src)) return "hls"
  if (tsSourcesNotHls.has(src)) return "error"
  const verdict = await tsSourceIsActuallyHls(src)
  if (!isCurrent()) return "error"
  if (verdict === "hls") {
    tsSourcesServingHls.add(src)
    return "hls"
  }

  if (verdict === "not-hls") tsSourcesNotHls.add(src)
  return "error"
}

interface MpegtsHandle {
  destroy: () => void
  getPlayer: () => any
}

// Custom mpegts.js loader that streams via tauri-plugin-http instead of the
// WebView's fetch. The plugin runs the request on the Rust side, so CORS
// doesn't apply - some providers (and their redirect targets) don't send
// Access-Control-Allow-Origin and would otherwise feed zero bytes to MSE.
// Used as a one-shot fallback after a network error on the default loader.
function createTauriStreamLoaderClass(mpegts: any) {
  const { BaseLoader, LoaderStatus, LoaderErrors } = mpegts

  return class TauriStreamLoader extends BaseLoader {
    private _seekHandler: any
    private _config: any
    private _abortController: AbortController | null = null
    private _requestAbort = false
    private _receivedLength = 0
    private _rangeFrom = 0

    static isSupported() {
      return isTauri
    }

    constructor(seekHandler: any, config: any) {
      super("tauri-stream-loader")
      this._seekHandler = seekHandler
      this._config = config
      this._needStash = true
    }

    destroy() {
      if (this.isWorking()) this.abort()
      super.destroy()
    }

    open(dataSource: any, range: { from: number; to: number }) {
      this._status = LoaderStatus.kConnecting
      this._requestAbort = false
      this._receivedLength = 0
      this._rangeFrom = range?.from > 0 ? range.from : 0
      this._abortController = new AbortController()
      const sourceURL = dataSource?.redirectedURL || dataSource?.url
      const seekConfig = this._seekHandler.getConfig(sourceURL, range)
      void this._openStream(seekConfig)
    }

    private async _openStream(seekConfig: { url: string; headers: any }) {
      try {
        const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http")
        const headers = new Headers(seekConfig.headers || undefined)
        // Config headers (e.g. Authorization from a userinfo URL) only reach
        // built-in mpegts loaders; seekConfig.headers never includes them.
        const configHeaders = this._config?.headers
        if (configHeaders && typeof configHeaders === "object") {
          for (const [headerName, headerValue] of Object.entries(configHeaders)) {
            headers.set(headerName, String(headerValue))
          }
        }
        if (!headers.has("User-Agent")) {
          headers.set("User-Agent", getUserAgent() || DEFAULT_BROWSER_UA)
        }
        const response = await tauriFetch(seekConfig.url, {
          method: "GET",
          headers,
          signal: this._abortController?.signal,
        })
        if (this._requestAbort) {
          try { await response.body?.cancel() } catch {}
          return
        }
        if (!response.ok || !response.body) {
          try { await response.body?.cancel() } catch {}
          this._status = LoaderStatus.kError
          this.onError?.(LoaderErrors.HTTP_STATUS_CODE_INVALID, {
            code: response.status,
            msg: response.statusText || `HTTP ${response.status}`,
          })
          return
        }
        const contentLength = parseInt(response.headers.get("content-length") || "", 10)
        if (Number.isFinite(contentLength) && contentLength > 0) {
          this.onContentLengthKnown?.(contentLength)
        }
        this._status = LoaderStatus.kBuffering
        const reader = response.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (this._requestAbort) {
            try { await reader.cancel() } catch {}
            return
          }
          if (done) {
            this._status = LoaderStatus.kComplete
            this.onComplete?.(this._rangeFrom, this._rangeFrom + this._receivedLength - 1)
            return
          }
          const byteStart = this._rangeFrom + this._receivedLength
          this._receivedLength += value.byteLength
          const chunk =
            value.byteOffset === 0 && value.byteLength === value.buffer.byteLength
              ? value.buffer
              : value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
          this.onDataArrival?.(chunk, byteStart, this._receivedLength)
        }
      } catch (fetchError: any) {
        if (this._requestAbort) return
        this._status = LoaderStatus.kError
        this.onError?.(LoaderErrors.EXCEPTION, {
          code: -1,
          msg: String(fetchError?.message || fetchError),
        })
      }
    }

    abort() {
      this._requestAbort = true
      try { this._abortController?.abort() } catch {}
    }
  }
}

// requestUrl may be a DNS-proxy loopback URL (nested manifest/segment requests rewritten by the
// proxy); unwrap it back to the real upstream URL before comparing, since authorizedOrigin is real.
function matchesAuthorizedOrigin(requestUrl: string, authorizedOrigin: string | null): boolean {
  if (!authorizedOrigin) return false
  try {
    return new URL(unwrapProxyUrl(requestUrl)).origin === authorizedOrigin
  } catch {
    return false
  }
}

export function hlsSessionUserAgent(customUserAgent: string | null | undefined, sequence: number): string {
  return customUserAgent || `${DEFAULT_BROWSER_UA} r${sequence}`
}

let hlsSessionSeq = 0

// Custom hls.js loader
function createTauriHlsLoaderClass(
  authorization: string | null = null,
  authorizedOrigin: string | null = null,
) {
  // Panels 403 a just-left channel for ~40s, keyed on the killed session's UA (#227).
  const userAgent = hlsSessionUserAgent(getUserAgent(), ++hlsSessionSeq)
  return class TauriHlsLoader {
    context: any = null
    stats: any
    private callbacks: any = null
    private abortController: AbortController | null = null
    private timeoutTimer: ReturnType<typeof setTimeout> | null = null
    private aborted = false
    private timedOut = false

    constructor() {
      this.stats = {
        aborted: false,
        loaded: 0,
        retry: 0,
        total: 0,
        chunkCount: 0,
        bwEstimate: 0,
        loading: { start: 0, first: 0, end: 0 },
        parsing: { start: 0, end: 0 },
        buffering: { start: 0, first: 0, end: 0 },
      }
    }

    private clearTimer() {
      if (this.timeoutTimer) {
        clearTimeout(this.timeoutTimer)
        this.timeoutTimer = null
      }
    }

    destroy() {
      this.callbacks = null
      this.aborted = true
      this.abortInternal()
      this.context = null
    }

    private abortInternal() {
      this.stats.aborted = true
      this.clearTimer()
      try { this.abortController?.abort() } catch {}
    }

    abort() {
      this.aborted = true
      this.abortInternal()
      this.callbacks?.onAbort?.(this.stats, this.context, null)
    }

    load(context: any, config: any, callbacks: any) {
      if (this.stats.loading.start) return
      this.context = context
      this.callbacks = callbacks
      this.stats.loading.start = performance.now()
      this.abortController =
        typeof AbortController !== "undefined" ? new AbortController() : null
      const timeoutMs =
        config?.loadPolicy?.maxLoadTimeMs || config?.timeout || 20_000
      this.timeoutTimer = setTimeout(() => {
        if (this.aborted || this.timedOut) return
        this.timedOut = true
        this.abortInternal()
        this.callbacks?.onTimeout?.(this.stats, this.context, null)
      }, timeoutMs)
      void this.run(context)
    }

    private async run(context: any) {
      try {
        const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http")
        const { url: requestUrl, authorization: urlAuthorization } = splitUrlAuth(context.url)
        const headers = new Headers()
        headers.set("User-Agent", userAgent)
        // Playlist credentials stay scoped to their origin so they never
        // leak to cross-origin segment/key hosts; per-URL userinfo always wins.
        const effectiveAuthorization =
          urlAuthorization ||
          (matchesAuthorizedOrigin(requestUrl, authorizedOrigin) ? authorization : null)
        if (effectiveAuthorization) headers.set("Authorization", effectiveAuthorization)
        const { rangeStart, rangeEnd } = context
        if (
          Number.isFinite(rangeStart) &&
          Number.isFinite(rangeEnd) &&
          rangeEnd > rangeStart
        ) {
          // hls.js byte ranges are [start, end); the Range header end is inclusive.
          headers.set("Range", `bytes=${rangeStart}-${rangeEnd - 1}`)
        }
        const response = await tauriFetch(requestUrl, {
          method: "GET",
          headers,
          signal: this.abortController?.signal,
        })
        if (this.aborted || this.timedOut) {
          try { void response.body?.cancel?.()?.catch?.(() => {}) } catch {}
          return
        }
        this.stats.loading.first = performance.now()
        if (!response.ok && response.status !== 206) {
          this.clearTimer()
          try { void response.body?.cancel?.()?.catch?.(() => {}) } catch {}
          this.callbacks?.onError?.(
            {
              code: response.status,
              text: response.statusText || `HTTP ${response.status}`,
            },
            this.context,
            null,
            this.stats
          )
          return
        }
        const wantsBuffer = context.responseType === "arraybuffer"
        const data: string | ArrayBuffer = wantsBuffer
          ? await response.arrayBuffer()
          : await response.text()
        if (this.aborted || this.timedOut) return
        this.clearTimer()
        const length =
          typeof data === "string" ? data.length : data.byteLength
        this.stats.loaded = length
        this.stats.total = length
        this.stats.loading.end = performance.now()
        this.callbacks?.onSuccess?.(
          { url: response.url || context.url, data, code: response.status },
          this.stats,
          this.context,
          null
        )
      } catch (error: any) {
        if (this.aborted || this.timedOut) return
        this.clearTimer()
        this.callbacks?.onError?.(
          { code: 0, text: String(error?.message || error) },
          this.context,
          null,
          this.stats
        )
      }
    }

    getCacheAge() {
      return null
    }

    getResponseHeader() {
      return null
    }
  }
}

interface ActiveHlsRef {
  get: () => { destroy: () => void } | null
  set: (handle: { destroy: () => void } | null) => void
}

/**
 * Assign a bare `video.src`, keeping playback alive across the swap: replacing
 * an existing src fires abort+emptied, which resets the element to paused and
 * rejects the in-flight play(), so re-assert play() once the new source is ready.
 */
export function setNativeSrc(video: HTMLVideoElement, url: string): void {
  const replacingSource = !!(video.currentSrc || video.getAttribute("src"))
  video.src = url
  if (!replacingSource) return
  const resume = () => {
    video.removeEventListener("canplay", resume)
    video.removeEventListener("emptied", cancel)
    // Runs inside an event listener, so a throwing play() must not escape.
    try {
      void video.play()?.catch(() => {})
    } catch {}
  }
  const cancel = () => {
    // A newer swap superseded this one; that swap arms its own resume.
    video.removeEventListener("canplay", resume)
    video.removeEventListener("emptied", cancel)
  }
  video.addEventListener("canplay", resume, { once: false })
  // Registered a tick late so this assignment's own emptied cannot cancel it.
  setTimeout(() => video.addEventListener("emptied", cancel, { once: true }), 0)
}

/**
 * Native AVFoundation HLS is only for the macOS web build, where CORS blocks
 * hls.js's XHR. The Tauri app uses hls.js (Rust loader, no CORS), which unlike
 * AVFoundation reliably presents IDR-less GDR streams.
 */
export function shouldPreferNativeHls(input: {
  isMacOS: boolean
  isTauri: boolean
  canPlayNativeHls: boolean
}): boolean {
  return input.isMacOS && !input.isTauri && input.canPlayNativeHls
}

/**
 * True on perf mode or the "lite" device tier. Reads classifyEffectTier's pure
 * classifier directly (not motion.ts's memoized effectTier()/memoryConservative()),
 * since those stamp `data-tv-effects` on `<html>` as a side effect that this
 * non-TV-only module shouldn't trigger just by mounting a player.
 */
function isMemoryConservativeProfile(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.perfMode === "on") return true
  try {
    if (getPerfMode()) return true
  } catch {}
  const nav = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { deviceMemory?: number })
  return (
    classifyEffectTier({
      deviceMemoryGb: nav?.deviceMemory ?? null,
      hardwareConcurrency: nav?.hardwareConcurrency ?? null,
      userAgent: nav?.userAgent ?? null,
      memoryClassMb: getAndroidMemoryClassMb(),
    }) === "lite"
  )
}

// A lost demuxer emits these by the hundred per second; the progress threshold spares streams that error yet still play.
const PARSE_ERROR_LIMIT = 24
const PARSE_ERROR_WINDOW_MS = 4000
const PARSE_ERROR_PROGRESS_S = 1.5

function attachHlsToVideo(
  Hls: any,
  video: HTMLVideoElement,
  url: string,
  codecState: PlaybackCodecInfo,
  active: ActiveHlsRef,
  onGiveUp: () => void,
  telemetry?: PlaybackTelemetry,
  forceNative = false,
): void {
  const existing = active.get()
  if (existing) {
    try { existing.destroy() } catch {}
    active.set(null)
  }
  const { url: cleanUrl, authorization } = splitUrlAuth(url)
  let authorizedOrigin: string | null = null
  if (authorization) {
    try { authorizedOrigin = new URL(cleanUrl).origin } catch {}
  }
  const playbackUrl = wrapForDnsProxySync(cleanUrl)
  // hls.js gets auth via header; a native <video src> can carry the userinfo itself.
  const nativeUrl = wrapForDnsProxySync(url)
  const canPlayNativeHls = !!video.canPlayType("application/vnd.apple.mpegurl")
  // forceNative: this channel's audio (AC-3) cannot decode in this WebView's MSE.
  const preferNative =
    (forceNative && canPlayNativeHls) ||
    shouldPreferNativeHls({ isMacOS, isTauri, canPlayNativeHls })
  if (preferNative) {
    // AVFoundation fetches everything itself: no custom UA/auth, no codec telemetry.
    log.info(
      forceNative
        ? "[xt:player] hls transport=native (AC-3 audio fallback): MSE has no AC-3 decoder here"
        : "[xt:player] hls transport=native (macOS AVFoundation): no custom headers, no codec telemetry"
    )
    noteMonoSourceChange(video, nativeUrl)
    setNativeSrc(video, nativeUrl)
    return
  }
  if (!Hls.isSupported()) {
    if (!video.canPlayType("application/vnd.apple.mpegurl")) {
      log.warn("[xt:player] hls.js unsupported and no native HLS; fallback to <video src>")
    }
    log.info("[xt:player] hls transport=native (hls.js unsupported)")
    noteMonoSourceChange(video, nativeUrl)
    setNativeSrc(video, nativeUrl)
    return
  }
  log.info(`[xt:player] hls transport=hls.js loader=${isTauri ? "tauri-http" : "xhr"}`)
  // Off by default: a manifest's DEFAULT=YES rendition would otherwise render unasked.
  const hlsConfig: Record<string, unknown> = { enableWorker: true, subtitleDisplay: false }
  // Bounds the buffer on low-memory/TV tiers: an unbounded back buffer is one of the
  // WebView OOM crash causes on real TVs and Fire TV sticks over a long live session.
  if (isMemoryConservativeProfile()) {
    hlsConfig.backBufferLength = 30
    hlsConfig.maxBufferLength = 10
    hlsConfig.maxBufferSize = 12_000_000
    hlsConfig.maxMaxBufferLength = 30
    hlsConfig.frontBufferFlushThreshold = 60
  } else {
    hlsConfig.backBufferLength = 90
  }
  if (isTauri) {
    hlsConfig.loader = createTauriHlsLoaderClass(authorization, authorizedOrigin)
  } else if (authorization) {
    // hls.js calls xhrSetup before its own open(); opening here lets us set
    // the Authorization header, and hls.js skips its open when already OPENED.
    // Skip cross-origin requests entirely so credentials stay on their host.
    hlsConfig.xhrSetup = (xhr: XMLHttpRequest, requestUrl: string) => {
      if (!matchesAuthorizedOrigin(requestUrl, authorizedOrigin)) return
      xhr.open("GET", requestUrl, true)
      xhr.setRequestHeader("Authorization", authorization)
    }
  }
  const hls = new Hls(hlsConfig)
  let netRecover = 0
  let mediaRecover = 0
  let parseErrors = 0
  let parseWindowStart = 0
  let parseWindowTime = 0
  function parseErrorStormExhausted(): boolean {
    const now = performance.now()
    if (!parseWindowStart || now - parseWindowStart > PARSE_ERROR_WINDOW_MS) {
      parseWindowStart = now
      parseWindowTime = video.currentTime || 0
      parseErrors = 1
      return false
    }
    parseErrors++
    if (parseErrors < PARSE_ERROR_LIMIT) return false
    // hls.js keeps parsing while paused, so a frozen playhead isn't a stall then.
    const progressed = video.paused || (video.currentTime || 0) - parseWindowTime >= PARSE_ERROR_PROGRESS_S
    parseWindowStart = now
    parseWindowTime = video.currentTime || 0
    parseErrors = 0
    if (progressed) return false
    log.warn(`[xt:player] hls.js parse-error storm (${PARSE_ERROR_LIMIT}+ in ${PARSE_ERROR_WINDOW_MS}ms, playhead stuck) - giving up on this demuxer`)
    return true
  }
  hls.on(Hls.Events.BUFFER_CODECS, (_event: unknown, data: any) => {
    if (active.get() !== hls) return
    const videoCodec = data?.video?.levelCodec || data?.video?.codec
    if (videoCodec) codecState.videoCodec = String(videoCodec)
    const audioCodec = data?.audio?.levelCodec || data?.audio?.codec
    if (audioCodec) codecState.audioCodec = String(audioCodec)
  })
  if (telemetry) {
    hls.on("hlsLevelSwitched", (_event: unknown, data: any) => {
      if (active.get() !== hls) return
      try {
        const levelIndex = typeof data?.level === "number" ? data.level : null
        const level = levelIndex !== null ? hls.levels?.[levelIndex] : null
        const quality = level?.height ? `${level.height}p` : level?.bitrate ? `${Math.round(level.bitrate / 1000)}kbps` : ""
        telemetry.emit("variant", `level ${levelIndex ?? "?"}${quality ? ` (${quality})` : ""}`)
      } catch {}
    })
    hls.on("hlsFragLoaded", (_event: unknown, data: any) => {
      if (active.get() !== hls) return
      try {
        const duration = data?.frag?.duration
        if (Number.isFinite(duration)) telemetry.noteSegmentDuration(duration)
      } catch {}
    })
  }
  hls.on(Hls.Events.ERROR, (_event: unknown, data: any) => {
    if (active.get() !== hls) return
    if (/codec/i.test(String(data?.details || ""))) {
      codecState.errorDetail = String(data.details)
      if (!codecState.videoCodec && typeof data?.mimeType === "string") {
        const fromMime = /codecs="?([^",]+)/i.exec(data.mimeType)?.[1]
        if (fromMime) codecState.videoCodec = fromMime
      }
    }
    const isParseError = isParseFailureDetail(data?.details)
    // The verdict needs this detail even when no fatal error ever lands.
    if (isParseError && !codecState.errorDetail) codecState.errorDetail = String(data.details)
    if (!data?.fatal) {
      telemetry?.emit("engine-error", String(data?.details || "hls non-fatal error"))
      if (isParseError && parseErrorStormExhausted()) {
        try { hls.destroy() } catch {}
        if (active.get() === hls) active.set(null)
        telemetry?.emit("fatal", String(data.details))
        onGiveUp()
      }
      return
    }
    if (!codecState.errorDetail && data?.details) {
      // hls.js keeps the response code out of `details`; callers need it to spot a provider refusal.
      const status = data?.response?.code
      codecState.errorDetail = typeof status === "number" && status >= 400
        ? `HTTP_STATUS:${status}:${data.details}`
        : status ? `${data.details} (HTTP ${status})` : String(data.details)
    }
    const ErrorTypes = Hls.ErrorTypes
    const ErrorDetails = Hls.ErrorDetails
    // startLoad() is a no-op before any level loaded, so retrying a manifest failure never errors again.
    const manifestFatal =
      data.details === ErrorDetails.MANIFEST_LOAD_ERROR ||
      data.details === ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
      data.details === ErrorDetails.MANIFEST_PARSING_ERROR ||
      data.details === ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR
    if (manifestFatal) {
      try { hls.destroy() } catch {}
      if (active.get() === hls) active.set(null)
      telemetry?.emit("fatal", String(data.details))
      onGiveUp()
      return
    }
    if (data.type === ErrorTypes.NETWORK_ERROR && netRecover < 2) {
      netRecover++
      telemetry?.emit("recover", `network: ${data?.details || "error"}`)
      try { hls.startLoad() } catch {}
      return
    }
    // A single corrupt fragment (e.g. at an ad-break discontinuity) can still heal via recoverMediaError.
    if (data.type === ErrorTypes.MEDIA_ERROR && mediaRecover < 2) {
      mediaRecover++
      telemetry?.emit("recover", `media: ${data?.details || "error"}`)
      try { hls.recoverMediaError() } catch {}
      return
    }
    try { hls.destroy() } catch {}
    if (active.get() === hls) active.set(null)
    telemetry?.emit("fatal", String(data?.details || "hls fatal error"))
    onGiveUp()
  })
  hls.loadSource(playbackUrl)
  hls.attachMedia(video)
  active.set(hls)
}

function isClearKeyScheme(drmScheme: string | null | undefined): boolean {
  if (!drmScheme) return true
  return /clearkey/i.test(drmScheme)
}

function parseClearKeys(licenseKey: string | null | undefined): Record<string, string> | null {
  if (!licenseKey) return null
  if (/^https?:\/\//i.test(licenseKey.trim())) return null
  const keys: Record<string, string> = {}
  for (const pair of licenseKey.split(/\s+/)) {
    const [kid, key] = pair.split(":")
    if (kid && key) keys[kid.trim()] = key.trim()
  }
  return Object.keys(keys).length ? keys : null
}

// shaka.util.Error.Category values (stable across releases per shaka's own
// externs) - used to tell a genuine network failure apart from a
// decode/DRM one so classifyStartFailure() doesn't lump them together.
const SHAKA_CATEGORY_NETWORK = 1
const SHAKA_CATEGORY_MEDIA = 3
const SHAKA_CATEGORY_DRM = 6

const PLAY_REARM_TIMEOUT_MS = 20000

// Shaka has no per-loader hook, so the Authorization header rides the WebView's fetch via a request filter.
function configureShakaDrmAndAuth(
  player: any,
  clearKeys: Record<string, string> | null,
  authorization: string | null,
  cleanUrl: string,
): void {
  player.configure({ drm: { clearKeys: clearKeys ?? {} } })
  if (!authorization) return
  let authorizedOrigin: string | null = null
  try { authorizedOrigin = new URL(cleanUrl).origin } catch {}
  player.getNetworkingEngine()?.registerRequestFilter((_type: unknown, request: any) => {
    const requestUrl = request?.uris?.[0]
    if (!requestUrl || !matchesAuthorizedOrigin(requestUrl, authorizedOrigin)) return
    request.headers = request.headers || {}
    request.headers["Authorization"] = authorization
  })
}

function emitShakaVariant(player: any, isCurrent: () => boolean, telemetry: PlaybackTelemetry): void {
  if (!isCurrent()) return
  try {
    const track = player.getVariantTracks?.().find((variant: any) => variant.active)
    const quality = track?.height ? `${track.height}p` : track?.bandwidth ? `${Math.round(track.bandwidth / 1000)}kbps` : ""
    telemetry.emit("variant", quality ? `variant ${quality}` : "variant changed")
  } catch {}
}

async function attachShaka(
  video: HTMLVideoElement,
  url: string,
  drm: DrmOptions | null | undefined,
  codecState: PlaybackCodecInfo,
  active: ActiveHlsRef,
  onGiveUp: (detail: string) => void,
  isCurrent: () => boolean,
  telemetry?: PlaybackTelemetry,
): Promise<void> {
  const existing = active.get()
  if (existing) {
    try { existing.destroy() } catch {}
    active.set(null)
  }
  const { url: cleanUrl, authorization } = splitUrlAuth(url)
  const mod = await import("shaka-player")
  if (!isCurrent()) return
  const shaka = (mod as any).default || mod
  shaka.polyfill.installAll()
  if (!shaka.Player.isBrowserSupported()) {
    onGiveUp("shaka:codec browser unsupported (no MediaSource/EME)")
    return
  }
  const clearKeys = isClearKeyScheme(drm?.drmScheme) ? parseClearKeys(drm?.licenseKey) : null
  if (clearKeys) {
    const supported = await clearKeyAvailable()
    if (!isCurrent()) return
    if (!supported) {
      onGiveUp("shaka:drm ClearKey (EME org.w3.clearkey) unsupported in this WebView")
      return
    }
  }
  const player = new shaka.Player()
  const handle = { destroy: () => { void player.destroy() }, player }
  const playbackUrl = wrapForDnsProxySync(cleanUrl)
  configureShakaDrmAndAuth(player, clearKeys, authorization, cleanUrl)
  const fail = (raw: any) => {
    if (!isCurrent()) return
    const detail = describeShakaError(raw)
    log.warn("[xt:player] shaka/DASH error:", detail)
    codecState.errorDetail = detail
    if (!codecState.videoCodec) {
      const codecMatch = /codecs=\\?"?([^"\\,]+)/i.exec(detail)
      if (codecMatch) codecState.videoCodec = codecMatch[1]
    }
    telemetry?.emit("engine-error", detail)
    onGiveUp(detail)
  }
  player.addEventListener("error", (event: any) => fail(event?.detail))
  if (telemetry) {
    player.addEventListener("adaptation", () => emitShakaVariant(player, isCurrent, telemetry))
    player.addEventListener("variantchanged", () => emitShakaVariant(player, isCurrent, telemetry))
  }
  try {
    await player.attach(video)
    if (!isCurrent()) {
      try { player.destroy() } catch {}
      return
    }
    await player.load(playbackUrl)
    if (!isCurrent()) {
      try { player.destroy() } catch {}
      return
    }
    active.set(handle)
    const track = player.getVariantTracks?.().find((variant: any) => variant.active)
    if (track?.videoCodec) codecState.videoCodec = String(track.videoCodec)
    if (track?.audioCodec) codecState.audioCodec = String(track.audioCodec)
    try { await video.play() } catch {}
  } catch (err: any) {
    if (!isCurrent()) return
    fail(err)
  }
}

function describeShakaError(detail: any): string {
  if (!detail) return "shaka: unknown error"
  const code = detail.code ?? detail.detail?.code
  const category = detail.category ?? detail.detail?.category
  const data = detail.data ?? detail.detail?.data
  const label =
    category === SHAKA_CATEGORY_DRM
      ? "drm"
      : category === SHAKA_CATEGORY_MEDIA
        ? "codec"
        : category === SHAKA_CATEGORY_NETWORK
          ? "network"
          : String(category ?? "unknown")
  return `shaka:${label}:${code}${data ? " " + JSON.stringify(data) : ""}`
}

/** Converts mpegts.js' native absolute offset back to its relative timeline. */
export function mpegtsRelativeTimestampOffset(nativeOffset: number, timelineOffset: number): number {
  return nativeOffset - timelineOffset
}

/** Returns the buffered start to seek to when playback sits before it, else null. */
export function startupJumpTarget(currentTime: number, bufferedStart: number): number | null {
  return Number.isFinite(bufferedStart) && currentTime < bufferedStart - 0.1 ? bufferedStart : null
}

/** Rewraps a SourceBuffer's timestampOffset relative to baseSeconds; mpegts.js re-manages the native absolute value for audio drift. */
export function defineRelativeTimestampOffset(
  sourceBuffer: { timestampOffset: number },
  baseSeconds: number,
): void {
  const nativeDescriptor =
    Object.getOwnPropertyDescriptor(sourceBuffer, "timestampOffset")
    ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(sourceBuffer), "timestampOffset")
  if (!nativeDescriptor) return
  let rawValue = nativeDescriptor.get ? nativeDescriptor.get.call(sourceBuffer) : sourceBuffer.timestampOffset
  const readNative = nativeDescriptor.get ? () => nativeDescriptor.get!.call(sourceBuffer) : () => rawValue
  const writeNative = nativeDescriptor.set
    ? (value: number) => nativeDescriptor.set!.call(sourceBuffer, value)
    : (value: number) => { rawValue = value }
  Object.defineProperty(sourceBuffer, "timestampOffset", {
    configurable: true,
    get() {
      return mpegtsRelativeTimestampOffset(readNative(), baseSeconds)
    },
    set(value: number) {
      writeNative(value + baseSeconds)
    },
  })
  writeNative(baseSeconds)
}

async function attachMpegts(
  videoEl: HTMLVideoElement,
  url: string,
  isLive: boolean,
  onFatalError?: (detail: string) => void,
  onMediaInfo?: (info: { videoCodec?: string; audioCodec?: string }) => void,
  durationSeconds?: number,
  timelineOffsetSeconds?: number,
  isStillCurrent?: () => boolean,
  telemetry?: PlaybackTelemetry,
): Promise<MpegtsHandle | null> {
  const mpegtsMod = await import("mpegts.js")
  const mpegts = (mpegtsMod as any).default || mpegtsMod
  if (!mpegts?.isSupported?.()) {
    log.warn("[xt:player] mpegts.js unsupported in this WebView")
    return null
  }
  // attachMediaElement()/detachMediaElement() both clear the element's src, so a stale attach must bail here.
  if (isStillCurrent && !isStillCurrent()) return null

  let disposed = false
  let player: any = null
  let triedTauriLoader = false
  let durationRetryTimer: ReturnType<typeof setInterval> | null = null
  let offsetWrapTimer: ReturnType<typeof setInterval> | null = null
  let startupJumpTimer: ReturnType<typeof setInterval> | null = null

  const { url: cleanUrl, authorization } = splitUrlAuth(url)
  const playbackUrl = wrapForDnsProxySync(cleanUrl)

  const teardown = () => {
    if (durationRetryTimer) {
      clearInterval(durationRetryTimer)
      durationRetryTimer = null
    }
    if (offsetWrapTimer) {
      clearInterval(offsetWrapTimer)
      offsetWrapTimer = null
    }
    if (startupJumpTimer) {
      clearInterval(startupJumpTimer)
      startupJumpTimer = null
    }
    if (!player) return
    try { player.unload() } catch {}
    try { player.detachMediaElement() } catch {}
    try { player.destroy() } catch {}
    player = null
  }

  const resolveMediaSource = () =>
    (player?._player_engine?._mse_controller ?? player?._mse_controller ?? player?._msectl)?._mediaSource

  // timestampOffset assignments are rebased via a wrapped setter because mpegts.js re-manages it for audio drift.
  const armTimelineOffsetWrap = () => {
    const baseSeconds = timelineOffsetSeconds
    if (isLive || !Number.isFinite(baseSeconds) || (baseSeconds as number) <= 0) return
    if (offsetWrapTimer) clearInterval(offsetWrapTimer)
    const wrap = (): boolean => {
      const mediaSource = resolveMediaSource()
      if (!mediaSource) return false
      try {
        const originalAdd = mediaSource.addSourceBuffer.bind(mediaSource)
        mediaSource.addSourceBuffer = (mime: string) => {
          const sourceBuffer = originalAdd(mime)
          try {
            defineRelativeTimestampOffset(sourceBuffer, baseSeconds as number)
          } catch {}
          return sourceBuffer
        }
      } catch {}
      return true
    }
    if (wrap()) return
    let attempts = 0
    offsetWrapTimer = setInterval(() => {
      attempts++
      if (disposed || !player) {
        if (offsetWrapTimer) {
          clearInterval(offsetWrapTimer)
          offsetWrapTimer = null
        }
        return
      }
      if (attempts > 200) {
        clearInterval(offsetWrapTimer!)
        offsetWrapTimer = null
        log.warn("[xt:player] timeline offset wrap gave up: mpegts.js internals not found after retry budget", { attempts })
        return
      }
      if (!wrap()) return
      clearInterval(offsetWrapTimer!)
      offsetWrapTimer = null
    }, 25)
  }

  // mpegts.js' startup jumper never fires on WebKit for offset mounts.
  const armStartupJump = () => {
    if (isLive || !((timelineOffsetSeconds as number) > 0)) return
    if (startupJumpTimer) clearInterval(startupJumpTimer)
    startupJumpTimer = setInterval(() => {
      if (disposed || !player) {
        clearInterval(startupJumpTimer!)
        startupJumpTimer = null
        return
      }
      if (!videoEl.buffered.length) return
      clearInterval(startupJumpTimer!)
      startupJumpTimer = null
      const jumpTarget = startupJumpTarget(videoEl.currentTime, videoEl.buffered.start(0))
      if (jumpTarget !== null) videoEl.currentTime = jumpTarget
    }, 250)
  }

  // mpegts.js never sets MediaSource.duration on the raw-TS path, so assign the known span directly (retried until source buffers are idle).
  const armDurationOverride = () => {
    if (isLive || !Number.isFinite(durationSeconds) || (durationSeconds as number) <= 0) return
    if (durationRetryTimer) clearInterval(durationRetryTimer)
    const spanSeconds = durationSeconds as number
    let attempts = 0
    durationRetryTimer = setInterval(() => {
      attempts++
      const stop = () => {
        if (durationRetryTimer) {
          clearInterval(durationRetryTimer)
          durationRetryTimer = null
        }
      }
      if (disposed || !player) return stop()
      if (attempts > 20) {
        stop()
        log.warn("[xt:player] duration override gave up: mpegts.js internals not found after retry budget", { attempts, spanSeconds })
        return
      }
      try {
        const mediaSource = resolveMediaSource()
        if (!mediaSource) return
        if (Number.isFinite(mediaSource.duration) && mediaSource.duration >= spanSeconds - 1) return stop()
        if (mediaSource.readyState !== "open") return
        const buffers: SourceBuffer[] = Array.from(mediaSource.sourceBuffers || [])
        if (buffers.some((buffer) => buffer.updating)) return
        mediaSource.duration = spanSeconds
        stop()
      } catch {}
    }, 300)
  }

  const start = (useTauriLoader: boolean) => {
    const config: Record<string, unknown> = {}
    if (useTauriLoader) config.customLoader = createTauriStreamLoaderClass(mpegts)
    if (authorization) config.headers = { Authorization: authorization }
    if (isLive) {
      // Bound the live SourceBuffer so a long session can't grow it until the WebView dies
      config.autoCleanupSourceBuffer = true
      config.autoCleanupMaxBackwardDuration = 60
      config.autoCleanupMinBackwardDuration = 30
    } else {
      try {
        const hostname = new URL(cleanUrl).hostname
        // Lazy-load aborts kill stateful proxy sessions; auto-cleanup keeps the MSE quota from filling instead.
        if (hostname === "127.0.0.1" || hostname === "localhost") {
          config.lazyLoad = false
          config.autoCleanupSourceBuffer = true
          config.autoCleanupMaxBackwardDuration = 90
          config.autoCleanupMinBackwardDuration = 60
        }
      } catch {}
    }
    const mediaDataSource: Record<string, unknown> = { type: "mpegts", isLive, url: playbackUrl }
    if (!isLive && Number.isFinite(durationSeconds) && (durationSeconds as number) > 0) {
      mediaDataSource.duration = Math.round((durationSeconds as number) * 1000)
    }
    player = mpegts.createPlayer(
      mediaDataSource,
      Object.keys(config).length ? config : undefined,
    )
    player.on(mpegts.Events.MEDIA_INFO, (info: any) => {
      if (disposed) return
      if (info?.videoCodec || info?.audioCodec) {
        onMediaInfo?.({
          videoCodec: info.videoCodec ? String(info.videoCodec) : undefined,
          audioCodec: info.audioCodec ? String(info.audioCodec) : undefined,
        })
      }
      armDurationOverride()
    })
    if (telemetry) {
      player.on(mpegts.Events.STATISTICS_INFO, (stats: any) => {
        if (disposed) return
        try {
          const speedKBps = stats?.speed
          if (typeof speedKBps === "number" && Number.isFinite(speedKBps)) {
            telemetry.noteMeasuredBitrate(speedKBps * 1024 * 8)
          }
        } catch {}
      })
    }
    player.on(
      mpegts.Events.ERROR,
      (errorType: string, errorDetail: string, errorInfo: any) => {
        if (disposed) return
        // CORS-blocked or otherwise WebView-unreachable stream: retry once
        // through the Rust-side HTTP loader before declaring failure.
        if (
          errorType === mpegts.ErrorTypes.NETWORK_ERROR &&
          isTauri &&
          !triedTauriLoader
        ) {
          triedTauriLoader = true
          log.warn(
            "[xt:player] mpegts network error - retrying via Tauri HTTP loader:",
            errorDetail
          )
          telemetry?.emit("engine-switch", "mpegts default loader -> mpegts tauri-http loader")
          teardown()
          start(true)
          return
        }
        const detail = errorInfo?.msg
          ? `${errorDetail}: ${errorInfo.msg}`
          : String(errorDetail || errorType)
        log.error("[xt:player] mpegts fatal error:", errorType, detail)
        telemetry?.emit("engine-error", detail)
        teardown()
        onFatalError?.(detail)
      }
    )
    player.attachMediaElement(videoEl)
    armTimelineOffsetWrap()
    armStartupJump()
    player.load()
    try {
      const playPromise = player.play?.()
      if (playPromise && typeof (playPromise as Promise<void>).catch === "function") {
        (playPromise as Promise<void>).catch(() => {})
      }
    } catch {}
  }

  // Browser fetch rejects userinfo URLs, so credentialed streams start straight on the Tauri HTTP loader.
  const startsWithTauriLoader = isTauri && Boolean(authorization)
  if (startsWithTauriLoader) triedTauriLoader = true
  start(startsWithTauriLoader)
  return {
    destroy() {
      disposed = true
      teardown()
    },
    getPlayer() {
      return player
    },
  }
}

// ---------------------------------------------------------------------------
// Embedded mounts
// ---------------------------------------------------------------------------

type SubtitleTrackInfo = { index: number; label: string; language: string }

function createExternalSubtitleApi(manager: SubtitleManager) {
  return {
    async addSubtitleTrack(track: { label: string; language: string; load: () => Promise<{ cues?: SubtitleCue[]; text?: string }> }): Promise<number> {
      return manager.addExternalTrack({
        label: track.label,
        language: track.language,
        load: async () => {
          const loaded = await track.load()
          return loaded.cues ?? parseSubtitleText(loaded.text ?? "")
        },
      })
    },
    removeSubtitleTracks(): void {
      manager.removeExternalTracks()
    },
    async selectSubtitleTrack(id: number | null): Promise<void> {
      if (id === null) {
        manager.select(-1)
        return
      }
      await manager.ready()
      manager.selectExternal(id)
    },
  }
}

// Wires track-memory restore/persist into a mount's subtitle manager callbacks.
export function createSubtitleTrackMemoryHooks(
  getContext: () => TrackMemoryContext | null,
  getManager: () => { select: (index: number) => void },
) {
  let suppressPersist = false
  let restoreAttempted = false
  return {
    resetForLoad(): void {
      restoreAttempted = false
    },
    onTracksReady(tracks: SubtitleTrackInfo[], activeIndex: number): void {
      if (restoreAttempted) return
      restoreAttempted = true
      const ctx = getContext()
      if (!ctx) return
      const choice = chooseSubtitleTrackId(
        ctx,
        tracks.map((track) => ({ id: track.index, lang: track.language || null, title: track.label || null })),
      )
      if (choice === "off") {
        if (activeIndex >= 0) {
          suppressPersist = true
          getManager().select(-1)
          suppressPersist = false
        }
        return
      }
      if (typeof choice === "number" && choice !== activeIndex) {
        suppressPersist = true
        getManager().select(choice)
        suppressPersist = false
      }
    },
    onSelectionChanged(track: SubtitleTrackInfo | null): void {
      if (suppressPersist) return
      rememberSubtitleTrack(
        getContext(),
        track ? { id: track.index, lang: track.language || null, title: track.label || null } : null,
      )
    },
  }
}

async function mountVideoJs(
  videoEl: HTMLVideoElement,
  options: MountOptions,
): Promise<VjsLikeHandle> {
  const [{ default: videojs }] = await Promise.all([
    import("video.js"),
    import("video.js/dist/video-js.css"),
  ])
  const controlBar = options.controlBar ?? {
    volumePanel: { inline: false },
    pictureInPictureToggle: options.pictureInPictureToggle ?? true,
    playbackRateMenuButton: true,
    subsCapsButton: true,
    audioTrackButton: true,
    fullscreenToggle: true,
  }
  // A non-empty playbackRates array surfaces its own rate control, so gate it like the menu button.
  const playbackRatesEnabled = controlBar.playbackRateMenuButton !== false
  const player = videojs(videoEl, {
    liveui: options.liveui ?? false,
    fluid: options.fluid ?? true,
    preload: options.preload ?? "auto",
    autoplay: options.autoplay ?? false,
    aspectRatio: options.aspectRatio ?? "16:9",
    controlBar,
    ...(playbackRatesEnabled ? { playbackRates: [0.75, 1, 1.25, 1.5, 2] } : {}),
    html5: options.html5 ?? {
      vhs: {
        overrideNative: !isMacOS,
        limitRenditionByPlayerDimensions: true,
        smoothQualityChange: true,
      },
    },
  }) as any

  if (options.onOpenSubtitles) {
    const spec = subtitlesControlSpec()
    const bar = player.controlBar
    const fullscreenIndex = bar.children().indexOf(bar.getChild("fullscreenToggle"))
    const subtitlesButton = bar.addChild(
      "button",
      { controlText: spec.label, className: "vjs-xt-subtitles-button" },
      fullscreenIndex >= 0 ? fullscreenIndex : undefined,
    )
    const placeholder = subtitlesButton.el().querySelector(".vjs-icon-placeholder")
    if (placeholder) {
      placeholder.classList.add("flex", "items-center", "justify-center")
      placeholder.innerHTML = spec.icon.replace("<svg ", '<svg class="size-5" ')
    }
    subtitlesButton.on("click", options.onOpenSubtitles)
  }

  applyVideoJsSubtitleScale(player, getSubtitleScale())
  const handleSubtitleScaleChange = () => applyVideoJsSubtitleScale(player, getSubtitleScale())
  document.addEventListener(SUBTITLE_SCALE_EVENT, handleSubtitleScaleChange)

  let activeMpegts: MpegtsHandle | null = null
  let pendingMpegtsAttach: Promise<MpegtsHandle | null> | null = null
  let activeHls: { destroy: () => void } | null = null
  let activeShaka: { destroy: () => void } | null = null
  let hlsModPromise: Promise<any> | null = null
  let pendingSrc: string | null = null
  let pendingIsLive = true
  let pendingDurationSeconds: number | undefined
  let pendingTimelineOffsetSeconds: number | undefined
  let pendingAudioSource: AudioTrackSource | null = null
  // Whether the current mount is on a path (ts/native) that reads pendingAudioSource at all.
  let pendingUsesCallerSuppliedTracks = false
  let trackMemory: TrackMemoryContext | null = null
  const codecState: PlaybackCodecInfo = { videoCodec: null, audioCodec: null, errorDetail: null }
  function resolveEngine(): ResolvedEngine | null {
    if (activeHls) return { kind: "hls", instance: activeHls }
    if (activeShaka) return { kind: "shaka", instance: (activeShaka as any).player }
    const mpegtsPlayer = activeMpegts?.getPlayer()
    if (mpegtsPlayer) return { kind: "mpegts", instance: mpegtsPlayer }
    return null
  }
  const telemetry = createPlaybackTelemetry({
    resolveEngine,
    getMediaElement: () => getUnderlyingVideo() ?? videoEl,
  })
  const subtitleMemoryHooks = createSubtitleTrackMemoryHooks(() => trackMemory, () => subtitleManager)
  const subtitleManager = createSubtitleManager({
    registrar: createVideoJsTrackRegistrar(player),
    getCurrentTime: () => player.currentTime?.() || 0,
    onTracksReady: (tracks, activeIndex) => subtitleMemoryHooks.onTracksReady(tracks, activeIndex),
    onSelectionChanged: (track) => subtitleMemoryHooks.onSelectionChanged(track),
  })
  const audioMenu = attachVideoJsAudioMenu(videojs, player)

  function getUnderlyingVideo(): HTMLVideoElement | null {
    try {
      const tech = player.tech?.({ IWillNotUseThisInPlugins: true })
      const fromCall = tech?.el?.()
      if (fromCall instanceof HTMLVideoElement) return fromCall
      const fromField = tech?.el_
      if (fromField instanceof HTMLVideoElement) return fromField
    } catch {}
    return null
  }

  function destroyMpegts(): Promise<void> {
    if (activeMpegts) {
      try { activeMpegts.destroy() } catch {}
      activeMpegts = null
    }
    if (pendingMpegtsAttach) {
      const stale = pendingMpegtsAttach
      pendingMpegtsAttach = null
      return stale.then((handle) => { try { handle?.destroy() } catch {} }, () => {})
    }
    return Promise.resolve()
  }

  function destroyHls() {
    if (activeHls) {
      try { activeHls.destroy() } catch {}
      activeHls = null
    }
  }

  function destroyShaka() {
    if (activeShaka) {
      try { activeShaka.destroy() } catch {}
      activeShaka = null
    }
  }

  async function loadDash(src: string, drm: DrmOptions | null | undefined) {
    destroyMpegts()
    destroyHls()
    try { player.pause?.() } catch {}
    try { player.reset() } catch {}
    const video = getUnderlyingVideo()
    if (!video) {
      try { player.error?.({ code: 4, message: "DASH needs a media element" }) } catch {}
      return
    }
    await attachShaka(
      video,
      src,
      drm,
      codecState,
      { get: () => activeShaka, set: (handle) => { activeShaka = handle } },
      (detail) => {
        if (pendingSrc !== src) return
        audioMenu.setSource(pendingAudioSource)
        try { player.error?.({ code: 3, message: detail }) } catch {}
      },
      () => pendingSrc === src,
      telemetry,
    )
    if (pendingSrc === src) {
      audioMenu.setSource(activeShaka ? createShakaAudioSource((activeShaka as any).player) : null)
    }
    try { player.hasStarted?.(true) } catch {}
  }

  function loadHls(src: string) {
    destroyMpegts()
    destroyShaka()
    // Credentialed URLs need hls.js too: VHS hands them to fetch/XHR, which
    // Chromium blocks for embedded credentials.
    if (isTauri || splitUrlAuth(src).authorization) {
      void loadHlsViaHlsJs(src)
      return
    }
    destroyHls()
    player.src({ src: wrapForDnsProxySync(src), type: "application/x-mpegURL" })
  }

  async function loadHlsViaHlsJs(src: string) {
    destroyHls()
    if (!getUnderlyingVideo()) {
      player.src({ src: wrapForDnsProxySync(src), type: "application/x-mpegURL" })
      return
    }
    try {
      if (!hlsModPromise) {
        hlsModPromise = import("hls.js").then((mod) => (mod as any).default || mod)
      }
      const Hls = await hlsModPromise
      if (pendingSrc !== src) return
      try { player.pause?.() } catch {}
      try { player.reset() } catch {}
      const video = getUnderlyingVideo()
      if (!video) {
        player.src({ src: wrapForDnsProxySync(src), type: "application/x-mpegURL" })
        return
      }
      attachHlsToVideo(
        Hls,
        video,
        src,
        codecState,
        { get: () => activeHls, set: (handle) => { activeHls = handle } },
        () => {
          if (pendingSrc !== src) return
          audioMenu.setSource(pendingAudioSource)
          try {
            player.error?.({
              code: 2,
              message: codecState.errorDetail || "HLS playback failed",
            })
          } catch {}
        },
        telemetry,
      )
      audioMenu.setSource(activeHls ? createHlsAudioSource(activeHls as any) : null)
      try { player.hasStarted?.(true) } catch {}
    } catch (err) {
      log.warn("[xt:player] hls.js attach failed, falling back to VHS:", err)
      player.src({ src: wrapForDnsProxySync(src), type: "application/x-mpegURL" })
    }
  }

  function loadNative(src: string, type?: string) {
    destroyMpegts()
    destroyHls()
    destroyShaka()
    const playbackSrc = wrapForDnsProxySync(src)
    noteMonoSourceChange(videoEl, playbackSrc)
    player.src({ src: playbackSrc, type: type || "video/mp4" })
  }

  async function recoverFailedTs(src: string, detail: string) {
    const outcome = await resolveTsRecovery(src, () => pendingSrc === src)
    if (outcome === "hls") {
      log.warn(
        "[xt:player] .ts source served an HLS playlist - falling back to hls.js:",
        redactUrl(src)
      )
      telemetry.emit("engine-switch", "mpegts -> hls")
      loadHls(src)
      return
    }
    if (pendingSrc !== src) return
    try { player.error?.({ code: 2, message: detail }) } catch {}
  }

  async function loadTs(src: string) {
    const mpegtsDrained = destroyMpegts()
    destroyHls()
    destroyShaka()
    try { player.pause?.() } catch {}
    try { player.reset() } catch {}
    const videoElement = getUnderlyingVideo()
    if (!videoElement) {
      loadHls(src)
      return
    }
    await mpegtsDrained
    if (pendingSrc !== src) return
    const attachPromise = attachMpegts(
      videoElement,
      src,
      pendingIsLive,
      (detail) => {
        if (pendingSrc !== src) return
        activeMpegts = null
        codecState.errorDetail = detail
        void recoverFailedTs(src, detail)
      },
      (info) => {
        if (pendingSrc !== src) return
        if (info.videoCodec) codecState.videoCodec = info.videoCodec
        if (info.audioCodec) codecState.audioCodec = info.audioCodec
      },
      pendingDurationSeconds,
      pendingTimelineOffsetSeconds,
      () => pendingSrc === src,
      telemetry,
    )
    pendingMpegtsAttach = attachPromise
    const handle = await attachPromise
    if (pendingMpegtsAttach === attachPromise) pendingMpegtsAttach = null
    // Staleness first: a superseded attach must not drag the player back to its
    // own url through the hls fallback below.
    if (pendingSrc !== src) {
      try { handle?.destroy() } catch {}
      return
    }
    if (!handle) {
      telemetry.emit("engine-switch", "mpegts -> hls")
      loadHls(src)
      return
    }
    activeMpegts = handle
    try { player.hasStarted?.(true) } catch {}
  }

  const wrapped: VjsLikeHandle = {
    src({ src, type, drm, isLive, durationSeconds, timelineOffsetSeconds, subtitles, audio, trackMemory: nextTrackMemory }) {
      pendingSrc = src
      pendingIsLive = isLive ?? true
      pendingDurationSeconds = durationSeconds
      trackMemory = nextTrackMemory ?? null
      subtitleMemoryHooks.resetForLoad()
      pendingTimelineOffsetSeconds = timelineOffsetSeconds
      pendingAudioSource = audio ?? null
      codecState.videoCodec = null
      codecState.audioCodec = null
      codecState.errorDetail = null
      if (isDashSource(drm, src, type)) {
        subtitleManager.setSource(null)
        audioMenu.setSource(null)
        void loadDash(src, drm)
        return
      }
      const hint = streamKindHint(src, type)
      // ts/native lack engine audio switching; MKV subs come from the tee, not the container.
      const usesCallerSuppliedTracks = hint === "ts" || hint === "native"
      pendingUsesCallerSuppliedTracks = usesCallerSuppliedTracks
      subtitleManager.setSource(
        usesCallerSuppliedTracks && subtitles ? subtitles.sourceUrl : null,
        type,
        usesCallerSuppliedTracks ? subtitles?.mkvSession ?? null : null,
      )
      audioMenu.setSource(usesCallerSuppliedTracks ? pendingAudioSource : null)
      if (hint === "ts") {
        if (tsSourcesServingHls.has(src)) loadHls(src)
        else loadTs(src)
        return
      }
      if (hint === "hls") {
        loadHls(src)
        return
      }
      if (hint === "native") {
        loadNative(src, type)
        return
      }
      // Unknown extension - probe and only load once we know the container
      destroyMpegts()
      destroyShaka()
      try { player.reset() } catch {}
      probeContainer(src)
        .then((kind) => {
          if (pendingSrc !== src) return
          pendingUsesCallerSuppliedTracks = kind === "ts" || kind === "native"
          if (kind === "dash") void loadDash(src, drm)
          else if (kind === "ts") {
            audioMenu.setSource(pendingAudioSource)
            if (subtitles) subtitleManager.setSource(subtitles.sourceUrl, type, subtitles?.mkvSession ?? null)
            loadTs(src)
          } else if (kind === "native") {
            audioMenu.setSource(pendingAudioSource)
            loadNative(src, type)
            if (subtitles) subtitleManager.setSource(subtitles.sourceUrl, type, subtitles?.mkvSession ?? null)
          } else loadHls(src)
        })
        .catch(() => {
          if (pendingSrc !== src) return
          loadHls(src)
        })
    },
    play() {
      return player.play()
    },
    pause() {
      player.pause()
    },
    paused() {
      return player.paused?.() ?? true
    },
    muted(value) {
      if (value === undefined) return player.muted?.() ?? false
      player.muted(!!value)
      return undefined
    },
    setAudioSource(source) {
      pendingAudioSource = source
      if (pendingUsesCallerSuppliedTracks) audioMenu.setSource(source)
    },
    reset() {
      pendingSrc = null
      pendingAudioSource = null
      pendingUsesCallerSuppliedTracks = false
      destroyMpegts()
      destroyHls()
      destroyShaka()
      subtitleManager.detach()
      audioMenu.setSource(null)
      try { player.reset() } catch {}
    },
    dispose() {
      document.removeEventListener(SUBTITLE_SCALE_EVENT, handleSubtitleScaleChange)
      pendingSrc = null
      pendingAudioSource = null
      pendingUsesCallerSuppliedTracks = false
      destroyMpegts()
      destroyHls()
      destroyShaka()
      subtitleManager.detach()
      audioMenu.dispose()
      telemetry.dispose()
      try { player.dispose() } catch {}
    },
    duration() {
      const dur = player.duration?.()
      return Number.isFinite(dur) ? dur : 0
    },
    currentTime(value) {
      if (value === undefined) return player.currentTime?.() || 0
      player.currentTime(value)
      return value
    },
    on(event, fn) {
      player.on(event, fn)
    },
    off(event, fn) {
      player.off?.(event, fn)
    },
    one(event, fn) {
      player.one?.(event, fn)
    },
    el() {
      return player.el?.()
    },
    error() {
      return player.error?.() ?? null
    },
    requestFullscreen() {
      return player.requestFullscreen?.()
    },
    isFullscreen() {
      try { return !!player.isFullscreen?.() } catch { return false }
    },
    exitFullscreen() {
      try { player.exitFullscreen?.() } catch {}
    },
    userActive(active) {
      try { player.userActive?.(active) } catch {}
    },
    codecInfo() {
      return { ...codecState }
    },
    getMediaElement() {
      return getUnderlyingVideo() ?? videoEl
    },
    subtitleDelay(deltaSeconds) {
      return subtitleManager.nudgeDelay(deltaSeconds)
    },
    ...createExternalSubtitleApi(subtitleManager),
    engineStats() {
      return telemetry.snapshot()
    },
    onEngineEvent(listener) {
      return telemetry.subscribe(listener)
    },
  }
  return wrapped
}

async function mountArtPlayer(videoEl: HTMLVideoElement, options: MountOptions = {}): Promise<VjsLikeHandle> {
  const { default: Artplayer } = await import("artplayer")

  const parent = videoEl.parentElement
  if (!parent) {
    throw new Error("[xt:player] ArtPlayer mount: videoEl has no parent")
  }
  const container = document.createElement("div")
  container.id = videoEl.id
  container.className = videoEl.className
  for (const attr of Array.from(videoEl.attributes)) {
    if (attr.name === "id" || attr.name === "class") continue
    container.setAttribute(attr.name, attr.value)
  }
  container.style.width = "100%"
  container.style.height = "100%"
  parent.replaceChild(container, videoEl)

  let activeHls: { destroy: () => void } | null = null
  let activeMpegts: MpegtsHandle | null = null
  let pendingMpegtsAttach: Promise<MpegtsHandle | null> | null = null
  let activeShaka: { destroy: () => void } | null = null
  let pendingSrc: string | null = null
  let pendingPreferNativeHls = false
  let pendingDrm: DrmOptions | null = null
  let pendingIsLive = true
  let pendingDurationSeconds: number | undefined
  let pendingTimelineOffsetSeconds: number | undefined
  let pendingAudioSource: AudioTrackSource | null = null
  // Whether the current mount is on a path (ts/native) that reads pendingAudioSource at all.
  let pendingUsesCallerSuppliedTracks = false
  let trackMemory: TrackMemoryContext | null = null
  // Resolved lazily, only once the mount actually hits an HLS source - mirrors mountVideoJs's
  // hlsModPromise so artplayer/mpegts-only channels never pay hls.js's parse/bundle cost.
  let hlsModPromise: Promise<any> | null = null
  const codecState: PlaybackCodecInfo = { videoCodec: null, audioCodec: null, errorDetail: null }
  function resolveEngine(): ResolvedEngine | null {
    if (activeHls) return { kind: "hls", instance: activeHls }
    if (activeShaka) return { kind: "shaka", instance: (activeShaka as any).player }
    const mpegtsPlayer = activeMpegts?.getPlayer()
    if (mpegtsPlayer) return { kind: "mpegts", instance: mpegtsPlayer }
    return null
  }
  const telemetry = createPlaybackTelemetry({
    resolveEngine,
    getMediaElement: () => art.video ?? null,
  })

  function destroyMpegts(): Promise<void> {
    if (activeMpegts) {
      try { activeMpegts.destroy() } catch {}
      activeMpegts = null
    }
    if (pendingMpegtsAttach) {
      const stale = pendingMpegtsAttach
      pendingMpegtsAttach = null
      return stale.then((handle) => { try { handle?.destroy() } catch {} }, () => {})
    }
    return Promise.resolve()
  }

  function destroyArtEngines(includeHls = true) {
    if (includeHls && activeHls) {
      try { activeHls.destroy() } catch {}
      activeHls = null
    }
    destroyMpegts()
    if (activeShaka) {
      try { activeShaka.destroy() } catch {}
      activeShaka = null
    }
  }

  function loadDashIntoVideo(video: HTMLVideoElement, url: string, drm: DrmOptions | null) {
    destroyArtEngines()
    audioControl.setSource(null)
    hlsSubtitleControl.setSource(null)
    attachShaka(
      video,
      url,
      drm,
      codecState,
      { get: () => activeShaka, set: (handle) => { activeShaka = handle } },
      () => {
        if (pendingSrc !== url) return
        audioControl.setSource(pendingAudioSource)
        try { video.dispatchEvent(new Event("error")) } catch {}
      },
      () => pendingSrc === url,
      telemetry,
    ).then(() => {
      if (pendingSrc !== url) return
      audioControl.setSource(activeShaka ? createShakaAudioSource((activeShaka as any).player) : null)
    })
  }

  // hls.js attach, shared by the m3u8 customType and the .ts -> HLS recovery
  // path below (some providers' .ts URLs redirect to / serve an HLS playlist,
  // which mpegts.js can't demux).
  async function loadHlsIntoVideo(video: HTMLVideoElement, url: string): Promise<void> {
    destroyMpegts()
    if (activeShaka) {
      try { activeShaka.destroy() } catch {}
      activeShaka = null
    }
    if (!hlsModPromise) {
      hlsModPromise = import("hls.js").then((mod) => (mod as any).default || mod)
    }
    const Hls = await hlsModPromise
    if (pendingSrc !== url) return
    attachHlsToVideo(
      Hls,
      video,
      url,
      codecState,
      { get: () => activeHls, set: (handle) => { activeHls = handle } },
      () => {
        if (pendingSrc !== url) return
        audioControl.setSource(pendingAudioSource)
        try { video.dispatchEvent(new Event("error")) } catch {}
      },
      telemetry,
      pendingPreferNativeHls,
    )
    audioControl.setSource(activeHls ? createHlsAudioSource(activeHls as any) : null)
    hlsSubtitleControl.setSource(activeHls ? createHlsSubtitleSource(activeHls as any) : null)
  }

  // On a fatal mpegts error, a .ts URL may actually serve (or redirect to) an
  // HLS playlist. Confirm and switch to hls.js, remembering the URL so a later
  // tune of the same channel skips mpegts. Otherwise surface the error.
  async function recoverFailedArtTs(
    video: HTMLVideoElement,
    url: string,
    detail: string,
  ) {
    const outcome = await resolveTsRecovery(url, () => pendingSrc === url)
    if (outcome === "hls") {
      log.warn(
        "[xt:player] .ts source served an HLS playlist - switching to hls.js:",
        redactUrl(url)
      )
      void loadHlsIntoVideo(video, url)
      return
    }
    if (pendingSrc !== url) return
    log.error("[xt:player] mpegts fatal error (artplayer):", detail)
    try { video.dispatchEvent(new Event("error")) } catch {}
  }

  const accentColor = getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim()
    || "oklch(0.78 0.15 330)"
  const art = new Artplayer({
    container,
    url: "",
    isLive: !!options.liveui,
    theme: accentColor,
    volume: 1,
    autoplay: false,
    autoSize: false,
    autoMini: false,
    setting: false,
    flip: false,
    pip: true,
    playbackRate: true,
    aspectRatio: false,
    fullscreen: true,
    fullscreenWeb: true,
    miniProgressBar: false,
    mutex: true,
    backdrop: false,
    playsInline: true,
    customType: {
      m3u8(video, url) {
        void loadHlsIntoVideo(video, url)
      },
      mpd(video, url) {
        loadDashIntoVideo(video, url, pendingDrm)
      },
      async ts(video, url) {
        if (activeHls) {
          try { activeHls.destroy() } catch {}
          activeHls = null
        }
        await destroyMpegts()
        if (pendingSrc !== url) return
        const attachPromise = attachMpegts(
          video,
          url,
          pendingIsLive,
          (detail) => {
            if (pendingSrc !== url) return
            activeMpegts = null
            codecState.errorDetail = detail
            void recoverFailedArtTs(video, url, detail)
          },
          (info) => {
            if (pendingSrc !== url) return
            if (info.videoCodec) codecState.videoCodec = info.videoCodec
            if (info.audioCodec) codecState.audioCodec = info.audioCodec
          },
          pendingDurationSeconds,
          pendingTimelineOffsetSeconds,
          () => pendingSrc === url,
          telemetry,
        )
        pendingMpegtsAttach = attachPromise
        const handle = await attachPromise
        if (pendingMpegtsAttach === attachPromise) pendingMpegtsAttach = null
        // Staleness first: a superseded attach must not put its own url back on
        // the element through the native fallback below.
        if (pendingSrc !== url) {
          try { handle?.destroy() } catch {}
          return
        }
        if (!handle) {
          const playbackUrl = wrapForDnsProxySync(url)
          noteMonoSourceChange(video, playbackUrl)
          setNativeSrc(video, playbackUrl)
          return
        }
        activeMpegts = handle
      },
    },
  })

  // Matches mountVideoJs's default (preload: options.preload ?? "auto"); art.video isn't
  // guaranteed to exist synchronously, so fall back to the ready hook the same way
  // installSubtitleControl does below.
  const applyPreload = () => {
    if (art.video) art.video.preload = (options.preload ?? "auto") as HTMLVideoElement["preload"]
  }
  if (art.isReady) applyPreload()
  else art.on("ready", applyPreload)

  const subtitleMemoryHooks = createSubtitleTrackMemoryHooks(() => trackMemory, () => subtitleManager)
  const subtitleManager = createSubtitleManager({
    registrar: createNativeTrackRegistrar(() => art.video ?? null),
    getCurrentTime: () => art.currentTime || 0,
    onTracksReady: (tracks, activeIndex) => {
      installSubtitleControl(tracks, activeIndex)
      subtitleMemoryHooks.onTracksReady(tracks, activeIndex)
    },
    onSelectionChanged: (track) => subtitleMemoryHooks.onSelectionChanged(track),
  })
  if (options.onOpenSubtitles) {
    const spec = subtitlesControlSpec()
    const openSubtitles = options.onOpenSubtitles
    const addDialogControl = () => {
      try {
        art.controls.add({
          name: spec.name,
          position: spec.position,
          index: spec.index,
          html: spec.icon.replace("<svg ", '<svg style="fill:none;width:22px;height:22px" '),
          tooltip: spec.label,
          click: () => openSubtitles(),
        })
      } catch (err) {
        log.warn("[xt:player] artplayer subtitles dialog control add failed:", err)
      }
    }
    if (art.isReady) addDialogControl()
    else art.on("ready", addDialogControl)
  }
  const audioControl = attachArtplayerAudioControl(art, t)
  const hlsSubtitleControl = attachArtplayerHlsSubtitleControl(art, t)

  art.on("destroy", () => {
    destroyArtEngines()
    subtitleManager.detach()
    audioControl.dispose()
    hlsSubtitleControl.dispose()
    try { art.controls.remove(subtitlesControlSpec().name) } catch {}
  })

  function removeSubtitleControl(): void {
    try { art.controls.remove("xtSubtitles") } catch {}
  }

  // Inline fill beats artplayer's svg fill rule; no tooltip since it would overlap the selector panel.
  const subtitleControlIcon = ICON_BADGE_CC.replace(
    "<svg ",
    '<svg style="fill:none;width:22px;height:22px" ',
  ).replace('aria-hidden="true"', `role="img" aria-label="${t("player.subtitles").replace(/"/g, "&quot;")}"`)

  function installSubtitleControl(
    tracks: { index: number; label: string; language: string }[],
    activeIndex = -1,
  ): void {
    removeSubtitleControl()
    if (!tracks.length) return
    const add = () => {
      try {
        art.controls.add({
          name: "xtSubtitles",
          position: "right",
          index: 5,
          html: subtitleControlIcon,
          selector: [
            { html: escapeHtml(t("player.subtitles.off")), default: activeIndex < 0, value: -1 },
            ...tracks.map((track) => ({
              html: escapeHtml(track.label),
              value: track.index,
              default: track.index === activeIndex,
            })),
          ],
          onSelect(item) {
            subtitleManager.select(typeof item.value === "number" ? item.value : -1)
            return item.html
          },
        })
      } catch (err) {
        log.warn("[xt:player] artplayer subtitle control add failed:", err)
      }
    }
    if (art.isReady) add()
    else art.on("ready", add)
  }

  function setSubtitleSource(
    sourceUrl: string | null,
    mimeType?: string | null,
    mkvSession?: import("@/scripts/lib/vod-proxy.js").MkvSubtitleSession | null,
  ): void {
    removeSubtitleControl()
    subtitleManager.setSource(sourceUrl, mimeType, mkvSession ?? null)
  }

  const handle: VjsLikeHandle = {
    src({ src, type, drm, isLive, durationSeconds, timelineOffsetSeconds, subtitles, audio, preferNativeHls, trackMemory: nextTrackMemory }) {
      pendingSrc = src
      pendingPreferNativeHls = !!preferNativeHls
      pendingDrm = drm ?? null
      pendingIsLive = isLive ?? true
      pendingDurationSeconds = durationSeconds
      pendingTimelineOffsetSeconds = timelineOffsetSeconds
      pendingAudioSource = audio ?? null
      trackMemory = nextTrackMemory ?? null
      subtitleMemoryHooks.resetForLoad()
      codecState.videoCodec = null
      codecState.audioCodec = null
      codecState.errorDetail = null
      destroyArtEngines()
      // artplayer's error reconnect re-applies this; never leave it stale.
      art.option.url = ""
      if (isDashSource(drm, src, type)) {
        setSubtitleSource(null)
        audioControl.setSource(null)
        hlsSubtitleControl.setSource(null)
        art.type = "mpd"
        art.url = src
        return
      }
      const hint = streamKindHint(src, type)
      // ts/native lack engine audio switching; MKV subs come from the tee, not the container.
      const usesCallerSuppliedTracks = hint === "ts" || hint === "native"
      pendingUsesCallerSuppliedTracks = usesCallerSuppliedTracks
      setSubtitleSource(
        usesCallerSuppliedTracks && subtitles ? subtitles.sourceUrl : null,
        type,
        usesCallerSuppliedTracks ? subtitles?.mkvSession ?? null : null,
      )
      audioControl.setSource(usesCallerSuppliedTracks ? pendingAudioSource : null)
      // Reset here; loadHlsIntoVideo re-populates it once hls.js attaches.
      hlsSubtitleControl.setSource(null)
      if (hint === "hls") {
        art.type = "m3u8"
        art.url = src
        return
      }
      if (hint === "ts") {
        art.type = tsSourcesServingHls.has(src) ? "m3u8" : "ts"
        art.url = src
        return
      }
      if (hint === "native") {
        art.type = ""
        // artplayer's default (non-customType) handling sets el.src directly.
        const playbackSrc = wrapForDnsProxySync(src)
        noteMonoSourceChange(art.video ?? null, playbackSrc)
        art.url = playbackSrc
        return
      }
      // Unknown - wait for the probe before loading anything so we don't
      // briefly hand a TS body to hls.js and trip MediaSource errors.
      art.url = ""
      probeContainer(src)
        .then((kind) => {
          if (pendingSrc !== src) return
          pendingUsesCallerSuppliedTracks = kind === "ts" || kind === "native"
          art.type = kind === "dash" ? "mpd" : kind === "ts" ? "ts" : kind === "native" ? "" : "m3u8"
          if (kind === "native") {
            const playbackSrc = wrapForDnsProxySync(src)
            noteMonoSourceChange(art.video ?? null, playbackSrc)
            art.url = playbackSrc
          } else {
            art.url = src
          }
          if (kind === "ts" || kind === "native") audioControl.setSource(pendingAudioSource)
          if ((kind === "ts" || kind === "native") && subtitles) {
            setSubtitleSource(subtitles.sourceUrl, type, subtitles?.mkvSession ?? null)
          }
        })
        .catch(() => {
          if (pendingSrc !== src) return
          art.type = "m3u8"
          art.url = src
        })
    },
    play() {
      return art.play()
    },
    pause() {
      art.pause()
    },
    paused() {
      return art.video?.paused ?? true
    },
    muted(value) {
      if (value === undefined) return art.muted
      art.muted = !!value
      return undefined
    },
    setAudioSource(source) {
      pendingAudioSource = source
      if (pendingUsesCallerSuppliedTracks) audioControl.setSource(source)
    },
    reset() {
      pendingSrc = null
      pendingAudioSource = null
      pendingUsesCallerSuppliedTracks = false
      destroyArtEngines()
      setSubtitleSource(null)
      audioControl.setSource(null)
      hlsSubtitleControl.setSource(null)
      art.option.url = ""
      art.url = ""
    },
    dispose() {
      pendingSrc = null
      pendingAudioSource = null
      pendingUsesCallerSuppliedTracks = false
      destroyArtEngines()
      telemetry.dispose()
      try { art.destroy(false) } catch {}
      // A remount reuses the caller's videoEl; restore it or the next mount has no parent to attach to.
      if (container.parentElement) container.parentElement.replaceChild(videoEl, container)
    },
    duration() {
      const dur = art.duration
      return Number.isFinite(dur) ? dur : 0
    },
    currentTime(value) {
      if (value === undefined) return art.currentTime || 0
      art.currentTime = value
      return value
    },
    on(event, fn) {
      art.video?.addEventListener(event, fn as EventListener)
    },
    off(event, fn) {
      art.video?.removeEventListener(event, fn as EventListener)
    },
    one(event, fn) {
      art.video?.addEventListener(event, fn as EventListener, { once: true })
    },
    el() {
      return container
    },
    error() {
      return art.video?.error ?? null
    },
    requestFullscreen() {
      art.fullscreen = true
    },
    isFullscreen() {
      try { return !!art.fullscreen } catch { return false }
    },
    exitFullscreen() {
      try { art.fullscreen = false } catch {}
    },
    codecInfo() {
      return { ...codecState }
    },
    getMediaElement() {
      return art.video ?? null
    },
    subtitleDelay(deltaSeconds) {
      return subtitleManager.nudgeDelay(deltaSeconds)
    },
    ...createExternalSubtitleApi(subtitleManager),
    engineStats() {
      return telemetry.snapshot()
    },
    onEngineEvent(listener) {
      return telemetry.subscribe(listener)
    },
  }
  return handle
}

const SHAKA_SUBTITLES_ELEMENT = "xt_subtitles"
const shakaSubtitlesCallbacks = new WeakMap<HTMLElement, () => void>()
let shakaSubtitlesRegistered = false

function registerShakaSubtitlesElement(shaka: any): void {
  if (shakaSubtitlesRegistered) return
  shakaSubtitlesRegistered = true
  class XtSubtitlesButton extends shaka.ui.Element {
    constructor(parent: HTMLElement, controls: any) {
      super(parent, controls)
      const spec = subtitlesControlSpec()
      const button = document.createElement("button")
      button.type = "button"
      button.className = "shaka-xt-subtitles-button shaka-tooltip flex items-center justify-center"
      button.setAttribute("aria-label", spec.label)
      button.title = spec.label
      button.innerHTML = spec.icon.replace("<svg ", '<svg class="size-6" ')
      parent.appendChild(button)
      this.eventManager.listen(button, "click", () => {
        shakaSubtitlesCallbacks.get(controls.getVideoContainer())?.()
      })
    }
  }
  shaka.ui.Controls.registerElement(SHAKA_SUBTITLES_ELEMENT, {
    create: (rootElement: HTMLElement, controls: any) => new XtSubtitlesButton(rootElement, controls),
  })
}

async function mountShaka(videoEl: HTMLVideoElement, options: MountOptions = {}): Promise<VjsLikeHandle> {
  const [shakaModule] = await Promise.all([
    import("shaka-player/dist/shaka-player.ui.js"),
    import("shaka-player/dist/controls.css"),
  ])
  const shaka = (shakaModule as any).default || shakaModule
  shaka.polyfill.installAll()
  if (!shaka.Player.isBrowserSupported()) {
    throw new Error("[xt:player] Shaka mount: browser unsupported (no MediaSource/EME)")
  }

  const parent = videoEl.parentElement
  if (!parent) {
    throw new Error("[xt:player] Shaka mount: videoEl has no parent")
  }
  const container = document.createElement("div")
  container.id = videoEl.id
  container.className = videoEl.className
  for (const attr of Array.from(videoEl.attributes)) {
    if (attr.name === "id" || attr.name === "class") continue
    container.setAttribute(attr.name, attr.value)
  }
  container.style.width = "100%"
  container.style.height = "100%"
  container.style.position = "relative"
  const video = document.createElement("video")
  video.playsInline = true
  video.autoplay = options.autoplay ?? false
  video.style.width = "100%"
  video.style.height = "100%"
  container.appendChild(video)
  parent.replaceChild(container, videoEl)

  let player: any
  let ui: any
  let controls: any
  try {
    player = new shaka.Player()
    await player.attach(video)
    if (options.onOpenSubtitles) {
      registerShakaSubtitlesElement(shaka)
      shakaSubtitlesCallbacks.set(container, options.onOpenSubtitles)
    }
    ui = new shaka.ui.Overlay(player, container, video)
    controls = ui.getControls()

    const accentColor = getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim()
      || "oklch(0.78 0.15 330)"
    ui.configure({
      seekBarColors: { played: accentColor },
      volumeBarColors: { level: accentColor },
    })
    if (options.onOpenSubtitles) {
      const panelElements: string[] = [...ui.getConfiguration().controlPanelElements]
      const fullscreenIndex = panelElements.indexOf("fullscreen")
      panelElements.splice(fullscreenIndex >= 0 ? fullscreenIndex : panelElements.length, 0, SHAKA_SUBTITLES_ELEMENT)
      ui.configure({ controlPanelElements: panelElements })
    }
  } catch (err) {
    try { ui?.destroy?.() } catch {}
    try { player?.destroy?.() } catch {}
    parent.replaceChild(videoEl, container)
    throw err
  }

  let activeMpegts: MpegtsHandle | null = null
  let pendingMpegtsAttach: Promise<MpegtsHandle | null> | null = null
  let pendingSrc: string | null = null
  let pendingDrm: DrmOptions | null = null
  let pendingIsLive = true
  let pendingDurationSeconds: number | undefined
  let pendingTimelineOffsetSeconds: number | undefined
  let trackMemory: TrackMemoryContext | null = null
  const codecState: PlaybackCodecInfo = { videoCodec: null, audioCodec: null, errorDetail: null }
  // The raw-TS fallback keeps `player` attached-but-unloaded; mpegts, when active, is the real engine.
  function resolveEngine(): ResolvedEngine | null {
    const mpegtsPlayer = activeMpegts?.getPlayer()
    if (mpegtsPlayer) return { kind: "mpegts", instance: mpegtsPlayer }
    return { kind: "shaka", instance: player }
  }
  const telemetry = createPlaybackTelemetry({
    resolveEngine,
    getMediaElement: () => video,
  })
  const subtitleMemoryHooks = createSubtitleTrackMemoryHooks(() => trackMemory, () => subtitleManager)
  const subtitleManager = createSubtitleManager({
    registrar: createNativeTrackRegistrar(() => video),
    getCurrentTime: () => video.currentTime || 0,
    onTracksReady: (tracks, activeIndex) => subtitleMemoryHooks.onTracksReady(tracks, activeIndex),
    onSelectionChanged: (track) => subtitleMemoryHooks.onSelectionChanged(track),
  })

  function destroyMpegts(): Promise<void> {
    if (activeMpegts) {
      try { activeMpegts.destroy() } catch {}
      activeMpegts = null
    }
    if (pendingMpegtsAttach) {
      const stale = pendingMpegtsAttach
      pendingMpegtsAttach = null
      return stale.then((handle) => { try { handle?.destroy() } catch {} }, () => {})
    }
    return Promise.resolve()
  }

  function fail(src: string, detail: string) {
    if (pendingSrc !== src) return
    codecState.errorDetail = detail
    telemetry.emit("engine-error", detail)
    try { video.dispatchEvent(new Event("error")) } catch {}
  }

  player.addEventListener("error", (event: any) => {
    if (!pendingSrc) return
    fail(pendingSrc, describeShakaError(event?.detail))
  })
  player.addEventListener("adaptation", () => emitShakaVariant(player, () => !!pendingSrc, telemetry))
  player.addEventListener("variantchanged", () => emitShakaVariant(player, () => !!pendingSrc, telemetry))

  // Every src() path loads async, so a caller's play() lands before media attaches. It cannot be
  // conditioned on that play() rejecting: when the element still holds the previous source and is
  // ready, the media element load algorithm *resolves* the pending play promise and then sets
  // paused, so the caller gets a success it never got playback for. Record the intent on every
  // play() call instead and replay it once a load completes.
  let pendingPlayIntent = false

  function consumePlayIntent() {
    if (!pendingPlayIntent) return
    pendingPlayIntent = false
    const attempt = video.play()
    // A load landing between the intent and this replay aborts it - keep the intent armed so the
    // next completed load retries instead of leaving the player paused.
    if (attempt && typeof attempt.catch === "function") {
      attempt.catch(() => { pendingPlayIntent = true })
    }
  }

  async function loadIntoShaka(src: string, drm: DrmOptions | null | undefined, mimeTypeHint?: string) {
    destroyMpegts()
    const { url: cleanUrl, authorization } = splitUrlAuth(src)
    const clearKeys = isClearKeyScheme(drm?.drmScheme) ? parseClearKeys(drm?.licenseKey) : null
    if (clearKeys) {
      const supported = await clearKeyAvailable()
      if (pendingSrc !== src) return
      if (!supported) {
        fail(src, "shaka:drm ClearKey (EME org.w3.clearkey) unsupported in this WebView")
        return
      }
    }
    try {
      await player.attach(video)
      if (pendingSrc !== src) return
      setNativeControls(false)
      setShakaSeekBar(true)
      player.getNetworkingEngine()?.clearAllRequestFilters()
      const playbackUrl = wrapForDnsProxySync(cleanUrl)
      configureShakaDrmAndAuth(player, clearKeys, authorization, cleanUrl)
      // Shaka can fall back to src= for non-MSE-able content, setting el.src directly.
      noteMonoSourceChange(video, playbackUrl)
      await player.load(playbackUrl, null, mimeTypeHint || undefined)
      if (pendingSrc !== src) return
      consumePlayIntent()
      const track = player.getVariantTracks?.().find((variant: any) => variant.active)
      if (track?.videoCodec) codecState.videoCodec = String(track.videoCodec)
      if (track?.audioCodec) codecState.audioCodec = String(track.audioCodec)
    } catch (err: any) {
      if (pendingSrc !== src) return
      fail(src, describeShakaError(err))
    }
  }

  // A .ts URL that fails may actually be serving an HLS playlist - confirm and switch to shaka.
  async function recoverFailedTs(src: string, detail: string) {
    const outcome = await resolveTsRecovery(src, () => pendingSrc === src)
    if (outcome === "hls") {
      log.warn(
        "[xt:player] .ts source served an HLS playlist - switching to shaka:",
        redactUrl(src)
      )
      telemetry.emit("engine-switch", "mpegts -> shaka")
      void loadIntoShaka(src, pendingDrm, "application/x-mpegURL")
      return
    }
    if (pendingSrc !== src) return
    fail(src, detail)
  }

  async function loadTs(src: string) {
    const mpegtsDrained = destroyMpegts()
    // isSwitchingContent=true: shaka.ui exits fullscreen/PiP on any other unload
    try { await player.detach(false, true) } catch {}
    if (pendingSrc !== src) return
    await mpegtsDrained
    if (pendingSrc !== src) return
    const attachPromise = attachMpegts(
      video,
      src,
      pendingIsLive,
      (detail) => {
        if (pendingSrc !== src) return
        activeMpegts = null
        codecState.errorDetail = detail
        void recoverFailedTs(src, detail)
      },
      (info) => {
        if (pendingSrc !== src) return
        if (info.videoCodec) codecState.videoCodec = info.videoCodec
        if (info.audioCodec) codecState.audioCodec = info.audioCodec
      },
      pendingDurationSeconds,
      pendingTimelineOffsetSeconds,
      () => pendingSrc === src,
      telemetry,
    )
    pendingMpegtsAttach = attachPromise
    const mpegtsHandle = await attachPromise
    if (pendingMpegtsAttach === attachPromise) pendingMpegtsAttach = null
    // Staleness first: a superseded attach must not put its own url back on
    // the player through the shaka fallback below.
    if (pendingSrc !== src) {
      try { mpegtsHandle?.destroy() } catch {}
      return
    }
    if (!mpegtsHandle) {
      void loadIntoShaka(src, pendingDrm, "application/x-mpegURL")
      return
    }
    activeMpegts = mpegtsHandle
    // Shaka's seek bar reads its own (unloaded) player during raw TS, so finite mounts use native controls instead.
    setNativeControls(!pendingIsLive)
    setShakaSeekBar(false)
    consumePlayIntent()
  }

  function setNativeControls(useNative: boolean) {
    try { controls?.setEnabledShakaControls?.(!useNative) } catch {}
    try { video.controls = useNative } catch {}
  }

  function setShakaSeekBar(enabled: boolean) {
    try { ui.configure({ addSeekBar: enabled }) } catch {}
  }

  const handle: VjsLikeHandle = {
    src({ src, type, drm, isLive, durationSeconds, timelineOffsetSeconds, subtitles, trackMemory: nextTrackMemory }) {
      pendingSrc = src
      pendingDrm = drm ?? null
      pendingIsLive = isLive ?? true
      pendingDurationSeconds = durationSeconds
      pendingTimelineOffsetSeconds = timelineOffsetSeconds
      trackMemory = nextTrackMemory ?? null
      subtitleMemoryHooks.resetForLoad()
      codecState.videoCodec = null
      codecState.audioCodec = null
      codecState.errorDetail = null
      if (isDashSource(drm, src, type)) {
        subtitleManager.setSource(null)
        void loadIntoShaka(src, drm, "application/dash+xml")
        return
      }
      const hint = streamKindHint(src, type)
      subtitleManager.setSource(
        hint === "native" && subtitles ? subtitles.sourceUrl : null,
        type,
        hint === "native" ? subtitles?.mkvSession ?? null : null,
      )
      // Shaka can't demux raw MPEG-TS; route it through mpegts.js instead.
      if (hint === "ts") {
        if (tsSourcesServingHls.has(src)) void loadIntoShaka(src, drm, "application/x-mpegURL")
        else void loadTs(src)
        return
      }
      if (hint === "hls") {
        void loadIntoShaka(src, drm, "application/x-mpegURL")
        return
      }
      if (hint === "native") {
        void loadIntoShaka(src, drm, type || undefined)
        return
      }
      destroyMpegts()
      probeContainer(src)
        .then((kind) => {
          if (pendingSrc !== src) return
          if (kind === "ts") void loadTs(src)
          else if (kind === "dash") void loadIntoShaka(src, drm, "application/dash+xml")
          else if (kind === "native") {
            void loadIntoShaka(src, drm, type || undefined)
            if (subtitles) subtitleManager.setSource(subtitles.sourceUrl, type, subtitles?.mkvSession ?? null)
          } else void loadIntoShaka(src, drm, "application/x-mpegURL")
        })
        .catch(() => {
          if (pendingSrc !== src) return
          void loadIntoShaka(src, drm, "application/x-mpegURL")
        })
    },
    play() {
      pendingPlayIntent = true
      return video.play()
    },
    pause() {
      pendingPlayIntent = false
      video.pause()
    },
    paused() {
      return video.paused ?? true
    },
    muted(value) {
      if (value === undefined) return video.muted
      video.muted = !!value
      return undefined
    },
    reset() {
      pendingSrc = null
      // A load that never completed leaves its intent armed; a teardown discards it.
      pendingPlayIntent = false
      destroyMpegts()
      subtitleManager.detach()
      // isSwitchingContent=true keeps shaka.ui from exiting fullscreen on remounts
      void player.unload(true, false, true).catch(() => {})
    },
    dispose() {
      pendingSrc = null
      destroyMpegts()
      subtitleManager.detach()
      telemetry.dispose()
      const restoreOriginalVideoElement = () => {
        if (container.parentElement) container.parentElement.replaceChild(videoEl, container)
      }
      // Awaitable: a live<->catchup remount must not race the DOM restore.
      return ui.destroy().then(restoreOriginalVideoElement, restoreOriginalVideoElement)
    },
    duration() {
      return Number.isFinite(video.duration) ? video.duration : 0
    },
    currentTime(value) {
      if (value === undefined) return video.currentTime || 0
      video.currentTime = value
      return value
    },
    on(event, fn) {
      video.addEventListener(event, fn as EventListener)
    },
    off(event, fn) {
      video.removeEventListener(event, fn as EventListener)
    },
    one(event, fn) {
      video.addEventListener(event, fn as EventListener, { once: true })
    },
    el() {
      return container
    },
    error() {
      return video.error ?? null
    },
    requestFullscreen() {
      try {
        if (!controls?.isFullScreenEnabled?.()) return controls?.toggleFullScreen?.()
      } catch {}
    },
    isFullscreen() {
      try { return !!controls?.isFullScreenEnabled?.() } catch { return false }
    },
    exitFullscreen() {
      try {
        if (controls?.isFullScreenEnabled?.()) {
          void controls.toggleFullScreen?.()
          return
        }
      } catch {}
      try { void document.exitFullscreen?.() } catch {}
    },
    codecInfo() {
      return { ...codecState }
    },
    getMediaElement() {
      return video
    },
    subtitleDelay(deltaSeconds) {
      return subtitleManager.nudgeDelay(deltaSeconds)
    },
    ...createExternalSubtitleApi(subtitleManager),
    engineStats() {
      return telemetry.snapshot()
    },
    onEngineEvent(listener) {
      return telemetry.subscribe(listener)
    },
  }
  return handle
}

// Runs the mono-graph disposer on player teardown so its nodes disconnect.
function wireMonoAudioDisposal(handle: VjsLikeHandle): void {
  const disposeMonoAudio = bindMonoAudio(handle)
  const originalDispose = handle.dispose?.bind(handle)
  handle.dispose = () => {
    disposeMonoAudio()
    return originalDispose?.()
  }
}

function wireMonoAudioDisposalMpv(handle: VjsLikeHandle): void {
  const disposeMonoAudio = bindMonoAudioMpv(handle)
  const originalDispose = handle.dispose?.bind(handle)
  handle.dispose = () => {
    disposeMonoAudio()
    return originalDispose?.()
  }
}

function dispatchPlayerFallback(requested: PlayerBackend, used: PlayerBackend): void {
  log.debug("[xt:player] backend fallback", `requested=${requested} used=${used}`)
  try {
    document.dispatchEvent(new CustomEvent("xt:player-fallback", { detail: { requested, used } }))
  } catch {}
}

/** Pure backend-availability decision, unit-testable without the platform probes it's normally fed. */
export function resolveBackendFrom(
  backend: PlayerBackend,
  context: { isAndroid: boolean; isMacOS: boolean; mpvAvailable: boolean; externalAvailable: boolean },
): PlayerBackend {
  if (backend === "artplayer" && context.isAndroid) return "videojs"
  if (backend === "mpv-embedded" && !context.mpvAvailable) return "artplayer"
  if (backend === "iina" && !context.isMacOS) return "artplayer"
  if ((backend === "mpv" || backend === "vlc" || backend === "iina") && !context.externalAvailable) return "artplayer"
  return backend
}

/** The backend mountPlayer will actually mount, after platform-availability fallbacks. */
export async function resolveEffectiveBackend(
  backend: PlayerBackend = getPlayerBackend() as PlayerBackend,
): Promise<PlayerBackend> {
  let mpvAvailable = false
  if (backend === "mpv-embedded") {
    const { mpvEmbeddedAvailable } = await import("@/scripts/lib/mpv-embedded.ts")
    mpvAvailable = await mpvEmbeddedAvailable()
  }
  return resolveBackendFrom(backend, { isAndroid, isMacOS, mpvAvailable, externalAvailable: externalPlayersAvailable })
}

// ---------------------------------------------------------------------------
// Mount entry point
// ---------------------------------------------------------------------------
function wireSubtitleScaleObserver(handle: VjsLikeHandle, fallbackVideo: HTMLVideoElement): void {
  const stopObserving = observeSubtitleScale(handle.getMediaElement?.() ?? fallbackVideo, getSubtitleScale)
  const originalDispose = handle.dispose?.bind(handle)
  handle.dispose = () => {
    stopObserving()
    return originalDispose?.()
  }
}

export async function mountPlayer(
  videoEl: HTMLVideoElement,
  backend: PlayerBackend = getPlayerBackend(),
  options: MountOptions = {},
): Promise<Mounted> {
  await ensurePlaybackDnsReady()
  const requestedBackend = backend
  backend = await resolveEffectiveBackend(backend)
  if (backend !== requestedBackend) {
    log.warn(`[xt:player] backend "${requestedBackend}" unavailable; falling back to "${backend}"`)
    dispatchPlayerFallback(requestedBackend, backend)
  }
  if (backend === "mpv-embedded") {
    const { createMpvEmbeddedHandle } = await import("@/scripts/lib/mpv-embedded.ts")
    const container = videoEl.parentElement ?? videoEl
    const handle = await createMpvEmbeddedHandle(container, {
      userAgent: options.userAgent || getUserAgent() || DEFAULT_BROWSER_UA,
      referer: options.referer ?? null,
      networkTimeoutSeconds: getNetworkTimeoutSeconds(),
      videoElement: videoEl,
      controls: options.mpvControls,
      onSubtitleSearch: options.onSubtitleSearch,
    })
    if (handle) {
      wireMonoAudioDisposalMpv(handle)
      return { kind: "embedded", backend: "mpv-embedded", handle }
    }
    log.warn(`[xt:player] embedded mpv requested but unavailable; falling back to artplayer`)
    dispatchPlayerFallback(backend, "artplayer")
    return mountPlayer(videoEl, "artplayer", options)
  }
  if (backend === "mpv" || backend === "vlc" || backend === "iina") {
    return {
      kind: "external",
      backend,
      launcher: getExternalLauncher(backend),
    }
  }
  if (backend === "videojs") {
    const handle = await mountVideoJs(videoEl, options)
    wireMonoAudioDisposal(handle)
    wireSubtitleScaleObserver(handle, videoEl)
    return {
      kind: "embedded",
      backend: "videojs",
      handle,
    }
  }
  if (backend === "shaka") {
    const handle = await mountShaka(videoEl, options)
    wireMonoAudioDisposal(handle)
    wireSubtitleScaleObserver(handle, videoEl)
    return {
      kind: "embedded",
      backend: "shaka",
      handle,
    }
  }
  // artplayer (default)
  const handle = await mountArtPlayer(videoEl, options)
  wireMonoAudioDisposal(handle)
  wireSubtitleScaleObserver(handle, videoEl)
  return {
    kind: "embedded",
    backend: "artplayer",
    handle,
  }
}

/** Asks a running external player to let go of the stream without closing it; only mpv can, so VLC resolves false. */
export async function stopExternalPlayback(kind: string): Promise<boolean> {
  try {
    const { invoke } = await import("@tauri-apps/api/core")
    return (await invoke("stop_external_player", { kind })) === true
  } catch (err) {
    log.warn("[xt:player] stop_external_player failed:", err)
    return false
  }
}

export function isExternalBackend(backend: PlayerBackend): boolean {
  return EXTERNAL_PLAYER_BACKENDS.includes(backend as ExternalPlayerKind)
}

/** True when the current backend could still hand off to embedded mpv (not already mpv, not an external launcher). */
export function canSwapToMpvEmbedded(
  backend: PlayerBackend | string | null | undefined,
  mpvAvailable: boolean
): boolean {
  return mpvAvailable && !isNativeVideoBackend(backend) && !isExternalBackend(backend as PlayerBackend)
}

/** hevc/codec/audio verdicts are exactly what mpv's native decoder answers that MSE can't. */
export function shouldOfferMpvEmbeddedFix(
  failureKind: StartFailureKind | string | null | undefined,
  backend: PlayerBackend | string | null | undefined,
  mpvAvailable: boolean
): boolean {
  if (failureKind !== "hevc" && failureKind !== "codec" && failureKind !== "audio") return false
  return canSwapToMpvEmbedded(backend, mpvAvailable)
}

export interface PlayWhenReadyOptions {
  isStale?(): boolean
  onReject?(err: any): void
  onRetryReject?(err: any): void
}

/** Start playback, re-arming on `canplay` when the source load or a lost user gesture rejects play(). */
export function playWhenReady(handle: VjsLikeHandle, options: PlayWhenReadyOptions = {}): void {
  let result: Promise<unknown> | void
  try {
    result = handle.play?.()
  } catch (err: any) {
    options.onReject?.(err)
    return
  }
  if (!result || typeof (result as Promise<unknown>).catch !== "function") return
  void (result as Promise<unknown>).catch((err: any) => {
    options.onReject?.(err)
    const mediaEl = handle.getMediaElement?.()
    if (!mediaEl) return
    const resume = () => {
      mediaEl.removeEventListener("canplay", resume)
      if (options.isStale?.()) return
      try {
        void handle.play?.()?.catch?.((retryErr: any) => options.onRetryReject?.(retryErr))
      } catch (retryErr: any) {
        options.onRetryReject?.(retryErr)
      }
    }
    mediaEl.addEventListener("canplay", resume)
    setTimeout(() => mediaEl.removeEventListener("canplay", resume), PLAY_REARM_TIMEOUT_MS)
  })
}
