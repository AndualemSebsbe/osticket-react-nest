import { DragEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  Download,
  Eye,
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
  Paperclip,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Button } from "./ui/button";
import { useDialogs } from "../context/DialogContext";
import {
  AttachmentPreviewModal,
  type PreviewAttachmentTarget,
} from "./AttachmentPreviewModal";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "./ui/attachment";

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

function formatMaxSizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = Math.round((bytes / (1024 * 1024)) * 10) / 10;
    return `${mb} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileIcon(name: string, mimeType?: string) {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  if (mimeType?.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) {
    return <FileImage className="h-4 w-4" />;
  }
  if (["xls", "xlsx", "csv"].includes(ext)) {
    return <FileSpreadsheet className="h-4 w-4" />;
  }
  if (ext === "zip") {
    return <FileArchive className="h-4 w-4" />;
  }
  if (["pdf", "txt", "doc", "docx"].includes(ext)) {
    return <FileText className="h-4 w-4" />;
  }
  return <Paperclip className="h-4 w-4" />;
}

function PendingFilePreview({ file }: { file: File }) {
  const isImage = file.type.startsWith("image/");
  const previewUrl = useMemo(
    () => (isImage ? URL.createObjectURL(file) : null),
    [file, isImage],
  );

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  if (previewUrl) {
    return (
      <img
        src={previewUrl}
        alt={file.name}
        className="h-full w-full object-cover"
      />
    );
  }

  return getFileIcon(file.name, file.type);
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
  onPreviewExisting?: (att: ExistingAttachment) => void;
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
  onPreviewExisting,
  onDownloadExisting,
  onDeleteExisting,
  className = "",
}: AttachmentsCardProps) {
  const { error: showErrorToast } = useDialogs();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [internalError, setInternalError] = useState("");
  const [localPreview, setLocalPreview] =
    useState<PreviewAttachmentTarget | null>(null);

  const totalCount = existingAttachments.length + files.length;
  const displayedError = error ?? internalError;
  const maxSizeLabel = formatMaxSizeLabel(maxFileSize);
  const extLabel = Array.from(allowedExtensions)
    .map((ext) => ext.toUpperCase())
    .join(", ");
  const hintText =
    hint ??
    `${extLabel || "Allowed files"} · Up to ${maxFiles} files, ${maxSizeLabel} each`;

  const reportError = (message: string) => {
    if (onError) {
      onError(message);
    } else {
      setInternalError(message);
    }
    if (message) {
      void showErrorToast({
        title: "Attachment Error",
        description: message,
      });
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
          `File "${file.name}" exceeds the maximum limit of ${maxSizeLabel}.`,
        );
        return;
      }
      const ext = file.name.split(".").pop()?.toLowerCase() || "";
      if (allowedExtensions.size > 0 && !allowedExtensions.has(ext)) {
        reportError(
          `File "${file.name}" has an unsupported extension.${extLabel ? ` Allowed formats: ${extLabel}.` : ""}`,
        );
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

      {/* Saved & Pending Attachments */}
      {(existingAttachments.length > 0 || files.length > 0) && (
        <AttachmentGroup className="pt-1">
          {existingAttachments.map((att) => (
            <Attachment key={att.id}>
              <AttachmentMedia>
                {getFileIcon(att.name, att.mimeType)}
              </AttachmentMedia>
              <AttachmentContent>
                {onPreviewExisting ? (
                  <button
                    type="button"
                    onClick={() => onPreviewExisting(att)}
                    className="truncate text-left font-medium text-ink-800 hover:text-brand-700 hover:underline dark:text-slate-100 dark:hover:text-brand-300"
                    title={`Preview ${att.name}`}
                  >
                    {att.name}
                  </button>
                ) : (
                  <AttachmentTitle>{att.name}</AttachmentTitle>
                )}
                {(typeof att.size === "number" || att.mimeType) && (
                  <AttachmentDescription>
                    {[
                      typeof att.size === "number" ? formatFileSize(att.size) : null,
                      att.mimeType || null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </AttachmentDescription>
                )}
              </AttachmentContent>
              {(onPreviewExisting || onDownloadExisting || onDeleteExisting) && (
                <AttachmentActions>
                  {onPreviewExisting && (
                    <AttachmentAction
                      title="Preview attachment"
                      aria-label={`Preview ${att.name}`}
                      disabled={disabled}
                      onClick={() => onPreviewExisting(att)}
                      className="hover:text-brand-700"
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </AttachmentAction>
                  )}
                  {onDownloadExisting && (
                    <AttachmentAction
                      title="Download attachment"
                      aria-label={`Download ${att.name}`}
                      disabled={disabled}
                      onClick={() => onDownloadExisting(att)}
                      className="hover:text-brand-700"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </AttachmentAction>
                  )}
                  {onDeleteExisting && (
                    <AttachmentAction
                      title="Remove attachment"
                      aria-label={`Remove ${att.name}`}
                      disabled={disabled}
                      onClick={() => onDeleteExisting(att)}
                      className="hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </AttachmentAction>
                  )}
                </AttachmentActions>
              )}
            </Attachment>
          ))}

          {files.map((file, idx) => (
            <Attachment key={`${file.name}-${idx}`} variant="outline">
              <AttachmentMedia>
                <PendingFilePreview file={file} />
              </AttachmentMedia>
              <AttachmentContent>
                <button
                  type="button"
                  onClick={() =>
                    setLocalPreview({
                      name: file.name,
                      mimeType: file.type,
                      size: file.size,
                      load: async () => ({ blob: file, mimeType: file.type }),
                    })
                  }
                  className="truncate text-left font-medium text-ink-800 hover:text-brand-700 hover:underline dark:text-slate-100 dark:hover:text-brand-300"
                  title={`Preview ${file.name}`}
                >
                  {file.name}
                </button>
                <AttachmentDescription>
                  {formatFileSize(file.size)} · ready to upload
                </AttachmentDescription>
              </AttachmentContent>
              <AttachmentActions>
                <AttachmentAction
                  title="Preview file"
                  aria-label={`Preview ${file.name}`}
                  onClick={() =>
                    setLocalPreview({
                      name: file.name,
                      mimeType: file.type,
                      size: file.size,
                      load: async () => ({ blob: file, mimeType: file.type }),
                    })
                  }
                  className="hover:text-brand-700"
                >
                  <Eye className="h-3.5 w-3.5" />
                </AttachmentAction>
                <AttachmentAction
                  title="Remove file"
                  aria-label={`Remove ${file.name}`}
                  disabled={disabled}
                  onClick={() => handleRemoveFile(idx)}
                  className="hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                >
                  <X className="h-4 w-4" />
                </AttachmentAction>
              </AttachmentActions>
            </Attachment>
          ))}
        </AttachmentGroup>
      )}
      <AttachmentPreviewModal
        target={localPreview}
        onClose={() => setLocalPreview(null)}
      />
    </div>
  );
}
