import { NavLink } from "react-router-dom";
import { useState } from "react";
import { Download, Eye } from "lucide-react";
import { formatDate } from "../lib/format";
import {
  downloadApiTicketAttachment,
  fetchApiTicketAttachmentBlob,
} from "../lib/api";
import { useDb } from "../hooks/useDb";
import { UserAvatar } from "./UserAvatar";
import {
  AttachmentPreviewModal,
  type PreviewAttachmentTarget,
} from "./AttachmentPreviewModal";
import type { Message as TicketMessage, MessageKind } from "../types";
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
  MessageGroup,
  MessageHeader,
} from "./ui/message";

function bubble(kind: MessageKind, internal?: boolean) {
  if (internal) return "bg-amber-50 border-amber-200 dark:bg-amber-950/30 dark:border-amber-800/60";
  if (kind === "agent") return "bg-brand-50 border-brand-100 dark:border-brand-800/60";
  if (kind === "collaborator") return "bg-violet-50 border-violet-200 dark:bg-violet-950/30 dark:border-violet-800/60";
  if (kind === "system") return "bg-slate-100 border-slate-200 text-ink-600 dark:bg-slate-900 dark:border-slate-700";
  if (kind === "client") return "bg-surface border-line dark:bg-ink-950 dark:border-slate-600";
  return "bg-surface border-slate-200 dark:border-slate-600";
}

function messageAlign(kind: MessageKind, internal?: boolean): "start" | "end" {
  if (internal || kind === "agent") return "end";
  return "start";
}

export function TicketThread({
  messages,
  includeInternal,
  ticketNumber,
  attachmentEmail,
  canEditMessage,
  onEditMessage,
}: {
  messages: TicketMessage[];
  includeInternal?: boolean;
  ticketNumber: string;
  attachmentEmail?: string;
  canEditMessage?: (message: TicketMessage) => boolean;
  onEditMessage?: (message: TicketMessage, body: string) => Promise<void> | void;
}) {
  const db = useDb();
  const showAvatars = db.settings.showAvatars !== false;
  const [recipientMessage, setRecipientMessage] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState("");
  const [downloading, setDownloading] = useState("");
  const [previewTarget, setPreviewTarget] =
    useState<PreviewAttachmentTarget | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const visible = includeInternal
    ? messages
    : messages.filter((m) => !m.internal);

  return (
    <>
    <MessageGroup role="list">
      {visible.map((m) => {
        const editable = Boolean(onEditMessage && canEditMessage?.(m));
        const isEditing = editingId === m.id;
        const align = messageAlign(m.kind, m.internal);
        return (
          <Message key={m.id} role="listitem" align={align}>
            {showAvatars ? (
              <MessageAvatar>
                <UserAvatar name={m.authorName} size="sm" />
              </MessageAvatar>
            ) : null}
            <MessageContent className="w-full max-w-[min(100%,48rem)]">
              <MessageHeader>
                <span className="font-semibold text-ink-900 dark:text-ink-100">
                  {m.authorName}
                </span>
                {m.internal ? (
                  <span className="text-xs font-medium uppercase tracking-wide text-amber-700 dark:text-amber-400">
                    Internal note
                  </span>
                ) : null}
                {m.kind === "agent" && !m.internal ? (
                  <span className="text-xs font-medium uppercase tracking-wide text-brand-700 dark:text-brand-300">
                    Staff
                  </span>
                ) : null}
                {m.kind === "collaborator" ? (
                  <span className="text-xs font-medium uppercase tracking-wide text-violet-700 dark:text-violet-300">
                    Collaborator
                  </span>
                ) : null}
                <time className="text-xs text-ink-400" dateTime={m.createdAt}>
                  {formatDate(m.createdAt)}
                </time>
                {m.edited ? (
                  <span className="text-xs text-ink-400">(edited)</span>
                ) : null}
              </MessageHeader>

              <div
                className={`w-full rounded-2xl border p-4 shadow-sm ${bubble(m.kind, m.internal)}`}
              >
                {m.mergedTicketNumber || m.mergedFromChild ? (
                  <div className="mb-2">
                    <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700">
                      {m.mergedTicketNumber
                        ? `Merged from ticket #${m.mergedTicketNumber}`
                        : "Merged from another ticket"}
                    </span>
                  </div>
                ) : null}
                {m.recipients?.length ? (
                  <div className="mb-2">
                    <button
                      type="button"
                      className="text-xs text-brand-700 underline dark:text-brand-300"
                      onClick={() =>
                        setRecipientMessage(
                          recipientMessage === m.id ? null : m.id,
                        )
                      }
                    >
                      View email recipients
                    </button>
                    {recipientMessage === m.id ? (
                      <p className="mt-1 break-all text-xs text-ink-500">
                        To: {m.recipients.join(", ")}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {isEditing ? (
                  <div className="space-y-2">
                    <textarea
                      className="min-h-28 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm dark:border-slate-600 dark:bg-ink-950"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                        disabled={savingId === m.id || !draft.trim()}
                        onClick={async () => {
                          try {
                            setSavingId(m.id);
                            await onEditMessage?.(m, draft);
                            setEditingId(null);
                          } finally {
                            setSavingId(null);
                          }
                        }}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs dark:border-slate-600"
                        onClick={() => {
                          setEditingId(null);
                          setDraft("");
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : /<[a-z][\s\S]*>/i.test(m.body) ? (
                  <div
                    className="prose dark:prose-invert max-w-none text-sm leading-6 break-words"
                    dangerouslySetInnerHTML={{ __html: m.body }}
                  />
                ) : (
                  <p className="whitespace-pre-wrap text-sm leading-6">
                    {m.body}
                  </p>
                )}
                {m.attachments?.length ? (
                  <ul className="mt-3 flex flex-wrap gap-2">
                    {m.attachments.map((name, index) => {
                      const file = m.attachmentFiles?.[index];
                      const fileRef = file?.id || `name:${name}`;
                      const busyKey = file?.id || name;
                      const triggerDownload = () => {
                        if (downloading === busyKey) return;
                        setDownloading(busyKey);
                        setAttachmentError("");
                        void downloadApiTicketAttachment(
                          ticketNumber,
                          fileRef,
                          name,
                          attachmentEmail,
                        )
                          .catch((error: unknown) =>
                            setAttachmentError(
                              error instanceof Error
                                ? error.message
                                : "Could not download attachment.",
                            ),
                          )
                          .finally(() => setDownloading(""));
                      };
                      return (
                        <li
                          key={file?.id || `${name}-${index}`}
                          className="inline-flex items-center gap-1 rounded-lg bg-black/5 px-2 py-1 text-xs dark:bg-white/10 dark:text-slate-300"
                        >
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-brand-700 hover:underline dark:text-brand-300"
                            title={`Preview ${name}`}
                            onClick={() => {
                              setAttachmentError("");
                              setPreviewTarget({
                                name,
                                load: () =>
                                  fetchApiTicketAttachmentBlob(
                                    ticketNumber,
                                    fileRef,
                                    attachmentEmail,
                                  ),
                                onDownload: triggerDownload,
                              });
                            }}
                          >
                            <Eye className="h-3.5 w-3.5 shrink-0" />
                            <span>{name}</span>
                          </button>
                          <a
                            href={`/api/v1/tickets/${encodeURIComponent(ticketNumber)}/attachments/${encodeURIComponent(fileRef)}`}
                            download={name}
                            aria-label={`Download ${name}`}
                            title={`Download ${name}`}
                            aria-disabled={downloading === busyKey}
                            className="ml-0.5 rounded p-0.5 text-ink-500 hover:bg-black/10 hover:text-brand-700 aria-disabled:opacity-50 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-brand-300"
                            onClick={(event) => {
                              event.preventDefault();
                              triggerDownload();
                            }}
                          >
                            <Download className="h-3 w-3" />
                          </a>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {attachmentError ? (
                  <p role="alert" className="mt-2 text-xs text-rose-700">
                    {attachmentError}
                  </p>
                ) : null}
              </div>

              {editable && !isEditing ? (
                <MessageFooter>
                  <button
                    type="button"
                    className="text-xs text-brand-700 underline dark:text-brand-300"
                    onClick={() => {
                      setEditingId(m.id);
                      setDraft(m.body || "");
                    }}
                  >
                    Edit
                  </button>
                </MessageFooter>
              ) : null}
            </MessageContent>
          </Message>
        );
      })}
    </MessageGroup>
    <AttachmentPreviewModal
      target={previewTarget}
      onClose={() => setPreviewTarget(null)}
    />
    </>
  );
}

export function EmptyState({
  title,
  body,
  to,
  cta,
}: {
  title: string;
  body: string;
  to?: string;
  cta?: string;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-2 text-sm text-ink-600">{body}</p>
      {to && cta ? (
        <NavLink
          to={to}
          className="mt-4 inline-flex rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white"
        >
          {cta}
        </NavLink>
      ) : null}
    </div>
  );
}
