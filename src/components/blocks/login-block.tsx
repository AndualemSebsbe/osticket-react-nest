import {
  type CSSProperties,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, Eye, EyeOff, Loader2 } from 'lucide-react'
import { cn } from '../../lib/utils'
import { ThemeToggle } from '../ThemeToggle'
import { Button } from '../ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Separator } from '../ui/separator'

export interface LoginBlockProps {
  logoUrl?: string
  logoAlt?: string
  fallbackLogo?: ReactNode
  eyebrow?: string
  title: string
  description?: string
  emailLabel?: string
  emailName?: string
  emailType?: 'email' | 'text'
  emailAutoComplete?: string
  emailPlaceholder?: string
  emailRequired?: boolean
  passwordLabel?: string
  passwordName?: string
  passwordAutoComplete?: string
  passwordPlaceholder?: string
  passwordRequired?: boolean
  submitLabel?: string
  submittingLabel?: string
  submitting?: boolean
  error?: string
  forgotPasswordTo?: string
  forgotPasswordLabel?: string
  dividerLabel?: string
  footer?: ReactNode
  note?: ReactNode
  className?: string
  style?: CSSProperties
  onSubmit: (credentials: { email: string; password: string }) => void | Promise<void>
}

export function LoginBlock({
  logoUrl,
  logoAlt,
  fallbackLogo,
  eyebrow,
  title,
  description,
  emailLabel = 'Email',
  emailName = 'email',
  emailType = 'email',
  emailAutoComplete = 'email',
  emailPlaceholder = 'you@example.com',
  emailRequired = true,
  passwordLabel = 'Password',
  passwordName = 'password',
  passwordAutoComplete = 'current-password',
  passwordPlaceholder = '••••••••••••',
  passwordRequired = true,
  submitLabel = 'Sign in',
  submittingLabel = 'Signing in…',
  submitting = false,
  error,
  forgotPasswordTo,
  forgotPasswordLabel = 'Forgot password?',
  dividerLabel = 'or',
  footer,
  note,
  className,
  style,
  onSubmit,
}: LoginBlockProps) {
  const [showPassword, setShowPassword] = useState(false)
  const emailId = useId()
  const passwordId = useId()
  const errorId = useId()

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const email = String(form.get(emailName) ?? '').trim()
    const password = String(form.get(passwordName) ?? '')
    await onSubmit({ email, password })
  }

  return (
    <Card
      className={cn(
        'relative z-10 w-full max-w-md overflow-hidden rounded-3xl border-slate-200/90 bg-white/95 p-7 shadow-[0_20px_60px_-15px_rgba(0,0,0,0.2)] backdrop-blur-xl sm:p-9 dark:border-slate-800/90 dark:bg-[#0c1220]/95 dark:shadow-[0_25px_80px_-20px_rgba(0,0,0,0.75)]',
        className,
      )}
      style={style}
    >
      <CardHeader className="items-center p-0 text-center">
        {logoUrl ? (
          <img
            src={logoUrl}
            alt={logoAlt || title}
            className="mb-3 h-12 w-auto max-w-[14rem] object-contain"
          />
        ) : fallbackLogo ? (
          <div className="mb-3">{fallbackLogo}</div>
        ) : null}

        {eyebrow ? (
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-brand-600 dark:text-brand-400">
            {eyebrow}
          </p>
        ) : null}

        <CardTitle className="mt-1 text-2xl sm:text-3xl">{title}</CardTitle>

        {description ? (
          <CardDescription className="mt-1 max-w-sm leading-relaxed">{description}</CardDescription>
        ) : null}
      </CardHeader>

      <CardContent className="mt-7 p-0">
        <form onSubmit={handleSubmit} className="space-y-5">
          {error ? (
            <div
              id={errorId}
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor={emailId}>
              {emailLabel}
              {emailRequired ? <span className="text-rose-500">*</span> : null}
            </Label>
            <Input
              id={emailId}
              name={emailName}
              type={emailType}
              autoComplete={emailAutoComplete}
              placeholder={emailPlaceholder}
              required={emailRequired}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className="h-11 border-blue-100/80 bg-blue-50/60 px-4 shadow-inner focus-visible:border-transparent focus-visible:ring-brand-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-white"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={passwordId}>
                {passwordLabel}
                {passwordRequired ? <span className="text-rose-500">*</span> : null}
              </Label>
              {forgotPasswordTo ? (
                <Link
                  to={forgotPasswordTo}
                  className="text-xs font-medium text-brand-600 transition hover:text-brand-700 hover:underline dark:text-brand-400 dark:hover:text-brand-300"
                >
                  {forgotPasswordLabel}
                </Link>
              ) : null}
            </div>
            <div className="relative">
              <Input
                id={passwordId}
                name={passwordName}
                type={showPassword ? 'text' : 'password'}
                autoComplete={passwordAutoComplete}
                placeholder={passwordPlaceholder}
                required={passwordRequired}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                className="h-11 border-blue-100/80 bg-blue-50/60 px-4 pr-11 shadow-inner focus-visible:border-transparent focus-visible:ring-brand-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-white"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tabIndex={-1}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-1.5 top-1/2 h-8 w-8 -translate-y-1/2 rounded-lg text-slate-400 hover:bg-transparent hover:text-slate-600 dark:hover:text-slate-200"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </Button>
            </div>
          </div>

          <Button
            type="submit"
            disabled={submitting}
            className="h-11 w-full cursor-pointer shadow-md shadow-brand-500/20 transition active:scale-[0.99]"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>{submittingLabel}</span>
              </>
            ) : (
              submitLabel
            )}
          </Button>
        </form>

        {footer ? (
          <>
            <div className="relative my-6 flex items-center justify-center">
              <Separator className="bg-slate-200 dark:bg-slate-800" />
              <span className="absolute bg-white px-3 text-xs text-slate-400 dark:bg-[#0c1220]">
                {dividerLabel}
              </span>
            </div>
            <div className="text-center text-xs font-medium text-ink-600 sm:text-sm dark:text-ink-400">
              {footer}
            </div>
          </>
        ) : null}

        {note ? (
          <p className="mt-6 text-center text-xs text-ink-400 dark:text-slate-500">{note}</p>
        ) : null}
      </CardContent>
    </Card>
  )
}

export interface LoginBackdropState {
  x: number
  y: number
}

export function LoginBackdrop({
  backdropUrl,
  showThemeToggle = true,
  className,
  children,
}: {
  backdropUrl?: string
  showThemeToggle?: boolean
  className?: string
  children: ReactNode | ((state: LoginBackdropState) => ReactNode)
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [mouse, setMouse] = useState({ x: 0, y: 0, percentX: 50, percentY: 50 })

  function handleMouseMove(e: MouseEvent<HTMLDivElement>) {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return
    const clientX = e.clientX - rect.left
    const clientY = e.clientY - rect.top
    setMouse({
      x: (clientX / rect.width - 0.5) * 2,
      y: (clientY / rect.height - 0.5) * 2,
      percentX: (clientX / rect.width) * 100,
      percentY: (clientY / rect.height) * 100,
    })
  }

  function handleMouseLeave() {
    setMouse({ x: 0, y: 0, percentX: 50, percentY: 50 })
  }

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className={cn(
        'relative flex min-h-dvh items-center justify-center overflow-hidden bg-slate-100 p-4 select-none sm:p-6 md:p-10 dark:bg-[#070b14]',
        className,
      )}
    >
      {showThemeToggle ? (
        <div className="absolute right-4 top-4 z-50">
          <ThemeToggle variant="floating" />
        </div>
      ) : null}

      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute inset-0 bg-gradient-to-tr from-slate-200 via-slate-100 to-slate-200 dark:from-[#050811] dark:via-[#091122] dark:to-[#050811]" />

        {backdropUrl ? (
          <>
            <div
              className="absolute -inset-16 bg-cover bg-center opacity-40 blur-2xl saturate-150 transition-transform duration-700 ease-out dark:opacity-30"
              style={{
                backgroundImage: `url(${backdropUrl})`,
                transform: `translate3d(${mouse.x * 20}px, ${mouse.y * 20}px, 0) scale(1.15)`,
              }}
            />
            <div
              className="absolute -inset-10 bg-cover bg-center transition-transform duration-500 ease-out"
              style={{
                backgroundImage: `url(${backdropUrl})`,
                transform: `translate3d(${mouse.x * -30}px, ${mouse.y * -30}px, 0) scale(1.08)`,
              }}
            />
            <div className="absolute inset-0 bg-slate-900/10 backdrop-blur-[1px] dark:bg-black/35" />
            <div
              className="absolute inset-0 transition-opacity duration-300"
              style={{
                background: `radial-gradient(circle 650px at ${mouse.percentX}% ${mouse.percentY}%, rgba(255, 255, 255, 0.22), transparent 70%)`,
                mixBlendMode: 'overlay',
              }}
            />
          </>
        ) : (
          <div
            className="absolute inset-0 flex items-center justify-center transition-transform duration-700 ease-out"
            style={{
              transform: `translate3d(${mouse.x * -35}px, ${mouse.y * -35}px, 0)`,
            }}
          >
            <div className="h-[32rem] w-[32rem] animate-pulse rounded-full bg-blue-500/15 blur-3xl dark:bg-blue-600/20" />
            <div className="absolute -right-10 -top-10 h-96 w-96 rounded-full bg-indigo-500/15 blur-3xl dark:bg-indigo-600/15" />
          </div>
        )}

        <div
          className="absolute inset-0 opacity-[0.035] dark:opacity-[0.06]"
          style={{
            backgroundImage: 'radial-gradient(currentColor 1.5px, transparent 1.5px)',
            backgroundSize: '28px 28px',
          }}
        />
      </div>

      {typeof children === 'function' ? children({ x: mouse.x, y: mouse.y }) : children}
    </div>
  )
}
