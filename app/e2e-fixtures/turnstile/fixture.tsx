'use client'

import { useRef, useState } from 'react'
import { Turnstile, type TurnstileHandle } from '@/components/turnstile'

export function TurnstileFixture() {
  const [token, setToken] = useState<string | null>(null)
  const [mounted, setMounted] = useState(true)
  const ref = useRef<TurnstileHandle>(null)
  return (
    <>
      <h1 className="text-2xl font-extrabold">Turnstile fixture</h1>
      {mounted && <Turnstile ref={ref} onToken={setToken} action="fixture" />}
      <p>
        Token: <output>{token ?? 'none'}</output>
      </p>
      <button type="button" onClick={() => ref.current?.reset()}>
        Reset
      </button>
      <button type="button" onClick={() => setMounted((m) => !m)}>
        {mounted ? 'Unmount' : 'Mount'}
      </button>
    </>
  )
}
