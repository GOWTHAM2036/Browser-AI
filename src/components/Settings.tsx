import { MagneticButton } from './MagneticButton';
import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useBrowserStore } from '../store/browserStore';
import { saveApiKey, getApiKey, deleteApiKey, providers, getActiveProvider, previewCustomModels } from '../services/ai';
import { geminiModels } from '../services/gemini';
import { apiBaseUrl, nvidiaBaseUrl } from '../services/modelCatalog';
import { dbClearHistory, dbClearTabs } from '../services/db';
import { Settings, Cpu, Palette, Shield, Keyboard, Check, AlertCircle, RefreshCw, Camera, Mic, Video, Volume2, Eye, EyeOff } from 'lucide-react';

const sections = [
  { id: 'general', label: 'General', icon: Settings },
  { id: 'ai', label: 'AI Providers', icon: Cpu },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'privacy', label: 'Privacy & Security', icon: Shield },
  { id: 'shortcuts', label: 'Keyboard Shortcuts', icon: Keyboard },
] as const;

export const SettingsUI: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { settings, updateSettings } = useBrowserStore();

  const [activeTab, setActiveTab] = useState<typeof sections[number]['id']>('general');
  const dialog = React.useRef<HTMLDialogElement>(null);

  React.useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const navigation = React.useRef<HTMLElement>(null);
  const highlight = React.useRef<HTMLSpanElement>(null);

  React.useLayoutEffect(() => {
    const nav = navigation.current!;
    const marker = highlight.current!;
    const selected = nav.querySelector<HTMLButtonElement>('button[aria-current="page"]')!;

    // Use the stationary button bounds, independent of the magnetic label.
    const align = () => {
      const parent = nav.getBoundingClientRect();
      const button = selected.getBoundingClientRect();
      const x = button.left - parent.left + nav.scrollLeft;
      const y = button.top - parent.top + nav.scrollTop;
      marker.style.transform = `translate(${x}px, ${y}px)`;
      marker.style.width = `${button.width}px`;
      marker.style.height = `${button.height}px`;
    };

    align();
    const observer = new ResizeObserver(align);
    observer.observe(nav);
    nav.querySelectorAll('button').forEach(button => observer.observe(button));
    return () => observer.disconnect();
  }, [activeTab]);

  const [notification, setNotification] = useState<{ type: 'success' | 'error', message: string } | null>(null);

  const closeSettings = () => {
    const element = dialog.current;
    if (!element || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onClose();
      return;
    }
    if (element.dataset.closing) return;
    element.dataset.closing = 'true';
    const exit = element.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 130, easing: 'ease-in', fill: 'forwards'
    });
    exit.onfinish = onClose;
    exit.oncancel = onClose;
  };

  // Auto-dismiss notifications
  useEffect(() => {
    if (notification) {
      const timer = setTimeout(() => setNotification(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [notification]);

  // AI Connection Test State
  const [selectedProviderId, setSelectedProviderId] = useState(settings.aiProvider || 'openrouter');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [customUrlInput, setCustomUrlInput] = useState('');
  const [fallbackModel, setFallbackModel] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState(settings.aiModel || '');
  
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [testError, setTestError] = useState('');

  // Media Permissions Test State
  const [mediaTesting, setMediaTesting] = useState(false);
  const [mediaStatus, setMediaStatus] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = React.useRef<MediaStream | null>(null);

  const startMediaTest = async (mode: 'both' | 'video' | 'audio' = 'both') => {
    setMediaTesting(true);
    setMediaStatus(`Requesting ${mode === 'both' ? 'Camera & Microphone' : mode === 'video' ? 'Camera' : 'Microphone'} access...`);
    setMediaError(null);
    try {
      const constraints = {
        video: mode === 'both' || mode === 'video',
        audio: mode === 'both' || mode === 'audio'
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      mediaStreamRef.current = stream;
      if (videoRef.current && (mode === 'both' || mode === 'video')) {
        videoRef.current.srcObject = stream;
      }
      setMediaStatus(`${mode === 'both' ? 'Camera & Microphone' : mode === 'video' ? 'Camera' : 'Microphone'} access granted successfully!`);
    } catch (err: any) {
      const name = err.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || err.message?.includes('Permission denied')) {
        setMediaError('PERMISSION_DECLINED');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setMediaError('NO_DEVICE_FOUND');
      } else {
        setMediaError(err.message || String(err));
      }
      setMediaStatus(null);
      setMediaTesting(false);
    }
  };

  const stopMediaTest = () => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => track.stop());
      mediaStreamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setMediaTesting(false);
    setMediaStatus(null);
    setMediaError(null);
  };

  const handleResetPermissions = async () => {
    try {
      stopMediaTest();
      await invoke('reset_media_permissions');
      setNotification({ type: 'success', message: 'Saved permission decisions reset! Click Test Camera & Mic to re-prompt.' });
      setMediaError(null);
      setMediaStatus('Permission cache cleared. Click "Test Camera & Mic" to request permission again.');
    } catch (e: any) {
      setNotification({ type: 'error', message: 'Failed to reset permissions: ' + (e.message || String(e)) });
    }
  };

  useEffect(() => {
    return () => {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach(track => track.stop());
      }
    };
  }, []);

  const requestId = React.useRef(0);
  const [loadingKey, setLoadingKey] = useState(true);
  const [query, setQuery] = useState('');
  const filteredModels = availableModels.filter(id => id.toLowerCase().includes(query.trim().toLowerCase()));

  const clearCatalog = () => {
    requestId.current++;
    setAvailableModels([]);
    setSelectedModel('');
    setFallbackModel('');
    setQuery('');
    setTestStatus('idle');
    setTestError('');
  };

  const loadModels = async (providerId: string, base: string, key: string, initial = false) => {
    const id = ++requestId.current;
    setTestStatus('testing');
    setTestError('');
    try {
      const provider = await getActiveProvider(providerId);
      if (!provider) throw new Error('Unknown provider.');
      const models = providerId === 'custom'
        ? await previewCustomModels(base, key)
        : providerId === 'gemini' ? await geminiModels(key) : await provider.listModels();
      if (id !== requestId.current) return;
      if (!models.length) throw new Error('No models available. Check the provider or enter a model ID.');
      setAvailableModels(models);
      setQuery('');
      setSelectedModel(current => {
        if (providerId === 'gemini' && !models.includes(current.replace(/^models\//, ''))) return models[0];
        return current || (providerId === 'custom' ? '' : models[0]);
      });
      setTestStatus(initial ? 'idle' : 'success');
    } catch (error) {
      if (id !== requestId.current) return;
      setAvailableModels([]);
      setTestStatus('error');
      setTestError(error instanceof Error ? error.message : 'Could not load models.');
    }
  };

  useEffect(() => {
    let active = true;
    clearCatalog();
    setLoadingKey(true);
    setApiKeyInput('');
    setShowApiKey(false);
    const base = selectedProviderId === 'custom' ? localStorage.getItem('aria_custom_url') || '' : '';
    setCustomUrlInput(base);
    if (selectedProviderId === 'custom') setFallbackModel(settings.customFallbackModel || '');
    setSelectedModel(selectedProviderId === settings.aiProvider ? settings.aiModel || '' : '');
    getApiKey(selectedProviderId).then(value => {
      if (!active) return;
      setApiKeyInput(value || '');
      setLoadingKey(false);
      if ((selectedProviderId !== 'custom' || base) && (selectedProviderId !== 'gemini' || value)) void loadModels(selectedProviderId, base, value || '', true);
    });
    return () => { active = false; requestId.current++; };
  }, [selectedProviderId]);

  const changeEndpoint = (base: string) => {
    clearCatalog();
    setCustomUrlInput(base);
    setApiKeyInput('');
  };

  const handleSaveAISettings = async () => {
    try {
      const base = selectedProviderId === 'custom' ? apiBaseUrl(customUrlInput) : '';
      if (!selectedModel.trim()) throw new Error('Select a model or enter its ID first.');
      if (apiKeyInput.trim()) {
        await saveApiKey(selectedProviderId, apiKeyInput.trim());
      } else {
        await deleteApiKey(selectedProviderId);
      }

      if (selectedProviderId === 'custom') {
        localStorage.setItem('aria_custom_url', base);
      }

      updateSettings({
        aiProvider: selectedProviderId,
        aiModel: selectedModel.trim(),
        ...(selectedProviderId === 'custom' && {
          customFallbackModel: fallbackModel.trim() === selectedModel.trim() ? '' : fallbackModel.trim()
        })
      });
      setNotification({ type: 'success', message: 'AI configuration saved successfully.' });
    } catch (e: any) {
      setNotification({ type: 'error', message: `Failed to save: ${e.message}` });
    }
  };

  const handleClearBrowsingData = async () => {
    if (confirm('Are you sure you want to clear all history and tab sessions?')) {
      await dbClearHistory();
      await dbClearTabs();
      setNotification({ type: 'success', message: 'Browsing data cleared successfully. Restarting session...' });
      setTimeout(() => {
        window.location.reload();
      }, 1000);
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-label="Aria Browser Settings"
      onCancel={event => {
        event.preventDefault();
        closeSettings();
      }}
      className="settings-dialog fixed inset-0 m-0 w-full h-full max-w-none max-h-none bg-[#0d0e12] open:flex flex-col text-slate-200 select-none"
    >
      {/* Top Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-[#292a33] bg-[#14151b]">
        <div className="flex items-center gap-2 font-bold text-sm text-white">
          <Settings size={18} className="text-violet-400" />
          Aria Browser Settings
        </div>
        <MagneticButton
          onClick={closeSettings}
          className="px-4 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-semibold cursor-pointer"
        >
          Close Settings
        </MagneticButton>
      </div>

      {/* Toast Notification Banner */}
      {notification && (
        <div className={`motion-pop px-6 py-2.5 text-xs font-semibold transition-all duration-300 flex items-center justify-between border-b ${
          notification.type === 'success' 
            ? 'bg-green-950/40 text-green-400 border-green-800/50' 
            : 'bg-red-950/40 text-red-400 border-red-800/50'
        }`}>
          <span>{notification.message}</span>
          <MagneticButton
            onClick={() => setNotification(null)}
            className="text-slate-400 hover:text-slate-200 cursor-pointer font-bold ml-2"
          >
            ✕
          </MagneticButton>
        </div>
      )}

      <div className="flex-1 min-h-0 flex max-[1180px]:flex-col w-full max-w-[784px] mx-auto py-6 max-[1180px]:py-2">
        <nav
          ref={navigation}
          aria-label="Settings sections"
          className="relative isolate shrink-0 w-56 overflow-y-auto p-3 flex flex-col gap-1 max-[1180px]:w-full max-[1180px]:flex-row max-[1180px]:justify-center max-[1180px]:flex-wrap max-[1180px]:gap-0"
        >
          <span
            ref={highlight}
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 -z-10 rounded-lg bg-violet-400/15 motion-safe:transition-[transform,width,height] motion-safe:duration-300 motion-safe:ease-[cubic-bezier(.22,1,.36,1)]"
          />
          {sections.map(({ id, label, icon: Icon }, index) => (
            <MagneticButton
              type="button"
              key={id}
              id={`section-${id}`}
              aria-current={activeTab === id ? 'page' : undefined}
              onClick={() => setActiveTab(id)}
              onKeyDown={event => {
                const moves: Record<string, number> = {
                  ArrowDown: index + 1, ArrowRight: index + 1,
                  ArrowUp: index - 1, ArrowLeft: index - 1,
                  Home: 0, End: sections.length - 1,
                };
                const next = moves[event.key];
                if (next === undefined) return;
                event.preventDefault();
                const section = sections[(next + sections.length) % sections.length];
                setActiveTab(section.id);
                document.getElementById(`section-${section.id}`)?.focus();
              }}
              className="shrink-0 w-full max-[1180px]:w-auto flex items-center gap-2.5 px-3 py-3 text-[13px] rounded-lg text-left cursor-pointer text-zinc-400 hover:text-white hover:not-[aria-current]:bg-white/5 aria-[current=page]:text-violet-200"
            >
              <Icon size={16} aria-hidden="true" />
              {label}
            </MagneticButton>
          ))}
        </nav>

        <section key={activeTab} aria-labelledby={`section-${activeTab}`}
          className="flex-1 min-w-0 overflow-y-auto p-6 rounded-2xl bg-[#14151b] border border-[#292a33]">
          {activeTab === 'general' && (
            /* ================= GENERAL ================= */
            <div className="space-y-6 text-left">
              <h2 className="text-sm font-bold text-white uppercase tracking-wider mb-4">General Settings</h2>
              
              {/* Homepage */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-slate-300">Browser Homepage</label>
                <input
                  type="text"
                  value={settings.homepage}
                  onChange={(e) => updateSettings({ homepage: e.target.value })}
                  placeholder="https://example.com"
                  className="bg-[#0b0f19] border border-slate-700 rounded-lg py-2 px-3 text-xs outline-none focus:border-blue-500 max-w-md"
                />
              </div>

              {/* Search Engine */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-slate-300">Default Search Engine</label>
                <select
                  value={settings.defaultSearchEngine}
                  onChange={(e) => updateSettings({ defaultSearchEngine: e.target.value as any })}
                  className="bg-[#0b0f19] border border-slate-700 rounded-lg py-2 px-3 text-xs outline-none focus:border-blue-500 max-w-md cursor-pointer"
                >
                  <option value="google">Google</option>
                  <option value="duckduckgo">DuckDuckGo</option>
                  <option value="brave">Brave Search</option>
                </select>
              </div>

              {/* Startup Behavior */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-slate-300">On Startup</label>
                <div className="space-y-2 mt-1">
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="radio"
                      name="startup"
                      checked={settings.startupBehavior === 'newtab'}
                      onChange={() => updateSettings({ startupBehavior: 'newtab' })}
                      className="cursor-pointer"
                    />
                    Open new tab page
                  </label>
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="radio"
                      name="startup"
                      checked={settings.startupBehavior === 'restore'}
                      onChange={() => updateSettings({ startupBehavior: 'restore' })}
                      className="cursor-pointer"
                    />
                    Restore session tabs
                  </label>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'ai' && (
            /* ================= AI CONFIGS ================= */
            <div className="space-y-6 text-left">
              <h2 className="text-sm font-bold text-white uppercase tracking-wider mb-4">AI Integration Setup</h2>

              <fieldset className="rounded-xl border border-zinc-700 p-4 space-y-3 text-sm">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={!!settings.visionFallback}
                    onChange={event => updateSettings({ visionFallback: event.target.checked })} />
                  Ask to use vision when the browser agent gets stuck
                </label>
                <p className="text-xs leading-relaxed text-zinc-400">
                  OpenAI or OpenRouter only. Each approved request shares the visible tab image,
                  including private content, with the selected provider and model.
                  Aria does not save these images. Up to three screenshots per task.
                </p>
                {settings.visionFallback && !['openai', 'openrouter'].includes(selectedProviderId) ? (
                  <p className="text-xs text-amber-300">Vision is inactive for this provider. Aria will use page text and controls.</p>
                ) : settings.visionFallback && (
                  <label className="block text-xs">
                    Vision model ID (optional)
                    <input className="mt-2 block w-full rounded-lg border border-zinc-700 p-2"
                      placeholder="Use the active model if it supports images"
                      value={settings.visionModel || ''}
                      onChange={event => updateSettings({ visionModel: event.target.value.trim() })} />
                  </label>
                )}
              </fieldset>

              {/* Provider Selector */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-slate-300">Choose AI Provider</label>
                <select
                  value={selectedProviderId}
                  onChange={(e) => {
                    setSelectedProviderId(e.target.value);
                    setTestStatus('idle');
                    setTestError('');
                  }}
                  className="bg-[#0b0f19] border border-slate-700 rounded-lg py-2 px-3 text-xs outline-none focus:border-blue-500 max-w-md cursor-pointer"
                >
                  {providers.map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>

              {/* Custom Base URL */}
              {selectedProviderId === 'custom' && (
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-semibold text-slate-300">OpenAI-Compatible Base URL</label>
                  <input
                    type="text"
                    value={customUrlInput}
                    disabled={loadingKey}
                    onChange={(e) => changeEndpoint(e.target.value)}
                    placeholder="https://localhost:1234/v1"
                    className="bg-[#0b0f19] border border-slate-700 rounded-lg py-2 px-3 text-xs outline-none focus:border-blue-500 max-w-md"
                  />
                  <button type="button" disabled={loadingKey} onClick={() => changeEndpoint(nvidiaBaseUrl)}
                    className="self-start text-xs text-violet-300 hover:underline disabled:opacity-50">
                    Use NVIDIA API · {nvidiaBaseUrl}
                  </button>
                  <span className="text-[11px] text-slate-400">Changing the URL clears the key in this form. Enter the key for the new endpoint.</span>
                </div>
              )}

              {/* API Key Input */}
              {selectedProviderId !== 'ollama' && selectedProviderId !== 'lm_studio' && (
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-semibold text-slate-300">API Access Key</label>
                  <div className="relative max-w-md">
                    <input
                      type={showApiKey ? "text" : "password"}
                      value={apiKeyInput}
                      disabled={loadingKey}
                      onChange={(e) => {
                        setApiKeyInput(e.target.value);
                        if (selectedProviderId === 'custom' || selectedProviderId === 'gemini') clearCatalog();
                      }}
                      placeholder={`Enter ${selectedProviderId} API key...`}
                      className="w-full bg-[#0b0f19] border border-slate-700 rounded-lg py-2 pl-3 pr-10 text-xs outline-none focus:border-blue-500 font-mono text-slate-200"
                    />
                    <MagneticButton
                      type="button"
                      onClick={() => setShowApiKey(!showApiKey)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 p-1 cursor-pointer"
                      title={showApiKey ? "Hide API Key" : "Show API Key"}
                    >
                      {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                    </MagneticButton>
                  </div>
                  <span className="text-[10px] text-slate-500">
                    Only Save Configuration applies your provider, key and model.
                  </span>
                </div>
              )}

              <div className="flex flex-col gap-2 max-w-md">
                <div className="flex items-center justify-between">
                  <label htmlFor="aria-model" className="text-xs font-semibold text-slate-300">Select Model</label>
                  <span aria-live="polite" className="text-xs text-slate-400">
                    {testStatus === 'testing' ? 'Loading…' : availableModels.length + ' models'}
                  </span>
                </div>
                {availableModels.length > 8 && (
                  <input type="search" aria-label="Filter models" placeholder="Search models" value={query}
                    onChange={event => setQuery(event.target.value)}
                    className="bg-[#0b0f19] border border-slate-700 rounded-lg py-2 px-3 text-xs" />
                )}
                <select id="aria-model" value={filteredModels.includes(selectedModel) ? selectedModel : ''}
                  disabled={!filteredModels.length}
                  onChange={event => { setSelectedModel(event.target.value); setQuery(''); }}
                  className="w-full bg-[#0b0f19] border border-slate-700 rounded-lg py-2 px-3 text-xs cursor-pointer disabled:opacity-70">
                  <option value="" disabled>{filteredModels.length ? 'Choose a model' :
                    query ? 'No matches' : testStatus === 'testing' ? 'Loading models…' : 'Load models or enter an ID below'}</option>
                  {filteredModels.map(model => <option key={model} value={model}>{model}</option>)}
                </select>
                {selectedProviderId === 'gemini' && settings.aiProvider === 'gemini' && availableModels.length > 0 &&
                  !availableModels.includes(settings.aiModel.replace(/^models\//, '')) && (
                    <p className="text-xs text-amber-300">Your saved model is unavailable. Choose a listed model and save to replace it.</p>
                  )}
                <label htmlFor="aria-model-id" className="text-xs text-slate-400">Model ID</label>
                <input id="aria-model-id" value={selectedModel} placeholder="Enter a model ID manually"
                  onChange={event => setSelectedModel(event.target.value)}
                  className="bg-[#0b0f19] border border-slate-700 rounded-lg py-2 px-3 text-xs font-mono" />
              </div>

              {selectedProviderId === 'custom' && (
                <div className="flex flex-col gap-2 max-w-md">
                  <label htmlFor="aria-backup-model" className="text-xs font-semibold text-slate-300">Backup model (optional)</label>
                  <input id="aria-backup-model" list="aria-backup-options" value={fallbackModel}
                    placeholder="Retry the same model" aria-describedby="aria-backup-help"
                    onChange={event => setFallbackModel(event.target.value)}
                    className="bg-[#0b0f19] border border-slate-700 rounded-lg py-2 px-3 text-xs font-mono" />
                  <datalist id="aria-backup-options">
                    {availableModels.filter(id => id !== selectedModel).map(id => <option key={id} value={id} />)}
                  </datalist>
                  <p id="aria-backup-help" className="text-xs text-slate-400">
                    If the server is busy, Aria retries once on this endpoint. Choose another model or enter its ID.
                    The browser agent keeps a successful backup for the rest of the task. Pricing may differ.
                  </p>
                </div>
              )}

              {/* Controls */}
              <div className="flex items-center gap-3 mt-4">
                <MagneticButton
                  onClick={() => loadModels(selectedProviderId, customUrlInput, apiKeyInput)}
                  disabled={loadingKey || testStatus === 'testing'}
                  className="px-4 py-2 bg-[#1e293b] hover:bg-slate-800 border border-slate-700 rounded-lg text-xs font-semibold cursor-pointer flex items-center gap-1.5 text-white"
                >
                  {testStatus === 'testing' && <RefreshCw size={12} className="animate-spin" />}
                  {selectedProviderId === 'custom' ? 'Load Models' : 'Refresh Models'}
                </MagneticButton>

                <MagneticButton
                  onClick={handleSaveAISettings}
                  disabled={loadingKey || testStatus === 'testing' || !selectedModel.trim()}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-lg text-xs font-semibold text-white cursor-pointer"
                >
                  Save Configuration
                </MagneticButton>
              </div>

              {/* Test Status Banner */}
              {testStatus === 'success' && (
                <div className="flex items-center gap-2 p-3 bg-green-950/30 border border-green-900 rounded-lg max-w-md text-xs text-green-400">
                  <Check size={14} className="text-green-500" />
                  Loaded {availableModels.length} models. Select one above and save.
                </div>
              )}

              {testStatus === 'error' && (
                <div className="flex items-start gap-2 p-3 bg-red-950/30 border border-red-900 rounded-lg max-w-md text-xs text-red-400">
                  <AlertCircle size={14} className="text-red-500 mt-0.5 shrink-0" />
                  <div>
                    <span className="font-bold block mb-0.5">Could not load models</span>
                    <span className="text-[10px] text-red-350">{testError}</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'appearance' && (
            /* ================= APPEARANCE ================= */
            <div className="space-y-6 text-left">
              <h2 className="text-sm font-bold text-white uppercase tracking-wider mb-4">Appearance Settings</h2>

              {/* Theme Selector */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-slate-300">Theme Preference</label>
                <select
                  value={settings.theme}
                  onChange={(e) => updateSettings({ theme: e.target.value as any })}
                  className="bg-[#0b0f19] border border-slate-700 rounded-lg py-2 px-3 text-xs outline-none focus:border-blue-500 max-w-md cursor-pointer"
                >
                  <option value="light">Light Mode</option>
                  <option value="dark">Dark Mode</option>
                  <option value="system">System Preference</option>
                </select>
              </div>

              {/* Sidebar Alignment */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-slate-300">AI Side Panel Position</label>
                <select
                  value={settings.sidebarPosition}
                  onChange={(e) => updateSettings({ sidebarPosition: e.target.value as any })}
                  className="bg-[#0b0f19] border border-slate-700 rounded-lg py-2 px-3 text-xs outline-none focus:border-blue-500 max-w-md cursor-pointer"
                >
                  <option value="left">Left Side</option>
                  <option value="right">Right Side</option>
                </select>
              </div>
            </div>
          )}

          {activeTab === 'privacy' && (
            /* ================= PRIVACY ================= */
            <div className="space-y-6 text-left">
              <h2 className="text-sm font-bold text-white uppercase tracking-wider mb-4">Privacy & Security</h2>

              {/* Tracking protection */}
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="tracking"
                  checked={settings.trackingProtection}
                  onChange={(e) => updateSettings({ trackingProtection: e.target.checked })}
                  className="w-4 h-4 cursor-pointer"
                />
                <label htmlFor="tracking" className="text-xs font-semibold text-slate-350 cursor-pointer">
                  Enable Trackers and Ad Blocking Protection (Recommended)
                </label>
              </div>

              {/* Camera & Microphone Media Permissions */}
              <div className="flex flex-col gap-3 pt-4 border-t border-slate-800">
                <div className="flex items-center gap-2">
                  <Camera size={16} className="text-purple-400" />
                  <Mic size={16} className="text-blue-400" />
                  <label className="text-xs font-bold text-white">Camera & Microphone Access</label>
                </div>
                <p className="text-[10px] text-slate-400 leading-relaxed max-w-md">
                  Websites and web apps loaded in Aria can access your camera and microphone via WebRTC / MediaDevices APIs. Access is granted per site prompt on HTTPS origins.
                </p>

                {/* Media Hardware Tester */}
                <div className="p-3 bg-[#0b0f19] border border-slate-800 rounded-xl space-y-3 max-w-md">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                      <Video size={13} className="text-emerald-400" /> Hardware Test
                    </span>
                    {!mediaTesting ? (
                      <MagneticButton
                        onClick={() => startMediaTest('both')}
                        className="px-3 py-1.5 bg-purple-600 hover:bg-purple-500 rounded-lg text-[11px] font-semibold text-white cursor-pointer transition-all flex items-center gap-1"
                      >
                        <Camera size={12} /> Test Camera & Mic
                      </MagneticButton>
                    ) : (
                      <MagneticButton
                        onClick={stopMediaTest}
                        className="px-3 py-1.5 bg-red-600 hover:bg-red-500 rounded-lg text-[11px] font-semibold text-white cursor-pointer transition-all"
                      >
                        Stop Test
                      </MagneticButton>
                    )}
                  </div>

                  {/* Video Live Preview Box */}
                  {mediaTesting && (
                    <div className="relative rounded-lg overflow-hidden bg-black border border-slate-700 aspect-video flex items-center justify-center">
                      <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        className="w-full h-full object-cover"
                      />
                      <div className="absolute bottom-2 left-2 flex items-center gap-1.5 bg-black/70 px-2 py-1 rounded text-[10px] text-emerald-400 font-mono">
                        <Volume2 size={12} className="animate-pulse" /> Live Stream Active
                      </div>
                    </div>
                  )}

                  {mediaStatus && (
                    <div className="text-[10px] text-emerald-400 font-mono bg-emerald-950/30 p-2 rounded border border-emerald-900/40">
                      {mediaStatus}
                    </div>
                  )}

                  {mediaError && mediaError === 'PERMISSION_DECLINED' && (
                    <div className="p-3 bg-amber-950/30 border border-amber-800/60 rounded-lg text-amber-200 text-xs space-y-2">
                      <div className="font-bold flex items-center gap-1.5 text-amber-400">
                        <AlertCircle size={14} /> Camera / Mic Permission Declined
                      </div>
                      <p className="text-[11px] leading-relaxed text-amber-300">
                        Permission was declined when prompted. Click below to request permission again or enable access in Windows/OS Settings.
                      </p>
                      
                      <div className="flex items-center gap-2 pt-1 flex-wrap">
                        <MagneticButton
                          onClick={handleResetPermissions}
                          className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-slate-950 rounded-lg text-[11px] font-bold cursor-pointer transition-all flex items-center gap-1"
                        >
                          <RefreshCw size={12} /> Reset Saved Permission & Re-prompt
                        </MagneticButton>
                        <MagneticButton
                          onClick={() => startMediaTest('video')}
                          className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-lg text-[11px] font-semibold cursor-pointer transition-all"
                        >
                          Camera Only
                        </MagneticButton>
                        <MagneticButton
                          onClick={() => startMediaTest('audio')}
                          className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-lg text-[11px] font-semibold cursor-pointer transition-all"
                        >
                          Mic Only
                        </MagneticButton>
                      </div>

                      <div className="text-[10px] text-slate-400 border-t border-amber-900/50 pt-2 space-y-1">
                        <div className="font-bold text-slate-300">Windows OS Permission Reset:</div>
                        <div>1. Open Windows <b>Settings</b> → <b>Privacy & security</b> → <b>Camera</b> (and <b>Microphone</b>).</div>
                        <div>2. Ensure <i>"Let desktop apps access your camera"</i> is turned <b>ON</b>.</div>
                      </div>
                    </div>
                  )}

                  {mediaError && mediaError !== 'PERMISSION_DECLINED' && (
                    <div className="text-[10px] text-red-400 font-mono bg-red-950/30 p-2 rounded border border-red-900/40">
                      {mediaError}
                    </div>
                  )}
                </div>
              </div>

              {/* Clear data */}
              <div className="flex flex-col gap-2 pt-4 border-t border-slate-800">
                <label className="text-xs font-bold text-white">Clear Browsing Cache & History</label>
                <p className="text-[10px] text-slate-500 leading-normal max-w-md">
                  This action clears all browser search autocomplete lines, history entries, and active tab profiles.
                </p>
                <MagneticButton
                  onClick={handleClearBrowsingData}
                  className="px-4 py-2 bg-red-650 hover:bg-red-550 border border-red-900 rounded-lg text-xs font-semibold text-white max-w-max cursor-pointer mt-1"
                >
                  Clear Browsing Data
                </MagneticButton>
              </div>
            </div>
          )}

          {activeTab === 'shortcuts' && (
            /* ================= SHORTCUTS ================= */
            <div className="space-y-6 text-left">
              <h2 className="text-sm font-bold text-white uppercase tracking-wider mb-4">Keyboard Shortcuts</h2>
              
              <div className="border border-slate-850 rounded-xl overflow-hidden bg-slate-900/10">
                <table className="w-full text-xs text-slate-300">
                  <thead>
                    <tr className="bg-slate-900/50 border-b border-slate-800 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      <th className="py-2.5 px-4 text-left">Command Action</th>
                      <th className="py-2.5 px-4 text-left">Keyboard Shortcut Mapping</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50">
                    <tr>
                      <td className="py-2.5 px-4">Create New Tab</td>
                      <td className="py-2.5 px-4"><kbd className="border border-slate-700 bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">Ctrl + T</kbd> or <kbd className="border border-slate-700 bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">Cmd + T</kbd></td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4">Close Active Tab</td>
                      <td className="py-2.5 px-4"><kbd className="border border-slate-700 bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">Ctrl + W</kbd> or <kbd className="border border-slate-700 bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">Cmd + W</kbd></td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4">Focus Omnibox Address Input</td>
                      <td className="py-2.5 px-4"><kbd className="border border-slate-700 bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">Ctrl + L</kbd> or <kbd className="border border-slate-700 bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">Cmd + L</kbd></td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4">Reload Active Page</td>
                      <td className="py-2.5 px-4"><kbd className="border border-slate-700 bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">Ctrl + R</kbd> or <kbd className="border border-slate-700 bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">Cmd + R</kbd></td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4">Toggle AI Assistant Sidebar</td>
                      <td className="py-2.5 px-4"><kbd className="border border-slate-700 bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">Ctrl + Shift + A</kbd> or <kbd className="border border-slate-700 bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">Cmd + Shift + A</kbd></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </div>
    </dialog>
  );
};
