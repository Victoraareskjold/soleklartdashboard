import { NextResponse } from "next/server";
import { createSupabaseClient } from "@/utils/supabase/client";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const teamId = url.searchParams.get("teamId");
    // Komma og parenteser har egen betydning i .or()-filteret.
    const q = url.searchParams
      .get("q")
      ?.replace(/[,()]/g, " ")
      .trim();

    const token = req.headers.get("Authorization")?.replace("Bearer ", "");
    if (!token)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!teamId || !q || q.length < 2)
      return NextResponse.json({ results: [] });

    const client = createSupabaseClient(token);

    // Telefonnummer lagres med og uten mellomrom og +47. Søk på sifrene med
    // jokertegn mellom, slik at «912 34 567», «91234567» og «+4791234567»
    // finner hverandre.
    const digits = q.replace(/\D/g, "");
    const looksLikePhone = digits.length >= 5 && /^[\d\s+()-]+$/.test(q);
    const phoneDigits = digits.replace(/^(0047|47)(?=\d{8}$)/, "");
    const phonePattern = looksLikePhone
      ? `%${phoneDigits.split("").join("%")}%`
      : null;

    const { data, error } = await client
      .from("leads")
      .select(
        "id, person_info, address, phone, mobile, email, company, status, installer_group_id, assigned_to, updated_price, created_at"
      )
      .eq("team_id", teamId)
      .or(
        [
          `person_info.ilike.%${q}%`,
          `address.ilike.%${q}%`,
          `phone.ilike.%${q}%`,
          `mobile.ilike.%${q}%`,
          `email.ilike.%${q}%`,
          `company.ilike.%${q}%`,
          `org_nr.ilike.%${q}%`,
          ...(phonePattern
            ? [
                `phone.ilike.${phonePattern}`,
                `mobile.ilike.${phonePattern}`,
                `org_nr.ilike.${phonePattern}`,
              ]
            : []),
        ].join(",")
      )
      .order("updated_at", { ascending: false })
      .limit(20);

    if (error) throw error;

    // Fetch installer group names for the results
    const groupIds = [...new Set((data || []).map((l) => l.installer_group_id).filter(Boolean))];
    const groupNameMap: Record<string, string> = {};
    if (groupIds.length > 0) {
      const { data: groups } = await client
        .from("installer_groups")
        .select("id, name")
        .in("id", groupIds);
      (groups || []).forEach((g) => {
        groupNameMap[g.id] = g.name;
      });
    }

    const results = (data || []).map((l) => ({
      ...l,
      installerGroupName: groupNameMap[l.installer_group_id] || null,
    }));

    return NextResponse.json({ results });
  } catch (err) {
    console.error("GET /api/admin/search error:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
