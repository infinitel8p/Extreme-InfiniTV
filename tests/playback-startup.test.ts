/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach } from "vitest"
import { playbackStartingUp } from "@/scripts/lib/playback-startup.ts"

interface VideoProps {
  src?: string
  readyState: number
  paused?: boolean
  autoplay?: boolean
  ended?: boolean
  error?: unknown
  shown?: boolean
}

function addVideo(props: VideoProps): HTMLVideoElement {
  const video = document.createElement("video")
  const define = (name: string, value: unknown) => Object.defineProperty(video, name, { value })
  define("readyState", props.readyState)
  define("currentSrc", props.src ?? "")
  define("paused", props.paused ?? false)
  define("ended", !!props.ended)
  define("error", props.error ?? null)
  define("autoplay", !!props.autoplay)
  define("getClientRects", () => (props.shown === false ? [] : [{}]))
  document.body.appendChild(video)
  return video
}

afterEach(() => {
  document.body.replaceChildren()
})

describe("playbackStartingUp", () => {
  it("is false with no media element or an idle one without a source", () => {
    expect(playbackStartingUp()).toBe(false)
    addVideo({ readyState: 0 })
    expect(playbackStartingUp()).toBe(false)
  })

  it("is true while a visible, playing element has not buffered enough", () => {
    addVideo({ src: "blob:x", readyState: 1 })
    expect(playbackStartingUp()).toBe(true)
  })

  it("is true for an autoplay element that is still paused", () => {
    addVideo({ src: "blob:x", readyState: 0, paused: true, autoplay: true })
    expect(playbackStartingUp()).toBe(true)
  })

  it("ignores a paused preload element, a hidden host and a detached video", () => {
    addVideo({ src: "blob:a", readyState: 1, paused: true })
    addVideo({ src: "blob:b", readyState: 0, shown: false })
    const detached = document.createElement("video")
    Object.defineProperty(detached, "currentSrc", { value: "blob:c" })
    expect(playbackStartingUp()).toBe(false)
  })

  it("is false once playback can continue, or after an error or the end", () => {
    addVideo({ src: "blob:x", readyState: 4 })
    addVideo({ src: "blob:y", readyState: 0, error: new Error("decode") })
    addVideo({ src: "blob:z", readyState: 0, ended: true })
    expect(playbackStartingUp()).toBe(false)
  })
})
