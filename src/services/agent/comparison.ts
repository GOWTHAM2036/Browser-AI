import type { AgentObservation, ResearchResult } from './observer';

export function isResearchSite(url?: string) {
  try {
    return !!url && /^(?:(?:www|m)\.)?(?:amazon\.in|flipkart\.com|youtube\.com)$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

// Only shortcut an explicit, shared product search. Never use the entire
// task as a search query (it may include a recipient or private notes).
export function productSearches(goal: string): string[] {
  const stores = goal.trim().match(/^(?:please\s+)?(?:open|visit)\s+(amazon(?:\s+india|\.in)?|flipkart(?:\.com)?)\s+(?:and|&)\s+(amazon(?:\s+india|\.in)?|flipkart(?:\.com)?)\b(?:\s+in\s+separate tabs)?/i);
  if (!stores || /^amazon/i.test(stores[1]) === /^amazon/i.test(stores[2])) return [];
  const rest = goal.trim().slice(stores[0].length).replace(/^[\s,.:;-]*(?:1[.)]\s*)?(?:and\s+)?/i, '');
  const match = rest.match(/^(?:search for|find (?:the )?(?:pricing|prices?|cost) (?:of|for)|compare prices for)\s+(?:the )?["“]?([\w +()-]{2,90}?)["”]?(?=\s+on both (?:websites|sites|stores)\b|,|\s+and (?:send|email|mail|compare)\b|[.!]?(?:\r?\n|$))/i);
  if (!match || /\b(?:don't|do not|never)\s+search/i.test(goal)) return [];
  const product = match[1].trim().replace(/\b(s\d{2})\s+ultal\b/i, '$1 Ultra');
  if (!product || /\b(?:mail|email|recipient|send|password|secret)\b/i.test(product)) return [];
  const query = encodeURIComponent(product);
  const searches = [stores[1], stores[2]].map(store => /^amazon/i.test(store)
    ? 'https://www.amazon.in/s?k=' + query
    : 'https://www.flipkart.com/search?q=' + query);
  if (/(?:^|[.\n])\s*(?:\d+[.)]\s*)?open youtube\b[^.\n]*\breviews?\b/im.test(goal)) {
    searches.push('https://www.youtube.com/results?search_query=' + query + '%20review');
  }
  return searches;
}

export function mergeResults(previous: ResearchResult[] = [], incoming: ResearchResult[] = []) {
  const records = new Map<string, ResearchResult>();
  for (const item of [...incoming, ...previous]) {
    if (!item || typeof item.text !== 'string' || typeof item.url !== 'string' ||
        !isResearchSite(item.url) || !item.url.startsWith('https://') || records.has(item.url)) continue;
    records.set(item.url, { text: item.text.slice(0, 540), url: item.url.slice(0, 500) });
    if (records.size === 8) break;
  }
  return [...records.values()];
}

// Ignore DOM ID churn, changing titles and scroll coordinates when the
// viewport is still presenting exactly the same search evidence.
export function evidenceKey(page: AgentObservation) {
  if (page.results?.length) return JSON.stringify(page.results);
  return page.text.slice(0, 1800) + page.elements.map(el => el.text.slice(0, 60)).join('|');
}

// Keep usable, observed listings when an email or planning step cannot run.
// Only display direct store links. Never label a variant as the top model.
export function listingSummary(pages: Iterable<{url: string; results: ResearchResult[]}>): string {
  const lines: string[] = [];
  for (const page of pages) {
    if (!isResearchSite(page.url)) continue;
    const host = new URL(page.url).hostname.replace(/^(www|m)\./, '');
    if (host !== 'amazon.in' && host !== 'flipkart.com') continue;
    const rows = page.results.filter(item => {
      if (!isResearchSite(item.url) || !item.url.startsWith('https://')) return false;
      const url = new URL(item.url);
      return !url.username && !url.password && !url.port && url.hostname.replace(/^(www|m)\./, '') === host;
    }).slice(0, 3);
    lines.push('**' + host + '**');
    if (!rows.length) lines.push('No verified listings available.');
    for (const row of rows) {
      const description = row.text.replace(/\s+/g, ' ').replace(/([\\[\]<>*_])/g, '\\$1');
      lines.push('- [Listing](<' + new URL(row.url).href + '>) ' + description);
    }
  }
  return lines.length ? '\n\nObserved listings · Check the exact variant and storage.\n\n' + lines.join('\n\n') : '';
}
