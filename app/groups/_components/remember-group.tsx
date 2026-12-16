'use client'

import { useEffect } from 'react'

/**
 * A writer that sends one remember at a time and, when it finishes, only
 * the latest group asked for since: writes can't land out of order, and a
 * burst of visits costs at most two requests. `post` resolves to whether
 * the server stored it; a group already stored isn't sent again.
 */
export function createRememberer(post: (groupId: string) => Promise<boolean>) {
  let stored: string | null = null
  let wanted: string | null = null
  let running = false
  async function drain() {
    running = true
    try {
      while (wanted !== null && wanted !== stored) {
        const id = wanted
        const ok = await post(id).catch(() => false)
        if (ok) stored = id
        // A failed write is retried only by the next visit; a group asked
        // for meanwhile is still sent.
        else if (wanted === id) break
      }
    } finally {
      running = false
    }
  }
  return (groupId: string) => {
    wanted = groupId
    if (!running) void drain()
  }
}

// One per page load: it lives across client-side navigations.
const remember = createRememberer(async (groupId) => {
  const response = await fetch('/api/last-group', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ groupId }),
    keepalive: true,
  })
  return response.ok
})

/**
 * Tells the server this device last visited `groupId` (#51), so the next
 * sign-in lands here. It runs on every mount, Back and Forward from the
 * router cache included. Renders nothing; a failure only loses the hint.
 */
export function RememberGroup({ groupId }: { groupId: string }) {
  useEffect(() => remember(groupId), [groupId])
  return null
}
