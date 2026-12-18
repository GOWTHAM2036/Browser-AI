import { normalizeAgentUrl } from '../agent';
import type { AgentObservation } from './observer';
import type { TaskResult } from './runTask';

// Match the whole request so "open example.com and search ..." still gets planned.
export function directOpenTarget(goal: string): string | null {
  const input = goal.trim();
  const request = input.replace(/^(?:please\s+)?(?:open|go to|visit|navigate to)\s+(?:the\s+)?/i, '');
  const target = request.replace(/\s+(?:website|site|webpage|app|platform)$/i, '');
  if (request !== input && /^(?:my\s+)?gmail(?:\.com)?(?:\s+inbox)?[.!]?$/i.test(target)) {
    return 'https://mail.google.com/mail/u/0/';
  }
  if (/^youtube(?:\.com)?$/i.test(target)) return 'https://www.youtube.com';
  if (request !== input && target !== request && /^[a-z\d-]{3,}$/i.test(target)) return 'https://' + target.toLowerCase() + '.com';
  if (!/^(?:https?:\/\/[^\s,]+|[a-z\d.-]+\.[a-z]{2,}(?:[/?#][^\s,]*)?)$/i.test(target)) return null;
  const url = normalizeAgentUrl(target);
  try {
    return new URL(url).hostname ? url : null;
  } catch {
    return null;
  }
}

export function unavailablePage(page: AgentObservation): boolean {
  const error = /^(?:404\b|page not found\b|this page (?:isn['’]t|is not) available\b|this (?:site|page) can['’]t be (?:reached|displayed)\b|hmm+\.{0,3} we can['’]t reach this page\b)/i;
  return error.test(page.title.trim()) || error.test(page.text.trimStart()) ||
    /^(?:chrome|edge)-error:/.test(page.url);
}

export function verifyOpen(target: string, page: AgentObservation): TaskResult | null {
  if (page.fallback || !page.url) return null;
  if (unavailablePage(page)) return { result: 'The page is unavailable. Check the website address.', success: false };
  if (!/^https?:\/\//i.test(page.url)) return null;
  const expected = new URL(target);
  const actual = new URL(page.url);
  const host = (url: URL) => url.host.replace(/^www\./, '');
  const sameHost = host(expected) === host(actual);
  const parent = host(expected).split('.').slice(1).join('.');
  const authHost = !sameHost && parent.includes('.') && ['accounts', 'login', 'auth', 'signin']
    .some(label => host(actual) === label + '.' + parent);
  const login = /\/(?:log-?in|sign-?in|auth)(?:\/|$)/i.test(actual.pathname);
  if (authHost || (sameHost && login && expected.pathname !== actual.pathname)) {
    return { result: 'Opened ' + expected.hostname + '. Redirected to ' + actual.hostname + ' for sign-in.', success: true };
  }
  if (!sameHost) return null;
  const path = (url: URL) => url.pathname.replace(/\/$/, '');
  if (path(expected) && path(expected) !== path(actual)) return null;
  if (expected.search && expected.search !== actual.search) return null;
  if (expected.hash && expected.hash !== actual.hash) return null;
  return { result: 'Opened ' + actual.hostname + actual.pathname, success: true };
}
