import { OG_ALT, OG_SIZE, ogCard } from './_landing/og-card'

// Next reads these exports statically, so each image file declares them.
export const alt = OG_ALT
export const size = OG_SIZE
export const contentType = 'image/png'

export default function Image() {
  return ogCard()
}
