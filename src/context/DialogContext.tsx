import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { CheckCircle2, CircleAlert, CircleX, TriangleAlert, X } from 'lucide-react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '../components/ui/alert-dialog'
import { Button, buttonVariants } from '../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog'
import { Input } from '../components/ui/input'

export interface ConfirmOptions {
  /** Heading shown above the message. Defaults to “Please confirm”. */
  title?: ReactNode
  /** Body copy explaining what will happen. */
  description?: ReactNode
  /** Label for the confirmation button. Defaults to “Confirm”. */
  confirmLabel?: string
  /** Label for the cancel button. Defaults to “Cancel”. */
  cancelLabel?: string
  /** Style the confirmation button as a dangerous action. Defaults to true. */
  destructive?: boolean
}

export type AlertVariant = 'info' | 'success' | 'error' | 'warning'

export interface AlertOptions {
  /** Visual style and icon for the modal. Defaults to "info". */
  variant?: AlertVariant
  /** Heading shown above the message. Defaults to a contextual title or hidden “Notice”. */
  title?: ReactNode
  /** Body copy shown to the user. */
  description?: ReactNode
  /** Optional list of specific missing mandatory fields to display in an error modal. */
  missingFields?: string[]
  /** Label for the dismissal button. Defaults to “OK”. */
  confirmLabel?: string
}

export interface PromptOptions {
  /** Heading shown above the input. */
  title?: ReactNode
  /** Body copy shown above the input. */
  description?: ReactNode
  /** Accessible label for the text input. */
  label?: string
  /** Initial value of the input. */
  defaultValue?: string
  /** Placeholder for the input. */
  placeholder?: string
  /** Label for the submit button. Defaults to “OK”. */
  confirmLabel?: string
  /** Label for the cancel button. Defaults to “Cancel”. */
  cancelLabel?: string
}

type DialogRequest =
  | { kind: 'confirm'; options: ConfirmOptions; resolve: (value: boolean) => void }
  | { kind: 'alert'; options: AlertOptions; resolve: () => void }
  | { kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void }

interface QueuedDialog {
  id: number
  settled: boolean
  request: DialogRequest
}

interface ToastItem {
  id: number
  variant: 'success' | 'error'
  title: ReactNode
  description?: ReactNode
  missingFields?: string[]
}

interface DialogsApi {
  /** Opens a shadcn/ui AlertDialog asking the user to confirm. Resolves true when confirmed. */
  confirm(options: ConfirmOptions | string): Promise<boolean>
  /** Opens a shadcn/ui AlertDialog with a single acknowledgement button. Resolves once dismissed. */
  alert(options: AlertOptions | string): Promise<void>
  /** Shows a formal shadcn-style success toast notification (auto-dismisses after 5 seconds). */
  success(options: Omit<AlertOptions, 'variant'> | string): Promise<void>
  /** Shows a formal shadcn-style error toast notification detailing what went wrong or which mandatory fields are missing. */
  error(options: Omit<AlertOptions, 'variant'> | string): Promise<void>
  /** Opens a shadcn/ui Dialog with a text input. Resolves the entered value, or null when cancelled. */
  prompt(options: PromptOptions | string): Promise<string | null>
}

const DialogsContext = createContext<DialogsApi | null>(null)

let nextDialogId = 0
let nextToastId = 0

export function DialogProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<QueuedDialog[]>([])
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [promptValue, setPromptValue] = useState('')

  const active = queue[0] ?? null

  const enqueue = useCallback((request: DialogRequest) => {
    setQueue((current) => [...current, { id: ++nextDialogId, settled: false, request }])
  }, [])

  const dismissToast = useCallback((id: number) => {
    setToasts((current) => current.filter((item) => item.id !== id))
  }, [])

  const pushToast = useCallback(
    (variant: 'success' | 'error', options: Omit<AlertOptions, 'variant'> | string) => {
      const normalized =
        typeof options === 'string'
          ? {
              title: variant === 'success' ? 'Changes Saved' : 'Unable to Save Changes',
              description: options,
            }
          : {
              title:
                options.title ??
                (variant === 'success'
                  ? 'Changes Saved'
                  : options.missingFields?.length
                    ? 'Missing Mandatory Fields'
                    : 'Unable to Save Changes'),
              description:
                options.description ??
                (variant === 'error' && options.missingFields?.length
                  ? 'Please complete the following mandatory fields before saving:'
                  : undefined),
              missingFields: options.missingFields?.filter(Boolean),
            }

      const id = ++nextToastId
      setToasts((current) => [...current, { id, variant, ...normalized }])
      const durationMs = variant === 'error' && normalized.missingFields?.length ? 7000 : 5000
      window.setTimeout(() => {
        dismissToast(id)
      }, durationMs)
    },
    [dismissToast],
  )

  /** Resolves the dialog promise exactly once and advances the queue. */
  const settle = useCallback((dialog: QueuedDialog, resolve: () => void) => {
    if (dialog.settled) return
    dialog.settled = true
    resolve()
    setQueue((current) => (current[0] === dialog ? current.slice(1) : current.filter((item) => item !== dialog)))
  }, [])

  const api = useMemo<DialogsApi>(
    () => ({
      confirm: (options) =>
        new Promise<boolean>((resolve) => {
          enqueue({
            kind: 'confirm',
            options: typeof options === 'string' ? { description: options } : options,
            resolve,
          })
        }),
      alert: (options) =>
        new Promise<void>((resolve) => {
          enqueue({
            kind: 'alert',
            options: typeof options === 'string' ? { description: options } : options,
            resolve,
          })
        }),
      success: (options) => {
        pushToast('success', options)
        return Promise.resolve()
      },
      error: (options) => {
        pushToast('error', options)
        return Promise.resolve()
      },
      prompt: (options) =>
        new Promise<string | null>((resolve) => {
          enqueue({
            kind: 'prompt',
            options: typeof options === 'string' ? { title: options } : options,
            resolve,
          })
        }),
    }),
    [enqueue, pushToast],
  )

  // Seed the input whenever a prompt becomes the active dialog.
  useEffect(() => {
    if (active?.request.kind === 'prompt') setPromptValue(active.request.options.defaultValue ?? '')
  }, [active])

  function renderActiveDialog() {
    if (!active) return null
    const { request } = active

    if (request.kind === 'confirm') {
      const { options } = request
      const destructive = options.destructive !== false
      return (
        <AlertDialog
          key={active.id}
          open
          onOpenChange={(open) => {
            if (!open) settle(active, () => request.resolve(false))
          }}
        >
          <AlertDialogContent variant={destructive ? 'destructive' : 'default'} className="max-w-md">
            <div className="flex items-start gap-3">
              {destructive ? (
                <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
              ) : null}
              <div className="grid min-w-0 gap-2">
                <AlertDialogTitle>{options.title ?? 'Please confirm'}</AlertDialogTitle>
                <AlertDialogDescription className="text-left">
                  {options.description ?? 'Are you sure you want to continue?'}
                </AlertDialogDescription>
              </div>
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel>{options.cancelLabel ?? 'Cancel'}</AlertDialogCancel>
              <AlertDialogAction variant={destructive ? 'destructive' : 'default'} onClick={() => settle(active, () => request.resolve(true))}>
                {options.confirmLabel ?? 'Confirm'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )
    }

    if (request.kind === 'alert') {
      const { options } = request
      const variant = options.variant ?? 'info'
      const missingFields = options.missingFields?.filter(Boolean) ?? []
      const defaultTitle =
        variant === 'success'
          ? 'Changes Saved'
          : variant === 'error'
            ? missingFields.length
              ? 'Missing Mandatory Fields'
              : 'Unable to Save Changes'
            : 'Notice'
      const titleText = options.title ?? defaultTitle
      const hideTitle = !options.title && variant === 'info'

      const icon =
        variant === 'success' ? (
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        ) : variant === 'error' ? (
          <CircleX className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
        ) : (
          <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" aria-hidden="true" />
        )

      const descriptionText =
        options.description ??
        (variant === 'error' && missingFields.length
          ? 'Please complete the following mandatory fields before saving:'
          : '')

      return (
        <AlertDialog
          key={active.id}
          open
          onOpenChange={(open) => {
            if (!open) settle(active, () => request.resolve())
          }}
        >
          <AlertDialogContent
            variant={variant === 'error' ? 'destructive' : 'default'}
            className={
              variant === 'success'
                ? 'max-w-md border-emerald-200 dark:border-emerald-900/60'
                : 'max-w-md'
            }
          >
            <div className="flex items-start gap-3">
              {icon}
              <div className="grid min-w-0 gap-2">
                <AlertDialogTitle className={hideTitle ? 'sr-only' : ''}>{titleText}</AlertDialogTitle>
                <AlertDialogDescription className="text-left">
                  {descriptionText}
                  {missingFields.length > 0 ? (
                    <ul className="mt-2.5 list-disc space-y-1 pl-5 text-sm font-medium text-rose-700 dark:text-rose-300">
                      {missingFields.map((field) => (
                        <li key={field}>{field}</li>
                      ))}
                    </ul>
                  ) : null}
                </AlertDialogDescription>
              </div>
            </div>
            {variant !== 'success' ? (
              <AlertDialogFooter>
                <AlertDialogCancel className={buttonVariants()}>{options.confirmLabel ?? 'OK'}</AlertDialogCancel>
              </AlertDialogFooter>
            ) : null}
          </AlertDialogContent>
        </AlertDialog>
      )
    }

    const { options } = request
    return (
      <Dialog
        key={active.id}
        open
        onOpenChange={(open) => {
          if (!open) settle(active, () => request.resolve(null))
        }}
      >
        <DialogContent className="max-w-md">
          <form
            onSubmit={(event) => {
              event.preventDefault()
              settle(active, () => request.resolve(promptValue))
            }}
          >
            <DialogHeader>
              <DialogTitle>{options.title ?? 'Input required'}</DialogTitle>
              {options.description ? (
                <DialogDescription className="text-left">{options.description}</DialogDescription>
              ) : null}
            </DialogHeader>
            <div className="mt-4">
              {options.label ? (
                <label htmlFor="dialogs-prompt-input" className="mb-1.5 block text-sm font-medium text-ink-800">
                  {options.label}
                </label>
              ) : null}
              <Input
                id="dialogs-prompt-input"
                autoFocus
                value={promptValue}
                onChange={(event) => setPromptValue(event.target.value)}
                placeholder={options.placeholder}
              />
            </div>
            <DialogFooter className="mt-6">
              <Button type="button" variant="outline" onClick={() => settle(active, () => request.resolve(null))}>
                {options.cancelLabel ?? 'Cancel'}
              </Button>
              <Button type="submit">{options.confirmLabel ?? 'OK'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    )
  }

  function renderToasts() {
    if (!toasts.length) return null
    return (
      <div
        aria-live="polite"
        className="pointer-events-none fixed top-[calc(env(safe-area-inset-top)+4.5rem)] right-5 z-[60] flex w-[calc(100%-2.5rem)] max-w-sm flex-col gap-2.5"
      >
        {toasts.map((toast) => {
          const isError = toast.variant === 'error'
          return (
            <div
              key={toast.id}
              role={isError ? 'alert' : 'status'}
              className={`pointer-events-auto flex items-start gap-3 rounded-xl border bg-surface p-4 shadow-xl transition-all ${
                isError
                  ? 'border-rose-200 dark:border-rose-900/60'
                  : 'border-emerald-200 dark:border-emerald-900/60'
              }`}
            >
              {isError ? (
                <CircleX className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink-950 dark:text-slate-100">{toast.title}</p>
                {toast.description ? (
                  <p className="mt-1 text-xs leading-relaxed text-ink-600 dark:text-slate-300">{toast.description}</p>
                ) : null}
                {toast.missingFields?.length ? (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs font-medium text-rose-700 dark:text-rose-300">
                    {toast.missingFields.map((field) => (
                      <li key={field}>{field}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => dismissToast(toast.id)}
                className="rounded-md p-1 text-ink-400 transition-colors hover:text-ink-800 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <DialogsContext.Provider value={api}>
      {children}
      {renderActiveDialog()}
      {renderToasts()}
    </DialogsContext.Provider>
  )
}

export function useDialogs(): DialogsApi {
  const context = useContext(DialogsContext)
  if (!context) throw new Error('useDialogs must be used within a <DialogProvider>')
  return context
}
