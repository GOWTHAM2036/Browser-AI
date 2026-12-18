import { MagneticButton } from './MagneticButton';
import React, { useState, useEffect, useRef } from 'react';
import { useBrowserStore } from '../store/browserStore';
import { listen, Event as TauriEvent } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { Bug, X, Settings as SettingsIcon } from 'lucide-react';
import { AriaMark } from './AriaMark';
import { PanelFrame } from './sidepanel/PanelFrame';
import { getActiveProvider, getApiKey } from '../services/ai';
import { dbGetChatHistory, dbAddChatMessage, dbClearChatHistory } from '../services/db';
import { Message, AgentStepItem, AgentMessageData } from '../types';
import { runAgentLoop } from '../services/agent/agentLoop';
import { runAutoQuizSolver } from '../services/agent/quizSolver';
import { globalAgentStateMachine } from '../services/agent/executionStateMachine';
import { useAgentExecutionStore } from '../store/agentExecutionStore';
import { finishMessage, restoreMessage } from '../services/agent/messageState';
import 'highlight.js/styles/github-dark.css';

// Sub-components
import { SidePanelChat } from './sidepanel/SidePanelChat';
import { AgentDebug } from './sidepanel/AgentDebug';

export function detectUserIntent(query: string): { 
  type: 'agent' | 'intel' | 'chat' | 'quiz'; 
  goal?: string; 
  intelMode?: 'summarize' | 'translate' | 'facts'; 
  targetLang?: string; 
} {
  const lower = query.trim().toLowerCase();

  // 0. Dedicated Quiz & Assessment Auto-Solver Intent
  if (
    lower.includes('solve quiz') ||
    lower.includes('auto solve') ||
    lower.includes('solve test') ||
    lower.includes('solve assessment') ||
    lower.includes('answer all questions') ||
    lower.includes('answer questions') ||
    lower.includes('solve questions') ||
    lower.includes('solve mcq') ||
    lower.includes('solve mcqs') ||
    lower.includes('/quiz') ||
    lower.includes('/solve')
  ) {
    return { type: 'quiz', goal: query.trim() };
  }

  // 1. Page Intelligence Intent
  if (
    lower.startsWith('summarize') || 
    lower.startsWith('summary') || 
    lower === 'tldr' || 
    lower.includes('summarize this page') || 
    lower.includes('give me a summary')
  ) {
    return { type: 'intel', intelMode: 'summarize' };
  }

  if (
    lower.includes('key points') || 
    lower.includes('key facts') || 
    lower.includes('main takeaways') || 
    lower.includes('extract facts') ||
    lower.includes('bullet points')
  ) {
    return { type: 'intel', intelMode: 'facts' };
  }

  if (lower.includes('translate')) {
    const langMatch = query.match(/translate\s+(?:this\s+page\s+)?(?:to\s+|into\s+)?([A-Za-z]+)/i);
    const targetLang = langMatch ? langMatch[1] : 'Spanish';
    return { type: 'intel', intelMode: 'translate', targetLang };
  }

  // 2. Direct URL or Domain presence is an agent navigation/task
  if (/https?:\/\/|[a-zA-Z0-9.-]+\.(?:com|org|net|in|io|ai|app|edu|gov|co|dev|me|site|xyz)/i.test(query)) {
    return { type: 'agent', goal: query.trim() };
  }

  // 3. Browser Action / Task / Automation Intent
  const actionKeywords = [
    'click', 'type', 'search', 'navigate', 'go to', 'fill out', 'fill',
    'press', 'scroll', 'open', 'buy', 'order', 'book', 'login', 'log in',
    'sign in', 'signin', 'signup', 'sign up', 'register', 'submit', 'find on page',
    'find', 'select', 'choose', 'pick', 'answer', 'solve', 'complete',
    'take', 'do', 'mcq', 'mcqs', 'quiz', 'test', 'exam', 'question', 'questions',
    'form', 'survey', 'play', 'watch', 'listen', 'stream', 'download',
    'visit', 'close tab', 'refresh', 'reload', 'enter', 'check', 'uncheck',
    'toggle', 'help me', 'can you', 'please', 'browse', 'start'
  ];

  const isAction = actionKeywords.some(keyword => lower.includes(keyword));
  if (isAction) {
    return { type: 'agent', goal: query.trim() };
  }

  // 4. Q&A / General Conversation
  return { type: 'chat' };
}

export const SidePanel: React.FC = () => {
  const {
    activeTabId,
    settings,
    sidebarOpen,
    setSidebarOpen,
    navigateActiveTab,
    addTab,
    setActiveTabId
  } = useBrowserStore();

  // Single Chat Stream State
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const isAgentRunning = useAgentExecutionStore(state => state.runId !== null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showDebugDrawer, setShowDebugDrawer] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Agent Developer Debug Panel State
  const [debugRawLlm, setDebugRawLlm] = useState('');
  const [debugParsedJson, setDebugParsedJson] = useState<any>(null);
  const [debugErrors, setDebugErrors] = useState<string[]>([]);

  // Keep the originating conversation visible while the agent switches tabs.
  const [conversationTab, setConversationTab] = useState(activeTabId);
  useEffect(() => {
    if (!activeTabId || globalAgentStateMachine.getRunId()) return;
    setConversationTab(activeTabId);
    let cancelled = false;
    dbGetChatHistory(activeTabId).then(history => {
      if (cancelled || globalAgentStateMachine.getRunId()) return;
      const loadedMessages: Message[] = history.map(msg => {
        if (msg.content.startsWith('__AGENT_DATA__:')) {
          try {
            const data = JSON.parse(msg.content.substring('__AGENT_DATA__:'.length));
            return {
              ...msg,
              messageType: 'agent' as const,
              agentData: restoreMessage(data)
            };
          } catch (e) {}
        }
        return {
          ...msg,
          messageType: 'chat' as const
        };
      });
      setMessages(loadedMessages);
    });
    return () => { cancelled = true; };
  }, [activeTabId]);

  // Listen for global "Ask AI" event from Omnibox
  useEffect(() => {
    const handleAskAiEvent = async (e: Event) => {
      const queryText = (e as CustomEvent).detail;
      if (queryText) {
        await handleSendMessage(queryText);
      }
    };
    window.addEventListener('aria-ask-ai', handleAskAiEvent);
    return () => window.removeEventListener('aria-ask-ai', handleAskAiEvent);
  }, [activeTabId, conversationTab, isGenerating, isAgentRunning]);

  // Syntax highlighting for markdown code blocks
  useEffect(() => {
    if (isGenerating || isAgentRunning || !sidebarOpen) return;
    const blocks = document.querySelectorAll<HTMLElement>('.aria-markdown pre code:not([data-highlighted])');
    if (!blocks.length) return;
    let cancelled = false;
    void import('highlight.js').then(({ default: hljs }) => {
      if (!cancelled) blocks.forEach(block => hljs.highlightElement(block));
    });
    return () => { cancelled = true; };
  }, [messages, isGenerating, isAgentRunning, sidebarOpen]);

  // Helper: Extract text from active webview
  const extractPageContent = (): Promise<string> => {
    return new Promise(async (resolve, reject) => {
      if (!activeTabId) return resolve('');
      
      const eventName = `page-content-tab-${activeTabId}`;
      let unlisten: (() => void) | null = null;
      
      const timeout = setTimeout(() => {
        if (unlisten) unlisten();
        resolve(''); // Fallback to empty if timeout
      }, 5000);

      unlisten = await listen<string>(eventName, (event: TauriEvent<string>) => {
        clearTimeout(timeout);
        if (unlisten) unlisten();
        resolve(event.payload);
      });

      try {
        await invoke('extract_page_text', { webviewLabel: `tab-${activeTabId}` });
      } catch (e) {
        clearTimeout(timeout);
        if (unlisten) unlisten();
        reject(e);
      }
    });
  };







  const runAgentForMessage = async (msgId: string, initial: AgentMessageData, quiz: boolean) => {
    if (!activeTabId) return;

    // Keep one immutable snapshot for React and persistence, even when updates are batched.
    let data = initial;
    const update = (next: AgentMessageData) => {
      data = next;
      setMessages(prev => prev.map(m => m.id === msgId ? { ...m, agentData: next } : m));
    };
    const callbacks = {
      msgId,
      onStatusUpdate: (status: string, currentStep: number) => update({ ...data, status, currentStep }),
      onTimelineUpdate: (item: AgentStepItem) => {
        const timeline = [...data.timeline];
        const index = timeline.findIndex(step => step.id === item.id);
        if (index === -1) timeline.push(item);
        else timeline[index] = item;
        update({ ...data, timeline });
      },
      onLog: (log: string) => update({ ...data, logs: [...data.logs, log] }),
      onFinish: (result: string, success: boolean, stopped = false) => {
        const final = finishMessage(data, stopped ? 'idle' : success ? 'completed' : 'error', result);
        update(final);
        void dbAddChatMessage({
          tab_id: conversationTab ?? activeTabId,
          role: 'assistant',
          content: '__AGENT_DATA__:' + JSON.stringify(final),
          provider: settings.aiProvider,
          model: settings.aiModel || ''
        });
      }
    };

    if (quiz) return runAutoQuizSolver(activeTabId, settings, callbacks);
    return runAgentLoop(initial.goal, activeTabId, settings, {
      ...callbacks,
      onDebugData: (rawLlm, parsedJson) => {
        setDebugRawLlm(rawLlm);
        setDebugParsedJson(parsedJson);
      },
      navigateActiveTab,
      addTab,
      setActiveTabId,
      getTabs: () => useBrowserStore.getState().tabs,
      getActiveTabId: () => useBrowserStore.getState().activeTabId
    });
  };

  // Single Unified Submission Handler
  const handleSendMessage = async (textToSend?: string) => {
    const text = (textToSend || inputValue).trim();
    console.log('[AGENT TRACE] INPUT_RECEIVED', { text, activeTabId, isGenerating, isAgentRunning });

    if (!text) return;
    if (!textToSend) setInputValue('');

    if (!activeTabId) {
      console.warn('[AGENT TRACE] SUBMIT_HANDLER cancelled: activeTabId is null');
      return;
    }

    if (globalAgentStateMachine.getRunId()) await globalAgentStateMachine.stopAndWait();
    if (isGenerating) setIsGenerating(false);

    // Add user message to state & DB
    const userMsg = await dbAddChatMessage({
      tab_id: conversationTab ?? activeTabId,
      role: 'user',
      content: text,
      provider: settings.aiProvider,
      model: settings.aiModel || ''
    });
    setMessages(prev => [...prev, userMsg]);

    // Parse Intent: Agent action vs Intelligence vs Chat Q&A vs Quiz
    const intent = detectUserIntent(text);
    console.log('[AGENT TRACE] SUBMIT_HANDLER', { type: intent.type, goal: intent.goal || text });

    if (intent.type === 'quiz' || intent.type === 'agent') {
      const quiz = intent.type === 'quiz';
      const agentData: AgentMessageData = {
        goal: quiz ? 'Auto Solve Assessment / Quiz' : intent.goal || text,
        status: quiz ? 'Starting Quiz Auto-Solver...' : 'Initializing browser agent...',
        running: true,
        paused: false,
        currentStep: 0,
        timeline: [],
        logs: []
      };
      const agentMsg: Message = {
        id: crypto.randomUUID(),
        tab_id: conversationTab ?? activeTabId,
        role: 'assistant',
        content: text,
        provider: settings.aiProvider,
        model: settings.aiModel || '',
        created_at: Date.now(),
        messageType: 'agent',
        agentData
      };
      setMessages(prev => [...prev, agentMsg]);
      await runAgentForMessage(agentMsg.id, agentData, quiz);
    } else if (intent.type === 'intel') {
      // 2. Page Intelligence Task
      setIsGenerating(true);
      const tempAssistantId = crypto.randomUUID();
      setMessages(prev => [...prev, {
        id: tempAssistantId,
        tab_id: conversationTab ?? activeTabId,
        role: 'assistant',
        content: '',
        provider: settings.aiProvider,
        model: settings.aiModel || '',
        created_at: Date.now(),
        messageType: 'intel'
      }]);

      let streamText = '';
      try {
        const pageText = await extractPageContent();
        const provider = await getActiveProvider(settings.aiProvider);
        if (!provider) throw new Error('No AI provider configured');
        const key = await getApiKey(settings.aiProvider);

        let systemInstruction = 'You are Aria AI. Perform page analysis.';
        let userInstruction = `${intent.intelMode?.toUpperCase()} this page text:\n\n${pageText.slice(0, 6000)}`;

        if (intent.intelMode === 'translate') {
          systemInstruction = `You are a translator. Translate the text into ${intent.targetLang || 'Spanish'}.`;
        } else if (intent.intelMode === 'facts') {
          systemInstruction = 'Extract key facts and bullet points from the page text.';
        } else if (intent.intelMode === 'summarize') {
          systemInstruction = 'Provide a clean, comprehensive summary of the page.';
        }

        const stream = provider.chat([
          { role: 'system', content: systemInstruction },
          { role: 'user', content: userInstruction }
        ], {
          model: settings.aiModel || '', apiKey: key || undefined,
          fallbackModel: settings.customFallbackModel,
          onProgress: status => setMessages(prev => prev.map(m => m.id === tempAssistantId ? { ...m, content: status } : m))
        });

        for await (const chunk of stream) {
          streamText += chunk;
          setMessages(prev => prev.map(m => m.id === tempAssistantId ? { ...m, content: streamText } : m));
        }

        const assistantMsg = await dbAddChatMessage({
          tab_id: conversationTab ?? activeTabId,
          role: 'assistant',
          content: streamText,
          provider: settings.aiProvider,
          model: settings.aiModel || ''
        });
        setMessages(prev => prev.filter(m => m.id !== tempAssistantId).concat({ ...assistantMsg, messageType: 'intel' }));
      } catch (e: any) {
        setMessages(prev => prev.map(m => m.id === tempAssistantId ? { ...m, content: 'Error: ' + e.message } : m));
      } finally {
        setIsGenerating(false);
      }
    } else {
      // 3. General Q&A Chat
      setIsGenerating(true);
      const tempAssistantId = crypto.randomUUID();
      setMessages(prev => [...prev, {
        id: tempAssistantId,
        tab_id: conversationTab ?? activeTabId,
        role: 'assistant',
        content: '',
        provider: settings.aiProvider,
        model: settings.aiModel || '',
        created_at: Date.now(),
        messageType: 'chat'
      }]);

      let streamText = '';
      try {
        const provider = await getActiveProvider(settings.aiProvider);
        if (!provider) throw new Error('No AI provider configured');
        const key = await getApiKey(settings.aiProvider);
        const pageText = await extractPageContent();

        const stream = provider.chat([
          { role: 'system', content: `You are Aria Browser AI Assistant, an integrated AI assistant inside an AI-powered web browser. You assist the user with web browsing, research, page analysis, and answering questions directly and helpfully.\n\nCurrent Page Context:\n${pageText.slice(0, 3000)}` },
          ...messages.filter(m => m.messageType !== 'agent').map(m => ({ role: m.role, content: m.content })),
          { role: 'user', content: text }
        ], {
          model: settings.aiModel || '', apiKey: key || undefined,
          fallbackModel: settings.customFallbackModel,
          onProgress: status => setMessages(prev => prev.map(m => m.id === tempAssistantId ? { ...m, content: status } : m))
        });

        for await (const chunk of stream) {
          streamText += chunk;
          setMessages(prev => prev.map(m => m.id === tempAssistantId ? { ...m, content: streamText } : m));
        }

        const assistantMsg = await dbAddChatMessage({
          tab_id: conversationTab ?? activeTabId,
          role: 'assistant',
          content: streamText,
          provider: settings.aiProvider,
          model: settings.aiModel || ''
        });
        setMessages(prev => prev.filter(m => m.id !== tempAssistantId).concat({ ...assistantMsg, messageType: 'chat' }));
      } catch (e: any) {
        setMessages(prev => prev.map(m => m.id === tempAssistantId ? { ...m, content: 'Error: ' + e.message } : m));
      } finally {
        setIsGenerating(false);
      }
    }
  };

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleClearHistory = async () => {
    if (conversationTab && confirm('Clear chat history?')) {
      await dbClearChatHistory(conversationTab);
      setMessages([]);
    }
  };

  if (!sidebarOpen) return null;

  return (
    <PanelFrame left={settings.sidebarPosition === 'left'}>
      <header className="flex items-center gap-1 px-3 py-3 border-b border-[var(--line)]">
        <div className="flex items-center gap-2 flex-1 pl-1">
          <AriaMark size={22} />
          <h2 className="text-[15px] font-semibold tracking-tight">Aria</h2>
        </div>
        <MagneticButton
          onClick={() => window.dispatchEvent(new CustomEvent('aria-open-settings'))}
          className="icon-button" title="Assistant settings"
        >
          <SettingsIcon size={16} />
        </MagneticButton>
        <MagneticButton
          onClick={() => setShowDebugDrawer(!showDebugDrawer)}
          aria-pressed={showDebugDrawer} className="icon-button" title="Developer console"
        >
          <Bug size={16} />
        </MagneticButton>
        <MagneticButton onClick={() => setSidebarOpen(false)} className="icon-button" title="Close assistant">
          <X size={18} />
        </MagneticButton>
      </header>

      {/* Developer Debug Panel Drawer (Collapsible) */}
      {showDebugDrawer && (
        <div className="motion-pop border-b border-slate-800 bg-slate-950 p-2 max-h-56 overflow-y-auto">
          <AgentDebug
            validation={null}
            execution={''}
            errors={debugErrors}
            parsedJson={debugParsedJson}
            cleanedResponse={''}
            rawLlmResponse={debugRawLlm}
            onClear={() => {
              setDebugRawLlm('');
              setDebugParsedJson(null);
              setDebugErrors([]);
            }}
          />
        </div>
      )}

      {/* Single Unified Chat Stream Component */}
      <div className="flex-1 overflow-hidden p-3 flex flex-col min-h-0">
        <SidePanelChat
          messages={messages}
          inputValue={inputValue}
          setInputValue={setInputValue}
          isGenerating={isGenerating}
          isAgentRunning={isAgentRunning}
          onSendMessage={handleSendMessage}
          onClearHistory={handleClearHistory}
          onCopyMessage={handleCopy}
          copiedId={copiedId}
          messagesEndRef={messagesEndRef}
          providerName={settings.aiModel || settings.aiProvider}
        />
      </div>
    </PanelFrame>
  );
};
