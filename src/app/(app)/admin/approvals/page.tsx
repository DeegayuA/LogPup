import { notFound } from 'next/navigation'
import { CalendarCheck, CheckCheck, FileCheck } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { PendingApprovalsCard } from '@/features/admin/components/pending-approvals-card'
import { listPendingUsers } from '@/features/admin/queries'
import { ApprovalActions } from '@/features/admin/components/approval-actions'
import { getApprovalsInbox, getMyRequests } from '@/features/admin/change-request-queries'
import { listPendingAbsences } from '@/features/worklog/absence-queries'
import { absenceKindLabel, exemptsWholeDay } from '@/features/worklog/absence-kinds'
import { loadActor } from '@/features/auth/actor'
import { can, effectiveGrant } from '@/features/auth/capabilities'

/**
 * One queue, three sources: signups, change requests, and leave.
 *
 * They are together because they are the same act — somebody is waiting on a
 * person with authority — and split across three screens is how a request sits
 * unanswered for a week.
 */
export default async function AdminApprovalsPage() {
  const actor = await loadActor()
  // NOT can(actor, 'request.review'): that asks with no resource, and
  // request.review is SCOPED for manager — a scoped grant with no resource
  // fails closed, so a real reviewing manager got notFound() here. This route
  // question is only "does the seat hold the capability at all"; the actual
  // row-by-row scoping already happens inside getApprovalsInbox via
  // mayReview, so widening the route gate does not widen what a manager sees.
  if (!actor || effectiveGrant(actor.role, actor.employmentType, 'request.review') === 'none') {
    notFound()
  }

  const [pendingUsers, pendingAbsences, requests, mine] = await Promise.all([
    can(actor, 'user.approve') ? listPendingUsers() : Promise.resolve([]),
    listPendingAbsences(actor),
    getApprovalsInbox(actor),
    getMyRequests(actor),
  ])

  const nothingWaiting =
    pendingUsers.length === 0 && pendingAbsences.length === 0 && requests.length === 0

  return (
    <div className="flex flex-col gap-6">
      {can(actor, 'user.approve') && <PendingApprovalsCard users={pendingUsers} />}

      <Card>
        <CardHeader>
          <CardTitle as="h2">Change requests</CardTitle>
          <CardDescription>
            Edits and deletes proposed by someone who could not make them directly.
            Approving applies the change and records your signature against it;
            rejecting leaves the target untouched.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {requests.length === 0 ? (
            <EmptyState
              icon={FileCheck}
              title="No change requests waiting on you."
              description="When somebody proposes an edit or delete they cannot make directly, it lands here for a signature."
            />
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {requests.map((r) => (
                <li key={r.id} className="flex flex-col gap-1 py-3 text-sm">
                  <span>
                    <span className="font-medium">{r.requesterName}</span>{' '}
                    <span className="text-muted-foreground">wants to {r.operation}</span>{' '}
                    {r.entityLabel}
                    {/* A self-filed row is marked rather than hidden: it is
                        legitimate for a superadmin, and a reviewer should be
                        able to see that is what they are about to do. */}
                    {r.isSelf && (
                      <span className="ml-2 text-2xs text-warning">your own request</span>
                    )}
                  </span>
                  <span className="text-muted-foreground">{r.reason}</span>
                  {/* A locked work-log day: the entries it adds, changes and
                      removes, so the decision is made on what actually moves. */}
                  {r.detail.length > 0 ? (
                    <ul className="flex flex-col gap-0.5 rounded-md border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs">
                      {r.detail.map((line, i) => (
                        <li key={i} className={i === r.detail.length - 1 ? 'font-medium' : undefined}>
                          {line}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                    {r.entityType === 'worklog_day' ? 'work log' : r.entityType} · filed {r.createdAt}
                  </span>
                  <ApprovalActions id={r.id} kind="request" isSelf={r.isSelf} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle as="h2">Leave requests</CardTitle>
          <CardDescription>
            Approving a request marks those days exempt, so they stop counting against
            the person&apos;s coverage. Until then the days still read as unlogged.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {pendingAbsences.length === 0 ? (
            <EmptyState
              icon={CalendarCheck}
              title="No leave waiting on you."
              description="People file absences from their work log; pending ones appear here for a decision."
            />
          ) : (
            <ul className="flex flex-col gap-3">
              {pendingAbsences.map((a) => (
                <li key={a.id} className="flex flex-col gap-0.5 text-sm">
                  <span className="font-medium">{a.userName}</span>
                  {/* The label, not the enum — see the same fix on
                      /admin/absences. A part-day kind is called out because it
                      does NOT exempt the day: approving a half day still leaves
                      that day owing a log, and an approver reading `half_day`
                      had no way to know that. */}
                  <span className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {absenceKindLabel(a.kind)}
                    </span>
                    {!exemptsWholeDay(a.kind) ? (
                      <span className="ml-1.5 rounded bg-muted px-1 py-px font-mono text-2xs">
                        part day — still owes a log
                      </span>
                    ) : null}
                    <span className="ml-1.5 font-mono tabular-nums">
                      {a.startDate}
                      {a.endDate !== a.startDate && ` to ${a.endDate}`}
                    </span>
                  </span>
                  {a.reason && <span className="text-muted-foreground">{a.reason}</span>}
                  <ApprovalActions id={a.id} kind="absence" />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {mine.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle as="h2">Your requests</CardTitle>
            <CardDescription>
              What you have proposed, and where it stands. A pending request changes
              nothing until somebody approves it.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col divide-y divide-border">
              {mine.map((r) => (
                <li key={r.id} className="flex items-baseline justify-between gap-4 py-2 text-sm">
                  <span>
                    {r.operation} {r.entityLabel}
                  </span>
                  <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                    {r.status} · {r.createdAt}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {nothingWaiting && (
        <EmptyState
          icon={CheckCheck}
          title="Nothing is waiting on you right now."
          description="Signups, change requests and leave all land in this queue the moment they are filed."
        />
      )}
    </div>
  )
}
