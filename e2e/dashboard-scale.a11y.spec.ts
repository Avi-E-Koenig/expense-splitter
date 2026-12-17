import AxeBuilder from '@axe-core/playwright'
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
import { expectNoOverflow } from './support/layout'

// #22 (docs/acceptance.md, story 52): balances stay readable for a full
// group of 20 members, everyone with a non-zero balance and some with long
// names. The group is built once, through the real RPCs, by a fresh guest
// of its own; each width only reloads. Local stack only. Chromium only
// (the config ignores *a11y.spec* elsewhere).
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const COLORS = ['#6366F1', '#0EA5E9', '#F59E0B', '#10B981', '#EF4444']

// The owner plus 19: the database's limit. Long names near the 80-char cap
// mix with short ones.
const NAMES = [
  'Ana',
  'Maximilian Alexander Featherstonehaugh-Montgomery',
  'Bo',
  'Siobhán Ní Bhriain',
  'Wolfgang Amadeus Theophilus Gottlieb Schwarzenegger-Lindqvist',
  'Li Wei',
  'José María',
  'Oluwaseun Adebayo-Okonkwo',
  'Kai',
  'Priyanka Venkataraman',
  'Zoë',
  'Bartholomew Fitzgerald',
  'Mei',
  'Rasmus Kristoffersen',
  'Aiko Tanaka',
  'Hamid',
  'Gwendolyn Ashcombe-Pemberton',
  'Tom',
  'Ngozi',
]

let guest: Guest
let groupId: string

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
  const group = await rpc(
    'create_group',
    {
      p_request_id: randomUUID(),
      p_name: 'Twenty of us',
      p_description: null,
      p_currency: 'USD',
      p_owner_name: 'Owner Person',
      p_avatar_color: COLORS[0],
    },
    createdGroup,
  )
  groupId = group.group_id
  const ids = [group.member_id]
  for (const [i, name] of NAMES.entries()) {
    const added = await rpc(
      'add_member',
      {
        p_group_id: groupId,
        p_request_id: randomUUID(),
        p_name: name,
        p_avatar_color: COLORS[(i + 1) % COLORS.length],
      },
      addedMember,
    )
    ids.push(added.member_id)
  }
  expect(ids).toHaveLength(20)
  const { data: other } = await client
    .from('categories')
    .select('id')
    .is('group_id', null)
    .eq('name', 'Other')
    .single()
  const expense = (
    payer: number,
    among: number[],
    amount: string,
    description: string,
  ) =>
    rpc(
      'save_expense',
      {
        p_group_id: groupId,
        p_request_id: randomUUID(),
        p_amount_minor: amount,
        p_currency: 'USD',
        p_payer_member_id: ids[payer],
        p_participant_ids: among.map((i) => ids[i]),
        p_occurred_on: '2026-12-01',
        p_category_id: other!.id,
        p_description: description,
      },
      unknownValue,
    )
  const everyone = ids.map((_, i) => i)
  // Nobody ends at zero: the owner, 1 and 8 are owed; everyone else owes.
  await expense(0, everyone, '200000', 'Cabin for everyone')
  await expense(1, [1, 2, 3, 4, 5, 6, 7], '33333', 'Groceries')
  await expense(8, [0, ...everyone.slice(8)], '1234567', 'Boat hire')
  guest = { userId: signIn.data.user!.id, cookies: cookies(), groups: {} }
})

test.beforeEach(needsStack)

async function open(page: Page, baseURL: string | undefined) {
  await signInAs(page.context(), baseURL, guest)
  await page.goto(`/groups/${groupId}`)
  await expect(
    page.getByRole('heading', { level: 1, name: 'Twenty of us' }),
  ).toBeVisible()
}

for (const scheme of ['light', 'dark'] as const) {
  test(`20 members: every balance readable at each width (${scheme})`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000)
    await open(page, baseURL)
    await page.emulateMedia({ colorScheme: scheme })
    for (const width of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      await page.reload()
      const balances = page.getByRole('region', { name: 'Member balances' })
      const rows = balances.getByRole('listitem')
      await expect(rows).toHaveCount(20)
      // Every row names its member and shows a signed amount, never
      // "settled up".
      for (const row of await rows.all()) {
        await expect(row).toBeVisible()
        await expect(row).toContainText(/[−+]\$[\d,]+\.\d\d/)
        await expect(row).not.toContainText('settled up')
      }
      await expect(balances).toContainText(
        'Wolfgang Amadeus Theophilus Gottlieb Schwarzenegger-Lindqvist',
      )
      await expect(
        page.getByRole('region', { name: 'Suggested settlements' }),
      ).toBeVisible()
      // For review: the header as it renders at this width.
      await test.info().attach(`header ${scheme} ${width}px`, {
        body: await page.locator('main header').first().screenshot(),
        contentType: 'image/png',
      })
      await expectNoOverflow(page, `${scheme} ${width}px`)
      const { violations } = await new AxeBuilder({ page })
        .withTags(TAGS)
        .analyze()
      expect(violations, `${scheme} ${width}px`).toEqual([])
    }
  })
}
