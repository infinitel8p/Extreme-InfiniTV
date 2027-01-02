import { describe, it, expect, vi, beforeEach } from "vitest"

const startVodAudioRemuxMock = vi.fn()
const stopVodAudioRemuxMock = vi.fn()
const onVodAudioErrorMock = vi.fn()
onVodAudioErrorMock.mockImplementation(() => () => {})

vi.mock("@/scripts/lib/vod-audio-proxy.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/scripts/lib/vod-audio-proxy")>()
  return {
    ...actual,
    startVodAudioRemux: (...args: unknown[]) => startVodAudioRemuxMock(...args),
    stopVodAudioRemux: (...args: unknown[]) => stopVodAudioRemuxMock(...args),
    onVodAudioError: (...args: unknown[]) => onVodAudioErrorMock(...args),
  }
})

import {
  isSeekOutsideBufferedRanges,
  timeRangesToArray,
  buildVodAudioRemuxRequest,
  resolveVodAudioRemuxInput,
  createVodAudioSwitcher,
  nextPendingSeekTarget,
  followUpSeekTarget,
  shouldRunStallRecovery,
  nextGoodDurationSeconds,
  type VodAudioTrackOption,
} from "../src/scripts/lib/vod-audio-switch"

describe("isSeekOutsideBufferedRanges", () => {
  it("returns false for a target inside a buffered range", () => {
    expect(isSeekOutsideBufferedRanges(50, [{ start: 10, end: 100 }])).toBe(false)
  })

  it("returns false for a target within the before-slack of a range", () => {
    expect(isSeekOutsideBufferedRanges(9, [{ start: 10, end: 100 }])).toBe(false)
  })

  it("returns false for a target within the after-slack of a range", () => {
    expect(isSeekOutsideBufferedRanges(101.5, [{ start: 10, end: 100 }])).toBe(false)
  })

  it("returns true for a target well outside every range", () => {
    expect(isSeekOutsideBufferedRanges(500, [{ start: 10, end: 100 }])).toBe(true)
  })

  it("returns true when there are no buffered ranges at all", () => {
    expect(isSeekOutsideBufferedRanges(10, [])).toBe(true)
  })

  it("checks every range, not just the first", () => {
    const ranges = [
      { start: 0, end: 10 },
      { start: 200, end: 300 },
    ]
    expect(isSeekOutsideBufferedRanges(250, ranges)).toBe(false)
    expect(isSeekOutsideBufferedRanges(150, ranges)).toBe(true)
  })

  it("respects custom slack overrides", () => {
    expect(isSeekOutsideBufferedRanges(105, [{ start: 10, end: 100 }], 1, 10)).toBe(false)
    expect(isSeekOutsideBufferedRanges(105, [{ start: 10, end: 100 }], 1, 2)).toBe(true)
  })
})

describe("timeRangesToArray", () => {
  function fakeTimeRanges(pairs: Array<[number, number]>): TimeRanges {
    return {
      length: pairs.length,
      start: (i: number) => pairs[i][0],
      end: (i: number) => pairs[i][1],
    } as unknown as TimeRanges
  }

  it("converts a TimeRanges-like object into a plain array", () => {
    const ranges = fakeTimeRanges([[0, 10], [20, 30]])
    expect(timeRangesToArray(ranges)).toEqual([
      { start: 0, end: 10 },
      { start: 20, end: 30 },
    ])
  })

  it("returns an empty array for null/undefined input", () => {
    expect(timeRangesToArray(null)).toEqual([])
    expect(timeRangesToArray(undefined)).toEqual([])
  })

  it("returns an empty array for an empty TimeRanges object", () => {
    expect(timeRangesToArray(fakeTimeRanges([]))).toEqual([])
  })
})

describe("buildVodAudioRemuxRequest", () => {
  const track: VodAudioTrackOption = {
    id: "mkv:2",
    audioStreamIndex: 1,
    codec: "A_DTS",
    language: "en",
    name: "Commentary",
    isDefault: false,
  }

  it("carries the track's audioStreamIndex and derives transcodeAudio from its codec", () => {
    const request = buildVodAudioRemuxRequest(track, "https://host.example/movie.mkv", 42, "UA/1.0", null)
    expect(request).toEqual({
      url: "https://host.example/movie.mkv",
      userAgent: "UA/1.0",
      authorization: null,
      audioStreamIndex: 1,
      startSeconds: 42,
      transcodeAudio: true,
    })
  })

  it("clamps a negative startSeconds to zero", () => {
    const request = buildVodAudioRemuxRequest(track, "https://host.example/movie.mkv", -5, null, null)
    expect(request.startSeconds).toBe(0)
  })

  it("copies transcodeAudio false for an AAC track", () => {
    const aacTrack: VodAudioTrackOption = { ...track, codec: "A_AAC" }
    const request = buildVodAudioRemuxRequest(aacTrack, "https://host.example/movie.mkv", 0, null, null)
    expect(request.transcodeAudio).toBe(false)
  })

  it("passes authorization through unchanged", () => {
    const request = buildVodAudioRemuxRequest(
      track,
      "https://host.example/movie.mkv",
      0,
      null,
      "Basic dXNlcjpwYXNz",
    )
    expect(request.authorization).toBe("Basic dXNlcjpwYXNz")
  })
})

describe("resolveVodAudioRemuxInput", () => {
  it("uses the local tee URL and drops userAgent/authorization when a remuxInputUrl is set", () => {
    const resolution = resolveVodAudioRemuxInput(
      "http://127.0.0.1:5000/live/session-1",
      "https://user:pass@host.example/movie.mkv",
      "Mozilla/5.0",
    )
    expect(resolution).toEqual({
      cleanUrl: "http://127.0.0.1:5000/live/session-1",
      userAgent: null,
      authorization: null,
    })
  })

  it("splits the upstream URL and keeps the resolved userAgent when there is no remuxInputUrl", () => {
    const resolution = resolveVodAudioRemuxInput(null, "https://user:pass@host.example/movie.mp4", "Mozilla/5.0")
    expect(resolution.cleanUrl).toBe("https://host.example/movie.mp4")
    expect(resolution.userAgent).toBe("Mozilla/5.0")
    expect(resolution.authorization).toMatch(/^Basic /)
  })

  it("treats an empty remuxInputUrl the same as no remuxInputUrl", () => {
    const resolution = resolveVodAudioRemuxInput("", "https://host.example/movie.mp4", null)
    expect(resolution.cleanUrl).toBe("https://host.example/movie.mp4")
  })
})

interface FakeHandle {
  currentTime: ReturnType<typeof vi.fn>
  src: ReturnType<typeof vi.fn>
  play: ReturnType<typeof vi.fn>
  one: ReturnType<typeof vi.fn>
  on: (event: string, fn: () => void) => void
  off: (event: string, fn: () => void) => void
  pause: ReturnType<typeof vi.fn>
  emit: (event: string) => void
  mediaEl: { ended: boolean }
  getMediaElement: () => any
}

function createFakeHandle(): FakeHandle {
  let currentTimeValue = 0
  const listeners = new Map<string, Set<() => void>>()
  const mediaEl = { ended: false, addEventListener: () => {}, removeEventListener: () => {} }
  return {
    currentTime: vi.fn((value?: number) => {
      if (value !== undefined) {
        currentTimeValue = value
        return value
      }
      return currentTimeValue
    }),
    src: vi.fn(),
    play: vi.fn(),
    one: vi.fn(),
    on: (event, fn) => {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(fn)
    },
    off: (event, fn) => {
      listeners.get(event)?.delete(fn)
    },
    pause: vi.fn(),
    emit: (event) => {
      for (const fn of [...(listeners.get(event) ?? [])]) fn()
    },
    mediaEl,
    getMediaElement: () => mediaEl,
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function makeTracks(): { trackDefault: VodAudioTrackOption; trackA: VodAudioTrackOption; trackB: VodAudioTrackOption } {
  return {
    trackDefault: { id: "default", audioStreamIndex: 0, codec: "aac", isDefault: true },
    trackA: { id: "a", audioStreamIndex: 1, codec: "ac3", isDefault: false },
    trackB: { id: "b", audioStreamIndex: 2, codec: "ac3", isDefault: false },
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe("createVodAudioSwitcher async state machine", () => {
  beforeEach(() => {
    startVodAudioRemuxMock.mockReset()
    stopVodAudioRemuxMock.mockReset()
    onVodAudioErrorMock.mockReset().mockImplementation(() => () => {})
  })

  it("ignores a stale register resolution when a second switch already superseded it", async () => {
    const handle = createFakeHandle()
    const { trackDefault, trackA, trackB } = makeTracks()
    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "https://host.example/movie.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault, trackA, trackB],
    })

    const deferredA = deferred<{ sessionId: string; playbackUrl: string }>()
    const deferredB = deferred<{ sessionId: string; playbackUrl: string }>()
    startVodAudioRemuxMock.mockReturnValueOnce(deferredA.promise)
    startVodAudioRemuxMock.mockReturnValueOnce(deferredB.promise)

    switcher.source.select("a")
    switcher.source.select("b")

    deferredB.resolve({ sessionId: "session-b", playbackUrl: "http://127.0.0.1/live/session-b" })
    await flushMicrotasks()

    deferredA.resolve({ sessionId: "session-a", playbackUrl: "http://127.0.0.1/live/session-a" })
    await flushMicrotasks()

    expect(stopVodAudioRemuxMock).toHaveBeenCalledWith("session-a")
    expect(handle.src).not.toHaveBeenCalledWith(
      expect.objectContaining({ src: "http://127.0.0.1/live/session-a" }),
    )
    expect(handle.src).toHaveBeenCalledWith(
      expect.objectContaining({ src: "http://127.0.0.1/live/session-b" }),
    )
    expect(switcher.source.list().find((track) => track.active)?.id).toBe("b")

    switcher.dispose()
  })

  it("stops a late-resolving switch when the user reverted to the default track first", async () => {
    const handle = createFakeHandle()
    const { trackDefault, trackA, trackB } = makeTracks()
    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "https://host.example/movie.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault, trackA, trackB],
    })

    const deferredA = deferred<{ sessionId: string; playbackUrl: string }>()
    startVodAudioRemuxMock.mockReturnValueOnce(deferredA.promise)

    switcher.source.select("a")
    switcher.source.select("default")

    const srcCallCountAfterRevert = handle.src.mock.calls.length

    deferredA.resolve({ sessionId: "session-a", playbackUrl: "http://127.0.0.1/live/session-a" })
    await flushMicrotasks()

    expect(stopVodAudioRemuxMock).toHaveBeenCalledWith("session-a")
    expect(handle.src.mock.calls.length).toBe(srcCallCountAfterRevert)
    expect(switcher.source.list().find((track) => track.active)?.id).toBe("default")

    switcher.dispose()
  })

  it("restarts a dead mandatory remux session up to twice before reporting unrecoverable", async () => {
    const handle = createFakeHandle()
    const { trackDefault } = makeTracks()
    const captured: { listener: ((payload: { sessionId: string; detail: string }) => void) | null } = { listener: null }
    onVodAudioErrorMock.mockImplementation((listener: (payload: { sessionId: string; detail: string }) => void) => {
      captured.listener = listener
      return () => {}
    })
    startVodAudioRemuxMock
      .mockResolvedValueOnce({ sessionId: "session-0", playbackUrl: "http://127.0.0.1/live/session-0" })
      .mockResolvedValueOnce({ sessionId: "session-1", playbackUrl: "http://127.0.0.1/live/session-1" })
      .mockResolvedValueOnce({ sessionId: "session-2", playbackUrl: "http://127.0.0.1/live/session-2" })
    const unrecoverable = vi.fn()

    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee-token/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      remuxInputUrl: "http://127.0.0.1/tee-token/stream.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault],
      mountRemuxImmediately: true,
      initialStartSeconds: 12,
      onRemuxUnrecoverable: unrecoverable,
    })
    await flushMicrotasks()

    expect(handle.src).toHaveBeenCalledWith(
      expect.objectContaining({ src: "http://127.0.0.1/live/session-0" }),
    )

    // attempt 1/2
    captured.listener?.({ sessionId: "session-0", detail: "OTHER:ffmpeg exited with exit status: 8" })
    await flushMicrotasks()
    expect(stopVodAudioRemuxMock).toHaveBeenCalledWith("session-0")
    expect(handle.src).toHaveBeenCalledWith(
      expect.objectContaining({ src: "http://127.0.0.1/live/session-1" }),
    )
    expect(unrecoverable).not.toHaveBeenCalled()

    // attempt 2/2
    captured.listener?.({ sessionId: "session-1", detail: "OTHER:ffmpeg exited with exit status: 8" })
    await flushMicrotasks()
    expect(stopVodAudioRemuxMock).toHaveBeenCalledWith("session-1")
    expect(handle.src).toHaveBeenCalledWith(
      expect.objectContaining({ src: "http://127.0.0.1/live/session-2" }),
    )
    expect(unrecoverable).not.toHaveBeenCalled()

    // attempts exhausted
    const srcCallCountBeforeGiveUp = handle.src.mock.calls.length
    // The tee relays the provider's status verbatim, so a dead source shows up as an ffmpeg exit.
    captured.listener?.({ sessionId: "session-2", detail: "OTHER:ffmpeg exited with exit status: 8 (404 Not Found)" })
    await flushMicrotasks()

    expect(unrecoverable).toHaveBeenCalledTimes(1)
    expect(unrecoverable.mock.calls[0][0]).toContain("404")
    expect(handle.src.mock.calls.length).toBe(srcCallCountBeforeGiveUp)

    switcher.dispose()
  })

  it("resets the restart budget after the session has been healthy for a while", async () => {
    vi.useFakeTimers()
    try {
      const handle = createFakeHandle()
      const { trackDefault } = makeTracks()
      const captured: { listener: ((payload: { sessionId: string; detail: string }) => void) | null } = { listener: null }
      onVodAudioErrorMock.mockImplementation((listener: (payload: { sessionId: string; detail: string }) => void) => {
        captured.listener = listener
        return () => {}
      })
      startVodAudioRemuxMock
        .mockResolvedValueOnce({ sessionId: "session-0", playbackUrl: "http://127.0.0.1/live/session-0" })
        .mockResolvedValueOnce({ sessionId: "session-1", playbackUrl: "http://127.0.0.1/live/session-1" })
        .mockResolvedValueOnce({ sessionId: "session-2", playbackUrl: "http://127.0.0.1/live/session-2" })
        .mockResolvedValueOnce({ sessionId: "session-3", playbackUrl: "http://127.0.0.1/live/session-3" })
      const unrecoverable = vi.fn()

      const switcher = createVodAudioSwitcher({
        handle: handle as any,
        originalSrc: "http://127.0.0.1/tee-token/stream.mkv",
        originalMime: "video/x-matroska",
        sourceUrl: "https://host.example/movie.mkv",
        remuxInputUrl: "http://127.0.0.1/tee-token/stream.mkv",
        getKnownDurationSeconds: () => 100,
        tracks: [trackDefault],
        mountRemuxImmediately: true,
        onRemuxUnrecoverable: unrecoverable,
      })
      await flushMicrotasks()

      // Use up both restart attempts.
      captured.listener?.({ sessionId: "session-0", detail: "died once" })
      await flushMicrotasks()
      captured.listener?.({ sessionId: "session-1", detail: "died twice" })
      await flushMicrotasks()
      expect(unrecoverable).not.toHaveBeenCalled()

      // session-2 outlives the reset window
      await vi.advanceTimersByTimeAsync(60000)

      captured.listener?.({ sessionId: "session-2", detail: "died a third time, well after recovering" })
      await flushMicrotasks()

      expect(unrecoverable).not.toHaveBeenCalled()
      expect(handle.src).toHaveBeenCalledWith(
        expect.objectContaining({ src: "http://127.0.0.1/live/session-3" }),
      )

      switcher.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it("ignores a stall recovery call while a mid-play restart is already in flight", async () => {
    const handle = createFakeHandle()
    const { trackDefault } = makeTracks()
    const captured: { listener: ((payload: { sessionId: string; detail: string }) => void) | null } = { listener: null }
    onVodAudioErrorMock.mockImplementation((listener: (payload: { sessionId: string; detail: string }) => void) => {
      captured.listener = listener
      return () => {}
    })
    startVodAudioRemuxMock.mockResolvedValueOnce({
      sessionId: "session-0",
      playbackUrl: "http://127.0.0.1/live/session-0",
    })
    const restartDeferred = deferred<{ sessionId: string; playbackUrl: string }>()
    startVodAudioRemuxMock.mockReturnValueOnce(restartDeferred.promise)
    const unrecoverable = vi.fn()

    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee-token/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      remuxInputUrl: "http://127.0.0.1/tee-token/stream.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault],
      mountRemuxImmediately: true,
      onRemuxUnrecoverable: unrecoverable,
    })
    await flushMicrotasks()

    // a restart is left unresolved in flight
    captured.listener?.({ sessionId: "session-0", detail: "died mid-play" })
    await flushMicrotasks()
    const registerCallCountWhileInFlight = startVodAudioRemuxMock.mock.calls.length

    // the watchdog's recovery must no-op instead of racing a second register
    switcher.recoverRemuxStall()
    await flushMicrotasks()
    expect(startVodAudioRemuxMock.mock.calls.length).toBe(registerCallCountWhileInFlight)

    restartDeferred.resolve({ sessionId: "session-1", playbackUrl: "http://127.0.0.1/live/session-1" })
    await flushMicrotasks()
    expect(handle.src).toHaveBeenCalledWith(
      expect.objectContaining({ src: "http://127.0.0.1/live/session-1" }),
    )

    switcher.dispose()
  })

  it("isRecovering reflects a mid-play restart in flight and settles once it resolves", async () => {
    const handle = createFakeHandle()
    const { trackDefault } = makeTracks()
    const captured: { listener: ((payload: { sessionId: string; detail: string }) => void) | null } = { listener: null }
    onVodAudioErrorMock.mockImplementation((listener: (payload: { sessionId: string; detail: string }) => void) => {
      captured.listener = listener
      return () => {}
    })
    startVodAudioRemuxMock.mockResolvedValueOnce({
      sessionId: "session-0",
      playbackUrl: "http://127.0.0.1/live/session-0",
    })
    const restartDeferred = deferred<{ sessionId: string; playbackUrl: string }>()
    startVodAudioRemuxMock.mockReturnValueOnce(restartDeferred.promise)

    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee-token/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      remuxInputUrl: "http://127.0.0.1/tee-token/stream.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault],
      mountRemuxImmediately: true,
    })
    await flushMicrotasks()
    expect(switcher.isRecovering()).toBe(false)

    captured.listener?.({ sessionId: "session-0", detail: "died mid-play" })
    await flushMicrotasks()
    expect(switcher.isRecovering()).toBe(true)

    restartDeferred.resolve({ sessionId: "session-1", playbackUrl: "http://127.0.0.1/live/session-1" })
    await flushMicrotasks()
    expect(switcher.isRecovering()).toBe(false)

    switcher.dispose()
  })

  it("recoverRemuxStall no-ops without an active session or outside the mandatory remux path", async () => {
    const handle = createFakeHandle()
    const { trackDefault, trackA } = makeTracks()

    const directSwitcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "https://host.example/movie.mp4",
      originalMime: "video/mp4",
      sourceUrl: "https://host.example/movie.mp4",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault, trackA],
    })
    directSwitcher.recoverRemuxStall()
    expect(startVodAudioRemuxMock).not.toHaveBeenCalled()
    directSwitcher.dispose()

    startVodAudioRemuxMock.mockResolvedValueOnce(null)
    const unrecoverable = vi.fn()
    const remuxSwitcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee-token/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault],
      mountRemuxImmediately: true,
      onRemuxUnrecoverable: unrecoverable,
    })
    await flushMicrotasks()
    // Registration failed, so there is no active session to restart.
    const registerCallCount = startVodAudioRemuxMock.mock.calls.length
    remuxSwitcher.recoverRemuxStall()
    await flushMicrotasks()
    expect(startVodAudioRemuxMock.mock.calls.length).toBe(registerCallCount)

    remuxSwitcher.dispose()
  })

  it("reports an unrecoverable failure when the mandatory remux never registers", async () => {
    const handle = createFakeHandle()
    const { trackDefault } = makeTracks()
    startVodAudioRemuxMock.mockResolvedValueOnce(null)
    const unrecoverable = vi.fn()

    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee-token/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault],
      mountRemuxImmediately: true,
      onRemuxUnrecoverable: unrecoverable,
    })
    await flushMicrotasks()

    expect(unrecoverable).toHaveBeenCalledTimes(1)
    expect(handle.src).not.toHaveBeenCalled()

    switcher.dispose()
  })

  it("still falls back to the original audio mid-play when the container plays natively", async () => {
    const handle = createFakeHandle()
    const { trackDefault, trackA } = makeTracks()
    const captured: { listener: ((payload: { sessionId: string; detail: string }) => void) | null } = { listener: null }
    onVodAudioErrorMock.mockImplementation((listener: (payload: { sessionId: string; detail: string }) => void) => {
      captured.listener = listener
      return () => {}
    })
    startVodAudioRemuxMock.mockResolvedValueOnce({
      sessionId: "session-a",
      playbackUrl: "http://127.0.0.1/live/session-a",
    })
    const unrecoverable = vi.fn()

    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "https://host.example/movie.mp4",
      originalMime: "video/mp4",
      sourceUrl: "https://host.example/movie.mp4",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault, trackA],
      onRemuxUnrecoverable: unrecoverable,
    })

    switcher.source.select("a")
    await flushMicrotasks()

    captured.listener?.({ sessionId: "session-a", detail: "OTHER:ffmpeg exited with exit status: 1" })

    expect(unrecoverable).not.toHaveBeenCalled()
    expect(handle.src).toHaveBeenCalledWith(
      expect.objectContaining({ src: "https://host.example/movie.mp4" }),
    )

    switcher.dispose()
  })

  it("mounts the remux at the session's actual start, falling back to the requested start", async () => {
    for (const [sessionStart, expectedOffset] of [[38.5, 38.5], [undefined, 42]] as const) {
      const handle = createFakeHandle()
      handle.currentTime(42)
      const { trackDefault, trackA } = makeTracks()
      startVodAudioRemuxMock.mockResolvedValueOnce({
        sessionId: "session-offset",
        playbackUrl: "http://127.0.0.1/live/session-offset",
        startSeconds: sessionStart,
      })
      const switcher = createVodAudioSwitcher({
        handle: handle as any,
        originalSrc: "https://host.example/movie.mp4",
        originalMime: "video/mp4",
        sourceUrl: "https://host.example/movie.mp4",
        getKnownDurationSeconds: () => 100,
        tracks: [trackDefault, trackA],
      })
      switcher.source.select("a")
      await flushMicrotasks()
      expect(handle.src).toHaveBeenCalledWith(expect.objectContaining({ timelineOffsetSeconds: expectedOffset }))
      switcher.dispose()
    }
  })

  it("stops a session that resolves after dispose and mutates no further state", async () => {
    const handle = createFakeHandle()
    const { trackDefault, trackA, trackB } = makeTracks()
    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "https://host.example/movie.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault, trackA, trackB],
    })

    const deferredA = deferred<{ sessionId: string; playbackUrl: string }>()
    startVodAudioRemuxMock.mockReturnValueOnce(deferredA.promise)

    switcher.source.select("a")
    const srcCallCountBeforeDispose = handle.src.mock.calls.length
    switcher.dispose()

    deferredA.resolve({ sessionId: "session-a", playbackUrl: "http://127.0.0.1/live/session-a" })
    await flushMicrotasks()

    expect(stopVodAudioRemuxMock).toHaveBeenCalledWith("session-a")
    expect(handle.src.mock.calls.length).toBe(srcCallCountBeforeDispose)
  })

  // register_vod_audio_remux is one session at a time, so disposing during a switch tears the
  // old ffmpeg down and its error must not reach the caller's UI.
  it("detaches its error listener on dispose and reports nothing for a late error on its own session", async () => {
    const handle = createFakeHandle()
    const { trackDefault } = makeTracks()
    const captured: { listener: ((payload: { sessionId: string; detail: string }) => void) | null } = { listener: null }
    const unsubscribe = vi.fn()
    onVodAudioErrorMock.mockImplementation((listener: (payload: { sessionId: string; detail: string }) => void) => {
      captured.listener = listener
      return unsubscribe
    })
    startVodAudioRemuxMock.mockResolvedValueOnce({
      sessionId: "session-old",
      playbackUrl: "http://127.0.0.1/live/session-old",
    })
    const unrecoverable = vi.fn()

    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee-old/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/episode2.mkv",
      remuxInputUrl: "http://127.0.0.1/tee-old/stream.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault],
      mountRemuxImmediately: true,
      onRemuxUnrecoverable: unrecoverable,
    })
    await flushMicrotasks()

    switcher.dispose()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    const srcCallCountAfterDispose = handle.src.mock.calls.length

    // The unlisten round-trip is async on the Tauri side, so a late event can still land after dispose.
    captured.listener?.({ sessionId: "session-old", detail: "OTHER:ffmpeg exited with exit status: 255" })
    await flushMicrotasks()

    expect(unrecoverable).not.toHaveBeenCalled()
    expect(handle.src.mock.calls.length).toBe(srcCallCountAfterDispose)
  })

  it("ignores an error for a foreign session id", async () => {
    const handle = createFakeHandle()
    const { trackDefault } = makeTracks()
    const captured: { listener: ((payload: { sessionId: string; detail: string }) => void) | null } = { listener: null }
    onVodAudioErrorMock.mockImplementation((listener: (payload: { sessionId: string; detail: string }) => void) => {
      captured.listener = listener
      return () => {}
    })
    startVodAudioRemuxMock.mockResolvedValueOnce({
      sessionId: "session-mine",
      playbackUrl: "http://127.0.0.1/live/session-mine",
    })
    const unrecoverable = vi.fn()

    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee-mine/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/episode3.mkv",
      remuxInputUrl: "http://127.0.0.1/tee-mine/stream.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault],
      mountRemuxImmediately: true,
      onRemuxUnrecoverable: unrecoverable,
    })
    await flushMicrotasks()
    const srcCallCountBeforeError = handle.src.mock.calls.length

    captured.listener?.({ sessionId: "session-someone-else", detail: "OTHER:ffmpeg exited with exit status: 8" })
    await flushMicrotasks()

    expect(unrecoverable).not.toHaveBeenCalled()
    expect(handle.src.mock.calls.length).toBe(srcCallCountBeforeError)
    expect(stopVodAudioRemuxMock).not.toHaveBeenCalledWith("session-someone-else")

    switcher.dispose()
  })

  async function setupDecodeError(sessionStarts: number[], durationSeconds = 3000) {
    const handle = createFakeHandle()
    const { trackDefault } = makeTracks()
    sessionStarts.forEach((startSeconds, index) => {
      startVodAudioRemuxMock.mockResolvedValueOnce({
        sessionId: `session-${index}`,
        playbackUrl: `http://127.0.0.1/live/session-${index}`,
        startSeconds,
      })
    })
    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee-token/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      remuxInputUrl: "http://127.0.0.1/tee-token/stream.mkv",
      getKnownDurationSeconds: () => durationSeconds,
      tracks: [trackDefault],
      mountRemuxImmediately: true,
      initialStartSeconds: 20,
    })
    await flushMicrotasks()
    const requestedStart = (call: number) => startVodAudioRemuxMock.mock.calls[call][0].startSeconds
    return { handle, switcher, requestedStart }
  }

  it("recoverDecodeError skips past a damaged section mid-play, but not a decode failure at start", async () => {
    const { handle, switcher, requestedStart } = await setupDecodeError([15, 60])

    // still at the keyframe the session started from: a genuine decode failure, not ours to recover
    handle.currentTime(15)
    expect(switcher.recoverDecodeError("Media failed to decode")).toBe(false)

    handle.currentTime(57)
    expect(switcher.recoverDecodeError("Media failed to decode")).toBe(true)
    await flushMicrotasks()
    expect(stopVodAudioRemuxMock).toHaveBeenCalledWith("session-0")
    expect(requestedStart(1)).toBe(67)

    switcher.dispose()
  })

  it("recoverDecodeError retries with a longer skip when the keyframe landed before the damage", async () => {
    const { handle, switcher, requestedStart } = await setupDecodeError([15, 50, 70])

    handle.currentTime(57)
    expect(switcher.recoverDecodeError("Media failed to decode")).toBe(true)
    await flushMicrotasks()

    // requested 67, resumed at 50, hit the same damage at 57 again
    expect(switcher.recoverDecodeError("Media failed to decode")).toBe(true)
    await flushMicrotasks()
    expect(requestedStart(2)).toBe(77)

    switcher.dispose()
  })

  it("recoverDecodeError keeps the skip when the restart is deferred by a pause", async () => {
    const { handle, switcher, requestedStart } = await setupDecodeError([15, 60])

    handle.currentTime(57)
    handle.emit("pause")
    expect(switcher.recoverDecodeError("Media failed to decode")).toBe(true)
    await flushMicrotasks()
    expect(startVodAudioRemuxMock).toHaveBeenCalledTimes(1)

    handle.emit("play")
    await flushMicrotasks()
    expect(requestedStart(1)).toBe(67)

    switcher.dispose()
  })

  it("recoverDecodeError never skips past the end or backwards", async () => {
    const nearEnd = await setupDecodeError([15, 90], 100)
    nearEnd.handle.currentTime(92)
    nearEnd.switcher.recoverDecodeError("Media failed to decode")
    await flushMicrotasks()
    expect(nearEnd.requestedStart(1)).toBe(95)
    nearEnd.switcher.dispose()

    startVodAudioRemuxMock.mockReset()
    const atEnd = await setupDecodeError([15, 90], 100)
    atEnd.handle.currentTime(98)
    atEnd.switcher.recoverDecodeError("Media failed to decode")
    await flushMicrotasks()
    expect(atEnd.requestedStart(1)).toBe(98)
    atEnd.switcher.dispose()
  })
})

describe("createVodAudioSwitcher.setTracks", () => {
  beforeEach(() => {
    startVodAudioRemuxMock.mockReset()
    stopVodAudioRemuxMock.mockReset()
    onVodAudioErrorMock.mockReset().mockImplementation(() => () => {})
  })

  it("replaces the synthetic default track with the discovered list and marks the currently playing stream active, without remounting", async () => {
    const handle = createFakeHandle()
    const { trackDefault, trackA, trackB } = makeTracks()
    startVodAudioRemuxMock.mockResolvedValueOnce({
      sessionId: "session-initial",
      playbackUrl: "http://127.0.0.1/live/session-initial",
    })

    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      remuxInputUrl: "http://127.0.0.1/tee/stream.mkv",
      getKnownDurationSeconds: () => 100,
      // No tracks yet: the switcher mounts against the synthetic default (audioStreamIndex 0).
      tracks: [],
      mountRemuxImmediately: true,
    })
    await flushMicrotasks()
    const srcCallCountBeforeSetTracks = handle.src.mock.calls.length

    // trackDefault also has audioStreamIndex 0, so it matches what the synthetic default was streaming.
    switcher.setTracks([trackDefault, trackA, trackB])

    const list = switcher.source.list()
    expect(list.map((track) => track.id)).toEqual(["default", "a", "b"])
    expect(list.find((track) => track.active)?.id).toBe("default")
    expect(handle.src.mock.calls.length).toBe(srcCallCountBeforeSetTracks)

    switcher.dispose()
  })

  it("ignores an empty track list", async () => {
    const handle = createFakeHandle()
    startVodAudioRemuxMock.mockResolvedValueOnce({
      sessionId: "session-initial",
      playbackUrl: "http://127.0.0.1/live/session-initial",
    })

    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      remuxInputUrl: "http://127.0.0.1/tee/stream.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [],
      mountRemuxImmediately: true,
    })
    await flushMicrotasks()

    switcher.setTracks([])

    expect(switcher.source.list().map((track) => track.id)).toEqual(["default"])

    switcher.dispose()
  })

  it("is a no-op after dispose", async () => {
    const handle = createFakeHandle()
    const { trackDefault, trackA, trackB } = makeTracks()
    startVodAudioRemuxMock.mockResolvedValueOnce({
      sessionId: "session-initial",
      playbackUrl: "http://127.0.0.1/live/session-initial",
    })

    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      remuxInputUrl: "http://127.0.0.1/tee/stream.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [],
      mountRemuxImmediately: true,
    })
    await flushMicrotasks()
    switcher.dispose()

    switcher.setTracks([trackDefault, trackA, trackB])

    expect(switcher.source.list().map((track) => track.id)).toEqual(["default"])
  })
})

describe("in-flight seek coalescing", () => {
  it("records a target outside the buffer and clears it for an inside-buffer seek", () => {
    expect(nextPendingSeekTarget(400, true)).toBe(400)
    expect(nextPendingSeekTarget(37, false)).toBeNull()
  })

  it("follows up only when the pending target differs by more than a second", () => {
    expect(followUpSeekTarget(400, null)).toBeNull()
    expect(followUpSeekTarget(400, 400.5)).toBeNull()
    expect(followUpSeekTarget(400, 900)).toBe(900)
  })
})

describe("shouldRunStallRecovery", () => {
  it("is suppressed while a switch is in flight or sessionless", () => {
    expect(shouldRunStallRecovery(true, true)).toBe(false)
    expect(shouldRunStallRecovery(false, false)).toBe(false)
    expect(shouldRunStallRecovery(false, true)).toBe(true)
  })
})

describe("nextGoodDurationSeconds", () => {
  it("prefers the known duration", () => {
    expect(nextGoodDurationSeconds(undefined, 7200, 100, 0)).toBe(7200)
  })

  it("falls back to a finite captured duration when the known one is missing", () => {
    expect(nextGoodDurationSeconds(undefined, 0, 5400, 0)).toBe(5400)
    expect(nextGoodDurationSeconds(undefined, undefined, 5400, 0)).toBe(5400)
  })

  it("rejects non-finite, collapsed, or smaller-than-previous captures", () => {
    expect(nextGoodDurationSeconds(undefined, 0, Infinity, 0)).toBeUndefined()
    expect(nextGoodDurationSeconds(undefined, 0, 37, 900)).toBeUndefined()
    expect(nextGoodDurationSeconds(5400, 0, 37, 0)).toBe(5400)
  })
})

function createSeekableHandle(initialBuffered: Array<[number, number]>) {
  const listeners = new Set<() => void>()
  let ranges = initialBuffered
  const mediaEl = {
    currentTime: 0,
    get buffered() {
      return {
        length: ranges.length,
        start: (index: number) => ranges[index][0],
        end: (index: number) => ranges[index][1],
      }
    },
    addEventListener: (_name: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_name: string, listener: () => void) => listeners.delete(listener),
  }
  const handle = { ...createFakeHandle(), getMediaElement: () => mediaEl }
  return {
    handle,
    seekTo(seconds: number) {
      mediaEl.currentTime = seconds
      for (const listener of [...listeners]) listener()
    },
    setBuffered(next: Array<[number, number]>) {
      ranges = next
    },
  }
}

describe("createVodAudioSwitcher in-flight switch", () => {
  beforeEach(() => {
    startVodAudioRemuxMock.mockReset()
    stopVodAudioRemuxMock.mockReset()
    onVodAudioErrorMock.mockReset().mockImplementation(() => () => {})
  })

  async function mountWithSession(fake: ReturnType<typeof createSeekableHandle>) {
    startVodAudioRemuxMock.mockResolvedValueOnce({ sessionId: "s0", playbackUrl: "http://127.0.0.1/live/s0" })
    const { trackDefault } = makeTracks()
    const switcher = createVodAudioSwitcher({
      handle: fake.handle as any,
      originalSrc: "http://127.0.0.1/tee/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      remuxInputUrl: "http://127.0.0.1/tee/stream.mkv",
      getKnownDurationSeconds: () => 1000,
      tracks: [trackDefault],
      mountRemuxImmediately: true,
    })
    await flushMicrotasks()
    fake.seekTo(10)
    return switcher
  }

  it("starts one register for a seek, ignores the clamp seek, and gates recovery while in flight", async () => {
    const fake = createSeekableHandle([[0, 37]])
    const switcher = await mountWithSession(fake)
    const pending = deferred<{ sessionId: string; playbackUrl: string }>()
    startVodAudioRemuxMock.mockReturnValueOnce(pending.promise)

    fake.seekTo(400)
    fake.seekTo(37)
    expect(startVodAudioRemuxMock).toHaveBeenCalledTimes(2)
    expect(switcher.isRecovering()).toBe(true)
    switcher.recoverRemuxStall()
    expect(startVodAudioRemuxMock).toHaveBeenCalledTimes(2)

    pending.resolve({ sessionId: "s1", playbackUrl: "http://127.0.0.1/live/s1" })
    await flushMicrotasks()
    expect(switcher.isRecovering()).toBe(false)
    expect(startVodAudioRemuxMock).toHaveBeenCalledTimes(2)
    switcher.dispose()
  })

  it("resets the in-flight state after a failed register so later seeks work", async () => {
    const fake = createSeekableHandle([[0, 37]])
    const switcher = await mountWithSession(fake)
    startVodAudioRemuxMock.mockResolvedValueOnce(null)
    fake.seekTo(400)
    await flushMicrotasks()
    expect(switcher.isRecovering()).toBe(false)

    startVodAudioRemuxMock.mockResolvedValueOnce({ sessionId: "s2", playbackUrl: "http://127.0.0.1/live/s2" })
    fake.seekTo(800)
    expect(startVodAudioRemuxMock).toHaveBeenCalledTimes(3)
    await flushMicrotasks()
    switcher.dispose()
  })

  it("ignores an empty-buffer clamp seek during a switch instead of following up to 0", async () => {
    const fake = createSeekableHandle([[0, 37]])
    const switcher = await mountWithSession(fake)
    const pending = deferred<{ sessionId: string; playbackUrl: string }>()
    startVodAudioRemuxMock.mockReturnValueOnce(pending.promise)

    fake.seekTo(400)
    fake.setBuffered([])
    fake.seekTo(0)
    pending.resolve({ sessionId: "s1", playbackUrl: "http://127.0.0.1/live/s1" })
    await flushMicrotasks()
    expect(startVodAudioRemuxMock).toHaveBeenCalledTimes(2)
    switcher.dispose()
  })
})

describe("pause intent across remux restarts", () => {
  beforeEach(() => {
    startVodAudioRemuxMock.mockReset()
    stopVodAudioRemuxMock.mockReset()
    onVodAudioErrorMock.mockReset()
  })

  async function setup() {
    const handle = createFakeHandle()
    const captured: { listener?: (payload: { sessionId: string; detail: string }) => void } = {}
    onVodAudioErrorMock.mockImplementation((listener) => {
      captured.listener = listener
      return () => {}
    })
    let sessionCounter = 0
    startVodAudioRemuxMock.mockImplementation(async () => {
      const sessionId = `session-${sessionCounter++}`
      return { sessionId, playbackUrl: `http://127.0.0.1/live/${sessionId}` }
    })
    const { trackDefault } = makeTracks()
    const switcher = createVodAudioSwitcher({
      handle: handle as any,
      originalSrc: "http://127.0.0.1/tee/stream.mkv",
      originalMime: "video/x-matroska",
      sourceUrl: "https://host.example/movie.mkv",
      remuxInputUrl: "http://127.0.0.1/tee/stream.mkv",
      getKnownDurationSeconds: () => 100,
      tracks: [trackDefault],
      mountRemuxImmediately: true,
    })
    await flushMicrotasks()
    handle.play.mockClear()
    return { handle, captured, switcher }
  }

  it("defers the restart while paused and restarts once the user presses play", async () => {
    const { handle, captured, switcher } = await setup()
    handle.emit("pause")
    const srcCallsBefore = handle.src.mock.calls.length
    captured.listener?.({ sessionId: "session-0", detail: "idle" })
    await flushMicrotasks()
    expect(handle.src.mock.calls.length).toBe(srcCallsBefore)
    expect(handle.play).not.toHaveBeenCalled()

    handle.emit("play")
    await flushMicrotasks()
    expect(handle.src).toHaveBeenLastCalledWith(expect.objectContaining({ src: "http://127.0.0.1/live/session-1" }))
    expect(handle.play).toHaveBeenCalled()
    switcher.dispose()
  })

  it("resumes after a premature ended even though the browser paused first", async () => {
    const { handle, switcher } = await setup()
    handle.mediaEl.ended = true
    handle.emit("pause")
    handle.emit("ended")
    switcher.recoverRemuxStall()
    await flushMicrotasks()
    expect(handle.src).toHaveBeenLastCalledWith(expect.objectContaining({ src: "http://127.0.0.1/live/session-1" }))
    expect(handle.play).toHaveBeenCalled()
    switcher.dispose()
  })

  it("lets a pause made during the register win over the earlier intent", async () => {
    const { handle, switcher } = await setup()
    const pendingSession = deferred<{ sessionId: string; playbackUrl: string }>()
    startVodAudioRemuxMock.mockReset().mockReturnValueOnce(pendingSession.promise)
    switcher.recoverRemuxStall()
    handle.emit("pause")
    pendingSession.resolve({ sessionId: "session-9", playbackUrl: "http://127.0.0.1/live/session-9" })
    await flushMicrotasks()
    expect(handle.src).toHaveBeenLastCalledWith(expect.objectContaining({ src: "http://127.0.0.1/live/session-9" }))
    expect(handle.play).not.toHaveBeenCalled()
    handle.emit("play")
    expect(handle.pause).toHaveBeenCalledTimes(1)
    handle.emit("play")
    expect(handle.pause).toHaveBeenCalledTimes(1)
    switcher.dispose()
  })

  it("still undoes an engine autoplay that fires after loadedmetadata", async () => {
    const { handle, switcher } = await setup()
    const pendingSession = deferred<{ sessionId: string; playbackUrl: string }>()
    startVodAudioRemuxMock.mockReset().mockReturnValueOnce(pendingSession.promise)
    switcher.recoverRemuxStall()
    handle.emit("pause")
    pendingSession.resolve({ sessionId: "session-9", playbackUrl: "http://127.0.0.1/live/session-9" })
    await flushMicrotasks()
    handle.emit("loadedmetadata")
    handle.emit("play")
    expect(handle.pause).toHaveBeenCalledTimes(1)
    handle.emit("play")
    expect(handle.pause).toHaveBeenCalledTimes(1)
    switcher.dispose()
  })
})
