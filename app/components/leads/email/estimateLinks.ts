import type { Estimate } from "@/lib/types";

/** Lenken kunden får til et tilbud. Ferdigstilt tilbud (?f=1) åpnes med signering tilgjengelig. */
export function estimateUrl(domain: string, estimate: Estimate) {
  return estimate.finished
    ? `https://www.${domain}.no/estimat/${estimate.id}?f=1`
    : `https://www.${domain}.no/estimat/${estimate.id}`;
}

/** Tilbudene i avtalen, nyeste først. */
export function sortedEstimates(estimates: Estimate[] | undefined) {
  return [...(estimates ?? [])].sort(
    (a, b) =>
      new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime(),
  );
}

/** Det nyeste tilbudet i avtalen, med eller uten signering. */
export function latestEstimate(estimates: Estimate[] | undefined) {
  return sortedEstimates(estimates)[0];
}

export const ESTIMATE_LINK_TEXT = "Åpne oppsett for solcelleanlegg";

export const estimateLinkHtml = (url: string) =>
  `<a href="${url}">${ESTIMATE_LINK_TEXT}</a>`;

/**
 * Setter inn tilbudslenken. Malene bruker {estimateLink} både som
 * href="{estimateLink}" (eller href={estimateLink}) og som tekst; href får
 * bare adressen, ellers blir det en lenke inni en lenke.
 */
export function fillEstimateLink(body: string, url: string) {
  const link = estimateLinkHtml(url);
  return body
    .replace(/<a\s+href=(["']?)\{estimateLink\}\1\s*>\s*\{estimateLink\}\s*<\/a>/g, link)
    .replace(/href=(["']?)\{estimateLink\}\1/g, `href="${url}"`)
    .replace(/\{estimateLink\}/g, link);
}

export function estimateLabel(e: Estimate) {
  const date = e.created_at
    ? new Date(e.created_at).toLocaleDateString("nb-NO", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "Uten dato";
  const parts = [date];
  if (e.kwp) parts.push(`${String(Math.round(e.kwp * 10) / 10).replace(".", ",")} kWp`);
  if (e.total_panels) parts.push(`${e.total_panels} paneler`);
  if (e.finished) parts.push("klar for signering");
  return parts.join(" · ");
}
