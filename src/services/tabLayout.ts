import { invoke } from '@tauri-apps/api/core';
import { getAllWebviews } from '@tauri-apps/api/webview';

export const hiddenBounds = { x: -10000, y: -10000, width: 100, height: 100 };

function resize(webviewLabel: string, bounds: typeof hiddenBounds) {
  return invoke<void>('resize_tab_webview', { webviewLabel, ...bounds });
}

// Hiding a WebView2 child does not stop a YouTube playlist. Pause existing
// players and intercept new playback until the tab is selected again.
const pauseBackgroundMedia = `(() => {
  if (!window.__ariaPauseBackgroundMedia) {
    const pause = event => {
      if (event.target instanceof HTMLMediaElement) event.target.pause();
    };
    document.addEventListener('play', pause, true);
    window.__ariaPauseBackgroundMedia = pause;
  }
  for (const player of document.querySelectorAll('video, audio')) {
    if (!player.paused) player.pause();
  }
})();`;

const allowForegroundMedia = `(() => {
  const pause = window.__ariaPauseBackgroundMedia;
  if (pause) {
    document.removeEventListener('play', pause, true);
    delete window.__ariaPauseBackgroundMedia;
  }
})();`;

export async function setTabMediaActive(webviewLabel: string, active: boolean) {
  try {
    await invoke('eval_tab_webview', {
      webviewLabel,
      js: active ? allowForegroundMedia : pauseBackgroundMedia
    });
  } catch (error) {
    // A tab can close during reconciliation. Keep laying out the other views.
    console.warn('Could not update tab playback', webviewLabel, error);
  }
}

// Native child views survive frontend reloads. Reconcile them when the active
// tab or panel changes, including views no longer listed in the React store.
export function createTabLayout() {
  let pending = Promise.resolve();
  let version = 0;
  let visible: string | null = null;
  let selected: string | null = null;

  return (tabId: string, rect: DOMRect, covered: boolean, reconcile: boolean) => {
    const request = ++version;
    const label = 'tab-' + tabId;
    const target = covered || rect.width <= 0 || rect.height <= 0 ? null : label;
    pending = pending.then(async () => {
      if (request !== version) return;
      if (reconcile || visible !== target || selected !== label) {
        const views = await getAllWebviews();
        if (selected !== label) {
          await Promise.all(views
            .filter(view => view.label.startsWith('tab-'))
            .map(view => setTabMediaActive(view.label, view.label === label)));
          selected = label;
        }
        await Promise.all(views
          .filter(view => view.label.startsWith('tab-') && view.label !== target)
          .map(view => resize(view.label, hiddenBounds)));
        visible = target;
      }
      if (!target || request !== version) return;
      await resize(target, {
        x: Math.round(rect.left), y: Math.round(rect.top),
        width: Math.floor(rect.width), height: Math.floor(rect.height)
      });
    }).catch(error => console.warn('Failed to lay out browser tabs', error));
    return pending;
  };
}

export const syncTabLayout = createTabLayout();
