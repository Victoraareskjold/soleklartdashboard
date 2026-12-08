import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { safeStorageName } from "@/lib/graph";
import {
  ATTACHMENT_BUCKET,
  MAX_TOTAL_ATTACHMENT_BYTES,
  authorizeLeadRequest,
  errorResponse,
  HttpError,
} from "@/lib/emailServer";

/**
 * Gir nettleseren signerte opplastings-URL-er, så vedlegg lastes rett til
 * Supabase Storage i stedet for gjennom API-ruten (Vercel tar maks 4,5 MB
 * per forespørsel, som stoppet store tilbud og PDF-er).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: leadId } = await params;
    const { admin } = await authorizeLeadRequest(req, leadId);
    const { files } = (await req.json()) as {
      files?: { name: string; size: number }[];
    };

    if (!Array.isArray(files) || files.length === 0) {
      throw new HttpError(400, "Ingen filer");
    }
    const total = files.reduce((s, f) => s + (Number(f.size) || 0), 0);
    if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new HttpError(400, "Vedleggene er for store (maks 25 MB totalt)");
    }

    const uploads = await Promise.all(
      files.map(async (f) => {
        const path = `${leadId}/utgaende/${randomUUID()}/${safeStorageName(f.name)}`;
        const { data, error } = await admin.storage
          .from(ATTACHMENT_BUCKET)
          .createSignedUploadUrl(path);
        if (error || !data) {
          throw new Error(`Kunne ikke klargjøre opplasting: ${error?.message}`);
        }
        return { path, token: data.token };
      }),
    );

    return Response.json({ uploads });
  } catch (error) {
    return errorResponse(error, "Kunne ikke klargjøre vedlegg");
  }
}
