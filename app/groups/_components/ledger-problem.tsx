import { TriangleAlert } from 'lucide-react'

/**
 * Shown instead of the balances when they don't reconcile (a member
 * without a balance, nets off zero): a gap must never read as "settled
 * up". The activity list still shows what was recorded.
 */
export function LedgerProblem() {
  return (
    <section
      aria-labelledby="ledger-problem"
      className="rounded-xl border border-warning bg-surface p-5"
    >
      <h2 id="ledger-problem" className="flex items-center gap-2 font-semibold">
        <TriangleAlert aria-hidden="true" className="size-5 text-warning" />
        Balances unavailable
      </h2>
      <p className="mt-2 text-sm text-text-secondary">
        This group’s balances don’t add up right now, so we’re not showing them
        rather than show wrong ones. The expenses and settlements below are as
        recorded. Try reloading the page.
      </p>
    </section>
  )
}
