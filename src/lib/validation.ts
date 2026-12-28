export interface RequiredFieldCheck {
  label: string
  value: unknown
}

/**
 * Returns the labels of any mandatory fields whose values are missing or blank.
 */
export function findMissingFields(checks: RequiredFieldCheck[]): string[] {
  const missing: string[] = []
  for (const check of checks) {
    if (check.value === null || check.value === undefined) {
      missing.push(check.label)
      continue
    }
    if (typeof check.value === 'string' && check.value.trim() === '') {
      missing.push(check.label)
      continue
    }
    if (Array.isArray(check.value) && check.value.length === 0) {
      missing.push(check.label)
    }
  }
  return missing
}
