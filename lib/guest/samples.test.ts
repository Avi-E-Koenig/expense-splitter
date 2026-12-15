import { describe, expect, it } from 'vitest'
import { SAMPLE_ORDER, firstSampleGroup } from './samples'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`

describe('SAMPLE_ORDER', () => {
  it('starts with Trip to Japan, like seed_guest()', () => {
    expect(SAMPLE_ORDER[0]).toBe('grp_japan_2024')
    expect(SAMPLE_ORDER).toHaveLength(5)
  })
})

describe('firstSampleGroup', () => {
  it('picks the earliest sample, whatever order the rows come in', () => {
    expect(
      firstSampleGroup([
        { id: id(1), sample_id: 'grp_camping' },
        { id: id(2), sample_id: 'grp_apt_4b' },
        { id: id(3), sample_id: 'grp_japan_2024' },
      ]),
    ).toBe(id(3))
  })

  it('ignores groups that are not from the sample', () => {
    expect(
      firstSampleGroup([
        { id: id(1), sample_id: null },
        { id: id(2), sample_id: 'grp_unknown' },
        { id: id(3), sample_id: 'grp_birthday' },
      ]),
    ).toBe(id(3))
  })

  it('skips a row whose id is not a UUID', () => {
    expect(
      firstSampleGroup([
        { id: '../x', sample_id: 'grp_japan_2024' },
        { id: 42, sample_id: 'grp_apt_4b' },
        { id: id(5), sample_id: 'grp_camping' },
      ]),
    ).toBe(id(5))
  })

  it('is null when there is no seeded group', () => {
    expect(firstSampleGroup([])).toBeNull()
    expect(firstSampleGroup([{ id: id(1), sample_id: null }])).toBeNull()
  })
})
