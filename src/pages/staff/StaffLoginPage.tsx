import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { useLogo } from '../../hooks/useLogo'
import { useDb } from '../../hooks/useDb'
import { hydratePublicBrandingFromApi } from '../../lib/store'
import { isAdminRole, isStaffRole } from '../../lib/roles'
import { LoginBackdrop, LoginBlock } from '../../components/blocks/login-block'

function maskIdentifier(value: string) {
  const at = value.indexOf('@')
  if (at > 0) return value[0] + '***' + value.slice(at)
  return value.length > 2 ? value[0] + '***' + value.slice(-1) : '***'
}

function DefaultAgentBadge() {
  return (
    <div className="relative flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#004ce6] to-[#0038b3] shadow-md shadow-blue-500/25">
      <svg
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-9 w-9 text-white"
        aria-hidden="true"
      >
        <path d="M32 6V11" stroke="#FDE047" strokeWidth="2.5" strokeLinecap="round" />
        <path d="M22 9L25 13.5" stroke="#FDE047" strokeWidth="2.5" strokeLinecap="round" />
        <path d="M42 9L39 13.5" stroke="#FDE047" strokeWidth="2.5" strokeLinecap="round" />
        <path
          d="M32 15C32 15 41 17 44 23C44 33 36 39 32 41C28 39 20 33 20 23C23 17 32 15 32 15Z"
          fill="#3B82F6"
          stroke="#FFFFFF"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path
          d="M28 25C28 22.8 29.8 21 32 21C34.2 21 36 22.8 36 25V27H28V25Z"
          stroke="#FFFFFF"
          strokeWidth="1.75"
          fill="none"
        />
        <rect x="26.5" y="27" width="11" height="8" rx="2" fill="#FFFFFF" />
        <path
          d="M13 36C15 34 19 33 23 37L28 42C26 44 21 44 17 41L13 36Z"
          fill="#FFFFFF"
          fillOpacity="0.95"
        />
        <path
          d="M51 36C49 34 45 33 41 37L36 42C38 44 43 44 47 41L51 36Z"
          fill="#FFFFFF"
          fillOpacity="0.95"
        />
        <path
          d="M18 43C22 47 28 49 32 49C36 49 42 47 46 43"
          stroke="#93C5FD"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>
    </div>
  )
}

export function StaffLoginPage() {
  const { login, user, ready } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const staffLogoUrl = useLogo('staff')
  const backdropUrl = useLogo('backdrop')
  const db = useDb()
  const helpdeskName = db.settings.helpdeskName || 'osTicket'

  useEffect(() => {
    void hydratePublicBrandingFromApi()
  }, [])

  useEffect(() => {
    if (!ready || !user || !isStaffRole(user.role)) return
    navigate(isAdminRole(user.role) ? '/scp/admin' : '/scp', { replace: true })
  }, [navigate, ready, user])

  async function handleLogin({ email, password }: { email: string; password: string }) {
    console.info('[staff-login/ui] submit', {
      identifier: maskIdentifier(email),
      passwordProvided: Boolean(password),
    })
    setSubmitting(true)
    setError('')
    try {
      const result = await login(email, password)
      if (!result.user) {
        const message = result.error || 'Staff sign-in failed. Please check your credentials.'
        console.error('[staff-login/ui] sign-in returned an error', message)
        setError(message)
        return
      }
      console.info('[staff-login/ui] sign-in complete', {
        userId: result.user.id,
        role: result.user.role,
      })
      navigate(isAdminRole(result.user.role) ? '/scp/admin' : '/scp', {
        replace: true,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Staff sign-in failed.'
      console.error('[staff-login/ui] submit handler threw', err)
      setError(message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <LoginBackdrop backdropUrl={backdropUrl || undefined}>
      {(mouse) => (
        <LoginBlock
          logoUrl={staffLogoUrl || undefined}
          logoAlt={helpdeskName}
          fallbackLogo={<DefaultAgentBadge />}
          eyebrow="Staff Control Panel"
          title="Agent Panel"
          description="Sign in to manage tickets, assist users, and stay productive."
          emailLabel="Email"
          emailType="text"
          emailAutoComplete="username"
          emailPlaceholder="Email or username"
          forgotPasswordTo="/scp/login/pwreset"
          submitting={submitting}
          error={error}
          onSubmit={handleLogin}
          className="transition-transform duration-300 ease-out"
          style={{
            transform: `perspective(1000px) rotateX(${mouse.y * -1.8}deg) rotateY(${mouse.x * 1.8}deg) translateZ(8px)`,
          }}
          footer={
            <Link
              to="/"
              className="font-semibold text-brand-600 transition hover:text-brand-700 hover:underline dark:text-brand-400 dark:hover:text-brand-300"
            >
              Client portal
            </Link>
          }
          note={`${helpdeskName} Support System`}
        />
      )}
    </LoginBackdrop>
  )
}
