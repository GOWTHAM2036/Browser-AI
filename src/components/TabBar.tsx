import { MagneticButton } from './MagneticButton';
import React, { useState, useEffect } from 'react';
import { useBrowserStore } from '../store/browserStore';
import { useAgentExecutionStore } from '../store/agentExecutionStore';
import { X, Plus, Pin, Globe, Sparkles } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';

const getTabDisplayTitle = (title?: string, url?: string): string => {
  const trimmed = title?.trim();
  if (trimmed && trimmed !== url && trimmed !== 'New Tab' && trimmed !== 'about:blank') return trimmed;
  if (!url || url === 'about:blank') return 'New Tab';
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
};

interface TabFaviconProps {
  favicon?: string;
  title: string;
  url?: string;
  loading: boolean;
  isActive: boolean;
}

const TabFavicon: React.FC<TabFaviconProps> = ({ favicon, title, url, loading, isActive }) => {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [favicon]);

  if (loading) {
    return (
      <span
        aria-hidden="true"
        className="w-3.5 h-3.5 border-2 border-violet-400 border-t-transparent rounded-full animate-spin shrink-0"
      />
    );
  }

  if (favicon && !hasError) {
    return (
      <img
        src={favicon}
        alt=""
        onError={() => setHasError(true)}
        className="w-3.5 h-3.5 rounded-sm object-contain shrink-0"
      />
    );
  }

  if (!url || url === 'about:blank') {
    return (
      <Sparkles
        size={13}
        className={`shrink-0 ${isActive ? 'text-violet-400' : 'text-zinc-500'}`}
        aria-hidden="true"
      />
    );
  }

  const initial = title.trim()[0]?.toUpperCase();
  return initial ? (
    <span
      aria-hidden="true"
      className={`w-3.5 h-3.5 rounded-sm flex items-center justify-center text-[9px] font-semibold shrink-0 ${
        isActive ? 'bg-violet-400/20 text-violet-300' : 'bg-[#292a33] text-zinc-400'
      }`}
    >
      {initial}
    </span>
  ) : (
    <Globe
      size={13}
      className={`shrink-0 ${isActive ? 'text-violet-400' : 'text-zinc-500'}`}
      aria-hidden="true"
    />
  );
};

export const TabBar: React.FC = () => {
  const { tabs, activeTabId, addTab, closeTab, setActiveTabId, reorderTabs, updateTab } = useBrowserStore();
  const { executionState } = useAgentExecutionStore();
  const isAgentRunning = executionState === 'running' || executionState === 'pausing';

  const handleDragStart = (e: React.DragEvent, index: number) => {
    e.dataTransfer.setData('text/plain', index.toString());
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDrop = async (e: React.DragEvent, destIndex: number) => {
    e.preventDefault();
    const srcIndexStr = e.dataTransfer.getData('text/plain');
    if (srcIndexStr === '') return;
    const srcIndex = parseInt(srcIndexStr, 10);
    if (srcIndex !== destIndex) {
      await reorderTabs(srcIndex, destIndex);
    }
  };

  const handlePinToggle = async (e: React.MouseEvent, tabId: string, pinned: boolean) => {
    e.stopPropagation();
    await updateTab(tabId, { pinned: !pinned });
  };

  const handleTitleBarDoubleClick = async (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('[role="tab"], button')) return;
    const win = getCurrentWindow();
    if (await win.isMaximized()) {
      await win.unmaximize();
    } else {
      await win.maximize();
    }
  };

  return (
    <div
      className="flex items-center h-full bg-[#0d0e12] px-2 select-none w-full overflow-hidden gap-1.5"
      onDoubleClick={handleTitleBarDoubleClick}
    >
      {/* Compact Horizontal Tab Strip with Adjacent Plus */}
      <div
        data-tauri-drag-region
        role="tablist"
        aria-label="Browser tabs"
        className="flex items-center flex-1 min-w-0 h-full overflow-x-auto overflow-y-hidden gap-1 scrollbar-none py-1"
      >
        {tabs.map((tab, idx) => {
          const isActive = tab.id === activeTabId;
          const displayTitle = getTabDisplayTitle(tab.title, tab.url);
          const closeDisabled = isAgentRunning && tab.id === activeTabId;

          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              tabIndex={0}
              onKeyDown={event => {
                if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                  event.preventDefault();
                  void setActiveTabId(tab.id);
                }
              }}
              aria-label={displayTitle}
              title={displayTitle}
              draggable
              onDragStart={(e) => handleDragStart(e, idx)}
              onDragOver={handleDragOver}
              onDrop={(e) => handleDrop(e, idx)}
              onClick={() => setActiveTabId(tab.id)}
              className={`group relative flex items-center h-7 gap-1.5 rounded-lg cursor-pointer transition-all duration-150 border ${
                isActive
                  ? 'bg-[#242430] border-[#363647] text-zinc-100 font-medium shadow-sm'
                  : 'bg-transparent border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-[#14151b]/70 hover:border-[#292a33]/60'
              } ${
                tab.pinned
                  ? 'w-12 shrink-0 justify-center px-1 shrink-0'
                  : 'min-w-[110px] max-w-[196px] flex-[0_1_196px] px-2.5'
              }`}
            >
              {/* Active Violet Accent Indicator */}
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-0 left-2.5 right-2.5 h-[1.5px] rounded-full bg-violet-400"
                />
              )}

              {/* Favicon / Loading / Fallback */}
              <TabFavicon
                favicon={tab.favicon}
                title={displayTitle}
                url={tab.url}
                loading={Boolean(tab.loading)}
                isActive={isActive}
              />

              {/* Real Site Title (hidden if pinned) */}
              {!tab.pinned && (
                <span className="text-xs truncate flex-1 leading-none select-none">
                  {displayTitle}
                </span>
              )}

              {/* Tab Actions: Pin & Close */}
              <div className="flex items-center gap-0.5 shrink-0">
                <MagneticButton
                  type="button"
                  onClick={(e) => handlePinToggle(e, tab.id, tab.pinned)}
                  aria-label={tab.pinned ? `Unpin ${displayTitle}` : `Pin ${displayTitle}`}
                  title={tab.pinned ? 'Unpin Tab' : 'Pin Tab'}
                  className={`w-4 h-4 flex items-center justify-center rounded transition-all cursor-pointer ${
                    tab.pinned
                      ? 'opacity-100 text-violet-400 hover:bg-[#292a33]/70'
                      : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-zinc-400 hover:text-zinc-100 hover:bg-[#292a33]/70'
                  }`}
                >
                  <Pin size={10} className={tab.pinned ? 'fill-violet-400' : ''} />
                </MagneticButton>

                {!tab.pinned && (
                  <MagneticButton
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (closeDisabled) return;
                      closeTab(tab.id);
                    }}
                    disabled={closeDisabled}
                    aria-label={`Close ${displayTitle}`}
                    title={
                      closeDisabled
                        ? 'Agent running on this tab. Pause or stop agent before closing.'
                        : 'Close Tab'
                    }
                    className={`w-4 h-4 flex items-center justify-center rounded transition-all ${
                      closeDisabled
                        ? 'cursor-not-allowed opacity-20 text-zinc-600'
                        : 'cursor-pointer text-zinc-400 hover:text-zinc-100 hover:bg-[#292a33]/70 opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                    }`}
                  >
                    <X size={11} />
                  </MagneticButton>
                )}
              </div>
            </div>
          );
        })}

        {/* Adjacent New Tab Button */}
        <MagneticButton
          type="button"
          onClick={() => addTab()}
          aria-label="Open new tab"
          title="Open New Tab (Ctrl+T)"
          className="w-7 h-7 flex items-center justify-center rounded-lg bg-[#14151b]/80 hover:bg-[#14151b] text-zinc-400 hover:text-violet-400 border border-transparent hover:border-[#292a33] transition-all cursor-pointer shrink-0 ml-0.5"
        >
          <Plus size={14} />
        </MagneticButton>
      </div>
    </div>
  );
};
