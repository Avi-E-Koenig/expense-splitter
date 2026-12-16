/**
 * What the group page shows while its data streams in (#95): roughly the
 * dashboard's shape (header, then the balance column and the activity
 * column), so the first paint isn't one line with the footer under it.
 * The page's <main> also keeps a viewport's min height, so nothing below
 * it moves when the content arrives.
 *
 * No announcement is promised: it's there for a moment and then replaced,
 * so it isn't a live region and isn't marked busy. The words "Loading the
 * group…" are in the text for anyone reading the page while it's up; the
 * shapes are hidden from screen readers. The pulse only plays without
 * reduced motion.
 */
const BLOCK = 'rounded-lg bg-bg-tertiary motion-safe:animate-pulse'

export function DashboardSkeleton() {
  return (
    <div>
      <p className="sr-only">Loading the group…</p>
      <div aria-hidden="true">
        <div className="border-b border-border-subtle pb-6">
          <div className={`h-9 w-2/3 ${BLOCK}`} />
          <div className={`mt-3 h-5 w-full max-w-md ${BLOCK}`} />
          <div className={`mt-4 h-5 w-1/2 ${BLOCK}`} />
        </div>
        <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
          <div className="space-y-6 lg:col-start-2 lg:row-start-1">
            <div className={`h-44 ${BLOCK}`} />
            <div className={`h-64 ${BLOCK}`} />
          </div>
          <div className="space-y-6 lg:col-start-1 lg:row-start-1">
            <div className={`h-12 ${BLOCK}`} />
            <div className={`h-96 ${BLOCK}`} />
          </div>
        </div>
      </div>
    </div>
  )
}
