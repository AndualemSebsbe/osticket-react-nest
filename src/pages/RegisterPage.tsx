import { FormEvent, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useDb } from '../hooks/useDb'
import { listApiBranches } from '../lib/api'

import { inputClass } from "../components/ui"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select'
import { Button } from '../components/ui/button'

export function RegisterPage() {
  const { register } = useAuth()
  const db = useDb()
  const registrationMode = db.settings.registrationMode || 'public'
  const [error, setError] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([])
  const [branchId, setBranchId] = useState('')

  useEffect(() => {
    let active = true
    void listApiBranches().then(({ branches: items }) => {
      if (active) setBranches(items)
    }).catch((err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : 'Could not load branches.')
    })
    return () => { active = false }
  }, [])

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const password = String(form.get('password'))
    if (password !== String(form.get('confirm'))) {
      setError('Passwords do not match.')
      return
    }
    const phone = String(form.get('phone') || '').trim().replace(/\D/g, '')
    if (phone && !/^0[79]\d{8}$/.test(phone)) {
      setError('Phone number must be in the format 0909090909 or 0707070707 (10 digits starting with 09 or 07).')
      return
    }
    const employeeId = String(form.get('employeeId') || '').trim()
    if (!employeeId) {
      setError('Employee ID is required.')
      return
    }
    try {
      await register({
        name: String(form.get('name')),
        email: String(form.get('email')),
        password,
        phone,
        employeeId,
        branchId,
      })
      setSubmitted(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not register.')
    }
  }

  return (
    <div className="mx-auto max-w-md">
      <h1 className="text-2xl font-semibold">Create an account</h1>
      {registrationMode !== 'public' ? (
        <div className="mt-6 space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
          <h2 className="font-semibold">
            {registrationMode === 'disabled' ? 'Registration is disabled' : 'Registration is private'}
          </h2>
          <p>
            {registrationMode === 'disabled'
              ? 'New client registrations are currently disabled by the administrator.'
              : 'Only agents or administrators can create new client accounts.'}
          </p>
          <Link to="/login" className="inline-flex font-semibold text-brand-700">Return to sign in</Link>
        </div>
      ) : submitted ? (
        <div className="mt-6 space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm text-emerald-900">
          <h2 className="font-semibold">Account submitted for review</h2>
          <p>An administrator must verify your account before you can sign in. You can return to sign in after approval.</p>
          <Link to="/login" className="inline-flex font-semibold text-brand-700">Go to sign in</Link>
        </div>
      ) : (
      <form onSubmit={onSubmit} className="mt-6 space-y-4 rounded-2xl border border-line bg-surface p-5 shadow-sm">
        {error ? <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p> : null}
        <label className="block text-sm font-medium">
          Full name
          <input required name="name" className={inputClass + " mt-1"} />
        </label>
        <label className="block text-sm font-medium">
          Email
          <input required type="email" name="email" className={inputClass + " mt-1"} />
        </label>
        <label className="block text-sm font-medium">
          Phone
          <input
            name="phone"
            inputMode="numeric"
            maxLength={10}
            placeholder="Please enter your phone number"
            className={inputClass + " mt-1"}
            onInput={(e) => {
              const el = e.currentTarget
              el.value = el.value.replace(/\D/g, '').slice(0, 10)
            }}
          />
        </label>
        <label className="block text-sm font-medium">
          Employee ID
          <input required name="employeeId" maxLength={64} className={inputClass + " mt-1"} />
        </label>
        <div className="block text-sm font-medium">
          <span>Branch</span>
          <div className="mt-1">
            <Select value={branchId || '__none__'} onValueChange={(v) => setBranchId(v === '__none__' ? '' : v)}>
              <SelectTrigger aria-label="Branch">
                <SelectValue placeholder="Select a branch" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">Select a branch</SelectItem>
                {branches.map((branch) => (
                  <SelectItem key={branch.id} value={branch.id}>{branch.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <label className="block text-sm font-medium">
          Password
          <input required minLength={6} name="password" type="password" className={inputClass + " mt-1"} />
        </label>
        <label className="block text-sm font-medium">
          Confirm password
          <input required name="confirm" type="password" className={inputClass + " mt-1"} />
        </label>
        <Button variant="default" type="submit" className="w-full rounded-xl bg-brand-600 py-2.5 font-semibold text-white">
          Register
        </Button>
        <p className="text-center text-sm">
          Already have an account? <Link to="/login" className="font-medium text-brand-600">Sign in</Link>
        </p>
      </form>
      )}
    </div>
  )
}
