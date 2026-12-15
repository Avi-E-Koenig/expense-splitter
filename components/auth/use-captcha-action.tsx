'use client'

import { useActionState, useRef, useState } from 'react'
import type { FormState } from '@/app/(account)/actions'
import { Turnstile, type TurnstileHandle } from '@/components/turnstile'

type Action = (prev: FormState, data: FormData) => Promise<FormState>

/**
 * A form action guarded by Turnstile. The token goes in as a hidden
 * captcha_token field; the widget resets after every submit, success or
 * not, because a token is single-use. `ready` is false until a token is
 * in and while a submit runs: bind the submit button's disabled to it.
 */
export function useCaptchaAction(action: Action, name: string) {
  const turnstile = useRef<TurnstileHandle>(null)
  const [token, setToken] = useState<string | null>(null)
  const [state, formAction, pending] = useActionState(
    async (prev: FormState, data: FormData) => {
      try {
        return await action(prev, data)
      } finally {
        turnstile.current?.reset()
      }
    },
    { email: '' },
  )
  const captcha = (
    <>
      <input type="hidden" name="captcha_token" value={token ?? ''} />
      <Turnstile ref={turnstile} onToken={setToken} action={name} />
    </>
  )
  return { state, formAction, pending, ready: !!token && !pending, captcha }
}
