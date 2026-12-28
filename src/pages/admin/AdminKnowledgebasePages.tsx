import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  BookOpen,
  Download,
  FolderOpen,
  MessageSquareText,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
} from 'lucide-react'
import { FormModal } from '../../components/FormModal'
import { RichTextEditor } from '../../components/RichTextEditor'
import { btnGhost, btnPrimary, Card, Field, inputClass, PageHeader } from '../../components/ui'
import {
  CANNED_VARIABLE_GROUPS,
  buildSampleCannedContext,
  resolveCannedVariables,
} from '../../lib/cannedVariables'
import { Button } from '../../components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { Table, TableBody, TableCell, TableHeader, TableRow } from '../../components/ui/table'
import { useDialogs } from '../../context/DialogContext'
import {
  createApiKbCanned,
  createApiKbCategory,
  createApiKbFaq,
  deleteApiKbCanned,
  deleteApiKbCannedAttachment,
  deleteApiKbCategory,
  deleteApiKbFaq,
  deleteApiKbFaqAttachment,
  downloadApiKbCannedAttachment,
  downloadApiKbFaqAttachment,
  getApiKbOptions,
  listApiKbCanned,
  listApiKbCategories,
  listApiKbFaqs,
  massActionApiKbCanned,
  massActionApiKbCategories,
  massActionApiKbFaqs,
  updateApiKbCanned,
  updateApiKbCategory,
  updateApiKbFaq,
  uploadApiKbCannedAttachments,
  uploadApiKbFaqAttachments,
  type ApiKbAttachment,
  type ApiKbCannedResponse,
  type ApiKbCategory,
  type ApiKbFaq,
  type ApiKbOptions,
} from '../../lib/api'

const EMPTY_OPTIONS: ApiKbOptions = {
  categories: [],
  topics: [],
  departments: [],
}

function stripHtmlPreview(html: string): string {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function isHtmlContentEmpty(html: string): boolean {
  return stripHtmlPreview(html).length === 0 && !/<img|<iframe|<video|<audio/i.test(html || '')
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatDate(iso?: string) {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function faqStatusBadge(status: number) {
  if (status === 2) {
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:bg-amber-500/20 dark:text-amber-200">
        <Star className="h-3 w-3" /> Featured
      </span>
    )
  }
  if (status === 1) {
    return (
      <span className="inline-flex whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-200">
        Public
      </span>
    )
  }
  return (
    <span className="inline-flex whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700 dark:bg-slate-700/60 dark:text-slate-200">
      Internal
    </span>
  )
}

function categoryVisibilityBadge(ispublic: number) {
  if (ispublic === 2) {
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:bg-amber-500/20 dark:text-amber-200">
        <Star className="h-3 w-3" /> Featured
      </span>
    )
  }
  if (ispublic === 1) {
    return (
      <span className="inline-flex whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-200">
        Public
      </span>
    )
  }
  return (
    <span className="inline-flex whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700 dark:bg-slate-700/60 dark:text-slate-200">
      Private
    </span>
  )
}

function cannedStatusBadge(enabled: boolean) {
  return enabled ? (
    <span className="inline-flex whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-200">
      Active
    </span>
  ) : (
    <span className="inline-flex whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700 dark:bg-slate-700/60 dark:text-slate-200">
      Disabled
    </span>
  )
}

function orderCategories(items: ApiKbCategory[]) {
  const ids = new Set(items.map((item) => item.id))
  const byParent = new Map<string, ApiKbCategory[]>()
  for (const item of items) {
    const parentId = item.parentId && ids.has(item.parentId) ? item.parentId : ''
    const siblings = byParent.get(parentId) || []
    siblings.push(item)
    byParent.set(parentId, siblings)
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.name.localeCompare(b.name))
  }

  const ordered: Array<{ category: ApiKbCategory; depth: number }> = []
  const seen = new Set<string>()
  const visit = (parentId: string, depth: number) => {
    for (const category of byParent.get(parentId) || []) {
      if (seen.has(category.id)) continue
      seen.add(category.id)
      ordered.push({ category, depth })
      visit(category.id, depth + 1)
    }
  }
  visit('', 0)
  for (const category of items) {
    if (!seen.has(category.id)) ordered.push({ category, depth: 0 })
  }
  return ordered
}

// ---------------------------------------------------------------------------
// Shared Attachment Manager (ost_attachment / ost_file / ost_file_chunk)
// ---------------------------------------------------------------------------

function AttachmentsPanel({
  attachments,
  pendingFiles,
  onPendingChange,
  onDownload,
  onDeleteExisting,
  busy,
}: {
  attachments: ApiKbAttachment[]
  pendingFiles: File[]
  onPendingChange: (files: File[]) => void
  onDownload: (att: ApiKbAttachment) => void
  onDeleteExisting: (att: ApiKbAttachment) => void
  busy: boolean
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)

  function handleSelect(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return
    const next = [...pendingFiles, ...Array.from(fileList)].slice(0, 5)
    onPendingChange(next)
    if (inputRef.current) inputRef.current.value = ''
  }

  function removePending(index: number) {
    onPendingChange(pendingFiles.filter((_, idx) => idx !== index))
  }

  return (
    <div className="rounded-xl border border-line bg-paper/50 p-3 dark:bg-slate-900/30">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium text-ink-800 dark:text-slate-200">
          <Paperclip className="h-4 w-4 text-ink-500" />
          Attachments
          <span className="text-xs font-normal text-ink-500">
            ({attachments.length + pendingFiles.length})
          </span>
        </div>
        <div>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => handleSelect(e.target.files)}
          />
          <Button
            type="button"
            variant="outline"
            className={btnGhost}
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            <Upload className="mr-1.5 h-3.5 w-3.5" /> Add files
          </Button>
        </div>
      </div>

      {attachments.length === 0 && pendingFiles.length === 0 ? (
        <p className="mt-2 text-xs text-ink-500">
          No attachments yet. Up to 5 files (8 MB each, 15 MB combined) stored in database.
        </p>
      ) : (
        <ul className="mt-3 space-y-1.5">
          {attachments.map((att) => (
            <li
              key={att.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm"
            >
              <div className="min-w-0 truncate">
                <span className="font-medium text-ink-800 dark:text-slate-200">{att.name}</span>
                <span className="ml-2 text-xs text-ink-500">
                  {formatBytes(att.size)} · {att.mimeType}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  title="Download attachment"
                  aria-label={`Download ${att.name}`}
                  className="h-7 w-7 text-ink-500 hover:text-brand-700"
                  disabled={busy}
                  onClick={() => onDownload(att)}
                >
                  <Download className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  title="Remove attachment"
                  aria-label={`Remove ${att.name}`}
                  className="h-7 w-7 text-ink-500 hover:bg-rose-50 hover:text-rose-600"
                  disabled={busy}
                  onClick={() => onDeleteExisting(att)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </li>
          ))}
          {pendingFiles.map((file, idx) => (
            <li
              key={`${file.name}-${idx}`}
              className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-brand-300 bg-brand-50/40 px-3 py-1.5 text-sm dark:border-brand-500/40 dark:bg-brand-500/10"
            >
              <div className="min-w-0 truncate">
                <span className="font-medium text-brand-800 dark:text-brand-200">{file.name}</span>
                <span className="ml-2 text-xs text-brand-700/80 dark:text-brand-300">
                  {formatBytes(file.size)} · pending upload
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                title="Remove pending file"
                aria-label={`Remove ${file.name}`}
                className="h-7 w-7 text-ink-500 hover:bg-rose-50 hover:text-rose-600"
                disabled={busy}
                onClick={() => removePending(idx)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ===========================================================================
// 1. Superadmin Knowledgebase — FAQs (ost_faq, ost_faq_topic, ost_help_topic)
// ===========================================================================

export function AdminKbFaqsPage() {
  const { confirm } = useDialogs()
  const [options, setOptions] = useState<ApiKbOptions>(EMPTY_OPTIONS)
  const [faqs, setFaqs] = useState<ApiKbFaq[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [query, setQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [topicFilter, setTopicFilter] = useState('all')
  const [selectedIds, setSelectedIds] = useState<string[]>([])

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<ApiKbFaq | null>(null)
  const [selectedTopicIds, setSelectedTopicIds] = useState<string[]>([])
  const [categoryIdValue, setCategoryIdValue] = useState('')
  const [publishedValue, setPublishedValue] = useState('1')
  const [existingAttachments, setExistingAttachments] = useState<ApiKbAttachment[]>([])
  const [pendingFiles, setPendingFiles] = useState<File[]>([])

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [optRes, faqRes] = await Promise.all([
        getApiKbOptions(),
        listApiKbFaqs({
          q: query.trim() || undefined,
          categoryId: categoryFilter,
          status: statusFilter,
          topicId: topicFilter,
        }),
      ])
      setOptions(optRes)
      setFaqs(faqRes.faqs)
      setSelectedIds((prev) => prev.filter((id) => faqRes.faqs.some((f) => f.id === id)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load FAQ articles.')
    } finally {
      setLoading(false)
    }
  }, [query, categoryFilter, statusFilter, topicFilter])

  useEffect(() => {
    void loadData()
  }, [loadData])

  function openCreate() {
    setEditing(null)
    setError('')
    setNotice('')
    setCategoryIdValue(options.categories[0]?.id || '')
    setPublishedValue('1')
    setSelectedTopicIds([])
    setExistingAttachments([])
    setPendingFiles([])
    setModalOpen(true)
  }

  function openEdit(faq: ApiKbFaq) {
    setEditing(faq)
    setError('')
    setNotice('')
    setCategoryIdValue(faq.categoryId)
    setPublishedValue(String(faq.ispublished))
    setSelectedTopicIds(faq.topicIds || [])
    setExistingAttachments(faq.attachments || [])
    setPendingFiles([])
    setModalOpen(true)
  }

  function toggleTopic(id: string) {
    setSelectedTopicIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
  }

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const question = String(form.get('question') || '').trim()
    const answer = String(form.get('answer') || '').trim()
    const keywords = String(form.get('keywords') || '').trim()
    const notes = String(form.get('notes') || '').trim()

    if (!categoryIdValue) {
      setError('Please select a category.')
      return
    }

    setSaving(true)
    setError('')
    try {
      const payload = {
        categoryId: categoryIdValue,
        ispublished: Number(publishedValue),
        question,
        answer,
        keywords,
        notes,
        topicIds: selectedTopicIds,
      }
      const res = editing
        ? await updateApiKbFaq(editing.id, payload)
        : await createApiKbFaq(payload)

      if (pendingFiles.length > 0) {
        await uploadApiKbFaqAttachments(res.faq.id, pendingFiles)
      }

      setModalOpen(false)
      setEditing(null)
      setPendingFiles([])
      setNotice(editing ? 'FAQ article updated.' : 'FAQ article created.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save FAQ article.')
    } finally {
      setSaving(false)
    }
  }

  async function onDelete(faq: ApiKbFaq) {
    const ok = await confirm({
      title: 'Delete FAQ article',
      description: `Delete "${faq.question}"? Linked help topics and attachments will also be removed.`,
      confirmLabel: 'Delete',
    })
    if (!ok) return
    setSaving(true)
    setError('')
    try {
      await deleteApiKbFaq(faq.id)
      setNotice('FAQ article deleted.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete FAQ article.')
    } finally {
      setSaving(false)
    }
  }

  async function onMassAction(action: 'publish' | 'feature' | 'unpublish' | 'delete') {
    if (selectedIds.length === 0) return
    if (action === 'delete') {
      const ok = await confirm({
        title: 'Delete selected FAQs',
        description: `Delete ${selectedIds.length} selected FAQ article(s) and their attachments?`,
        confirmLabel: 'Delete',
      })
      if (!ok) return
    }
    setSaving(true)
    setError('')
    try {
      await massActionApiKbFaqs(action, selectedIds)
      setSelectedIds([])
      setNotice(`Applied "${action}" to selected FAQs.`)
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete bulk action.')
    } finally {
      setSaving(false)
    }
  }

  async function onDeleteAttachment(att: ApiKbAttachment) {
    if (!editing) return
    const ok = await confirm({
      title: 'Remove attachment',
      description: `Remove "${att.name}" from this FAQ article?`,
      confirmLabel: 'Remove',
    })
    if (!ok) return
    setSaving(true)
    try {
      await deleteApiKbFaqAttachment(editing.id, att.id)
      setExistingAttachments((prev) => prev.filter((item) => item.id !== att.id))
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove attachment.')
    } finally {
      setSaving(false)
    }
  }

  const allSelected = faqs.length > 0 && selectedIds.length === faqs.length
  const toggleAll = () => setSelectedIds(allSelected ? [] : faqs.map((f) => f.id))
  const toggleOne = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))

  const stats = useMemo(() => {
    const published = faqs.filter((f) => f.ispublished === 1).length
    const featured = faqs.filter((f) => f.ispublished === 2).length
    const internal = faqs.filter((f) => f.ispublished === 0).length
    return { total: faqs.length, published, featured, internal }
  }, [faqs])

  return (
    <div className="space-y-4">
      <PageHeader
        title="FAQs"
        subtitle="Manage Knowledgebase articles, publication visibility, linked help topics, and file attachments."
        actions={
          <Button type="button" variant="default" className={btnPrimary} onClick={openCreate}>
            <Plus className="mr-1.5 h-4 w-4" /> Add New FAQ
          </Button>
        }
      />

      {error ? (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
          {notice}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-4">
        <Card className="p-4">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-ink-500">
            <BookOpen className="h-3.5 w-3.5" /> Total FAQs
          </div>
          <p className="mt-1 text-2xl font-semibold">{stats.total}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-ink-500">Public</p>
          <p className="mt-1 text-2xl font-semibold text-emerald-600">{stats.published}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-ink-500">Featured</p>
          <p className="mt-1 text-2xl font-semibold text-amber-600">{stats.featured}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-ink-500">Internal</p>
          <p className="mt-1 text-2xl font-semibold text-slate-600 dark:text-slate-300">{stats.internal}</p>
        </Card>
      </div>

      <Card className="p-4">
        <div className="grid gap-3 md:grid-cols-4">
          <div className="relative md:col-span-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search question, keywords…"
              className={`${inputClass} pl-9`}
            />
          </div>
          <Select value={categoryFilter} onValueChange={setCategoryFilter}>
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="All categories" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              {options.categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="All statuses" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="1">Public</SelectItem>
              <SelectItem value="2">Featured</SelectItem>
              <SelectItem value="0">Internal (Draft)</SelectItem>
            </SelectContent>
          </Select>
          <Select value={topicFilter} onValueChange={setTopicFilter}>
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="All help topics" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All help topics</SelectItem>
              {options.topics.map((t) => (
                <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {selectedIds.length > 0 ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2 text-sm">
            <span className="font-medium text-ink-700 dark:text-slate-200">{selectedIds.length} selected</span>
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => void onMassAction('publish')}>
              Publish
            </Button>
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => void onMassAction('feature')}>
              Feature
            </Button>
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => void onMassAction('unpublish')}>
              Set Internal
            </Button>
            <Button type="button" variant="outline" className={`${btnGhost} text-rose-600 hover:bg-rose-50`} disabled={saving} onClick={() => void onMassAction('delete')}>
              Delete
            </Button>
          </div>
        ) : null}
      </Card>

      <Card className="overflow-hidden p-0">
        {loading ? (
          <p className="p-6 text-sm text-ink-500">Loading FAQ articles…</p>
        ) : faqs.length === 0 ? (
          <div className="p-8 text-center">
            <BookOpen className="mx-auto h-8 w-8 text-ink-300" />
            <p className="mt-2 text-sm font-medium text-ink-700 dark:text-slate-200">No FAQ articles found</p>
            <p className="mt-1 text-xs text-ink-500">Create your first FAQ article or adjust the active filters.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableCell className="w-10">
                    <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Select all FAQs" />
                  </TableCell>
                  <TableCell>Question</TableCell>
                  <TableCell>Category</TableCell>
                  <TableCell>Help Topics</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell>Files</TableCell>
                  <TableCell>Updated</TableCell>
                  <TableCell className="text-right">Actions</TableCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {faqs.map((faq) => (
                  <TableRow key={faq.id}>
                    <TableCell>
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(faq.id)}
                        onChange={() => toggleOne(faq.id)}
                        aria-label={`Select ${faq.question}`}
                      />
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        onClick={() => openEdit(faq)}
                        className="text-left font-medium text-ink-900 hover:text-brand-700 dark:text-slate-100"
                      >
                        {faq.question}
                      </button>
                      {faq.keywords ? (
                        <p className="mt-0.5 text-xs text-ink-500">Keywords: {faq.keywords}</p>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-sm text-ink-600 dark:text-slate-300">{faq.categoryName}</TableCell>
                    <TableCell>
                      {faq.topics.length === 0 ? (
                        <span className="text-xs text-ink-400">—</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {faq.topics.map((t) => (
                            <span
                              key={t.id}
                              className="inline-flex rounded-md bg-brand-50 px-1.5 py-0.5 text-[11px] font-medium text-brand-700 dark:bg-brand-500/20 dark:text-brand-200"
                            >
                              {t.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>{faqStatusBadge(faq.ispublished)}</TableCell>
                    <TableCell className="text-sm text-ink-600">
                      {faq.attachmentCount > 0 ? (
                        <span className="inline-flex items-center gap-1">
                          <Paperclip className="h-3.5 w-3.5" /> {faq.attachmentCount}
                        </span>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-ink-500">{formatDate(faq.updated)}</TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          type="button"
                          title="Edit FAQ"
                          aria-label={`Edit FAQ ${faq.question}`}
                          className="h-8 w-8 text-ink-500 hover:bg-paper hover:text-brand-700"
                          onClick={() => openEdit(faq)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          type="button"
                          disabled={saving}
                          title="Delete FAQ"
                          aria-label={`Delete FAQ ${faq.question}`}
                          className="h-8 w-8 text-ink-500 hover:bg-rose-50 hover:text-rose-600"
                          onClick={() => void onDelete(faq)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      <FormModal
        open={modalOpen}
        onOpenChange={(open) => { if (!open && !saving) setModalOpen(false) }}
        title={editing ? 'Edit FAQ Article' : 'Add New FAQ Article'}
        size="lg"
      >
        <form key={editing?.id || 'new-faq'} onSubmit={(e) => void onSave(e)} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Category">
              <Select value={categoryIdValue} onValueChange={setCategoryIdValue}>
                <SelectTrigger className={inputClass}>
                  <SelectValue placeholder="Select a category" />
                </SelectTrigger>
                <SelectContent>
                  {options.categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}{c.ispublic === 0 ? ' (Private)' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Listing Type / Status">
              <Select value={publishedValue} onValueChange={setPublishedValue}>
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">Public (publish)</SelectItem>
                  <SelectItem value="2">Featured (front page)</SelectItem>
                  <SelectItem value="0">Internal (unpublished draft)</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Field label="Question">
            <input name="question" required maxLength={255} defaultValue={editing?.question || ''} className={inputClass} />
          </Field>

          <Field label="Answer">
            <textarea name="answer" required rows={6} defaultValue={editing?.answer || ''} className={inputClass} />
          </Field>

          <Field label="Keywords">
            <input
              name="keywords"
              maxLength={255}
              defaultValue={editing?.keywords || ''}
              placeholder="Comma-separated search keywords (optional)"
              className={inputClass}
            />
          </Field>

          <Field label="Help Topics">
            {options.topics.length === 0 ? (
              <p className="text-xs text-ink-500">No help topics available.</p>
            ) : (
              <div className="grid max-h-36 gap-2 overflow-y-auto rounded-xl border border-line bg-paper/40 p-3 sm:grid-cols-2">
                {options.topics.map((topic) => (
                  <label key={topic.id} className="flex items-center gap-2 text-sm text-ink-800 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={selectedTopicIds.includes(topic.id)}
                      onChange={() => toggleTopic(topic.id)}
                      className="h-4 w-4 rounded border-line text-brand-600 focus:ring-brand-500"
                    />
                    <span className="truncate">{topic.name}</span>
                  </label>
                ))}
              </div>
            )}
          </Field>

          <AttachmentsPanel
            attachments={existingAttachments}
            pendingFiles={pendingFiles}
            onPendingChange={setPendingFiles}
            busy={saving}
            onDownload={(att) => {
              if (!editing) return
              void downloadApiKbFaqAttachment(editing.id, att.id, att.name).catch((err) => {
                setError(err instanceof Error ? err.message : 'Could not download file.')
              })
            }}
            onDeleteExisting={(att) => void onDeleteAttachment(att)}
          />

          <Field label="Internal Notes">
            <textarea name="notes" rows={2} defaultValue={editing?.notes || ''} className={inputClass} placeholder="Staff-only notes (optional)" />
          </Field>

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="default" className={btnPrimary} disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create FAQ'}
            </Button>
          </div>
        </form>
      </FormModal>
    </div>
  )
}

// ===========================================================================
// 2. Superadmin Knowledgebase — Categories (ost_faq_category, ost_faq)
// ===========================================================================

export function AdminKbCategoriesPage() {
  const { confirm } = useDialogs()
  const [categories, setCategories] = useState<ApiKbCategory[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [query, setQuery] = useState('')
  const [visibilityFilter, setVisibilityFilter] = useState('all')
  const [selectedIds, setSelectedIds] = useState<string[]>([])

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<ApiKbCategory | null>(null)
  const [parentIdValue, setParentIdValue] = useState('__none__')
  const [visibilityValue, setVisibilityValue] = useState('1')

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await listApiKbCategories({
        q: query.trim() || undefined,
        visibility: visibilityFilter,
      })
      setCategories(res.categories)
      setSelectedIds((prev) => prev.filter((id) => res.categories.some((c) => c.id === id)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load categories.')
    } finally {
      setLoading(false)
    }
  }, [query, visibilityFilter])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const ordered = useMemo(() => orderCategories(categories), [categories])

  function openCreate() {
    setEditing(null)
    setError('')
    setNotice('')
    setParentIdValue('__none__')
    setVisibilityValue('1')
    setModalOpen(true)
  }

  function openEdit(cat: ApiKbCategory) {
    setEditing(cat)
    setError('')
    setNotice('')
    setParentIdValue(cat.parentId || '__none__')
    setVisibilityValue(String(cat.ispublic))
    setModalOpen(true)
  }

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const payload = {
      parentId: parentIdValue === '__none__' ? null : parentIdValue,
      ispublic: Number(visibilityValue),
      name: String(form.get('name') || '').trim(),
      description: String(form.get('description') || '').trim(),
      notes: String(form.get('notes') || '').trim(),
    }

    setSaving(true)
    setError('')
    try {
      if (editing) {
        await updateApiKbCategory(editing.id, payload)
      } else {
        await createApiKbCategory(payload)
      }
      setModalOpen(false)
      setEditing(null)
      setNotice(editing ? 'Category updated.' : 'Category created.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save category.')
    } finally {
      setSaving(false)
    }
  }

  async function onDelete(cat: ApiKbCategory) {
    const ok = await confirm({
      title: 'Delete category',
      description: `Delete "${cat.name}"? Categories with FAQs or child categories cannot be deleted.`,
      confirmLabel: 'Delete',
    })
    if (!ok) return
    setSaving(true)
    setError('')
    try {
      await deleteApiKbCategory(cat.id)
      setNotice('Category deleted.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete category.')
    } finally {
      setSaving(false)
    }
  }

  async function onMassAction(action: 'public' | 'feature' | 'private' | 'delete') {
    if (selectedIds.length === 0) return
    if (action === 'delete') {
      const ok = await confirm({
        title: 'Delete selected categories',
        description: `Delete ${selectedIds.length} selected category(ies)? Only empty categories can be deleted.`,
        confirmLabel: 'Delete',
      })
      if (!ok) return
    }
    setSaving(true)
    setError('')
    try {
      await massActionApiKbCategories(action, selectedIds)
      setSelectedIds([])
      setNotice(`Applied "${action}" to selected categories.`)
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete bulk action.')
    } finally {
      setSaving(false)
    }
  }

  const allSelected = categories.length > 0 && selectedIds.length === categories.length
  const toggleAll = () => setSelectedIds(allSelected ? [] : categories.map((c) => c.id))
  const toggleOne = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))

  const parentCandidates = categories.filter((c) => !editing || c.id !== editing.id)

  return (
    <div className="space-y-4">
      <PageHeader
        title="Categories"
        subtitle="Organize Knowledgebase FAQs into public, featured, or private nested categories."
        actions={
          <Button type="button" variant="default" className={btnPrimary} onClick={openCreate}>
            <Plus className="mr-1.5 h-4 w-4" /> Add New Category
          </Button>
        }
      />

      {error ? (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
          {notice}
        </p>
      ) : null}

      <Card className="p-4">
        <div className="grid gap-3 md:grid-cols-3">
          <div className="relative md:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search category name, description, or notes…"
              className={`${inputClass} pl-9`}
            />
          </div>
          <Select value={visibilityFilter} onValueChange={setVisibilityFilter}>
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="All visibility" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All visibility</SelectItem>
              <SelectItem value="1">Public</SelectItem>
              <SelectItem value="2">Featured</SelectItem>
              <SelectItem value="0">Private (Internal)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {selectedIds.length > 0 ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2 text-sm">
            <span className="font-medium text-ink-700 dark:text-slate-200">{selectedIds.length} selected</span>
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => void onMassAction('public')}>
              Make Public
            </Button>
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => void onMassAction('feature')}>
              Feature
            </Button>
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => void onMassAction('private')}>
              Make Private
            </Button>
            <Button type="button" variant="outline" className={`${btnGhost} text-rose-600 hover:bg-rose-50`} disabled={saving} onClick={() => void onMassAction('delete')}>
              Delete
            </Button>
          </div>
        ) : null}
      </Card>

      <Card className="overflow-hidden p-0">
        {loading ? (
          <p className="p-6 text-sm text-ink-500">Loading categories…</p>
        ) : ordered.length === 0 ? (
          <div className="p-8 text-center">
            <FolderOpen className="mx-auto h-8 w-8 text-ink-300" />
            <p className="mt-2 text-sm font-medium text-ink-700 dark:text-slate-200">No categories found</p>
            <p className="mt-1 text-xs text-ink-500">Create a category to start organizing FAQ articles.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableCell className="w-10">
                    <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Select all categories" />
                  </TableCell>
                  <TableCell>Category</TableCell>
                  <TableCell>Visibility</TableCell>
                  <TableCell>FAQs</TableCell>
                  <TableCell>Updated</TableCell>
                  <TableCell className="text-right">Actions</TableCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ordered.map(({ category, depth }) => (
                  <TableRow key={category.id}>
                    <TableCell>
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(category.id)}
                        onChange={() => toggleOne(category.id)}
                        aria-label={`Select ${category.name}`}
                      />
                    </TableCell>
                    <TableCell>
                      <div style={{ paddingLeft: `${depth * 20}px` }}>
                        <button
                          type="button"
                          onClick={() => openEdit(category)}
                          className="inline-flex items-center gap-1.5 text-left font-medium text-ink-900 hover:text-brand-700 dark:text-slate-100"
                        >
                          {depth > 0 ? <span className="text-ink-300">↳</span> : null}
                          <FolderOpen className="h-4 w-4 text-ink-400" />
                          {category.name}
                        </button>
                        <p className="mt-0.5 line-clamp-1 text-xs text-ink-500">{category.description}</p>
                      </div>
                    </TableCell>
                    <TableCell>{categoryVisibilityBadge(category.ispublic)}</TableCell>
                    <TableCell className="text-sm text-ink-600 dark:text-slate-300">
                      {category.faqCount}
                      {category.faqCount > 0 ? (
                        <span className="ml-1 text-xs text-ink-400">({category.publishedFaqCount} public)</span>
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-ink-500">{formatDate(category.updated)}</TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          type="button"
                          title="Edit category"
                          aria-label={`Edit category ${category.name}`}
                          className="h-8 w-8 text-ink-500 hover:bg-paper hover:text-brand-700"
                          onClick={() => openEdit(category)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          type="button"
                          disabled={saving}
                          title="Delete category"
                          aria-label={`Delete category ${category.name}`}
                          className="h-8 w-8 text-ink-500 hover:bg-rose-50 hover:text-rose-600"
                          onClick={() => void onDelete(category)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      <FormModal
        open={modalOpen}
        onOpenChange={(open) => { if (!open && !saving) setModalOpen(false) }}
        title={editing ? 'Edit Category' : 'Add New Category'}
        size="md"
      >
        <form key={editing?.id || 'new-cat'} onSubmit={(e) => void onSave(e)} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Parent Category">
              <Select value={parentIdValue} onValueChange={setParentIdValue}>
                <SelectTrigger className={inputClass}>
                  <SelectValue placeholder="None (top level)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">— None (top level) —</SelectItem>
                  {parentCandidates.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Visibility">
              <Select value={visibilityValue} onValueChange={setVisibilityValue}>
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">Public (publish)</SelectItem>
                  <SelectItem value="2">Featured (front page)</SelectItem>
                  <SelectItem value="0">Private (internal)</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Field label="Category Name">
            <input name="name" required maxLength={125} defaultValue={editing?.name || ''} className={inputClass} />
          </Field>

          <Field label="Description">
            <textarea name="description" required rows={4} defaultValue={editing?.description || ''} className={inputClass} />
          </Field>

          <Field label="Internal Notes">
            <textarea name="notes" rows={2} maxLength={255} defaultValue={editing?.notes || ''} className={inputClass} placeholder="Staff-only notes (optional)" />
          </Field>

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="default" className={btnPrimary} disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Category'}
            </Button>
          </div>
        </form>
      </FormModal>
    </div>
  )
}

// ===========================================================================
// 3. Superadmin Knowledgebase — Canned Responses (ost_canned_response, ost_department)
// ===========================================================================

export function AdminKbCannedPage() {
  const { confirm } = useDialogs()
  const [options, setOptions] = useState<ApiKbOptions>(EMPTY_OPTIONS)
  const [items, setItems] = useState<ApiKbCannedResponse[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [query, setQuery] = useState('')
  const [deptFilter, setDeptFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [selectedIds, setSelectedIds] = useState<string[]>([])

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<ApiKbCannedResponse | null>(null)
  const [deptIdValue, setDeptIdValue] = useState('0')
  const [enabledValue, setEnabledValue] = useState('1')
  const [responseHtml, setResponseHtml] = useState('')
  const [activeTokenGroup, setActiveTokenGroup] = useState('Ticket')
  const [showTokenPicker, setShowTokenPicker] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [existingAttachments, setExistingAttachments] = useState<ApiKbAttachment[]>([])
  const [pendingFiles, setPendingFiles] = useState<File[]>([])

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [optRes, cannedRes] = await Promise.all([
        getApiKbOptions(),
        listApiKbCanned({
          q: query.trim() || undefined,
          deptId: deptFilter,
          status: statusFilter,
        }),
      ])
      setOptions(optRes)
      setItems(cannedRes.canned)
      setSelectedIds((prev) => prev.filter((id) => cannedRes.canned.some((c) => c.id === id)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load canned responses.')
    } finally {
      setLoading(false)
    }
  }, [query, deptFilter, statusFilter])

  useEffect(() => {
    void loadData()
  }, [loadData])

  function openCreate() {
    setEditing(null)
    setError('')
    setNotice('')
    setDeptIdValue('0')
    setEnabledValue('1')
    setResponseHtml('')
    setShowTokenPicker(false)
    setShowPreview(false)
    setExistingAttachments([])
    setPendingFiles([])
    setModalOpen(true)
  }

  function openEdit(item: ApiKbCannedResponse) {
    setEditing(item)
    setError('')
    setNotice('')
    setDeptIdValue(item.deptId || '0')
    setEnabledValue(String(item.isenabled))
    setResponseHtml(item.response || '')
    setShowTokenPicker(false)
    setShowPreview(false)
    setExistingAttachments(item.attachments || [])
    setPendingFiles([])
    setModalOpen(true)
  }

  function insertVariableToken(token: string) {
    setResponseHtml((prev) => {
      const current = prev || ''
      if (!current || isHtmlContentEmpty(current)) {
        return `<p>${token} </p>`
      }
      if (/<\/p>\s*$/i.test(current)) {
        return current.replace(/<\/p>\s*$/i, ` ${token} </p>`)
      }
      return `${current} ${token} `
    })
  }

  async function onToggleEnabled(item: ApiKbCannedResponse) {
    const nextEnabled = item.enabled ? 0 : 1
    setTogglingId(item.id)
    setError('')
    setNotice('')
    try {
      const res = await updateApiKbCanned(item.id, {
        deptId: item.deptId || '0',
        isenabled: nextEnabled,
        title: item.title,
        response: item.response,
        lang: item.lang || 'en_US',
        notes: item.notes || '',
      })
      setItems((prev) => prev.map((row) => (row.id === item.id ? res.canned : row)))
      setNotice(`"${item.title}" ${nextEnabled === 1 ? 'enabled' : 'disabled'}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update canned response status.')
    } finally {
      setTogglingId(null)
    }
  }

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (isHtmlContentEmpty(responseHtml)) {
      setError('Response body is required.')
      return
    }
    const form = new FormData(e.currentTarget)
    const payload = {
      deptId: deptIdValue || '0',
      isenabled: Number(enabledValue),
      title: String(form.get('title') || '').trim(),
      response: responseHtml.trim(),
      lang: String(form.get('lang') || 'en_US').trim() || 'en_US',
      notes: String(form.get('notes') || '').trim(),
    }

    setSaving(true)
    setError('')
    try {
      const res = editing
        ? await updateApiKbCanned(editing.id, payload)
        : await createApiKbCanned(payload)

      if (pendingFiles.length > 0) {
        await uploadApiKbCannedAttachments(res.canned.id, pendingFiles)
      }

      setModalOpen(false)
      setEditing(null)
      setPendingFiles([])
      setNotice(editing ? 'Canned response updated.' : 'Canned response created.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save canned response.')
    } finally {
      setSaving(false)
    }
  }

  async function onDelete(item: ApiKbCannedResponse) {
    const ok = await confirm({
      title: 'Delete canned response',
      description: `Delete "${item.title}" and any attached files?`,
      confirmLabel: 'Delete',
    })
    if (!ok) return
    setSaving(true)
    setError('')
    try {
      await deleteApiKbCanned(item.id)
      setNotice('Canned response deleted.')
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete canned response.')
    } finally {
      setSaving(false)
    }
  }

  async function onMassAction(action: 'enable' | 'disable' | 'delete') {
    if (selectedIds.length === 0) return
    if (action === 'delete') {
      const ok = await confirm({
        title: 'Delete selected canned responses',
        description: `Delete ${selectedIds.length} selected canned response(s) and their attachments?`,
        confirmLabel: 'Delete',
      })
      if (!ok) return
    }
    setSaving(true)
    setError('')
    try {
      await massActionApiKbCanned(action, selectedIds)
      setSelectedIds([])
      setNotice(`Applied "${action}" to selected canned responses.`)
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete bulk action.')
    } finally {
      setSaving(false)
    }
  }

  async function onDeleteAttachment(att: ApiKbAttachment) {
    if (!editing) return
    const ok = await confirm({
      title: 'Remove attachment',
      description: `Remove "${att.name}" from this canned response?`,
      confirmLabel: 'Remove',
    })
    if (!ok) return
    setSaving(true)
    try {
      await deleteApiKbCannedAttachment(editing.id, att.id)
      setExistingAttachments((prev) => prev.filter((item) => item.id !== att.id))
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove attachment.')
    } finally {
      setSaving(false)
    }
  }

  const allSelected = items.length > 0 && selectedIds.length === items.length
  const toggleAll = () => setSelectedIds(allSelected ? [] : items.map((i) => i.id))
  const toggleOne = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))

  return (
    <div className="space-y-4">
      <PageHeader
        title="Canned Responses"
        subtitle="Manage reusable reply templates, department restrictions, and attached files for agents."
        actions={
          <Button type="button" variant="default" className={btnPrimary} onClick={openCreate}>
            <Plus className="mr-1.5 h-4 w-4" /> Add New Response
          </Button>
        }
      />

      {error ? (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
          {notice}
        </p>
      ) : null}

      <Card className="p-4">
        <div className="grid gap-3 md:grid-cols-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search title, response, notes…"
              className={`${inputClass} pl-9`}
            />
          </div>
          <Select value={deptFilter} onValueChange={setDeptFilter}>
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="All departments" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All departments (filter off)</SelectItem>
              <SelectItem value="0">Global (all departments)</SelectItem>
              {options.departments.map((d) => (
                <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="All statuses" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="1">Active</SelectItem>
              <SelectItem value="0">Disabled</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {selectedIds.length > 0 ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2 text-sm">
            <span className="font-medium text-ink-700 dark:text-slate-200">{selectedIds.length} selected</span>
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => void onMassAction('enable')}>
              Enable
            </Button>
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => void onMassAction('disable')}>
              Disable
            </Button>
            <Button type="button" variant="outline" className={`${btnGhost} text-rose-600 hover:bg-rose-50`} disabled={saving} onClick={() => void onMassAction('delete')}>
              Delete
            </Button>
          </div>
        ) : null}
      </Card>

      <Card className="overflow-hidden p-0">
        {loading ? (
          <p className="p-6 text-sm text-ink-500">Loading canned responses…</p>
        ) : items.length === 0 ? (
          <div className="p-8 text-center">
            <MessageSquareText className="mx-auto h-8 w-8 text-ink-300" />
            <p className="mt-2 text-sm font-medium text-ink-700 dark:text-slate-200">No canned responses found</p>
            <p className="mt-1 text-xs text-ink-500">Add a reusable response template to speed up ticket replies.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableCell className="w-10">
                    <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Select all canned responses" />
                  </TableCell>
                  <TableCell>Title</TableCell>
                  <TableCell>Department</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell>Files</TableCell>
                  <TableCell>Updated</TableCell>
                  <TableCell className="text-right">Actions</TableCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(item.id)}
                        onChange={() => toggleOne(item.id)}
                        aria-label={`Select ${item.title}`}
                      />
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        onClick={() => openEdit(item)}
                        className="text-left font-medium text-ink-900 hover:text-brand-700 dark:text-slate-100"
                      >
                        {item.title}
                      </button>
                      <p className="mt-0.5 line-clamp-1 text-xs text-ink-500">
                        {stripHtmlPreview(item.response) || '—'}
                      </p>
                    </TableCell>
                    <TableCell className="text-sm text-ink-600 dark:text-slate-300">{item.departmentName}</TableCell>
                    <TableCell>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.enabled}
                        aria-label={`${item.enabled ? 'Disable' : 'Enable'} ${item.title}`}
                        title={item.enabled ? 'Click to disable' : 'Click to enable'}
                        disabled={togglingId === item.id || saving}
                        onClick={() => void onToggleEnabled(item)}
                        className="inline-flex items-center gap-2 disabled:opacity-50"
                      >
                        <span
                          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                            item.enabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-600'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                              item.enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                            }`}
                          />
                        </span>
                        {cannedStatusBadge(item.enabled)}
                      </button>
                    </TableCell>
                    <TableCell className="text-sm text-ink-600">
                      {item.attachmentCount > 0 ? (
                        <span className="inline-flex items-center gap-1">
                          <Paperclip className="h-3.5 w-3.5" /> {item.attachmentCount}
                        </span>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-ink-500">{formatDate(item.updated)}</TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          type="button"
                          title="Edit canned response"
                          aria-label={`Edit canned response ${item.title}`}
                          className="h-8 w-8 text-ink-500 hover:bg-paper hover:text-brand-700"
                          onClick={() => openEdit(item)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          type="button"
                          disabled={saving}
                          title="Delete canned response"
                          aria-label={`Delete canned response ${item.title}`}
                          className="h-8 w-8 text-ink-500 hover:bg-rose-50 hover:text-rose-600"
                          onClick={() => void onDelete(item)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      <FormModal
        open={modalOpen}
        onOpenChange={(open) => { if (!open && !saving) setModalOpen(false) }}
        title={editing ? 'Edit Canned Response' : 'Add New Canned Response'}
        size="lg"
      >
        <form key={editing?.id || 'new-canned'} onSubmit={(e) => void onSave(e)} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Status">
              <button
                type="button"
                role="switch"
                aria-checked={enabledValue === '1'}
                onClick={() => setEnabledValue((v) => (v === '1' ? '0' : '1'))}
                className="flex h-10 w-full items-center justify-between rounded-xl border border-line bg-surface px-3 text-sm text-ink-800 transition-colors hover:bg-paper dark:text-slate-200"
              >
                <span className="font-medium">{enabledValue === '1' ? 'Enabled (Active)' : 'Disabled'}</span>
                <span
                  className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                    enabledValue === '1' ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-600'
                  }`}
                >
                  <span
                    className={`mt-0.5 inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                      enabledValue === '1' ? 'translate-x-4.5' : 'translate-x-0.5'
                    }`}
                  />
                </span>
              </button>
            </Field>
            <Field label="Department">
              <Select value={deptIdValue} onValueChange={setDeptIdValue}>
                <SelectTrigger className={inputClass}>
                  <SelectValue placeholder="All departments" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">All departments</SelectItem>
                  {options.departments.map((d) => (
                    <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <Field label="Title">
                <input name="title" required maxLength={255} defaultValue={editing?.title || ''} className={inputClass} />
              </Field>
            </div>
            <Field label="Language">
              <input name="lang" maxLength={16} defaultValue={editing?.lang || 'en_US'} className={inputClass} />
            </Field>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-ink-800 dark:text-slate-200">Response</span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  className="h-7 rounded-lg px-2.5 text-xs"
                  onClick={() => setShowPreview((v) => !v)}
                >
                  {showPreview ? 'Back to editor' : 'Preview variables'}
                </Button>
                {!showPreview ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-7 rounded-lg px-2.5 text-xs"
                    onClick={() => setShowTokenPicker((v) => !v)}
                  >
                    {showTokenPicker ? 'Hide variables' : 'Insert variable'}
                  </Button>
                ) : null}
              </div>
            </div>

            {showPreview ? (
              <div className="space-y-2 rounded-xl border border-line bg-paper/50 p-4 dark:bg-slate-900/40">
                <p className="text-xs text-ink-500">
                  Preview with sample ticket data (empty fields such as <code>{'%{ticket.due_date}'}</code> are left blank).
                </p>
                <div
                  className="prose prose-sm max-w-none rounded-lg border border-line bg-surface p-3 text-ink-900 dark:prose-invert dark:text-slate-100"
                  dangerouslySetInnerHTML={{
                    __html: resolveCannedVariables(responseHtml, buildSampleCannedContext()) || '<p class="text-ink-400">Nothing to preview yet.</p>',
                  }}
                />
              </div>
            ) : (
              <>
                {showTokenPicker ? (
                  <div className="rounded-xl border border-line bg-paper/60 p-3 dark:bg-slate-900/40">
                    <p className="mb-2 text-xs text-ink-500">
                      Click a token to insert it into the response body. Correlating fields are populated automatically when applied to a ticket; empty fields are left blank.
                    </p>
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {CANNED_VARIABLE_GROUPS.map((group) => (
                        <button
                          key={group.label}
                          type="button"
                          onClick={() => setActiveTokenGroup(group.label)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                            activeTokenGroup === group.label
                              ? 'bg-brand-600 text-white'
                              : 'bg-surface text-ink-700 hover:bg-paper dark:text-slate-200'
                          }`}
                        >
                          {group.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(CANNED_VARIABLE_GROUPS.find((g) => g.label === activeTokenGroup) || CANNED_VARIABLE_GROUPS[0]).tokens.map(
                        (item) => (
                          <button
                            key={item.token}
                            type="button"
                            title={`${item.desc} (e.g. ${item.sample})`}
                            onClick={() => insertVariableToken(item.token)}
                            className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-xs transition-colors hover:border-brand-400 hover:bg-brand-50 dark:hover:bg-brand-500/15"
                          >
                            <code className="font-mono font-semibold text-brand-700 dark:text-brand-300">{item.token}</code>
                            <span className="text-ink-500">{item.desc}</span>
                          </button>
                        ),
                      )}
                    </div>
                  </div>
                ) : null}

                <RichTextEditor
                  value={responseHtml}
                  onChange={setResponseHtml}
                  placeholder="Write the reusable reply. Click Insert variable to add dynamic tokens like %{ticket.number} or %{ticket.name}."
                  minHeight="min-h-[200px]"
                />
              </>
            )}
          </div>

          <AttachmentsPanel
            attachments={existingAttachments}
            pendingFiles={pendingFiles}
            onPendingChange={setPendingFiles}
            busy={saving}
            onDownload={(att) => {
              if (!editing) return
              void downloadApiKbCannedAttachment(editing.id, att.id, att.name).catch((err) => {
                setError(err instanceof Error ? err.message : 'Could not download file.')
              })
            }}
            onDeleteExisting={(att) => void onDeleteAttachment(att)}
          />

          <Field label="Internal Notes">
            <textarea name="notes" rows={2} defaultValue={editing?.notes || ''} className={inputClass} placeholder="Staff-only notes (optional)" />
          </Field>

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button type="button" variant="outline" className={btnGhost} disabled={saving} onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="default" className={btnPrimary} disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Response'}
            </Button>
          </div>
        </form>
      </FormModal>
    </div>
  )
}
