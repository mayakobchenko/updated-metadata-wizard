// ORCID ids as people type, paste or copy them: with spaces around them, as a link without "https://", with "www.",
// with spaces or no dashes between the groups, a lower-case x. All of these are accepted and cleaned up.
const FULL = /^(?:(https?:\/\/)?(?:www\.)?(orcid\.org\/))?(\d{4})[-\s]?(\d{4})[-\s]?(\d{4})[-\s]?(\d{3}[\dXx])$/i

// 'https://orcid.org/0000-0001-8359-3486' for anything that is a complete ORCID id, else null
export function normalizeOrcid(value) {
  const m = String(value ?? '').replace(/[\s ​]+/g, ' ').trim().match(FULL)
  return m ? `https://orcid.org/${m[3]}-${m[4]}-${m[5]}-${m[6].toUpperCase()}` : null
}

// Cleans the field while the person types: no spaces at either end; a complete id is written in the same style as it was
// entered (a link stays a link, a bare id stays a bare id) with dashes and an upper-case X. Anything else is left alone.
export function tidyOrcid(value) {
  if (typeof value !== 'string') return value
  const text = value.replace(/[\s ​]+/g, ' ').trim()
  const full = normalizeOrcid(text)
  if (!full) return text
  return /orcid\.org/i.test(text) ? full : full.replace('https://orcid.org/', '')
}

export const ORCID_HELP = 'This does not look like an ORCID. An ORCID has 16 digits in four groups, for example 0000-0001-2345-6789 (the last character may be X). You can also paste the whole link: https://orcid.org/0000-0001-2345-6789'
