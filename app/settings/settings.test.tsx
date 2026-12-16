import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeSync } from '@/components/theme-sync'
import {
  DEFAULT_PREFERENCES,
  type Preferences,
} from '@/lib/preferences/contract'
import { chooseTheme, THEME_STORAGE_KEY } from '@/lib/theme'
import { changedFields, SettingsForm } from './_components/settings-form'

const action = vi.hoisted(() => ({ savePreferencesAction: vi.fn() }))
vi.mock('@/app/settings/actions', () => action)
vi.mock('./actions', () => action)

beforeEach(() => {
  action.savePreferencesAction.mockReset()
  localStorage.clear()
  sessionStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  )
})
afterEach(() => vi.unstubAllGlobals())

const saved = (p: Partial<Preferences>) => ({
  status: 'saved',
  preferences: { ...DEFAULT_PREFERENCES, ...p },
})

function renderForm(
  initial: Preferences = DEFAULT_PREFERENCES,
  disabled = false,
) {
  render(
    <SettingsForm
      initial={initial}
      currencies={['USD', 'EUR', 'JPY']}
      autoLocale="de-DE"
      disabled={disabled}
    />,
  )
}

describe('changedFields', () => {
  it('only what differs; a cleared currency is an explicit null', () => {
    const base: Preferences = { ...DEFAULT_PREFERENCES, defaultCurrency: 'EUR' }
    expect(changedFields(base, base)).toEqual({})
    expect(changedFields(base, { ...base, theme: 'dark' })).toEqual({
      theme: 'dark',
    })
    expect(changedFields(base, { ...base, defaultCurrency: null })).toEqual({
      defaultCurrency: null,
    })
  })
})

describe('SettingsForm', () => {
  it('shows each number format with a sample of itself', () => {
    renderForm()
    expect(
      screen.getByRole('radio', { name: /^Automatic.*1\.234,56\s\$$/ }),
    ).toBeChecked()
    expect(
      screen.getByRole('radio', { name: /^1,234\.56 \$1,234\.56$/ }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('radio', { name: /^1'234\.56 \$\s?1[’']234\.56$/ }),
    ).toBeInTheDocument()
  })

  it('samples follow the chosen default currency', async () => {
    renderForm()
    await userEvent.selectOptions(
      screen.getByLabelText('Default currency'),
      'JPY',
    )
    expect(
      screen.getByRole('radio', { name: /^1,234\.56 ¥1,235$/ }),
    ).toBeInTheDocument()
  })

  it('saves only what changed, and applies a saved theme', async () => {
    action.savePreferencesAction.mockResolvedValue(saved({ theme: 'dark' }))
    renderForm()
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(action.savePreferencesAction).toHaveBeenCalledWith({
      p_default_currency: null,
      p_number_format: null,
      p_theme: 'dark',
    })
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Settings saved.',
    )
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it("clearing the default currency sends ''", async () => {
    action.savePreferencesAction.mockResolvedValue(saved({}))
    renderForm({ ...DEFAULT_PREFERENCES, defaultCurrency: 'EUR' })
    await userEvent.selectOptions(screen.getByLabelText('Default currency'), '')
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(action.savePreferencesAction).toHaveBeenCalledWith({
      p_default_currency: '',
      p_number_format: null,
      p_theme: null,
    })
  })

  it('nothing changed: says so, without a call', async () => {
    renderForm()
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(screen.getByRole('status')).toHaveTextContent('no changes')
    expect(action.savePreferencesAction).not.toHaveBeenCalled()
  })

  it('a refusal or an unknown outcome is an alert; the form keeps the choice', async () => {
    action.savePreferencesAction.mockResolvedValueOnce({
      status: 'rejected',
      code: 'UNSUPPORTED_CURRENCY',
      message: "That currency isn't supported.",
    })
    action.savePreferencesAction.mockResolvedValueOnce({ status: 'unknown' })
    renderForm()
    await userEvent.click(screen.getByRole('radio', { name: 'Light' }))
    const button = screen.getByRole('button', { name: 'Save settings' })
    await userEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "That currency isn't supported.",
    )
    await userEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "couldn't confirm",
    )
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
    // Not applied: nothing was confirmed.
    expect(document.documentElement).not.toHaveAttribute('data-theme')
  })

  it('disabled: no control or button can be used', () => {
    renderForm(DEFAULT_PREFERENCES, true)
    expect(screen.getByLabelText('Default currency')).toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled()
  })
})

describe('ThemeSync', () => {
  it("applies the profile's theme once per session, then saves toggles", () => {
    action.savePreferencesAction.mockResolvedValue(saved({}))
    const { unmount } = render(<ThemeSync theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')

    chooseTheme('light')
    expect(action.savePreferencesAction).toHaveBeenCalledWith({
      p_default_currency: null,
      p_number_format: null,
      p_theme: 'light',
    })
    unmount()

    // Same session: the device's own choice (light) stands.
    render(<ThemeSync theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
  })

  it('without a readable profile it does nothing, and toggles stay local', () => {
    render(<ThemeSync theme={null} />)
    chooseTheme('dark')
    expect(action.savePreferencesAction).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('theme-synced')).toBeNull()
  })
})
