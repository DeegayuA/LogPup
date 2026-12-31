import { Skeleton } from '@/components/ui/skeleton'

/** Route-level loading shape for /reports: header, control bar, the sheet. */
export default function ReportsLoading() {
  return (
    <div className="flex flex-1 flex-col gap-6 p-6 md:p-8">
      <span className="sr-only" role="status">
        Loading report…
      </span>
      <header className="flex flex-col gap-1" aria-hidden>
        <h1 className="text-xl font-semibold tracking-tight">Reports</h1>
        <Skeleton className="h-4 w-64 max-w-full" />
      </header>
      <div className="flex flex-col gap-3 rounded-xl border border-border p-4" aria-hidden>
        <div className="flex flex-wrap gap-3">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-8 w-56" />
        </div>
        <div className="flex flex-wrap gap-3">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-8 w-44" />
        </div>
      </div>
      <div className="rounded-xl bg-muted/40 p-4 md:p-8" aria-hidden>
        <Skeleton className="mx-auto h-[480px] w-full max-w-[210mm]" />
      </div>
    </div>
  )
}
