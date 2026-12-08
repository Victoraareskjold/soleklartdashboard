"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import {
  getLead,
  getLeadNotes,
  createLeadNote,
  getTaggableUsers,
  updateLead,
  updateLeadNote,
  deleteLeadNote,
  getLeadTasks,
  createLeadTask,
} from "@/lib/api";
import {
  Lead,
  LeadNoteAttachment,
  LeadTask,
  Note,
  NoteCategory,
} from "@/lib/types";
import { toast } from "react-toastify";
import { useEditor, EditorContent, Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useInstallerGroup } from "@/context/InstallerGroupContext";
import { useSearchParams } from "next/navigation";
import {
  AtSign,
  Bold,
  CalendarPlus,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  History,
  Italic,
  Link2,
  List,
  MessageSquare,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Send,
  Strikethrough,
  Trash2,
  X,
} from "lucide-react";

// ─── Konstanter og hjelpere ──────────────────────────────────────────────────

type TaggableUser = { id: string; name: string; email: string };

const CATEGORIES: { value: NoteCategory; label: string; className: string }[] =
  [
    {
      value: "samtale",
      label: "Samtale",
      className: "bg-sky-50 text-sky-700 ring-sky-200",
    },
    {
      value: "befaring",
      label: "Befaring",
      className: "bg-amber-50 text-amber-700 ring-amber-200",
    },
    {
      value: "tilbud",
      label: "Tilbud",
      className: "bg-emerald-50 text-emerald-700 ring-emerald-200",
    },
    {
      value: "intern",
      label: "Intern",
      className: "bg-violet-50 text-violet-700 ring-violet-200",
    },
    {
      value: "annet",
      label: "Annet",
      className: "bg-gray-100 text-gray-700 ring-gray-200",
    },
  ];

const categoryMeta = (c?: string | null) =>
  CATEGORIES.find((x) => x.value === c);

const LEAD_NOTE_PREFIX = "lead-note-";
const isLeadNote = (id: string) => id.startsWith(LEAD_NOTE_PREFIX);

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const looksLikeHtml = (s: string) => /<\/?[a-z][\s\S]*?>/i.test(s);

const highlightMentions = (html: string) =>
  html.replace(
    /@\[([^\]]+)\]/g,
    '<span class="rounded bg-brand-soft px-1 font-medium text-brand">@$1</span>',
  );

// Merknader fra editoren er HTML. Merknad-feltet på kontakten (bl.a. ringelistehistorikk) er ren tekst med linjeskift.
const toDisplayHtml = (content: string) => {
  const html = looksLikeHtml(content)
    ? content.replace(/<p><\/p>/g, "<p><br></p>")
    : escapeHtml(content).replace(/\n/g, "<br>");
  return highlightMentions(html);
};

const toPlainText = (content: string) =>
  (looksLikeHtml(content)
    ? content
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|li|h\d)>/gi, "\n")
        .replace(/<[^>]+>/g, "")
    : content
  )
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/@\[([^\]]+)\]/g, "@$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const relativeTime = (iso?: string) => {
  if (!iso) return "";
  const date = new Date(iso);
  const diff = Date.now() - date.getTime();
  if (Number.isNaN(diff)) return "";
  const min = Math.round(diff / 60000);
  if (min < 1) return "Akkurat nå";
  if (min < 60) return `${min} min siden`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} t siden`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d siden`;
  return date.toLocaleDateString("nb-NO", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
};

const fullTime = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleString("nb-NO", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

const pad = (n: number) => n.toString().padStart(2, "0");
const toDdMmYyyy = (d: Date) =>
  `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;

const addBusinessDays = (date: Date, days: number) => {
  const result = new Date(date);
  let added = 0;
  while (added < days) {
    result.setDate(result.getDate() + 1);
    if (result.getDay() !== 0 && result.getDay() !== 6) added++;
  }
  return result;
};

const FOLLOW_UP_OPTIONS = [
  { label: "I morgen", days: 1 },
  { label: "Om 3 dager", days: 3 },
  { label: "Om 1 uke", days: 5 },
  { label: "Om 2 uker", days: 10 },
  { label: "Om 1 måned", days: 21 },
];

const noteLink = (leadId: string, noteId: string) =>
  `${window.location.origin}/dashboard/leads/${leadId}?tab=Merknader&note=${noteId}`;

const sortNotes = (a: Note, b: Note) => {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  return (
    new Date(b.created_at ?? 0).getTime() -
    new Date(a.created_at ?? 0).getTime()
  );
};

const fileToPayload = async (file: File) => {
  const cleanedName = file.name
    .replace(/[åÅ]/g, "a")
    .replace(/[æÆ]/g, "ae")
    .replace(/[øØ]/g, "o")
    .replace(/[^a-zA-Z0-9.-]/g, "_");
  const contentBytes = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = (error) => reject(error);
  });
  return { name: cleanedName, contentType: file.type, contentBytes };
};

// ─── Mention-forslag ─────────────────────────────────────────────────────────

const MentionList = ({
  users,
  onSelect,
}: {
  users: { id: string; name: string }[];
  onSelect: (name: string) => void;
}) =>
  users.length === 0 ? null : (
    <ul className="absolute left-0 top-full z-20 mt-1 max-h-44 w-64 overflow-auto rounded-xl border border-line bg-surface p-1 shadow-pop animate-pop-in">
      {users.map((u) => (
        <li
          key={u.id}
          className="cursor-pointer rounded-lg px-2.5 py-1.5 text-sm text-ink hover:bg-brand-soft hover:text-brand"
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(u.name);
          }}
        >
          @{u.name}
        </li>
      ))}
    </ul>
  );

// Finner "@navn" rett før markøren
const mentionQuery = (textBefore: string) => {
  const m = textBefore.match(/(?:^|\s)@([^@[\]\n]{0,30})$/);
  return m ? m[1] : null;
};

const filterUsers = (users: TaggableUser[], query: string | null) =>
  query === null
    ? []
    : users
        .filter((u) => u.name.toLowerCase().startsWith(query.toLowerCase()))
        .slice(0, 8);

// ─── Editor ──────────────────────────────────────────────────────────────────

const ToolbarButton = ({
  title,
  active,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <button
    type="button"
    title={title}
    aria-label={title}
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

const MenuBar = ({ editor }: { editor: Editor | null }) => {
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

  return (
    <div className="flex gap-1 rounded-t-xl border-b border-line bg-gray-50/80 px-2 py-1.5">
      <ToolbarButton
        title="Fet"
        active={editor.isActive("bold")}
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <Bold size={15} />
      </ToolbarButton>
      <ToolbarButton
        title="Kursiv"
        active={editor.isActive("italic")}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <Italic size={15} />
      </ToolbarButton>
      <ToolbarButton
        title="Gjennomstreket"
        active={editor.isActive("strike")}
        onClick={() => editor.chain().focus().toggleStrike().run()}
      >
        <Strikethrough size={15} />
      </ToolbarButton>
      <ToolbarButton
        title="Punktliste"
        active={editor.isActive("bulletList")}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      >
        <List size={15} />
      </ToolbarButton>
      <span className="mx-1 w-px self-stretch bg-line" />
      <ToolbarButton
        title="Nevn en kollega"
        onClick={() => editor.chain().focus().insertContent(" @").run()}
      >
        <AtSign size={15} />
      </ToolbarButton>
    </div>
  );
};

function RichEditor({
  initialContent,
  users,
  onChange,
  onSubmit,
  minHeight = 110,
  autoFocus = false,
}: {
  initialContent: string;
  users: TaggableUser[];
  onChange: (html: string, isEmpty: boolean) => void;
  onSubmit: () => void;
  minHeight?: number;
  autoFocus?: boolean;
}) {
  const [suggestions, setSuggestions] = useState<TaggableUser[]>([]);
  const queryRef = useRef<string | null>(null);
  const submitRef = useRef(onSubmit);
  const usersRef = useRef(users);
  useEffect(() => {
    submitRef.current = onSubmit;
    usersRef.current = users;
  });

  const editor = useEditor({
    extensions: [StarterKit],
    content: initialContent,
    immediatelyRender: false,
    autofocus: autoFocus ? "end" : false,
    onUpdate: ({ editor }) => {
      onChange(editor.getHTML(), editor.isEmpty);
      const { $from } = editor.state.selection;
      const before = $from.parent.textBetween(
        0,
        $from.parentOffset,
        undefined,
        " ",
      );
      const q = mentionQuery(before);
      queryRef.current = q;
      setSuggestions(filterUsers(usersRef.current, q));
    },
    onSelectionUpdate: () => setSuggestions([]),
    editorProps: {
      attributes: {
        class: `prose prose-sm max-w-none px-4 py-3 text-sm text-ink focus:outline-none [&_ul]:list-disc [&_ul]:pl-5`,
        style: `min-height:${minHeight}px`,
      },
      handleKeyDown: (_view, event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          submitRef.current();
          return true;
        }
        return false;
      },
    },
  });

  const selectMention = (name: string) => {
    if (!editor || queryRef.current === null) return;
    const to = editor.state.selection.from;
    const from = to - queryRef.current.length - 1;
    editor
      .chain()
      .focus()
      .deleteRange({ from, to })
      .insertContent(`@[${name}] `)
      .run();
    queryRef.current = null;
    setSuggestions([]);
  };

  return (
    <div className="relative">
      <div className="rounded-xl border border-line bg-surface transition-shadow focus-within:border-brand focus-within:shadow-[0_0_0_3px_rgba(24,105,255,0.18)]">
        <MenuBar editor={editor} />
        <EditorContent editor={editor} />
      </div>
      <MentionList users={suggestions} onSelect={selectMention} />
    </div>
  );
}

// ─── Kategori-velger ─────────────────────────────────────────────────────────

const CategoryPicker = ({
  value,
  onChange,
}: {
  value: NoteCategory | null;
  onChange: (v: NoteCategory | null) => void;
}) => (
  <div className="flex flex-wrap items-center gap-1.5">
    {CATEGORIES.map((c) => {
      const active = value === c.value;
      return (
        <button
          key={c.value}
          type="button"
          onClick={() => onChange(active ? null : c.value)}
          className={`rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset transition-colors ${
            active
              ? c.className
              : "bg-surface text-muted ring-line hover:bg-gray-50 hover:text-ink"
          }`}
        >
          {c.label}
        </button>
      );
    })}
  </div>
);

// ─── LeadNotesSection ────────────────────────────────────────────────────────

interface Props {
  leadId: string;
}

export default function LeadNotesSection({ leadId }: Props) {
  const { installerGroupId } = useInstallerGroup();
  const searchParams = useSearchParams();
  const targetNoteId = searchParams.get("note");

  const [me, setMe] = useState<string | null>(null);
  const [lead, setLead] = useState<Lead | null>(null);
  const [allNotes, setAllNotes] = useState<Note[]>([]);
  const [tasks, setTasks] = useState<LeadTask[]>([]);
  const [taggableUsers, setTaggableUsers] = useState<TaggableUser[]>([]);
  const [loaded, setLoaded] = useState(false);

  // Ny merknad
  const [composerKey, setComposerKey] = useState(0);
  const [draft, setDraft] = useState({ html: "", empty: true });
  const [draftCategory, setDraftCategory] = useState<NoteCategory | null>(
    null,
  );
  const [attachments, setAttachments] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Filtrering
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<NoteCategory | "pinned" | null>(null);

  // Redigering, kommentarer og oppfølging
  const [editing, setEditing] = useState<{ id: string; html: string } | null>(
    null,
  );
  const [newComments, setNewComments] = useState<Record<string, string>>({});
  const [commentSuggestions, setCommentSuggestions] = useState<
    Record<string, TaggableUser[]>
  >({});
  const [followUp, setFollowUp] = useState<{
    noteId: string;
    days: number;
    time: string;
    member: string;
  } | null>(null);
  const [expandedHistory, setExpandedHistory] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  // ── Data ───────────────────────────────────────────────────────────────────

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setMe(data?.session?.user?.id ?? null);
    });
  }, []);

  useEffect(() => {
    if (!leadId) return;
    const fetchData = async () => {
      const [leadData, notesData, users, taskData] = await Promise.all([
        getLead(leadId),
        getLeadNotes(leadId),
        getTaggableUsers(leadId, installerGroupId),
        getLeadTasks(leadId).catch(() => [] as LeadTask[]),
      ]);
      setLead(leadData);
      setTaggableUsers(users);
      setTasks(taskData ?? []);

      const combined = [...(notesData ?? [])];

      // Merknad-feltet på kontakten (fra ringeliste, skjema eller kontaktkortet)
      if (leadData?.note?.trim()) {
        const authorId = leadData.assigned_to ?? leadData.created_by ?? "";
        const author = users.find((u) => u.id === authorId);
        combined.push({
          id: `${LEAD_NOTE_PREFIX}${leadData.id}`,
          lead_id: leadData.id,
          user_id: authorId,
          content: leadData.note,
          created_at: leadData.created_at ?? new Date(0).toISOString(),
          source: "note",
          user: { id: authorId, name: author?.name ?? "Kontaktkortet" },
        });
      }
      setAllNotes(combined);
      setLoaded(true);
    };
    fetchData().catch((err) => {
      console.error(err);
      toast.error("Kunne ikke hente merknader");
    });
  }, [leadId, installerGroupId]);

  // Hopp til merknaden i lenken (?note=...) og marker den
  useEffect(() => {
    if (!loaded || !targetNoteId) return;
    const target = allNotes.find((n) => n.id === targetNoteId);
    const id =
      target?.source === "comment" && target.note_id
        ? target.note_id
        : targetNoteId;
    const el = document.getElementById(`note-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightId(id);
    const t = setTimeout(() => setHighlightId(null), 3000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, targetNoteId]);

  const commentsFor = useCallback(
    (noteId: string) =>
      allNotes
        .filter((n) => n.source === "comment" && n.note_id === noteId)
        .sort(
          (a, b) =>
            new Date(a.created_at ?? 0).getTime() -
            new Date(b.created_at ?? 0).getTime(),
        ),
    [allNotes],
  );

  const followUpsFor = useCallback(
    (noteId: string) =>
      tasks.filter((t) => t.description?.includes(`note=${noteId}`)),
    [tasks],
  );

  const userName = (id?: string | null) =>
    taggableUsers.find((u) => u.id === id)?.name;

  const notes = useMemo(
    () => allNotes.filter((n) => n.source === "note").sort(sortNotes),
    [allNotes],
  );

  const visibleNotes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return notes.filter((n) => {
      if (filter === "pinned" && !n.pinned) return false;
      if (filter && filter !== "pinned" && n.category !== filter) return false;
      if (!q) return true;
      const haystack = [
        toPlainText(n.content),
        n.user?.name ?? "",
        ...commentsFor(n.id).map(
          (c) => `${c.user?.name ?? ""} ${toPlainText(c.content)}`,
        ),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [notes, search, filter, commentsFor]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { pinned: 0 };
    notes.forEach((n) => {
      if (n.pinned) c.pinned++;
      if (n.category) c[n.category] = (c[n.category] ?? 0) + 1;
    });
    return c;
  }, [notes]);

  // ── Ny merknad ─────────────────────────────────────────────────────────────

  const handleAddNote = async () => {
    if (saving || draft.empty || !me) return;
    setSaving(true);
    try {
      const attachmentsPayload = await Promise.all(
        attachments.map(fileToPayload),
      );
      const content = draft.html.replace(/<p><\/p>/g, "<p><br></p>");
      const note = await createLeadNote(
        leadId,
        me,
        content,
        "note",
        undefined,
        attachmentsPayload,
        draftCategory,
      );
      setAllNotes((prev) => [
        ...prev,
        {
          ...note,
          category: note.category ?? draftCategory,
          user: { id: me, name: note.user?.name ?? userName(me) ?? "Meg" },
        },
      ]);
      setDraft({ html: "", empty: true });
      setDraftCategory(null);
      setAttachments([]);
      setComposerKey((k) => k + 1);
      toast.success("Merknad lagt til");
    } catch (err) {
      console.error(err);
      toast.error("Kunne ikke lagre merknaden");
    } finally {
      setSaving(false);
    }
  };

  // Gjør Merknad-feltet på kontakten om til en vanlig merknad, så den kan kommenteres/festes
  const promoteLeadNote = async (): Promise<Note | null> => {
    if (!lead?.note || !me) return null;
    const authorId = lead.assigned_to ?? lead.created_by ?? me;
    const permanent = await createLeadNote(leadId, authorId, lead.note, "note");
    await updateLead(leadId, { note: null });
    setLead((prev) => (prev ? { ...prev, note: null } : prev));
    const tempId = `${LEAD_NOTE_PREFIX}${leadId}`;
    setAllNotes((prev) => [
      ...prev.filter((n) => n.id !== tempId),
      {
        ...permanent,
        user: {
          id: authorId,
          name: userName(authorId) ?? permanent.user?.name ?? "Kontaktkortet",
        },
      },
    ]);
    return permanent;
  };

  // ── Kommentarer ────────────────────────────────────────────────────────────

  const handleAddComment = async (noteId: string) => {
    const text = newComments[noteId]?.trim();
    if (!text || !me || saving) return;
    setSaving(true);
    try {
      let parentId = noteId;
      if (isLeadNote(noteId)) {
        const permanent = await promoteLeadNote();
        if (!permanent) return;
        parentId = permanent.id;
      }
      const comment = await createLeadNote(
        leadId,
        me,
        text,
        "comment",
        parentId,
      );
      setAllNotes((prev) => [
        ...prev,
        { ...comment, user: { id: me, name: userName(me) ?? "Meg" } },
      ]);
      setNewComments((prev) => ({ ...prev, [noteId]: "" }));
      setCommentSuggestions((prev) => ({ ...prev, [noteId]: [] }));
    } catch (err) {
      console.error(err);
      toast.error("Kunne ikke legge til kommentar");
    } finally {
      setSaving(false);
    }
  };

  const handleCommentChange = (noteId: string, text: string) => {
    setNewComments((prev) => ({ ...prev, [noteId]: text }));
    setCommentSuggestions((prev) => ({
      ...prev,
      [noteId]: filterUsers(taggableUsers, mentionQuery(text)),
    }));
  };

  const selectCommentMention = (noteId: string, name: string) => {
    const text = newComments[noteId] ?? "";
    const q = mentionQuery(text);
    const next =
      q === null ? text : `${text.slice(0, text.length - q.length - 1)}@[${name}] `;
    setNewComments((prev) => ({ ...prev, [noteId]: next }));
    setCommentSuggestions((prev) => ({ ...prev, [noteId]: [] }));
  };

  // ── Handlinger på merknad ──────────────────────────────────────────────────

  const replaceNote = (updated: Note) =>
    setAllNotes((prev) =>
      prev.map((n) =>
        n.id === updated.id
          ? { ...n, ...updated, user: n.user, attachments: n.attachments }
          : n,
      ),
    );

  const handleTogglePin = async (note: Note) => {
    try {
      const target = isLeadNote(note.id) ? await promoteLeadNote() : note;
      if (!target) return;
      const updated = await updateLeadNote(target.id, {
        pinned: !note.pinned,
      });
      replaceNote(updated);
    } catch (err) {
      console.error(err);
      toast.error("Kunne ikke feste merknaden");
    }
  };

  const handleSetCategory = async (note: Note, category: NoteCategory | null) => {
    try {
      const target = isLeadNote(note.id) ? await promoteLeadNote() : note;
      if (!target) return;
      const updated = await updateLeadNote(target.id, { category });
      replaceNote(updated);
    } catch (err) {
      console.error(err);
      toast.error("Kunne ikke endre kategori");
    }
  };

  const handleSaveEdit = async () => {
    if (!editing) return;
    try {
      const updated = await updateLeadNote(editing.id, {
        content: editing.html.replace(/<p><\/p>/g, "<p><br></p>"),
      });
      replaceNote(updated);
      setEditing(null);
      toast.success("Merknad oppdatert");
    } catch (err) {
      console.error(err);
      toast.error(
        err instanceof Error ? err.message : "Kunne ikke lagre endringen",
      );
    }
  };

  const handleDelete = async (noteId: string, isComment = false) => {
    const msg = isComment
      ? "Slette kommentaren?"
      : "Slette merknaden med alle kommentarer?";
    if (!window.confirm(msg)) return;
    try {
      await deleteLeadNote(noteId);
      setAllNotes((prev) =>
        prev.filter((n) => n.id !== noteId && n.note_id !== noteId),
      );
      toast.success(isComment ? "Kommentar slettet" : "Merknad slettet");
    } catch (err) {
      console.error(err);
      toast.error("Noe gikk galt ved sletting");
    }
  };

  const handleCopyLink = async (noteId: string) => {
    try {
      await navigator.clipboard.writeText(noteLink(leadId, noteId));
      toast.success("Lenke kopiert. Lim den inn i e-post, Teams eller Slack.");
    } catch {
      toast.error("Kunne ikke kopiere lenken");
    }
  };

  const handleCreateFollowUp = async (note: Note) => {
    if (!followUp) return;
    const plain = toPlainText(note.content);
    const snippet = plain.split("\n")[0].slice(0, 60);
    const due = addBusinessDays(new Date(), followUp.days);
    try {
      const task = await createLeadTask({
        leadId,
        title: `Følg opp: ${snippet}${plain.length > snippet.length ? "…" : ""}`,
        description: `${plain}\n\nFra merknad: ${noteLink(leadId, note.id)}`,
        selectedDate: toDdMmYyyy(due),
        selectedTime: followUp.time,
        selectedMember: followUp.member,
      });
      setTasks((prev) => [...prev, task]);
      setFollowUp(null);
      const who = userName(followUp.member);
      toast.success(
        `Oppfølging lagt inn ${toDdMmYyyy(due)}${who ? ` for ${who}` : ""}`,
      );
    } catch (err) {
      console.error(err);
      toast.error("Kunne ikke opprette oppfølging");
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  const filterChips: {
    key: NoteCategory | "pinned" | null;
    label: string;
    count: number;
  }[] = [
    { key: null, label: "Alle", count: notes.length },
    { key: "pinned" as const, label: "Festet", count: counts.pinned },
    ...CATEGORIES.map((c) => ({
      key: c.value,
      label: c.label,
      count: counts[c.value] ?? 0,
    })),
  ].filter((c) => c.key === null || c.count > 0);

  return (
    <section className="flex flex-col gap-4">
      {/* Ny merknad */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleAddNote();
        }}
        className="sk-card flex flex-col"
      >
        <div className="sk-card-header">
          <h2 className="sk-section-title">Ny merknad</h2>
          {notes.length > 0 && (
            <span className="sk-badge sk-badge-neutral">
              {notes.length} totalt
            </span>
          )}
        </div>
        <div className="flex flex-col gap-3 p-5">
          <RichEditor
            key={composerKey}
            initialContent=""
            users={taggableUsers}
            onChange={(html, empty) => setDraft({ html, empty })}
            onSubmit={handleAddNote}
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <CategoryPicker
                value={draftCategory}
                onChange={setDraftCategory}
              />
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const files = e.target.files ? Array.from(e.target.files) : [];
                  setAttachments((prev) => [...prev, ...files]);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="sk-btn sk-btn-ghost sk-btn-sm"
              >
                <Paperclip size={14} />
                Legg ved fil
              </button>
            </div>

            <div className="flex items-center gap-3">
              <span className="hidden text-xs text-muted sm:inline">
                <span className="sk-kbd">⌘</span>
                <span className="sk-kbd">Enter</span> for å lagre
              </span>
              <button
                type="submit"
                className="sk-btn sk-btn-primary"
                disabled={saving || draft.empty}
              >
                <Plus size={15} />
                {saving ? "Lagrer…" : "Legg til"}
              </button>
            </div>
          </div>

          {attachments.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {attachments.map((file, i) => (
                <li key={i} className="sk-badge sk-badge-neutral">
                  <Paperclip size={11} />
                  {file.name}
                  <button
                    type="button"
                    aria-label="Fjern vedlegg"
                    onClick={() =>
                      setAttachments((prev) => prev.filter((_, j) => j !== i))
                    }
                    className="ml-0.5 text-muted hover:text-ink"
                  >
                    <X size={11} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </form>

      {/* Søk og filter */}
      {notes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Søk i merknader og kommentarer…"
              className="sk-input h-9 w-full pl-8 text-sm"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {filterChips.map((c) => {
              const active = filter === c.key;
              return (
                <button
                  key={c.key ?? "all"}
                  type="button"
                  onClick={() => setFilter(c.key)}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset transition-colors ${
                    active
                      ? "bg-brand text-white ring-brand"
                      : "bg-surface text-muted ring-line hover:text-ink"
                  }`}
                >
                  {c.label}
                  <span className="ml-1 tabular-nums opacity-70">
                    {c.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Liste */}
      {loaded && notes.length > 0 && visibleNotes.length === 0 && (
        <div className="sk-empty">Ingen merknader passer søket.</div>
      )}

      <ul className="flex flex-col gap-3">
        {visibleNotes.map((note) => {
          const comments = commentsFor(note.id);
          const followUps = followUpsFor(note.id);
          const cat = categoryMeta(note.category);
          const isHistory = isLeadNote(note.id);
          const isMine = !!me && note.user_id === me;
          const isEditing = editing?.id === note.id;
          const plainLength = isHistory ? toPlainText(note.content).length : 0;
          const collapse = isHistory && plainLength > 400 && !expandedHistory;
          const authorInitial = (note.user?.name ?? "?")
            .charAt(0)
            .toUpperCase();

          return (
            <li
              key={note.id}
              id={`note-${note.id}`}
              className={`sk-card animate-fade-in scroll-mt-24 transition-shadow ${
                highlightId === note.id
                  ? "ring-2 ring-brand ring-offset-2"
                  : note.pinned
                    ? "ring-1 ring-amber-200"
                    : ""
              }`}
            >
              {/* Topp */}
              <div className="flex flex-row items-start justify-between gap-3 px-5 pt-4">
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className={`flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold ring-1 ring-inset ${
                      isHistory
                        ? "bg-gray-100 text-gray-500 ring-gray-200"
                        : "bg-brand-soft text-brand ring-blue-100"
                    }`}
                  >
                    {isHistory ? <History size={14} /> : authorInitial}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="text-sm font-semibold text-ink">
                        {isHistory
                          ? "Merknad på kontakten"
                          : (note.user?.name ?? "Ukjent")}
                      </p>
                      {note.pinned && (
                        <span className="sk-badge sk-badge-warning">
                          <Pin size={10} />
                          Festet
                        </span>
                      )}
                      <select
                        value={note.category ?? ""}
                        onChange={(e) =>
                          handleSetCategory(
                            note,
                            (e.target.value || null) as NoteCategory | null,
                          )
                        }
                        title="Kategori"
                        className={`cursor-pointer appearance-none rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset focus:outline-none ${
                          cat
                            ? cat.className
                            : "bg-surface text-muted ring-line hover:text-ink"
                        }`}
                      >
                        <option value="">+ Kategori</option>
                        {CATEGORIES.map((c) => (
                          <option key={c.value} value={c.value}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <p
                      className="text-xs tabular-nums text-muted"
                      title={fullTime(note.created_at)}
                    >
                      {isHistory
                        ? `Fra ringeliste, skjema eller kontaktkort · ${fullTime(note.created_at)}`
                        : relativeTime(note.created_at)}
                      {note.updated_at && !isHistory && (
                        <span title={fullTime(note.updated_at)}>
                          {" "}
                          · redigert
                        </span>
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    title={note.pinned ? "Løsne" : "Fest øverst"}
                    onClick={() => handleTogglePin(note)}
                    className="sk-icon-btn size-8"
                  >
                    {note.pinned ? <PinOff size={15} /> : <Pin size={15} />}
                  </button>
                  <button
                    type="button"
                    title="Følg opp (lager en oppgave)"
                    onClick={() =>
                      setFollowUp(
                        followUp?.noteId === note.id
                          ? null
                          : {
                              noteId: note.id,
                              days: 3,
                              time: "08:00",
                              member: me ?? "",
                            },
                      )
                    }
                    className={`sk-icon-btn size-8 ${followUp?.noteId === note.id ? "text-brand" : ""}`}
                  >
                    <CalendarPlus size={15} />
                  </button>
                  {!isHistory && (
                    <button
                      type="button"
                      title="Kopier lenke til merknaden"
                      onClick={() => handleCopyLink(note.id)}
                      className="sk-icon-btn size-8"
                    >
                      <Link2 size={15} />
                    </button>
                  )}
                  {isMine && !isHistory && (
                    <button
                      type="button"
                      title="Rediger"
                      onClick={() =>
                        setEditing(
                          isEditing ? null : { id: note.id, html: note.content },
                        )
                      }
                      className="sk-icon-btn size-8"
                    >
                      <Pencil size={15} />
                    </button>
                  )}
                  {!isHistory && (
                    <button
                      type="button"
                      title="Slett"
                      onClick={() => handleDelete(note.id)}
                      className="sk-icon-btn size-8 hover:text-red-600"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              </div>

              {/* Innhold */}
              {isEditing ? (
                <div className="flex flex-col gap-2 px-5 pb-4 pt-3">
                  <RichEditor
                    initialContent={note.content}
                    users={taggableUsers}
                    onChange={(html) =>
                      setEditing((prev) => (prev ? { ...prev, html } : prev))
                    }
                    onSubmit={handleSaveEdit}
                    minHeight={80}
                    autoFocus
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditing(null)}
                      className="sk-btn sk-btn-ghost sk-btn-sm"
                    >
                      Avbryt
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveEdit}
                      className="sk-btn sk-btn-primary sk-btn-sm"
                    >
                      Lagre
                    </button>
                  </div>
                </div>
              ) : (
                <div className="pb-4 pl-16 pr-5 pt-3">
                  <div
                    className={`text-sm leading-relaxed text-body [&_p]:mb-3 [&_p:last-child]:mb-0 [&_ul]:list-disc [&_ul]:pl-5 ${
                      collapse ? "max-h-40 overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]" : ""
                    }`}
                    dangerouslySetInnerHTML={{
                      __html: toDisplayHtml(note.content),
                    }}
                  />
                  {isHistory && plainLength > 400 && (
                    <button
                      type="button"
                      onClick={() => setExpandedHistory((v) => !v)}
                      className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                    >
                      {expandedHistory ? (
                        <>
                          <ChevronUp size={13} /> Vis mindre
                        </>
                      ) : (
                        <>
                          <ChevronDown size={13} /> Vis hele historikken
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}

              {/* Vedlegg */}
              {note.attachments && note.attachments.length > 0 && (
                <div className="pb-4 pl-16 pr-5">
                  <h5 className="sk-eyebrow mb-2">Vedlegg</h5>
                  <ul className="flex flex-wrap gap-2">
                    {(note.attachments as LeadNoteAttachment[]).map((att) => (
                      <li key={att.id}>
                        <a
                          href={att.file_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-line bg-gray-50 px-2.5 py-1 text-xs font-medium text-ink hover:border-blue-200 hover:bg-brand-soft hover:text-brand"
                        >
                          <Paperclip size={12} className="shrink-0" />
                          <span className="truncate">{att.file_name}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Oppfølginger knyttet til merknaden */}
              {followUps.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pb-4 pl-16 pr-5">
                  {followUps.map((t) => (
                    <span
                      key={t.id}
                      className="sk-badge sk-badge-brand"
                      title={t.title}
                    >
                      <CalendarClock size={11} />
                      Oppfølging{" "}
                      {t.due_date
                        ? new Date(t.due_date).toLocaleDateString("nb-NO", {
                            day: "numeric",
                            month: "short",
                          })
                        : ""}
                      {userName(t.assigned_to) && ` · ${userName(t.assigned_to)}`}
                    </span>
                  ))}
                </div>
              )}

              {/* Ny oppfølging */}
              {followUp?.noteId === note.id && (
                <div className="mx-5 mb-4 flex flex-col gap-3 rounded-xl border border-blue-100 bg-brand-soft/60 p-3">
                  <p className="text-xs font-semibold text-ink">
                    Følg opp denne merknaden
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {FOLLOW_UP_OPTIONS.map((o) => (
                      <button
                        key={o.days}
                        type="button"
                        onClick={() => setFollowUp({ ...followUp, days: o.days })}
                        className={`rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${
                          followUp.days === o.days
                            ? "bg-brand text-white ring-brand"
                            : "bg-surface text-muted ring-line hover:text-ink"
                        }`}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={followUp.member}
                      onChange={(e) =>
                        setFollowUp({ ...followUp, member: e.target.value })
                      }
                      className="sk-input h-8 w-auto text-xs"
                    >
                      {taggableUsers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.id === me ? `${u.name} (meg)` : u.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="time"
                      value={followUp.time}
                      onChange={(e) =>
                        setFollowUp({ ...followUp, time: e.target.value })
                      }
                      className="sk-input h-8 w-auto text-xs"
                    />
                    <span className="text-xs text-muted">
                      {toDdMmYyyy(addBusinessDays(new Date(), followUp.days))}
                    </span>
                    <div className="ml-auto flex gap-2">
                      <button
                        type="button"
                        onClick={() => setFollowUp(null)}
                        className="sk-btn sk-btn-ghost sk-btn-sm"
                      >
                        Avbryt
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCreateFollowUp(note)}
                        className="sk-btn sk-btn-primary sk-btn-sm"
                      >
                        <CalendarPlus size={13} />
                        Lag oppgave
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Kommentarer */}
              <div className="space-y-2 rounded-b-card border-t border-line bg-gray-50/60 px-5 py-3">
                {comments.map((comment) => (
                  <div
                    key={comment.id}
                    id={`note-${comment.id}`}
                    className="group flex items-start gap-2"
                  >
                    <MessageSquare
                      size={13}
                      className="mt-1 shrink-0 text-gray-400"
                    />
                    <p className="flex-1 text-sm text-body">
                      <span className="font-semibold text-ink">
                        {comment.user?.name}:
                      </span>{" "}
                      <span
                        dangerouslySetInnerHTML={{
                          __html: toDisplayHtml(comment.content),
                        }}
                      />
                      <span
                        className="ml-2 text-[11px] text-muted"
                        title={fullTime(comment.created_at)}
                      >
                        {relativeTime(comment.created_at)}
                      </span>
                    </p>
                    {me === comment.user_id && (
                      <button
                        type="button"
                        title="Slett kommentar"
                        onClick={() => handleDelete(comment.id, true)}
                        className="text-gray-300 opacity-0 transition-opacity hover:text-red-600 group-hover:opacity-100"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                ))}

                <div className="relative flex flex-row gap-2">
                  <input
                    value={newComments[note.id] ?? ""}
                    onChange={(e) =>
                      handleCommentChange(note.id, e.target.value)
                    }
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !(commentSuggestions[note.id]?.length > 0)
                      ) {
                        e.preventDefault();
                        handleAddComment(note.id);
                      }
                    }}
                    placeholder="Skriv en kommentar … bruk @ for å nevne en kollega"
                    className="sk-input h-8 flex-1 text-xs"
                  />
                  <MentionList
                    users={commentSuggestions[note.id] ?? []}
                    onSelect={(name) => selectCommentMention(note.id, name)}
                  />
                  <button
                    type="button"
                    onClick={() => handleAddComment(note.id)}
                    className="sk-btn sk-btn-secondary sk-btn-sm"
                    disabled={saving || !newComments[note.id]?.trim()}
                  >
                    <Send size={13} />
                    Send
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
