/**
 * The group's companies, for the /reports Company filter.
 *
 * A person's company is read from their org tags (users.org_tags) — the
 * labels an admin already pins on a profile — so the filter needs no new
 * column and no migration. Tags are free text and arrive spelled every way
 * ("AltaVision", "alta vision", "Alta Vision (Pvt) Ltd"), so matching ignores
 * case, spaces, punctuation and a trailing "(Pvt) Ltd". A person with no
 * matching tag belongs to no company and is left out when a company is
 * picked, rather than guessed into one.
 */

export const COMPANIES = [
  { id: 'alta-vision', name: 'Alta Vision', legalName: 'Alta Vision (Pvt) Ltd' },
  { id: 'carecode', name: 'CareCode', legalName: 'Carecode (Pvt) Ltd' },
  { id: 'engage', name: 'Engage', legalName: 'Engage (Pvt) Ltd' },
  { id: 'pearl-wave', name: 'Pearl Wave', legalName: 'Pearl Wave Logistics (Pvt) Ltd' },
  { id: 'syntax-genie', name: 'Syntax Genie', legalName: 'Syntax Genie (Pvt) Ltd' },
] as const

export type CompanyId = (typeof COMPANIES)[number]['id']

export const COMPANY_IDS: readonly CompanyId[] = COMPANIES.map((c) => c.id)

/** Lowercase letters and digits only, with any "(Pvt) Ltd" ending removed. */
function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/(pvt)?(ltd|limited)$/, '')
}

const KEYS: ReadonlyMap<string, CompanyId> = new Map(
  COMPANIES.flatMap((c) => [
    [normalize(c.name), c.id] as const,
    [normalize(c.legalName), c.id] as const,
  ]),
)

/** Every company a person's tags name, in list order, without repeats. */
export function companiesFromTags(tags: readonly string[]): CompanyId[] {
  const found = new Set<CompanyId>()
  for (const tag of tags) {
    const id = KEYS.get(normalize(tag))
    if (id) found.add(id)
  }
  return COMPANY_IDS.filter((id) => found.has(id))
}

export function companyName(id: CompanyId): string {
  return COMPANIES.find((c) => c.id === id)?.name ?? id
}

/** The company names, as stored in org tags and offered in pickers. */
export const COMPANY_NAMES = COMPANIES.map((c) => c.name) as unknown as readonly [
  (typeof COMPANIES)[number]['name'],
  ...(typeof COMPANIES)[number]['name'][],
]
export type CompanyName = (typeof COMPANY_NAMES)[number]

/**
 * The company an org label names, as its display name, or undefined. Used to
 * turn an email-domain label (src/lib/org-from-domain.ts) into a real
 * company: "Alta Vision" and "Syntax Genie" pass, while "Personal" (any
 * gmail.com address), "Pearl Cluster" (the group) and "Alta Vision UK" do
 * not, so those people must pick their company themselves.
 */
export function companyForLabel(label: string | undefined): CompanyName | undefined {
  if (!label) return undefined
  const [id] = companiesFromTags([label])
  return id ? (companyName(id) as CompanyName) : undefined
}
