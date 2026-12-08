"use client";
import { useId, useState } from "react";
import { X } from "lucide-react";

const isEmail = (s: string) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(s);

/**
 * Mottakerfelt som i Outlook: skriv eller lim inn adresser, Enter/komma/
 * semikolon legger dem til som brikker, Backspace fjerner den siste.
 */
export default function RecipientInput({
  value,
  onChange,
  suggestions = [],
  placeholder,
  autoFocus,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  suggestions?: string[];
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const listId = useId();

  const commit = (raw: string) => {
    const parts = raw
      .split(/[,;\s]+/)
      .map((p) => p.trim().replace(/^<|>$/g, ""))
      .filter(Boolean);
    if (parts.length === 0) return true;
    const valid = parts.filter(isEmail);
    const invalid = parts.filter((p) => !isEmail(p));
    const lower = value.map((v) => v.toLowerCase());
    const added = valid.filter((v) => !lower.includes(v.toLowerCase()));
    if (added.length) onChange([...value, ...added]);
    setDraft(invalid.join(" "));
    return invalid.length === 0;
  };

  return (
    <div className="sk-input flex h-auto min-h-9 flex-wrap items-center gap-1 py-1 focus-within:border-brand focus-within:shadow-[0_0_0_3px_rgba(24,105,255,0.18)]">
      {value.map((addr) => (
        <span
          key={addr}
          className="inline-flex max-w-full items-center gap-1 rounded-md bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand"
        >
          <span className="truncate">{addr}</span>
          <button
            type="button"
            onClick={() => onChange(value.filter((v) => v !== addr))}
            className="rounded hover:bg-blue-100"
            aria-label={`Fjern ${addr}`}
          >
            <X size={12} />
          </button>
        </span>
      ))}
      <input
        type="text"
        value={draft}
        list={listId}
        autoFocus={autoFocus}
        onChange={(e) => {
          const v = e.target.value;
          if (/[,;]\s*$/.test(v)) commit(v);
          else setDraft(v);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Tab") {
            if (draft.trim()) {
              const ok = commit(draft);
              if (e.key === "Enter" || !ok) e.preventDefault();
            } else if (e.key === "Enter") {
              e.preventDefault();
            }
          } else if (e.key === "Backspace" && !draft && value.length) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={() => draft.trim() && commit(draft)}
        onPaste={(e) => {
          const text = e.clipboardData.getData("text");
          if (/[,;\s]/.test(text.trim())) {
            e.preventDefault();
            commit(draft + text);
          }
        }}
        placeholder={value.length ? "" : placeholder}
        className="h-7 min-w-[10rem] flex-1 border-0 bg-transparent p-0 text-sm outline-none focus:border-0 focus:shadow-none focus-visible:outline-none"
      />
      <datalist id={listId}>
        {suggestions
          .filter((s) => !value.includes(s))
          .map((s) => (
            <option key={s} value={s} />
          ))}
      </datalist>
    </div>
  );
}
