import { ImageResponse } from 'next/og'
import { SITE_NAME } from '@/lib/seo'
import { HERO_SUBHEAD, HERO_TITLE } from './copy'

// The link-preview card for opengraph-image and twitter-image: the hero's
// own headline and subhead on the dark brand surface (starter/tokens.css).
// Generated at build time; the default font avoids a font fetch.
export const OG_SIZE = { width: 1200, height: 630 }
export const OG_ALT = `${SITE_NAME}: ${HERO_TITLE}`

export function ogCard(): ImageResponse {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 72,
        background: '#0a0d13',
        color: '#e7ebf2',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        <div
          style={{
            width: 56,
            height: 56,
            borderRadius: 12,
            background: '#5b8def',
          }}
        />
        <div style={{ fontSize: 36, fontWeight: 700 }}>{SITE_NAME}</div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
        <div style={{ fontSize: 76, fontWeight: 800, lineHeight: 1.05 }}>
          {HERO_TITLE}
        </div>
        <div style={{ fontSize: 30, lineHeight: 1.4, color: '#8b94a6' }}>
          {HERO_SUBHEAD}
        </div>
      </div>
    </div>,
    OG_SIZE,
  )
}
