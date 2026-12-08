import { getToken } from "./api";
import { supabase } from "./supabase";

/**
 * Klientkall for e-post fra leadsiden (Outlook via Microsoft Graph).
 * Ligger for seg selv så e-postsystemet er samlet ett sted.
 */

export const ATTACHMENT_BUCKET = "email-attachments";
export const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;

async function request<T>(url: string, method: string, body?: unknown): Promise<T> {
  const token = await getToken();
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* tomt svar */
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error;
    throw new Error(msg || `Noe gikk galt (${res.status})`);
  }
  return data as T;
}

export interface OutgoingAttachment {
  path: string;
  name: string;
  contentType?: string;
}

export type ComposeMode = "new" | "reply" | "forward";

export function sendEmail(
  leadId: string,
  payload: {
    installerGroupId: string;
    mode: ComposeMode;
    messageId?: string;
    subject: string;
    body: string;
    to: string[];
    cc: string[];
    bcc: string[];
    attachments: OutgoingAttachment[];
  },
) {
  return request<{ success: boolean; message: string }>(
    `/api/leads/${leadId}/emails/send`,
    "POST",
    payload,
  );
}

export function syncEmails(leadId: string, installerGroupId: string) {
  return request<{ success: boolean; count: number; newCount: number }>(
    `/api/leads/${leadId}/emails/sync`,
    "POST",
    { installerGroupId },
  );
}

/**
 * Laster opp filer direkte til Storage (forbi API-ruten og grensen på 4,5 MB),
 * og returnerer stiene som send-ruten legger ved e-posten.
 */
export async function uploadAttachments(
  leadId: string,
  files: File[],
): Promise<OutgoingAttachment[]> {
  const { uploads } = await request<{ uploads: { path: string; token: string }[] }>(
    `/api/leads/${leadId}/emails/attachments`,
    "POST",
    { files: files.map((f) => ({ name: f.name, size: f.size })) },
  );

  return Promise.all(
    files.map(async (file, i) => {
      const { path, token } = uploads[i];
      const { error } = await supabase.storage
        .from(ATTACHMENT_BUCKET)
        .uploadToSignedUrl(path, token, file, {
          contentType: file.type || "application/octet-stream",
        });
      if (error) throw new Error(`Kunne ikke laste opp ${file.name}: ${error.message}`);
      return { path, name: file.name, contentType: file.type || undefined };
    }),
  );
}

/** Lagringsstien til et vedlegg som allerede ligger i email-attachments. */
export function storagePathFromUrl(url: string) {
  const marker = `/object/public/${ATTACHMENT_BUCKET}/`;
  const i = url.indexOf(marker);
  return i === -1 ? null : decodeURIComponent(url.slice(i + marker.length));
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}
