import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../../lib/utils'
import { Button } from './button'

const attachmentVariants = cva(
  'group/attachment relative flex w-full min-w-0 items-center gap-3 rounded-xl border border-line bg-paper px-3 py-2 text-sm transition-colors',
  {
    variants: {
      variant: {
        default: 'hover:bg-surface',
        outline: 'border-dashed bg-transparent hover:bg-paper/60',
        error: 'border-rose-300 bg-rose-50/60 dark:border-rose-900/50 dark:bg-rose-950/30',
      },
      size: {
        default: 'px-3 py-2',
        sm: 'px-2.5 py-1.5 text-xs',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function AttachmentGroup({ className, ...props }: React.ComponentProps<'ul'>) {
  return (
    <ul
      data-slot="attachment-group"
      className={cn('flex flex-col gap-2', className)}
      {...props}
    />
  )
}

function Attachment({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<'li'> & VariantProps<typeof attachmentVariants>) {
  return (
    <li
      data-slot="attachment"
      data-variant={variant ?? 'default'}
      className={cn(attachmentVariants({ variant, size, className }))}
      {...props}
    />
  )
}

function AttachmentMedia({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="attachment-media"
      className={cn(
        'flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-surface text-brand-600 dark:text-brand-400',
        className,
      )}
      {...props}
    />
  )
}

function AttachmentContent({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="attachment-content"
      className={cn('flex min-w-0 flex-1 flex-col gap-0.5', className)}
      {...props}
    />
  )
}

function AttachmentTitle({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="attachment-title"
      className={cn('truncate font-medium text-ink-800 dark:text-slate-100', className)}
      {...props}
    />
  )
}

function AttachmentDescription({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="attachment-description"
      className={cn('truncate text-xs text-ink-500 dark:text-slate-400', className)}
      {...props}
    />
  )
}

function AttachmentActions({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="attachment-actions"
      className={cn('flex shrink-0 items-center gap-1', className)}
      {...props}
    />
  )
}

function AttachmentAction({
  className,
  variant = 'ghost',
  size = 'icon',
  type = 'button',
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      data-slot="attachment-action"
      type={type}
      variant={variant}
      size={size}
      className={cn('h-7 w-7 rounded-lg text-ink-500', className)}
      {...props}
    />
  )
}

export {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  attachmentVariants,
}
