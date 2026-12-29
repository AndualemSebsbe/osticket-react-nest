import { FormEvent, useMemo, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { FormModal } from '../../components/FormModal'
import { btnGhost, btnPrimary, Card, DataTable, Field, inputClass, PageHeader } from '../../components/ui'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { useDialogs } from '../../context/DialogContext'
import { newId, removeRecord, upsertRecord } from '../../lib/store'
import type { Database } from '../../types'
import { Button } from '../../components/ui/button'

type FieldType = 'text' | 'textarea' | 'select' | 'number' | 'checkbox' | 'email'

export interface ManagerField {
  name: string
  label: string
  type: FieldType
  options?: { value: string; label: string }[]
  required?: boolean
  span2?: boolean
}

export function EntityManager<K extends keyof Database>({
  title,
  subtitle,
  collection,
  rows,
  columns,
  fields,
  defaults,
  onCreate,
  onUpdate,
  onDelete,
}: {
  title: string
  subtitle: string
  collection: K
  rows: { id: string }[]
  columns: { key: string; label: string; render?: (row: Record<string, unknown>) => string }[]
  fields: ManagerField[]
  defaults: Record<string, unknown>
  onCreate?: (record: Record<string, unknown>) => Promise<Record<string, unknown>>
  onUpdate?: (record: Record<string, unknown>) => Promise<Record<string, unknown>>
  onDelete?: (id: string) => Promise<void>
}) {
  const { confirm, success: showSuccess, error: showError } = useDialogs()
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [q, setQ] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase()
    if (!query) return rows
    return rows.filter((row) => JSON.stringify(row).toLowerCase().includes(query))
  }, [rows, q])

  const current = (editing === 'new' ? defaults : rows.find((r) => r.id === editing)) as Record<string, unknown> | undefined

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    let next: Record<string, unknown> = { ...current, id: (current?.id as string) || newId() }
    for (const field of fields) {
      const existing = current?.[field.name]
      if (field.type === 'checkbox') next[field.name] = form.get(field.name) === 'on'
      else if (field.type === 'number') next[field.name] = Number(form.get(field.name) || 0)
      else if (Array.isArray(existing) || field.name === 'permissions' || field.name === 'memberIds') {
        next[field.name] = String(form.get(field.name) ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      } else {
        const rawValue = String(form.get(field.name) ?? '')
        next[field.name] = field.type === 'select' && rawValue === '__none__' ? '' : rawValue
      }
    }
    setSaving(true)
    setSaveError('')
    try {
      const isNew = editing === 'new'
      if (isNew && onCreate) next = { ...next, ...await onCreate(next) }
      else if (!isNew && onUpdate) next = { ...next, ...await onUpdate(next) }
      upsertRecord(collection, next as never)
      setEditing(null)
      void showSuccess({
        title: isNew ? `${title} Created` : `${title} Saved`,
        description: `Record has been ${isNew ? 'created' : 'updated'} successfully.`,
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Could not save this record.'
      setSaveError(msg)
      void showError({ title: `Unable to Save ${title}`, description: msg })
    } finally {
      setSaving(false)
    }
  }

  async function deleteRow(id: string) {
    if (!(await confirm({
      title: 'Delete record',
      description: 'Delete this record? This action cannot be undone.',
      confirmLabel: 'Delete',
    }))) return
    setSaving(true)
    setSaveError('')
    try {
      if (onDelete) await onDelete(id)
      removeRecord(collection, id)
      void showSuccess({
        title: `${title} Deleted`,
        description: 'Record has been deleted.',
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Could not delete this record.'
      setSaveError(msg)
      void showError({ title: `Unable to Delete ${title}`, description: msg })
    } finally {
      setSaving(false)
    }
  }

  function cell(row: Record<string, unknown>, col: (typeof columns)[number]) {
    return col.render ? col.render(row) : String(row[col.key] ?? '—')
  }

  return (
    <div className="min-w-0">
      <PageHeader
        title={title}
        subtitle={subtitle}
        actions={
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className={`${inputClass} sm:max-w-xs`} />
            <Button variant="default" type="button" className={btnPrimary} onClick={() => setEditing('new')}>
              Add new
            </Button>
          </div>
        }
      />

      <FormModal
        open={Boolean(editing && current)}
        onOpenChange={(open) => { if (!open && !saving) setEditing(null) }}
        title={editing === 'new' ? `Add ${title}` : `Edit ${title}`}
        size="lg"
      >
        {editing && current ? (
          <>
            {saveError ? <p role="alert" className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{saveError}</p> : null}
            <form key={editing === 'new' ? 'new' : editing} onSubmit={onSave} className="grid gap-4 sm:grid-cols-2">
              {fields.map((field) => (
                <Field key={field.name} label={field.label} className={field.span2 ? 'sm:col-span-2' : ''}>
                  {field.type === 'textarea' ? (
                    <textarea
                      name={field.name}
                      required={field.required}
                      rows={4}
                      defaultValue={Array.isArray(current[field.name]) ? (current[field.name] as string[]).join(', ') : String(current[field.name] ?? '')}
                      className={inputClass}
                    />
                  ) : field.type === 'select' ? (
                    <Select name={field.name} defaultValue={String(current[field.name] ?? '') === '' ? '__none__' : String(current[field.name] ?? '')}>
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(field.options ?? []).map((o) => {
                          const optionValue = o.value === '' ? '__none__' : o.value
                          return (
                            <SelectItem key={optionValue} value={optionValue}>
                              {o.label}
                            </SelectItem>
                          )
                        })}
                      </SelectContent>
                    </Select>
                  ) : field.type === 'checkbox' ? (
                    <input name={field.name} type="checkbox" defaultChecked={Boolean(current[field.name])} className="h-4 w-4" />
                  ) : (
                    <input
                      name={field.name}
                      type={field.type}
                      required={field.required}
                      defaultValue={Array.isArray(current[field.name]) ? (current[field.name] as string[]).join(', ') : String(current[field.name] ?? '')}
                      className={inputClass}
                    />
                  )}
                </Field>
              ))}
              <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4 sm:col-span-2">
                <Button variant="outline" type="button" className={btnGhost} disabled={saving} onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button variant="default" type="submit" className={btnPrimary} disabled={saving}>
                  {saving ? 'Saving…' : 'Save'}
                </Button>
              </div>
            </form>
          </>
        ) : null}
      </FormModal>

      {!editing && saveError ? <p role="alert" className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{saveError}</p> : null}

      <DataTable
        rows={filtered as Record<string, unknown>[]}
        rowKey={(row) => String(row.id)}
        empty="No records."
        columns={[
          ...columns.map((col) => ({
            key: col.key,
            label: col.label,
            render: (row: Record<string, unknown>) => cell(row, col),
          })),
          {
            key: 'actions',
            label: 'Actions',
            render: (row: Record<string, unknown>) => (
              <div className="flex flex-wrap items-center gap-1">
                <Button variant="ghost" size="icon"
                  type="button"
                  title="Edit record"
                  aria-label="Edit record"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
                  onClick={() => setEditing(String(row.id))}
                >
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="icon"
                  type="button"
                  title="Delete record"
                  aria-label="Delete record"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                  onClick={() => void deleteRow(String(row.id))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ),
          },
        ]}
        renderCard={(row) => (
          <Card>
            {columns.map((col, i) => (
              <p key={col.key} className={`break-words text-sm ${i === 0 ? 'font-medium' : ''}`}>
                {i === 0 ? cell(row, col) : (
                  <>
                    <span className="text-ink-400">{col.label}: </span>
                    {cell(row, col)}
                  </>
                )}
              </p>
            ))}
            <div className="mt-3 flex flex-wrap items-center gap-1">
              <Button variant="ghost" size="icon"
                type="button"
                title="Edit record"
                aria-label="Edit record"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
                onClick={() => setEditing(String(row.id))}
              >
                <Pencil className="h-4 w-4" />
              </Button>
              <Button variant="ghost" size="icon"
                type="button"
                title="Delete record"
                aria-label="Delete record"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                onClick={() => void deleteRow(String(row.id))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </Card>
        )}
      />
    </div>
  )
}
