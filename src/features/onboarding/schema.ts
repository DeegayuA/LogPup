import { z } from 'zod'
import { normalizePhone } from '@/lib/phone'
import { COMPANY_NAMES } from '@/features/worklog/companies'

// Kept in its own module (not inline in actions.ts) for two reasons: a
// 'use server' file may only export async functions — a zod schema can't
// live there — and this way the pure validation logic is directly unit
// testable (see schema.test.ts) without touching the DB or a session.
export const onboardingInput = z.object({
  phone: z
    .string()
    .trim()
    .min(1, 'Phone number is required')
    .max(30, 'Phone number is too long')
    .refine((value) => normalizePhone(value) !== null, {
      message: 'That does not look like a phone number',
    }),
  // One of the group's companies, picked from a list — never free text, and
  // never "Personal": the company is what the Reports company filter reads,
  // so a typed or personal value would leave the person out of every company
  // report. Only used when the caller's email domain does not already name
  // one of the companies — submitOnboarding re-derives that from the session
  // email and it wins when present.
  organization: z.enum(COMPANY_NAMES, { error: 'Pick your company' }),
})

export type OnboardingInput = z.infer<typeof onboardingInput>
