import { describe, expect, it } from 'vitest'
import { onboardingInput } from './schema'

const PHONE = '+94 71 234 5678'

describe('onboardingInput', () => {
  it('accepts a valid phone + one of the companies', () => {
    expect(onboardingInput.safeParse({ phone: PHONE, organization: 'Alta Vision' }).success).toBe(true)
    expect(onboardingInput.safeParse({ phone: PHONE, organization: 'Pearl Wave' }).success).toBe(true)
  })

  it('rejects a blank phone', () => {
    expect(onboardingInput.safeParse({ phone: '', organization: 'Engage' }).success).toBe(false)
  })

  it('rejects an implausible phone', () => {
    expect(onboardingInput.safeParse({ phone: 'call me maybe', organization: 'Engage' }).success).toBe(false)
  })

  it('rejects "Personal": a personal email must still pick a real company', () => {
    expect(onboardingInput.safeParse({ phone: PHONE, organization: 'Personal' }).success).toBe(false)
  })

  it('rejects free text that is not one of the companies', () => {
    expect(onboardingInput.safeParse({ phone: PHONE, organization: 'Acme' }).success).toBe(false)
    expect(onboardingInput.safeParse({ phone: PHONE, organization: 'alta vision' }).success).toBe(false)
  })

  it('rejects a blank or missing company', () => {
    expect(onboardingInput.safeParse({ phone: PHONE, organization: '' }).success).toBe(false)
    expect(onboardingInput.safeParse({ phone: PHONE }).success).toBe(false)
  })

  it('says to pick a company when it is missing', () => {
    const result = onboardingInput.safeParse({ phone: PHONE, organization: '' })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0].message).toBe('Pick your company')
  })
})
