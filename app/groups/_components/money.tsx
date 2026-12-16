import { ArrowDownLeft, ArrowUpRight, Check } from 'lucide-react'
import { avatarTextColor, initials, type Tone } from '@/lib/dashboard/present'

// Money and SignedAmount read the page's number format (#27), so they
// are client components; re-exported here for the existing imports.
export { Money, SignedAmount } from './amount'

export { TONE_TEXT } from '@/lib/dashboard/present'

const TONE_ICON = { owed: ArrowDownLeft, owe: ArrowUpRight, settled: Check }

/** The tone's icon. Decorative: the words beside it carry the meaning. */
export function ToneIcon({
  tone,
  className = 'size-4',
}: {
  tone: Tone
  className?: string
}) {
  const Icon = TONE_ICON[tone]
  return <Icon aria-hidden="true" className={className} strokeWidth={2} />
}

export function Avatar({
  name,
  color,
  size = 'size-6',
}: {
  name: string
  color: string
  size?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex ${size} shrink-0 items-center justify-center rounded-full text-[0.625rem] font-bold`}
      style={{ backgroundColor: color, color: avatarTextColor(color) }}
    >
      {initials(name)}
    </span>
  )
}
