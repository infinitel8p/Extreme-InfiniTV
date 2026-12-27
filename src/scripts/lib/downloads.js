import { log } from "@/scripts/lib/log.js"
import { providerFetch } from "@/scripts/lib/provider-fetch.js"
import {
  getDownloadDir,
  setDownloadDir,
  getDownloadConcurrency,
  getWriteNfoEnabled,
} from "@/scripts/lib/app-settings.js"
import {
  getMaxConnectionsSync,
  getActivePlaylistIdSync,
} from "@/scripts/lib/account-info.js"
import { safeHttpUrl, getActiveDnsOverrideAsync, getPlaylistDnsOverride } from "@/scripts/lib/creds.js"
import * as AFs from "@/scripts/lib/android-fs.js"
import { notify } from "@/scripts/lib/notify"
import { t } from "@/scripts/lib/i18n.js"
import { sanitizeFilename } from "@/scripts/lib/format.ts"
import { buildNfo } from "@/scripts/lib/nfo.ts"
import { recoveryFileValid, recoveryFileKey, recoveryTitle, uniqueRecoveryMatch } from "@/scripts/lib/media-recovery"
import { artworkKinds, buildArtworkIndex, downloadPosterUrl, resolveRecoveredArtwork } from "@/scripts/lib/recovery-artwork"
import {
  nativeDownloadBridge,
  isNativeDownloadActive as bridgeIsNativeDownloadActive,
  buildNativeHeaders,
  nativeStart,
  nativePause,
  nativeResume,
  nativeRemove,
  nativeSetMaxConcurrent,
  nativeSnapshot,
  nativeClearAll,
} from "@/scripts/lib/android-download-bridge.js"

export { sanitizeFilename }

const isTauri =
  typeof window !== "undefined" &&
  (!!window.__TAURI_INTERNALS__ || !!window.__TAURI__)

const STORAGE_KEY = "xt_downloads"
const EVT_PROGRESS = "xt:download-progress"
const EVT_LIST = "xt:downloads-changed"

const STALL_WINDOW_MS = 30_000
const STALL_CHECK_MS = 5_000

function maxConcurrent() {
  const user = getDownloadConcurrency()
  const cap = getMaxConnectionsSync(getActivePlaylistIdSync())
  if (cap > 0 && cap < user) return cap
  return user
}

/** @type {string[]} ids waiting for an active slot */
const queuedIds = []

function downloadPlaylistId(item) {
  return item?.source?.playlistId ?? getActivePlaylistIdSync()
}

function canStartFor(item) {
  if (activeAborts.size >= getDownloadConcurrency()) return false
  const playlistId = downloadPlaylistId(item)
  const cap = getMaxConnectionsSync(playlistId)
  if (!(cap > 0)) return true
  let running = 0
  for (const runningId of activeAborts.keys()) {
    if (downloadPlaylistId(getItem(runningId)) === playlistId) running++
  }
  return running < cap
}

function readState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch (e) {
    log.warn(
      "[xt:download] state parse failed - download queue dropped:",
      e
    )
    return []
  }
}

function writeState(list, deferEvent = false) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch (e) {
    log.warn(
      "[xt:download] state persist failed - changes not saved:",
      e
    )
  }
  if (deferEvent) queueMicrotask(() => document.dispatchEvent(new CustomEvent(EVT_LIST, { detail: readState() })))
  else document.dispatchEvent(new CustomEvent(EVT_LIST, { detail: list }))
}

function uuid() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID()
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return `${Date.now()}-no-crypto`
}

export function listDownloads() {
  return readState()
}

/** Bind a recovered file to a catalog entry only when the filename matches uniquely. */
export function findDownloadForCatalog(catalog) {
  if (!catalog?.url || !catalog?.source || !catalog.title) return null
  const list = readState()
  const existing = list.find((item) => item.url === catalog.url ||
    (catalog.source.playlistId && catalog.source.id != null &&
      item.source?.playlistId === catalog.source.playlistId &&
      item.source?.kind === catalog.source.kind && String(item.source?.id) === String(catalog.source.id)))
  if (existing) return existing
  if (!AFs.isAndroidFsActive()) return null
  const recovered = uniqueRecoveryMatch(list, catalog)
  if (!recovered) return null
  const matched = { ...recovered, url: catalog.url, title: catalog.title, source: catalog.source }
  writeState(list.map((item) => item.id === recovered.id ? matched : item), true)
  return matched
}

export function isDownloadable() {
  return isTauri
}

/** True on Android when the native foreground-service download bridge is present. */
export function isNativeDownloadActive() {
  return bridgeIsNativeDownloadActive()
}

/** Wipes every native download record. No-op when the bridge is absent. */
export function clearNativeDownloads() {
  nativeClearAll()
}

async function findCompletedDownloadPath(remoteUrl) {
  if (!isTauri || !remoteUrl) return null
  const item = readState().find(
    (d) => d.url === remoteUrl && d.status === "done" && d.path
  )
  if (!item) return null

  if (AFs.isAndroidUri(item.path)) {
    if (!(await AFs.fileExists(item.path))) {
      log.warn(
        "[xt:download] local file missing, falling back to stream:",
        item.path
      )
      return null
    }
    return item.path
  }

  try {
    const fs = await import("@tauri-apps/plugin-fs")
    if (typeof fs.exists === "function" && !(await fs.exists(item.path))) {
      log.warn(
        "[xt:download] local file missing, falling back to stream:",
        item.path
      )
      return null
    }
  } catch (e) {
    log.error("[xt:download] exists() failed for", item.path, e)
    return null
  }
  return item.path
}

export async function getLocalPlayableSrc(remoteUrl) {
  const path = await findCompletedDownloadPath(remoteUrl)
  if (!path) return null

  if (AFs.isAndroidUri(path)) {
    try {
      return await AFs.convertSrc(path)
    } catch (e) {
      log.error("[xt:download] android convertSrc failed:", e)
      return null
    }
  }

  try {
    const { convertFileSrc } = await import("@tauri-apps/api/core")
    return convertFileSrc(path)
  } catch (e) {
    log.error("[xt:download] convertFileSrc failed:", e)
    return null
  }
}

/** Raw download path for external players; null on Android. */
export async function getLocalDownloadPath(remoteUrl) {
  if (AFs.isAndroidFsActive()) return null
  return findCompletedDownloadPath(remoteUrl)
}

/**
 * Android-only: raw content:// URI string for a completed local download,
 * for callers that hand it directly to a native player (Media3 accepts
 * content:// URIs, unlike the http-only override MainActivity applies).
 */
export async function getAndroidLocalUri(remoteUrl) {
  if (!AFs.isAndroidFsActive()) return null
  const path = await findCompletedDownloadPath(remoteUrl)
  if (!path || !AFs.isAndroidUri(path)) return null
  return nativeUriString(path) || null
}

/**
 * Android-only: if the remote URL has a completed local download, hand the
 * file off to the system "Open with..." chooser via Intent.ACTION_VIEW.
 * In-WebView local playback isn't viable on Android (tauri#12019, custom
 * URL protocols not intercepted by the system WebView), so the conventional
 * hybrid-app pattern is to defer to a real player like VLC / MX Player /
 * the system gallery. Returns true if the chooser was launched (caller
 * should bail out of starting in-app playback), false otherwise.
 */
export async function tryAndroidIntentPlayback(remoteUrl) {
  if (!isTauri || !remoteUrl) return false
  if (!AFs.isAndroidFsActive()) return false
  const item = readState().find(
    (d) => d.url === remoteUrl && d.status === "done" && d.path
  )
  if (!item || !AFs.isAndroidUri(item.path)) return false
  log.log("[xt:download] handing off to system video app:", item.path)
  return await AFs.viewFileExternally(item.path)
}

export function inferExt(url, fallback = "mp4") {
  try {
    const u = new URL(url)
    const m = u.pathname.match(/\.([a-z0-9]{2,5})$/i)
    if (m) return m[1].toLowerCase()
  } catch {}
  return fallback
}

const activeAborts = new Map()

/**
 * Per-id retry counter for transient OS-level file-lock errors (Windows
 * ERROR_SHARING_VIOLATION = error 32). Cleared on successful completion or
 * after the retry budget is exhausted.
 * @type {Map<string, number>}
 */
const lockRetryCount = new Map()

function isFileLockError(msg) {
  if (!msg) return false
  return /os error 32|sharing violation|verwendet wird|being used by another/i.test(
    msg
  )
}

async function pickDir() {
  const saved = getDownloadDir()
  if (saved) return saved
  try {
    const { open } = await import("@tauri-apps/plugin-dialog")
    const picked = await open({ directory: true, title: "Choose download folder" })
    if (!picked || typeof picked !== "string") return null
    setDownloadDir(picked)
    return picked
  } catch (e) {
    log.error("[xt:download] folder picker failed:", e)
    throw e
  }
}

async function ensureDir(path) {
  try {
    const { mkdir, exists } = await import("@tauri-apps/plugin-fs")
    if (await exists(path)) return
    await mkdir(path, { recursive: true })
  } catch (e) {
    log.error("[xt:download] ensureDir failed for", path, e)
    throw e
  }
}

const META_DIR = ".xtream-meta"

function pathParts(fullPath) {
  const sep = /\\/.test(fullPath) ? "\\" : "/"
  const idx = Math.max(fullPath.lastIndexOf("/"), fullPath.lastIndexOf("\\"))
  if (idx < 0) return { dir: "", name: fullPath, sep }
  return { dir: fullPath.slice(0, idx), name: fullPath.slice(idx + 1), sep }
}

function metaSidecarPath(mediaPath) {
  const { dir, name, sep } = pathParts(mediaPath)
  const stem = name.replace(/\.[^.]+$/, "")
  return dir
    ? `${dir}${sep}${META_DIR}${sep}${stem}.json`
    : `${META_DIR}${sep}${stem}.json`
}

// Kodi only finds sidecars next to the media file, not inside .xtream-meta
function nfoSidecarPath(mediaPath) {
  const { dir, name, sep } = pathParts(mediaPath)
  const stem = name.replace(/\.[^.]+$/, "")
  return dir ? `${dir}${sep}${stem}.nfo` : `${stem}.nfo`
}

/**
 * Write `<dir>/.xtream-meta/<basename>.json` next to a finished download so a
 * fresh install can rediscover it via scanDownloadsFolder(). Stashed in a
 * dotfolder so the user's library isn't littered with `.xtmeta.json` files.
 */
async function writeMetaSidecar(item) {
  if (!isTauri) return
  if (!item?.path || AFs.isAndroidUri(item.path)) return
  try {
    const fs = await import("@tauri-apps/plugin-fs")
    const { dir, sep } = pathParts(item.path)
    if (dir) {
      const metaDir = `${dir}${sep}${META_DIR}`
      try {
        if (typeof fs.exists === "function" && !(await fs.exists(metaDir))) {
          await fs.mkdir(metaDir, { recursive: true })
        }
      } catch {}
    }
    const meta = {
      schema: 1,
      mediaFile: pathParts(item.path).name,
      title: item.title || "",
      url: item.url || "",
      bytesTotal: item.bytesTotal || 0,
      downloadedAt: Date.now(),
      source: item.source || null,
    }
    await fs.writeTextFile(metaSidecarPath(item.path), JSON.stringify(meta, null, 2))
  } catch (error) {
    log.warn("[xt:download] sidecar write failed:", error)
  }
}

async function writeNfoSidecar(item) {
  if (!isTauri) return
  if (!item?.path || AFs.isAndroidUri(item.path)) return
  if (!item?.nfo || !getWriteNfoEnabled()) return
  try {
    const fs = await import("@tauri-apps/plugin-fs")
    await fs.writeTextFile(nfoSidecarPath(item.path), buildNfo(item.nfo))
  } catch (error) {
    log.warn("[xt:download] nfo write failed:", error)
  }
}

function notifyDownloadComplete(item) {
  if (!item) return
  const title = item.title || ""
  notify({
    title: t("downloads.notify.complete.title") || "Download complete",
    body: title
      ? (t("downloads.notify.complete.body", { title }) || `${title} finished downloading.`)
      : (t("downloads.notify.complete.bodyGeneric") || "Your download finished."),
  }).catch(() => {})
}

async function removeMetaSidecar(path) {
  if (!isTauri || !path || AFs.isAndroidUri(path)) return
  try {
    const fs = await import("@tauri-apps/plugin-fs")
    const sidecarPath = metaSidecarPath(path)
    if (typeof fs.exists === "function" && (await fs.exists(sidecarPath))) {
      await fs.remove(sidecarPath)
    }
  } catch {}
}

async function removeNfoSidecar(path) {
  if (!isTauri || !path || AFs.isAndroidUri(path)) return
  try {
    const fs = await import("@tauri-apps/plugin-fs")
    const sidecarPath = nfoSidecarPath(path)
    if (typeof fs.exists === "function" && (await fs.exists(sidecarPath))) {
      await fs.remove(sidecarPath)
    }
  } catch {}
}

async function statSize(path) {
  if (AFs.isAndroidUri(path)) {
    return await AFs.getByteLength(path)
  }
  const fs = await import("@tauri-apps/plugin-fs")
  let exists = false
  try {
    exists = await fs.exists(path)
  } catch {
    return 0
  }
  if (!exists) return 0
  if (typeof fs.stat === "function") {
    const s = await fs.stat(path)
    return Number(s?.size || 0)
  }
  if (typeof fs.readFile === "function") {
    const buf = await fs.readFile(path)
    return buf?.byteLength || buf?.length || 0
  }
  return 0
}

function joinPath(dir, name) {
  const sep = /\\/.test(dir) ? "\\" : "/"
  return dir.replace(/[\\/]$/, "") + sep + name
}

function updateItem(id, patch) {
  const list = readState()
  const idx = list.findIndex((item) => item.id === id)
  if (idx < 0) return
  list[idx] = { ...list[idx], ...patch }
  writeState(list)
  document.dispatchEvent(
    new CustomEvent(EVT_PROGRESS, { detail: list[idx] })
  )
}

function getItem(id) {
  return readState().find((item) => item.id === id) || null
}

// item.path is either a raw "content://..." string or a JSON-stringified
// { uri } object (see android-fs.js serializeUri/deserializeUri); native
// only understands the plain content:// string.
function nativeUriString(path) {
  const deserialized = AFs.deserializeUri(path)
  if (!deserialized) return typeof path === "string" ? path : ""
  return typeof deserialized === "string" ? deserialized : deserialized.uri || ""
}

async function buildNativeStartPayload(item) {
  const { url, headers } = buildNativeHeaders(item.url)
  const dnsOverride = item.source?.playlistId
    ? await getPlaylistDnsOverride(item.source.playlistId)
    : await getActiveDnsOverrideAsync()
  return {
    id: item.id,
    url,
    uri: nativeUriString(item.path),
    title: item.title || "",
    headers,
    dns: dnsOverride?.raw || "",
    mediaStore: !!item.mediaStore,
    maxConcurrent: maxConcurrent(),
  }
}

async function startNativeDownload(item) {
  try {
    const payload = await buildNativeStartPayload(item)
    if (!nativeStart(payload)) {
      updateItem(item.id, {
        status: "error",
        error: "Couldn't start the download service.",
      })
    }
  } catch (e) {
    log.error("[xt:download] native start failed:", e)
    updateItem(item.id, {
      status: "error",
      error: "Couldn't start the download service.",
    })
  }
}

// Registered at module load (downloads.js is imported by Sidebar on every
// page, so it stays live across navigations). Native dispatches this on
// every status change and throttles "downloading" progress to 500ms/id.
if (typeof document !== "undefined") {
  document.addEventListener("xt:android-download", async (event) => {
    const record = event?.detail
    if (!record?.id) return
    const item = getItem(record.id)
    if (!item) return

    const patch = {}
    if (record.status !== undefined && record.status !== item.status) {
      patch.status = record.status
    }
    if (record.bytesDone !== undefined && record.bytesDone !== item.bytesDone) {
      patch.bytesDone = record.bytesDone
    }
    if (record.bytesTotal !== undefined && record.bytesTotal !== item.bytesTotal) {
      patch.bytesTotal = record.bytesTotal
    }
    const nextError = record.error || ""
    if (nextError !== (item.error || "")) patch.error = nextError
    if (
      record.userPaused !== undefined &&
      !!record.userPaused !== !!item.userPaused
    ) {
      patch.userPaused = !!record.userPaused
    }

    if (Object.keys(patch).length > 0) updateItem(record.id, patch)

    if (record.status === "done" && item.status !== "done") {
      await AFs.publishFile(item.path)
    }
  })
}

// A paused/errored Android download deletes its partial (no range-resume),
// leaving item.path a dead SAF URI that throws on open. Recreate the
// destination when the file is gone; returns the existing path otherwise.
async function ensureAndroidDestFile(id, item) {
  let exists = false
  try { exists = await AFs.fileExists(item.path) } catch {}
  if (exists) return item.path
  const resolvedExt = item.ext || inferExt(item.url)
  const filename = sanitizeFilename(item.title || "download") + "." + resolvedExt
  const parentDir = AFs.deserializeUri(getDownloadDir())
  const fresh = parentDir
    ? await AFs.createFileInPickedDir(parentDir, filename, resolvedExt)
    : await AFs.createPublicDownloadFile(filename, resolvedExt)
  updateItem(id, { path: fresh, mediaStore: !parentDir })
  return fresh
}

async function runDownloadAndroid(id, item, controller) {
  let lastProgressAt = Date.now()
  let received = 0
  let stallTimer = null

  const watchStall = () => {
    if (controller.signal.aborted) return
    if (Date.now() - lastProgressAt > STALL_WINDOW_MS) {
      controller.abort("stalled")
      return
    }
    stallTimer = setTimeout(watchStall, STALL_CHECK_MS)
  }
  stallTimer = setTimeout(watchStall, STALL_CHECK_MS)

  try {
    updateItem(id, { status: "downloading", bytesDone: 0, error: "" })

    const res = await providerFetch(item.url, { signal: controller.signal, logKind: "media" })
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`)
    const total = Number(res.headers.get("content-length") || 0)
    updateItem(id, { bytesTotal: total, bytesDone: 0 })

    const reader = res.body?.getReader()
    if (!reader) throw new Error("Response has no readable body.")

    // item.path may be a dead SAF URI after a resume - recreate before opening.
    item.path = await ensureAndroidDestFile(id, item)
    const writable = await AFs.openWriteStream(item.path)
    const writer = writable.getWriter()

    try {
      let pendingFlushAt = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || !value.length) continue
        await writer.write(value)
        received += value.length
        lastProgressAt = Date.now()
        if (lastProgressAt - pendingFlushAt > 250) {
          pendingFlushAt = lastProgressAt
          updateItem(id, { bytesDone: received })
        }
      }
      await writer.close()
    } catch (e) {
      try {
        await writer.abort(e)
      } catch {}
      throw e
    }

    if (total > 0 && received !== total) {
      throw new Error(
        `Size mismatch: got ${received} bytes, expected ${total}.`
      )
    }

    await AFs.publishFile(item.path)

    updateItem(id, {
      status: "done",
      bytesDone: received,
      bytesTotal: total || received,
    })
    writeMetaSidecar(getItem(id))
    writeNfoSidecar(getItem(id))
    notifyDownloadComplete(getItem(id))
  } catch (e) {
    if (controller.signal.aborted) {
      const userPaused = controller.signal.reason === "paused"
      const stalled = controller.signal.reason === "stalled"
      try { await AFs.removeFile(item.path) } catch {}
      if (stalled) {
        updateItem(id, {
          status: "stalled",
          bytesDone: 0,
          error: "No data received for 30s. Tap Resume to retry.",
        })
      } else if (userPaused) {
        updateItem(id, {
          status: "paused",
          bytesDone: 0,
          error: "",
          userPaused: true,
        })
      } else {
        updateItem(id, { status: "paused", bytesDone: 0 })
      }
    } else {
      const msg = String(e?.message || e || "Failed")
      log.error("[xt:download] runDownload (android) failed", {
        id,
        url: item.url,
        path: item.path,
        msg,
        error: e,
      })
      try { await AFs.removeFile(item.path) } catch {}
      updateItem(id, { status: "error", bytesDone: 0, error: msg })
    }
  } finally {
    if (stallTimer) clearTimeout(stallTimer)
  }
}

async function runDownload(id) {
  const item = getItem(id)
  if (!item) return

  const controller = new AbortController()
  activeAborts.set(id, controller)

  if (AFs.isAndroidUri(item.path)) {
    try {
      await runDownloadAndroid(id, item, controller)
    } finally {
      activeAborts.delete(id)
      tryRunNext()
    }
    return
  }

  let lastProgressAt = Date.now()
  let received = await statSize(item.path)
  let stallTimer = null

  const watchStall = () => {
    if (controller.signal.aborted) return
    if (Date.now() - lastProgressAt > STALL_WINDOW_MS) {
      controller.abort("stalled")
      return
    }
    stallTimer = setTimeout(watchStall, STALL_CHECK_MS)
  }
  stallTimer = setTimeout(watchStall, STALL_CHECK_MS)

  try {
    const fs = await import("@tauri-apps/plugin-fs")

    const headers = new Headers()
    if (received > 0) headers.set("Range", `bytes=${received}-`)

    updateItem(id, {
      status: "downloading",
      bytesDone: received,
      error: "",
    })

    const res = await providerFetch(item.url, {
      signal: controller.signal,
      headers,
      logKind: "media",
    })

    // 416 = Range Not Satisfiable. If we already have everything, treat as done.
    if (res.status === 416 && received > 0) {
      updateItem(id, { status: "done", bytesDone: received, bytesTotal: received })
      return
    }
    if (!res.ok && res.status !== 206) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`)
    }

    let total = 0
    if (res.status === 206) {
      const cr = res.headers.get("content-range") || ""
      const m = cr.match(/\/(\d+)\s*$/)
      if (m) total = Number(m[1])
      else total = received + Number(res.headers.get("content-length") || 0)
    } else {
      // Server didn't honor Range; restart from byte 0.
      if (received > 0) {
        await fs.writeFile(item.path, new Uint8Array(0))
        received = 0
      }
      total = Number(res.headers.get("content-length") || 0)
    }

    updateItem(id, { bytesTotal: total, bytesDone: received })

    const reader = res.body?.getReader()
    if (!reader) throw new Error("Response has no readable body.")

    let pendingFlushAt = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || !value.length) continue

      await fs.writeFile(item.path, value, { append: true })

      received += value.length
      lastProgressAt = Date.now()

      if (lastProgressAt - pendingFlushAt > 250) {
        pendingFlushAt = lastProgressAt
        updateItem(id, { bytesDone: received })
      }
    }

    if (total > 0 && received !== total) {
      throw new Error(
        `Size mismatch after resume: got ${received} bytes, expected ${total}. The file may be corrupt - remove it and re-download.`
      )
    }
    if (total > 0) {
      const onDisk = await statSize(item.path)
      if (onDisk !== total) {
        throw new Error(
          `On-disk size ${onDisk} doesn't match expected ${total}. Remove and re-download.`
        )
      }
    }

    updateItem(id, {
      status: "done",
      bytesDone: received,
      bytesTotal: total || received,
    })
    lockRetryCount.delete(id)
    writeMetaSidecar(getItem(id))
    writeNfoSidecar(getItem(id))
    notifyDownloadComplete(getItem(id))
  } catch (e) {
    const msg = String(e?.message || e || "Failed")
    const reason = controller.signal.reason
    if (!controller.signal.aborted) {
      log.error("[xt:download] runDownload failed", {
        id,
        url: item.url,
        path: item.path,
        msg,
        error: e,
      })
    }
    if (reason === "stalled") {
      updateItem(id, {
        status: "stalled",
        bytesDone: received,
        error: "No data received for 30s. Tap Resume to retry.",
      })
    } else if (controller.signal.aborted) {
      const userPaused = controller.signal.reason === "paused"
      if (userPaused) {
        updateItem(id, {
          status: "paused",
          bytesDone: received,
          error: "",
          userPaused: true,
        })
      } else {
        updateItem(id, { bytesDone: received })
      }
    } else if (isFileLockError(msg) && (lockRetryCount.get(id) || 0) < 2) {
      const tries = (lockRetryCount.get(id) || 0) + 1
      lockRetryCount.set(id, tries)
      updateItem(id, {
        status: "paused",
        bytesDone: received,
        error: "",
      })
      setTimeout(() => resumeDownload(id), 2500)
    } else {
      const friendly = isFileLockError(msg)
        ? "The file is in use by another program. Close it (e.g. a media player) and tap Resume."
        : msg
      lockRetryCount.delete(id)
      updateItem(id, {
        status: "error",
        bytesDone: received,
        error: friendly,
      })
    }
  } finally {
    if (stallTimer) clearTimeout(stallTimer)
    activeAborts.delete(id)
    tryRunNext()
  }
}

function tryRunNext() {
  for (let index = 0; index < queuedIds.length; ) {
    const nextId = queuedIds[index]
    const next = getItem(nextId)
    if (!next || next.status !== "queued") {
      queuedIds.splice(index, 1)
      continue
    }
    if (!canStartFor(next)) {
      index++
      continue
    }
    queuedIds.splice(index, 1)
    runDownload(nextId)
  }
}

export async function startDownload({ url, title, ext, source, nfo }) {
  if (!isTauri) {
    throw new Error("Downloads are only available in the desktop build.")
  }

  const resolvedExt = ext || inferExt(url)
  const recovered = source && findDownloadForCatalog({ url, title, ext: resolvedExt, source })
  if (recovered?.status === "done" && recovered.recovery && await findCompletedDownloadPath(url)) return recovered.id
  const filename = sanitizeFilename(title || "download") + "." + resolvedExt

  let fullPath
  let androidMediaStore = false
  if (AFs.isAndroidFsActive()) {
    const parentDir = AFs.deserializeUri(getDownloadDir())
    try {
      if (parentDir) {
        fullPath = await AFs.createFileInPickedDir(parentDir, filename, resolvedExt)
      } else {
        fullPath = await AFs.createPublicDownloadFile(filename, resolvedExt)
        androidMediaStore = true
      }
    } catch (e) {
      log.error("[xt:download] android create file failed:", e)
      throw new Error("Couldn't create download file: " + (e?.message || e))
    }
  } else {
    let dir
    try {
      dir = await pickDir()
    } catch (e) {
      log.error("[xt:download] startDownload pickDir threw:", e)
      throw e
    }
    if (!dir) throw new Error("No download folder chosen.")
    try {
      await ensureDir(dir)
    } catch (e) {
      log.error("[xt:download] startDownload ensureDir threw for", dir, e)
      throw e
    }
    fullPath = joinPath(dir, filename)
  }

  const id = uuid()
  // Native owns the queue on Android: never track these ids in
  // activeAborts/queuedIds, and push queued regardless of concurrency.
  const useNativeService = !!nativeDownloadBridge()
  const willRun = !useNativeService && canStartFor({ source })
  const item = {
    id,
    url,
    title: title || filename,
    path: fullPath,
    ext: resolvedExt,
    mediaStore: androidMediaStore,
    bytesDone: 0,
    bytesTotal: 0,
    status: useNativeService ? "queued" : willRun ? "downloading" : "queued",
    startedAt: Date.now(),
    error: "",
    source: source || null,
    nfo: nfo || null,
  }
  const list = readState()
  list.unshift(item)
  writeState(list)

  if (useNativeService) await startNativeDownload(item)
  else if (willRun) runDownload(id)
  else queuedIds.push(id)
  return id
}

export async function resumeDownload(id) {
  if (!isTauri) return
  if (activeAborts.has(id)) return
  if (queuedIds.includes(id)) return
  const item = getItem(id)
  if (!item) return
  if (item.status === "done") return

  if (nativeDownloadBridge()) {
    try {
      const originalPath = item.path
      const targetPath = await ensureAndroidDestFile(id, item)
      if (targetPath !== originalPath) {
        await startNativeDownload(getItem(id) || { ...item, path: targetPath })
      } else {
        nativeResume(id)
      }
      updateItem(id, { status: "queued", userPaused: false, error: "" })
    } catch (e) {
      log.error("[xt:download] native resume failed:", e)
      updateItem(id, {
        status: "error",
        error: "Couldn't recreate the download file. Check the download folder in Settings.",
      })
    }
    return
  }

  updateItem(id, { userPaused: false })
  if (canStartFor(item)) {
    runDownload(id)
  } else {
    updateItem(id, { status: "queued", error: "" })
    queuedIds.push(id)
  }
}

export function pauseDownload(id) {
  const ac = activeAborts.get(id)
  if (ac) {
    updateItem(id, { status: "paused", userPaused: true })
    ac.abort("paused")
    return
  }

  const qIdx = queuedIds.indexOf(id)
  if (qIdx >= 0) {
    queuedIds.splice(qIdx, 1)
    updateItem(id, { status: "paused", error: "", userPaused: true })
    return
  }

  if (nativeDownloadBridge()) {
    nativePause(id)
    updateItem(id, { status: "paused", userPaused: true })
  }
}

export function cancelDownload(id) {
  pauseDownload(id)
}

export async function removeDownload(id) {
  const ac = activeAborts.get(id)
  if (ac) ac.abort("paused")
  const qIdx = queuedIds.indexOf(id)
  if (qIdx >= 0) queuedIds.splice(qIdx, 1)
  if (nativeDownloadBridge()) nativeRemove(id)

  const item = getItem(id)

  const list = readState().filter((item) => item.id !== id)
  writeState(list)

  if (isTauri && item?.path) {
    if (AFs.isAndroidUri(item.path)) {
      await AFs.removeFile(item.path)
    } else {
      try {
        const fs = await import("@tauri-apps/plugin-fs")
        if (typeof fs.exists === "function" && (await fs.exists(item.path))) {
          await fs.remove(item.path)
        }
      } catch (e) {
        log.error("[xt:download] could not delete file", item.path, e)
      }
      await removeMetaSidecar(item.path)
      await removeNfoSidecar(item.path)
    }
  }

  tryRunNext()
}

export function clearFinishedDownloads() {
  const inFlight = new Set(["downloading", "queued"])
  const list = readState().filter((item) => inFlight.has(item.status))
  writeState(list)
}

/**
 * Verify on-disk presence of every "done" entry
 */
export async function pruneMissingDownloads() {
  if (!isTauri) return 0
  const list = readState()
  const dones = list.filter((item) => item.status === "done" && item.path)
  if (!dones.length) return 0

  let fs = null
  try {
    fs = await import("@tauri-apps/plugin-fs")
  } catch {
    return 0
  }

  const exists = async (path) => {
    try {
      if (AFs.isAndroidUri(path)) return await AFs.fileExists(path)
      if (typeof fs.exists !== "function") return true
      return await fs.exists(path)
    } catch {
      return true
    }
  }

  const CONCURRENCY = 8
  const missing = new Set()
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, dones.length) }, async () => {
      while (cursor < dones.length) {
        const item = dones[cursor++]
        if (!(await exists(item.path))) missing.add(item.id)
      }
    })
  )

  if (!missing.size) return 0

  const removedItems = list.filter((item) => missing.has(item.id))
  const next = list.filter((item) => !missing.has(item.id))
  writeState(next)

  for (const item of removedItems) {
    if (item.path && !AFs.isAndroidUri(item.path)) {
      try { await removeMetaSidecar(item.path) } catch {}
      try { await removeNfoSidecar(item.path) } catch {}
    }
  }

  log.log(
    `[xt:download] pruned ${missing.size} missing file(s) from local state`
  )
  return missing.size
}

/**
 * Walk the configured download folder, find every `*.xtmeta.json` next to a
 * still-present media file, and merge the matching items back into the
 * downloads queue with status "done". Used after a fresh install to recover
 * the user's offline library.
 *
 * Returns a summary of what happened. Desktop only - Android's SAF tree
 * walking is currently outside this code path.
 *
 * @returns {Promise<{ scanned: number, imported: number, skipped: number, missing: number, error?: string }>}
 */
export async function scanDownloadsFolder(options = {}) {
  if (AFs.isAndroidFsActive()) return scanAndroidDownloadsFolder(options)
  if (!isTauri) return { scanned: 0, imported: 0, skipped: 0, missing: 0, error: "Folder scan is unavailable." }
  const dir = getDownloadDir()
  if (!dir) {
    return {
      scanned: 0,
      imported: 0,
      skipped: 0,
      missing: 0,
      error: "No download folder is configured.",
    }
  }

  const fs = await import("@tauri-apps/plugin-fs")

  let mediaEntries
  try {
    mediaEntries = await fs.readDir(dir)
  } catch (error) {
    log.error("[xt:download] scan readDir failed:", error)
    return {
      scanned: 0,
      imported: 0,
      skipped: 0,
      missing: 0,
      error: String(error?.message || error),
    }
  }

  const metaDir = joinPath(dir, META_DIR)
  let metaEntries = []
  try {
    if (typeof fs.exists === "function" && (await fs.exists(metaDir))) {
      metaEntries = await fs.readDir(metaDir)
    }
  } catch (error) {
    log.warn("[xt:download] meta dir read failed:", error)
  }

  if (!metaEntries.length) {
    return {
      scanned: 0,
      imported: 0,
      skipped: 0,
      missing: 0,
    }
  }

  const list = readState()
  const byPath = new Map(list.map((item) => [item.path, item]))
  let scanned = 0
  let imported = 0
  let skipped = 0
  let missing = 0

  for (const entry of metaEntries) {
    const name = entry?.name || ""
    if (!/\.json$/i.test(name)) continue
    scanned++

    const sidecarPath = joinPath(metaDir, name)
    let parsed
    try {
      const text = await fs.readTextFile(sidecarPath)
      parsed = JSON.parse(text)
    } catch (error) {
      log.warn("[xt:download] sidecar read failed:", sidecarPath, error)
      skipped++
      continue
    }

    let mediaPath = ""
    if (parsed?.mediaFile) {
      mediaPath = joinPath(dir, parsed.mediaFile)
      if (typeof fs.exists === "function" && !(await fs.exists(mediaPath))) {
        mediaPath = ""
      }
    }
    if (!mediaPath) {
      const stem = name.replace(/\.json$/i, "")
      for (const sibling of mediaEntries) {
        const sname = sibling?.name || ""
        if (!sname.startsWith(stem + ".")) continue
        mediaPath = joinPath(dir, sname)
        break
      }
    }
    if (!mediaPath) {
      missing++
      continue
    }

    const existing = byPath.get(mediaPath)
    if (existing) {
      if (existing.status !== "done") {
        existing.status = "done"
        existing.bytesTotal = parsed.bytesTotal || existing.bytesTotal || 0
        existing.bytesDone = existing.bytesTotal
        existing.error = ""
        if (!existing.source && parsed.source) existing.source = parsed.source
        imported++
      } else {
        skipped++
      }
      continue
    }

    let size = parsed.bytesTotal || 0
    try {
      size = await statSize(mediaPath)
    } catch {}

    list.unshift({
      id: uuid(),
      url: safeHttpUrl(parsed.url || ""),
      title: parsed.title || name.replace(/\.json$/i, ""),
      path: mediaPath,
      bytesDone: size,
      bytesTotal: size,
      status: "done",
      startedAt: parsed.downloadedAt || Date.now(),
      error: "",
      source: parsed.source || null,
    })
    imported++
  }

  if (imported) writeState(list)
  return { scanned, imported, skipped, missing }
}


// Android restores from a granted SAF folder, or reads its accessible default
// MediaStore files without additional permissions. The grant must be renewed after uninstall.
const RESTORE_FOLDER_KEY = "xt_restore_folder"
let androidScanPromise = null
function nativeMediaScan(tree) {
  const bridge = window.AndroidMedia
  if (!bridge || typeof bridge.scan !== "function") return Promise.reject(new Error("Folder scan unavailable."))
  return new Promise((resolve, reject) => {
    const id = uuid()
    const handler = (event) => {
      if (event.detail?.id !== id) return
      cleanup()
      if (event.detail.error) reject(new Error(event.detail.error))
      else resolve(Array.isArray(event.detail.files) ? event.detail.files : [])
    }
    const cleanup = () => {
      clearTimeout(timer)
      document.removeEventListener("xt:media-scan", handler)
    }
    const timer = setTimeout(() => { cleanup(); reject(new Error("Folder scan timed out.")) }, 120000)
    document.addEventListener("xt:media-scan", handler)
    try {
      if (!bridge.scan(tree || "", id)) { cleanup(); reject(new Error("Unable to start folder scan.")) }
    } catch (error) { cleanup(); reject(error) }
  })
}
function scanAndroidDownloadsFolder({ chooseFolder = false } = {}) {
  if (androidScanPromise) return chooseFolder ? androidScanPromise.then(() => scanAndroidDownloadsFolder({ chooseFolder: true })) : androidScanPromise
  androidScanPromise = (async () => {
    const empty = { scanned: 0, imported: 0, skipped: 0, missing: 0 }
    if (!isTauri || !window.AndroidMedia) return { ...empty, error: "Folder scan unavailable." }
    try {
      let tree = localStorage.getItem(RESTORE_FOLDER_KEY) || getDownloadDir() || ""
      if (chooseFolder) {
        const picked = await AFs.pickDirectory()
        if (!picked) return { ...empty, cancelled: true }
        tree = AFs.serializeUri(picked)
        localStorage.setItem(RESTORE_FOLDER_KEY, tree)
      }
      const files = await nativeMediaScan(nativeUriString(tree))
      const list = readState()
      const knownPaths = new Set(list.map((item) => nativeUriString(item.path)))
      const knownKeys = new Map(list.filter((item) => item.recovery).map((item) => [recoveryFileKey(item.recovery), item]))
      const knownNames = new Map()
      for (const item of list) {
        if (item.recovery) continue
        const key = (sanitizeFilename(item.title || "") + "." + (item.ext || inferExt(item.url))).normalize("NFC").toLowerCase()
        const existing = knownNames.get(key) || []
        existing.push(item)
        knownNames.set(key, existing)
      }
      let imported = 0, skipped = 0
      for (const file of files) {
        if (!recoveryFileValid(file)) { skipped++; continue }
        const key = recoveryFileKey(file)
        const prior = knownKeys.get(key)
        if (prior || knownPaths.has(file.uri)) {
          // Prefer a newly granted SAF URI over a previous MediaStore URI for a restored record.
          if (prior && tree && prior.path !== file.uri) {
            prior.path = file.uri
            prior.recovery = file
            prior.mediaStore = false
            prior.bytesDone = file.bytes
            prior.bytesTotal = file.bytes
            imported++
          } else skipped++
          continue
        }
        // Do not mistake an in-progress/paused file for a finished older download.
        const sameName = knownNames.get(file.name.normalize("NFC").toLowerCase())?.some(
          (item) => item.status !== "done" || item.bytesDone === file.bytes
        )
        if (sameName) { skipped++; continue }
        const id = uuid()
        const recovered = {
          id, url: "xt-local:" + id, title: recoveryTitle(file.name), path: file.uri,
          ext: file.name.split(".").pop().toLowerCase(), bytesDone: file.bytes, bytesTotal: file.bytes,
          status: "done", startedAt: file.modified || Date.now(), error: "", source: null,
          recovery: file, mediaStore: !tree,
        }
        list.push(recovered)
        knownPaths.add(file.uri)
        knownKeys.set(key, recovered)
        imported++
      }
      if (imported) writeState(list)
      void restoreDownloadArtwork()
      return { scanned: files.length, imported, skipped, missing: 0 }
    } catch (error) {
      return { ...empty, error: String(error?.message || error) }
    }
  })().finally(() => { androidScanPromise = null })
  return androidScanPromise
}
// Enrich restored records with catalog artwork, without creating any shared files.
let artworkPromise = null
let artworkRetry = false
let artworkRetryFetch = false
export function restoreDownloadArtwork({ allowFetch = true } = {}) {
  if (!isTauri || !AFs.isAndroidFsActive()) return Promise.resolve(0)
  const pending = readState().filter((item) => item.recovery && item.status === "done" && !downloadPosterUrl(item))
  if (!pending.length) return Promise.resolve(0)
  if (artworkPromise) {
    artworkRetry = true
    artworkRetryFetch = artworkRetryFetch || allowFetch
    return artworkPromise
  }
  artworkPromise = (async () => {
    const { getActiveEntry, entryToCreds } = await import("@/scripts/lib/creds.js")
    const active = await getActiveEntry()
    if (!active?._id) return 0
    const creds = entryToCreds(active)
    const playlistId = active._id
    const { hydrate, getCached } = await import("@/scripts/lib/cache.js")
    const kinds = new Set(pending.flatMap(artworkKinds))
    const indices = {}
    for (const kind of kinds) {
      try {
        await hydrate(playlistId, kind)
        let rows = getCached(playlistId, kind)?.data
        if ((!Array.isArray(rows) || !rows.length) && allowFetch && creds?.user && creds?.pass) {
          const { ensureVod, ensureSeries } = await import("@/scripts/lib/catalog.js")
          rows = await (kind === "vod" ? ensureVod : ensureSeries)(creds, playlistId)
        }
        if (Array.isArray(rows) && rows.length) indices[kind] = buildArtworkIndex(rows)
      } catch (error) {
        log.warn("[xt:download] recovery artwork catalog unavailable:", kind, error?.message || error)
      }
    }
    // The account may have changed during a network request. Do not apply the
    // wrong provider's posters, and re-read state to avoid resurrecting deleted downloads.
    if ((await getActiveEntry())?._id !== playlistId) return 0
    const list = readState()
    let changed = 0
    const next = list.map((item) => {
      if (downloadPosterUrl(item) || !item.recovery || item.status !== "done") return item
      const poster = resolveRecoveredArtwork(item, playlistId, indices)
      if (!poster) return item
      changed++
      return { ...item, recoveryPoster: poster }
    })
    if (changed) writeState(next)
    return changed
  })().catch((error) => {
    log.warn("[xt:download] recovery artwork unavailable:", error?.message || error)
    return 0
  }).finally(() => {
    artworkPromise = null
    if (artworkRetry) {
      const allowFetch = artworkRetryFetch
      artworkRetry = false
      artworkRetryFetch = false
      void restoreDownloadArtwork({ allowFetch })
    }
  })
  return artworkPromise
}

if (typeof document !== "undefined") {
  // Catalog warmup can finish after folder recovery, and connectivity may return later.
  document.addEventListener("xt:catalog-warmed", () => { void restoreDownloadArtwork({ allowFetch: false }) })
  document.addEventListener("xt:cache-revalidated", (event) => {
    if (event.detail?.kind === "vod" || event.detail?.kind === "series") void restoreDownloadArtwork({ allowFetch: false })
  })
  document.addEventListener("xt:active-changed", () => { void restoreDownloadArtwork({ allowFetch: false }) })
}

export async function autoRestoreAndroidDownloads() {
  if (!isTauri || !AFs.isAndroidFsActive() || !window.AndroidMedia) return
  try {
    const last = Number(sessionStorage.getItem("xt_restore_scan_at") || 0)
    if (Date.now() - last < 60000) return
    sessionStorage.setItem("xt_restore_scan_at", String(Date.now()))
    await scanAndroidDownloadsFolder()
  } catch {}
}

export const DOWNLOADS_LIST_EVENT = EVT_LIST
export const DOWNLOAD_PROGRESS_EVENT = EVT_PROGRESS
export const THROUGHPUT_EVENT = "xt:throughput-tick"

const THROUGHPUT_HISTORY_MAX = 240
const THROUGHPUT_TICK_MS = 500
const THROUGHPUT_PERSIST_KEY = "xt_throughput_v1"
const THROUGHPUT_PERSIST_TTL = 30_000
const THROUGHPUT_AGGREGATE_ALPHA = 0.25
const THROUGHPUT_ROW_ALPHA = 0.35

const speedTrackers = new Map()
const speedHistory = new Map()
const aggregateHistory = []
let aggregateEwma = 0
let throughputTimer = null
let lastThroughputPersistAt = 0

;(() => {
  if (typeof localStorage === "undefined") return
  try {
    const raw = localStorage.getItem(THROUGHPUT_PERSIST_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (!parsed) return
    if (Date.now() - (parsed.savedAt || 0) > THROUGHPUT_PERSIST_TTL) {
      localStorage.removeItem(THROUGHPUT_PERSIST_KEY)
      return
    }
    if (Array.isArray(parsed.aggregate)) {
      const trimmed = parsed.aggregate.slice(-THROUGHPUT_HISTORY_MAX)
      for (const v of trimmed) aggregateHistory.push(Number(v) || 0)
    }
    if (typeof parsed.ewma === "number") aggregateEwma = parsed.ewma
    if (parsed.rows && typeof parsed.rows === "object") {
      for (const [id, arr] of Object.entries(parsed.rows)) {
        if (!Array.isArray(arr) || !arr.length) continue
        const trimmed = arr
          .slice(-THROUGHPUT_HISTORY_MAX)
          .map((v) => Number(v) || 0)
        speedHistory.set(id, trimmed)
      }
    }
  } catch {}
})()

function persistThroughput() {
  if (typeof localStorage === "undefined") return
  try {
    const rows = {}
    for (const [id, arr] of speedHistory) {
      rows[id] = arr
    }
    localStorage.setItem(
      THROUGHPUT_PERSIST_KEY,
      JSON.stringify({
        savedAt: Date.now(),
        aggregate: aggregateHistory,
        ewma: aggregateEwma,
        rows,
      })
    )
  } catch {}
}

function throughputTick() {
  const list = readState()
  const now = Date.now()
  let total = 0
  let active = 0
  const seen = new Set()

  for (const d of list) {
    if (d.status !== "downloading") continue
    seen.add(d.id)
    let tracker = speedTrackers.get(d.id)
    if (!tracker) {
      tracker = {
        lastBytes: d.bytesDone || 0,
        lastAt: now,
        ewma: 0,
        primed: false,
      }
      speedTrackers.set(d.id, tracker)
    } else {
      const dt = (now - tracker.lastAt) / 1000
      if (dt >= 0.25) {
        const dBytes = Math.max(0, (d.bytesDone || 0) - tracker.lastBytes)
        const sample = dBytes / dt
        tracker.ewma =
          tracker.ewma > 0
            ? tracker.ewma * (1 - THROUGHPUT_ROW_ALPHA) +
              sample * THROUGHPUT_ROW_ALPHA
            : sample
        tracker.lastBytes = d.bytesDone || 0
        tracker.lastAt = now
        tracker.primed = true
      }
    }

    if (tracker.primed) {
      let arr = speedHistory.get(d.id)
      if (!arr) {
        arr = []
        speedHistory.set(d.id, arr)
      }
      arr.push(tracker.ewma)
      if (arr.length > THROUGHPUT_HISTORY_MAX) arr.shift()
    }

    total += tracker.ewma
    active++
  }

  for (const id of [...speedTrackers.keys()]) {
    if (!seen.has(id)) {
      speedTrackers.delete(id)
      speedHistory.delete(id)
    }
  }

  if (active === 0) {
    if (throughputTimer != null) {
      clearInterval(throughputTimer)
      throughputTimer = null
    }
    aggregateEwma = 0
    if (list.length === 0) {
      aggregateHistory.length = 0
      speedHistory.clear()
    }
    persistThroughput()
    document.dispatchEvent(new CustomEvent(THROUGHPUT_EVENT))
    return
  }

  aggregateEwma =
    aggregateEwma > 0
      ? aggregateEwma * (1 - THROUGHPUT_AGGREGATE_ALPHA) +
        total * THROUGHPUT_AGGREGATE_ALPHA
      : total
  aggregateHistory.push(aggregateEwma)
  if (aggregateHistory.length > THROUGHPUT_HISTORY_MAX) aggregateHistory.shift()

  if (now - lastThroughputPersistAt > 5000) {
    persistThroughput()
    lastThroughputPersistAt = now
  }

  document.dispatchEvent(new CustomEvent(THROUGHPUT_EVENT))
}

function ensureThroughputTimer() {
  if (throughputTimer != null) return
  throughputTimer = setInterval(throughputTick, THROUGHPUT_TICK_MS)
}

if (typeof document !== "undefined") {
  document.addEventListener(EVT_PROGRESS, () => {
    if (readState().some((item) => item.status === "downloading")) {
      ensureThroughputTimer()
    }
  })
  document.addEventListener(EVT_LIST, () => {
    if (readState().some((item) => item.status === "downloading")) {
      ensureThroughputTimer()
    }
  })
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", persistThroughput)
}

export function getAggregateThroughputHistory() {
  return aggregateHistory.slice()
}
export function getAggregateThroughputEwma() {
  return aggregateEwma
}
export function getRowThroughputHistory(id) {
  const arr = speedHistory.get(id)
  return arr ? arr.slice() : []
}
export function getRowThroughputEwma(id) {
  return speedTrackers.get(id)?.ewma || 0
}

// Native is the source of truth for transfer state on Android: adopt every
// record's status/bytes from snapshot(), and resume (which recreates a dead
// SAF file + resends the full payload) anything native has never heard of -
// this is how items started before native download support get migrated.
async function reconcileNativeDownloads() {
  nativeSetMaxConcurrent(maxConcurrent())
  const records = nativeSnapshot()
  const byId = new Map(records.map((record) => [record.id, record]))
  const toMigrate = []

  for (const item of readState()) {
    const record = byId.get(item.id)
    if (record) {
      const becameDone = record.status === "done" && item.status !== "done"
      updateItem(item.id, {
        status: record.status,
        bytesDone: record.bytesDone,
        bytesTotal: record.bytesTotal,
        error: record.error || "",
        userPaused: !!record.userPaused,
      })
      if (becameDone) {
        await AFs.publishFile(item.path)
      }
    } else if (
      item.status === "downloading" ||
      item.status === "queued" ||
      (item.status === "paused" && !item.userPaused)
    ) {
      toMigrate.push(item.id)
    }
  }

  for (const id of toMigrate) {
    await resumeDownload(id)
  }
}

;(() => {
  const list = readState()

  if (AFs.isAndroidFsActive()) {
    let dirty = false
    for (const d of list) {
      if (d.path && !AFs.isAndroidUri(d.path) && d.status !== "done") {
        d.status = "error"
        d.error = "Stale entry from a previous version. Remove and re-download."
        dirty = true
      }
    }
    if (dirty) writeState(list)
  }

  if (nativeDownloadBridge()) {
    reconcileNativeDownloads().catch((e) =>
      log.error("[xt:download] native reconcile failed:", e)
    ).finally(() => { void autoRestoreAndroidDownloads() })
    return
  }

  const toResume = []
  for (const d of list) {
    if (d.status === "downloading" || d.status === "queued") {
      toResume.push(d.id)
    } else if (d.status === "paused" && !d.userPaused) {
      toResume.push(d.id)
    }
  }
  setTimeout(() => {
    for (const id of toResume) resumeDownload(id)
  }, 1500)
})()

// ----------------------------
// Windows taskbar progress
// ----------------------------
;(() => {
  if (!isTauri) return
  if (typeof navigator !== "undefined" && !/Windows/i.test(navigator.userAgent || "")) return

  let lastSig = ""
  let inFlight = false

  async function syncTaskbar() {
    if (inFlight) return
    inFlight = true
    try {
      const list = readState()
      let downloading = 0
      let stalled = 0
      let queued = 0
      let errored = 0
      let done = 0
      let total = 0
      for (const d of list) {
        if (d.status === "downloading") downloading++
        else if (d.status === "stalled") stalled++
        else if (d.status === "queued") queued++
        else if (d.status === "error") errored++
        if (
          (d.status === "downloading" || d.status === "stalled") &&
          d.bytesTotal > 0
        ) {
          done += d.bytesDone || 0
          total += d.bytesTotal
        }
      }

      let status = "none"
      let progress = 0
      const anyActive = downloading + stalled + queued > 0
      if (!anyActive && errored === 0) {
        status = "none"
      } else if (errored > 0 && downloading + queued + stalled === 0) {
        status = "error"
      } else if (stalled > 0 && downloading === 0) {
        status = "paused"
      } else if (total > 0) {
        status = "normal"
        progress = Math.max(0, Math.min(100, Math.round((done / total) * 100)))
      } else {
        status = "indeterminate"
      }

      const sig = `${status}:${progress}`
      if (sig === lastSig) return
      lastSig = sig

      const { getCurrentWindow } = await import("@tauri-apps/api/window")
      const win = getCurrentWindow()
      await win.setProgressBar({
        status,
        progress: status === "normal" ? progress : 0,
      })
    } catch (e) {
      log.debug("taskbar progress not available:", e)
    } finally {
      inFlight = false
    }
  }

  document.addEventListener(EVT_LIST, syncTaskbar)
  document.addEventListener(EVT_PROGRESS, syncTaskbar)
  syncTaskbar()
})()
