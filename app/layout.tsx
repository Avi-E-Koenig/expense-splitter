import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Expense Splitter",
  description: "Split expenses. Settle up. Stay friends.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
