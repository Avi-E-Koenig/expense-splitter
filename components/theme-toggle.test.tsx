import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { THEME_STORAGE_KEY } from '@/lib/theme'
import { ThemeToggle } from './theme-toggle'

function mockOs(dark: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: dark,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  )
}

afterEach(() => vi.unstubAllGlobals())

it('reflects the OS theme until the user chooses', () => {
  mockOs(true)
  render(<ThemeToggle />)
  expect(screen.getByRole('button', { name: 'Dark theme' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(document.documentElement).not.toHaveAttribute('data-theme')
})

it('toggles and persists the choice', async () => {
  mockOs(false)
  const user = userEvent.setup()
  render(<ThemeToggle />)
  const button = screen.getByRole('button', { name: 'Dark theme' })

  await user.click(button)
  expect(button).toHaveAttribute('aria-pressed', 'true')
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

  await user.click(button)
  expect(button).toHaveAttribute('aria-pressed', 'false')
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
})
