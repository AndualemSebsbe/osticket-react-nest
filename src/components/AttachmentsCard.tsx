import { DragEvent, useRef, useState } from "react";
import { Download, Paperclip, Trash2, Upload, X } from "lucide-react";
import { Button } from "./ui/button";

export const ATTACHMENT_ALLOWED_EXTENSIONS = new Set([
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "txt",
  "csv",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "zip",
]);

export const ATTACHMENT_ACCEPT =
  ".pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.doc,.docx,.xls,.xlsx,.zip";

export const MAX_ATTACHMENT_FILES = 5;
export const MAX_ATTACHMENT_FILE_SIZE = 8 * 1024 * 1024; // 8 MB

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface ExistingAttachment {
  id: string;
  name: string;
  size?: number;
  mimeType?: string;
}

export interface AttachmentsCardProps {
  files: File[];
  onFilesChange: (files: File[]) => void;
  id?: string;
  title?: string;
  maxFiles?: number;
  maxFileSize?: number;
  allowedExtensions?: Set<string>;
  accept?: string;
  hint?: string;
  error?: string;
  onError?: (message: string) => void;
  disabled?: boolean;
  existingAttachments?: ExistingAttachment[];
  onDownloadExisting?: (att: ExistingAttachment) => void;
  onDeleteExisting?: (att: ExistingAttachment) => void;
  className?: string;
}

export function AttachmentsCard({
  files,
  onFilesChange,
  id,
  title = "Attachments",
  maxFiles = MAX_ATTACHMENT_FILES,
  maxFileSize = MAX_ATTACHMENT_FILE_SIZE,
  allowedExtensions = ATTACHMENT_ALLOWED_EXTENSIONS,
  accept = ATTACHMENT_ACCEPT,
  hint,
  error,
  onError,
  disabled = false,
  existingAttachments = [],
  onDownloadExisting,
  onDeleteExisting,
  className = "",
}: AttachmentsCardProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [internalError, setInternalError] = useState("");

  const totalCount = existingAttachments.length + files.length;
  const displayedError = error ?? internalError;
  const maxSizeMb = Math.round(maxFileSize / (1024 * 1024));
  const hintText =
    hint ??
    `PDF, PNG, JPG, GIF, WebP, TXT, CSV, DOC, XLS, ZIP · Up to ${maxFiles} files, ${maxSizeMb} MB each`;

  const reportError = (message: string) => {
    if (onError) {
      onError(message);
    } else {
      setInternalError(message);
    }
  };

  const handleFilesAdded = (incoming: FileList | File[]) => {
    if (disabled) return;
    reportError("");
    const newFiles: File[] = [];
    const arrayFiles = Array.from(incoming);

    if (totalCount + arrayFiles.length > maxFiles) {
      reportError(`You can attach up to ${maxFiles} files in total.`);
      return;
    }

    for (const file of arrayFiles) {
      if (file.size > maxFileSize) {
        reportError(
          `File "${file.name}" exceeds the maximum limit of ${maxSizeMb} MB.`,
        );
        return;
      }
      const ext = file.name.split(".").pop()?.toLowerCase() || "";
      if (allowedExtensions.size > 0 && !allowedExtensions.has(ext)) {
        reportError(`File "${file.name}" has an unsupported extension.`);
        return;
      }
      newFiles.push(file);
    }

    onFilesChange([...files, ...newFiles]);
  };

  const handleRemoveFile = (index: number) => {
    if (disabled) return;
    reportError("");
    onFilesChange(files.filter((_, i) => i !== index));
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled) setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (disabled) return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFilesAdded(e.dataTransfer.files);
    }
  };

  return (
    <div
      className={`rounded-2xl border border-line bg-surface p-5 shadow-sm space-y-4 ${className}`.trim()}
    >
      <div className="flex items-center justify-between border-b border-line pb-3">
        <div className="flex items-center gap-2">
          <Paperclip className="h-5 w-5 text-brand-600 dark:text-brand-400" />
          <h2 className="text-base font-semibold text-ink-800 dark:text-slate-100">
            {title}
          </h2>
        </div>
        <span className="text-xs text-ink-500 dark:text-slate-400">
          {totalCount} / {maxFiles} files
        </span>
      </div>

      {/* Drag and Drop Box */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={() => {
          if (!disabled) fileInputRef.current?.click();
        }}
        className={`relative flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition focus-within:ring-2 focus-within:ring-brand-500 ${
          disabled
            ? "cursor-not-allowed opacity-60 border-line bg-paper/30"
            : isDragging
              ? "cursor-pointer border-brand-500 bg-brand-50/50 dark:bg-brand-950/20"
              : "cursor-pointer border-line bg-paper/50 dark:bg-slate-900/40 hover:bg-paper"
        }`}
      >
        <Upload className="h-8 w-8 text-ink-400 dark:text-slate-500 mb-2" />
        <span className="text-sm text-ink-600 dark:text-slate-300">
          Drag &amp; drop files here, or click to attach
        </span>
        <Button
          variant="ghost"
          type="button"
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation();
            fileInputRef.current?.click();
          }}
          className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-brand-600 px-3 py-2 text-sm font-semibold text-white hover:bg-brand-700"
        >
          <Paperclip className="h-4 w-4" /> Attach files
        </Button>
        <span className="mt-2 text-xs text-ink-400 dark:text-slate-500">
          {hintText}
        </span>
        <input
          ref={fileInputRef}
          id={id}
          type="file"
          multiple
          disabled={disabled}
          accept={accept}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            if (e.target.files) handleFilesAdded(e.target.files);
            e.target.value = "";
          }}
          className="hidden"
        />
      </div>

      {displayedError ? (
        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">
          {displayedError}
        </p>
      ) : null}

      {/* Existing saved attachments (optional) */}
      {existingAttachments.length > 0 && (
        <ul className="space-y-2 pt-1">
          {existingAttachments.map((att) => (
            <li
              key={att.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-line bg-paper px-3 py-2 text-sm"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Paperclip className="h-4 w-4 shrink-0 text-brand-600 dark:text-brand-400" />
                <span className="truncate font-medium text-ink-800 dark:text-slate-200">
                  {att.name}
                </span>
                {typeof att.size === "number" && (
                  <span className="shrink-0 text-xs text-ink-400 dark:text-slate-500">
                    ({formatFileSize(att.size)}
                    {att.mimeType ? ` · ${att.mimeType}` : ""})
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {onDownloadExisting && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    title="Download attachment"
                    aria-label={`Download ${att.name}`}
                    disabled={disabled}
                    onClick={() => onDownloadExisting(att)}
                    className="h-7 w-7 rounded-lg text-ink-500 hover:text-brand-700"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </Button>
                )}
                {onDeleteExisting && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    title="Remove attachment"
                    aria-label={`Remove ${att.name}`}
                    disabled={disabled}
                    onClick={() => onDeleteExisting(att)}
                    className="h-7 w-7 rounded-lg text-ink-500 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* List of chosen pending files */}
      {files.length > 0 && (
        <ul className="space-y-2 pt-1">
          {files.map((file, idx) => (
            <li
              key={`${file.name}-${idx}`}
              className="flex items-center justify-between gap-2 rounded-xl border border-line bg-paper px-3 py-2 text-sm"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Paperclip className="h-4 w-4 shrink-0 text-brand-600 dark:text-brand-400" />
                <span className="truncate font-medium text-ink-800 dark:text-slate-200">
                  {file.name}
                </span>
                <span className="shrink-0 text-xs text-ink-400 dark:text-slate-500">
                  ({formatFileSize(file.size)})
                </span>
              </div>
              <Button
                variant="ghost"
                type="button"
                disabled={disabled}
                onClick={() => handleRemoveFile(idx)}
                className="p-1 rounded-lg text-ink-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                title="Remove file"
                aria-label={`Remove ${file.name}`}
              >
                <X className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
