import { useCallback, useState } from 'react'
import { useDb } from './useDb'
import { getDb } from '../lib/store'

/** Fallback used when no system default page size is configured. */
export const DEFAULT_PAGE_SIZE = 25

/** Per-page sizes offered by the ticket/search tables. */
export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100, 200] as const

/** Per-page sizes offered by the system logs table. */
export const LOG_PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const

/** The API clamps page sizes to this range (see advanced-search.service). */
export const MAX_PAGE_SIZE = 200

/**
 * Coerces an unknown stored/query value into a valid page size, falling back
 * to the supplied default when the value is missing or out of range.
 */
export function normalizePageSize(
  value: unknown,
  fallback: number = DEFAULT_PAGE_SIZE,
): number {
  const normalizedFallback = Number.isFinite(fallback)
    ? Math.min(Math.max(1, Math.floor(fallback)), MAX_PAGE_SIZE)
    : DEFAULT_PAGE_SIZE
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return normalizedFallback
  const size = Math.floor(parsed)
  if (size < 1) return normalizedFallback
  return Math.min(size, MAX_PAGE_SIZE)
}

/**
 * Reads the configured "Default Page Size" from system settings (synced into
 * the local store from /public-state or /app-state). Safe to call outside
 * React (e.g. useState initializers and async callbacks).
 */
export function getDefaultPageSize(
  fallback: number = DEFAULT_PAGE_SIZE,
): number {
  try {
    return normalizePageSize(getDb().settings?.maxPageSize, fallback)
  } catch {
    return fallback
  }
}

/**
 * Reactive version of {@link getDefaultPageSize}. Re-renders when settings are
 * hydrated or changed.
 */
export function useDefaultPageSize(
  fallback: number = DEFAULT_PAGE_SIZE,
): number {
  const db = useDb()
  return normalizePageSize(db.settings?.maxPageSize, fallback)
}

/**
 * Merges the standard per-page options with the currently active size and the
 * configured default, so a value that is not part of the standard list (the
 * system default can be any of 5/10/15/.../50) still has a matching option.
 */
export function mergePageSizeOptions(
  base: readonly number[],
  ...extra: Array<number | undefined | null>
): number[] {
  const options = new Set<number>(base)
  for (const value of extra) {
    if (value === undefined || value === null) continue
    const size = Number(value)
    if (Number.isFinite(size) && size >= 1) {
      options.add(Math.min(Math.floor(size), MAX_PAGE_SIZE))
    }
  }
  return [...options].sort((a, b) => a - b)
}

/**
 * Reactive page-size state for pages that keep a local selector value.
 *
 * The effective size follows the live system default unless the user (or a
 * loaded saved preference) explicitly chooses a size via `setPageSize` /
 * `setStoredPageSize`. Because the default is read through the store, changing
 * the system setting — in this tab or another (the store syncs `storage`
 * events) — updates pages that have not explicitly overridden it.
 */
export function usePageSizeState(fallback: number = DEFAULT_PAGE_SIZE) {
  const systemDefault = useDefaultPageSize(fallback)
  const [override, setOverride] = useState<number | undefined>(undefined)

  const pageSize = override ?? systemDefault

  const setPageSize = useCallback(
    (value: number) => {
      setOverride(normalizePageSize(value, systemDefault))
    },
    [systemDefault],
  )

  /** Load an asynchronous/explicit preference (e.g. a saved search). */
  const setStoredPageSize = useCallback(
    (value: unknown) => {
      if (value === undefined || value === null || value === '') {
        setOverride(undefined)
        return
      }
      const parsed = Number(value)
      setOverride(
        Number.isFinite(parsed) && parsed >= 1
          ? normalizePageSize(parsed, systemDefault)
          : undefined,
      )
    },
    [systemDefault],
  )

  /** Clear any explicit choice so the size follows the system default. */
  const resetPageSize = useCallback(() => setOverride(undefined), [])

  return { pageSize, setPageSize, setStoredPageSize, resetPageSize, systemDefault }
}
