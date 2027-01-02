const HAVE_FUTURE_DATA = 3

function isShown(video: HTMLVideoElement): boolean {
  return video.isConnected && video.getClientRects().length > 0
}

/** True while a visible video is trying to play but has not buffered enough yet. */
export function playbackStartingUp(): boolean {
  if (typeof document === "undefined") return false
  for (const video of Array.from(document.querySelectorAll("video"))) {
    if (!video.currentSrc && !video.src) continue
    if (video.error || video.ended) continue
    if (video.paused && !video.autoplay) continue
    if (video.readyState >= HAVE_FUTURE_DATA) continue
    if (isShown(video)) return true
  }
  return false
}
