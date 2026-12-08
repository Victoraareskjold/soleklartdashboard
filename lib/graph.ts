import { createSupabaseAdminClient } from "@/utils/supabase/client";
import type { EmailAccount } from "@/lib/types";

/**
 * Microsoft Graph-hjelpere for Outlook-integrasjonen.
 *
 * Tokens i email_accounts leses og skrives bare på serveren, med
 * service-nøkkelen. Ingen nettleser trenger å se access/refresh-tokens.
 */

export const GRAPH = "https://graph.microsoft.com/v1.0";

/** Graph tar vedlegg opp til 3 MB direkte. Større filer må lastes opp i biter. */
const INLINE_ATTACHMENT_LIMIT = 3 * 1024 * 1024;
/** Bitene i en opplastingsøkt må være et multiplum av 320 KiB. */
const UPLOAD_CHUNK = 320 * 1024 * 10; // 3,2 MB

interface MicrosoftTokenResponse {
  token_type: "Bearer";
  scope: string;
  expires_in: number;
  ext_expires_in: number;
  access_token: string;
  refresh_token: string;
}

/**
 * Henter brukerens Outlook-konto for en installatørgruppe og fornyer
 * access-tokenet hvis det er utløpt eller utløper innen fem minutter.
 */
export async function getRefreshedEmailAccount(
  userId: string,
  installerGroupId: string,
): Promise<EmailAccount | null> {
  const admin = createSupabaseAdminClient();

  const { data: account, error: accountError } = await admin
    .from("email_accounts")
    .select("*")
    .eq("user_id", userId)
    .eq("installer_group_id", installerGroupId)
    .eq("provider", "outlook")
    .maybeSingle();

  if (accountError) {
    console.error("Error fetching email account from DB:", accountError.message);
    return null;
  }
  if (!account) return null;

  const expiresAt = new Date(account.expires_at).getTime();
  if (expiresAt > Date.now() + 5 * 60 * 1000) {
    return account as EmailAccount;
  }

  const response = await fetch(
    "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.NEXT_PUBLIC_OUTLOOK_CLIENT_ID!,
        client_secret: process.env.NEXT_PUBLIC_OUTLOOK_CLIENT_SECRET!,
        grant_type: "refresh_token",
        refresh_token: account.refresh_token,
      }),
    },
  );
  const newTokens = (await response.json()) as MicrosoftTokenResponse;

  if (!response.ok) {
    console.error("Failed to refresh Outlook token.", {
      status: response.status,
      error: newTokens,
    });
    return null;
  }

  const { data: updatedAccount, error: updateError } = await admin
    .from("email_accounts")
    .update({
      access_token: newTokens.access_token,
      refresh_token: newTokens.refresh_token || account.refresh_token,
      expires_at: new Date(Date.now() + newTokens.expires_in * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", account.id)
    .select()
    .single();

  if (updateError) {
    console.error("Error updating refreshed token in database:", updateError.message);
    // Vi har et gyldig token selv om lagringen feilet; bruk det for denne forespørselen.
    return { ...account, access_token: newTokens.access_token } as EmailAccount;
  }

  return updatedAccount as EmailAccount;
}

/** Kaller Graph og kaster en lesbar feil hvis svaret ikke er OK. */
export async function graphFetch<T = unknown>(
  accessToken: string,
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<T> {
  const { json, headers, ...rest } = init;
  const res = await fetch(path.startsWith("http") ? path : `${GRAPH}${path}`, {
    ...rest,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(headers ?? {}),
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });

  if (!res.ok) {
    let detail = "";
    try {
      const err = await res.json();
      detail = err?.error?.message || JSON.stringify(err);
    } catch {
      detail = res.statusText;
    }
    throw new Error(`Outlook svarte ${res.status}: ${detail}`);
  }

  if (res.status === 202 || res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/**
 * Legger en fil ved et utkast. Små filer sendes direkte; filer over 3 MB
 * lastes opp i biter via en opplastingsøkt (Graph tillater opptil 150 MB).
 */
export async function addAttachmentToDraft(
  accessToken: string,
  draftId: string,
  file: { name: string; contentType: string; bytes: Buffer },
) {
  if (file.bytes.length < INLINE_ATTACHMENT_LIMIT) {
    await graphFetch(accessToken, `/me/messages/${draftId}/attachments`, {
      method: "POST",
      json: {
        "@odata.type": "#microsoft.graph.fileAttachment",
        name: file.name,
        contentType: file.contentType || "application/octet-stream",
        contentBytes: file.bytes.toString("base64"),
      },
    });
    return;
  }

  const session = await graphFetch<{ uploadUrl: string }>(
    accessToken,
    `/me/messages/${draftId}/attachments/createUploadSession`,
    {
      method: "POST",
      json: {
        AttachmentItem: {
          attachmentType: "file",
          name: file.name,
          size: file.bytes.length,
          contentType: file.contentType || "application/octet-stream",
        },
      },
    },
  );

  const total = file.bytes.length;
  for (let start = 0; start < total; start += UPLOAD_CHUNK) {
    const end = Math.min(start + UPLOAD_CHUNK, total) - 1;
    const chunk = file.bytes.subarray(start, end + 1);
    // Opplastings-URL-en er forhåndsautorisert og skal ikke ha Authorization-header.
    const res = await fetch(session.uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Length": String(chunk.length),
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Content-Type": "application/octet-stream",
      },
      body: new Uint8Array(chunk),
    });
    if (!res.ok) {
      throw new Error(
        `Opplasting av ${file.name} feilet (${res.status}): ${await res.text()}`,
      );
    }
  }
}

export interface GraphRecipient {
  emailAddress: { address: string; name?: string };
}

export const toRecipients = (addresses: string[]): GraphRecipient[] =>
  addresses.map((address) => ({ emailAddress: { address } }));

export const addressesOf = (recipients?: GraphRecipient[]) =>
  (recipients ?? [])
    .map((r) => r.emailAddress?.address)
    .filter((a): a is string => !!a);

/** Gjør et filnavn trygt som nøkkel i Supabase Storage (æøå og spesialtegn tåles ikke). */
export function safeStorageName(name: string) {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[æÆ]/g, "ae")
    .replace(/[øØ]/g, "o")
    .replace(/[åÅ]/g, "a")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return cleaned || "vedlegg";
}
