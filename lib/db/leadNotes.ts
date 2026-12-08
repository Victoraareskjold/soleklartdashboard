import { Note } from "@/lib/types";
import { SupabaseClient } from "@supabase/supabase-js";

export const getLeadNotes = async (
  client: SupabaseClient,
  leadId: string,
): Promise<Note[]> => {
  const { data, error } = await client
    .from("lead_notes")
    .select("*, user:user_id(name), attachments:lead_note_attachments(*)")
    .eq("lead_id", leadId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
};

export const createLeadNote = async (
  client: SupabaseClient,
  leadId: string,
  userId: string,
  content: string,
  source: "note" | "comment",
  noteId?: string,
  category?: string | null,
): Promise<Note> => {
  const insert: Record<string, unknown> = {
    lead_id: leadId,
    user_id: userId,
    content,
    source,
    note_id: source === "comment" ? noteId : null,
  };
  // Kategori sendes bare når den er satt, så eldre databaser uten kolonnen fortsatt fungerer
  if (source === "note" && category) insert.category = category;

  const { data: note, error } = await client
    .from("lead_notes")
    .insert(insert)
    .select("*, user:user_id(name)")
    .single();

  if (error || !note) throw error;

  // Extract @[Name] mentions from content
  const mentionRegex = /@\[([^\]]+)\]/g;
  let match;
  const mentions: string[] = [];
  while ((match = mentionRegex.exec(content))) mentions.push(match[1]);

  if (mentions.length > 0) {
    const { data: users } = await client
      .from("users")
      .select("id, name")
      .in("name", mentions);

    const tagInserts = (users ?? []).map((u) => ({
      note_id: note.id,
      user_id: u.id,
      source,
    }));

    if (tagInserts.length > 0) {
      await client.from("lead_note_tags").insert(tagInserts);
    }
  }

  return note;
};

/**
 * Returns all users who are participants in a note thread.
 * Participants = anyone mentioned in the parent note OR any of its comments.
 * Also includes the original note author.
 */
export const getNoteThreadParticipants = async (
  client: SupabaseClient,
  parentNoteId: string,
): Promise<{ id: string; name: string; email: string }[]> => {
  // Get all note IDs in the thread: the parent + all its comments
  const { data: threadNotes } = await client
    .from("lead_notes")
    .select("id, user_id")
    .or(`id.eq.${parentNoteId},note_id.eq.${parentNoteId}`);

  if (!threadNotes || threadNotes.length === 0) return [];

  const threadNoteIds = threadNotes.map((n) => n.id);

  // Get all tagged users across the entire thread
  const { data: tags } = await client
    .from("lead_note_tags")
    .select("user_id")
    .in("note_id", threadNoteIds);

  // Collect all participant user IDs (tagged users + note authors)
  const participantIds = new Set<string>();
  (tags ?? []).forEach((t) => participantIds.add(t.user_id));
  threadNotes.forEach((n) => participantIds.add(n.user_id));

  if (participantIds.size === 0) return [];

  const { data: users } = await client
    .from("users")
    .select("id, name, email")
    .in("id", Array.from(participantIds));

  return (users ?? []).filter((u) => u.email) as {
    id: string;
    name: string;
    email: string;
  }[];
};

export const getTaggableUsers = async (
  client: SupabaseClient,
  leadId: string,
  installerGroupId?: string | null,
) => {
  const { data: lead } = await client
    .from("leads")
    .select("team_id")
    .eq("id", leadId)
    .single();

  if (!lead) return [];

  const { data: teamMembers } = await client
    .from("team_members")
    .select("user_id, installer_group_id, user:user_id(name, email)")
    .eq("team_id", lead.team_id);

  const map: Record<string, { id: string; name: string; email: string }> = {};
  (teamMembers ?? []).forEach((m) => {
    if (m.installer_group_id && m.installer_group_id !== installerGroupId) {
      return;
    }
    const user = Array.isArray(m.user) ? m.user[0] : m.user;
    if (m.user_id && user?.name && user.email) {
      map[m.user_id] = { id: m.user_id, name: user.name, email: user.email };
    }
  });

  return Object.values(map);
};

export const getUserMentions = async (
  client: SupabaseClient,
  userId: string,
) => {
  const { data } = await client
    .from("lead_note_tags")
    .select("note:note_id(id, content, created_at, lead_id), source")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  return data?.map((d) => d.note) ?? [];
};
