// Regenerates app/favicon.ico from app/icon.svg. Run after changing the
// SVG mark:   node scripts/make-favicon.mjs
//
// Chromium (Playwright, already a dev dependency) renders the SVG at each
// size, and the PNGs are packed into an ICO container (PNG-in-ICO,
// supported by every current browser). Nothing is downloaded.
import { readFile, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const SIZES = [16, 32, 48]
const root = new URL('../', import.meta.url)

/** ICO = 6-byte header + one 16-byte entry per image + the PNG bytes. */
export function packIco(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(images.length, 4)
  let offset = 6 + 16 * images.length
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0) // width
    entry.writeUInt8(size >= 256 ? 0 : size, 1) // height
    entry.writeUInt8(0, 2) // palette colours
    entry.writeUInt8(0, 3) // reserved
    entry.writeUInt16LE(1, 4) // colour planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += png.length
    return entry
  })
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)])
}

async function main() {
  const svg = await readFile(new URL('app/icon.svg', root), 'utf8')
  const browser = await chromium.launch()
  try {
    const images = []
    for (const size of SIZES) {
      const page = await browser.newPage({
        viewport: { width: size, height: size },
      })
      await page.setContent(
        `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
      )
      const png = await page.screenshot({ omitBackground: true })
      images.push({ size, png })
      await page.close()
    }
    await writeFile(new URL('app/favicon.ico', root), packIco(images))
    console.log(`app/favicon.ico: ${SIZES.join(', ')} px`)
  } finally {
    await browser.close()
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
