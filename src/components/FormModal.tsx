import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

import { cn } from '../lib/utils'
import { ScrollArea } from './ui/scroll-area'

const SIZE_CLASSES = {
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  '2xl': 'max-w-5xl',
} as const

export type FormModalSize = keyof typeof SIZE_CLASSES

export interface FormModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  headerExtra?: React.ReactNode
  size?: FormModalSize
  className?: string
  bodyClassName?: string
  closeOnOutsideClick?: boolean
  children: React.ReactNode
}

/**
 * Shared modal container for create/edit forms across client, staff, and admin pages.
 * Uses flex centering on the overlay instead of a CSS translate transform so nested
 * fixed overlays (e.g. CollaboratorModal or RichTextEditor dialogs) stay viewport-relative.
 */
export function FormModal({
  open,
  onOpenChange,
  title,
  description,
  headerExtra,
  size = 'lg',
  className,
  bodyClassName,
  closeOnOutsideClick = false,
  children,
}: FormModalProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-slot="form-modal-overlay"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => event.preventDefault()}
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/50 p-3 sm:p-4 data-[state=open]:animate-dialog-overlay-in data-[state=closed]:animate-dialog-overlay-out"
        >
          <DialogPrimitive.Content
            data-slot="form-modal-content"
            onInteractOutside={(event) => {
              if (!closeOnOutsideClick) event.preventDefault()
            }}
            onPointerDownOutside={(event) => {
              if (!closeOnOutsideClick) event.preventDefault()
            }}
            className={cn(
              'relative flex max-h-[90vh] w-full flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl outline-none',
              SIZE_CLASSES[size],
              className,
            )}
          >
            <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
              <div className="min-w-0 flex-1 pr-6">
                <DialogPrimitive.Title className="text-lg font-semibold text-ink-950 dark:text-slate-100">
                  {title}
                </DialogPrimitive.Title>
                {description ? (
                  <DialogPrimitive.Description asChild>
                    <div className="mt-1 text-xs text-ink-500">{description}</div>
                  </DialogPrimitive.Description>
                ) : (
                  <DialogPrimitive.Description className="sr-only">
                    Form dialog
                  </DialogPrimitive.Description>
                )}
              </div>
              {headerExtra ? (
                <div className="mr-8 flex flex-wrap items-center gap-2">
                  {headerExtra}
                </div>
              ) : null}
              <DialogPrimitive.Close
                data-slot="form-modal-close"
                className="absolute top-4 right-4 rounded-lg p-1.5 text-ink-400 transition-colors hover:bg-paper hover:text-ink-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:pointer-events-none"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </DialogPrimitive.Close>
            </div>
            <ScrollArea
              className="min-h-0 flex-1"
              viewportClassName={cn('px-5 py-5 sm:px-6 [&>div]:!block', bodyClassName)}
            >
              {children}
            </ScrollArea>
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
