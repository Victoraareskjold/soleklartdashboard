import { createSupabaseAdminClient } from "@/utils/supabase/client";
import { NextResponse } from "next/server";

const CATEGORIES = ["samtale", "befaring", "tilbud", "intern", "annet"];

// Sjekker at kallet kommer fra en innlogget bruker og returnerer bruker-id
const getUserId = async (req: Request) => {
  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  if (!token) return null;
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user.id;
};

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ noteId: string }> },
) {
  try {
    const { noteId } = await params;
    const userId = await getUserId(req);
    if (!userId)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await req.json();
    const supabase = createSupabaseAdminClient();

    const { data: existing } = await supabase
      .from("lead_notes")
      .select("id, user_id, source")
      .eq("id", noteId)
      .single();
    if (!existing)
      return NextResponse.json({ error: "Fant ikke merknaden" }, { status: 404 });

    const update: Record<string, unknown> = {};

    if (typeof body.content === "string") {
      if (existing.user_id !== userId) {
        return NextResponse.json(
          { error: "Du kan bare redigere dine egne merknader" },
          { status: 403 },
        );
      }
      if (!body.content.trim())
        return NextResponse.json({ error: "Tom merknad" }, { status: 400 });
      update.content = body.content;
      update.updated_at = new Date().toISOString();
    }
    if (typeof body.pinned === "boolean") update.pinned = body.pinned;
    if (body.category === null || CATEGORIES.includes(body.category))
      update.category = body.category;

    if (Object.keys(update).length === 0)
      return NextResponse.json({ error: "Ingenting å oppdatere" }, { status: 400 });

    const { data, error } = await supabase
      .from("lead_notes")
      .update(update)
      .eq("id", noteId)
      .select("*, user:user_id(name), attachments:lead_note_attachments(*)")
      .single();

    if (error) {
      console.error("Supabase error:", error);
      return NextResponse.json(
        { error: "Kunne ikke oppdatere merknaden" },
        { status: 500 },
      );
    }
    return NextResponse.json(data);
  } catch (error) {
    console.error("Server error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ noteId: string }> },
) {
  try {
    const { noteId } = await params;
    if (!noteId) {
      return NextResponse.json({ error: "Mangler noteId" }, { status: 400 });
    }
    const userId = await getUserId(req);
    if (!userId)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const supabase = createSupabaseAdminClient();

    // Slett kommentarer, tagger og vedlegg først, ellers stopper fremmednøklene slettingen
    const { data: thread } = await supabase
      .from("lead_notes")
      .select("id")
      .or(`id.eq.${noteId},note_id.eq.${noteId}`);
    const ids = (thread ?? []).map((n) => n.id);
    if (ids.length > 0) {
      await supabase.from("lead_note_tags").delete().in("note_id", ids);
      await supabase.from("lead_note_attachments").delete().in("note_id", ids);
      await supabase.from("lead_notes").delete().eq("note_id", noteId);
    }

    const { error } = await supabase
      .from("lead_notes")
      .delete()
      .eq("id", noteId);

    if (error) {
      console.error("Supabase error:", error);
      return NextResponse.json(
        { error: "Feil ved sletting av merknad" },
        { status: 500 },
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Server error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
