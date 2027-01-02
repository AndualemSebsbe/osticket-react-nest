import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useId,
  useState,
} from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, CheckCircle2, Eye, EyeOff, Loader2, ShieldAlert } from 'lucide-react'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Separator } from '../ui/separator'

export interface SignupOption {
  id: string
  name: string
}

export interface SignupFormValues {
  name: string
  email: string
  password: string
  confirmPassword: string
  phone: string
  employeeId: string
  branchId: string
}

export interface SignupBlockProps {
  logoUrl?: string
  logoAlt?: string
  fallbackLogo?: ReactNode
  eyebrow?: string
  title?: string
  description?: string
  nameLabel?: string
  namePlaceholder?: string
  nameRequired?: boolean
  emailLabel?: string
  emailPlaceholder?: string
  emailRequired?: boolean
  showPhone?: boolean
  phoneLabel?: string
  phonePlaceholder?: string
  phoneRequired?: boolean
  phoneMaxLength?: number
  showEmployeeId?: boolean
  employeeIdLabel?: string
  employeeIdPlaceholder?: string
  employeeIdRequired?: boolean
  employeeIdMaxLength?: number
  branches?: SignupOption[]
  branchLabel?: string
  branchPlaceholder?: string
  branchValue?: string
  branchRequired?: boolean
  branchLoading?: boolean
  onBranchChange?: (branchId: string) => void
  passwordLabel?: string
  passwordPlaceholder?: string
  passwordMinLength?: number
  passwordRequired?: boolean
  showConfirmPassword?: boolean
  confirmPasswordLabel?: string
  confirmPasswordPlaceholder?: string
  submitLabel?: string
  submittingLabel?: string
  submitting?: boolean
  error?: string
  dividerLabel?: string
  footer?: ReactNode
  note?: ReactNode
  className?: string
  style?: CSSProperties
  onSubmit: (values: SignupFormValues) => void | Promise<void>
}

const fieldInputClass =
  'h-11 border-blue-100/80 bg-blue-50/60 px-4 shadow-inner focus-visible:border-transparent focus-visible:ring-brand-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-white'

export function SignupBlock({
  logoUrl,
  logoAlt,
  fallbackLogo,
  eyebrow,
  title = 'Create an account',
  description,
  nameLabel = 'Full name',
  namePlaceholder = 'Jane Doe',
  nameRequired = true,
  emailLabel = 'Email',
  emailPlaceholder = 'you@example.com',
  emailRequired = true,
  showPhone = false,
  phoneLabel = 'Phone',
  phonePlaceholder = '09XXXXXXXX',
  phoneRequired = false,
  phoneMaxLength = 10,
  showEmployeeId = false,
  employeeIdLabel = 'Employee ID',
  employeeIdPlaceholder = 'Enter your employee ID',
  employeeIdRequired = true,
  employeeIdMaxLength = 64,
  branches,
  branchLabel = 'Branch',
  branchPlaceholder = 'Select a branch',
  branchValue,
  branchRequired = false,
  branchLoading = false,
  onBranchChange,
  passwordLabel = 'Password',
  passwordPlaceholder = '••••••••••••',
  passwordMinLength = 6,
  passwordRequired = true,
  showConfirmPassword = true,
  confirmPasswordLabel = 'Confirm password',
  confirmPasswordPlaceholder = '••••••••••••',
  submitLabel = 'Create account',
  submittingLabel = 'Creating account…',
  submitting = false,
  error,
  dividerLabel = 'or',
  footer,
  note,
  className,
  style,
  onSubmit,
}: SignupBlockProps) {
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [internalBranchId, setInternalBranchId] = useState('')
  const nameId = useId()
  const emailId = useId()
  const phoneId = useId()
  const employeeId = useId()
  const branchId = useId()
  const passwordId = useId()
  const confirmId = useId()
  const errorId = useId()

  const selectedBranchId = branchValue ?? internalBranchId
  const hasBranches = branches !== undefined

  function handleBranchChange(value: string) {
    const next = value === '__none__' ? '' : value
    if (onBranchChange) {
      onBranchChange(next)
    } else {
      setInternalBranchId(next)
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    await onSubmit({
      name: String(form.get('name') ?? '').trim(),
      email: String(form.get('email') ?? '').trim(),
      password: String(form.get('password') ?? ''),
      confirmPassword: String(form.get('confirm') ?? ''),
      phone: String(form.get('phone') ?? '').trim().replace(/\D/g, ''),
      employeeId: String(form.get('employeeId') ?? '').trim(),
      branchId: selectedBranchId,
    })
  }

  return (
    <Card
      className={cn(
        'relative z-10 w-full max-w-lg overflow-hidden rounded-3xl border-slate-200/90 bg-white/95 p-7 shadow-[0_20px_60px_-15px_rgba(0,0,0,0.2)] backdrop-blur-xl sm:p-9 dark:border-slate-800/90 dark:bg-[#0c1220]/95 dark:shadow-[0_25px_80px_-20px_rgba(0,0,0,0.75)]',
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
        <form onSubmit={handleSubmit} className="space-y-4">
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
            <Label htmlFor={nameId}>
              {nameLabel}
              {nameRequired ? <span className="text-rose-500">*</span> : null}
            </Label>
            <Input
              id={nameId}
              name="name"
              type="text"
              autoComplete="name"
              placeholder={namePlaceholder}
              required={nameRequired}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className={fieldInputClass}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={emailId}>
              {emailLabel}
              {emailRequired ? <span className="text-rose-500">*</span> : null}
            </Label>
            <Input
              id={emailId}
              name="email"
              type="email"
              autoComplete="email"
              placeholder={emailPlaceholder}
              required={emailRequired}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className={fieldInputClass}
            />
          </div>

          {showPhone || showEmployeeId ? (
            <div className={cn('grid gap-4', showPhone && showEmployeeId ? 'sm:grid-cols-2' : 'grid-cols-1')}>
              {showPhone ? (
                <div className="space-y-1.5">
                  <Label htmlFor={phoneId}>
                    {phoneLabel}
                    {phoneRequired ? <span className="text-rose-500">*</span> : null}
                  </Label>
                  <Input
                    id={phoneId}
                    name="phone"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel"
                    maxLength={phoneMaxLength}
                    placeholder={phonePlaceholder}
                    required={phoneRequired}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? errorId : undefined}
                    onInput={(e) => {
                      const el = e.currentTarget
                      el.value = el.value.replace(/\D/g, '').slice(0, phoneMaxLength)
                    }}
                    className={fieldInputClass}
                  />
                </div>
              ) : null}

              {showEmployeeId ? (
                <div className="space-y-1.5">
                  <Label htmlFor={employeeId}>
                    {employeeIdLabel}
                    {employeeIdRequired ? <span className="text-rose-500">*</span> : null}
                  </Label>
                  <Input
                    id={employeeId}
                    name="employeeId"
                    type="text"
                    maxLength={employeeIdMaxLength}
                    placeholder={employeeIdPlaceholder}
                    required={employeeIdRequired}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? errorId : undefined}
                    className={fieldInputClass}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {hasBranches ? (
            <div className="space-y-1.5">
              <Label htmlFor={branchId}>
                {branchLabel}
                {branchRequired ? <span className="text-rose-500">*</span> : null}
              </Label>
              <Select
                value={selectedBranchId || '__none__'}
                onValueChange={handleBranchChange}
                disabled={branchLoading}
                required={branchRequired}
              >
                <SelectTrigger
                  id={branchId}
                  aria-label={branchLabel}
                  className={cn(fieldInputClass, 'w-full')}
                >
                  <SelectValue placeholder={branchLoading ? 'Loading branches…' : branchPlaceholder} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">{branchPlaceholder}</SelectItem>
                  {branches.map((branch) => (
                    <SelectItem key={branch.id} value={branch.id}>
                      {branch.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className={cn('grid gap-4', showConfirmPassword ? 'sm:grid-cols-2' : 'grid-cols-1')}>
            <div className="space-y-1.5">
              <Label htmlFor={passwordId}>
                {passwordLabel}
                {passwordRequired ? <span className="text-rose-500">*</span> : null}
              </Label>
              <div className="relative">
                <Input
                  id={passwordId}
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  minLength={passwordMinLength}
                  placeholder={passwordPlaceholder}
                  required={passwordRequired}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                  className={cn(fieldInputClass, 'pr-11')}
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

            {showConfirmPassword ? (
              <div className="space-y-1.5">
                <Label htmlFor={confirmId}>
                  {confirmPasswordLabel}
                  {passwordRequired ? <span className="text-rose-500">*</span> : null}
                </Label>
                <div className="relative">
                  <Input
                    id={confirmId}
                    name="confirm"
                    type={showConfirm ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder={confirmPasswordPlaceholder}
                    required={passwordRequired}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? errorId : undefined}
                    className={cn(fieldInputClass, 'pr-11')}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tabIndex={-1}
                    onClick={() => setShowConfirm((prev) => !prev)}
                    className="absolute right-1.5 top-1/2 h-8 w-8 -translate-y-1/2 rounded-lg text-slate-400 hover:bg-transparent hover:text-slate-600 dark:hover:text-slate-200"
                    aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                  >
                    {showConfirm ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          <Button
            type="submit"
            disabled={submitting}
            className="mt-2 h-11 w-full cursor-pointer shadow-md shadow-brand-500/20 transition active:scale-[0.99]"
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

export interface SignupNoticeBlockProps {
  variant: 'success' | 'warning'
  eyebrow?: string
  title: string
  description: string
  actionTo: string
  actionLabel: string
  note?: ReactNode
  className?: string
}

export function SignupNoticeBlock({
  variant,
  eyebrow,
  title,
  description,
  actionTo,
  actionLabel,
  note,
  className,
}: SignupNoticeBlockProps) {
  const isSuccess = variant === 'success'

  return (
    <Card
      className={cn(
        'relative z-10 w-full max-w-md overflow-hidden rounded-3xl border-slate-200/90 bg-white/95 p-7 text-center shadow-[0_20px_60px_-15px_rgba(0,0,0,0.2)] backdrop-blur-xl sm:p-9 dark:border-slate-800/90 dark:bg-[#0c1220]/95 dark:shadow-[0_25px_80px_-20px_rgba(0,0,0,0.75)]',
        className,
      )}
    >
      <CardHeader className="items-center p-0 text-center">
        <div
          className={cn(
            'mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl',
            isSuccess
              ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400'
              : 'bg-amber-100 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400',
          )}
        >
          {isSuccess ? (
            <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
          ) : (
            <ShieldAlert className="h-6 w-6" aria-hidden="true" />
          )}
        </div>

        {eyebrow ? (
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-brand-600 dark:text-brand-400">
            {eyebrow}
          </p>
        ) : null}

        <CardTitle className="mt-1 text-2xl">{title}</CardTitle>
        <CardDescription className="mt-2 leading-relaxed">{description}</CardDescription>
      </CardHeader>

      <CardContent className="mt-6 p-0">
        <Button asChild className="h-11 w-full shadow-md shadow-brand-500/20">
          <Link to={actionTo}>{actionLabel}</Link>
        </Button>

        {note ? (
          <p className="mt-6 text-center text-xs text-ink-400 dark:text-slate-500">{note}</p>
        ) : null}
      </CardContent>
    </Card>
  )
}
