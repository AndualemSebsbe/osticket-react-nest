import { useEffect, useMemo, useState } from 'react'
import { Download, ExternalLink, FileText, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog'
import { Button } from './ui/button'
import { ScrollArea } from './ui/scroll-area'

export interface PreviewAttachmentTarget {
  name: string
  mimeType?: string
  size?: number
  load: () => Promise<{ blob: Blob; mimeType?: string }>
  onDownload?: () => void
}

function getExtension(name: string): string {
  const parts = name.split('.')
  return parts.length > 1 ? parts.pop()!.toLowerCase() : ''
}

function normalizeMime(mime?: string): string {
  return String(mime || '').toLowerCase().split(';')[0].trim()
}

export function getPreviewKind(name: string, mimeType?: string): 'image' | 'pdf' | 'text' | 'unsupported' {
  const mime = normalizeMime(mimeType)
  const ext = getExtension(name)

  if ((mime.startsWith('image/') && mime !== 'image/svg+xml') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) {
    return 'image'
  }
  if (mime === 'application/pdf' || ext === 'pdf') {
    return 'pdf'
  }
  if (
    mime === 'text/plain' ||
    mime === 'text/csv' ||
    mime === 'application/json' ||
    mime === 'text/markdown' ||
    ['txt', 'csv', 'log', 'md', 'json'].includes(ext)
  ) {
    return 'text'
  }
  return 'unsupported'
}

function formatSize(bytes?: number): string | null {
  if (typeof bytes !== 'number' || Number.isNaN(bytes) || bytes < 0) return null
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024

export function AttachmentPreviewModal({
  target,
  onClose,
}: {
  target: PreviewAttachmentTarget | null
  onClose: () => void
}) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [textContent, setTextContent] = useState<string | null>(null)
  const [resolvedMime, setResolvedMime] = useState<string>('')
  const [blobSize, setBlobSize] = useState<number | undefined>(undefined)

  useEffect(() => {
    if (!target) {
      setLoading(false)
      setError('')
      setBlobUrl(null)
      setTextContent(null)
      setResolvedMime('')
      setBlobSize(undefined)
      return
    }

    let cancelled = false
    let objectUrl: string | null = null

    setLoading(true)
    setError('')
    setBlobUrl(null)
    setTextContent(null)
    setResolvedMime(target.mimeType || '')
    setBlobSize(target.size)

    void target
      .load()
      .then(async ({ blob, mimeType }) => {
        if (cancelled) return
        const effectiveMime = normalizeMime(mimeType || target.mimeType || blob.type)
        setResolvedMime(effectiveMime)
        setBlobSize(target.size ?? blob.size)

        const kind = getPreviewKind(target.name, effectiveMime)
        if (kind === 'text') {
          const slice = blob.size > MAX_TEXT_PREVIEW_BYTES ? blob.slice(0, MAX_TEXT_PREVIEW_BYTES) : blob
          const text = await slice.text()
          if (cancelled) return
          const truncated = blob.size > MAX_TEXT_PREVIEW_BYTES ? '\n\n… (preview truncated at 2 MB)' : ''
          setTextContent(text + truncated)
        }

        const typedBlob =
          effectiveMime && effectiveMime !== normalizeMime(blob.type)
            ? new Blob([blob], { type: effectiveMime })
            : blob
        objectUrl = URL.createObjectURL(typedBlob)
        setBlobUrl(objectUrl)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Could not load attachment preview.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [target])

  const previewKind = useMemo(
    () => (target ? getPreviewKind(target.name, resolvedMime || target.mimeType) : 'unsupported'),
    [target, resolvedMime],
  )

  const handleDownload = () => {
    if (!target) return
    if (target.onDownload) {
      target.onDownload()
      return
    }
    if (!blobUrl) return
    const a = document.createElement('a')
    a.href = blobUrl
    a.download = target.name
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  const metaParts = [formatSize(blobSize), resolvedMime || null].filter(Boolean).join(' · ')

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex max-h-[90vh] w-[calc(100%-2rem)] max-w-4xl flex-col gap-3 p-5">
        <DialogHeader className="pr-8 text-left">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <DialogTitle className="truncate text-base font-semibold">
                {target?.name}
              </DialogTitle>
              {metaParts ? (
                <DialogDescription className="text-xs text-ink-500">
                  {metaParts}
                </DialogDescription>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {blobUrl && (previewKind === 'image' || previewKind === 'pdf') ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => window.open(blobUrl, '_blank', 'noopener,noreferrer')}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open in tab
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                disabled={!target?.onDownload && !blobUrl}
                onClick={handleDownload}
              >
                <Download className="h-3.5 w-3.5" />
                Download
              </Button>
            </div>
          </div>
        </DialogHeader>

        <div className="relative flex min-h-[260px] flex-1 items-center justify-center overflow-auto rounded-xl border border-line bg-paper p-3">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-ink-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading preview…
            </div>
          ) : error ? (
            <div className="max-w-md text-center text-sm text-rose-600 dark:text-rose-400">
              <p>{error}</p>
            </div>
          ) : previewKind === 'image' && blobUrl ? (
            <img
              src={blobUrl}
              alt={target?.name || 'Attachment preview'}
              className="max-h-[70vh] w-auto max-w-full rounded-lg object-contain"
            />
          ) : previewKind === 'pdf' && blobUrl ? (
            <iframe
              src={blobUrl}
              title={target?.name || 'PDF preview'}
              className="h-[70vh] w-full rounded-lg border-0 bg-white"
            />
          ) : previewKind === 'text' && textContent !== null ? (
            <ScrollArea orientation="both" className="max-h-[70vh] w-full rounded-lg bg-surface">
              <pre className="whitespace-pre-wrap break-words p-4 font-mono text-xs text-ink-800 dark:text-slate-100">
                {textContent}
              </pre>
            </ScrollArea>
          ) : (
            <div className="flex flex-col items-center gap-3 py-8 text-center">
              <FileText className="h-10 w-10 text-ink-400" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-ink-800 dark:text-slate-100">
                  Preview isn&apos;t available for this file type.
                </p>
                <p className="text-xs text-ink-500">
                  You can download &ldquo;{target?.name}&rdquo; to open it on your device.
                </p>
              </div>
              <Button
                type="button"
                variant="default"
                size="sm"
                className="gap-1.5"
                disabled={!target?.onDownload && !blobUrl}
                onClick={handleDownload}
              >
                <Download className="h-3.5 w-3.5" />
                Download file
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
