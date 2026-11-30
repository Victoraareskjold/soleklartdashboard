import { NextResponse } from "next/server";
import { createSupabaseClient } from "@/utils/supabase/client";
import {
  UNWORKED_STATUS,
  NOT_INTERESTED_STATUS,
  PIPELINE_STATUSES,
  QUALIFIED_STATUSES,
  SIGNED_STATUSES,
  ACTIVE_STATUSES,
} from "@/constants/leadStatuses";

// Canonical pipeline order — used for funnel + bottleneck views
export const FUNNEL_STAGES = [
  // Cold calling
  { value: 2, label: "Ring opp", color: "#FFDB59", group: "cold" },
  {
    value: 4,
    label: "Ikke svart - ring igjen",
    color: "#FF5959",
    group: "cold",
  },
  {
    value: 22,
    label: "Dobbel ringt, ingen svar",
    color: "#C50003",
    group: "cold",
  },
  { value: 5, label: "Vil ha tilbud", color: "#69FF59", group: "cold" },
  // Pipeline
  { value: 7, label: "Oppfølging 1", color: "#FBF586", group: "pipeline" },
  { value: 8, label: "Oppfølging 2", color: "#FBF586", group: "pipeline" },
  { value: 9, label: "Oppfølging 3", color: "#FBF586", group: "pipeline" },
  { value: 10, label: "Oppfølging 4", color: "#FBF586", group: "pipeline" },
  { value: 11, label: "Nyhetsbrev", color: "#ECE171", group: "pipeline" },
  {
    value: 12,
    label: "Privatkunder (dialog)",
    color: "#DAFFB7",
    group: "pipeline",
  },
  {
    value: 13,
    label: "Næringskunder (dialog)",
    color: "#DAFFB7",
    group: "pipeline",
  },
  {
    value: 14,
    label: "Venter på befaring",
    color: "#DAFFB7",
    group: "pipeline",
  },
  {
    value: 15,
    label: "Tilleggsinfo / Korrigering",
    color: "#DAFFB7",
    group: "pipeline",
  },
  {
    value: 17,
    label: "Venter på signering",
    color: "#A3FFA3",
    group: "closing",
  },
  {
    value: 18,
    label: "Salg Fullført & Signert",
    color: "#6DFF68",
    group: "closing",
  },
  {
    value: 19,
    label: "Planlagt Installasjon",
    color: "#6DFF68",
    group: "closing",
  },
  {
    value: 20,
    label: "Anlegg Ferdigmontert",
    color: "#08FF00",
    group: "closing",
  },
  {
    value: 21,
    label: "Kommisjon Utbetalt",
    color: "#08FF00",
    group: "closing",
  },
  // Dead
  { value: 1, label: "Annet", color: "#989898", group: "dead" },
  { value: 3, label: "Ikke interessert", color: "#626262", group: "dead" },
  {
    value: NOT_INTERESTED_STATUS,
    label: "Ikke interessert (pipeline)",
    color: "#FF7979",
    group: "dead",
  },
];

// Inbound traffic sources — add new entries here to support more channels
const INBOUND_SOURCES: { key: string; label: string }[] = [
  { key: "google", label: "Google" },
  { key: "facebook", label: "Facebook" },
  { key: "openai", label: "OpenAI (ChatGPT)" },
  { key: "organic", label: "Organic" },
];

/**
 * Detects if a lead is inbound (came via a web form) and which channel it's from.
 * Returns null for cold-call leads (no "Tracking:" section in note).
 * Priority: oppref (OpenAI) → fbclid → gclid → organic. Nettsiden lagrer bare
 * den siste klikk-ID-en, så i praksis finnes høyst én.
 */
function parseInboundSource(note: string | null): string | null {
  if (!note || !note.includes("Tracking:")) return null;
  if (/oppref:[ \t]*\S/.test(note)) return "openai";
  if (/fbclid:[ \t]*\S/.test(note)) return "facebook";
  if (/gclid:[ \t]*\S/.test(note)) return "google";
  return "organic";
}

const INBOUND_SOURCE_KEYS = new Set(["google", "facebook", "openai", "organic"]);

function isInboundLead(lead: {
  note: string | null;
  lead_source: string | null;
}): boolean {
  if (parseInboundSource(lead.note)) return true;
  if (lead.lead_source && INBOUND_SOURCE_KEYS.has(lead.lead_source.trim()))
    return true;
  return false;
}

type GroupBy = "day" | "week" | "month";

function groupByPeriod(
  items: { date: string; count: number; value: number }[],
  groupBy: GroupBy,
): { period: string; count: number; value: number }[] {
  const map = new Map<string, { count: number; value: number }>();
  items.forEach((item) => {
    const d = new Date(item.date);
    let key: string;
    if (groupBy === "day") {
      key = d.toISOString().split("T")[0];
    } else if (groupBy === "week") {
      const day = d.getDay();
      const diff = d.getDate() - day + (day === 0 ? -6 : 1);
      const monday = new Date(d);
      monday.setDate(diff);
      monday.setHours(0, 0, 0, 0);
      key = monday.toISOString().split("T")[0];
    } else {
      key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    }
    if (!map.has(key)) map.set(key, { count: 0, value: 0 });
    const entry = map.get(key)!;
    entry.count += item.count;
    entry.value += item.value;
  });
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([period, stats]) => ({ period, ...stats }));
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const teamId = url.searchParams.get("teamId");
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const groupBy = (url.searchParams.get("groupBy") || "week") as GroupBy;

    const token = req.headers.get("Authorization")?.replace("Bearer ", "");
    if (!token)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!teamId || !from || !to)
      return NextResponse.json({ error: "Missing params" }, { status: 400 });

    const client = createSupabaseClient(token);

    // Fetch ALL leads for this team — paginate to bypass the 1000-row default
    const PAGE_SIZE = 1000;
    const CHUNK = 200;

    const leads: {
      id: string;
      status: number | null;
      created_at: string | null;
      updated_at: string | null;
      assigned_to: string | null;
      created_by: string | null;
      installer_group_id: string | null;
      note: string | null;
      lead_source: string | null;
      updated_price: number | null;
    }[] = [];

    let offset = 0;
    while (true) {
      const { data, error } = await client
        .from("leads")
        .select(
          "id, status, created_at, updated_at, assigned_to, created_by, installer_group_id, note, lead_source, updated_price",
        )
        .eq("team_id", teamId)
        .neq("installer_group_id", "5e627e51-a3fd-43bc-90f3-4cc28c0ecb7f")
        .range(offset, offset + PAGE_SIZE - 1);

      if (error) throw error;
      if (!data || data.length === 0) break;
      leads.push(...data);
      if (data.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }

    // Period filter
    const fromDate = new Date(from);
    const toDate = new Date(to);
    toDate.setHours(23, 59, 59, 999);

    const EXCLUDED_PERIOD_STATUSES = new Set([1, 2, 3, 4, 5, 16, 22]);
    const periodLeads = leads.filter((l) => {
      if (!l.created_at) return false;
      if (!l.status || EXCLUDED_PERIOD_STATUSES.has(l.status)) return false;
      const d = new Date(l.created_at);
      return d >= fromDate && d <= toDate;
    });

    // Cold caller activity filter: leads touched (updated) in the period,
    // regardless of when they were created. A caller may work leads
    // created before the selected window.
    const callerPeriodLeads = leads.filter((l) => {
      const d = new Date(l.updated_at ?? l.created_at ?? "");
      return d >= fromDate && d <= toDate;
    });

    // Lead value lookup — latest estimate's price_data.total per lead
    const leadValueMap: Record<string, number> = {};
    leads.forEach((l) => {
      leadValueMap[l.id] = 0;
    });
    for (let i = 0; i < leads.length; i += CHUNK) {
      const ids = leads.slice(i, i + CHUNK).map((l) => l.id);
      const { data: estVals } = await client
        .from("estimates")
        .select("lead_id, price_data, created_at")
        .in("lead_id", ids)
        .lte("created_at", toDate.toISOString())
        .order("created_at", { ascending: false });
      const seen = new Set<string>();
      (estVals || []).forEach((e) => {
        if (seen.has(e.lead_id)) return;
        seen.add(e.lead_id);
        const total =
          (e.price_data as Record<string, number> | null)?.total || 0;
        if (total > 0) leadValueMap[e.lead_id] = total;
      });
    }

    // Signed events in period: leads with SIGNED_STATUSES (18-21) updated in period
    type SignedEvent = { lead_id: string; date: string; value: number };
    const signedEventMap = new Map<string, SignedEvent>();

    leads.forEach((l) => {
      if (!l.status || !SIGNED_STATUSES.has(l.status)) return;
      const d = new Date(l.updated_at ?? l.created_at ?? "");
      if (d < fromDate || d > toDate) return;
      const value =
        (l.updated_price ?? 0) > 0 ? l.updated_price! : leadValueMap[l.id] || 0;
      if (value <= 0) return;
      signedEventMap.set(l.id, {
        lead_id: l.id,
        date: (l.updated_at ?? l.created_at)!,
        value,
      });
    });

    const signedEvents = Array.from(signedEventMap.values());

    // Fetch all team members (role + user_id only — team_members has no name column)
    const { data: teamMembersData } = await client
      .from("team_members")
      .select("user_id, role, installer_group_id")
      .eq("team_id", teamId);
    const allTeamMembers = teamMembersData || [];

    // Cold callers = everyone who is NOT an installer (member + admin both cold call)
    const coldCallerMembers = allTeamMembers.filter(
      (m) =>
        m.role !== "installer" &&
        m.user_id !== "29055a66-f819-411b-b334-18def16f36b6" &&
        m.user_id !== "1fa66993-1595-413f-94b6-e35a3a1e4560",
    );
    const coldCallerUserIds = coldCallerMembers.map((m) => m.user_id);

    // Resolve names from users table (the only source of truth for names)
    const memberMap: Record<string, string> = {};
    if (coldCallerUserIds.length > 0) {
      const { data: usersData } = await client
        .from("users")
        .select("id, name")
        .in("id", coldCallerUserIds);
      (usersData || []).forEach((u) => {
        if (u.name) memberMap[u.id] = u.name;
      });
    }

    // Installer groups
    const { data: installerGroupsData } = await client
      .from("installer_groups")
      .select("id, name")
      .eq("team_id", teamId);
    const groupNameMap: Record<string, string> = {};
    (installerGroupsData || []).forEach((g) => {
      groupNameMap[g.id] = g.name;
    });

    // ── Pipeline funnel (current snapshot, all leads) ─────────────────────────
    const statusAgg: Record<number, { count: number; totalValue: number }> = {};
    leads.forEach((lead) => {
      const status = lead.status;
      if (!status) return;
      if (!statusAgg[status]) statusAgg[status] = { count: 0, totalValue: 0 };
      statusAgg[status].count++;
      statusAgg[status].totalValue += leadValueMap[lead.id] || 0;
    });

    const funnel = FUNNEL_STAGES.map((s) => ({
      status: s.value,
      label: s.label,
      color: s.color,
      group: s.group,
      count: statusAgg[s.value]?.count || 0,
      totalValue: statusAgg[s.value]?.totalValue || 0,
    }));

    // ── Cold-caller stats ─────────────────────────────────────────────────────
    // Only counts leads that are NOT inbound (google/facebook/organic).
    // This ensures people who handle both cold calls and inbound leads don't
    // get their inbound leads mixed into their cold calling numbers.
    // - assigned: cold-call leads only (no inbound tracking in note/lead_source)
    // - called: leads worked beyond status 2 "Ring opp"
    // - converted: reached "Vil ha tilbud" or pipeline beyond
    // - notInterested: status 3 or 16
    // - noAnswer: status 4 or 22
    const INBOUND_SOURCE_KEYS = new Set(["google", "facebook", "openai", "organic"]);
    const coldCallerAgg: Record<
      string,
      {
        name: string;
        assigned: number;
        called: number;
        converted: number;
        notInterested: number;
        noAnswer: number;
        other: number;
      }
    > = {};

    coldCallerMembers.forEach((m) => {
      coldCallerAgg[m.user_id] = {
        name: memberMap[m.user_id] || "Ukjent",
        assigned: 0,
        called: 0,
        converted: 0,
        notInterested: 0,
        noAnswer: 0,
        other: 0,
      };
    });

    callerPeriodLeads.forEach((lead) => {
      const userId = lead.assigned_to;
      if (!userId || !coldCallerAgg[userId]) return;

      // Skip inbound leads so they don't inflate cold calling numbers
      const isInbound =
        !!parseInboundSource(lead.note) ||
        (!!lead.lead_source &&
          INBOUND_SOURCE_KEYS.has(lead.lead_source.trim()));
      if (isInbound) return;

      const s = lead.status;
      // Status 0 = imported, never touched — exclude entirely
      if (s === null || s === undefined || s === UNWORKED_STATUS) return;

      coldCallerAgg[userId].assigned++;

      // Worked through = not still waiting to be called (status 2)
      if (s !== 2) {
        coldCallerAgg[userId].called++;
      }

      // Results
      if (QUALIFIED_STATUSES.has(s) && lead.lead_source == "coldcall") {
        coldCallerAgg[userId].converted++;
      } else if (s === 3 || s === NOT_INTERESTED_STATUS) {
        coldCallerAgg[userId].notInterested++;
      } else if (s === 4 || s === 22) {
        coldCallerAgg[userId].noAnswer++;
      } else if (s === 1) {
        coldCallerAgg[userId].other++;
      }
    });

    const coldCallerStats = Object.values(coldCallerAgg)
      .filter((c) => c.assigned > 0)
      .map((c) => ({
        ...c,
        conversionRate:
          c.assigned > 0
            ? Math.round((c.converted / c.assigned) * 1000) / 10
            : 0,
      }))
      .sort((a, b) => b.converted - a.converted || b.assigned - a.assigned);

    // ── Inbound / warm lead stats (by traffic source) ────────────────────────
    const inboundAgg: Record<
      string,
      {
        label: string;
        assigned: number;
        lost: number;
        signed: number;
      }
    > = {};
    INBOUND_SOURCES.forEach((src) => {
      inboundAgg[src.key] = {
        label: src.label,
        assigned: 0,
        lost: 0,
        signed: 0,
      };
    });

    periodLeads.forEach((lead) => {
      // Prefer stored lead_source; fall back to note-parsing for old records
      const source =
        parseInboundSource(lead.note) ||
        (lead.lead_source && lead.lead_source.trim()) ||
        "organic";
      if (!source || !inboundAgg[source]) return;
      inboundAgg[source].assigned++;

      const s = lead.status;
      if (!s) return;

      if (SIGNED_STATUSES.has(s)) {
        inboundAgg[source].signed++;
      } else if (s === 3 || s === NOT_INTERESTED_STATUS || s === 11) {
        // Ikke interessert (3/16) + Nyhetsbrev (11) = tapt
        inboundAgg[source].lost++;
      }
    });

    const inboundStats = INBOUND_SOURCES.map((src) => ({
      source: src.key,
      ...inboundAgg[src.key],
    }));

    // ── Installer group stats ─────────────────────────────────────────────────
    type InstallerAgg = Record<
      string,
      { name: string; total: number; signed: number; value: number }
    >;
    const installerGroupAgg: InstallerAgg = {};
    const coldInstallerAgg: InstallerAgg = {};
    const warmInstallerAgg: InstallerAgg = {};

    const ensureGroup = (agg: InstallerAgg, gid: string, name: string) => {
      if (!agg[gid]) agg[gid] = { name, total: 0, signed: 0, value: 0 };
    };

    leads.forEach((lead) => {
      const gid = lead.installer_group_id;
      if (!gid) return;
      if (!lead.status || !ACTIVE_STATUSES.has(lead.status)) return;
      const name = groupNameMap[gid] || "Ukjent gruppe";
      const val = leadValueMap[lead.id] || 0;
      const isSigned = SIGNED_STATUSES.has(lead.status);

      ensureGroup(installerGroupAgg, gid, name);
      installerGroupAgg[gid].total++;
      installerGroupAgg[gid].value += val;
      if (isSigned) installerGroupAgg[gid].signed++;

      if (isInboundLead(lead)) {
        ensureGroup(warmInstallerAgg, gid, name);
        warmInstallerAgg[gid].total++;
        warmInstallerAgg[gid].value += val;
        if (isSigned) warmInstallerAgg[gid].signed++;
      } else if (lead.lead_source?.trim() === "coldcall") {
        ensureGroup(coldInstallerAgg, gid, name);
        coldInstallerAgg[gid].total++;
        coldInstallerAgg[gid].value += val;
        if (isSigned) coldInstallerAgg[gid].signed++;
      }
    });

    const toSortedBySignedRate = (agg: InstallerAgg) =>
      Object.values(agg)
        .map((g) => ({
          ...g,
          signedRate: g.total > 0 ? Math.round((g.signed / g.total) * 100) : 0,
        }))
        .sort((a, b) => b.signedRate - a.signedRate || b.total - a.total);

    const installerGroupStats = Object.values(installerGroupAgg).sort(
      (a, b) => b.total - a.total,
    );
    const coldInstallerGroupStats = toSortedBySignedRate(coldInstallerAgg);
    const warmInstallerGroupStats = toSortedBySignedRate(warmInstallerAgg);

    // ── Source distribution (period-filtered, pipeline statuses only) ─────────
    // Uses the same periodLeads set as inboundStats — leads created in period
    // that have entered the pipeline (excludes cold calling + dead statuses).
    const sourceDistribution = {
      coldcall: 0,
      google: 0,
      facebook: 0,
      openai: 0,
      organic: 0,
    };
    periodLeads.forEach((l) => {
      const src =
        parseInboundSource(l.note) || l.lead_source?.trim() || "organic";
      if (src === "facebook") {
        sourceDistribution.facebook++;
      } else if (src === "google") {
        sourceDistribution.google++;
      } else if (src === "openai") {
        sourceDistribution.openai++;
      } else if (/^cold/i.test(src)) {
        sourceDistribution.coldcall++;
      } else {
        sourceDistribution.organic++;
      }
    });

    // ── Signed value by traffic source (period-filtered) ─────────────────────
    // Uses signedEventMap so period filter matches the rest of the dashboard.
    const valueBySource: Record<
      string,
      { signedValue: number; signedCount: number }
    > = {
      google: { signedValue: 0, signedCount: 0 },
      facebook: { signedValue: 0, signedCount: 0 },
      openai: { signedValue: 0, signedCount: 0 },
      organic: { signedValue: 0, signedCount: 0 },
      coldcall: { signedValue: 0, signedCount: 0 },
    };

    leads.forEach((l) => {
      if (!signedEventMap.has(l.id)) return;
      const event = signedEventMap.get(l.id)!;
      const src =
        parseInboundSource(l.note) || l.lead_source?.trim() || "organic";
      const bucket = /^cold/i.test(src)
        ? "coldcall"
        : INBOUND_SOURCE_KEYS.has(src)
          ? src
          : "organic";
      valueBySource[bucket].signedValue += event.value;
      valueBySource[bucket].signedCount++;
    });

    // ── Time series ───────────────────────────────────────────────────────────
    const signedOverTime = groupByPeriod(
      signedEvents.map((e) => ({
        date: e.date,
        count: 1,
        value: e.value,
      })),
      groupBy,
    );

    // ── Summary ───────────────────────────────────────────────────────────────
    const signedCount = signedEvents.length;
    const signedValue = signedEvents.reduce((sum, e) => sum + e.value, 0);
    const NOT_INTERESTED_STATUSES = new Set([1, 3, 16]);
    const pipelineValue = periodLeads.reduce(
      (sum, l) => sum + (leadValueMap[l.id] || 0),
      0,
    );

    const activeLeads = leads.filter(
      (l) => l.status && ACTIVE_STATUSES.has(l.status),
    ).length;

    // ── Pipeline tracking (A–E) ───────────────────────────────────────────────
    // A: Tapte leads
    const notInterested = leads.filter(
      (l) => l.status === 3 || l.status === NOT_INTERESTED_STATUS,
    ).length;
    const newsletter = leads.filter((l) => l.status === 11).length;
    const lost = notInterested + newsletter;

    // B: Aktive i pipeline — Dialog → venter på signering (7–17, excludes signed/installed)
    const activePipeline = leads.filter(
      (l) => l.status && (PIPELINE_STATUSES.has(l.status) || l.status === 17),
    ).length;

    // All-time signed estimates (not period-filtered) — needed for C and D.
    // Chunked to avoid URL length limits on large .in() filters.
    const allSignedLeadIds = new Set<string>();
    for (let i = 0; i < leads.length; i += CHUNK) {
      const ids = leads.slice(i, i + CHUNK).map((l) => l.id);
      const { data: chunk } = await client
        .from("estimates")
        .select("lead_id")
        .not("signed_at", "is", null)
        .in("lead_id", ids);
      (chunk || []).forEach((e) => allSignedLeadIds.add(e.lead_id));
    }

    // C: Signerte (har noen gang hatt en signert avtale)
    const everSigned = leads.filter((l) => allSignedLeadIds.has(l.id)).length;

    // D: Signert men aldri ferdig montert (status 20/21)
    const MOUNTED = new Set([20, 21]);
    const signedNotMounted = leads.filter(
      (l) =>
        allSignedLeadIds.has(l.id) && (!l.status || !MOUNTED.has(l.status)),
    ).length;

    // E: Kommisjon utbetalt
    const commissionPaid = leads.filter((l) => l.status === 21).length;

    // ── Lost lead depth (milestone journey analysis) ──────────────────────────
    // For each lost lead, determine the deepest pipeline stage they ever reached.
    // Uses status history for leads that have it; falls back to current status
    // for older leads recorded before history tracking was introduced.
    const lostLeads = leads.filter(
      (l) =>
        l.status === 3 || l.status === NOT_INTERESTED_STATUS || l.status === 11,
    );
    const lostLeadIds = lostLeads.map((l) => l.id);

    // Collect all status values ever seen for each lost lead
    const leadHistoryStatuses = new Map<string, Set<number>>();
    for (let i = 0; i < lostLeadIds.length; i += CHUNK) {
      const ids = lostLeadIds.slice(i, i + CHUNK);
      const { data: historyChunk } = await client
        .from("lead_status_history")
        .select("lead_id, to_status")
        .in("lead_id", ids);
      (historyChunk || []).forEach(
        (h: { lead_id: string; to_status: number }) => {
          if (!leadHistoryStatuses.has(h.lead_id)) {
            leadHistoryStatuses.set(h.lead_id, new Set());
          }
          leadHistoryStatuses.get(h.lead_id)!.add(h.to_status);
        },
      );
    }

    const MILESTONE_FOLLOW_UP = new Set([7, 8, 9, 10, 11]);
    const MILESTONE_DIALOG = new Set([12, 13, 14, 15]);
    const MILESTONE_OFFER = new Set([17]);
    const MILESTONE_SIGNED_HIST = new Set([18, 19, 20, 21]);

    const getLostMilestone = (lead: (typeof leads)[0]): string => {
      const history = leadHistoryStatuses.get(lead.id);
      if (!history || history.size === 0) {
        // No history recorded yet — infer from current status:
        // status 16 means they were in the pipeline before falling out
        if (lead.status === NOT_INTERESTED_STATUS) return "pipeline";
        // status 11 (newsletter) is a pipeline stage
        if (lead.status === 11) return "pipeline";
        return "coldcall";
      }
      if ([...MILESTONE_SIGNED_HIST].some((s) => history.has(s)))
        return "signed";
      if ([...MILESTONE_OFFER].some((s) => history.has(s))) return "offer";
      if ([...MILESTONE_DIALOG].some((s) => history.has(s))) return "dialog";
      if ([...MILESTONE_FOLLOW_UP].some((s) => history.has(s)))
        return "pipeline";
      return "coldcall";
    };

    const lostByDepth = {
      coldcall: 0,
      pipeline: 0,
      dialog: 0,
      offer: 0,
      signed: 0,
    };
    lostLeads.forEach((lead) => {
      const milestone = getLostMilestone(lead) as keyof typeof lostByDepth;
      lostByDepth[milestone]++;
    });

    // ── Per-installer breakdown (installer × source/caller) ───────────────────
    const INBOUND_KEYS = new Set(INBOUND_SOURCES.map((s) => s.key));

    const segStats = (segLeads: typeof leads) => {
      const totalLeads = segLeads.length;
      const activeL = segLeads.filter(
        (l) => l.status && ACTIVE_STATUSES.has(l.status),
      ).length;
      const qualifiedInPeriod = segLeads.filter((l) => {
        if (!l.created_at || !l.status || !QUALIFIED_STATUSES.has(l.status))
          return false;
        const d = new Date(l.created_at);
        return d >= fromDate && d <= toDate;
      }).length;
      const signedInPeriod = segLeads.filter((l) =>
        signedEventMap.has(l.id),
      ).length;
      const lostInPeriod = segLeads.filter((l) => {
        if (!l.updated_at || l.status !== NOT_INTERESTED_STATUS) return false;
        const d = new Date(l.updated_at);
        return d >= fromDate && d <= toDate;
      }).length;
      const signedVal = segLeads
        .filter((l) => signedEventMap.has(l.id))
        .reduce((sum, l) => sum + (signedEventMap.get(l.id)?.value || 0), 0);
      const pipelineVal = segLeads
        .filter((l) => l.status && !NOT_INTERESTED_STATUSES.has(l.status))
        .reduce((sum, l) => sum + (leadValueMap[l.id] || 0), 0);
      return {
        totalLeads,
        activeLeads: activeL,
        qualifiedInPeriod,
        lostInPeriod,
        signedInPeriod,
        signedValue: signedVal,
        pipelineValue: pipelineVal,
      };
    };

    const installerBreakdown = (installerGroupsData || []).map((group) => {
      const groupLeads = leads.filter((l) => l.installer_group_id === group.id);

      const sourceBuckets: Record<string, typeof leads> = {
        google: [],
        facebook: [],
        openai: [],
        organic: [],
        coldcall: [],
      };
      const callerBuckets: Record<string, typeof leads> = {};
      coldCallerMembers.forEach((m) => {
        callerBuckets[m.user_id] = [];
      });

      groupLeads.forEach((l) => {
        const src =
          parseInboundSource(l.note) ||
          (l.lead_source && l.lead_source.trim()) ||
          null;
        // Explicitly "coldcall" source → cold calling bucket; null/unknown → organic
        const isColdCalling = src && /^cold/i.test(src);
        const bucket = isColdCalling
          ? "coldcall"
          : src && INBOUND_KEYS.has(src)
            ? src
            : "organic";
        sourceBuckets[bucket].push(l);

        // Callers only get leads from the coldcalling source bucket
        if (
          bucket === "coldcall" &&
          l.assigned_to &&
          callerBuckets[l.assigned_to] !== undefined
        ) {
          callerBuckets[l.assigned_to].push(l);
        }
      });

      const sources = [
        ...INBOUND_SOURCES.map((src) => ({
          key: src.key,
          label: src.label,
          stats: segStats(sourceBuckets[src.key]),
        })),
        {
          key: "coldcall",
          label: "Cold calling",
          stats: segStats(sourceBuckets.coldcall),
        },
      ];

      const callers = coldCallerMembers.map((m) => ({
        userId: m.user_id,
        name: memberMap[m.user_id] || "Ukjent",
        stats: segStats(callerBuckets[m.user_id]),
      }));

      return { id: group.id, name: group.name, sources, callers };
    });

    return NextResponse.json({
      funnel,
      coldCallerStats,
      inboundStats,
      installerGroupStats,
      coldInstallerGroupStats,
      warmInstallerGroupStats,
      signedOverTime,
      summary: {
        totalLeads: leads.length,
        activeLeads,
        signedInPeriod: signedCount,
        signedValueInPeriod: signedValue,
        pipelineValue,
      },
      pipelineTracking: {
        lost,
        notInterested,
        newsletter,
        activePipeline,
        everSigned,
        signedNotMounted,
        commissionPaid,
        lostByDepth,
      },
      installerBreakdown,
      sourceDistribution,
      valueBySource,
    });
  } catch (err) {
    console.error("GET /api/admin/stats error:", err);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
