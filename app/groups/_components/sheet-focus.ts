/** The page's sheets, as each one's `data-sheet` names it. */
export type SheetKind = 'add' | 'settle' | 'edit'

/**
 * Whether focus already sits in a sheet other than `own` (#147). A sheet's
 * close moves focus back to its invoker once the URL says it closed. When
 * the user opens another sheet before that close lands, both arrive in one
 * commit, and the new sheet has focused its first field by the time the
 * closed one's effect runs. Moving focus back then would strand the user
 * outside the sheet they just opened (its Escape listens on the sheet).
 */
export function focusInAnotherSheet(own: SheetKind): boolean {
  const sheet = document.activeElement?.closest<HTMLElement>('[data-sheet]')
  return Boolean(sheet && sheet.dataset.sheet !== own)
}
