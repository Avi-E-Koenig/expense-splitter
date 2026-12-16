import { render } from '@testing-library/react'
import { createRememberer, RememberGroup } from './remember-group'

const A = '00000000-0000-4000-8000-0000000000aa'
const B = '00000000-0000-4000-8000-0000000000bb'

/** A post whose responses the test releases one at a time. */
function controlledPost() {
  const calls: { id: string; resolve: (ok: boolean) => void }[] = []
  const post = (id: string) =>
    new Promise<boolean>((resolve) => calls.push({ id, resolve }))
  return { calls, post }
}
const settle = () => new Promise((r) => setTimeout(r, 0))

describe('createRememberer (#51 round 1)', () => {
  it('sends one write at a time and coalesces to the latest group', async () => {
    const { calls, post } = controlledPost()
    const remember = createRememberer(post)
    remember(A)
    remember(B)
    remember(A)
    remember(B)
    await settle()
    // Only A is in flight; nothing else starts until it ends.
    expect(calls.map((c) => c.id)).toEqual([A])
    calls[0]!.resolve(true)
    await settle()
    // Then only the latest, B, once.
    expect(calls.map((c) => c.id)).toEqual([A, B])
    calls[1]!.resolve(true)
    await settle()
    expect(calls).toHaveLength(2)
  })

  it('ends on the latest group even when it equals the one in flight', async () => {
    const { calls, post } = controlledPost()
    const remember = createRememberer(post)
    remember(A)
    await settle()
    remember(B)
    remember(A)
    calls[0]!.resolve(true)
    await settle()
    // A was confirmed and A is wanted again: nothing more to send.
    expect(calls.map((c) => c.id)).toEqual([A])
  })

  it("doesn't resend a group already remembered, but does after a failure", async () => {
    const { calls, post } = controlledPost()
    const remember = createRememberer(post)
    remember(A)
    await settle()
    calls[0]!.resolve(false)
    await settle()
    remember(A)
    await settle()
    expect(calls.map((c) => c.id)).toEqual([A, A])
    calls[1]!.resolve(true)
    await settle()
    remember(A)
    await settle()
    expect(calls).toHaveLength(2)
  })
})

describe('createRememberer: a failure (#102 round 2)', () => {
  it('still sends a group queued behind a failed one', async () => {
    const { calls, post } = controlledPost()
    const remember = createRememberer(post)
    remember(A)
    await settle()
    remember(B)
    calls[0]!.resolve(false)
    await settle()
    expect(calls.map((c) => c.id)).toEqual([A, B])
    calls[1]!.resolve(true)
    await settle()
    expect(calls).toHaveLength(2)
  })
})

describe('RememberGroup', () => {
  it('posts its group as JSON when it mounts', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204 }))
    render(<RememberGroup groupId={B} />)
    await settle()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/last-group',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ groupId: B }),
      }),
    )
    fetchMock.mockRestore()
  })
})
