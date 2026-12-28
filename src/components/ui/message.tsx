import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../../lib/utils'

const messageVariants = cva(
  'group/message flex w-full gap-3 data-[align=end]:flex-row-reverse',
  {
    variants: {
      align: {
        start: 'justify-start',
        end: 'justify-start',
      },
    },
    defaultVariants: {
      align: 'start',
    },
  },
)

function Message({
  className,
  align = 'start',
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof messageVariants>) {
  return (
    <div
      data-slot="message"
      data-align={align}
      className={cn(messageVariants({ align, className }))}
      {...props}
    />
  )
}

function MessageGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-group"
      className={cn('flex flex-col gap-4', className)}
      {...props}
    />
  )
}

function MessageAvatar({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-avatar"
      className={cn('mt-0.5 shrink-0', className)}
      {...props}
    />
  )
}

function MessageContent({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-content"
      className={cn(
        'flex min-w-0 max-w-full flex-col gap-1.5 group-data-[align=end]/message:items-end',
        className,
      )}
      {...props}
    />
  )
}

function MessageHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-header"
      className={cn(
        'flex flex-wrap items-baseline gap-2 text-xs text-ink-500 group-data-[align=end]/message:flex-row-reverse',
        className,
      )}
      {...props}
    />
  )
}

function MessageFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-footer"
      className={cn(
        'flex flex-wrap items-center gap-2 text-xs text-ink-400 group-data-[align=end]/message:justify-end',
        className,
      )}
      {...props}
    />
  )
}

export {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
  MessageGroup,
  MessageHeader,
  messageVariants,
}
