'use client'

import { createContext, useContext, type ReactNode } from 'react'
import type { ExportInfo } from '@/lib/charts/export'

const ExportContext = createContext<ExportInfo | null>(null)

/** Lets every chart inside offer "Export PNG", labelled with `info`. */
export function ChartExportProvider({
  info,
  children,
}: {
  info: ExportInfo
  children: ReactNode
}) {
  return <ExportContext value={info}>{children}</ExportContext>
}

/** The export labels, or null where charts aren't exportable. */
export function useChartExport(): ExportInfo | null {
  return useContext(ExportContext)
}
