// Pure geometry for the /epg programme guide.

// Must match the landscape-phone custom variant in global.css.
export const LANDSCAPE_PHONE_QUERY = "(orientation: landscape) and (max-height: 500px)"

export function channelColumnWidth(viewportWidth: number): number {
  return Math.min(240, Math.max(116, Math.round(viewportWidth * 0.34)))
}

export function isCompactChannelColumn(columnWidth: number): boolean {
  return columnWidth < 200
}

export function guideRowHeight(densityFactor: number, landscapePhone: boolean): number {
  const height = Math.max(44, Math.round(64 * densityFactor))
  return landscapePhone ? Math.min(height, 52) : height
}
