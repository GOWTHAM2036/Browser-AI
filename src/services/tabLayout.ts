import { invoke } from '@tauri-apps/api/core';
import { getAllWebviews } from '@tauri-apps/api/webview';

export const hiddenBounds = { x: -10000, y: -10000, width: 100, height: 100 };

function resize(webviewLabel: string, bounds: typeof hiddenBounds) {
  return invoke<void>('resize_tab_webview', { webviewLabel, ...bounds });
}

// Native child views survive frontend reloads. Reconcile them when the active
// tab or panel changes, including views no longer listed in the React store.
export function createTabLayout() {
  let pending = Promise.resolve();
  let version = 0;
  let visible: string | null = null;

  return (tabId: string, rect: DOMRect, covered: boolean, reconcile: boolean) => {
    const request = ++version;
    const label = 'tab-' + tabId;
    const target = covered || rect.width <= 0 || rect.height <= 0 ? null : label;
    pending = pending.then(async () => {
      if (request !== version) return;
      if (reconcile || visible !== target) {
        const views = await getAllWebviews();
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
