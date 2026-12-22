# Fonts

The site is set in one family, **DM Sans** (SIL Open Font License 1.1),
loaded from `@fontsource-variable/dm-sans` through `next/font/local`
(`src/app/fonts.ts`):

- `dm-sans-latin-opsz-normal.woff2` (61 KB) is the variable cut with the
  optical-size axis (9–40), so headlines get the tighter display shapes and
  small text the sturdier text shapes; the browser picks the size. It is
  preloaded with a metric-matched Arial fallback, so text does not jump when
  it arrives. The site uses weights 400 and 500 only.
- The italic (74 KB) is not preloaded; pages fetch it only when they show
  italics.
- Latin Extended and Vietnamese come from the package's stylesheet
  (`@fontsource-variable/dm-sans/opsz.css`), imported in the root layout, and
  download only when a page uses those characters.
- Arabic text uses Noto Naskh Arabic (`@fontsource/noto-naskh-arabic`).

Code samples use the reader's system monospace font; nothing is downloaded
for them.

The content security policy allows fonts from the site itself only, so a
font must be bundled this way, never linked from a font service.

## Characters the Latin file lacks

The package's stylesheet declares the Latin file for a `unicode-range` wider
than its glyphs. When a page shows one of the missing characters, the browser
downloads the package's copy of the Latin file only to find the glyph missing
there too. So the interface draws its marks (the diamonds, the menu icon) as
SVG instead of typing them.
