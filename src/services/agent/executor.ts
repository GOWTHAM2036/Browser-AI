import { AgentAction } from './actions';
import { ElementRect } from './observer';

export interface ActionResult {
  success: boolean;
  action: AgentAction['action'];
  element_id?: string;
  error?: string;
  stale?: boolean;
}

export function buildExecutionScript(
  action: AgentAction | any,
  targetRect?: ElementRect,
  expectedClickUrl?: string
): string {
  const payload = JSON.stringify(action);
  const rectPayload = JSON.stringify(targetRect || null);
  return `
(function() {
  try {
    var rawAction = ${payload};
    var targetRect = ${rectPayload};
    var expectedClickUrl = ${JSON.stringify(expectedClickUrl || null)};

    var actionType = rawAction.type || rawAction.action;
    var elementId = rawAction.elementId || rawAction.element_id;
    var textToType = rawAction.text || '';
    var key = rawAction.key || 'Enter';
    var value = rawAction.value || '';
    var direction = rawAction.direction || 'down';
    var amount = rawAction.amount || 500;

    console.log('[ARIA_EXEC] START action=' + actionType + ' elementId=' + elementId);
    window.__ARIA_AGENT_DISPATCHING__ = true;

    // --- Inject In-Page CSS Animation Styles if needed ---
    if (!document.getElementById('aria-inpage-styles')) {
      var styleHost = document.head || document.documentElement;
      if (styleHost) {
        var styleEl = document.createElement('style');
        styleEl.id = 'aria-inpage-styles';
        styleEl.textContent = \`
          @keyframes ariaCursorPulse {
            0% { transform: scale(1); box-shadow: 0 0 8px #22d3ee; }
            50% { transform: scale(1.3); box-shadow: 0 0 16px #38bdf8, 0 0 24px #818cf8; }
            100% { transform: scale(1); box-shadow: 0 0 8px #22d3ee; }
          }
          @keyframes ariaRippleWave {
            0% { transform: scale(0.2); opacity: 1; }
            100% { transform: scale(2.2); opacity: 0; }
          }
          @keyframes ariaGlowOutline {
            0%, 100% { box-shadow: 0 0 12px rgba(168,85,247,0.7), inset 0 0 6px rgba(168,85,247,0.3); }
            50% { box-shadow: 0 0 20px rgba(168,85,247,0.95), inset 0 0 12px rgba(168,85,247,0.5); }
          }
          @keyframes ariaBlink {
            0%, 100% { opacity: 1; }
            50% { opacity: 0; }
          }
        \`;
        styleHost.appendChild(styleEl);
      }
    }

    // --- Shared Safe Chunked IPC Transport ---
    var sendIpc = function(payload) {
      try {
        var rawStr = String(payload);
        var CHUNK_SIZE = 1000;
        var total = Math.ceil(rawStr.length / CHUNK_SIZE) || 1;
        var msgId = 'msg_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now().toString(36);

        if (total === 1 && rawStr.length < 1500) {
          location.href = 'https://tauri-ipc-bridge/data?payload=' + encodeURIComponent(rawStr);
          return;
        }

        for (var i = 0; i < total; i++) {
          (function(idx) {
            setTimeout(function() {
              var slice = rawStr.substring(idx * CHUNK_SIZE, (idx + 1) * CHUNK_SIZE);
              var chunkUrl = 'https://tauri-ipc-bridge/chunk?id=' + encodeURIComponent(msgId) +
                             '&index=' + idx +
                             '&total=' + total +
                             '&data=' + encodeURIComponent(slice);
              location.href = chunkUrl;
            }, idx * 25);
          })(i);
        }
      } catch(e) {}
    };

    // --- IPC result reporter ---
    var result = function(data) {
      window.__ARIA_AGENT_DISPATCHING__ = false;
      try { window.__ARIA_AGENT_RESULT__ = data; } catch(e) {}
      var payloadStr = JSON.stringify(data);
      console.log('[ARIA_EXEC] RESULT_READY payload=' + payloadStr);
      sendIpc('ARIA_AGENT_RESULT:' + payloadStr);
    };

    // --- Helper to collect all frame documents ---
    function getAllDocs() {
      var docs = [document];
      try {
        var iframes = document.querySelectorAll('iframe, frame');
        for (var f = 0; f < iframes.length; f++) {
          try {
            var fDoc = iframes[f].contentDocument || (iframes[f].contentWindow && iframes[f].contentWindow.document);
            if (fDoc && docs.indexOf(fDoc) === -1) docs.push(fDoc);
          } catch(e) {}
        }
      } catch(e) {}
      return docs;
    }

    var allDocs = getAllDocs();

    // 1. Resolve Target Element across main document and iframes
    var el = null;
    if (elementId) {
      for (var d1 = 0; d1 < allDocs.length && !el; d1++) {
        try {
          el = allDocs[d1].querySelector('[aria-agent-id="' + elementId + '"]');
        } catch(e) {}
      }
    }

    // Fallback 1: Geometric Center Point Query with iframe penetration
    if (!expectedClickUrl && !el && targetRect && typeof targetRect.x === 'number' && typeof targetRect.y === 'number') {
      var cx = Math.round(targetRect.x + (targetRect.width || 0) / 2);
      var cy = Math.round(targetRect.y + (targetRect.height || 0) / 2);
      if (cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight) {
        el = document.elementFromPoint(cx, cy);
        if (el && (el.tagName === 'IFRAME' || el.tagName === 'FRAME')) {
          try {
            var innerDoc = el.contentDocument || (el.contentWindow && el.contentWindow.document);
            if (innerDoc) {
              var iframeRect = el.getBoundingClientRect();
              var innerEl = innerDoc.elementFromPoint(cx - iframeRect.left, cy - iframeRect.top);
              if (innerEl) el = innerEl;
            }
          } catch(eFrame) {}
        }
      }
    }

    // Fallback 2: Candidate search by element_id attribute across all documents
    if (!el && elementId) {
      for (var d2 = 0; d2 < allDocs.length && !el; d2++) {
        try {
          var candidates = allDocs[d2].querySelectorAll('button, a, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [role="searchbox"]');
          for (var i = 0; i < candidates.length; i++) {
            if (candidates[i].getAttribute('aria-agent-id') === elementId) {
              el = candidates[i];
              break;
            }
          }
        } catch(eCand) {}
      }
    }

    if (!el && ['click', 'type', 'type_and_submit', 'press', 'select'].includes(actionType)) {
      result({
        success: false,
        action: actionType,
        element_id: elementId,
        stale: true,
        error: 'Element not found in DOM or at coordinates (stale reference): id=' + elementId
      });
      return;
    }

    // Check if element was detached from document (user interaction or re-render)
    if (el && !el.isConnected) {
      result({
        success: false,
        action: actionType,
        element_id: elementId,
        stale: true,
        error: 'Element was disconnected from the DOM (stale reference): id=' + elementId
      });
      return;
    }

    if (el && (el.disabled || el.getAttribute('aria-disabled') === 'true')) {
      throw new Error('Element ' + elementId + ' is disabled');
    }

    function visionTargetChanged() {
      return elementId && elementId.startsWith('vision-') &&
        (!el || !el.__ariaVisionTargetValid || !el.__ariaVisionTargetValid());
    }
    if (visionTargetChanged()) {
      result({ success: false, stale: true, action: actionType, error: 'Vision target changed after approval' });
      return;
    }

    // Ensure element is visible in viewport
    if (el) {
      try { el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); } catch(e) {}
    }

    // Calculate frame offset so visual overlays align when target is inside an iframe
    function getFrameOffset(targetEl) {
      var offsetX = 0;
      var offsetY = 0;
      try {
        var doc = targetEl && targetEl.ownerDocument;
        var win = doc && doc.defaultView;
        while (win && win !== window) {
          var frameEl = win.frameElement;
          if (!frameEl) break;
          var fRect = frameEl.getBoundingClientRect();
          offsetX += fRect.left;
          offsetY += fRect.top;
          win = frameEl.ownerDocument && frameEl.ownerDocument.defaultView;
        }
      } catch(e) {}
      return { x: offsetX, y: offsetY };
    }

    // Calculate center coordinates (local to target document + top-level overlay coordinates)
    var rect = el ? el.getBoundingClientRect() : null;
    var frameOffset = el ? getFrameOffset(el) : { x: 0, y: 0 };
    var overlayRect = rect ? {
      left: rect.left + frameOffset.x,
      top: rect.top + frameOffset.y,
      width: rect.width,
      height: rect.height
    } : null;
    var clientX = rect ? Math.round(rect.left + rect.width / 2) : (targetRect ? Math.round(targetRect.x + targetRect.width / 2) : Math.round(window.innerWidth / 2));
    var clientY = rect ? Math.round(rect.top + rect.height / 2) : (targetRect ? Math.round(targetRect.y + targetRect.height / 2) : Math.round(window.innerHeight / 3));
    var overlayX = overlayRect ? Math.round(overlayRect.left + overlayRect.width / 2) : clientX;
    var overlayY = overlayRect ? Math.round(overlayRect.top + overlayRect.height / 2) : clientY;

    // Retrieve previous cursor coordinates for smooth gliding
    var prevPos = window.__ARIA_AGENT_CURSOR_POS__ || { x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) };
    window.__ARIA_AGENT_CURSOR_POS__ = { x: overlayX, y: overlayY };

    // --- IN-PAGE LIVE AGENT VISUAL OVERLAY ENGINE (NON-BLOCKING, TRUSTED-TYPES SAFE) ---
    var renderInPageCursor = function(badgeText, actionIcon) {
      try {
        var overlayHost = document.body || document.documentElement;
        if (!overlayHost) return;

        var cursorEl = document.getElementById('aria-inpage-agent-cursor');
        if (!cursorEl) {
          cursorEl = document.createElement('div');
          cursorEl.id = 'aria-inpage-agent-cursor';
          cursorEl.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none;transform:translate(' + prevPos.x + 'px, ' + prevPos.y + 'px);transition:transform 0.28s cubic-bezier(0.2, 0.9, 0.3, 1);will-change:transform;';

          var wrapper = document.createElement('div');
          wrapper.style.cssText = 'position:relative;display:flex;align-items:flex-start;';

          var svgNS = 'http://www.w3.org/2000/svg';
          var svg = document.createElementNS(svgNS, 'svg');
          svg.setAttribute('width', '24');
          svg.setAttribute('height', '24');
          svg.setAttribute('viewBox', '0 0 24 24');
          svg.setAttribute('fill', 'none');
          svg.style.cssText = 'filter:drop-shadow(0 3px 8px rgba(0,0,0,0.85));';

          var defs = document.createElementNS(svgNS, 'defs');
          var grad = document.createElementNS(svgNS, 'linearGradient');
          grad.setAttribute('id', 'aria-cursor-grad');
          grad.setAttribute('x1', '3');
          grad.setAttribute('y1', '3');
          grad.setAttribute('x2', '21');
          grad.setAttribute('y2', '21');
          grad.setAttribute('gradientUnits', 'userSpaceOnUse');

          var stop1 = document.createElementNS(svgNS, 'stop');
          stop1.setAttribute('stop-color', '#8b5cf6');
          var stop2 = document.createElementNS(svgNS, 'stop');
          stop2.setAttribute('offset', '1');
          stop2.setAttribute('stop-color', '#06b6d4');
          grad.appendChild(stop1);
          grad.appendChild(stop2);
          defs.appendChild(grad);

          var path = document.createElementNS(svgNS, 'path');
          path.setAttribute('d', 'M3 3L10.07 20.97L13.58 13.58L20.97 10.07L3 3Z');
          path.setAttribute('fill', 'url(#aria-cursor-grad)');
          path.setAttribute('stroke', '#ffffff');
          path.setAttribute('stroke-width', '1.5');
          path.setAttribute('stroke-linejoin', 'round');

          svg.appendChild(path);
          svg.appendChild(defs);

          var tipNode = document.createElement('div');
          tipNode.style.cssText = 'position:absolute;top:-2px;left:-2px;width:7px;height:7px;border-radius:50%;background:#22d3ee;box-shadow:0 0 10px #22d3ee;animation:ariaCursorPulse 1.2s infinite ease-in-out;';

          var badge = document.createElement('div');
          badge.id = 'aria-cursor-badge';
          badge.style.cssText = 'margin-left:14px;margin-top:2px;background:rgba(15,23,42,0.94);color:#f8fafc;border:1.5px solid rgba(168,85,247,0.8);border-radius:8px;padding:4px 10px;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;font-size:11px;font-weight:600;white-space:nowrap;box-shadow:0 6px 20px rgba(0,0,0,0.7),0 0 12px rgba(168,85,247,0.4);backdrop-filter:blur(8px);display:flex;align-items:center;gap:6px;transition:all 0.2s ease;';

          var iconSpan = document.createElement('span');
          iconSpan.id = 'aria-badge-icon';
          iconSpan.style.cssText = 'font-size:12px;';
          iconSpan.textContent = actionIcon || '⚡';

          var textSpan = document.createElement('span');
          textSpan.id = 'aria-badge-text';
          textSpan.textContent = badgeText || 'ARIA Agent';

          badge.appendChild(iconSpan);
          badge.appendChild(textSpan);

          wrapper.appendChild(svg);
          wrapper.appendChild(tipNode);
          wrapper.appendChild(badge);
          cursorEl.appendChild(wrapper);
          overlayHost.appendChild(cursorEl);
        } else {
          var badgeEl = document.getElementById('aria-badge-text');
          var iconEl = document.getElementById('aria-badge-icon');
          if (badgeEl) badgeEl.textContent = badgeText || 'ARIA Agent';
          if (iconEl) iconEl.textContent = actionIcon || '⚡';
        }

        // Animate cursor to target position asynchronously
        var moveCursor = function() {
          if (cursorEl) {
            cursorEl.style.transform = 'translate(' + (overlayX - 2) + 'px, ' + (overlayY - 2) + 'px)';
          }
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(moveCursor);
        } else {
          setTimeout(moveCursor, 0);
        }

        // Target Element Highlight Box
        if (el && overlayRect) {
          var hl = document.getElementById('aria-inpage-highlight');
          if (!hl) {
            hl = document.createElement('div');
            hl.id = 'aria-inpage-highlight';
            hl.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #a855f7;border-radius:6px;animation:ariaGlowOutline 1.5s infinite ease-in-out;transition:all 0.2s ease-out;';
            overlayHost.appendChild(hl);
          }
          hl.style.left = Math.max(0, overlayRect.left - 3) + 'px';
          hl.style.top = Math.max(0, overlayRect.top - 3) + 'px';
          hl.style.width = (overlayRect.width + 6) + 'px';
          hl.style.height = (overlayRect.height + 6) + 'px';
          hl.style.opacity = '1';
        }
      } catch(err) {}
    };

    // Helper: Trigger Click Ripple
    var triggerClickRipple = function(x, y) {
      try {
        var overlayHost = document.body || document.documentElement;
        if (!overlayHost) return;
        var ripple = document.createElement('div');
        ripple.style.cssText = 'position:fixed;left:' + (x - 20) + 'px;top:' + (y - 20) + 'px;width:40px;height:40px;border-radius:50%;background:rgba(168,85,247,0.5);border:2px solid #c084fc;box-shadow:0 0 16px #a855f7;z-index:2147483647;pointer-events:none;animation:ariaRippleWave 0.45s ease-out forwards;';
        overlayHost.appendChild(ripple);
        setTimeout(function() { if (ripple.parentNode) ripple.parentNode.removeChild(ripple); }, 500);
      } catch(e) {}
    };

    // Fast, framework-compatible value setter
    var applyInputValue = function(targetEl, text) {
      if (!targetEl) return;
      if (typeof targetEl.focus === 'function') {
        try { targetEl.focus({ preventScroll: true }); } catch(e) {}
      }

      var isContentEditable = targetEl.isContentEditable;
      var isTextArea = targetEl instanceof HTMLTextAreaElement;
      var proto = isTextArea ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      var descriptor = Object.getOwnPropertyDescriptor(proto, 'value');

      if (isContentEditable) {
        targetEl.textContent = text;
      } else if (descriptor && descriptor.set) {
        descriptor.set.call(targetEl, text);
      } else {
        targetEl.value = text;
      }

      try {
        targetEl.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, composed: true, inputType: 'insertText', data: text }));
      } catch(e) {
        try { targetEl.dispatchEvent(new Event('input', { bubbles: true, cancelable: true, composed: true })); } catch(err) {}
      }
      try { targetEl.dispatchEvent(new Event('change', { bubbles: true, cancelable: true, composed: true })); } catch(e) {}
    };

    // Helper: Submit Search or Form
    var submitSearchElement = function(targetEl) {
      if (!targetEl) return;
      var keyInit = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };

      var handled = false;
      try { handled = !targetEl.dispatchEvent(new KeyboardEvent('keydown', keyInit)); } catch(e) {}
      if (!handled) {
        try { handled = !targetEl.dispatchEvent(new KeyboardEvent('keypress', keyInit)); } catch(e) {}
      }
      try { targetEl.dispatchEvent(new KeyboardEvent('keyup', keyInit)); } catch(e) {}
      if (handled) return;

      // Never submit a different form or click an unrelated submit button.
      var form = targetEl.form || targetEl.closest?.('form');
      if (form && typeof form.requestSubmit === 'function') {
        form.requestSubmit();
        return;
      }

      // YouTube specific search redirection
      if (location.hostname.includes('youtube.com') && targetEl && (targetEl.id === 'search' || targetEl.name === 'search_query')) {
        var q = targetEl.value;
        if (q) {
          setTimeout(function() {
            if (!location.href.includes('/results?search_query=')) {
              location.href = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q);
            }
          }, 100);
        }
      }
    };

    var targetName = el ? (el.getAttribute('aria-label') || el.innerText || el.textContent || el.placeholder || el.name || el.tagName || '').trim().slice(0, 28) : (elementId || '');

    // 2. Execute Action Types with Fast DOM Execution & Non-blocking Visuals
    switch (actionType) {
      case 'click': {
        var hadInteractionLock = window.__ARIA_AGENT_USER_INPUT_BLOCKED__ === true;
        var initialRect = rect;
        var initialTag = el ? el.tagName : null;
        var initialAgentId = el ? el.getAttribute('aria-agent-id') : null;
        var initialDoc = el ? el.ownerDocument : null;

        renderInPageCursor('Clicking ' + (targetName || 'element'), '🖱️');
        triggerClickRipple(overlayX, overlayY);

        window.__ARIA_AGENT_DISPATCHING__ = false;
        setTimeout(function() {
          try {
            if (window.__ARIA_AGENT_USER_INPUT_BLOCKED__ === false || (hadInteractionLock && window.__ARIA_AGENT_USER_INPUT_BLOCKED__ !== true)) {
              result({
                success: false,
                action: 'click',
                element_id: elementId,
                error: 'Action cancelled: interaction lock released before click dispatch'
              });
              return;
            }

            if (!el || !el.isConnected) {
              result({
                success: false,
                action: 'click',
                element_id: elementId,
                stale: true,
                error: 'Element was disconnected from the DOM (stale reference): id=' + elementId
              });
              return;
            }

            var currentRect = el.getBoundingClientRect();
            var targetChanged = (
              (expectedClickUrl && location.href !== expectedClickUrl) ||
              visionTargetChanged() ||
              el.ownerDocument !== initialDoc ||
              el.disabled ||
              el.getAttribute('aria-disabled') === 'true' ||
              el.tagName !== initialTag ||
              el.getAttribute('aria-agent-id') !== initialAgentId ||
              (initialRect && initialRect.width > 0 && initialRect.height > 0 && (currentRect.width <= 0 || currentRect.height <= 0)) ||
              (initialRect && (Math.abs(currentRect.left - initialRect.left) > 24 || Math.abs(currentRect.top - initialRect.top) > 24))
            );
            if (targetChanged) {
              result({
                success: false,
                action: 'click',
                element_id: elementId,
                stale: true,
                error: 'Element changed before click dispatch (stale reference): id=' + elementId
              });
              return;
            }

            window.__ARIA_AGENT_DISPATCHING__ = true;
            var dispatchX = Math.round(currentRect.left + currentRect.width / 2);
            var dispatchY = Math.round(currentRect.top + currentRect.height / 2);
            var targetView = (el.ownerDocument && el.ownerDocument.defaultView) || window;
            var eventInit = {
              bubbles: true,
              cancelable: true,
              composed: true,
              view: targetView,
              detail: 1,
              screenX: dispatchX,
              screenY: dispatchY,
              clientX: dispatchX,
              clientY: dispatchY,
              button: 0,
              buttons: 1
            };

            if (typeof el.focus === 'function') {
              try { el.focus({ preventScroll: true }); } catch(e) {}
            }

            // Dispatch full synthetic event stream
            if (window.PointerEvent) {
              try { el.dispatchEvent(new PointerEvent('pointerdown', eventInit)); } catch(e) {}
            }
            try { el.dispatchEvent(new MouseEvent('mousedown', eventInit)); } catch(e) {}

            var upInit = Object.assign({}, eventInit, { buttons: 0 });
            if (window.PointerEvent) {
              try { el.dispatchEvent(new PointerEvent('pointerup', upInit)); } catch(e) {}
            }
            try { el.dispatchEvent(new MouseEvent('mouseup', upInit)); } catch(e) {}
            // A dispatched click already runs the default action. A second
            // el.click() can toggle a checkbox twice or submit twice.
            el.dispatchEvent(new MouseEvent('click', upInit));

            result({ success: true, action: 'click', element_id: elementId, elementId: elementId });
          } catch (dispatchErr) {
            window.__ARIA_AGENT_DISPATCHING__ = false;
            var dMsg = String(dispatchErr && dispatchErr.message ? dispatchErr.message : dispatchErr);
            result({
              success: false,
              action: 'click',
              element_id: elementId,
              stale: dMsg.indexOf('not found') !== -1 || dMsg.indexOf('stale') !== -1,
              error: dMsg
            });
          }
        }, 250);
        break;
      }

      case 'type': {
        renderInPageCursor('Typing in ' + targetName, '⌨️');
        if (!el) {
          result({ success: false, action: 'type', error: 'Target element missing for type action' });
          return;
        }

        applyInputValue(el, textToType);
        result({ success: true, action: 'type', element_id: elementId, elementId: elementId });
        break;
      }

      case 'type_and_submit': {
        renderInPageCursor('Searching: "' + textToType.slice(0, 22) + '" ↵', '🔍');
        if (!el) {
          result({ success: false, action: 'type_and_submit', error: 'Target element missing for type_and_submit action' });
          return;
        }

        applyInputValue(el, textToType);
        submitSearchElement(el);
        result({ success: true, action: 'type_and_submit', element_id: elementId, elementId: elementId });
        break;
      }

      case 'press': {
        var keyName = key === 'ENTER' ? 'Enter' : key;
        renderInPageCursor('Pressing [' + keyName + ' ↵]', '↵');
        var targetNode = el || (document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body);

        if (typeof targetNode.focus === 'function') {
          try { targetNode.focus({ preventScroll: true }); } catch(e) {}
        }

        if (keyName === 'Enter') {
          submitSearchElement(targetNode);
        } else {
          var keyCode = 0;
          var keyInit = { key: keyName, code: keyName, keyCode: keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true };
          try { targetNode.dispatchEvent(new KeyboardEvent('keydown', keyInit)); } catch(e) {}
          try { targetNode.dispatchEvent(new KeyboardEvent('keypress', keyInit)); } catch(e) {}
          try { targetNode.dispatchEvent(new KeyboardEvent('keyup', keyInit)); } catch(e) {}
        }

        result({ success: true, action: 'press', element_id: elementId, elementId: elementId });
        break;
      }

      case 'select': {
        renderInPageCursor('Selecting option: ' + value, '📋');
        if (!el || !(el instanceof HTMLSelectElement)) {
          result({ success: false, action: 'select', error: 'Target element is not a select element' });
          return;
        }
        var protoSel = window.HTMLSelectElement.prototype;
        var descSel = Object.getOwnPropertyDescriptor(protoSel, 'value');
        if (descSel && descSel.set) {
          descSel.set.call(el, value);
        } else {
          el.value = value;
        }
        try {
          el.dispatchEvent(new Event('input', { bubbles: true, cancelable: true, composed: true }));
          el.dispatchEvent(new Event('change', { bubbles: true, cancelable: true, composed: true }));
        } catch(e) {}
        result({ success: true, action: 'select', element_id: elementId, elementId: elementId });
        break;
      }

      case 'scroll': {
        renderInPageCursor('Scrolling ' + direction, direction === 'up' ? '⬆' : '⬇');
        var scrollY = (direction === 'up' ? -1 : 1) * amount;
        if (el && typeof el.scrollBy === 'function') {
          try { el.scrollBy({ top: scrollY, behavior: 'instant' }); } catch(e) {}
        } else {
          // document.scrollingElement and window usually scroll the same viewport.
          window.scrollBy({ top: scrollY, behavior: 'instant' });
        }
        result({ success: true, action: 'scroll' });
        break;
      }

      default: {
        renderInPageCursor('Executing ' + actionType, '⚡');
        result({ success: true, action: actionType });
        break;
      }
    }
  } catch (err) {
    window.__ARIA_AGENT_DISPATCHING__ = false;
    var errorMsg = String(err && err.message ? err.message : err);
    console.log('[ARIA_EXEC] ERROR ' + errorMsg);
    var isErrStale = errorMsg.indexOf('not found') !== -1 || errorMsg.indexOf('stale') !== -1;
    var payloadStr = JSON.stringify({
      success: false,
      action: typeof rawAction !== 'undefined' && rawAction ? (rawAction.action || rawAction.type || 'unknown') : 'unknown',
      error: errorMsg,
      stale: isErrStale
    });
    try { window.__ARIA_AGENT_RESULT__ = JSON.parse(payloadStr); } catch(e) {}
    sendIpc('ARIA_AGENT_RESULT:' + payloadStr);
  }
})();
  `;
}

export const executionScript = buildExecutionScript;
