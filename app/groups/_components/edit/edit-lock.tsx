'use client'

import { createContext, useContext, useState } from 'react'

/**
 * Whether the open editor's save is in flight, for the sheets that would
 * replace it (add expense, record a payment). They sit outside the edit
 * provider, so it is shared through this small context, above both.
 */
export interface EditLock {
  /** The edit provider reports its editor's state and how to say "wait". */
  set: (saving: boolean, onBlocked: () => void) => void
  /**
   * For a sheet about to take the editor's place: false (and says why)
   * while the editor's save is pending, so its answer still has a form
   * to land on.
   */
  mayReplaceEditor: () => boolean
}

const Ctx = createContext<EditLock | null>(null)

function createLock(): EditLock {
  let saving = false
  let onBlocked = () => {}
  return {
    set: (s, blocked) => {
      saving = s
      onBlocked = blocked
    },
    mayReplaceEditor: () => {
      if (!saving) return true
      onBlocked()
      return false
    },
  }
}

export function EditLockProvider({ children }: { children: React.ReactNode }) {
  const [lock] = useState(createLock)
  return <Ctx.Provider value={lock}>{children}</Ctx.Provider>
}

export function useEditLock() {
  return useContext(Ctx)
}

/** True with no lock (a sheet used on its own). */
export function mayReplaceEditor(lock: EditLock | null): boolean {
  return lock ? lock.mayReplaceEditor() : true
}
