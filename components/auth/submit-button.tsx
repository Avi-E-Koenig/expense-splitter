export function SubmitButton({
  disabled,
  pending,
  children,
  pendingText,
}: {
  disabled: boolean
  pending: boolean
  children: string
  pendingText: string
}) {
  return (
    <button
      type="submit"
      disabled={disabled}
      className="min-h-11 rounded-md bg-accent px-5 font-semibold text-white hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60 dark:text-bg-primary"
    >
      {pending ? pendingText : children}
    </button>
  )
}
