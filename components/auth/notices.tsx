/** Notices shared by the account pages. Plain text: present on load. */
export function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-4 rounded-md border border-border bg-bg-tertiary p-3 text-sm">
      {children}
    </div>
  )
}

export function GuestNotice({ action }: { action: string }) {
  return (
    <Notice>
      You’re using a guest session in this browser. {action} replaces it, and
      you’ll lose access to the guest’s changes.
    </Notice>
  )
}
