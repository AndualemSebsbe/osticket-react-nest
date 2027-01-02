import { FormEvent, useEffect, useState } from 'react'
import { FileText, Pencil, SlidersHorizontal } from 'lucide-react'
import { FormModal } from '../../components/FormModal'
import { RichTextEditor } from '../../components/RichTextEditor'
import { btnGhost, btnPrimary, Card, Field, inputClass } from '../../components/ui'
import { Button } from '../../components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select'
import { useDialogs } from '../../context/DialogContext'
import {
  getApiUserSettings,
  saveApiUserSettings,
  saveApiUserSettingsTemplate,
  type ApiUserSettingsResponse,
  type ApiUserSettingsTemplate,
  type ApiUserSettingsValues,
} from '../../lib/api'
import { formatDate } from '../../lib/format'
import { saveSettings } from '../../lib/store'

type UserSettingsTab = 'settings' | 'templates'

const ATTEMPT_OPTIONS = Array.from({ length: 10 }, (_, idx) => idx + 1)

function messageOf(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback
}

export function AdminUserSettings() {
  const { success, error: showError } = useDialogs()
  const [data, setData] = useState<ApiUserSettingsResponse | null>(null)
  const [values, setValues] = useState<ApiUserSettingsValues | null>(null)
  const [tab, setTab] = useState<UserSettingsTab>('settings')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const [editingTemplate, setEditingTemplate] = useState<ApiUserSettingsTemplate | null>(null)
  const [tplName, setTplName] = useState('')
  const [tplNotes, setTplNotes] = useState('')
  const [tplBody, setTplBody] = useState('')
  const [tplActive, setTplActive] = useState(true)
  const [savingTemplate, setSavingTemplate] = useState(false)

  async function load(showSpinner = true) {
    if (showSpinner) setLoading(true)
    try {
      const result = await getApiUserSettings()
      setData(result)
      setValues(result.values)
      setError('')
    } catch (err) {
      setError(messageOf(err, 'Could not load user settings.'))
    } finally {
      if (showSpinner) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  function setValue<K extends keyof ApiUserSettingsValues>(key: K, value: ApiUserSettingsValues[K]) {
    setValues((current) => (current ? { ...current, [key]: value } : current))
  }

  function resetChanges() {
    if (data) {
      setValues(data.values)
      setError('')
    }
  }

  async function onSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!values) return
    if (!Number.isInteger(values.clientSessionTimeout) || values.clientSessionTimeout < 0) {
      const msg = 'User Session Timeout must be a whole number of minutes (0 to disable).'
      setError(msg)
      void showError({ title: 'Invalid User Settings', description: msg })
      return
    }
    setSaving(true)
    setError('')
    try {
      const saved = await saveApiUserSettings(values)
      setData(saved)
      setValues(saved.values)
      saveSettings({
        registrationMode: saved.values.clientRegistration,
        verifyEmail: saved.values.clientVerifyEmail,
      })
      void success({
        title: 'User Settings Saved',
        description: 'End-user general and authentication settings have been updated.',
      })
    } catch (err) {
      const msg = messageOf(err, 'Could not save user settings.')
      setError(msg)
      void showError({ title: 'Unable to Save User Settings', description: msg })
    } finally {
      setSaving(false)
    }
  }

  function openTemplateEditor(tpl: ApiUserSettingsTemplate) {
    setEditingTemplate(tpl)
    setTplName(tpl.name)
    setTplNotes(tpl.notes)
    setTplBody(tpl.body)
    setTplActive(tpl.isActive)
  }

  async function onSaveTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editingTemplate) return
    if (!tplName.trim()) {
      void showError({
        title: 'Missing Subject / Name',
        description: 'Please enter a name or subject line for this template.',
      })
      return
    }
    setSavingTemplate(true)
    try {
      const templates = await saveApiUserSettingsTemplate(editingTemplate.type, {
        name: tplName.trim(),
        notes: tplNotes.trim(),
        body: tplBody,
        isActive: tplActive,
      })
      setData((current) => (current ? { ...current, templates } : current))
      const savedTitle = editingTemplate.title
      setEditingTemplate(null)
      void success({
        title: 'Template Saved',
        description: `The “${savedTitle}” template has been updated.`,
      })
    } catch (err) {
      void showError({
        title: 'Unable to Save Template',
        description: messageOf(err, 'Could not save the template.'),
      })
    } finally {
      setSavingTemplate(false)
    }
  }

  if (loading) {
    return (
      <Card>
        <div className="py-8 text-center text-sm text-ink-500">Loading user settings…</div>
      </Card>
    )
  }

  if (!data || !values) {
    return (
      <Card>
        <div className="space-y-3 py-6 text-center">
          <p className="text-sm text-rose-600">{error || 'Unable to load user settings.'}</p>
          <Button type="button" variant="ghost" className={btnGhost} onClick={() => void load()}>
            Retry
          </Button>
        </div>
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="ghost"
          onClick={() => setTab('settings')}
          className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm ${
            tab === 'settings' ? 'bg-brand-600 text-white hover:bg-brand-700 hover:text-white' : 'bg-surface ring-1 ring-line'
          }`}
        >
          <SlidersHorizontal className="h-4 w-4" />
          Settings
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => setTab('templates')}
          className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm ${
            tab === 'templates' ? 'bg-brand-600 text-white hover:bg-brand-700 hover:text-white' : 'bg-surface ring-1 ring-line'
          }`}
        >
          <FileText className="h-4 w-4" />
          Templates
        </Button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
          {error}
        </div>
      )}

      {tab === 'settings' ? (
        <Card>
          <form onSubmit={onSave} className="space-y-8">
            <section className="space-y-4">
              <div className="border-b border-line pb-2">
                <h2 className="text-base font-semibold text-ink-900">General Settings</h2>
                <p className="text-xs text-ink-500">
                  Configure how end-user names and avatars are displayed across the client portal and staff panel.
                </p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name Formatting">
                  <Select
                    value={values.clientNameFormat}
                    onValueChange={(value) => setValue('clientNameFormat', value)}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {data.options.nameFormats.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Avatar Source">
                  <Select
                    value={values.clientAvatar}
                    onValueChange={(value) => setValue('clientAvatar', value)}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {data.options.avatarSources.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
            </section>

            <section className="space-y-4">
              <div className="border-b border-line pb-2">
                <h2 className="text-base font-semibold text-ink-900">Authentication Settings</h2>
                <p className="text-xs text-ink-500">
                  Control end-user registration rules, password policy, login lockout limits, session lifetimes, and quick access.
                </p>
              </div>

              <div className="space-y-5">
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 rounded border-line text-brand-600 focus:ring-brand-500"
                    checked={values.clientsOnly}
                    onChange={(event) => setValue('clientsOnly', event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium text-ink-900">Registration Required</span>
                    <span className="block text-xs text-ink-500">
                      Require registration and login to create tickets.
                    </span>
                  </span>
                </label>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Registration Method">
                    <Select
                      value={values.clientRegistration}
                      onValueChange={(value) =>
                        setValue('clientRegistration', value as ApiUserSettingsValues['clientRegistration'])
                      }
                    >
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {data.options.registrationMethods.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>

                  <Field label="Password Policy">
                    <Select
                      value={values.clientPasswdPolicy || '__all__'}
                      onValueChange={(value) =>
                        setValue('clientPasswdPolicy', value === '__all__' ? '' : value)
                      }
                    >
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {data.options.passwordPolicies.map((option) => (
                          <SelectItem key={option.value || '__all__'} value={option.value || '__all__'}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>

                <div className="space-y-2 rounded-lg border border-line bg-paper/50 p-4">
                  <div className="text-sm font-medium text-ink-900">User Excessive Logins</div>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-ink-700">
                    <Select
                      value={String(values.clientMaxLogins)}
                      onValueChange={(value) => setValue('clientMaxLogins', Number(value))}
                    >
                      <SelectTrigger className={`${inputClass} w-20`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ATTEMPT_OPTIONS.map((num) => (
                          <SelectItem key={num} value={String(num)}>
                            {num}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <span>failed login attempt(s) allowed before a lock-out is enforced</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-ink-700">
                    <Select
                      value={String(values.clientLoginTimeout)}
                      onValueChange={(value) => setValue('clientLoginTimeout', Number(value))}
                    >
                      <SelectTrigger className={`${inputClass} w-20`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ATTEMPT_OPTIONS.map((num) => (
                          <SelectItem key={num} value={String(num)}>
                            {num}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <span>minutes locked out</span>
                  </div>
                </div>

                <div className="max-w-xs">
                  <Field label="User Session Timeout (minutes)">
                    <input
                      type="number"
                      min={0}
                      max={10080}
                      className={inputClass}
                      value={values.clientSessionTimeout}
                      onChange={(event) => setValue('clientSessionTimeout', Number(event.target.value))}
                    />
                  </Field>
                  <p className="mt-1 text-xs text-ink-500">
                    Maximum idle time before a client session expires. Enter 0 to disable idle timeout.
                  </p>
                </div>

                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 rounded border-line text-brand-600 focus:ring-brand-500"
                    checked={values.allowAuthTokens}
                    onChange={(event) => setValue('allowAuthTokens', event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium text-ink-900">Authentication Token</span>
                    <span className="block text-xs text-ink-500">
                      Enable use of authentication tokens to auto-login users from ticket access links sent via email.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 rounded border-line text-brand-600 focus:ring-brand-500"
                    checked={values.clientVerifyEmail}
                    onChange={(event) => setValue('clientVerifyEmail', event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium text-ink-900">Client Quick Access</span>
                    <span className="block text-xs text-ink-500">
                      Require email verification on the “Check Ticket Status” page.
                    </span>
                  </span>
                </label>
              </div>
            </section>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
              <Button
                type="button"
                variant="ghost"
                className={btnGhost}
                onClick={resetChanges}
                disabled={saving}
              >
                Reset Changes
              </Button>
              <Button type="submit" className={btnPrimary} disabled={saving}>
                {saving ? 'Saving…' : 'Save Changes'}
              </Button>
            </div>
          </form>
        </Card>
      ) : (
        <Card>
          <div className="space-y-4">
            <div className="border-b border-line pb-2">
              <h2 className="text-base font-semibold text-ink-900">
                Authentication and Registration Templates &amp; Pages
              </h2>
              <p className="text-xs text-ink-500">
                Customize the email templates and portal pages shown to end-users during sign-in, password reset, guest ticket lookup, and account registration.
              </p>
            </div>

            <div className="divide-y divide-line rounded-lg border border-line">
              {data.templates.map((tpl) => (
                <div
                  key={tpl.type}
                  className="flex flex-col gap-3 p-4 transition-colors hover:bg-paper/60 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600 dark:bg-brand-950/50 dark:text-brand-300">
                      <FileText className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openTemplateEditor(tpl)}
                          className="text-left text-sm font-semibold text-brand-700 hover:underline dark:text-brand-300"
                        >
                          {tpl.title}
                        </button>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            tpl.isActive
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          {tpl.isActive ? 'Active' : 'Disabled'}
                        </span>
                      </div>
                      <p className="text-xs text-ink-600">{tpl.summary}</p>
                      <p className="text-[11px] italic text-ink-400">
                        {tpl.updated ? `Last Updated ${formatDate(tpl.updated)}` : 'Default template (not yet customized)'}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 sm:pl-4">
                    <Button
                      type="button"
                      variant="ghost"
                      className={btnGhost}
                      onClick={() => openTemplateEditor(tpl)}
                    >
                      <Pencil className="mr-1.5 h-3.5 w-3.5" />
                      Edit
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Card>
      )}

      {editingTemplate && (
        <FormModal
          open={Boolean(editingTemplate)}
          onOpenChange={(open) => {
            if (!open) setEditingTemplate(null)
          }}
          title={editingTemplate.title}
          description={`Manage content for the “${editingTemplate.type}” template.`}
          size="xl"
        >
          <form onSubmit={onSaveTemplate} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name / Subject">
                <input
                  type="text"
                  className={inputClass}
                  value={tplName}
                  onChange={(event) => setTplName(event.target.value)}
                  required
                />
              </Field>
              <Field label="Status">
                <label className="flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-sm">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-line text-brand-600 focus:ring-brand-500"
                    checked={tplActive}
                    onChange={(event) => setTplActive(event.target.checked)}
                  />
                  <span>{tplActive ? 'Active' : 'Disabled'}</span>
                </label>
              </Field>
            </div>

            <Field label="Template Body">
              <RichTextEditor
                value={tplBody}
                onChange={setTplBody}
                placeholder="Write template content here..."
                minHeight="min-h-[240px]"
              />
            </Field>

            <Field label="Internal Notes">
              <textarea
                rows={2}
                className={inputClass}
                value={tplNotes}
                onChange={(event) => setTplNotes(event.target.value)}
              />
            </Field>

            <div className="flex justify-end gap-2 border-t border-line pt-3">
              <Button
                type="button"
                variant="ghost"
                className={btnGhost}
                onClick={() => setEditingTemplate(null)}
                disabled={savingTemplate}
              >
                Cancel
              </Button>
              <Button type="submit" className={btnPrimary} disabled={savingTemplate}>
                {savingTemplate ? 'Saving…' : 'Save Template'}
              </Button>
            </div>
          </form>
        </FormModal>
      )}
    </div>
  )
}
