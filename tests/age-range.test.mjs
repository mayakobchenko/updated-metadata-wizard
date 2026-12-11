import test from 'node:test'
import assert from 'node:assert/strict'
import { ageRangeOf } from '../src/components/ageRange.js'

const units = [{ identifier: 'wk', name: 'week' }, { identifier: 'd', name: 'day' }, { identifier: 'y', name: 'year' }, { identifier: 'pd', name: 'postnatal day' }, { identifier: 'ed', name: 'embryonic day' }]

test('different units are compared in days: 3 weeks and 10 days give 10 days to 3 weeks (issue #8)', () => {
  const r = ageRangeOf([{ age: '3', ageUnit: 'wk' }, { age: '10', ageUnit: 'd' }], units)
  assert.deepEqual(r, { ageMin: '10', ageMinUnit: 'd', ageMax: '3', ageMaxUnit: 'wk' })
})
test('the same unit is compared as numbers, also for postnatal days', () => {
  const r = ageRangeOf([{ age: '30', ageUnit: 'pd' }, { age: '7', ageUnit: 'pd' }, { age: '12', ageUnit: 'pd' }], units)
  assert.deepEqual(r, { ageMin: '7', ageMinUnit: 'pd', ageMax: '30', ageMaxUnit: 'pd' })
})
test('units that cannot be converted are left empty', () => {
  const empty = { ageMin: '', ageMinUnit: '', ageMax: '', ageMaxUnit: '' }
  assert.deepEqual(ageRangeOf([{ age: '3', ageUnit: 'pd' }, { age: '10', ageUnit: 'd' }], units), empty)
  assert.deepEqual(ageRangeOf([{ age: '3', ageUnit: 'ed' }, { age: '4', ageUnit: 'pd' }], units), empty)
  assert.deepEqual(ageRangeOf([{ age: '3', ageUnit: 'y' }, { age: '4' }], units), empty)
})
test('no ages: empty range; a year is longer than 52 weeks minus a day', () => {
  assert.deepEqual(ageRangeOf([{}, { age: '' }], units), { ageMin: '', ageMinUnit: '', ageMax: '', ageMaxUnit: '' })
  const r = ageRangeOf([{ age: '1', ageUnit: 'y' }, { age: '52', ageUnit: 'wk' }], units)
  assert.equal(r.ageMaxUnit, 'y')
})
