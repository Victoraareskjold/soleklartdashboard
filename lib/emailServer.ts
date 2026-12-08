import { NextRequest } from "next/server";
import {
  createSupabaseAdminClient,
  createSupabaseClient,
} from "@/utils/supabase/client";

export const ATTACHMENT_BUCKET = "email-attachments";

/** Maks samlet størrelse på vedlegg i én e-post (Exchange godtar normalt 25–35 MB). */
export const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Felles start for e-postrutene: sjekker innloggingen, finner brukeren ut fra
 * tokenet (ikke fra request-body) og at brukeren har tilgang til leaden.
 */
export async function authorizeLeadRequest(req: NextRequest, leadId: string) {
  const token = req.headers.get("authorization")?.replace("Bearer ", "");
  if (!token) throw new HttpError(401, "Ikke innlogget");

  const client = createSupabaseClient(token);
  const {
    data: { user },
    error,
  } = await client.auth.getUser(token);
  if (error || !user) throw new HttpError(401, "Ikke innlogget");

  // RLS avgjør om brukeren ser leaden.
  const { data: lead, error: leadError } = await client
    .from("leads")
    .select("id, email, person_info, company")
    .eq("id", leadId)
    .maybeSingle();
  if (leadError || !lead) throw new HttpError(404, "Fant ikke leaden");

  return {
    userId: user.id,
    client,
    admin: createSupabaseAdminClient(),
    lead: lead as {
      id: string;
      email: string | null;
      person_info: string | null;
      company: string | null;
    },
  };
}

export function errorResponse(error: unknown, fallback: string) {
  if (error instanceof HttpError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  console.error(fallback, error);
  return Response.json(
    {
      error: error instanceof Error ? error.message : fallback,
    },
    { status: 500 },
  );
}

/** Lager offentlig URL for en fil i vedleggsbøtta. */
export function attachmentPublicUrl(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  path: string,
) {
  return admin.storage.from(ATTACHMENT_BUCKET).getPublicUrl(path).data.publicUrl;
}

/** Finner lagringsstien igjen fra en offentlig URL i email_attachments. */
export function storagePathFromUrl(url: string) {
  const marker = `/object/public/${ATTACHMENT_BUCKET}/`;
  const i = url.indexOf(marker);
  return i === -1 ? null : decodeURIComponent(url.slice(i + marker.length));
}

export const isValidEmail = (s: string) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(s);

export function cleanAddressList(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const a = raw.trim();
    if (!a) continue;
    if (!isValidEmail(a)) throw new HttpError(400, `Ugyldig e-postadresse: ${a}`);
    const key = a.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(a);
    }
  }
  return out;
}
