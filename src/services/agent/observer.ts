import { researchResultsScript } from './researchResults';

export interface ResearchResult {
  text: string;
  url: string;
}

export interface ElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AgentElement {
  gmailSend?: boolean;
  gmailField?: 'body' | 'subject' | 'recipient';
  id: string;
  tag: string;
  role: string;
  type?: string;
  name?: string;
  text: string;
  placeholder?: string;
  ariaLabel?: string;
  value?: string;
  href?: string;
  visible: boolean;
  enabled: boolean;
  checked?: boolean;
  rect?: ElementRect;
}

export interface AgentObservation {
  results?: ResearchResult[];
  fallback?: boolean;
  recovery?: boolean;
  gmailSent?: boolean;
  gmailBusy?: boolean;
  draftRecipients?: string[];
  draftRevision?: string;
  scrollY?: number;
  url: string;
  title: string;
  text: string;
  elements: AgentElement[];
}

const gmailStatusScript = `
    function gmailSent() {
      if (location.hostname !== 'mail.google.com') return false;
      return Array.from(document.querySelectorAll('[role="alert"],[role="status"]')).some(function(el) {
        return el.getClientRects().length && /^message sent\\b/i.test((el.innerText || '').trim());
      });
    }

    function gmailBusy() {
      if (location.hostname !== 'mail.google.com') return false;
      var nodes = document.querySelectorAll('.b8.UC .vh,[role="alert"],[role="status"]');
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        try {
          if (el.id && el.id.indexOf('aria-inpage-') === 0) continue;
          if (el.closest && el.closest('#aria-inpage-overlay-root,[id^="aria-inpage-"],tr.zA,[role="row"],[role="gridcell"],[data-thread-id]')) continue;
          if (el.getClientRects && !el.getClientRects().length) continue;
          var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
          if (r && (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 || r.top >= (window.innerHeight || 10000) || r.left >= (window.innerWidth || 10000))) continue;
          var hidden = false;
          var cur = el;
          while (cur && cur.nodeType === 1) {
            if ((cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') || (cur.hasAttribute && cur.hasAttribute('hidden'))) {
              hidden = true;
              break;
            }
            if (typeof window.getComputedStyle === 'function') {
              var s = window.getComputedStyle(cur);
              if (s && (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0')) {
                hidden = true;
                break;
              }
            }
            cur = cur.parentElement;
          }
          if (hidden) continue;
          var txt = (typeof el.innerText === 'string' ? el.innerText : (el.textContent || '')).trim().replace(/\\s+/g, ' ');
          if (/^(?:loading|still working)(?:\\s*(?:\\.\\.\\.|\\u2026))?(?:\\s+cancel)?$/i.test(txt)) return true;
        } catch(e) {}
      }
      return false;
    }

`;

const observationPrelude = `
  (function () {
    try {
      window.onbeforeunload = null;
      document.onbeforeunload = null;
      window.addEventListener('beforeunload', function(e) {
        e.stopImmediatePropagation();
        delete e.returnValue;
      }, true);
    } catch(e) {}

    ${gmailStatusScript}
    function sendIpc(payload) {
      try {
        try {
          window.onbeforeunload = null;
        } catch(eUnload) {}

        var rawStr = String(payload);
        var CHUNK_SIZE = 600;
        // Never split a surrogate pair across independently encoded URLs.
        var chunks = [];
        for (var start = 0; start < rawStr.length;) {
          var end = Math.min(start + CHUNK_SIZE, rawStr.length);
          var last = rawStr.charCodeAt(end - 1);
          if (end < rawStr.length && last >= 0xD800 && last <= 0xDBFF) end--;
          chunks.push(rawStr.slice(start, end));
          start = end;
        }
        var total = chunks.length;
        var msgId = 'msg_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now().toString(36);

        if (total === 1 && encodeURIComponent(rawStr).length < 1500) {
          console.log('[OBSERVE-IPC-SEND] messageId=' + msgId + ' payloadBytes=' + rawStr.length + ' transport=single');
          location.href = 'https://tauri-ipc-bridge/data?payload=' + encodeURIComponent(rawStr);
          return;
        }

        console.log('[OBSERVE-IPC-SEND] messageId=' + msgId + ' payloadBytes=' + rawStr.length + ' transport=chunked total=' + total);
        for (var i = 0; i < total; i++) {
          (function(idx) {
            setTimeout(function() {
              var slice = chunks[idx];
              var encoded = encodeURIComponent(slice);
              console.log('[OBSERVE-IPC-CHUNK-SEND] messageId=' + msgId + ' index=' + idx + ' total=' + total + ' encodedBytes=' + encoded.length);
              var chunkUrl = 'https://tauri-ipc-bridge/chunk?id=' + encodeURIComponent(msgId) +
                             '&index=' + idx +
                             '&total=' + total +
                             '&data=' + encoded;
              location.href = chunkUrl;
            }, idx * 25);
          })(i);
        }
      } catch(e) {}
    }

`;

// Direct opens only need the actual URL and enough text to recognize error pages.
export const navigationObservationScript = `${observationPrelude}
    function reportDestination() {
      var snapshot = {
        url: location.href,
        title: document.title.slice(0, 100),
        text: (document.body?.innerText || '').trimStart().slice(0, 250),
        elements: []
      };
      sendIpc('ARIA_AGENT_OBSERVATION:' + JSON.stringify(snapshot));
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', reportDestination, { once: true });
    } else {
      reportDestination();
    }
  })();
`;

// Retry independently of the original snapshot. Keep the transfer small and
// preserve existing action IDs so a delayed full read cannot retarget clicks.
const compactRead = `
    function isRecoveryVisible(el) {
      try {
        if (el.getClientRects && !el.getClientRects().length) return false;
        var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (r && (!r.width || !r.height)) return false;
        if (typeof window.getComputedStyle === 'function') {
          var s = window.getComputedStyle(el);
          if (s && (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0')) return false;
        }
        if (el.closest && el.closest('[aria-hidden="true"]')) return false;
      } catch(e) {}
      return true;
    }

    function isRecoveryExcluded(el) {
      try {
        if (el.id && el.id.indexOf('aria-inpage-') === 0) return true;
        if (el.closest && el.closest('#aria-inpage-overlay-root,[id^="aria-inpage-"]')) return true;
        var tag = el.tagName ? el.tagName.toLowerCase() : '';
        var t = (typeof el.type === 'string' ? el.type : (el.getAttribute && el.getAttribute('type')) || '').toLowerCase();
        if (tag === 'input' && t === 'password') return true;
      } catch(e) {}
      return false;
    }

    var controls = [];
    var selector = 'input,textarea,select,button,a[href],[role="button"],[role="textbox"],[role="combobox"],[role="searchbox"],[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]';
    var nodes = document.querySelectorAll(selector);
    var gmail = location.hostname === 'mail.google.com';
    var composeFields = new Map();
    var dialogFields = [];
    var dialogOthers = [];
    var pageFields = [];
    var pageOthers = [];
    var viewportLinks = [];
    var videos = [];
    var yt = /^(www\\.|m\\.)?youtube\\.com$/.test(location.hostname);

    for (var n = 0; n < nodes.length; n++) {
      var cand = nodes[n];
      if (isRecoveryExcluded(cand) || !isRecoveryVisible(cand)) continue;
      var cTag = cand.tagName ? cand.tagName.toLowerCase() : '';
      var cRole = (cand.getAttribute && cand.getAttribute('role')) || '';
      var isField = cTag === 'input' || cTag === 'textarea' || cTag === 'select' ||
        cRole === 'textbox' || cRole === 'combobox' || cRole === 'searchbox' ||
        !!cand.isContentEditable ||
        (cand.hasAttribute && cand.hasAttribute('contenteditable') && cand.getAttribute('contenteditable') !== 'false');
      if (yt && cTag === 'a' && cand.href?.includes('/watch?v=') &&
          (cand.innerText?.trim() || cand.getAttribute('aria-label'))) {
        videos.push(cand);
        continue;
      }
      if (gmail && isField) {
        var label = cand.getAttribute('aria-label') || '';
        var field = cand.name === 'subjectbox' ? 'subject' :
          cand.isContentEditable && (cand.getAttribute('g_editable') === 'true' || /^message body$/i.test(label)) ? 'body' :
          cand.name === 'to' || /^to recipients$/i.test(label) ? 'recipient' : null;
        if (field) {
          composeFields.set(cand, field);
          continue;
        }
      }
      var inDialog = false;
      try { inDialog = !!(cand.closest && cand.closest('[role="dialog"],[aria-modal="true"],dialog')); } catch(eDlg) {}
      if (inDialog) {
        if (isField) dialogFields.push(cand);
        else dialogOthers.push(cand);
      } else {
        if (isField) pageFields.push(cand);
        else if (!gmail && window.scrollY > 0 && cand.getBoundingClientRect) {
          var box = cand.getBoundingClientRect();
          if (box.bottom > 0 && box.top < window.innerHeight) viewportLinks.push(cand);
          else pageOthers.push(cand);
        } else pageOthers.push(cand);
      }
    }

    // A minimized second window and dozens of inbox buttons may coexist
    // with the visible draft. Only bind Send to the one visible editor.
    var draftRecipients = [];
    var sendButtons = [];
    var draftRevision;
    if (gmail) {
      var fields = Array.from(composeFields.keys());
      var bodies = fields.filter(function(el) { return composeFields.get(el) === 'body'; });
      var subjects = fields.filter(function(el) { return composeFields.get(el) === 'subject'; });
      var dialog = bodies.length === 1 && bodies[0].closest?.('[role="dialog"]');
      if (!dialog && bodies.length === 1 && /[?&](?:tf|view)=cm(?:&|$)/.test(location.search || '')) {
        dialog = document;
      }
      if (dialog && dialog.querySelectorAll && subjects.length === 1 && dialog.contains?.(subjects[0])) {
        for (var chip of dialog.querySelectorAll('[email], [data-hovercard-id], [data-email], input[name="to"], input[name="cc"], input[name="bcc"], input[aria-label="To recipients"]')) {
          if (bodies[0].contains?.(chip)) continue;
          var address = chip.getAttribute('email') || chip.getAttribute('data-hovercard-id') || chip.getAttribute('data-email') || chip.value;
          if (address && address.includes('@')) draftRecipients.push(address.trim().toLowerCase());
        }
        draftRecipients = Array.from(new Set(draftRecipients)).sort();
        for (var button of dialog.querySelectorAll('button,[role="button"]')) {
          if (bodies[0].contains?.(button) || isRecoveryExcluded(button) || !isRecoveryVisible(button)) continue;
          var title = button.getAttribute('aria-label') || button.innerText || button.textContent || '';
          if (/^send\\b/i.test(title.trim())) sendButtons.push(button);
        }
        // Detect changes beyond the compact preview without copying the
        // entire draft to the planner. Revision tokens stay in this document.
        var body = bodies[0];
        var content = JSON.stringify([subjects[0].value, body.innerText || body.textContent]);
        var revisions = window.__ariaDraftRevisions || (window.__ariaDraftRevisions = new WeakMap());
        var prior = revisions.get(body);
        if (!prior || prior.content !== content) {
          prior = { content: content, id: Math.random().toString(36).slice(2) };
          revisions.set(body, prior);
        }
        draftRevision = prior.id;
      }
    }
    var ordered = Array.from(new Set(Array.from(composeFields.keys()).concat(sendButtons, dialogFields, dialogOthers, pageFields, videos, viewportLinks, pageOthers)));
    for (var i = 0; i < ordered.length && controls.length < 32; i++) {
      var el = ordered[i];
      var id = el.getAttribute && el.getAttribute('aria-agent-id');
      if (!id) {
        window.__ariaRecoveryId = (window.__ariaRecoveryId || 0) + 1;
        id = 'recovery-' + window.__ariaRecoveryId;
        if (el.setAttribute) el.setAttribute('aria-agent-id', id);
      }
      var tag = el.tagName.toLowerCase();
      var roleAttr = el.getAttribute ? el.getAttribute('role') : null;
      var role = videos.includes(el) ? 'video_link' : roleAttr || (el.isContentEditable ? 'textbox' : tag);
      var inputType = typeof el.type === 'string' ? el.type.toLowerCase() : '';
      var ariaLabel = (el.getAttribute && el.getAttribute('aria-label')) || undefined;
      if (ariaLabel) ariaLabel = ariaLabel.trim().replace(/\\s+/g, ' ').slice(0, 90);
      var placeholder = (el.getAttribute && el.getAttribute('placeholder')) || el.placeholder || undefined;
      if (placeholder) placeholder = String(placeholder).trim().replace(/\\s+/g, ' ').slice(0, 90);
      var text = (el.innerText || el.textContent || ariaLabel || placeholder || '').trim().replace(/\\s+/g, ' ').slice(0, 90);
      var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      var rect = (r && r.width > 0 && r.height > 0) ? {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height)
      } : undefined;
      controls.push({
        gmailSend: sendButtons.includes(el) || undefined,
        gmailField: composeFields.get(el),
        id: id,
        tag: tag,
        role: role,
        type: inputType || undefined,
        text: text,
        placeholder: placeholder,
        ariaLabel: ariaLabel,
        name: ariaLabel || placeholder || (composeFields.get(el) === 'body' ? 'Message Body' : el.name) || undefined,
        value: typeof el.value === 'string' ? el.value.slice(0, 100) :
          el.isContentEditable ? (el.innerText || el.textContent || '').trim().slice(0, 100) : undefined,
        href: typeof el.href === 'string' && el.href.length <= 500 ? el.href : undefined,
        visible: true,
        enabled: !el.disabled && (!el.getAttribute || el.getAttribute('aria-disabled') !== 'true'),
        rect: rect
      });
    }
    var snapshot = {
      draftRecipients: draftRecipients,
      draftRevision: draftRevision,
      recovery: true, gmailSent: gmailSent(), gmailBusy: gmailBusy(),
      url: location.href, title: document.title,
      text: (document.body?.innerText || '').trim().slice(0, 3500),
      elements: controls, scrollY: window.scrollY
    };
`;

// WebView2 returns the object directly. Reading a loading inbox must not
// change location.href or register additional unload handlers.
export const gmailObservationScript = `(function () {
  ${gmailStatusScript}
  ${compactRead}
  return snapshot;
})();`;

export const researchObservationScript = `(function () {
  ${gmailStatusScript}
  ${researchResultsScript}
  ${compactRead}
  try { snapshot.results = readResearchResults(); } catch { snapshot.results = []; }
  return snapshot;
})();`;

export const recoveryObservationScript = `${observationPrelude}
    ${compactRead}
    sendIpc('ARIA_AGENT_OBSERVATION:' + JSON.stringify(snapshot));
  })();
`;

/** Full DOM snapshot with aria-agent-id attributes for planning and execution. */
export const observationScript = `${observationPrelude}
    function getAllDocs() {
      var docs = [{ doc: document, offsetX: 0, offsetY: 0 }];
      try {
        var iframes = document.querySelectorAll('iframe, frame');
        for (var f = 0; f < iframes.length; f++) {
          try {
            var iframe = iframes[f];
            var fRect = iframe.getBoundingClientRect();
            var fDoc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
            if (fDoc && !docs.some(function(d) { return d.doc === fDoc; })) {
              docs.push({
                doc: fDoc,
                offsetX: Math.round(fRect.left),
                offsetY: Math.round(fRect.top)
              });
            }
          } catch(e) {}
        }
      } catch(e) {}
      return docs;
    }

    function extractSnapshot() {
      var elements = [];
      try {
        var allDocs = getAllDocs();
        for (var d0 = 0; d0 < allDocs.length; d0++) {
          try {
            allDocs[d0].doc.querySelectorAll('[aria-agent-id]').forEach(function (el) { el.removeAttribute('aria-agent-id'); });
          } catch(e) {}
        }

        var isYouTube = location.hostname.includes('youtube.com');

        // Extract video links first with high priority
        var videoLinks = [];
        if (isYouTube) {
          try {
            var vNodes = document.querySelectorAll('a[href*="/watch?v="], a[href*="watch?v="], a#video-title, ytd-video-renderer a, yt-lockup-view-model a');
            for (var v = 0; v < vNodes.length; v++) {
              var vEl = vNodes[v];
              var vHref = vEl.href || vEl.getAttribute('href') || '';
              if (!vHref || !vHref.includes('watch?v=')) continue;
              var vRect = vEl.getBoundingClientRect();
              if (vRect.width > 0 && vRect.height > 0) {
                var vAria = vEl.getAttribute('aria-label') || '';
                var vTitle = vEl.getAttribute('title') || vEl.innerText || vEl.textContent || '';
                var vName = (vAria || vTitle).trim().replace(/\\s+/g, ' ').slice(0, 100);
                if (vName && !videoLinks.some(function(item) { return item.href === vHref; })) {
                  videoLinks.push({
                    el: vEl,
                    name: '[Video] ' + vName,
                    href: vHref.startsWith('/') ? location.origin + vHref : vHref,
                    rect: vRect
                  });
                }
              }
            }
          } catch(eYt) {}
        }

        var selector = 'button,a,input,textarea,select,option,label,[role="button"],[role="link"],[role="textbox"],[role="searchbox"],[role="combobox"],[role="checkbox"],[role="radio"],[role="option"],[role="menuitem"],[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]';
        var assignedMap = new Set();

        // 1. Insert prioritized video links first (if on YouTube)
        for (var vl = 0; vl < videoLinks.length && elements.length < 30; vl++) {
          var vItem = videoLinks[vl];
          var vId = 'e' + (elements.length + 1);
          vItem.el.setAttribute('aria-agent-id', vId);
          assignedMap.add(vItem.el);
          elements.push({
            id: vId,
            tag: 'a',
            role: 'video_link',
            name: vItem.name,
            text: vItem.name,
            href: vItem.href,
            visible: true,
            enabled: true,
            rect: {
              x: Math.round(vItem.rect.left),
              y: Math.round(vItem.rect.top),
              width: Math.round(vItem.rect.width),
              height: Math.round(vItem.rect.height)
            }
          });
        }

        // 2. Insert other interactive elements across all documents / iframes, prioritizing dialog fields
        var dialogFields = [];
        var dialogOthers = [];
        var pageNodes = [];
        for (var d = 0; d < allDocs.length; d++) {
          var curDocInfo = allDocs[d];
          var domNodes = [];
          try {
            domNodes = curDocInfo.doc.querySelectorAll(selector);
          } catch(eNodes) {
            continue;
          }
          for (var n = 0; n < domNodes.length; n++) {
            var nodeEl = domNodes[n];
            if (assignedMap.has(nodeEl)) continue;
            var inDlg = false;
            try { inDlg = !!(nodeEl.closest && nodeEl.closest('[role="dialog"],[aria-modal="true"],dialog')); } catch(eDlg) {}
            if (inDlg) {
              var nTag = nodeEl.tagName ? nodeEl.tagName.toLowerCase() : '';
              var nRole = (nodeEl.getAttribute && nodeEl.getAttribute('role')) || '';
              var isDlgField = nTag === 'input' || nTag === 'textarea' || nTag === 'select' ||
                nRole === 'textbox' || nRole === 'combobox' || nRole === 'searchbox' || !!nodeEl.isContentEditable;
              if (isDlgField) {
                dialogFields.push({ docInfo: curDocInfo, el: nodeEl });
              } else {
                dialogOthers.push({ docInfo: curDocInfo, el: nodeEl });
              }
            } else {
              pageNodes.push({ docInfo: curDocInfo, el: nodeEl });
            }
          }
        }

        var prioritizedNodes = dialogFields.concat(dialogOthers, pageNodes);
        for (var i = 0; i < prioritizedNodes.length; i++) {
          if (elements.length >= 200) break;
          var curDocInfo = prioritizedNodes[i].docInfo;
          var el = prioritizedNodes[i].el;
          if (assignedMap.has(el)) continue;

            var rect = el.getBoundingClientRect();
            var win = curDocInfo.doc.defaultView || window;
            var style = null;
            try { style = win.getComputedStyle(el); } catch(eStyle) {}

            // Filter out hidden or zero-dimension elements
            if (!rect.width || !rect.height) continue;
            if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) continue;

            var tag = el.tagName.toLowerCase();
            var inputType = typeof el.type === 'string' ? el.type.toLowerCase() : '';
            var role = el.getAttribute('role') || tag;
            var isChecked = !!(el.checked || el.getAttribute('aria-checked') === 'true');

            // Find rich label text especially for radio buttons, checkboxes, and inputs
            var labelText = '';
            if (el.id) {
              try {
                var lbl = curDocInfo.doc.querySelector('label[for="' + CSS.escape(el.id) + '"]');
                if (lbl) labelText = (lbl.innerText || lbl.textContent || '').trim();
              } catch(e) {}
            }
            if (!labelText) {
              var parentLabel = el.closest ? el.closest('label') : null;
              if (parentLabel) {
                labelText = (parentLabel.innerText || parentLabel.textContent || '').trim();
              }
            }
            if (!labelText && (inputType === 'radio' || inputType === 'checkbox' || role === 'radio' || role === 'checkbox')) {
              if (el.nextElementSibling && (el.nextElementSibling.tagName === 'SPAN' || el.nextElementSibling.tagName === 'LABEL' || el.nextElementSibling.tagName === 'DIV')) {
                labelText = (el.nextElementSibling.innerText || el.nextElementSibling.textContent || '').trim();
              } else if (el.parentElement) {
                labelText = (el.parentElement.innerText || el.parentElement.textContent || '').trim();
              }
            }

            var ariaLabel = el.getAttribute('aria-label') || undefined;
            var rawName = labelText || ariaLabel || el.getAttribute('name') || el.title || el.placeholder || el.innerText || el.textContent || '';
            var nameText = String(rawName).trim().replace(/\\s+/g, ' ').slice(0, 120);
            var textContent = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 120);
            var val = inputType === 'password' ? undefined : typeof el.value === 'string' ? el.value : (el.isContentEditable ? el.textContent || '' : undefined);
            var href = typeof el.href === 'string' ? el.href : el.getAttribute('href') || undefined;
            if (href && href.startsWith('/')) href = location.origin + href;

            // Format specialized descriptions for MCQs, radio buttons, checkboxes, dropdowns
            if (inputType === 'radio' || role === 'radio') {
              role = 'radio';
              nameText = (isChecked ? '[Checked Radio] ' : '[Radio] ') + (nameText || val || 'Option');
            } else if (inputType === 'checkbox' || role === 'checkbox') {
              role = 'checkbox';
              nameText = (isChecked ? '[Checked Checkbox] ' : '[Checkbox] ') + (nameText || val || 'Option');
            } else if (tag === 'select') {
              role = 'select';
              var optTexts = [];
              for (var o = 0; o < el.options.length && o < 10; o++) {
                optTexts.push(el.options[o].value + ': ' + el.options[o].text.trim());
              }
              if (optTexts.length > 0) {
                nameText = (nameText ? nameText + ' ' : '') + '[Options: ' + optTexts.join(' | ') + ']';
              }
            } else if (tag === 'button' || role === 'button' || inputType === 'submit' || inputType === 'button') {
              role = 'button';
              if (!nameText.startsWith('[')) {
                nameText = '[Button] ' + nameText;
              }
            }

            if (href && (href.includes('/watch?v=') || href.includes('youtube.com/watch'))) {
              role = 'video_link';
              if (!nameText.toLowerCase().includes('video')) {
                nameText = '[Video] ' + nameText;
              }
            }

            var id = 'e' + (elements.length + 1);
            el.setAttribute('aria-agent-id', id);
            assignedMap.add(el);

            elements.push({
              id: id,
              tag: tag,
              role: role,
              type: inputType || undefined,
              name: nameText || undefined,
              text: textContent,
              placeholder: el.placeholder || undefined,
              ariaLabel: ariaLabel,
              value: val !== undefined ? val.slice(0, 100) : undefined,
              href: href ? href.slice(0, 150) : undefined,
              visible: true,
              enabled: !el.disabled && el.getAttribute('aria-disabled') !== 'true',
              checked: isChecked,
              rect: {
                x: Math.round(rect.left + curDocInfo.offsetX),
                y: Math.round(rect.top + curDocInfo.offsetY),
                width: Math.round(rect.width),
                height: Math.round(rect.height)
              }
            });
        }

        var pageBodyText = '';
        try {
          pageBodyText = (document.body && (document.body.innerText || document.body.textContent) || '').trim();
          if (pageBodyText.length < 200 && allDocs.length > 1) {
            for (var td = 1; td < allDocs.length; td++) {
              var fText = (allDocs[td].doc.body && (allDocs[td].doc.body.innerText || allDocs[td].doc.body.textContent) || '').trim();
              if (fText) pageBodyText += '\\n' + fText;
            }
          }
        } catch(eText) {}

        var snapshot = {
          url: location.href,
          scrollY: window.scrollY,
          title: document.title || 'Untitled',
          gmailSent: gmailSent(),
          gmailBusy: gmailBusy(),
          text: pageBodyText.slice(0, 4000),
          elements: elements
        };

        try { window.__ARIA_AGENT_OBSERVATION__ = snapshot; } catch(eCache) {}

        console.log('[OBSERVE-DOM-EXTRACTED] elementCount=' + elements.length);
        var serialized = 'ARIA_AGENT_OBSERVATION:' + JSON.stringify(snapshot);
        console.log('[OBSERVE-SERIALIZED] bytes=' + serialized.length);
        sendIpc(serialized);
      } catch (error) {
        console.warn('[OBSERVE-ERROR-FALLBACK]', error);
        try {
          var fallbackSnapshot = {
            url: location.href || '',
            title: document.title || 'Untitled',
            text: (document.body && (document.body.innerText || document.body.textContent) || '').trim().slice(0, 4000),
            elements: (typeof elements !== 'undefined' && Array.isArray(elements) && elements.length > 0) ? elements : []
          };
          try { window.__ARIA_AGENT_OBSERVATION__ = fallbackSnapshot; } catch(e) {}
          sendIpc('ARIA_AGENT_OBSERVATION:' + JSON.stringify(fallbackSnapshot));
        } catch(fallbackErr) {
          sendIpc('ARIA_AGENT_OBSERVATION_ERROR:' + String(error));
        }
      }
    }

    var isYouTubeResults = location.hostname.includes('youtube.com') && location.href.includes('results');
    if (isYouTubeResults && document.querySelectorAll('a[href*="/watch?v="], a#video-title').length === 0) {
      var attempts = 0;
      var checkInterval = setInterval(function() {
        attempts++;
        if (document.querySelectorAll('a[href*="/watch?v="], a#video-title').length > 0 || attempts >= 8) {
          clearInterval(checkInterval);
          extractSnapshot();
        }
      }, 150);
    } else if (document.readyState === 'loading') {
      var fired = false;
      var onReady = function() {
        if (!fired) {
          fired = true;
          extractSnapshot();
        }
      };
      document.addEventListener('DOMContentLoaded', onReady, { once: true });
      window.addEventListener('load', onReady, { once: true });
      setTimeout(onReady, 1000);
    } else {
      extractSnapshot();
    }
  })();
`;

/** Creates a safe minimal observation fallback object when DOM reading fails */
export function createMinimalObservation(
  url?: string,
  title?: string,
  note?: string
): AgentObservation {
  return {
    fallback: true,
    url: url || '',
    title: title || 'Untitled',
    text: note || 'Page observation fallback: page may still be loading or navigating.',
    elements: []
  };
}
