/**
 * Renders src/app/icon.svg (written by scripts/build-icon.py) into the files
 * browsers ask for: favicon.ico with 16, 32 and 48 pixel images (PNG inside
 * the ICO, as every current browser reads), and apple-icon.png at 180 pixels,
 * square, since iOS rounds the corners itself. The site has no web manifest,
 * so there are no 192 and 512 pixel icons.
 *
 *   node scripts/build-icon.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'

const svg = readFileSync('src/app/icon.svg', 'utf8')
const square = Buffer.from(svg.replace(' rx="104"', ''))
const png = (buf, size) => sharp(buf, { density: Math.max(72, ((72 * size) / 512) * 4) }).resize(size, size).png({ compressionLevel: 9 }).toBuffer()

const sizes = [16, 32, 48]
const images = await Promise.all(sizes.map((n) => png(Buffer.from(svg), n)))
// ICO: a 6-byte header, a 16-byte entry for each image, then the images.
const header = Buffer.alloc(6)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(images.length, 4)
let offset = 6 + 16 * images.length
const entries = images.map((image, i) => {
  const entry = Buffer.alloc(16)
  entry.writeUInt8(sizes[i], 0)
  entry.writeUInt8(sizes[i], 1)
  entry.writeUInt16LE(1, 4)
  entry.writeUInt16LE(32, 6)
  entry.writeUInt32LE(image.length, 8)
  entry.writeUInt32LE(offset, 12)
  offset += image.length
  return entry
})
writeFileSync('src/app/favicon.ico', Buffer.concat([header, ...entries, ...images]))
writeFileSync('src/app/apple-icon.png', await png(square, 180))
console.log('Wrote src/app/favicon.ico and src/app/apple-icon.png.')
