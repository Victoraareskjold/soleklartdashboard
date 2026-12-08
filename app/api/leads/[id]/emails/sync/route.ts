import { NextRequest, NextResponse } from "next/server";
import {
  addressesOf,
  getRefreshedEmailAccount,
  graphFetch,
  GraphRecipient,
  safeStorageName,
} from "@/lib/graph";
import {
  ATTACHMENT_BUCKET,
  attachmentPublicUrl,
  authorizeLeadRequest,
  errorResponse,
  HttpError,
} from "@/lib/emailServer";

export const maxDuration = 60;

interface GraphMessage {
  id: string;
  conversationId: string;
  subject: string;
  from?: GraphRecipient;
  toRecipients?: GraphRecipient[];
  ccRecipients?: GraphRecipient[];
  bodyPreview: string;
  body?: { contentType: string; content: string };
  receivedDateTime?: string;
  sentDateTime?: string;
  hasAttachments?: boolean;
  isDraft?: boolean;
}

interface GraphAttachment {
  "@odata.type": string;
  id: string;
  name: string;
  contentType?: string;
  size: number;
  isInline?: boolean;
  contentBytes?: string;
}

const SELECT =
  "id,conversationId,subject,from,toRecipients,ccRecipients,bodyPreview,body,receivedDateTime,sentDateTime,hasAttachments,isDraft";
const MAX_PAGES = 4; // 4 x 50 = de 200 siste e-postene med kunden
/** Hent vedlegg for maks så mange e-poster per synk, så ruten ikke går ut på tid. */
const MAX_ATTACHMENT_MESSAGES = 8;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: leadId } = await params;
    const { userId, client, admin, lead } = await authorizeLeadRequest(req, leadId);
    const { installerGroupId } = await req.json();

    if (!installerGroupId) throw new HttpError(400, "Mangler installatørgruppe");
    if (!lead.email) throw new HttpError(400, "Leaden har ingen e-postadresse");

    const account = await getRefreshedEmailAccount(userId, installerGroupId);
    if (!account) {
      throw new HttpError(
        409,
        "Outlook er ikke tilkoblet, eller tilkoblingen har utløpt. Koble til på nytt under Profil.",
      );
    }
    const token = account.access_token;
    const leadEmail = lead.email.trim().toLowerCase();

    // Søk i hele postkassen (innboks, sendt, mapper) etter e-post der kunden er
    // avsender, mottaker eller på kopi. Før ble bare de 100 siste e-postene i
    // hele postkassen sjekket, så eldre tråder og kopi-e-poster ble borte.
    const messages: GraphMessage[] = [];
    let url: string | undefined =
      `/me/messages?$search=${encodeURIComponent(`"participants:${leadEmail}"`)}&$select=${SELECT}&$top=50`;
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const res: { value: GraphMessage[]; "@odata.nextLink"?: string } = await graphFetch(
        token,
        url,
        { headers: { Prefer: 'outlook.body-content-type="html"' } },
      );
      messages.push(...(res.value ?? []));
      url = res["@odata.nextLink"];
    }

    // $search er fritekst; dobbeltsjekk at kunden faktisk er med.
    const relevant = messages.filter((m) => {
      if (m.isDraft) return false;
      const all = [
        m.from?.emailAddress?.address,
        ...addressesOf(m.toRecipients),
        ...addressesOf(m.ccRecipients),
      ].map((a) => a?.toLowerCase());
      return all.includes(leadEmail);
    });

    if (relevant.length === 0) {
      return NextResponse.json({ success: true, count: 0, newCount: 0 });
    }

    const { data: existing } = await client
      .from("email_messages")
      .select("id, message_id, attachments:email_attachments(id)")
      .in(
        "message_id",
        relevant.map((m) => m.id),
      );
    const known = new Map((existing ?? []).map((e) => [e.message_id, e]));

    const rows = relevant.map((m) => ({
      installer_group_id: installerGroupId,
      lead_id: leadId,
      message_id: m.id,
      conversation_id: m.conversationId,
      subject: m.subject || "(Ingen emne)",
      from_address: m.from?.emailAddress?.address || "",
      to_addresses: addressesOf(m.toRecipients),
      cc_addresses: addressesOf(m.ccRecipients),
      body_preview: m.bodyPreview || "",
      body: m.body?.content || "",
      received_at: m.receivedDateTime || m.sentDateTime,
      has_attachments: !!m.hasAttachments,
    }));

    const { data: stored, error: upsertError } = await client
      .from("email_messages")
      .upsert(rows, { onConflict: "message_id", ignoreDuplicates: false })
      .select("id, message_id");

    if (upsertError) {
      console.error("Error upserting emails:", upsertError);
      throw new Error("Kunne ikke lagre e-postene");
    }

    // Hent vedlegg (f.eks. strømregninger og bilder fra kunden) for e-poster
    // som har vedlegg, men som ikke har fått dem lagret ennå.
    const needsAttachments = relevant
      .filter((m) => m.hasAttachments && !(known.get(m.id)?.attachments?.length))
      .slice(0, MAX_ATTACHMENT_MESSAGES);
    const dbIdByMessage = new Map((stored ?? []).map((s) => [s.message_id, s.id]));

    for (const m of needsAttachments) {
      const dbId = dbIdByMessage.get(m.id);
      if (!dbId) continue;
      try {
        const res = await graphFetch<{ value: GraphAttachment[] }>(
          token,
          `/me/messages/${encodeURIComponent(m.id)}/attachments?$select=id,name,contentType,size,isInline`,
        );
        const files = (res.value ?? []).filter(
          (a) =>
            a["@odata.type"] === "#microsoft.graph.fileAttachment" &&
            !a.isInline &&
            a.size <= MAX_ATTACHMENT_BYTES,
        );
        const saved = [];
        for (const a of files) {
          const full = await graphFetch<GraphAttachment>(
            token,
            `/me/messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(a.id)}`,
          );
          if (!full.contentBytes) continue;
          const path = `${leadId}/innkommende/${dbId}/${safeStorageName(a.name)}`;
          const { error } = await admin.storage
            .from(ATTACHMENT_BUCKET)
            .upload(path, Buffer.from(full.contentBytes, "base64"), {
              contentType: a.contentType || "application/octet-stream",
              upsert: true,
            });
          if (error) {
            console.error(`Kunne ikke lagre vedlegget ${a.name}:`, error.message);
            continue;
          }
          saved.push({
            email_message_id: dbId,
            file_name: a.name,
            file_url: attachmentPublicUrl(admin, path),
            file_type: a.contentType ?? null,
          });
        }
        if (saved.length > 0) {
          await client.from("email_attachments").insert(saved);
        }
      } catch (err) {
        console.error(`Vedlegg for e-post ${m.id} feilet:`, err);
      }
    }

    const newCount = relevant.filter((m) => !known.has(m.id)).length;
    return NextResponse.json({ success: true, count: relevant.length, newCount });
  } catch (error) {
    return errorResponse(error, "Kunne ikke synkronisere e-poster");
  }
}
