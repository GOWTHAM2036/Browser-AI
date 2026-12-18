import type { AgentAction } from './actions';
import type { AgentElement, AgentObservation } from './observer';
import { unavailablePage } from './navigation';

// Keep follow-up instructions and the recipient out of the public query.
export function initialGoogleQuery(goal: string): string | null {
  if (/\b(?:do not|don't|never) (?:search|google|use google)\b/i.test(goal)) return null;
  const followUp = /(?:[?.,;]\s*|\s+)(?:(?:and|then|please|can you|could you)\s+)+(?:send|e-?mail|mail|draft|compose|share)\b/i;
  const request = goal.trim().split(followUp, 1)[0].trim();
  if (/@|https?:\/\/|\b(?:password|secret)\b/i.test(request)) return null;
  const explicit = request.match(/^(?:search(?: for)?|google|look up)\s+(.+?)(?:\s+(?:on google|in google|online|on the web))?$/i);
  if (explicit) return explicit[1].trim().length > 1 && !/youtube/i.test(explicit[1]) ? explicit[1].trim() : null;

  const price = request.match(/^what(?: is|'s|’s) (?:the )?(?:current |latest )?price (?:of|for) (?:the )?([\p{L}\p{N} +.()_-]{2,110})[?]?$/iu);
  if (!price || /\b(?:this|that|here|above|page|tab|inbox|my|private|only|instead)\b/i.test(price[1])) return null;
  return price[1].trim() + ' current price';
}

export function googleSearchUrl(query: string) {
  return 'https://www.google.com/search?q=' + encodeURIComponent(query.trim());
}

function googlePage(url: string) {
  try {
    const page = new URL(url);
    if (/^https:\/\/(?:www\.)?google\.(?:com|co\.in)$/.test(page.origin) &&
        ['/', '/webhp', '/search'].includes(page.pathname)) return page;
  } catch {
    // An empty or internal webview URL has no Google search box.
  }
  return null;
}

export function googleResultsQuery(url: string) {
  const page = googlePage(url);
  return page?.pathname === '/search' ? page.searchParams.get('q')?.trim() : undefined;
}

function isQueryField(el: AgentElement) {
  return el.enabled && el.visible && ['textarea', 'input'].includes(el.tag) &&
    (el.role === 'searchbox' || el.type === 'search' || /^(?:q|search|google search)$/i.test(el.ariaLabel || el.name || ''));
}

// Only translate explicit submit actions on the Google search surface.
// A plain "type" action can be intentional, e.g. to inspect suggestions.
export function googleSubmission(page: AgentObservation, action: AgentAction): string | undefined {
  if (!googlePage(page.url)) return;
  const target = 'element_id' in action && action.element_id
    ? page.elements.find(el => el.id === action.element_id) : undefined;
  if (action.action === 'type_and_submit') {
    return target && isQueryField(target) ? action.text.trim() : undefined;
  }
  if (action.action === 'press' && /^(?:enter|return)$/i.test(action.key)) {
    if (action.element_id && (!target || !isQueryField(target))) return;
  } else if (action.action === 'click' && target?.enabled && target.visible && target.role === 'button') {
    const label = (target.ariaLabel || target.name || target.text).replace(/^\[Button\]\s*/i, '').trim();
    if (!/^(?:google search|search|submit search|search google|btnK)$/i.test(label)) return;
  } else {
    return;
  }
  const fields = page.elements.filter(isQueryField);
  const value = fields.length === 1 ? fields[0].value : undefined;
  // The observer caps values at 100 characters. Never submit a truncated copy.
  return value && value.length < 100 ? value.trim() : undefined;
}

// Keep a short price excerpt for a later email, including prices found
// by opening a product page from Google rather than in a result snippet.
export function observedPrice(page: AgentObservation, text: string) {
  if (page.fallback || !/^https:\/\//.test(page.url)) return;
  const url = new URL(page.url);
  if (['accounts.google.com', 'mail.google.com'].includes(url.hostname)) return;
  const content = [text, ...(page.results || []).map(item => item.text)].join('\n');
  const index = content.search(/(?:₹|\bRs\.?|\bINR|\bUSD|\$|€|£)\s*\d[\d,.]*/i);
  if (index < 0) return;
  return { url: page.url, excerpt: content.slice(Math.max(0, index - 500), index + 1200) };
}

export function verifiedGoogleResults(page: AgentObservation, expected: string) {
  const normal = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
  return !page.fallback && !unavailablePage(page) && !!page.text.trim() &&
    normal(googleResultsQuery(page.url) || '') === normal(expected) &&
    !/unusual traffic from your computer network|verify you are human|before you continue to google/i.test(page.text);
}
