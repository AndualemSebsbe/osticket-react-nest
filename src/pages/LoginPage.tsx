import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ShieldCheck } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useDialogs } from '../context/DialogContext'
import { useLogo } from '../hooks/useLogo'
import { useDb } from '../hooks/useDb'
import { LoginBlock } from '../components/blocks/login-block'

export function LoginPage() {
  const { loginClient } = useAuth()
  const { alert } = useDialogs()
  const navigate = useNavigate()
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const clientLogoUrl = useLogo('client')
  const db = useDb()
  const helpdeskName = db.settings.helpdeskName || 'IT Ticket Management System'
  const canRegister = (db.settings.registrationMode || 'public') === 'public'

  async function handleLogin({ email, password }: { email: string; password: string }) {
    setSubmitting(true)
    setError('')
    try {
      const result = await loginClient(email, password)
      if (!result.user) {
        if (result.banned) {
          await alert({
            variant: 'error',
            title: 'Account Access Restricted',
            description:
              'Your email address has been banned from this platform. You are no longer permitted to access the client portal or submit support tickets. If you believe this restriction was applied in error, please contact the help desk administrator.',
          })
          return
        }
        setError(result.error || 'Sign-in failed. Check your email and password.')
        return
      }
      navigate('/tickets')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto flex justify-center py-2 sm:py-6">
      <LoginBlock
        logoUrl={clientLogoUrl || undefined}
        logoAlt={helpdeskName}
        fallbackLogo={
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-md shadow-brand-500/25">
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </div>
        }
        eyebrow="Client Support Portal"
        title="Sign in"
        description="Track every ticket in one place, open a new ticket, or check ticket status."
        emailLabel="Email"
        emailType="email"
        emailAutoComplete="email"
        emailPlaceholder="you@example.com"
        forgotPasswordTo="/forgot"
        submitting={submitting}
        error={error}
        onSubmit={handleLogin}
        footer={
          <div className="space-y-2">
            {canRegister ? (
              <p>
                Not yet registered?{' '}
                <Link
                  to="/register"
                  className="font-semibold text-brand-600 transition hover:text-brand-700 hover:underline dark:text-brand-400"
                >
                  Create an account
                </Link>
              </p>
            ) : null}
            <p>
              I am an agent —{' '}
              <Link
                to="/scp/login"
                className="font-semibold text-brand-600 transition hover:text-brand-700 hover:underline dark:text-brand-400"
              >
                sign in here
              </Link>
            </p>
          </div>
        }
        note={`${helpdeskName} Support Center`}
      />
    </div>
  )
}
