import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { UserPlus } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useDb } from '../hooks/useDb'
import { useLogo } from '../hooks/useLogo'
import { listApiBranches } from '../lib/api'
import {
  SignupBlock,
  SignupNoticeBlock,
  type SignupFormValues,
  type SignupOption,
} from '../components/blocks/signup-block'

export function RegisterPage() {
  const { register } = useAuth()
  const db = useDb()
  const clientLogoUrl = useLogo('client')
  const helpdeskName = db.settings.helpdeskName || 'IT Ticket Management System'
  const registrationMode = db.settings.registrationMode || 'public'

  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [branches, setBranches] = useState<SignupOption[]>([])
  const [branchesLoading, setBranchesLoading] = useState(true)
  const [branchId, setBranchId] = useState('')

  useEffect(() => {
    let active = true
    setBranchesLoading(true)
    void listApiBranches()
      .then(({ branches: items }) => {
        if (active) setBranches(items)
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'Could not load branches.')
      })
      .finally(() => {
        if (active) setBranchesLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  async function handleSignup(values: SignupFormValues) {
    setError('')
    if (values.password !== values.confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    if (values.phone && !/^0[79]\d{8}$/.test(values.phone)) {
      setError(
        'Phone number must be in the format 0909090909 or 0707070707 (10 digits starting with 09 or 07).',
      )
      return
    }
    if (!values.employeeId) {
      setError('Employee ID is required.')
      return
    }
    setSubmitting(true)
    try {
      await register({
        name: values.name,
        email: values.email,
        password: values.password,
        phone: values.phone,
        employeeId: values.employeeId,
        branchId: values.branchId,
      })
      setSubmitted(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not register.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto flex justify-center py-2 sm:py-6">
      {registrationMode !== 'public' ? (
        <SignupNoticeBlock
          variant="warning"
          eyebrow="Client Support Portal"
          title={registrationMode === 'disabled' ? 'Registration is disabled' : 'Registration is private'}
          description={
            registrationMode === 'disabled'
              ? 'New client registrations are currently disabled by the administrator.'
              : 'Only agents or administrators can create new client accounts.'
          }
          actionTo="/login"
          actionLabel="Return to sign in"
          note={`${helpdeskName} Support Center`}
        />
      ) : submitted ? (
        <SignupNoticeBlock
          variant="success"
          eyebrow="Client Support Portal"
          title="Account submitted for review"
          description="An administrator must verify your account before you can sign in. You can return to sign in after approval."
          actionTo="/login"
          actionLabel="Go to sign in"
          note={`${helpdeskName} Support Center`}
        />
      ) : (
        <SignupBlock
          logoUrl={clientLogoUrl || undefined}
          logoAlt={helpdeskName}
          fallbackLogo={
            <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-md shadow-brand-500/25">
              <UserPlus className="h-6 w-6" aria-hidden="true" />
            </div>
          }
          eyebrow="Client Support Portal"
          title="Create an account"
          description="Register to open support tickets, track updates, and manage your requests."
          showPhone
          phonePlaceholder="09XXXXXXXX or 07XXXXXXXX"
          showEmployeeId
          employeeIdRequired
          branches={branches}
          branchValue={branchId}
          branchLoading={branchesLoading}
          onBranchChange={setBranchId}
          submitLabel="Register"
          submittingLabel="Creating account…"
          submitting={submitting}
          error={error}
          onSubmit={handleSignup}
          footer={
            <p>
              Already have an account?{' '}
              <Link
                to="/login"
                className="font-semibold text-brand-600 transition hover:text-brand-700 hover:underline dark:text-brand-400"
              >
                Sign in
              </Link>
            </p>
          }
          note={`${helpdeskName} Support Center`}
        />
      )}
    </div>
  )
}
