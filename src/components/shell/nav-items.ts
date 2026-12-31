import type { ComponentType } from 'react'
import {
  AppWindow,
  Bug,
  CalendarDays,
  CalendarOff,
  ClipboardCheck,
  FileText,
  Coins,
  GaugeCircle,
  History,
  LayoutDashboard,
  NotebookPen,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Users,
} from 'lucide-react'

export type NavItem = {
  href: string
  label: string
  icon: ComponentType<{ className?: string }>
  /**
   * Letter for the "g then <key>" jump, if any. This is the single source of
   * truth for it end to end: the sidebar row renders it as a hint, the command
   * center builds its key handler from the same field (GO_TARGETS in
   * features/search/components/command-center.tsx), and the palette's "Go to"
   * list and its chips are derived from this array as well (navCommands in
   * features/search/registry/commands.ts). One row here yields a destination,
   * a working shortcut and a chip teaching it, together. Letters must be
   * unique across this list.
   */
  key?: string
}

// Primary nav, shown to every signed-in user. Single source of truth for
// every surface that renders navigation — the desktop Sidebar and the
// mobile navigation sheet (MobileNav) both map over this instead of
// keeping their own copies, so the two can't drift out of sync.
export const navItems: NavItem[] = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboard, key: 'D' },
  // Second, and high on purpose: this is the one page somebody is asked to
  // open every working day, and a daily habit buried under Activity is a
  // daily habit nobody forms.
  { href: '/worklog', label: 'Work log', icon: NotebookPen, key: 'W' },
  // Third, beside the two pages opened every morning, because it answers the
  // question asked before any of the registers below are worth opening: what
  // needs attention today. Open to every signed-in seat — it only restates
  // rows the dashboard already shows the same reader — so it belongs in this
  // ungated list rather than beside Progress.
  { href: '/apps', label: 'Apps', icon: AppWindow, key: 'A' },
  { href: '/people', label: 'People', icon: Users, key: 'P' },
  { href: '/meetings', label: 'Meetings', icon: CalendarDays, key: 'M' },
]

/**
 * /activity — the workspace-wide feed.
 *
 * TAKEN OUT OF THE SIDEBAR, kept as a destination. It is a place you go when
 * you are already asking a question ("what happened to this?"), not one of the
 * handful of places anybody opens by habit, and a seven-row primary nav where
 * two rows are read daily is a nav people stop scanning.
 *
 * It keeps its 'V' jump and its palette row — both are derived from this
 * declaration — so anybody who used it loses nothing but a line of chrome. The
 * dashboard's trail zone links to it as well.
 */
export const activityNavItem: NavItem = {
  href: '/activity',
  label: 'Activity',
  icon: History,
  key: 'V',
}

/**
 * /progress — the studio-wide "who did what, where, how far" view.
 *
 * NOT in `navItems`, and not in `adminNavItems` either, because it fits
 * neither gate: the page is open to anyone whose seat can read somebody
 * else's work log (admin, superadmin, auditor, and the scoped seats —
 * manager and editor), and closed to a member, who is redirected to their
 * own /worklog. A row in `navItems` would offer every member a destination
 * that bounces them; a row in `adminNavItems` would hide it from the PM it
 * was built for.
 *
 * The predicate lives with the page, not here: the (app) layout asks
 * `effectiveGrant(role, employmentType, 'worklog.view')` — the SAME
 * expression the page redirects on — and passes the answer down. One
 * question, asked once, so the row and the page cannot disagree about who
 * may see it.
 *
 * 'R' rather than P (People holds it) — the letter left in "pRogress".
 */
export const progressNavItem: NavItem = {
  href: '/progress',
  label: 'Progress',
  icon: GaugeCircle,
  key: 'R',
}

/**
 * /reports — every work-log report (progress, hours, entries, leave, missing
 * logs) on one page, with print/PDF and CSV export.
 *
 * Same gate as Progress and for the same reason: it reads other people's
 * work logs, so it is offered exactly where `worklog.view` is granted and
 * sits directly under Progress.
 *
 * 'T' — the letter left in "reporTs" (R is Progress, P is People).
 */
export const reportsNavItem: NavItem = {
  href: '/reports',
  label: 'Reports',
  icon: FileText,
  key: 'T',
}

// Admin-only nav, appended after the primary nav. Gated on `isAdmin` the
// same way in every surface — see getVisibleNavItems below.
//
// STILL ONE ROW HERE, deliberately, even though the sidebar now lists every
// admin section under Manage. This array feeds the COMMAND PALETTE, and the
// palette gets its admin rows from ADMIN_SECTIONS through the same
// capability filter the pages use — so listing them here as well would put
// every section in the palette twice, once capability-checked and once not.
export const adminNavItems: NavItem[] = [{ href: '/admin', label: 'Admin', icon: ShieldCheck }]

/**
 * An icon per admin section, keyed by href.
 *
 * Kept HERE rather than on ADMIN_SECTIONS because that module is imported by
 * route guards and by `visibleSections`, which the server calls — and a React
 * component on a section would have to cross the server/client boundary to
 * reach the sidebar, which it cannot. The href is the join key, and a section
 * with no entry falls back rather than failing: a missing icon is a plain row,
 * not a crash.
 */
export const ADMIN_SECTION_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  '/admin': LayoutDashboard,
  '/admin/people': Users,
  '/admin/approvals': ClipboardCheck,
  '/admin/apps': AppWindow,
  '/admin/bugs': Bug,
  '/admin/absences': CalendarOff,
  '/admin/holidays': CalendarDays,
  '/admin/rates': Coins,
  '/admin/audit': History,
  '/admin/trash': Trash2,
  '/admin/danger': TriangleAlert,
}

// All nav items visible to a user with the given permission level, primary
// nav first. Exists mainly so the admin gate is one pure function instead
// of a copy-pasted `isAdmin ? [...] : [...]` in each nav surface.
export function getVisibleNavItems(isAdmin: boolean, canSeeProgress = false): NavItem[] {
  // Progress sits after the workspace destinations and before Manage: it is
  // still a place you go to look at work, not a place you go to administer
  // it. Optional parameter so the four existing call sites and their tests
  // keep their meaning — "no answer given" reads as "not granted", which is
  // the safe direction for a row that leads to a gated page.
  const primary = canSeeProgress ? [...navItems, progressNavItem, reportsNavItem] : navItems
  return isAdmin ? [...primary, ...adminNavItems] : primary
}
