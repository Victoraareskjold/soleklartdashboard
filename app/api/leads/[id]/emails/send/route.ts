import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  addAttachmentToDraft,
  addressesOf,
  getRefreshedEmailAccount,
  graphFetch,
  GraphRecipient,
  toRecipients,
} from "@/lib/graph";
import {
  ATTACHMENT_BUCKET,
  MAX_TOTAL_ATTACHMENT_BYTES,
  attachmentPublicUrl,
  authorizeLeadRequest,
  cleanAddressList,
  errorResponse,
  HttpError,
} from "@/lib/emailServer";

// Store vedlegg lastes opp i biter til Outlook; gi ruten tid nok.
export const maxDuration = 60;

interface AttachmentRef {
  /** Sti i email-attachments-bøtta, under denne leaden. */
  path: string;
  name: string;
  contentType?: string;
}

interface DraftMessage {
  id: string;
  subject?: string;
  conversationId?: string;
  body?: { contentType: string; content: string };
  toRecipients?: GraphRecipient[];
  ccRecipients?: GraphRecipient[];
  bccRecipients?: GraphRecipient[];
}

type Mode = "new" | "reply" | "forward";

/** Setter den nye teksten øverst i et svar/videresending, over den siterte tråden. */
function prependToBody(newHtml: string, draftHtml: string | undefined) {
  if (!draftHtml) return newHtml;
  const bodyTag = draftHtml.match(/<body[^>]*>/i);
  if (!bodyTag || bodyTag.index === undefined) return newHtml + draftHtml;
  const at = bodyTag.index + bodyTag[0].length;
  return draftHtml.slice(0, at) + `<div>${newHtml}</div>` + draftHtml.slice(at);
}

const mergeAddresses = (...lists: string[][]) => {
  const seen = new Set<string>();
  return lists.flat().filter((a) => {
    const k = a.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const customInternetMessageId = `<${randomUUID()}@soleklart.app>`;

  try {
    const { id: leadId } = await params;
    const { userId, client, admin, lead } = await authorizeLeadRequest(req, leadId);

    const payload = await req.json();
    const installerGroupId: string | undefined = payload.installerGroupId;
    const body: string = payload.body ?? "";
    const subject: string = (payload.subject ?? "").trim();
    const messageId: string | undefined = payload.messageId || undefined;
    const mode: Mode =
      payload.mode === "forward" ? "forward" : messageId ? "reply" : "new";

    if (!installerGroupId) throw new HttpError(400, "Mangler installatørgruppe");
    if (!body.trim()) throw new HttpError(400, "Meldingen er tom");
    if (mode !== "new" && !messageId) throw new HttpError(400, "Mangler e-posten det svares på");

    let to = cleanAddressList(payload.to);
    const cc = cleanAddressList(payload.cc);
    const bcc = cleanAddressList(payload.bcc);
    // Eldre klienter sendte ikke "to": da går e-posten til leaden.
    if (mode === "new" && to.length === 0 && lead.email) to = [lead.email];
    if (mode !== "reply" && to.length === 0) {
      throw new HttpError(400, "Legg til minst én mottaker");
    }
    if (mode === "new" && !subject) throw new HttpError(400, "Emne mangler");

    const attachments: AttachmentRef[] = Array.isArray(payload.attachments)
      ? payload.attachments
      : [];
    for (const a of attachments) {
      if (typeof a?.path !== "string" || !a.path.startsWith(`${leadId}/`) || a.path.includes("..")) {
        throw new HttpError(400, "Ugyldig vedlegg");
      }
    }

    const account = await getRefreshedEmailAccount(userId, installerGroupId);
    if (!account) {
      throw new HttpError(
        409,
        "Outlook er ikke tilkoblet, eller tilkoblingen har utløpt. Koble til på nytt under Profil.",
      );
    }
    const token = account.access_token;

    // Hent vedleggene fra Storage før vi lager utkastet, så vi ikke etterlater
    // halvferdige utkast i Outlook hvis en fil mangler.
    const files = await Promise.all(
      attachments.map(async (a) => {
        const { data, error } = await admin.storage.from(ATTACHMENT_BUCKET).download(a.path);
        if (error || !data) throw new HttpError(400, `Fant ikke vedlegget ${a.name}`);
        return {
          ref: a,
          bytes: Buffer.from(await data.arrayBuffer()),
          contentType: a.contentType || data.type || "application/octet-stream",
        };
      }),
    );
    const totalBytes = files.reduce((s, f) => s + f.bytes.length, 0);
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new HttpError(400, "Vedleggene er for store (maks 25 MB totalt)");
    }

    // --- 1. Lag utkast ---
    let draft: DraftMessage;
    if (mode === "new") {
      draft = await graphFetch<DraftMessage>(token, "/me/messages", {
        method: "POST",
        json: {
          subject,
          body: { contentType: "HTML", content: body },
          toRecipients: toRecipients(to),
          ccRecipients: toRecipients(cc),
          bccRecipients: toRecipients(bcc),
          internetMessageId: customInternetMessageId,
        },
      });
    } else {
      const action = mode === "reply" ? "createReplyAll" : "createForward";
      draft = await graphFetch<DraftMessage>(
        token,
        `/me/messages/${encodeURIComponent(messageId!)}/${action}`,
        { method: "POST" },
      );

      // Mottakerne i skjemaet gjelder (brukeren kan ha fjernet eller lagt til noen).
      // Sendes ingen, brukes «svar alle»-mottakerne Outlook foreslår.
      const self = account.email?.toLowerCase();
      const notSelf = (a: string) => a.toLowerCase() !== self;
      const finalTo =
        to.length > 0 ? to : addressesOf(draft.toRecipients).filter(notSelf);
      if (finalTo.length === 0) throw new HttpError(400, "Legg til minst én mottaker");
      const finalCc =
        to.length > 0
          ? cc
          : mergeAddresses(addressesOf(draft.ccRecipients).filter(notSelf), cc);

      await graphFetch(token, `/me/messages/${draft.id}`, {
        method: "PATCH",
        json: {
          ...(subject ? { subject } : {}),
          body: { contentType: "HTML", content: prependToBody(body, draft.body?.content) },
          toRecipients: toRecipients(finalTo),
          ccRecipients: toRecipients(finalCc),
          bccRecipients: toRecipients(bcc),
          // Lar oss finne den sendte e-posten igjen (kan settes så lenge den er et utkast).
          internetMessageId: customInternetMessageId,
        },
      });
      to = finalTo;
      cc.splice(0, cc.length, ...finalCc);
    }

    // --- 2. Vedlegg (store filer lastes opp i biter) ---
    try {
      for (const f of files) {
        await addAttachmentToDraft(token, draft.id, {
          name: f.ref.name,
          contentType: f.contentType,
          bytes: f.bytes,
        });
      }

      // --- 3. Send ---
      await graphFetch(token, `/me/messages/${draft.id}/send`, { method: "POST" });
    } catch (err) {
      // Rydd bort utkastet så det ikke blir liggende i Outlook.
      await graphFetch(token, `/me/messages/${draft.id}`, { method: "DELETE" }).catch(() => {});
      throw err;
    }

    // --- 4. Finn den sendte e-posten og lagre den ---
    let sent: { id: string; conversationId: string } | null = null;
    {
      for (let i = 0; i < 6 && !sent; i++) {
        await new Promise((r) => setTimeout(r, i === 0 ? 1500 : 1000));
        try {
          const res = await graphFetch<{ value: { id: string; conversationId: string }[] }>(
            token,
            `/me/messages?$filter=internetMessageId eq '${encodeURIComponent(customInternetMessageId)}'&$select=id,conversationId`,
          );
          sent = res.value?.[0] ?? null;
        } catch {
          /* prøv igjen */
        }
      }
    }

    if (!sent) {
      // E-posten er sendt, men Outlook har ikke indeksert den ennå. Neste synk henter den
      // (med vedlegg), så vi lagrer ingen midlertidig kopi som ville blitt et duplikat.
      return NextResponse.json({
        success: true,
        message: "E-post sendt. Den dukker opp i listen ved neste synk.",
      });
    }

    const { data: dbEmail, error: insertError } = await client
      .from("email_messages")
      .upsert(
        {
          installer_group_id: installerGroupId,
          lead_id: leadId,
          message_id: sent.id,
          conversation_id: sent.conversationId ?? draft.conversationId ?? null,
          subject: subject || draft.subject || "",
          from_address: account.email,
          to_addresses: to,
          cc_addresses: cc,
          body,
          body_preview: body.replace(/<[^>]*>?/gm, " ").replace(/\s+/g, " ").trim().slice(0, 255),
          received_at: new Date().toISOString(),
          has_attachments: files.length > 0,
        },
        { onConflict: "message_id" },
      )
      .select("id")
      .single();

    if (insertError) {
      console.error("Error storing sent email in DB:", insertError);
    } else if (dbEmail && files.length > 0) {
      const { error: attError } = await client.from("email_attachments").insert(
        files.map((f) => ({
          email_message_id: dbEmail.id,
          file_name: f.ref.name,
          file_url: attachmentPublicUrl(admin, f.ref.path),
          file_type: f.contentType,
        })),
      );
      if (attError) console.error("Error storing email attachment metadata:", attError);
    }

    return NextResponse.json({ success: true, message: "E-post sendt" });
  } catch (error) {
    return errorResponse(error, "Kunne ikke sende e-post");
  }
}
