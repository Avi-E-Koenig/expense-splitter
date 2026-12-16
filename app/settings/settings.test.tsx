import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeSync } from '@/components/theme-sync'
import {
  DEFAULT_PREFERENCES,
  type Preferences,
} from '@/lib/preferences/contract'
import { chooseTheme, THEME_STORAGE_KEY } from '@/lib/theme'
import { reconcileWhenIdle } from '@/lib/theme-writes'
import {
  AccountSettingsForm,
  changedFields,
  pendingChanges,
  reconcile,
  SettingsForm,
} from './_components/settings-form'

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
      userId="u1"
      initial={initial}
      stored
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
    expect(action.savePreferencesAction).toHaveBeenCalledWith('u1', {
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
    expect(action.savePreferencesAction).toHaveBeenCalledWith('u1', {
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

  it.each([
    ['UNSUPPORTED_CURRENCY', () => screen.getByLabelText('Default currency')],
    [
      'NUMBER_FORMAT_INVALID',
      () => screen.getByRole('radio', { name: /^1\.234,56/ }),
    ],
    ['THEME_INVALID', () => screen.getByRole('radio', { name: 'Dark' })],
  ])(
    'a %s refusal focuses its control once enabled again',
    async (code, control) => {
      action.savePreferencesAction.mockResolvedValueOnce({
        status: 'rejected',
        code,
        message: 'Refused.',
      })
      renderForm()
      await userEvent.selectOptions(
        screen.getByLabelText('Default currency'),
        'EUR',
      )
      await userEvent.click(screen.getByRole('radio', { name: /^1\.234,56/ }))
      await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
      await userEvent.click(
        screen.getByRole('button', { name: 'Save settings' }),
      )
      expect(await screen.findByRole('alert')).toHaveTextContent('Refused.')
      expect(control()).toBeEnabled()
      expect(control()).toHaveFocus()
      expect(control()).toHaveAccessibleDescription(/Refused\./)
    },
  )

  it('a refusal with no field (or an unknown outcome) leaves focus alone', async () => {
    action.savePreferencesAction.mockResolvedValueOnce({ status: 'unknown' })
    renderForm()
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    const button = screen.getByRole('button', { name: 'Save settings' })
    await userEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "couldn't confirm",
    )
    expect(
      screen.getByRole('radio', { name: 'Dark' }),
    ).not.toHaveAccessibleDescription()
  })

  it('both live regions are mounted, empty, before any message', () => {
    renderForm()
    const status = screen.getByRole('status')
    expect(status).toBeEmptyDOMElement()
    expect(status).toHaveAttribute('aria-live', 'polite')
    expect(status).toHaveAttribute('aria-atomic', 'true')
    expect(status.className).toContain('empty:sr-only')
    expect(status.className).not.toContain('hidden')
    const alert = screen.getByRole('alert')
    expect(alert).toBeEmptyDOMElement()
    expect(alert.className).toContain('empty:sr-only')
  })

  it('disabled: no control or button can be used', () => {
    renderForm(DEFAULT_PREFERENCES, true)
    expect(screen.getByLabelText('Default currency')).toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled()
  })
})

describe('SettingsForm: unconfirmed saves and refreshed preferences', () => {
  it('a lost save is resent even after going back to the saved value', async () => {
    action.savePreferencesAction.mockResolvedValueOnce({ status: 'unknown' })
    renderForm()
    const select = screen.getByLabelText('Default currency')
    await userEvent.selectOptions(select, 'EUR')
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "couldn't confirm",
    )
    // Back to the original: the lost EUR may have committed, so this is
    // still a change to send.
    action.savePreferencesAction.mockResolvedValueOnce(saved({}))
    await userEvent.selectOptions(select, '')
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(action.savePreferencesAction).toHaveBeenLastCalledWith('u1', {
      p_default_currency: '',
      p_number_format: null,
      p_theme: null,
    })
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Settings saved.',
    )
    // Confirmed: now nothing is pending.
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(screen.getByRole('status')).toHaveTextContent('no changes')
  })

  it('is locked while saving', async () => {
    let answer: (v: unknown) => void = () => {}
    action.savePreferencesAction.mockReturnValueOnce(
      new Promise((r) => (answer = r)),
    )
    renderForm()
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(screen.getByRole('radio', { name: 'Light' })).toBeDisabled()
    expect(screen.getByLabelText('Default currency')).toBeDisabled()
    answer(saved({ theme: 'dark' }))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Settings saved.',
    )
    expect(screen.getByRole('radio', { name: 'Light' })).toBeEnabled()
  })

  it('newer saved preferences fill untouched fields and keep edits', async () => {
    const props = {
      userId: 'u1',
      currencies: ['USD', 'EUR'] as const,
      autoLocale: 'en-US',
      disabled: false,
      stored: true,
    }
    const { rerender } = render(
      <SettingsForm {...props} initial={DEFAULT_PREFERENCES} />,
    )
    // An unsaved edit to the number format.
    await userEvent.click(screen.getByRole('radio', { name: /^1\.234,56/ }))
    // The header toggle saved Dark meanwhile; the page refreshed.
    rerender(
      <SettingsForm
        {...props}
        initial={{ ...DEFAULT_PREFERENCES, theme: 'dark' }}
      />,
    )
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(screen.getByRole('radio', { name: /^1\.234,56/ })).toBeChecked()
    // Dark is now the baseline: only the format is sent.
    action.savePreferencesAction.mockResolvedValueOnce(
      saved({ theme: 'dark', numberFormat: '1.234,56' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(action.savePreferencesAction).toHaveBeenCalledWith('u1', {
      p_default_currency: null,
      p_number_format: '1.234,56',
      p_theme: null,
    })
  })
})

describe('SettingsForm: no profiles row yet', () => {
  function renderNew() {
    render(
      <SettingsForm
        userId="u1"
        initial={DEFAULT_PREFERENCES}
        stored={false}
        currencies={['USD', 'EUR']}
        autoLocale="en-US"
        disabled={false}
      />,
    )
  }

  it("shows this device's theme, and the first save keeps it", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    document.documentElement.setAttribute('data-theme', 'dark')
    action.savePreferencesAction.mockResolvedValueOnce(
      saved({ defaultCurrency: 'EUR', theme: 'dark' }),
    )
    renderNew()
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    // Only the currency is edited: the theme in effect is sent with it.
    await userEvent.selectOptions(
      screen.getByLabelText('Default currency'),
      'EUR',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(action.savePreferencesAction).toHaveBeenCalledWith('u1', {
      p_default_currency: 'EUR',
      p_number_format: null,
      p_theme: 'dark',
    })
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Settings saved.',
    )
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('choosing only System there is saved as System and clears the local choice', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    document.documentElement.setAttribute('data-theme', 'dark')
    action.savePreferencesAction.mockResolvedValueOnce(saved({}))
    renderNew()
    // No other edit: System equals the default baseline, but it isn't
    // what this device shows, so it must still be sent.
    await userEvent.click(screen.getByRole('radio', { name: /^System/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(action.savePreferencesAction).toHaveBeenCalledWith('u1', {
      p_default_currency: null,
      p_number_format: null,
      p_theme: 'system',
    })
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Settings saved.',
    )
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
    expect(document.documentElement).not.toHaveAttribute('data-theme')
  })

  it('a slow save never undoes a header toggle made while it was pending', async () => {
    let answer!: (v: unknown) => void
    action.savePreferencesAction
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      .mockResolvedValue(saved({ theme: 'dark' }))
    render(
      <>
        <ThemeSync userId="u1" theme="system" />
        <SettingsForm
          userId="u1"
          initial={DEFAULT_PREFERENCES}
          stored
          currencies={['USD', 'EUR']}
          autoLocale="en-US"
          disabled={false}
        />
      </>,
    )
    await userEvent.selectOptions(
      screen.getByLabelText('Default currency'),
      'EUR',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    // The header toggle, while the currency save is pending.
    act(() => chooseTheme('dark'))
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    // The older save answers with the row as it was then (System).
    await act(async () => answer(saved({ defaultCurrency: 'EUR' })))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Settings saved.',
    )
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('no local choice: System, and nothing to save until something changes', async () => {
    renderNew()
    expect(screen.getByRole('radio', { name: /^System/ })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(screen.getByRole('status')).toHaveTextContent('no changes')
    expect(action.savePreferencesAction).not.toHaveBeenCalled()
  })
})

describe('AccountSettingsForm', () => {
  it("a late answer for account A never applies A's theme after B signs in", async () => {
    let answer!: (v: unknown) => void
    action.savePreferencesAction.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    const props = {
      initial: DEFAULT_PREFERENCES,
      stored: true,
      currencies: ['USD', 'EUR'] as const,
      autoLocale: 'en-US',
      disabled: false,
    }
    const { rerender } = render(<AccountSettingsForm userId="a" {...props} />)
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    // B signs in while A's save is pending: a fresh form for B.
    rerender(<AccountSettingsForm userId="b" {...props} />)
    await act(async () => answer(saved({ theme: 'dark' })))
    expect(document.documentElement).not.toHaveAttribute('data-theme')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
    // A's write settled: a read for A is no longer held back.
    const run = vi.fn()
    reconcileWhenIdle('a', run)
    expect(run).toHaveBeenCalledOnce()
  })

  it('another account after a refresh: a fresh form, A’s draft is never saved as B’s', async () => {
    const props = {
      currencies: ['USD', 'EUR'] as const,
      autoLocale: 'en-US',
      disabled: false,
      stored: true,
    }
    const { rerender } = render(
      <AccountSettingsForm
        {...props}
        userId="u1"
        initial={DEFAULT_PREFERENCES}
      />,
    )
    // An unsaved edit, and an unconfirmed one, as account A.
    action.savePreferencesAction.mockResolvedValueOnce({ status: 'unknown' })
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await screen.findByRole('alert')
    await userEvent.selectOptions(
      screen.getByLabelText('Default currency'),
      'EUR',
    )

    // The page refreshes signed in as B, whose saved prefs are the defaults.
    rerender(
      <AccountSettingsForm
        {...props}
        userId="u2"
        initial={DEFAULT_PREFERENCES}
      />,
    )
    expect(
      screen.getByRole('radio', { name: 'System (follows your device)' }),
    ).toBeChecked()
    expect(screen.getByLabelText('Default currency')).toHaveValue('')
    expect(screen.getByRole('alert')).toBeEmptyDOMElement()
    action.savePreferencesAction.mockClear()
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(screen.getByRole('status')).toHaveTextContent('no changes')
    expect(action.savePreferencesAction).not.toHaveBeenCalled()
  })
})

describe('pendingChanges and reconcile', () => {
  const base = DEFAULT_PREFERENCES
  it('unconfirmed fields are sent with their current value', () => {
    expect(pendingChanges(base, base, new Set(['defaultCurrency']))).toEqual({
      defaultCurrency: null,
    })
  })
  it('an unconfirmed field keeps its value through a refresh', () => {
    const form = { ...base, theme: 'dark' as const }
    const next = { ...base, theme: 'light' as const }
    // theme was sent (unconfirmed) and then put back to the saved value.
    expect(reconcile(base, base, next, new Set(['theme']))).toEqual(base)
    expect(reconcile(form, base, next, new Set())).toEqual(form)
    expect(reconcile(base, base, next, new Set())).toEqual(next)
  })
})

describe('ThemeSync', () => {
  it("applies the account's saved theme on every fresh read, and saves toggles", async () => {
    action.savePreferencesAction.mockResolvedValue(saved({}))
    const { unmount } = render(<ThemeSync userId="u1" theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')

    chooseTheme('light')
    expect(action.savePreferencesAction).toHaveBeenCalledWith('u1', {
      p_default_currency: null,
      p_number_format: null,
      p_theme: 'light',
    })
    await act(async () => {}) // the save is answered
    unmount()

    // A reload (same tab, same session) whose read says dark: another
    // device changed it, so it applies here too.
    render(<ThemeSync userId="u1" theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  })

  it("a read that arrives while a toggle is still saving doesn't undo it", async () => {
    let answer!: (v: unknown) => void
    action.savePreferencesAction.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    const { rerender } = render(<ThemeSync userId="u1" theme="dark" />)
    chooseTheme('light')
    // An older read (still dark) re-renders the layout mid-save.
    rerender(<ThemeSync userId="u1" theme={null} />)
    rerender(<ThemeSync userId="u1" theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')

    // Answered: the next fresh read is reconciled again.
    await act(async () => answer(saved({ theme: 'light' })))
    rerender(<ThemeSync userId="u1" theme="light" />)
    rerender(<ThemeSync userId="u1" theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  })

  it("another account's pending toggle never holds back this account's read", async () => {
    let answer!: (v: unknown) => void
    action.savePreferencesAction.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    const { rerender } = render(<ThemeSync userId="a" theme="dark" />)
    chooseTheme('light') // A's write is unresolved
    // B signs in: B's saved dark applies at once.
    rerender(<ThemeSync userId="b" theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    // A's write settles (failed): nothing of A's is reapplied on B's page.
    await act(async () => answer({ status: 'unknown' }))
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  })

  it('a read deferred behind a failed toggle runs when it settles', async () => {
    let answer!: (v: unknown) => void
    action.savePreferencesAction.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    const { rerender } = render(<ThemeSync userId="u1" theme={null} />)
    chooseTheme('light')
    // A read (dark) arrives mid-write: deferred, not applied.
    rerender(<ThemeSync userId="u1" theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
    // The toggle wasn't saved: the profile's dark is the truth again.
    await act(async () => answer({ status: 'unknown' }))
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  })

  it('A → B → A in one session: each switch reapplies that account’s theme', () => {
    const { rerender } = render(<ThemeSync userId="u1" theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    rerender(<ThemeSync userId="u2" theme="light" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
    // Back to A: A's saved dark theme is applied again.
    rerender(<ThemeSync userId="u1" theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  })

  it('A → B → A across page loads (remounts) too', () => {
    render(<ThemeSync userId="u1" theme="dark" />).unmount()
    render(<ThemeSync userId="u2" theme="light" />).unmount()
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
    render(<ThemeSync userId="u1" theme="dark" />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  })

  it("nothing saved yet: the device's own choice stands", () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    document.documentElement.setAttribute('data-theme', 'dark')
    render(<ThemeSync userId="u1" theme={null} />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('an explicitly saved System does clear a local choice', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    render(<ThemeSync userId="u1" theme="system" />)
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
  })
})
