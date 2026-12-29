import { describe, expect, it } from 'vitest'
import { COMPANY_IDS, companiesFromTags, companyForLabel, companyName } from './companies'

describe('companiesFromTags', () => {
  it('matches the short name and the legal name', () => {
    expect(companiesFromTags(['Syntax Genie'])).toEqual(['syntax-genie'])
    expect(companiesFromTags(['Pearl Wave Logistics (Pvt) Ltd'])).toEqual(['pearl-wave'])
  })

  it('ignores case, spaces and punctuation, so spelling variants still match', () => {
    expect(companiesFromTags(['AltaVision'])).toEqual(['alta-vision'])
    expect(companiesFromTags(['  alta vision '])).toEqual(['alta-vision'])
    expect(companiesFromTags(['CARECODE (PVT) LTD'])).toEqual(['carecode'])
    expect(companiesFromTags(['Engage Pvt Ltd'])).toEqual(['engage'])
  })

  it('leaves unknown tags out rather than guessing a company', () => {
    expect(companiesFromTags(['Personal', 'AmpereArc', ''])).toEqual([])
    expect(companiesFromTags([])).toEqual([])
  })

  it('returns each company once, in list order, for a person in two companies', () => {
    expect(companiesFromTags(['Syntax Genie', 'Alta Vision', 'syntaxgenie'])).toEqual([
      'alta-vision',
      'syntax-genie',
    ])
  })
})

describe('companyName', () => {
  it('has a display name for every company', () => {
    for (const id of COMPANY_IDS) expect(companyName(id)).not.toBe(id)
  })
})

describe('companyForLabel', () => {
  it('turns a company email label into the company name', () => {
    expect(companyForLabel('Alta Vision')).toBe('Alta Vision')
    expect(companyForLabel('Syntax Genie')).toBe('Syntax Genie')
  })

  it('gives nothing for a personal, group or unknown label, so the person must pick', () => {
    expect(companyForLabel('Personal')).toBeUndefined()
    expect(companyForLabel('Pearl Cluster')).toBeUndefined()
    expect(companyForLabel('Alta Vision UK')).toBeUndefined()
    expect(companyForLabel(undefined)).toBeUndefined()
  })
})
