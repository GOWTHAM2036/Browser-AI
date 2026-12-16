import { MagneticButton } from './MagneticButton';
import React, { useState, useEffect, useRef } from 'react';
import { useBrowserStore } from '../store/browserStore';
import { Search, Sparkles, History, Bookmark, ArrowRight, X, Lock } from 'lucide-react';
import { normalizeUrl } from '../services/utils';

export interface OmniboxProps {
  disabled?: boolean;
}

export const Omnibox: React.FC<OmniboxProps> = ({ disabled = false }) => {
  const {
    tabs,
    activeTabId,
    history,
    bookmarks,
    sidebarOpen,
    settings,
    setSidebarOpen,
    setSidebarMode,
    navigateActiveTab,
    askAiActive,
    setAskAiActive
  } = useBrowserStore();

  const activeTab = tabs.find(t => t.id === activeTabId);
  const [inputValue, setInputValue] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [suggestionIdx, setSuggestionIdx] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Sync input value with active tab URL
  useEffect(() => {
    if (activeTab) {
      setInputValue(activeTab.url === 'about:blank' ? '' : activeTab.url);
    }
  }, [activeTab?.url, activeTabId]);

  // Click outside suggestions closer
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
        setIsFocused(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    setInputValue(e.target.value);
    setShowSuggestions(true);
    setSuggestionIdx(-1);

    // Auto-detect Ask AI prefix
    if (e.target.value.startsWith('/ai ')) {
      setAskAiActive(true);
    } else if (askAiActive && !e.target.value.startsWith('/ai ')) {
      setAskAiActive(false);
    }
  };

  // Get matching suggestions
  const getSuggestions = () => {
    if (disabled || !inputValue.trim()) return [];

    const query = inputValue.toLowerCase();

    // Suggest bookmarks
    const matchedBookmarks = bookmarks
      .filter(b => b.title.toLowerCase().includes(query) || b.url.toLowerCase().includes(query))
      .slice(0, 3)
      .map(b => ({ type: 'bookmark', title: b.title, url: b.url }));

    // Suggest history
    const matchedHistory = history
      .filter(h => h.title.toLowerCase().includes(query) || h.url.toLowerCase().includes(query))
      .slice(0, 5)
      .map(h => ({ type: 'history', title: h.title, url: h.url }));

    return [...matchedBookmarks, ...matchedHistory];
  };

  const suggestions = getSuggestions();

  const handleKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) {
      e.preventDefault();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSuggestionIdx(prev => Math.min(prev + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSuggestionIdx(prev => Math.max(prev - 1, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();

      let targetUrl = inputValue;
      if (suggestionIdx >= 0 && suggestions[suggestionIdx]) {
        targetUrl = suggestions[suggestionIdx].url;
      }

      if (e.ctrlKey || e.metaKey || askAiActive) {
        // "Ask AI" mode! Forward query directly to the AI panel
        const queryText = askAiActive ? targetUrl.replace(/^\/ai\s+/, '') : targetUrl;

        // Open sidebar & set chat mode
        if (!sidebarOpen) {
          await setSidebarOpen(true);
        }
        setSidebarMode('chat');

        // Trigger custom chat event to send query to AI Sidepanel
        const customEvent = new CustomEvent('aria-ask-ai', { detail: queryText });
        window.dispatchEvent(customEvent);

        // Reset input and close dropdown
        setInputValue(activeTab?.url === 'about:blank' ? '' : activeTab?.url || '');
        setAskAiActive(false);
        setShowSuggestions(false);
      } else {
        // Normal Navigation
        const target = normalizeUrl(targetUrl, settings.defaultSearchEngine);
        await navigateActiveTab(target);
        setInputValue(target);
        setShowSuggestions(false);
      }
    } else if (e.key === 'Escape') {
      setAskAiActive(false);
      setShowSuggestions(false);
      if (activeTab) {
        setInputValue(activeTab.url === 'about:blank' ? '' : activeTab.url);
      }
    }
  };

  const handleSelectSuggestion = async (url: string) => {
    const target = normalizeUrl(url, settings.defaultSearchEngine);
    setInputValue(target);
    await navigateActiveTab(target);
    setShowSuggestions(false);
  };

  const isHttps = Boolean(activeTab?.url?.startsWith('https://'));

  return (
    <div ref={containerRef} className="relative flex-1 min-w-0 mx-2 select-none">
      <div
        className={`relative flex items-center h-8 rounded-full border transition-all duration-200 pl-3 pr-1 gap-1.5 ${
          disabled
            ? 'bg-[#0d0e12]/80 border-[#292a33]/60 opacity-60 cursor-not-allowed'
            : askAiActive
              ? 'bg-[#14151b] border-violet-400 ring-2 ring-violet-400/20 shadow-sm'
              : 'bg-[#14151b] border-[#292a33] focus-within:border-violet-400/70 focus-within:ring-2 focus-within:ring-violet-400/15'
        }`}
      >
        {/* Leading Status / Search Icon */}
        <div className="flex items-center justify-center w-4 h-4 shrink-0 text-zinc-400" aria-hidden="true">
          {askAiActive ? (
            <Sparkles size={13} className="text-violet-400 animate-pulse" />
          ) : !isFocused && isHttps && inputValue === activeTab?.url ? (
            <Lock size={12} className="text-emerald-400/80" />
          ) : (
            <Search size={13} className="text-zinc-400" />
          )}
        </div>

        <input
          id="aria-address"
          ref={inputRef}
          type="text"
          value={inputValue}
          disabled={disabled}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            setIsFocused(true);
            if (!disabled) inputRef.current?.select();
          }}
          onBlur={() => setIsFocused(false)}
          aria-label={askAiActive ? 'Ask Aria' : 'Address bar and search'}
          placeholder={
            disabled
              ? 'Address bar locked while agent is running...'
              : askAiActive
                ? 'Ask Aria anything... (Enter to submit)'
                : 'Search or enter URL... (Ctrl+Enter to Ask Aria)'
          }
          title={disabled ? 'Address bar locked while agent is running. Pause agent to navigate.' : undefined}
          className={`w-full min-w-0 bg-transparent border-0 py-1 text-[13px] text-zinc-100 outline-none placeholder-zinc-500 font-sans ${
            disabled ? 'cursor-not-allowed text-zinc-500' : ''
          }`}
        />

        {/* Clear Button */}
        {inputValue && !disabled && (
          <MagneticButton
            type="button"
            onClick={() => {
              setInputValue('');
              setAskAiActive(false);
              inputRef.current?.focus();
            }}
            aria-label="Clear address bar"
            title="Clear"
            className="w-6 h-6 flex items-center justify-center rounded-full text-zinc-500 hover:text-zinc-200 hover:bg-[#292a33]/70 cursor-pointer transition-colors shrink-0"
          >
            <X size={12} />
          </MagneticButton>
        )}

        {isFocused && (
          <kbd className="hidden md:inline shrink-0 mr-2 text-[11px] text-zinc-400">
            {askAiActive ? 'Ask Aria' : 'Ctrl + Enter for Aria'}
          </kbd>
        )}
      </div>

      {/* Autocomplete suggestions dropdown */}
      {showSuggestions && suggestions.length > 0 && (
        <div
          role="listbox"
          aria-label="Address bar suggestions"
          className="absolute left-0 right-0 mt-1.5 bg-[#14151b] border border-[#292a33] rounded-2xl shadow-2xl overflow-hidden z-[9999] max-h-64 overflow-y-auto py-1"
        >
          {suggestions.map((s, idx) => {
            const isSelected = idx === suggestionIdx;
            return (
              <div
                key={`${s.type}-${s.url}-${idx}`}
                role="option"
                aria-selected={isSelected}
                onClick={() => handleSelectSuggestion(s.url)}
                onMouseEnter={() => setSuggestionIdx(idx)}
                className={`flex items-center gap-2.5 px-3.5 py-2 text-xs cursor-pointer border-l-2 transition-all ${
                  isSelected
                    ? 'bg-[#1c1e27] border-violet-400 text-zinc-100'
                    : 'border-transparent text-zinc-400 hover:bg-[#1a1b23] hover:text-zinc-200'
                }`}
              >
                <div className="text-zinc-500 shrink-0" aria-hidden="true">
                  {s.type === 'bookmark' ? (
                    <Bookmark size={12} className="text-amber-400" />
                  ) : (
                    <History size={12} />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate text-zinc-200 text-xs">{s.title}</div>
                  <div className="text-[10px] text-zinc-500 truncate">{s.url}</div>
                </div>
                <ArrowRight
                  size={12}
                  aria-hidden="true"
                  className={`shrink-0 transition-opacity ${isSelected ? 'opacity-100 text-violet-400' : 'opacity-0'}`}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
