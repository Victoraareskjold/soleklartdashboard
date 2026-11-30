/**
 * Leadkilder og leadtyper.
 *
 * Kilde (lead_source) settes av pvwebsites (/api/leads/create) ut fra
 * klikk-ID-en besøkende kom med: oppref → openai, gclid → google,
 * fbclid → facebook, ellers organic. Cold calling settes av importen.
 *
 * Type (lead_type) skiller solcelleleads fra ladeleads (bedriftslading fra
 * ladesiden /lading). Eldre leads uten kolonnen gjenkjennes på status 23
 * eller teksten i notatet.
 */

export const LEAD_SOURCE_OPTIONS = [
  { label: "Organic", value: "organic" },
  { label: "Google", value: "google" },
  { label: "Facebook", value: "facebook" },
  { label: "OpenAI (ChatGPT)", value: "openai" },
  { label: "Cold Calling", value: "coldcall" },
];

export const LADING_TYPE = "lading";

/**
 * Ladekolonnen først i pipelinen. Ladeleads fra skjema kommer inn under
 * Kontakter (6) og flyttes hit med «Opprett avtale».
 */
export const LADING_NEW_STATUS = 23;

export function isLadingLead(lead: {
  lead_type?: string | null;
  status?: number | string | null;
  note?: string | null;
}): boolean {
  if (lead.lead_type) return lead.lead_type === LADING_TYPE;
  if (Number(lead.status) === LADING_NEW_STATUS) return true;
  return /Type: Lading|Bedriftslading/i.test(lead.note ?? "");
}
