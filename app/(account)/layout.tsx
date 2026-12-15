/** Sign-up, sign-in and password pages: one narrow column. */
export default function AccountLayout({ children }: LayoutProps<'/'>) {
  return <main className="mx-auto w-full max-w-md px-4 py-12">{children}</main>
}
