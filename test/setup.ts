import '@testing-library/jest-dom/vitest'

// Tests that touch storage or the <html> element start from a clean slate.
afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})
