import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeOrcid, tidyOrcid } from '../src/components/orcid.js'

const CANON = 'https://orcid.org/0000-0001-8359-3486'

test('every usual way of writing an ORCID is recognised', () => {
  for (const v of ['0000-0001-8359-3486', ' 0000-0001-8359-3486', '0000-0001-8359-3486 ', 'https://orcid.org/0000-0001-8359-3486',
    'http://orcid.org/0000-0001-8359-3486', 'https://www.orcid.org/0000-0001-8359-3486', 'orcid.org/0000-0001-8359-3486',
    '0000 0001 8359 3486', '0000000183593486', ' 0000-0001-8359-3486 ']) assert.equal(normalizeOrcid(v), CANON, JSON.stringify(v))
  assert.equal(normalizeOrcid('0000-0002-1825-009x'), 'https://orcid.org/0000-0002-1825-009X')
})

test('what is not an ORCID is not recognised', () => {
  for (const v of ['', '0000-0001-8359', '0000-0001-8359-34860', 'abc', 'https://example.org/0000-0001-8359-3486', null]) assert.equal(normalizeOrcid(v), null, String(v))
})

test('tidying keeps the style the person used and never breaks a half-typed value', () => {
  assert.equal(tidyOrcid(' 0000-0001-8359-3486 '), '0000-0001-8359-3486')
  assert.equal(tidyOrcid('0000 0001 8359 3486'), '0000-0001-8359-3486')
  assert.equal(tidyOrcid('orcid.org/0000-0001-8359-3486'), CANON)
  assert.equal(tidyOrcid('0000-0001-83'), '0000-0001-83')
  assert.equal(tidyOrcid('0000-0001-83 '), '0000-0001-83')
  assert.equal(tidyOrcid(undefined), undefined)
})
