import { MagneticButton } from './MagneticButton';
import { setTabMediaActive, syncTabLayout } from '../services/tabLayout';
import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { useBrowserStore } from '../store/browserStore';
import { AriaMark } from './AriaMark';
import { TabBar } from './TabBar';
import { Omnibox } from './Omnibox';
import { SidePanel } from './SidePanel';
import { ReaderMode } from './ReaderMode';
import { SettingsUI } from './Settings';
import { AgentCursor } from './agent/AgentCursor';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { listen, Event } from '@tauri-apps/api/event';
import { ArrowLeft, ArrowRight, RotateCw, Home, BookOpen, Sparkles, Settings as SettingsIcon, Minus, Square, X, Play, Pause, StopCircle, RefreshCw } from 'lucide-react';
import { useAgentExecutionStore } from '../store/agentExecutionStore';

export const BrowserShell: React.FC = () => {
  const {
    tabs,
    activeTabId,
    sidebarOpen,
    readerModeActive,
    settingsOpen,
    settings,
    addTab,
    closeTab,
    setSidebarOpen,
    setReaderModeActive,
    setSettingsOpen,
    navigateActiveTab,
    reloadActiveTab,
    goBackActiveTab,
    goForwardActiveTab,
    addHistoryEntry,
    updateTab
  } = useBrowserStore();

  const { executionState, pendingAction, pause, resume, stop } = useAgentExecutionStore();
  const isAgentActive = ['running', 'pausing', 'paused', 'stopping'].includes(executionState);
  const isAgentRunning = executionState === 'running' || executionState === 'pausing';

  const containerRef = useRef<HTMLDivElement>(null);
  const activeTab = tabs.find(t => t.id === activeTabId);

  // Initialize store and database
  useEffect(() => {
    useBrowserStore.getState().initStore();
  }, []);

  // Listen for settings open request from SidePanel
  useEffect(() => {
    const handleOpenSettings = () => setSettingsOpen(true);
    window.addEventListener('aria-open-settings', handleOpenSettings);
    return () => window.removeEventListener('aria-open-settings', handleOpenSettings);
  }, []);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleGlobalShortcuts = async (e: KeyboardEvent) => {
      const isMeta = e.metaKey || e.ctrlKey;
      
      if (isMeta && e.key.toLowerCase() === 't') {
        e.preventDefault();
        await addTab();
      } else if (isMeta && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        if (activeTabId) await closeTab(activeTabId);
      } else if (isMeta && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        const inputEl = document.getElementById('aria-address') as HTMLInputElement;
        inputEl?.focus();
        inputEl?.select();
      } else if (isMeta && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        await reloadActiveTab();
      } else if (isMeta && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        await setSidebarOpen(!sidebarOpen);
      }
    };

    window.addEventListener('keydown', handleGlobalShortcuts);
    return () => window.removeEventListener('keydown', handleGlobalShortcuts);
  }, [activeTabId, sidebarOpen]);

  // Measure the space left by the actual toolbar and side panel.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!activeTabId || !container) return;
    const update = (reconcile: boolean) => {
      void syncTabLayout(activeTabId, container.getBoundingClientRect(), readerModeActive || settingsOpen, reconcile);
    };
    update(true);
    const observer = new ResizeObserver(() => update(false));
    observer.observe(container);
    return () => observer.disconnect();
  }, [activeTabId, sidebarOpen, readerModeActive, settingsOpen, settings.sidebarPosition]);

  // Synchronize interaction lock state on active tab when tab or execution state changes
  useEffect(() => {
    if (!activeTabId) return;
    if (isAgentRunning) {
      invoke('set_tab_interaction_lock', {
        webviewLabel: `tab-${activeTabId}`,
        locked: true
      }).catch(() => {});
    } else {
      invoke('set_tab_interaction_lock', {
        webviewLabel: `tab-${activeTabId}`,
        locked: false
      }).catch(() => {});
    }

    return () => {
      if (activeTabId && !isAgentRunning) {
        invoke('set_tab_interaction_lock', {
          webviewLabel: `tab-${activeTabId}`,
          locked: false
        }).catch(() => {});
      }
    };
  }, [activeTabId, isAgentRunning]);

  // Listen for navigation updates inside the child webview (via custom page-content event)
  // Listen for navigation updates inside any child webview (via global tab-metadata-update event)
  useEffect(() => {
    let unlisten: (() => void) | null = null;

    const setupGlobalListener = async () => {
      unlisten = await listen<any>('tab-metadata-update', async (event: Event<any>) => {
        try {
          const { webview_label, payload } = event.payload;
          const tabId = webview_label.replace('tab-', '');
          
          // Safely attempt to parse JSON. If it's not JSON (e.g. raw page text), ignore it here.
          // Other listeners (like in SidePanel) handle raw text payloads.
          let data;
          try {
            data = JSON.parse(payload);
          } catch (e) {
            // Not JSON, likely raw page content intended for another listener
            return;
          }
          
          if (data.type === 'page_load') {
            // Navigation replaces the document and its background playback guard.
            if (tabId !== useBrowserStore.getState().activeTabId) {
              void setTabMediaActive(webview_label, false);
            }
            await updateTab(tabId, {
              url: data.url,
              title: data.title || 'Untitled',
              favicon: data.favicon || undefined,
              loading: false,
              ...(data.canGoBack !== undefined ? { canGoBack: data.canGoBack } : {}),
              ...(data.canGoForward !== undefined ? { canGoForward: data.canGoForward } : {})
            });
            // Log to database history
            await addHistoryEntry(data.url, data.title);
          } else if (data.type === 'page_start_load') {
            await updateTab(tabId, {
              url: data.url,
              loading: true
            });
          }
        } catch {}
      });
    };

    setupGlobalListener();

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // TitleBar Handlers
  const handleMinimize = async () => {
    const win = getCurrentWindow();
    await win.minimize();
  };

  const handleMaximize = async () => {
    const win = getCurrentWindow();
    if (await win.isMaximized()) {
      await win.unmaximize();
    } else {
      await win.maximize();
    }
  };

  const handleClose = async () => {
    const win = getCurrentWindow();
    await win.close();
  };

  return (
    <div className="flex flex-col h-full w-full bg-[#0d0e12] select-none text-slate-200">
      {/* Titlebar with Tab Bar & Window Controls */}
      <div className="flex items-center justify-between bg-[#0d0e12] h-10 shrink-0 select-none relative">
        <div data-tauri-drag-region className="flex items-center gap-2 px-4 font-semibold tracking-tight text-white">
          <AriaMark size={21} />
          <span className="max-sm:hidden">Aria</span>
        </div>

        {/* Dynamic Tab Bar occupies the center */}
        <div className="flex-1 min-w-0 h-full">
          <TabBar />
        </div>

        {/* Windows Custom Window Controls */}
        <div className="flex items-center h-full select-none">
          <MagneticButton
            onClick={handleMinimize}
            className="flex items-center justify-center w-11 h-full hover:bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer"
            title="Minimize"
          >
            <Minus size={13} />
          </MagneticButton>
          <MagneticButton
            onClick={handleMaximize}
            className="flex items-center justify-center w-11 h-full hover:bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer"
            title="Maximize"
          >
            <Square size={10} />
          </MagneticButton>
          <MagneticButton
            onClick={handleClose}
            className="flex items-center justify-center w-11 h-full hover:bg-red-600 text-slate-400 hover:text-white transition-colors cursor-pointer"
            title="Close"
          >
            <X size={13} />
          </MagneticButton>
        </div>
      </div>

      {/* Navigation Toolbar */}
      <div className="aria-toolbar flex items-center px-3 h-12 shrink-0 border-b border-[#292a33] gap-1 select-none">
        <MagneticButton
          onClick={goBackActiveTab}
          disabled={!activeTab?.canGoBack || isAgentRunning}
          className="icon-button"
          title={isAgentRunning ? "Navigation locked while agent is running. Pause agent to navigate." : "Back"}
        >
          <ArrowLeft size={17} />
        </MagneticButton>
        <MagneticButton
          onClick={goForwardActiveTab}
          disabled={!activeTab?.canGoForward || isAgentRunning}
          className="icon-button"
          title={isAgentRunning ? "Navigation locked while agent is running. Pause agent to navigate." : "Forward"}
        >
          <ArrowRight size={17} />
        </MagneticButton>
        <MagneticButton
          onClick={reloadActiveTab}
          disabled={isAgentRunning}
          className={`icon-button ${
            activeTab?.loading ? 'animate-spin text-violet-300' : ''
          }`}
          title={isAgentRunning ? "Navigation locked while agent is running. Pause agent to reload." : "Reload"}
        >
          <RotateCw size={17} />
        </MagneticButton>
        <MagneticButton
          onClick={() => navigateActiveTab(settings.homepage)}
          disabled={isAgentRunning}
          className="icon-button"
          title={isAgentRunning ? "Navigation locked while agent is running. Pause agent to navigate." : "Home"}
        >
          <Home size={17} />
        </MagneticButton>

        {/* Omnibox URL input */}
        <Omnibox disabled={isAgentRunning} />

        {/* Persistent Agent Execution Control Pill */}
        {isAgentActive && (
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[#1b1d25] border border-[#343542] shadow-md">
            <div className="flex items-center gap-1.5 pr-1.5 border-r border-slate-800">
              <span className={`w-2 h-2 rounded-full ${
                executionState === 'running' ? 'bg-purple-500 animate-ping' :
                executionState === 'pausing' ? 'bg-amber-500 animate-ping' :
                executionState === 'paused' ? 'bg-amber-400' :
                'bg-red-500 animate-pulse'
              }`} />
              <span className="text-[10px] font-bold uppercase tracking-wider text-purple-300">
                {executionState === 'running' ? 'Agent' :
                 executionState === 'pausing' ? 'Pausing' :
                 executionState === 'paused' ? 'Paused' :
                 'Stopping'}
              </span>
            </div>

            {/* Pending action status */}
            {pendingAction && (
              <span className="hidden lg:block text-xs text-zinc-300 truncate max-w-[150px]" title={pendingAction}>
                {pendingAction}
              </span>
            )}

            {/* Controls */}
            <div className="flex items-center gap-1 pl-1">
              {executionState === 'running' && (
                <>
                  <MagneticButton
                    onClick={pause}
                    className="p-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-400 border border-slate-700 transition-all cursor-pointer"
                    title="Pause Agent Execution"
                  >
                    <Pause size={11} fill="currentColor" />
                  </MagneticButton>
                  <MagneticButton
                    onClick={stop}
                    className="p-1 rounded-lg bg-red-950/80 hover:bg-red-900 text-red-300 border border-red-800/50 transition-all cursor-pointer"
                    title="Stop Agent Execution"
                  >
                    <StopCircle size={11} fill="currentColor" />
                  </MagneticButton>
                </>
              )}

              {executionState === 'pausing' && (
                <>
                  <MagneticButton
                    disabled
                    className="p-1 rounded-lg bg-slate-800/60 text-amber-400/50 border border-slate-700/50 cursor-not-allowed"
                    title="Pausing at safe boundary..."
                  >
                    <RefreshCw size={11} className="animate-spin text-amber-400" />
                  </MagneticButton>
                  <MagneticButton
                    onClick={stop}
                    className="p-1 rounded-lg bg-red-950/80 hover:bg-red-900 text-red-300 border border-red-800/50 transition-all cursor-pointer"
                    title="Stop Agent Execution"
                  >
                    <StopCircle size={11} fill="currentColor" />
                  </MagneticButton>
                </>
              )}

              {executionState === 'paused' && (
                <>
                  <MagneticButton
                    onClick={resume}
                    className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer"
                    title="Resume Agent Execution"
                  >
                    <Play size={10} fill="currentColor" />
                    <span>Resume</span>
                  </MagneticButton>
                  <MagneticButton
                    onClick={stop}
                    className="p-1 rounded-lg bg-red-950/80 hover:bg-red-900 text-red-300 border border-red-800/50 transition-all cursor-pointer"
                    title="Stop Agent Execution"
                  >
                    <StopCircle size={11} fill="currentColor" />
                  </MagneticButton>
                </>
              )}

              {executionState === 'stopping' && (
                <div className="flex items-center gap-1 text-[9px] font-bold text-red-400 bg-red-950/60 border border-red-800/50 px-2 py-0.5 rounded">
                  <RefreshCw size={9} className="animate-spin text-red-400" />
                  <span>Stopping...</span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Toolbar Action Buttons */}
        <div className="flex items-center gap-1">
          <MagneticButton
            onClick={() => setReaderModeActive(!readerModeActive)}
            className={`icon-button ${
              readerModeActive ? 'text-violet-300 bg-slate-800' : 'text-slate-400 hover:text-slate-200'
            }`}
            title="Reader Mode"
          >
            <BookOpen size={17} />
          </MagneticButton>
          <MagneticButton
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-pressed={sidebarOpen}
            aria-label="Ask Aria"
            title="Ask Aria (Ctrl+Shift+A)"
            className="ask-aria"
          >
            <Sparkles size={16} />
            <span className="max-sm:hidden">Ask Aria</span>
          </MagneticButton>
          <MagneticButton
            onClick={() => {
              setSettingsOpen(!settingsOpen);
            }}
            className={`icon-button ${
              settingsOpen ? 'text-violet-300 bg-slate-800' : 'text-slate-400 hover:text-slate-200'
            }`}
            title="Settings"
          >
            <SettingsIcon size={17} />
          </MagneticButton>
        </div>
      </div>

      {/* Main Panel Layout (Content + SidePanel) */}
      <div className={`flex-1 flex overflow-hidden relative ${
        settings.sidebarPosition === 'left' ? 'flex-row-reverse' : 'flex-row'
      }`}>
        {/* Content Box: Reserves space for Webview, overlays overlays */}
        <div className="flex-1 h-full relative overflow-hidden bg-black">
          {/* Webview Position Marker */}
          <div ref={containerRef} id="aria-webview-container" className="w-full h-full" />

          {/* Reader Mode Overlay */}
          <ReaderMode />
        </div>

        {/* AI Side Panel */}
        <SidePanel />
      </div>

      {/* Settings Overlay — renders on top of EVERYTHING */}
      {settingsOpen && <SettingsUI onClose={() => setSettingsOpen(false)} />}

      {/* ARIA Agent Visual Cursor & Target Highlight Overlay */}
      <AgentCursor />
    </div>
  );
};
