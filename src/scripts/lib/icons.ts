// Canonical Tabler Icons (outline) as SVG strings, for use inside JS-built
// DOM where we can't render the @tabler/icons-svelte components.
//
// Paths copied verbatim from upstream Tabler. Icons render at 1em × 1em so
// they scale with the surrounding font-size - set Tailwind text-* on the
// parent (or a wrapping span) to control size.
//
// If you need a new icon, check `node_modules/@tabler/icons-svelte/icons/<name>.svelte`
// or https://tabler.io/icons.

const wrap = (paths: string): string =>
  '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  paths +
  "</svg>"

export const ICON_TRASH = wrap(
  '<path d="M4 7l16 0" />' +
    '<path d="M10 11l0 6" />' +
    '<path d="M14 11l0 6" />' +
    '<path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12" />' +
    '<path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3" />'
)

export const ICON_PENCIL = wrap(
  '<path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4" />' +
    '<path d="M13.5 6.5l4 4" />'
)

export const ICON_CHECK = wrap('<path d="M5 12l5 5l10 -10" />')

export const ICON_COPY = wrap(
  '<path d="M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667l0 -8.666" />' +
    '<path d="M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1" />'
)

export const ICON_SPARKLES = wrap(
  '<path d="M16 18a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2z" />' +
    '<path d="M16 6a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2z" />' +
    '<path d="M9 18a6 6 0 0 1 6 -6a6 6 0 0 1 -6 -6a6 6 0 0 1 -6 6a6 6 0 0 1 6 6z" />'
)

export const ICON_BOLT = wrap('<path d="M13 3l0 7l6 0l-8 11l0 -7l-6 0l8 -11" />')

export const ICON_X = wrap(
  '<path d="M18 6l-12 12" />' + '<path d="M6 6l12 12" />'
)

export const ICON_INFO = wrap(
  '<path d="M12 9h.01" />' +
    '<path d="M11 12h1v4h1" />' +
    '<path d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0" />'
)

export const ICON_CHEVRON_DOWN = wrap('<path d="M6 9l6 6l6 -6" />')

export const ICON_ALERT_TRIANGLE = wrap(
  '<path d="M12 9v4" />' +
    '<path d="M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.871l-8.106 -13.534a1.914 1.914 0 0 0 -3.274 0z" />' +
    '<path d="M12 16h.01" />'
)

export const ICON_EXTERNAL_LINK = wrap(
  '<path d="M12 6h-6a2 2 0 0 0 -2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-6" />' +
    '<path d="M11 13l9 -9" />' +
    '<path d="M15 4h5v5" />'
)

export const ICON_ASPECT_RATIO = wrap(
  '<path d="M3 7a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-10" />' +
    '<path d="M7 12v-3h3" />' +
    '<path d="M17 12v3h-3" />'
)

export const ICON_ARROW_UP = wrap(
  '<path d="M12 5l0 14" />' + '<path d="M18 11l-6 -6" />' + '<path d="M6 11l6 -6" />'
)

export const ICON_ARROW_DOWN = wrap(
  '<path d="M12 5l0 14" />' + '<path d="M18 13l-6 6" />' + '<path d="M6 13l6 6" />'
)

export const ICON_GRIP_VERTICAL = wrap(
  '<path d="M8 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M8 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M8 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M14 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M14 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M14 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />'
)

export const ICON_DOWNLOAD = wrap(
  '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2" />' +
    '<path d="M7 11l5 5l5 -5" />' +
    '<path d="M12 4l0 12" />'
)

export const ICON_FILE_DOWNLOAD = wrap(
  '<path d="M14 3v4a1 1 0 0 0 1 1h4" />' +
    '<path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z" />' +
    '<path d="M12 17v-6" />' +
    '<path d="M9.5 14.5l2.5 2.5l2.5 -2.5" />'
)

export const ICON_WORLD = wrap(
  '<path d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0" />' +
    '<path d="M3.6 9h16.8" />' +
    '<path d="M3.6 15h16.8" />' +
    '<path d="M11.5 3a17 17 0 0 0 0 18" />' +
    '<path d="M12.5 3a17 17 0 0 1 0 18" />'
)

export const ICON_LINK = wrap(
  '<path d="M9 15l6 -6" />' +
    '<path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464" />' +
    '<path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463" />'
)

export const ICON_FOLDER_PLUS = wrap(
  '<path d="M12 19h-7a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2h4l3 3h7a2 2 0 0 1 2 2v3.5" />' +
    '<path d="M16 19h6" />' +
    '<path d="M19 16v6" />'
)

export const ICON_REPLACE = wrap(
  '<path d="M3 4a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -4" />' +
    '<path d="M15 16a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -4" />' +
    '<path d="M21 11v-3a2 2 0 0 0 -2 -2h-6l3 3m0 -6l-3 3" />' +
    '<path d="M3 13v3a2 2 0 0 0 2 2h6l-3 -3m0 6l3 -3" />'
)

export const ICON_PLAYLIST_ADD = wrap(
  '<path d="M19 8h-14" />' +
    '<path d="M5 12h9" />' +
    '<path d="M11 16h-6" />' +
    '<path d="M15 16h6" />' +
    '<path d="M18 13v6" />'
)

export const ICON_BADGE_CC = wrap(
  '<path d="M3 7a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-10" />' +
    '<path d="M10 10.5a1.5 1.5 0 0 0 -3 0v3a1.5 1.5 0 0 0 3 0" />' +
    '<path d="M17 10.5a1.5 1.5 0 0 0 -3 0v3a1.5 1.5 0 0 0 3 0" />'
)

export const ICON_DOTS = wrap(
  '<path d="M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />'
)

export const ICON_DOTS_VERTICAL = wrap(
  '<path d="M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M11 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M11 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />'
)

export const ICON_CLOCK_EDIT = wrap(
  '<path d="M21 12a9 9 0 1 0 -9.972 8.948c.32 .034 .644 .052 .972 .052" />' +
    '<path d="M12 7v5l2 2" />' +
    '<path d="M18.42 15.61a2.1 2.1 0 0 1 2.97 2.97l-3.39 3.42h-3v-3l3.42 -3.39" />'
)

export const ICON_LANGUAGE = wrap(
  '<path d="M4 5h7" />' +
    '<path d="M9 3v2c0 4.418 -2.239 8 -5 8" />' +
    '<path d="M5 9c0 2.144 2.952 3.908 6.7 4" />' +
    '<path d="M12 20l4 -9l4 9" />' +
    '<path d="M19.1 18h-6.2" />'
)

export const ICON_DICE = wrap(
  '<path d="M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14" />' +
    '<path d="M8 8.5a.5 .5 0 1 0 1 0a.5 .5 0 1 0 -1 0" fill="currentColor" />' +
    '<path d="M15 8.5a.5 .5 0 1 0 1 0a.5 .5 0 1 0 -1 0" fill="currentColor" />' +
    '<path d="M15 15.5a.5 .5 0 1 0 1 0a.5 .5 0 1 0 -1 0" fill="currentColor" />' +
    '<path d="M8 15.5a.5 .5 0 1 0 1 0a.5 .5 0 1 0 -1 0" fill="currentColor" />' +
    '<path d="M11.5 12a.5 .5 0 1 0 1 0a.5 .5 0 1 0 -1 0" fill="currentColor" />'
)

export const ICON_REFRESH = wrap(
  '<path d="M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4" />' +
    '<path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4" />'
)

export const ICON_USER = wrap(
  '<path d="M8 7a4 4 0 1 0 8 0a4 4 0 0 0 -8 0" />' +
    '<path d="M6 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2" />'
)

export const ICON_DEVICE_TV = wrap(
  '<path d="M3 9a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v9a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2l0 -9" />' +
    '<path d="M16 3l-4 4l-4 -4" />'
)

export const ICON_PLAYER_PLAY = wrap('<path d="M7 4v16l13 -8l-13 -8" />')

export const ICON_PLAYER_PAUSE = wrap(
  '<path d="M6 6a1 1 0 0 1 1 -1h2a1 1 0 0 1 1 1v12a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1l0 -12" />' +
    '<path d="M14 6a1 1 0 0 1 1 -1h2a1 1 0 0 1 1 1v12a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1l0 -12" />'
)

export const ICON_PLAYER_STOP = wrap(
  '<path d="M5 7a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2l0 -10" />'
)

export const ICON_REWIND_BACKWARD_30 = wrap(
  '<path d="M19.007 16.466a6 6 0 0 0 -4.007 -10.466h-11" />' +
    '<path d="M12 15.5v3a1.5 1.5 0 0 0 3 0v-3a1.5 1.5 0 0 0 -3 0" />' +
    '<path d="M6 14h1.5a1.5 1.5 0 0 1 0 3h-.5h.5a1.5 1.5 0 0 1 0 3h-1.5" />' +
    '<path d="M7 9l-3 -3l3 -3" />'
)

export const ICON_REWIND_FORWARD_30 = wrap(
  '<path d="M5.007 16.478a6 6 0 0 1 3.993 -10.478h11" />' +
    '<path d="M15 15.5v3a1.5 1.5 0 0 0 3 0v-3a1.5 1.5 0 0 0 -3 0" />' +
    '<path d="M17 9l3 -3l-3 -3" />' +
    '<path d="M9 14h1.5a1.5 1.5 0 0 1 0 3h-.5h.5a1.5 1.5 0 0 1 0 3h-1.5" />'
)

export const ICON_REWIND_BACKWARD_10 = wrap(
  '<path d="M7 9l-3 -3l3 -3" />' +
    '<path d="M15.997 17.918a6.002 6.002 0 0 0 -.997 -11.918h-11" />' +
    '<path d="M6 14v6" />' +
    '<path d="M9 15.5v3a1.5 1.5 0 0 0 3 0v-3a1.5 1.5 0 0 0 -3 0" />'
)

export const ICON_REWIND_FORWARD_10 = wrap(
  '<path d="M17 9l3 -3l-3 -3" />' +
    '<path d="M8 17.918a5.997 5.997 0 0 1 -5 -5.918a6 6 0 0 1 6 -6h11" />' +
    '<path d="M12 14v6" />' +
    '<path d="M15 15.5v3a1.5 1.5 0 0 0 3 0v-3a1.5 1.5 0 0 0 -3 0" />'
)

export const ICON_VOLUME = wrap(
  '<path d="M15 8a5 5 0 0 1 0 8" />' +
    '<path d="M6 15h-2a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1h2l3.5 -4.5a.8 .8 0 0 1 1.5 .5v14a.8 .8 0 0 1 -1.5 .5l-3.5 -4.5" />'
)

export const ICON_VOLUME_OFF = wrap(
  '<path d="M15 8a5 5 0 0 1 1.912 4.934m-1.377 2.602a5 5 0 0 1 -.535 .464" />' +
    '<path d="M17.7 5a9 9 0 0 1 2.362 11.086m-1.676 2.299a9 9 0 0 1 -.686 .615" />' +
    '<path d="M9.069 5.054l.431 -.554a.8 .8 0 0 1 1.5 .5v2m0 4v8a.8 .8 0 0 1 -1.5 .5l-3.5 -4.5h-2a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1h2l1.294 -1.664" />' +
    '<path d="M3 3l18 18" />'
)

export const ICON_PLAYER_TRACK_NEXT = wrap(
  '<path d="M3 5v14l8 -7l-8 -7" />' + '<path d="M14 5v14l8 -7l-8 -7" />'
)

export const ICON_ARROW_LEFT = wrap('<path d="M5 12l14 0" /><path d="M5 12l6 6" /><path d="M5 12l6 -6" />')

export const ICON_SEARCH = wrap(
  '<path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0" />' + '<path d="M21 21l-6 -6" />'
)

export const ICON_STAR = wrap(
  '<path d="M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873z" />'
)

export const ICON_LIST_DETAILS = wrap(
  '<path d="M13 5h8" /><path d="M13 9h5" /><path d="M13 15h8" /><path d="M13 19h5" />' +
    '<path d="M3 4m0 1a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z" />' +
    '<path d="M3 14m0 1a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z" />'
)

export const ICON_PLAYER_TRACK_PREV = wrap(
  '<path d="M21 5v14l-8 -7l8 -7" />' + '<path d="M10 5v14l-8 -7l8 -7" />'
)

export const ICON_PALETTE = wrap(
  '<path d="M12 21a9 9 0 0 1 0 -18c4.97 0 9 3.582 9 8c0 1.06 -.474 2.078 -1.318 2.828c-.844 .75 -1.989 1.172 -3.182 1.172h-2.5a2 2 0 0 0 -1 3.75a1.3 1.3 0 0 1 -1 2.25" />' +
    '<path d="M7.5 10.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M11.5 7.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />' +
    '<path d="M15.5 10.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />'
)

export const ICON_TEXT_SIZE = wrap(
  '<path d="M3 7v-2h13v2" />' +
    '<path d="M10 5v14" />' +
    '<path d="M12 19h-4" />' +
    '<path d="M15 13v-1h6v1" />' +
    '<path d="M18 12v7" />' +
    '<path d="M17 19h2" />'
)

export const ICON_ARROWS_SHUFFLE = wrap(
  '<path d="M18 4l3 3l-3 3" />' +
    '<path d="M18 20l3 -3l-3 -3" />' +
    '<path d="M3 7h3a5 5 0 0 1 5 5a5 5 0 0 0 5 5h5" />' +
    '<path d="M21 7h-5a4.978 4.978 0 0 0 -3 1m-4 8a4.984 4.984 0 0 1 -3 1h-3" />'
)

export const ICON_MAXIMIZE = wrap(
  '<path d="M4 8v-2a2 2 0 0 1 2 -2h2" />' +
    '<path d="M4 16v2a2 2 0 0 0 2 2h2" />' +
    '<path d="M16 4h2a2 2 0 0 1 2 2v2" />' +
    '<path d="M16 20h2a2 2 0 0 0 2 -2v-2" />'
)

export const ICON_MINIMIZE = wrap(
  '<path d="M15 19v-2a2 2 0 0 1 2 -2h2" />' +
    '<path d="M15 5v2a2 2 0 0 0 2 2h2" />' +
    '<path d="M5 15h2a2 2 0 0 1 2 2v2" />' +
    '<path d="M5 9h2a2 2 0 0 0 2 -2v-2" />'
)

export const ICON_ARROWS_MAXIMIZE = wrap(
  '<path d="M16 4l4 0l0 4" />' +
    '<path d="M14 10l6 -6" />' +
    '<path d="M8 20l-4 0l0 -4" />' +
    '<path d="M4 20l6 -6" />' +
    '<path d="M16 20l4 0l0 -4" />' +
    '<path d="M14 14l6 6" />' +
    '<path d="M8 4l-4 0l0 4" />' +
    '<path d="M4 4l6 6" />'
)

export const ICON_ARROWS_MINIMIZE = wrap(
  '<path d="M5 9l4 0l0 -4" />' +
    '<path d="M3 3l6 6" />' +
    '<path d="M5 15l4 0l0 4" />' +
    '<path d="M3 21l6 -6" />' +
    '<path d="M19 9l-4 0l0 -4" />' +
    '<path d="M15 9l6 -6" />' +
    '<path d="M19 15l-4 0l0 4" />' +
    '<path d="M15 15l6 6" />'
)

export const ICON_STACK_2 = wrap(
  '<path d="M12 4l-8 4l8 4l8 -4l-8 -4" />' +
    '<path d="M4 12l8 4l8 -4" />' +
    '<path d="M4 16l8 4l8 -4" />'
)
