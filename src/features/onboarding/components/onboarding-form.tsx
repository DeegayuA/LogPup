'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { toast } from 'sonner'
import { CheckCircle2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { submitOnboarding } from '@/features/onboarding/actions'
import { COMPANY_NAMES, type CompanyName } from '@/features/worklog/companies'

const COMPANY_ITEMS = COMPANY_NAMES.map((name) => ({ value: name, label: name }))

// Collects the two things an admin needs to review a pending self-signup:
// phone + company. `derivedOrg` is set only when the caller's email domain
// names one of the companies (see the /pending server component); it shows
// as read-only text, since the server action re-derives and prefers it.
// Everyone else — gmail and other personal addresses included — MUST pick a
// company from the list: there is no "Personal" and no free text, because the
// company is what the Reports company filter reads.
export function OnboardingForm({
  initialPhone,
  derivedOrg,
}: {
  initialPhone: string | null
  derivedOrg: CompanyName | undefined
}) {
  const [isPending, startTransition] = useTransition()
  const [submitted, setSubmitted] = useState(false)
  const [phone, setPhone] = useState(initialPhone ?? '')
  const [organization, setOrganization] = useState<CompanyName | ''>('')

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const company = derivedOrg ?? organization
    if (!company) {
      toast.error('Pick your company')
      return
    }
    startTransition(async () => {
      try {
        const res = await submitOnboarding({
          phone,
          organization: company,
        })
        if (!res.ok) {
          toast.error(res.error)
          return
        }
        setSubmitted(true)
        toast.success('Details submitted')
      } catch {
        toast.error('Something went wrong — try again')
      }
    })
  }

  if (submitted) {
    return (
      <div className="flex flex-col items-center gap-1.5 rounded-xl border border-dashed border-border px-4 py-8 text-center">
        <CheckCircle2 className="size-5 text-primary" aria-hidden />
        <p className="text-sm font-medium">Submitted — waiting for approval</p>
        <p className="text-xs text-muted-foreground">
          An admin can now see your request. You&apos;ll get in the moment they approve it —
          no need to do anything else here.
        </p>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="onboarding-phone">Phone number</Label>
        <Input
          id="onboarding-phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          placeholder="+94 71 234 5678"
          maxLength={30}
          required
          disabled={isPending}
          className="font-mono"
        />
      </div>
      {derivedOrg ? (
        // A plain read-only row, not a disabled input: the server re-derives
        // and prefers this value anyway, and a disabled control drops the one
        // value the admin most needs the user to VERIFY below AA contrast and
        // out of the tab order. Text is honest about being text.
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">Company</span>
          <p className="text-sm">{derivedOrg}</p>
          <p className="text-xs text-muted-foreground">Detected from your email domain.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Label id="onboarding-org-label" htmlFor="onboarding-org">
            Company <span className="text-muted-foreground">(required)</span>
          </Label>
          <Select
            value={organization || null}
            items={COMPANY_ITEMS}
            onValueChange={(next) => {
              if (typeof next === 'string') setOrganization(next as CompanyName)
            }}
            disabled={isPending}
          >
            <SelectTrigger id="onboarding-org" aria-labelledby="onboarding-org-label" className="w-full">
              <SelectValue placeholder="Choose your company" />
            </SelectTrigger>
            <SelectContent>
              {COMPANY_ITEMS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            The company that hired you. An admin checks it when approving you.
          </p>
        </div>
      )}
      <Button type="submit" disabled={isPending} className="self-start">
        {isPending ? 'Submitting…' : 'Submit for approval'}
      </Button>
    </form>
  )
}
