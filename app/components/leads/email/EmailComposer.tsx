"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useEditor, EditorContent, Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { toast } from "react-toastify";
import {
  Bold,
  CheckCircle2,
  FileText,
  Forward,
  History,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Paperclip,
  PenSquare,
  Redo2,
  Reply,
  Send,
  Strikethrough,
  Trash2,
  Underline,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import type { Estimate, MailTemplate } from "@/lib/types";
import {
  ComposeMode,
  MAX_TOTAL_ATTACHMENT_BYTES,
  formatBytes,
  sendEmail,
  uploadAttachments,
} from "@/lib/emailApi";
import RecipientInput from "./RecipientInput";
import {
  estimateLabel,
  estimateLinkHtml,
  estimateUrl,
  fillEstimateLink,
  latestEstimate,
  sortedEstimates,
} from "./estimateLinks";

export interface ComposeAttachment {
  key: string;
  name: string;
  size: number;
  contentType?: string;
  status: "uploading" | "ready" | "error";
  path?: string;
  error?: string;
}

/** Alt som trengs for å åpne skrivevinduet, og det som lagres som utkast. */
export interface ComposeState {
  mode: ComposeMode;
  messageId?: string;
  /** «Svar til Ola, 3. des.» o.l., vises i toppen. */
  context?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  attachments: ComposeAttachment[];
  templateId?: string;
}

export interface PreviousAttachment {
  name: string;
  path: string;
  contentType?: string;
}

const draftKey = (leadId: string) => `sk-epost-utkast:${leadId}`;

export function loadDraft(leadId: string): ComposeState | null {
  try {
    const raw = localStorage.getItem(draftKey(leadId));
    return raw ? (JSON.parse(raw) as ComposeState) : null;
  } catch {
    return null;
  }
}

export function clearDraft(leadId: string) {
  try {
    localStorage.removeItem(draftKey(leadId));
  } catch {
    /* ignorer */
  }
}

const ToolbarButton = ({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    onMouseDown={(e) => {
      e.preventDefault();
      onClick();
    }}
    className={`inline-flex size-8 items-center justify-center rounded-md text-sm transition-colors ${
      active
        ? "bg-brand-soft text-brand ring-1 ring-inset ring-blue-200"
        : "text-muted hover:bg-gray-100 hover:text-ink"
    }`}
  >
    {children}
  </button>
);

function MenuBar({ editor }: { editor: Editor | null }) {
  const [, force] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const update = () => force((n) => n + 1);
    editor.on("transaction", update);
    return () => {
      editor.off("transaction", update);
    };
  }, [editor]);
  if (!editor) return null;

  const chain = () => editor.chain().focus();
  const setLink = () => {
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = window.prompt("Lenke (URL)", prev ?? "https://");
    if (url === null) return;
    if (url.trim() === "" || url.trim() === "https://") {
      chain().extendMarkRange("link").unsetLink().run();
      return;
    }
    const href = /^(https?:|mailto:|tel:)/i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    if (editor.state.selection.empty) {
      chain().insertContent(`<a href="${href}">${href}</a>`).run();
    } else {
      chain().extendMarkRange("link").setLink({ href }).run();
    }
  };

  const sep = <span className="mx-1 h-5 w-px self-center bg-line" />;
  return (
    <div className="flex flex-wrap items-center gap-0.5 rounded-t-xl border-b border-line bg-gray-50/80 px-2 py-1.5">
      <ToolbarButton label="Fet (⌘B)" active={editor.isActive("bold")} onClick={() => chain().toggleBold().run()}>
        <Bold size={15} />
      </ToolbarButton>
      <ToolbarButton label="Kursiv (⌘I)" active={editor.isActive("italic")} onClick={() => chain().toggleItalic().run()}>
        <Italic size={15} />
      </ToolbarButton>
      <ToolbarButton label="Understreket (⌘U)" active={editor.isActive("underline")} onClick={() => chain().toggleUnderline().run()}>
        <Underline size={15} />
      </ToolbarButton>
      <ToolbarButton label="Gjennomstreket" active={editor.isActive("strike")} onClick={() => chain().toggleStrike().run()}>
        <Strikethrough size={15} />
      </ToolbarButton>
      {sep}
      <ToolbarButton label="Punktliste" active={editor.isActive("bulletList")} onClick={() => chain().toggleBulletList().run()}>
        <List size={15} />
      </ToolbarButton>
      <ToolbarButton label="Nummerert liste" active={editor.isActive("orderedList")} onClick={() => chain().toggleOrderedList().run()}>
        <ListOrdered size={15} />
      </ToolbarButton>
      <ToolbarButton label="Lenke" active={editor.isActive("link")} onClick={setLink}>
        <Link2 size={15} />
      </ToolbarButton>
      {sep}
      <ToolbarButton label="Angre (⌘Z)" onClick={() => chain().undo().run()}>
        <Undo2 size={15} />
      </ToolbarButton>
      <ToolbarButton label="Gjør om" onClick={() => chain().redo().run()}>
        <Redo2 size={15} />
      </ToolbarButton>
    </div>
  );
}

export default function EmailComposer({
  leadId,
  installerGroupId,
  initial,
  signature,
  templates,
  estimates,
  domain,
  leadName,
  installerName,
  previousAttachments,
  addressSuggestions,
  onClose,
  onSent,
}: {
  leadId: string;
  installerGroupId: string;
  initial: ComposeState;
  signature: string;
  templates: MailTemplate[];
  estimates?: Estimate[];
  domain?: string;
  leadName?: string;
  installerName?: string;
  previousAttachments: PreviousAttachment[];
  addressSuggestions: string[];
  onClose: () => void;
  onSent: () => void;
}) {
  const [mode] = useState<ComposeMode>(initial.mode);
  const [to, setTo] = useState<string[]>(initial.to);
  const [cc, setCc] = useState<string[]>(initial.cc);
  const [bcc, setBcc] = useState<string[]>(initial.bcc);
  const [showCcBcc, setShowCcBcc] = useState(initial.cc.length > 0 || initial.bcc.length > 0);
  const [subject, setSubject] = useState(initial.subject);
  const [html, setHtml] = useState(initial.html);
  const [templateId, setTemplateId] = useState(initial.templateId ?? "");
  const [attachments, setAttachments] = useState<ComposeAttachment[]>(
    // Opplastinger som ikke ble ferdige før siden lukket, kan ikke gjenopptas.
    initial.attachments.filter((a) => a.status === "ready"),
  );
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [showPrevious, setShowPrevious] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
        heading: false,
        codeBlock: false,
        code: false,
      }),
    ],
    content: initial.html,
    immediatelyRender: false,
    onUpdate: ({ editor }) => setHtml(editor.getHTML()),
    editorProps: {
      attributes: {
        class:
          "prose prose-sm max-w-none min-h-[240px] px-4 py-3 text-sm text-ink focus:outline-none [&_a]:text-brand [&_a]:underline [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5",
      },
    },
  });

  // Lagre utkast fortløpende, så ingenting forsvinner om fanen lukkes.
  // Første kjøring hoppes over: et vindu ingen har skrevet i, er ikke et utkast.
  const firstSave = useRef(true);
  useEffect(() => {
    if (firstSave.current) {
      firstSave.current = false;
      return;
    }
    const t = setTimeout(() => {
      const state: ComposeState = {
        ...initial,
        to,
        cc,
        bcc,
        subject,
        html,
        templateId,
        attachments: attachments.filter((a) => a.status === "ready"),
      };
      try {
        localStorage.setItem(draftKey(leadId), JSON.stringify(state));
      } catch {
        /* full lagring o.l. */
      }
    }, 400);
    return () => clearTimeout(t);
  }, [to, cc, bcc, subject, html, templateId, attachments, initial, leadId]);

  const totalBytes = attachments.reduce((s, a) => s + (a.size || 0), 0);
  const uploading = attachments.some((a) => a.status === "uploading");
  const estimateList = useMemo(() => sortedEstimates(estimates), [estimates]);

  const addFiles = (list: FileList | File[]) => {
    const files = Array.from(list).filter((f) => f.size > 0);
    if (files.length === 0) return;
    const newTotal = totalBytes + files.reduce((s, f) => s + f.size, 0);
    if (newTotal > MAX_TOTAL_ATTACHMENT_BYTES) {
      toast.error(
        `Vedleggene blir ${formatBytes(newTotal)}. Maks er 25 MB per e-post. Del dem på flere e-poster eller send en lenke.`,
      );
      return;
    }
    const items = files.map((f) => ({
      file: f,
      item: {
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: f.name,
        size: f.size,
        contentType: f.type || undefined,
        status: "uploading" as const,
      },
    }));
    setAttachments((prev) => [...prev, ...items.map((i) => i.item)]);

    items.forEach(({ file, item }) => {
      uploadAttachments(leadId, [file])
        .then(([uploaded]) =>
          setAttachments((prev) =>
            prev.map((a) => (a.key === item.key ? { ...a, status: "ready", path: uploaded.path } : a)),
          ),
        )
        .catch((err: Error) => {
          toast.error(err.message);
          setAttachments((prev) =>
            prev.map((a) => (a.key === item.key ? { ...a, status: "error", error: err.message } : a)),
          );
        });
    });
  };

  const addPrevious = (p: PreviousAttachment) => {
    if (attachments.some((a) => a.path === p.path)) return;
    setAttachments((prev) => [
      ...prev,
      {
        key: p.path,
        name: p.name,
        size: 0,
        contentType: p.contentType,
        status: "ready",
        path: p.path,
      },
    ]);
  };

  const applyTemplate = (id: string) => {
    setTemplateId(id);
    const template = templates.find((t) => t.id === id);
    if (!template || !editor) return;

    let body = template.body
      .replaceAll("{leadName}", leadName ?? "")
      .replaceAll("{installerName}", installerName ?? "");

    if (body.includes("{estimateLink}")) {
      const latest = latestEstimate(estimates);
      if (latest && domain) {
        body = fillEstimateLink(body, estimateUrl(domain, latest));
      } else {
        toast.warn("Fant ingen tilbud på denne avtalen, så lenken mangler.");
        body = body.replaceAll("{estimateLink}", "[MANGLER TILBUDSLENKE]");
      }
    }

    if (mode === "new") {
      setSubject(template.subject.replaceAll("{installerName}", installerName ?? ""));
    }
    editor.commands.setContent(body + signature);
    setHtml(editor.getHTML());
  };

  const insertEstimateLink = (id: string) => {
    const est = estimateList.find((e) => e.id === id);
    if (!est || !domain || !editor) return;
    editor.chain().focus().insertContent(estimateLinkHtml(estimateUrl(domain, est)) + " ").run();
  };

  const discard = () => {
    const hasContent = editor && !editor.isEmpty && editor.getText().trim().length > 0;
    if (hasContent && editor.getHTML() !== signature && !window.confirm("Forkaste utkastet?")) {
      return;
    }
    clearDraft(leadId);
    onClose();
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (sending) return;
    if (!editor || editor.getText().trim().length === 0) {
      toast.error("Meldingen er tom");
      return;
    }
    if (mode !== "reply" && to.length === 0) {
      toast.error("Legg til minst én mottaker");
      return;
    }
    if (mode === "new" && !subject.trim()) {
      toast.error("Emne mangler");
      return;
    }
    if (uploading) {
      toast.info("Vent til vedleggene er lastet opp");
      return;
    }
    const failed = attachments.filter((a) => a.status === "error");
    if (failed.length) {
      toast.error(`Fjern vedlegg som feilet: ${failed.map((a) => a.name).join(", ")}`);
      return;
    }
    if (/vedlegg|vedlagt|legger ved|attached/i.test(editor.getText()) && attachments.length === 0) {
      if (!window.confirm("Teksten nevner vedlegg, men ingen filer er lagt ved. Sende likevel?")) return;
    }

    setSending(true);
    try {
      const res = await sendEmail(leadId, {
        installerGroupId,
        mode,
        messageId: initial.messageId,
        subject: subject.trim(),
        body: editor.getHTML().replace(/<p><\/p>/g, "<p>&nbsp;</p>"),
        to,
        cc,
        bcc,
        attachments: attachments
          .filter((a) => a.path)
          .map((a) => ({ path: a.path!, name: a.name, contentType: a.contentType })),
      });
      toast.success(res.message || "E-post sendt");
      clearDraft(leadId);
      onSent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Kunne ikke sende e-post");
    } finally {
      setSending(false);
    }
  };

  const title =
    mode === "reply" ? "Svar" : mode === "forward" ? "Videresend" : "Ny e-post";
  const TitleIcon = mode === "reply" ? Reply : mode === "forward" ? Forward : PenSquare;

  return (
    <div
      className="sk-card animate-pop-in relative overflow-hidden ring-2 ring-blue-100"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          addFiles(e.dataTransfer.files);
        }
        setDragging(false);
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-card border-2 border-dashed border-brand bg-brand-soft/80 text-sm font-semibold text-brand">
          <Upload size={18} className="mr-2" /> Slipp filene for å legge dem ved
        </div>
      )}

      <div className="flex items-center justify-between gap-3 border-b border-line bg-brand-soft/60 px-5 py-3">
        <div className="min-w-0">
          <h4 className="sk-section-title flex items-center gap-2 text-sm">
            <TitleIcon size={15} className="text-brand" />
            {title}
          </h4>
          {initial.context && <p className="mt-0.5 truncate text-xs text-muted">{initial.context}</p>}
        </div>
        <button type="button" onClick={discard} className="sk-icon-btn size-8" aria-label="Lukk">
          <X size={16} />
        </button>
      </div>

      <form
        ref={formRef}
        onSubmit={handleSend}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            handleSend();
          }
        }}
        className="flex flex-col gap-3 p-5"
      >
        <div className="grid grid-cols-[64px_minmax(0,1fr)] items-start gap-x-3 gap-y-2">
          <label className="pt-2 text-xs font-semibold text-muted">Til</label>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <RecipientInput
                value={to}
                onChange={setTo}
                suggestions={addressSuggestions}
                placeholder={mode === "reply" ? "Alle i tråden" : "Mottaker"}
                autoFocus={mode === "forward"}
              />
            </div>
            {!showCcBcc && (
              <button
                type="button"
                onClick={() => setShowCcBcc(true)}
                className="sk-btn sk-btn-ghost sk-btn-sm mt-0.5 shrink-0"
              >
                Kopi/Blindkopi
              </button>
            )}
          </div>
          {showCcBcc && (
            <>
              <label className="pt-2 text-xs font-semibold text-muted">Kopi</label>
              <RecipientInput value={cc} onChange={setCc} suggestions={addressSuggestions} />
              <label className="pt-2 text-xs font-semibold text-muted">Blindkopi</label>
              <RecipientInput value={bcc} onChange={setBcc} suggestions={addressSuggestions} />
            </>
          )}
          <label className="pt-2 text-xs font-semibold text-muted">Emne</label>
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Emne"
            className="sk-input font-medium"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={templateId}
            onChange={(e) => applyTemplate(e.target.value)}
            className="sk-input h-8 w-auto min-w-44 text-xs"
          >
            <option value="">Bruk mal…</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {domain && estimateList.length > 0 && (
            <select
              value=""
              onChange={(e) => insertEstimateLink(e.target.value)}
              className="sk-input h-8 w-auto min-w-44 text-xs"
            >
              <option value="">Sett inn tilbudslenke…</option>
              {estimateList.map((est) => (
                <option key={est.id} value={est.id}>
                  {estimateLabel(est)}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="rounded-xl border border-line bg-surface transition-shadow focus-within:border-brand focus-within:shadow-[0_0_0_3px_rgba(24,105,255,0.18)]">
          <MenuBar editor={editor} />
          <EditorContent editor={editor} />
        </div>

        {mode !== "new" && (
          <p className="-mt-1 text-xs text-muted">
            {mode === "reply"
              ? "Den tidligere tråden siteres under meldingen din, som i Outlook."
              : "Den opprinnelige e-posten og vedleggene følger med under meldingen din."}
          </p>
        )}

        {/* Vedlegg */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => fileInput.current?.click()} className="sk-btn sk-btn-secondary sk-btn-sm">
              <Paperclip size={14} /> Legg ved filer
            </button>
            {previousAttachments.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowPrevious((v) => !v)}
                  className="sk-btn sk-btn-ghost sk-btn-sm"
                >
                  <History size={14} /> Fra tidligere e-poster
                </button>
                {showPrevious && (
                  <div className="absolute left-0 z-30 mt-1 max-h-64 w-80 overflow-auto rounded-xl border border-line bg-surface p-1 shadow-lg">
                    {previousAttachments.map((p) => {
                      const added = attachments.some((a) => a.path === p.path);
                      return (
                        <button
                          key={p.path}
                          type="button"
                          onClick={() => addPrevious(p)}
                          disabled={added}
                          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-ink hover:bg-gray-50 disabled:opacity-60"
                        >
                          {added ? (
                            <CheckCircle2 size={13} className="shrink-0 text-emerald-600" />
                          ) : (
                            <FileText size={13} className="shrink-0 text-muted" />
                          )}
                          <span className="truncate">{p.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            <span className="text-xs text-muted">
              eller dra filer hit{totalBytes > 0 ? ` · ${formatBytes(totalBytes)} av 25 MB` : ""}
            </span>
            <input
              ref={fileInput}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </div>

          {attachments.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {attachments.map((a) => (
                <li
                  key={a.key}
                  title={a.error}
                  className={`inline-flex max-w-[280px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                    a.status === "error"
                      ? "border-red-200 bg-red-50 text-red-700"
                      : "border-line bg-gray-50 text-ink"
                  }`}
                >
                  {a.status === "uploading" ? (
                    <Loader2 size={12} className="shrink-0 animate-spin text-brand" />
                  ) : (
                    <Paperclip size={12} className="shrink-0" />
                  )}
                  <span className="truncate">{a.name}</span>
                  {a.size > 0 && <span className="shrink-0 text-muted">{formatBytes(a.size)}</span>}
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.key !== a.key))}
                    className="shrink-0 rounded text-muted hover:text-ink"
                    aria-label={`Fjern ${a.name}`}
                  >
                    <X size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <span className="text-xs text-muted">Utkastet lagres automatisk · ⌘/Ctrl + Enter sender</span>
          <div className="flex gap-2">
            <button type="button" onClick={discard} className="sk-btn sk-btn-ghost">
              <Trash2 size={15} /> Forkast
            </button>
            <button type="submit" disabled={sending || uploading} className="sk-btn sk-btn-primary">
              {sending ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
              {sending ? "Sender…" : uploading ? "Laster opp…" : "Send"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
