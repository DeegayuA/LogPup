'use client'

import Link from 'next/link'
import { ArrowLeft, Printer } from 'lucide-react'

/** Screen-only bar above the sheet; hidden in the printed output. */
export function ReportPrintToolbar({ backHref }: { backHref: string }) {
  return (
    <div className="sticky top-0 z-20 border-b border-neutral-300 bg-white print:hidden">
      <div className="mx-auto flex max-w-[210mm] items-center justify-between gap-3 px-4 py-2">
        <Link
          href={backHref}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-neutral-700 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
        >
          <ArrowLeft className="size-4" aria-hidden />
          Back to reports
        </Link>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-1.5 rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-neutral-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
        >
          <Printer className="size-4" aria-hidden />
          Print or save as PDF
        </button>
      </div>
    </div>
  )
}
