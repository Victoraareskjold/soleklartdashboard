"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  EmailContent,
  Estimate,
  InstallerGroup,
  MailTemplate,
  User,
} from "@/lib/types";
import {
  getStoredLeadEmails,
  getInstallerGroup,
  getUser,
  getMailTemplates,
} from "@/lib/api";
import { storagePathFromUrl, syncEmails } from "@/lib/emailApi";
import { supabase } from "@/lib/supabase";
import { useInstallerGroup } from "@/context/InstallerGroupContext";
import { useTeam } from "@/context/TeamContext";
import { CLIENT_ROUTES } from "@/constants/routes";
import { toast } from "react-toastify";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Forward,
  Inbox,
  Loader2,
  Mail,
  Paperclip,
  PenSquare,
  RefreshCw,
  Reply,
} from "lucide-react";
import EmailComposer, {
  ComposeState,
  PreviousAttachment,
  loadDraft,
} from "./email/EmailComposer";
import EmailBody from "./email/EmailBody";
import { estimateUrl, fillEstimateLink } from "./email/estimateLinks";

interface LeadEmailSectionProps {
  leadId: string;
  leadEmail?: string;
  newEstimate?: Estimate | null;
  leadName?: string;
  domain?: string;
  estimates?: Estimate[];
}

interface EmailThread {
  conversationId: string;
  /** Nyeste først. */
  emails: EmailContent[];
  /** Tidspunktet for den nyeste e-posten i tråden. */
  lastDate: string;
  subject: string;
}

const formatDate = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleString("nb-NO", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

const stripPrefix = (subject: string) =>
  subject.replace(/^((re|sv|vs|fw|fwd)\s*:\s*)+/i, "").trim();

/** Grupperer e-postene i tråder, nyeste tråd og nyeste e-post først. */
function toThreads(emails: EmailContent[]): EmailThread[] {
  const map = new Map<string, EmailContent[]>();
  for (const email of emails) {
    const key = email.conversation_id || email.id;
    map.set(key, [...(map.get(key) ?? []), email]);
  }
  const time = (e: EmailContent) => new Date(e.received_at || 0).getTime();
  return [...map.entries()]
    .map(([conversationId, list]) => {
      const sorted = [...list].sort((a, b) => time(b) - time(a));
      return {
        conversationId,
        emails: sorted,
        lastDate: sorted[0]?.received_at ?? "",
        subject: sorted[sorted.length - 1]?.subject || sorted[0]?.subject || "(Ingen emne)",
      };
    })
    .sort((a, b) => new Date(b.lastDate).getTime() - new Date(a.lastDate).getTime());
}

export default function LeadEmailSection({
  leadId,
  leadEmail,
  newEstimate,
  leadName,
  domain,
  estimates,
}: LeadEmailSectionProps) {
  const { installerGroupId } = useInstallerGroup();
  const { teamId } = useTeam();

  const [emails, setEmails] = useState<EmailContent[]>([]);
  const [mailTemplates, setMailTemplates] = useState<MailTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [compose, setCompose] = useState<ComposeState | null>(null);
  const [composeKey, setComposeKey] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** null = vet ikke ennå, "" = ikke tilkoblet. */
  const [myAddress, setMyAddress] = useState<string | null>(null);

  const [installerData, setInstallerData] = useState<InstallerGroup | null>(null);
  const [userData, setUserData] = useState<User>();
  const handledEstimate = useRef<string | null>(null);

  const signature = useMemo(() => {
    const phone = userData?.phone?.trim() || "458 71 718";
    return `<p></p><p></p><p>Med vennlig hilsen<br>${userData?.name ?? ""}</p><p>--</p><p><strong>Teknisk konsulent | Sol og energisystemer</strong><br>Mob.: ${phone}<br>Adresse: ${installerData?.address ?? ""}</p><p>Nettside: www.${installerData?.site ?? ""}.no</p><p>${installerData?.name ?? ""}<br>Org.nr: ${installerData?.org_nr ?? ""}</p>`;
  }, [userData, installerData]);

  const fetchEmails = useCallback(async () => {
    if (!installerGroupId) return;
    try {
      const response = await getStoredLeadEmails(leadId, installerGroupId);
      if (response.success) setEmails(response.emails);
    } catch (error) {
      console.error("Error fetching emails:", error);
      toast.error("Kunne ikke hente e-poster");
    } finally {
      setLoading(false);
    }
  }, [leadId, installerGroupId]);

  const handleSync = useCallback(
    async (silent = false) => {
      if (!installerGroupId) return;
      setSyncing(true);
      try {
        const res = await syncEmails(leadId, installerGroupId);
        if (res.newCount > 0) {
          toast.success(
            res.newCount === 1 ? "1 ny e-post hentet" : `${res.newCount} nye e-poster hentet`,
          );
        } else if (!silent) {
          toast.info("Ingen nye e-poster");
        }
        await fetchEmails();
      } catch (error) {
        if (!silent) {
          toast.error(error instanceof Error ? error.message : "Kunne ikke synkronisere");
        }
        console.error("Error syncing emails:", error);
      } finally {
        setSyncing(false);
      }
    },
    [leadId, installerGroupId, fetchEmails],
  );

  // Første lasting: vis lagrede e-poster med en gang, hent nye fra Outlook i bakgrunnen.
  useEffect(() => {
    if (!leadId || !installerGroupId) return;
    setLoading(true);
    fetchEmails();
    getInstallerGroup(installerGroupId).then(setInstallerData);
    getUser().then(setUserData);

    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;
      const { data: account } = await supabase
        .from("email_accounts")
        .select("email")
        .eq("user_id", user.id)
        .eq("installer_group_id", installerGroupId)
        .eq("provider", "outlook")
        .maybeSingle();
      setMyAddress(account ? (account.email ?? "ukjent") : "");
      if (account && leadEmail) handleSync(true);
    })();

    const draft = loadDraft(leadId);
    if (draft) {
      setCompose(draft);
      setComposeKey((k) => k + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId, installerGroupId]);

  useEffect(() => {
    if (teamId) getMailTemplates(teamId).then((data) => setMailTemplates(data ?? []));
  }, [teamId]);

  const open = (state: Omit<ComposeState, "attachments" | "bcc"> & Partial<ComposeState>) => {
    if (compose && !window.confirm("Du har en e-post under arbeid. Erstatte den?")) return;
    setCompose({ attachments: [], bcc: [], ...state });
    setComposeKey((k) => k + 1);
  };

  // Nytt tilbud laget i Estimat-fanen: åpne e-post med tilbudsmalen, én gang per tilbud.
  useEffect(() => {
    if (!newEstimate || !leadName || !domain || !installerData?.name || !userData) return;
    if (handledEstimate.current === newEstimate.id) return;
    const template = mailTemplates.find((t) => t.template_key === "newEstimate");
    if (!template) return;
    handledEstimate.current = newEstimate.id;

    const body = fillEstimateLink(template.body, estimateUrl(domain, newEstimate))
      .replaceAll("{leadName}", leadName)
      .replaceAll("{installerName}", installerData.name);
    setCompose({
      mode: "new",
      to: leadEmail ? [leadEmail] : [],
      cc: [],
      bcc: [],
      subject: template.subject.replaceAll("{installerName}", installerData.name),
      html: body + signature,
      attachments: [],
      templateId: template.id,
    });
    setComposeKey((k) => k + 1);
  }, [newEstimate, leadName, leadEmail, domain, installerData, userData, mailTemplates, signature]);

  const isMine = (email: EmailContent) =>
    myAddress && myAddress !== "ukjent"
      ? email.from_address?.toLowerCase() === myAddress.toLowerCase()
      : email.from_address?.toLowerCase() !== leadEmail?.toLowerCase();

  const without = (list: (string | undefined)[], ...exclude: (string | null | undefined)[]) => {
    const ex = exclude.filter(Boolean).map((e) => e!.toLowerCase());
    const seen = new Set<string>();
    return list.filter((a): a is string => {
      if (!a) return false;
      const k = a.toLowerCase();
      if (ex.includes(k) || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };

  const handleReply = (email: EmailContent) => {
    const mine = isMine(email);
    const to = mine
      ? without(email.to_addresses ?? [], myAddress)
      : without([email.from_address, ...(email.to_addresses ?? [])], myAddress);
    open({
      mode: "reply",
      messageId: email.message_id,
      context: `Svar på e-post fra ${email.from_address}, ${formatDate(email.received_at)}`,
      to: to.length ? to : leadEmail ? [leadEmail] : [],
      cc: without(email.cc_addresses ?? [], myAddress, ...to),
      subject: `SV: ${stripPrefix(email.subject || "")}`,
      html: signature,
    });
  };

  const handleForward = (email: EmailContent) => {
    open({
      mode: "forward",
      messageId: email.message_id,
      context: `Videresender e-post fra ${email.from_address}, ${formatDate(email.received_at)}`,
      to: [],
      cc: [],
      subject: `VS: ${stripPrefix(email.subject || "")}`,
      html: signature,
    });
  };

  const handleNew = () =>
    open({
      mode: "new",
      to: leadEmail ? [leadEmail] : [],
      cc: [],
      subject: "",
      html: signature,
    });

  const threads = useMemo(() => toThreads(emails), [emails]);

  const previousAttachments = useMemo(() => {
    const seen = new Set<string>();
    const out: PreviousAttachment[] = [];
    for (const email of emails) {
      for (const att of email.attachments ?? []) {
        const path = storagePathFromUrl(att.file_url);
        if (!path || seen.has(path)) continue;
        seen.add(path);
        out.push({ name: att.file_name, path, contentType: att.file_type || undefined });
      }
    }
    return out;
  }, [emails]);

  const addressSuggestions = useMemo(() => {
    const all = emails.flatMap((e) => [e.from_address, ...(e.to_addresses ?? []), ...(e.cc_addresses ?? [])]);
    return without([leadEmail, ...all], myAddress);
  }, [emails, leadEmail, myAddress]);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (!leadEmail) {
    return (
      <div className="flex items-start gap-3 rounded-card border border-amber-200 bg-amber-50 p-4">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />
        <p className="text-sm text-amber-800">
          Denne leaden har ingen e-postadresse registrert. Legg til en e-postadresse for å
          sende og motta e-poster.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="sk-card flex items-center justify-between gap-3 px-5 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
            <Mail size={16} />
          </span>
          <div className="min-w-0">
            <h3 className="sk-section-title">E-postkorrespondanse</h3>
            <p className="truncate text-xs text-muted">{leadEmail}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => handleSync(false)}
            disabled={syncing || myAddress === ""}
            className="sk-btn sk-btn-secondary"
          >
            <RefreshCw size={15} className={syncing ? "animate-spin" : ""} />
            {syncing ? "Henter…" : "Synkroniser"}
          </button>
          <button onClick={handleNew} disabled={myAddress === ""} className="sk-btn sk-btn-primary">
            <PenSquare size={15} />
            Ny e-post
          </button>
        </div>
      </div>

      {myAddress === "" && (
        <div className="flex items-start gap-3 rounded-card border border-amber-200 bg-amber-50 p-4">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />
          <p className="text-sm text-amber-800">
            Outlook er ikke koblet til for denne installatørgruppen.{" "}
            <Link href={CLIENT_ROUTES.PROFILE} className="font-semibold underline">
              Koble til under Profil
            </Link>{" "}
            for å sende og hente e-post.
          </p>
        </div>
      )}

      {compose && installerGroupId && (
        <EmailComposer
          key={composeKey}
          leadId={leadId}
          installerGroupId={installerGroupId}
          initial={compose}
          signature={signature}
          templates={mailTemplates}
          estimates={estimates}
          domain={domain}
          leadName={leadName}
          installerName={installerData?.name}
          previousAttachments={previousAttachments}
          addressSuggestions={addressSuggestions}
          onClose={() => setCompose(null)}
          onSent={() => {
            setCompose(null);
            fetchEmails();
            // Svar og videresendinger dukker opp etter at Outlook har registrert dem.
            setTimeout(() => handleSync(true), 4000);
          }}
        />
      )}

      {loading ? (
        <div className="sk-card flex items-center justify-center gap-2 p-10 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" />
          <p>Laster e-poster…</p>
        </div>
      ) : threads.length === 0 ? (
        <div className="sk-empty">
          <Inbox size={24} className="text-gray-400" />
          <p className="font-medium text-ink">Ingen e-poster funnet</p>
          <p className="text-xs text-muted">
            {syncing ? "Henter fra Outlook…" : "Klikk «Synkroniser» for å hente e-poster fra Outlook"}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {threads.map((thread) => (
            <div key={thread.conversationId} className="sk-card animate-fade-in overflow-hidden">
              <div className="flex items-center justify-between gap-3 border-b border-line bg-gray-50/70 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <h4 className="truncate text-sm font-semibold text-ink">{thread.subject}</h4>
                  <p className="mt-0.5 text-xs text-muted">
                    {thread.emails.length} melding{thread.emails.length > 1 ? "er" : ""} · sist{" "}
                    {formatDate(thread.lastDate)}
                  </p>
                </div>
                <button
                  onClick={() => handleReply(thread.emails[0])}
                  className="sk-btn sk-btn-secondary sk-btn-sm"
                >
                  <Reply size={14} />
                  Svar
                </button>
              </div>

              <div className="divide-y divide-gray-100">
                {thread.emails.map((email, index) => {
                  const mine = isMine(email);
                  // Den nyeste e-posten er åpen; eldre vises som en linje til de klikkes på.
                  const isOpen = index === 0 ? !expanded.has(email.id) : expanded.has(email.id);
                  const recipients = email.to_addresses?.join(", ") || leadEmail;

                  return (
                    <div key={email.id} className="px-5 py-3">
                      <div className="flex items-start gap-3">
                        <span
                          className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full ring-1 ring-inset ${
                            mine
                              ? "bg-emerald-50 text-emerald-600 ring-emerald-100"
                              : "bg-blue-50 text-brand ring-blue-100"
                          }`}
                        >
                          {mine ? <ArrowUpRight size={15} /> : <ArrowDownLeft size={15} />}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggle(email.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`sk-badge ${mine ? "sk-badge-success" : "sk-badge-brand"}`}>
                              {mine ? "Sendt" : "Mottatt"}
                            </span>
                            <span className="truncate text-sm font-medium text-ink">
                              {mine ? `Til: ${recipients}` : `Fra: ${email.from_address || "Ukjent"}`}
                            </span>
                            {(email.attachments?.length ?? 0) > 0 && (
                              <Paperclip size={12} className="text-muted" />
                            )}
                          </div>
                          {isOpen && email.cc_addresses && email.cc_addresses.length > 0 && (
                            <div className="mt-0.5 text-xs text-muted">Kopi: {email.cc_addresses.join(", ")}</div>
                          )}
                          <p className="mt-0.5 flex items-center gap-1 text-xs tabular-nums text-muted">
                            {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            {formatDate(email.received_at)}
                            {!isOpen && email.body_preview && (
                              <span className="ml-1 truncate">— {email.body_preview}</span>
                            )}
                          </p>
                        </button>
                        {isOpen && (
                          <div className="flex shrink-0 gap-1">
                            <button
                              onClick={() => handleReply(email)}
                              className="sk-icon-btn size-8"
                              title="Svar alle"
                              aria-label="Svar alle"
                            >
                              <Reply size={15} />
                            </button>
                            <button
                              onClick={() => handleForward(email)}
                              className="sk-icon-btn size-8"
                              title="Videresend"
                              aria-label="Videresend"
                            >
                              <Forward size={15} />
                            </button>
                          </div>
                        )}
                      </div>

                      {isOpen && (
                        <div className="mt-3 pl-11">
                          <EmailBody
                            html={(email.body || email.body_preview || "Ingen innhold").replace(
                              /<p><\/p>/g,
                              "<p><br></p>",
                            )}
                          />
                          {email.attachments && email.attachments.length > 0 && (
                            <div className="mt-4">
                              <h5 className="sk-eyebrow mb-2">Vedlegg</h5>
                              <ul className="flex flex-wrap gap-2">
                                {email.attachments.map((att) => (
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
                          {email.has_attachments && !(email.attachments?.length) && (
                            <p className="mt-3 text-xs text-muted">
                              Har vedlegg som hentes ved neste synkronisering.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
