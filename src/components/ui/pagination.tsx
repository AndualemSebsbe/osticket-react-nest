import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react'

import { cn } from '../../lib/utils'

/* -------------------------------------------------------------------------- */
/*  shadcn-style pagination primitives                                        */
/* -------------------------------------------------------------------------- */

function Pagination({ className, ...props }: React.ComponentProps<'nav'>) {
  return (
    <nav
      role="navigation"
      aria-label="Pagination"
      data-slot="pagination"
      className={cn('flex w-full items-center justify-center', className)}
      {...props}
    />
  )
}

function PaginationContent({
  className,
  ...props
}: React.ComponentProps<'ul'>) {
  return (
    <ul
      data-slot="pagination-content"
      className={cn(
        'flex flex-row flex-wrap items-center justify-center gap-1',
        className,
      )}
      {...props}
    />
  )
}

function PaginationItem({
  className,
  ...props
}: React.ComponentProps<'li'>) {
  return (
    <li
      data-slot="pagination-item"
      className={cn('list-none', className)}
      {...props}
    />
  )
}

const paginationLinkVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        ghost: 'text-ink-700 hover:bg-paper',
        outline:
          'border border-line bg-surface text-ink-700 shadow-sm hover:bg-paper',
      },
      size: {
        default: 'h-9 px-3',
        icon: 'h-9 w-9',
      },
      isActive: {
        true: 'bg-brand-600 text-white shadow-sm hover:bg-brand-700',
        false: '',
      },
    },
    defaultVariants: {
      variant: 'ghost',
      size: 'default',
      isActive: false,
    },
  },
)

type PaginationLinkProps = React.ComponentProps<'button'> &
  Omit<VariantProps<typeof paginationLinkVariants>, 'isActive'> & {
    isActive?: boolean
  }

function PaginationLink({
  className,
  variant,
  size,
  isActive = false,
  type = 'button',
  ...props
}: PaginationLinkProps) {
  return (
    <button
      type={type}
      aria-current={isActive ? 'page' : undefined}
      data-slot="pagination-link"
      data-active={isActive ? 'true' : undefined}
      className={cn(
        paginationLinkVariants({ variant, size, isActive }),
        className,
      )}
      {...props}
    />
  )
}

function PaginationPrevious({
  className,
  ...props
}: PaginationLinkProps) {
  return (
    <PaginationLink
      aria-label="Go to previous page"
      title="Previous page"
      variant="outline"
      className={cn('gap-1.5 px-3', className)}
      {...props}
    >
      <ChevronLeft className="h-4 w-4" />
      <span>Previous</span>
    </PaginationLink>
  )
}

function PaginationNext({ className, ...props }: PaginationLinkProps) {
  return (
    <PaginationLink
      aria-label="Go to next page"
      title="Next page"
      variant="outline"
      className={cn('gap-1.5 px-3', className)}
      {...props}
    >
      <span>Next</span>
      <ChevronRight className="h-4 w-4" />
    </PaginationLink>
  )
}

function PaginationEllipsis({
  className,
  ...props
}: React.ComponentProps<'span'>) {
  return (
    <span
      aria-hidden
      data-slot="pagination-ellipsis"
      className={cn(
        'flex h-9 w-9 items-center justify-center text-ink-400',
        className,
      )}
      {...props}
    >
      <MoreHorizontal className="h-4 w-4" />
      <span className="sr-only">More pages</span>
    </span>
  )
}

/* -------------------------------------------------------------------------- */
/*  Shared pagination bar — one style used across every list page            */
/* -------------------------------------------------------------------------- */

type PageItem = number | 'ellipsis-left' | 'ellipsis-right'

/**
 * Builds the windowed list of page numbers, inserting ellipsis markers when
 * the page count is large. Always keeps the first and last page visible.
 */
function buildPageItems(current: number, total: number): PageItem[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1)
  }
  if (current <= 4) {
    return [1, 2, 3, 4, 5, 'ellipsis-right', total]
  }
  if (current >= total - 3) {
    return [
      1,
      'ellipsis-left',
      total - 4,
      total - 3,
      total - 2,
      total - 1,
      total,
    ]
  }
  return [
    1,
    'ellipsis-left',
    current - 1,
    current,
    current + 1,
    'ellipsis-right',
    total,
  ]
}

export interface PaginationBarProps {
  /** Currently active page (1-indexed). */
  page: number
  /** Total number of pages. */
  totalPages: number
  /** Called with the destination page when a control is activated. */
  onPageChange: (page: number) => void
  /** Disables every control (e.g. while data is loading). */
  disabled?: boolean
  /** Total number of records; combined with `pageSize` for the range summary. */
  totalItems?: number
  /** Number of records per page; used for the range summary. */
  pageSize?: number
  /** Noun appended to the range summary, e.g. "tickets", "agents" or "entries". */
  itemNoun?: string
  /** Hide the bar when there is only one page. @default true */
  hideOnSinglePage?: boolean
  className?: string
  /** Accessible label for the wrapping `<nav>`. @default "Pagination" */
  ariaLabel?: string
}

export function PaginationBar({
  page,
  totalPages,
  onPageChange,
  disabled = false,
  totalItems,
  pageSize,
  itemNoun,
  hideOnSinglePage = true,
  className,
  ariaLabel = 'Pagination',
}: PaginationBarProps) {
  const total = Math.max(1, Math.floor(Number(totalPages) || 1))
  const current = Math.min(Math.max(1, Math.floor(Number(page) || 1)), total)

  if (hideOnSinglePage && total <= 1) return null

  const atFirst = current <= 1
  const atLast = current >= total

  function go(next: number) {
    const target = Math.min(Math.max(1, next), total)
    if (disabled || target === current) return
    onPageChange(target)
  }

  let summary: React.ReactNode = (
    <span className="font-medium text-ink-600">
      Page {current} of {total}
    </span>
  )

  if (totalItems != null && pageSize != null && pageSize > 0) {
    const itemsTotal = Math.max(0, Math.floor(Number(totalItems)) || 0)
    if (itemsTotal === 0) {
      summary = (
        <>
          0 {itemNoun ?? 'entries'}
        </>
      )
    } else {
      const start = (current - 1) * pageSize + 1
      const end = Math.min(current * pageSize, itemsTotal)
      summary = (
        <>
          Showing{' '}
          <span className="font-semibold text-ink-800">{start}</span> to{' '}
          <span className="font-semibold text-ink-800">{end}</span> of{' '}
          <span className="font-semibold text-ink-800">{itemsTotal}</span>
          {itemNoun ? ` ${itemNoun}` : null}
        </>
      )
    }
  }

  return (
    <Pagination
      aria-label={ariaLabel}
      className={cn(
        'flex-col gap-3 sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <div
        aria-live="polite"
        className="min-w-0 text-center text-sm text-ink-500 sm:text-left"
      >
        {summary}
      </div>

      <PaginationContent className="sm:justify-end">
        <PaginationItem>
          <PaginationPrevious
            disabled={disabled || atFirst}
            onClick={() => go(current - 1)}
          />
        </PaginationItem>

        {buildPageItems(current, total).map((item) =>
          typeof item === 'number' ? (
            <PaginationItem key={item}>
              <PaginationLink
                size="icon"
                isActive={item === current}
                disabled={disabled}
                aria-label={`Go to page ${item}`}
                onClick={() => go(item)}
              >
                {item}
              </PaginationLink>
            </PaginationItem>
          ) : (
            <PaginationItem key={item}>
              <PaginationEllipsis />
            </PaginationItem>
          ),
        )}

        <PaginationItem>
          <PaginationNext
            disabled={disabled || atLast}
            onClick={() => go(current + 1)}
          />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  )
}

export {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
}
