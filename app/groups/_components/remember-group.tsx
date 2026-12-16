'use client'

import { useEffect } from 'react'

/**
 * Tells the server this device last visited `groupId` (#51), so the next
 * sign-in lands here. Renders nothing; a failure only loses the hint.
 */
export function RememberGroup({ groupId }: { groupId: string }) {
  useEffect(() => {
    void fetch('/api/last-group', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ groupId }),
      keepalive: true,
    }).catch(() => {})
  }, [groupId])
  return null
}
