import * as React from 'react'
import { cn } from '../../lib/utils'
import { ScrollArea } from './scroll-area'

interface TableProps extends React.ComponentProps<'table'> {
  children?: React.ReactNode
  className?: string
}

const Table = React.forwardRef<HTMLTableElement, TableProps>(({ className, ...props }, ref) => (
  <ScrollArea orientation="both" className="w-full rounded-2xl border border-line bg-surface">
    <table className={cn('w-full min-w-full border-collapse', className)} {...props} ref={ref} />
  </ScrollArea>
))
Table.displayName = 'Table'

const TableHeader = React.forwardRef<
  HTMLTableSectionElement,
  React.ComponentProps<'thead'>
>(({ className, ...props }, ref) => (
  <thead className={cn('text-xs uppercase tracking-wide text-ink-500', className)} {...props} ref={ref} />
))
TableHeader.displayName = 'TableHeader'

const TableBody = React.forwardRef<
  HTMLTableSectionElement,
  React.ComponentProps<'tbody'>
>(({ className, ...props }, ref) => (
  <tbody className={cn('divide-y divide-line bg-surface', className)} {...props} ref={ref} />
))
TableBody.displayName = 'TableBody'

const TableFooter = React.forwardRef<
  HTMLTableSectionElement,
  React.ComponentProps<'tfoot'>
>(({ className, ...props }, ref) => (
  <tfoot className={cn('bg-paper', className)} {...props} ref={ref} />
))
TableFooter.displayName = 'TableFooter'

const TableRow = React.forwardRef<HTMLTableRowElement, React.ComponentProps<'tr'>>(
  ({ className, ...props }, ref) => (
    <tr className={cn('transition-colors hover:bg-paper/50', className)} {...props} ref={ref} />
  ),
)
TableRow.displayName = 'TableRow'

const TableCell = React.forwardRef<
  HTMLTableCellElement,
  React.ComponentProps<'td'> & { variant?: 'header' }
>(({ className, variant, ...props }, ref) => {
  const Comp = variant === 'header' ? 'th' : 'td'
  return (
    <Comp
      className={cn(
        'p-3 align-middle min-w-0 text-sm text-ink-800',
        variant === 'header' && 'font-medium text-ink-600 whitespace-nowrap',
        className,
      )}
      {...props}
      ref={ref}
    />
  )
})
TableCell.displayName = 'TableCell'

const TableCaption = React.forwardRef<
  HTMLTableCaptionElement,
  React.ComponentProps<'caption'>
>(({ className, ...props }, ref) => (
  <caption className={cn('mb-3 text-sm text-ink-500', className)} {...props} ref={ref} />
))
TableCaption.displayName = 'TableCaption'

export { Table, TableHeader, TableBody, TableFooter, TableRow, TableCell, TableCaption }
