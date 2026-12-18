export const researchResultsScript = String.raw`
function readResearchResults() {
  let current;
  try { current = new URL(location.href); } catch { return []; }
  const site = url => url.hostname.replace(/^(www|m)\./, '');
  const host = site(current);
  const amazon = host === 'amazon.in';
  const flipkart = host === 'flipkart.com';
  const youtube = host === 'youtube.com';
  if (!amazon && !flipkart && !youtube) return [];

  // Keep product/variant identifiers, not ad redirects, tracking or playlists.
  function directLink(href) {
    if (!href) return '';
    let url;
    try { url = new URL(href, current); } catch { return ''; }
    if (site(url) !== host || !/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return '';
    if (amazon) {
      const match = url.pathname.match(/^\/(?:[^/]+\/)?(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:\/|$)/i);
      return match ? 'https://www.amazon.in/dp/' + match[1].toUpperCase() : '';
    }
    if (flipkart) {
      const match = url.pathname.match(/^\/(?:[^/]+\/)?p\/(itm[\w-]+)\/?$/i);
      if (!match) return '';
      const pid = url.searchParams.get('pid');
      return 'https://www.flipkart.com' + url.pathname.replace(/\/$/, '') +
        (pid && /^[\w-]+$/.test(pid) ? '?pid=' + pid : '');
    }
    const id = url.searchParams.get('v');
    return url.pathname === '/watch' && id && /^[\w-]{11}$/.test(id)
      ? 'https://www.youtube.com/watch?v=' + id : '';
  }

  const clean = text => (text || '').replace(/\s+/g, ' ').trim();
  function read(node, selector) {
    const el = node.querySelector(selector);
    return clean(el?.innerText || el?.textContent || el?.getAttribute('aria-label') || el?.getAttribute('title'));
  }
  const summary = parts => [...new Set(parts.filter(Boolean))].join(' | ').slice(0, 540);

  if (typeof document.querySelector !== 'function') return [];
  const detail = !youtube && directLink(current.href);
  if (detail) {
    const title = read(document, amazon ? '#productTitle' : 'h1');
    if (!title) return [];
    const info = amazon ? [
      read(document, '#corePriceDisplay_desktop_feature_div .a-price .a-offscreen, #corePrice_feature_div .a-price .a-offscreen, #priceblock_ourprice'),
      read(document, '#acrPopover .a-icon-alt, #acrPopover'),
      read(document, '#acrCustomerReviewText'),
      read(document, '#availability'),
      read(document, '#deliveryBlockMessage, #mir-layout-DELIVERY_BLOCK')
    ] : [
      read(document, '._30jeq3, .Nx9bqj, .hZ3P6w'),
      read(document, '._3LWZlK, .XQDdHH, .MKiFS6'),
      read(document, '._2_R_DZ, .Wphh3N, .PvbNMB'),
      read(document, '[id*="delivery" i], ._3XINqE, .hVvnXm')
    ];
    // Flipkart class names change frequently. Limit fallback text to the
    // product heading's section, never a recommended product lower down.
    if (flipkart) info.push(clean(document.querySelector('h1')?.parentElement?.parentElement?.innerText));
    return [{ text: summary([title, ...info]), url: detail }];
  }

  if (amazon && !/^\/s\/?$/.test(current.pathname) ||
      flipkart && !/^\/(?:search|q)(?:\/|$)/.test(current.pathname) ||
      youtube && !/^\/results\/?$/.test(current.pathname)) return [];

  const selector = amazon ? '[data-component-type="s-search-result"], .s-result-item[data-asin]' :
    flipkart ? '[data-id]' : 'ytd-video-renderer, ytm-video-with-context-renderer, yt-lockup-view-model';
  const visible = [], others = [];
  for (const card of document.querySelectorAll(selector)) {
    if (card.closest('[hidden], [aria-hidden="true"], [data-component-type="sp-sponsored-result"], ytd-ad-slot-renderer, ytd-promoted-video-renderer')) continue;
    const rect = card.getBoundingClientRect();
    if (!rect.width || !rect.height || card.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) continue;
    const inView = rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
    (inView ? visible : others).push(card);
  }

  const results = [], seen = new Set();
  for (const card of visible.concat(others)) {
    const raw = card.innerText || '';
    if (/^\s*(?:sponsored|promoted|ad|advertisement)\s*$/im.test(raw) ||
        card.querySelector('[aria-label="Sponsored" i], [data-component-type="s-sponsored-label-info-icon"], .puis-sponsored-label-text')) continue;
    const links = card.querySelectorAll(youtube ? 'a[href*="/watch?"]' : 'a[href]');
    for (const link of links) {
      const url = directLink(link.href);
      if (!url) continue;
      const asin = amazon && card.getAttribute('data-asin');
      if (asin && !url.endsWith('/' + asin.toUpperCase())) continue;
      const pid = flipkart && new URL(url).searchParams.get('pid');
      const key = pid || url;
      if (seen.has(key)) break;
      const title = read(card, youtube ? '#video-title, .yt-lockup-metadata-view-model__title' : 'h2, h3') ||
        clean(link.title || link.getAttribute('aria-label') || card.querySelector('img[alt]')?.alt);
      const text = youtube ? summary([title, read(card, '#channel-name, ytd-channel-name, .yt-content-metadata-view-model__metadata-row a')]) :
        summary([title, read(card, '.a-price:not(.a-text-price) .a-offscreen'), read(card, '.a-icon-alt'),
          read(card, '[data-cy="delivery-recipe"]'), clean(raw).replace(title, '').trim()]);
      if (!text || (youtube && !title)) continue;
      seen.add(key);
      results.push({ text, url });
      if (results.length === 8) return results;
      break;
    }
  }
  return results;
}
`;
