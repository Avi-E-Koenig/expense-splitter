import { render, screen, within } from '@testing-library/react'
import type { ManagedMember } from './members-manager'
import { ReadOnlySettings } from './read-only-settings'

const member = (over: Partial<ManagedMember>): ManagedMember => ({
  id: 'm1',
  name: 'Alex',
  color: '#6366F1',
  removed: false,
  isYou: false,
  balance: '$0.00',
  settled: true,
  linked: false,
  accountDeleted: false,
  invitePending: false,
  ...over,
})

describe('ReadOnlySettings (a non-owner)', () => {
  it('marks a deleted account in the members list (#28)', () => {
    render(
      <ReadOnlySettings
        group={{ name: 'Flat', description: null, currency: 'USD' }}
        members={[
          member({ id: 'me', name: 'Sam', isYou: true }),
          member({ id: 'm1', name: 'Lee', accountDeleted: true }),
          member({ id: 'm2', name: 'Kai' }),
        ]}
      />,
    )
    const list = within(
      screen.getByRole('region', { name: 'Members' }),
    ).getAllByRole('listitem')
    expect(list.map((li) => li.textContent)).toEqual([
      'SSam (you)',
      'LLee (deleted account)',
      'KKai',
    ])
  })
})
