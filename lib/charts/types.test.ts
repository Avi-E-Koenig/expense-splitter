// @vitest-environment node
// The dashboard's own rows must pass into the charts unchanged.
import { expectTypeOf } from 'vitest'
import type { ActivityItem, Member } from '@/lib/dashboard/rows'
import type { ChartActivity, ChartMember } from './types'

it('accepts the dashboard rows as chart input', () => {
  expectTypeOf<ActivityItem>().toExtend<ChartActivity>()
  expectTypeOf<Member>().toExtend<ChartMember>()
})
