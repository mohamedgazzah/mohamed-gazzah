import localFont from 'next/font/local'

/**
 * Self-hosted fonts (no request to Google). The Latin files load through
 * next/font with metric-matched fallbacks; other scripts (Latin Extended)
 * come from the @fontsource stylesheet in the root layout and download only
 * when a page uses them.
 *
 * DM Sans for everything, in its variable cut with the optical-size axis
 * (9–40): headlines get the tighter display shapes and small text the
 * sturdier text shapes, as the browser picks the size automatically.
 * Weights 400 and 500 only. 61 KB.
 */
export const dmSans = localFont({
  src: '../../node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-opsz-normal.woff2',
  weight: '100 1000',
  style: 'normal',
  display: 'swap',
  variable: '--font-dm-sans',
  adjustFontFallback: 'Arial',
})

// Italics (emphasis, cited titles) use var(--typeface-italic). Not preloaded:
// few pages use italics, and those fetch it only when they do.
export const dmSansItalic = localFont({
  src: '../../node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-opsz-italic.woff2',
  weight: '100 1000',
  style: 'italic',
  display: 'swap',
  preload: false,
  variable: '--font-dm-sans-italic',
  adjustFontFallback: 'Arial',
})
