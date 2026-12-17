import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import {
  cookieJarClient,
  DUMMY_CAPTCHA_TOKEN,
  hasStack,
  needsStack,
} from './support/auth'
import { signInAs, type Guest } from './support/guest'
import {
  addedMember,
  createdGroup,
  unknownValue,
  valid,
  type Check,
} from '../test/body'

// #123 (docs/fx.md §7, story 110): in a non-USD group the "small balance"
// threshold is 1 USD at a FRESH USD pair; with a stale or missing pair every
// balance is a suggestion. Uses the snapshots dashboard.setup.ts writes
// (support/db.ts seedFxSnapshots): EUR fresh at 0.8 per USD, GBP only in a
// stale snapshot, MXN never. Each group: Sam (you) paid; Kai owes 0.75,
// Lee owes 10.00, in the group's currency. Built through the real RPCs by
// a fresh guest; read-only after that. Chromium only.

let guest: Guest
const groups: Record<'EUR' | 'GBP' | 'MXN', string> = {
  EUR: '',
  GBP: '',
  MXN: '',
}

test.beforeAll(async () => {
  if (!hasStack) return
  const { client, cookies } = cookieJarClient()
  const signIn = await client.auth.signInAnonymously({
    options: { captchaToken: DUMMY_CAPTCHA_TOKEN },
  })
  expect(signIn.error).toBeNull()
  const rpc = async <T>(
    fn: string,
    args: Record<string, unknown>,
    shape: Check<T>,
  ) => {
    const { data, error } = await client.rpc(fn, args)
    expect(error, fn).toBeNull()
    return valid(fn, data, shape)
  }
  const { data: other } = await client
    .from('categories')
    .select('id')
    .is('group_id', null)
    .eq('name', 'Other')
    .single()
  for (const currency of ['EUR', 'GBP', 'MXN'] as const) {
    const group = await rpc(
      'create_group',
      {
        p_request_id: randomUUID(),
        p_name: `Small balances ${currency}`,
        p_description: null,
        p_currency: currency,
        p_owner_name: 'Sam',
        p_avatar_color: '#6366F1',
      },
      createdGroup,
    )
    const member = async (name: string) =>
      (
        await rpc(
          'add_member',
          {
            p_group_id: group.group_id,
            p_request_id: randomUUID(),
            p_name: name,
            p_avatar_color: '#0EA5E9',
          },
          addedMember,
        )
      ).member_id
    const kai = await member('Kai')
    const lee = await member('Lee')
    for (const [amount, who] of [
      ['75', kai],
      ['1000', lee],
    ]) {
      await rpc(
        'save_expense',
        {
          p_group_id: group.group_id,
          p_request_id: randomUUID(),
          p_amount_minor: amount,
          p_currency: currency,
          p_payer_member_id: group.member_id,
          p_participant_ids: [who],
          p_occurred_on: '2026-12-01',
          p_category_id: other!.id,
          p_description: `For ${amount}`,
        },
        unknownValue,
      )
    }
    groups[currency] = group.group_id
  }
  guest = { userId: signIn.data.user!.id, cookies: cookies(), groups: {} }
})

test.beforeEach(needsStack)
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'one engine is enough')
})

async function suggestions(
  page: Page,
  baseURL: string | undefined,
  currency: keyof typeof groups,
) {
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${groups[currency]}`)
  const region = page.getByRole('region', { name: 'Suggested settlements' })
  await expect(region).toBeVisible()
  return region
}

test('a fresh USD rate sets the threshold: under 1 USD is a small balance', async ({
  page,
  baseURL,
}) => {
  const region = await suggestions(page, baseURL, 'EUR')
  // 1 USD = 0.80 EUR: €0.75 is under it, €10.00 isn't.
  await expect(region.getByText('Small balances left')).toBeVisible()
  await expect(region.getByText(/^Under €0\.80 each/)).toBeVisible()
  const small = region.getByRole('list').filter({ hasText: 'Kai' })
  await expect(
    small.getByRole('button', { name: 'Record: Kai pays Sam (you) €0.75' }),
  ).toBeVisible()
  await expect(
    region.getByRole('button', { name: 'Record: Lee pays Sam (you) €10.00' }),
  ).toBeVisible()
})

for (const [currency, why] of [
  ['GBP', 'stale'],
  ['MXN', 'missing'],
] as const) {
  test(`a ${why} USD rate shows every balance as a suggestion (${currency})`, async ({
    page,
    baseURL,
  }) => {
    const region = await suggestions(page, baseURL, currency)
    await expect(region.getByRole('button', { name: /^Record: / })).toHaveCount(
      2,
    )
    await expect(region.getByText('Small balances left')).toBeHidden()
  })
}
