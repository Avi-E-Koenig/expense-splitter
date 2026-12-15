import { NextRequest } from 'next/server'
import type { Dashboard } from '@/lib/dashboard/read'

const load = vi.hoisted(() => ({
  dashboard: null as unknown,
  userId: 'u1' as string | null,
}))
vi.mock('@/lib/dashboard/queries', () => ({
  loadDashboard: async () => load.dashboard,
  currentUserId: async () => load.userId,
}))
const { GET } = await import('./route')

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const GROUP = id(99)
const expense = (n: number, occurredOn: string, category: string) => ({
  kind: 'expense' as const,
  id: id(500 + n),
  description: `Expense ${n}`,
  payerId: id(1),
  occurredOn,
  createdAt: `${occurredOn}T10:00:00Z`,
  amount: 1000n,
  currency: 'USD' as const,
  groupAmount: 1000n,
  fxRate: '1',
  splitType: 'equal' as const,
  recurring: null,
  notes: null,
  category: { name: category, icon: 'x' },
  splits: [
    { expenseId: id(500 + n), memberId: id(1), share: 1000n, owed: 1000n },
  ],
})
const dashboard = {
  group: { id: GROUP, name: 'Trip to Japan', currency: 'USD' },
  ledgerRevision: '3',
  members: [
    {
      id: id(1),
      name: 'Alex',
      color: '#000',
      sortOrder: 0,
      removed: false,
      isYou: true,
    },
  ],
  balances: null,
  categories: [
    { id: id(100), name: 'Food & Drink' },
    { id: id(101), name: 'Transport' },
  ],
  splitTypes: ['equal'],
  activity: [
    expense(3, '2024-03-25', 'Food & Drink'),
    {
      kind: 'settlement' as const,
      id: id(600),
      from: id(1),
      to: id(1),
      occurredOn: '2024-03-24',
      createdAt: '2024-03-24T10:00:00Z',
      amount: 1n,
      currency: 'USD' as const,
      groupAmount: 1n,
      note: null,
    },
    expense(2, '2024-03-20', 'Transport'),
    expense(1, '2024-02-10', 'Food & Drink'),
  ],
} as unknown as Dashboard

const get = (path: string) =>
  GET(new NextRequest(`http://localhost${path}`), {
    params: Promise.resolve({ id: path.split('/')[2]! }),
  })
const rows = async (res: Response) =>
  (await res.text()).replace(/^﻿/, '').split('\r\n').filter(Boolean)

beforeEach(() => {
  load.dashboard = dashboard
  load.userId = 'u1'
})

describe('GET /groups/[id]/export.csv', () => {
  it('downloads every expense (no settlements), newest first, private and unstored', async () => {
    const res = await get(`/groups/${GROUP}/export.csv`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="trip-to-japan.csv"',
    )
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    const lines = await rows(res)
    expect(lines).toHaveLength(4)
    expect(lines.slice(1).map((l) => l.split(',')[1])).toEqual([
      'Expense 3',
      'Expense 2',
      'Expense 1',
    ])
  })

  it('applies every active filter, as the page does, and names the scope', async () => {
    const res = await get(
      `/groups/${GROUP}/export.csv?from=2024-03-01&to=2024-03-31&category=food+%26+drink`,
    )
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="trip-to-japan_2024-03-01_2024-03-31_filtered.csv"',
    )
    const lines = await rows(res)
    expect(lines.slice(1).map((l) => l.split(',')[1])).toEqual(['Expense 3'])
  })

  it('ignores an inverted date range, as the page does', async () => {
    const res = await get(
      `/groups/${GROUP}/export.csv?from=2024-03-31&to=2024-03-01`,
    )
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="trip-to-japan.csv"',
    )
    expect(await rows(res)).toHaveLength(4)
  })

  it('is a 404 for a malformed id, a group the caller can’t see, or (past the proxy) no session', async () => {
    expect((await get('/groups/not-a-uuid/export.csv')).status).toBe(404)
    load.dashboard = null
    const hidden = await get(`/groups/${GROUP}/export.csv`)
    expect(hidden.status).toBe(404)
    expect(hidden.headers.get('cache-control')).toBe('private, no-store')
    load.dashboard = dashboard
    load.userId = null
    expect((await get(`/groups/${GROUP}/export.csv`)).status).toBe(404)
  })
})
