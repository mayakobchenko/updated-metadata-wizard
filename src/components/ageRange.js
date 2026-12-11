// Age range of a subject group or tissue sample collection, from the ages of its members (issue #8).
// Ages in different units are compared after the conversion to days. When the units differ and one of them cannot be
// converted (postnatal day, embryonic day, no unit), no range is computed and the fields stay empty for manual entry.
export const DAYS_PER_UNIT = {
  millisecond: 1 / 86400000,
  second:      1 / 86400,
  minute:      1 / 1440,
  hour:        1 / 24,
  day:         1,
  week:        7,
  month:       30.44,  // average Gregorian month
  year:        365.25, // average Gregorian year, accounting for leap years
}

export const unitNameById = (unitId, unitsList = []) => unitsList.find(u => u.identifier === unitId)?.name

const EMPTY = { ageMin: '', ageMinUnit: '', ageMax: '', ageMaxUnit: '' }

// states: objects with `age` and `ageUnit` (a unit identifier); unitsList: [{ identifier, name }]
export function ageRangeOf(states = [], unitsList = []) {
  const ages = states
    .map(st => ({ value: parseFloat(String(st?.age ?? '').replace(',', '.')), unit: st?.ageUnit || '' }))
    .filter(a => !isNaN(a.value))
  if (!ages.length) return { ...EMPTY }
  const sameUnit = ages.every(a => a.unit === ages[0].unit)
  let days
  if (sameUnit) days = (a) => a.value
  else {
    const factor = (a) => DAYS_PER_UNIT[unitNameById(a.unit, unitsList)]
    if (ages.some(a => !(factor(a) > 0))) return { ...EMPTY }
    days = (a) => a.value * factor(a)
  }
  const min = ages.reduce((a, b) => (days(a) <= days(b) ? a : b))
  const max = ages.reduce((a, b) => (days(a) >= days(b) ? a : b))
  return { ageMin: String(min.value), ageMinUnit: min.unit, ageMax: String(max.value), ageMaxUnit: max.unit }
}
