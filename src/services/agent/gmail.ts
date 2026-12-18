import type { AgentElement, AgentObservation } from './observer';

// A Gmail page can show the inbox before the compose handlers are ready.
// Poll without spending planning steps or navigating away from a draft.
export async function waitForGmailReady(
  initial: AgentObservation,
  read: () => Promise<AgentObservation>,
  sleep: (ms: number) => Promise<void>,
  active: () => boolean,
  now = Date.now
): Promise<AgentObservation> {
  let page = initial;
  const deadline = now() + 15000;
  for (let attempt = 0; page.gmailBusy && attempt < 10 && active(); attempt++) {
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(remaining, 500 * (attempt + 1), 2000));
    if (!active()) break;
    page = await read();
    if (page.fallback || !gmailPage(page.url)) break;
  }
  return page;
}

export function gmailPage(url?: string): boolean {
  if (!url) return false;
  try {
    return new URL(url).origin === 'https://mail.google.com';
  } catch {
    return false;
  }
}

export function standaloneCompose(url?: string): url is string {
  if (!url || !gmailPage(url)) return false;
  const page = new URL(url);
  return /^\/mail(?:\/|$)/.test(page.pathname) &&
    (page.searchParams.get('tf') === 'cm' || page.searchParams.get('view') === 'cm');
}

// Compose links can contain a recipient, subject and entire message.
export function displayUrl(url: string): string {
  return standaloneCompose(url) ? 'Gmail Compose' : url;
}

// Gmail may return a valid but empty document for several seconds before
// mounting the editor. Never reload it, since that can create another draft.
export async function waitForComposeEditor(
  url: string,
  read: () => Promise<AgentObservation>,
  sleep: (ms: number) => Promise<void>,
  active: () => boolean,
  now = Date.now
): Promise<AgentObservation> {
  const deadline = now() + 15000;
  const expected = new URL(url);
  const checkTab = () => {
    if (!active()) throw new Error('The active tab changed while Gmail Compose was loading.');
  };
  for (let attempt = 0; attempt < 16 && now() < deadline; attempt++) {
    checkTab();
    const page = await read();
    checkTab();
    if (!page.fallback && page.url && page.url !== 'about:blank') {
      if (!gmailPage(page.url)) throw new Error('Gmail redirected away from Compose. Check the active account and sign-in.');
      const actual = new URL(page.url);
      if (actual.pathname !== expected.pathname ||
          actual.searchParams.get('authuser') !== expected.searchParams.get('authuser')) {
        throw new Error('The Gmail account changed while Compose was loading.');
      }
      if (standaloneCompose(page.url) && !page.gmailBusy && hasGmailEditor(page) &&
          page.elements.some(el => el.gmailField === 'subject' && el.visible && el.enabled)) return page;
    }
    const remaining = deadline - now();
    if (remaining > 0) await sleep(Math.min(remaining, 250 * (attempt + 1), 1500));
  }
  throw new Error('Gmail Compose is still loading. Check the open tab and Drafts before retrying to avoid a duplicate.');
}

// WebView2 reports the document URL on load. Gmail can add #inbox or
// open a draft later without another load event. Keep accounts and query
// parameters distinct, including account selectors such as authuser.
export function sameGmailMailbox(a: string, b: string): boolean {
  if (!gmailPage(a) || !gmailPage(b)) return false;
  const first = new URL(a);
  const second = new URL(b);
  return first.pathname.replace(/\/$/, '') === second.pathname.replace(/\/$/, '') &&
    first.search === second.search;
}

export function sameGmailView(a: string, b: string): boolean {
  if (!sameGmailMailbox(a, b)) return false;
  const route = (url: string) => new URL(url).hash || '#inbox';
  return route(a) === route(b);
}

// Only a fresh webview read can verify a draft. This check merely allows
// reading it when the tab still shows the inbox it was opened from.
export function gmailTabMatches(cached: string, observed: string): boolean {
  if (sameGmailView(cached, observed) || savedNewDraft(cached, observed)) return true;
  if (!sameGmailMailbox(cached, observed)) return false;
  return ['', '#inbox'].includes(new URL(cached).hash) &&
    /^#inbox\?compose=[^&]+/.test(new URL(observed).hash);
}

// Gmail assigns a saved ID to a new draft without replacing the editor.
export function savedNewDraft(before: string, after: string): boolean {
  return sameGmailMailbox(before, after) && new URL(before).hash === '#inbox?compose=new' &&
    /^#inbox\?compose=[a-zA-Z0-9_-]+$/.test(new URL(after).hash);
}

export function sameGmailDraft(before: AgentObservation, after: AgentObservation): boolean {
  if (after.gmailBusy || after.gmailSent || after.fallback || !gmailPage(after.url)) return false;
  if (before.url !== after.url && !(before.draftRevision && savedNewDraft(before.url, after.url))) return false;
  const fields = (page: AgentObservation) => JSON.stringify([
    page.draftRecipients, page.draftRevision,
    page.elements.filter(el => el.gmailField).map(el => [el.gmailField, el.value])
  ]);
  return fields(before) === fields(after);
}

// Compose is a Gmail SPA dialog. Its URL and number of observed controls
// can remain identical while the editor mounts.
export function hasGmailEditor(page: AgentObservation): boolean {
  return gmailPage(page.url) && page.elements.some(el =>
    el.visible && el.enabled && (
      el.gmailField === 'body' ||
      [el.ariaLabel, el.name].some(label => /^message body$/i.test(label || '')) &&
        (el.role === 'textbox' || el.tag === 'textarea')
    )
  );
}

export function canOpenInboxCompose(page: AgentObservation): boolean {
  return !page.gmailBusy && !page.fallback && gmailPage(page.url) && new URL(page.url).hash === '#inbox' &&
    !hasGmailEditor(page) && !page.elements.some(el => el.gmailField);
}

// Use the current account and avoid reloading Gmail. Check the live page
// again in case Compose appeared while the observation was in transit.
export function openInboxComposeScript(url: string): string {
  return `(() => {
    if (location.origin !== 'https://mail.google.com' || location.hash !== '#inbox' ||
        location.href !== ${JSON.stringify(url)} || window.__ARIA_AGENT_USER_INPUT_BLOCKED__ !== true) return;
    const editors = document.querySelectorAll(
      '[name="subjectbox"],[g_editable="true"],[aria-label="Message Body"],[role="dialog"],[aria-modal="true"]'
    );
    if (Array.from(editors).some(el => el.getClientRects().length)) return;
    location.hash = 'inbox?compose=new';
  })();`;
}

export function draftFieldsReady(page: AgentObservation, recipient?: string): boolean {
  if (!hasGmailEditor(page) || page.gmailBusy || page.fallback) return false;
  const fields = page.elements.filter(el => el.visible && el.enabled && el.gmailField);
  const bodies = fields.filter(el => el.gmailField === 'body');
  const subjects = fields.filter(el => el.gmailField === 'subject');
  if (bodies.length !== 1 || subjects.length !== 1 || !bodies[0].value?.trim() || !subjects[0].value?.trim()) return false;
  if (!recipient) return true;
  const addresses = [...(page.draftRecipients ?? []), ...fields
    .filter(el => el.gmailField === 'recipient' && el.value?.trim())
    .map(el => el.value!)];
  // Gmail can expose both a bare address and a hidden "Name <address>"
  // value for the same chip. Never discard extra addresses in a list.
  const expected = recipient.trim().toLowerCase();
  return addresses.length > 0 && addresses.every(address => {
    const value = address.trim().toLowerCase();
    return value === expected || /^[^@<>]*<([^<>\s]+)>$/.exec(value)?.[1] === expected;
  });
}

// Gmail wraps its shortcut in invisible direction markers, e.g. Send (Ctrl-Enter).
export function isSendLabel(label: string): boolean {
  const plain = label.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return /^(?:\[Button\]\s*)?send(?:\s*\([^)]*\)|\s+now)?$/i.test(plain);
}

export function draftSendButton(page: AgentObservation, recipient: string): AgentElement | undefined {
  if (page.gmailSent || !page.draftRevision || !draftFieldsReady(page, recipient)) return;
  const buttons = page.elements.filter(el => el.visible && el.enabled && el.gmailSend === true &&
    (el.tag === 'button' || el.role === 'button') && isSendLabel(el.ariaLabel || el.name || el.text));
  return buttons.length === 1 ? buttons[0] : undefined;
}
