import '@testing-library/jest-dom/vitest'

// Tests that touch storage or the <html> element start from a clean slate.
// Files marked `@vitest-environment node` have neither.
afterEach(() => {
  if (typeof window === 'undefined') return
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})
