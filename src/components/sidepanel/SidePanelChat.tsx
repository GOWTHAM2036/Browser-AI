import { MagneticButton } from '../MagneticButton';
import React, { useState } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  Trash2,
  SlidersHorizontal,
  RefreshCw,
  Copy,
  Check,
  Sparkles,
  BookOpen,
  Globe,
  Play,
  Pause,
  StopCircle,
  ChevronDown,
  ChevronUp,
  Terminal,
  Bot,
  Zap,
  GraduationCap,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Loader2,
  Square
} from 'lucide-react';
import { Message, AgentExecutionState, AgentStepItem } from '../../types';
import { useAgentExecutionStore } from '../../store/agentExecutionStore';
import { SafeMarkdown } from './SafeMarkdown';
import { AriaMark } from '../AriaMark';

const suggestions = [
  { icon: BookOpen, label: 'Summarize this page', prompt: 'Summarize this page' },
  { icon: Zap, label: 'Find key points', prompt: 'Extract key points from this page' },
  { icon: Globe, label: 'Translate this page', prompt: 'Translate this page to ' },
  { icon: Sparkles, label: 'Automate a task', prompt: 'Open ' },
  { icon: GraduationCap, label: 'Solve a quiz', prompt: 'Auto solve quiz / assessment' },
];

const ACTION_LABELS: Record<string, { active: string; done: string }> = {
  click: { active: 'Clicking element', done: 'Clicked element' },
  type: { active: 'Typing text', done: 'Typed text' },
  navigate: { active: 'Navigating to page', done: 'Navigated to page' },
  scroll: { active: 'Scrolling page', done: 'Scrolled page' },
  wait: { active: 'Waiting for page', done: 'Waited for page' },
  extract: { active: 'Reading page content', done: 'Read page content' },
  read: { active: 'Reading page content', done: 'Read page content' },
  select: { active: 'Selecting option', done: 'Selected option' },
  hover: { active: 'Hovering element', done: 'Hovered element' },
  submit: { active: 'Submitting form', done: 'Submitted form' },
  done: { active: 'Finishing task', done: 'Task finished' },
  finish: { active: 'Finishing task', done: 'Task finished' },
  error: { active: 'Step failed', done: 'Step failed' }
};

const formatHumanStep = (item: AgentStepItem): { title: string; subtitle?: string } => {
  const normalized = (item.actionType || '').toLowerCase();
  const mapped = ACTION_LABELS[normalized];
  const baseLabel = mapped
    ? item.status === 'pending'
      ? mapped.active
      : mapped.done
    : item.actionType
      ? item.actionType.charAt(0).toUpperCase() + item.actionType.slice(1)
      : 'Agent step';

  const resultText = item.result?.trim();
  const targetText = item.target?.trim();
  if (normalized === 'done' || normalized === 'finish') return { title: baseLabel };
  if (item.status === 'error') return { title: resultText || 'Step failed' };
  if (normalized === 'click' && targetText && !/^e\d+$/.test(targetText)) {
    return { title: baseLabel, subtitle: targetText };
  }
  if (resultText === 'Success' || /^e\d+$/.test(targetText || '')) return { title: baseLabel };

  if (resultText && resultText !== targetText) {
    return { title: resultText, subtitle: targetText || undefined };
  }
  if (targetText) {
    return { title: `${baseLabel}: ${targetText}` };
  }
  return { title: baseLabel };
};

const getTerminalStatusMeta = (state: AgentExecutionState) => {
  switch (state) {
    case 'running':
      return {
        label: 'Running',
        ariaLabel: 'Agent status: Running',
        badgeClass: 'bg-violet-400/15 text-violet-300 border-violet-400/40',
        icon: <Loader2 size={10} className="animate-spin text-violet-400" aria-hidden="true" />
      };
    case 'pausing':
      return {
        label: 'Pausing…',
        ariaLabel: 'Agent status: Pausing',
        badgeClass: 'bg-amber-950/60 text-amber-300 border-amber-500/40',
        icon: <Loader2 size={10} className="animate-spin text-amber-400" aria-hidden="true" />
      };
    case 'paused':
      return {
        label: 'Paused',
        ariaLabel: 'Agent status: Paused',
        badgeClass: 'bg-amber-950/60 text-amber-300 border-amber-500/40',
        icon: <Pause size={10} className="text-amber-400" aria-hidden="true" />
      };
    case 'stopping':
      return {
        label: 'Stopping…',
        ariaLabel: 'Agent status: Stopping',
        badgeClass: 'bg-red-950/60 text-red-300 border-red-500/40',
        icon: <Loader2 size={10} className="animate-spin text-red-400" aria-hidden="true" />
      };
    case 'completed':
      return {
        label: 'Completed',
        ariaLabel: 'Agent status: Completed',
        badgeClass: 'bg-emerald-950/60 text-emerald-300 border-emerald-500/40',
        icon: <CheckCircle2 size={10} className="text-emerald-400" aria-hidden="true" />
      };
    case 'error':
      return {
        label: 'Failed',
        ariaLabel: 'Agent status: Failed',
        badgeClass: 'bg-red-950/60 text-red-300 border-red-500/40',
        icon: <XCircle size={10} className="text-red-400" aria-hidden="true" />
      };
    default:
      return {
        label: 'Stopped',
        ariaLabel: 'Agent status: Stopped',
        badgeClass: 'bg-[#0d0e12] text-zinc-300 border-[#292a33]',
        icon: <Square size={9} className="text-zinc-400" aria-hidden="true" />
      };
  }
};

interface SidePanelChatProps {
  messages: Message[];
  inputValue: string;
  setInputValue: (val: string) => void;
  isGenerating: boolean;
  isAgentRunning: boolean;
  onSendMessage: (text?: string) => Promise<void>;
  onClearHistory: () => void;
  onCopyMessage: (text: string, id: string) => void;
  copiedId: string | null;
  messagesEndRef: React.RefObject<HTMLDivElement>;
  providerName: string;
}

export const SidePanelChat: React.FC<SidePanelChatProps> = ({
  messages,
  inputValue,
  setInputValue,
  isGenerating,
  isAgentRunning,
  onSendMessage,
  onClearHistory,
  onCopyMessage,
  copiedId,
  messagesEndRef,
  providerName
}) => {
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const execution = useAgentExecutionStore();
  const { confirmationMessage, respondConfirmation, pause, resume, stop } = execution;

  const toggleLogs = (msgId: string) => {
    setExpandedLogs(prev => ({ ...prev, [msgId]: !prev[msgId] }));
  };

  const input = React.useRef<HTMLTextAreaElement>(null);
  const busy = isGenerating || isAgentRunning;
  const followLatest = React.useRef(true);
  const confirmationRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (confirmationMessage) confirmationRef.current?.scrollIntoView({ block: 'nearest' });
  }, [confirmationMessage]);
  React.useEffect(() => {
    if (!confirmationMessage && (followLatest.current || messages[messages.length - 1]?.role === 'user')) {
      messagesEndRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [messages, messagesEndRef, confirmationMessage]);

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden text-zinc-200">
      <div
        className="flex-1 overflow-y-auto min-h-0 mb-3 select-text space-y-4"
        onScroll={({ currentTarget: feed }) => {
          followLatest.current = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
        }}
      >
        {messages.length === 0 ? (
          <div className="aria-welcome flex flex-col min-h-full justify-center items-center py-6 px-2">
            <div className="aria-halo"><AriaMark size={48} /></div>
            <h3 className="mt-4 text-xl tracking-tight font-semibold text-zinc-50">How can I help?</h3>
            <p className="mt-1 mb-6 text-[13px] text-zinc-400">Ask about this page or start a task.</p>
            <div className="flex flex-col gap-2 w-full max-w-[340px]">
              {suggestions.map(({ icon: Icon, label, prompt }) => (
                <MagneticButton
                  key={label}
                  className="group flex items-center gap-3 text-[13px] font-medium px-4 py-3 text-zinc-200 rounded-xl bg-[#1b1c24] border border-[#2b2c36] hover:border-violet-400/50 hover:bg-[#22212f] transition-colors cursor-pointer"
                  disabled={busy}
                  onClick={() => {
                    setInputValue(prompt);
                    input.current?.focus();
                  }}
                >
                  <Icon size={16} className="text-violet-300" />
                  {label}
                  <ArrowUpRight size={15} className="ml-auto text-zinc-500 group-hover:text-violet-300" />
                </MagneticButton>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === 'user';
            const isAgent = msg.messageType === 'agent' && msg.agentData;

            if (isUser) {
              return (
                <div key={msg.id} className="chat-message flex flex-col items-end">
                  <div className="max-w-[88%] rounded-2xl rounded-br-sm px-3.5 py-2.5 text-sm bg-violet-500/15 border border-violet-400/30 text-zinc-100 shadow-sm leading-relaxed break-words">
                    {msg.content}
                  </div>
                  <span className="text-[9px] text-zinc-500 font-semibold uppercase mt-1 px-1 tracking-wider">
                    You
                  </span>
                </div>
              );
            }

            // Embedded Agent Card
            if (isAgent && msg.agentData) {
              const { goal, status, currentStep, timeline, logs, result } = msg.agentData;
              const showLogs = expandedLogs[msg.id] || false;
              const isExecutionActive = execution.runId !== null && execution.msgId === msg.id;
              const effectiveState: AgentExecutionState = isExecutionActive
                ? execution.executionState
                : msg.agentData.executionState ?? 'idle';
              const pendingAction = isExecutionActive ? execution.pendingAction : null;
              const statusMeta = getTerminalStatusMeta(effectiveState);
              const hasTechnicalDetails = (logs && logs.length > 0) || (timeline && timeline.length > 0);

              return (
                <div key={msg.id} className="chat-message flex flex-col items-start w-full">
                  <div className="w-full rounded-2xl rounded-bl-sm p-3.5 bg-[#14151b] border border-[#292a33] shadow-lg space-y-3">
                    {/* Header Badge & Action Controls */}
                    <div className="flex items-center justify-between gap-2 border-b border-[#292a33] pb-2.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="p-1.5 rounded-lg bg-violet-400/10 border border-violet-400/25 shrink-0">
                          <Bot size={14} className="text-violet-400" aria-hidden="true" />
                        </div>
                        <span className="text-xs font-semibold text-zinc-100 truncate">
                          Browser Agent
                        </span>
                        <span
                          role="status"
                          aria-live="polite"
                          aria-label={statusMeta.ariaLabel}
                          className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${statusMeta.badgeClass}`}
                        >
                          {statusMeta.icon}
                          <span>{statusMeta.label}</span>
                        </span>
                      </div>

                      {/* Interactive Controls */}
                      {isExecutionActive && (
                        <div className="flex items-center gap-1 shrink-0">
                          {/* Running: Show Pause and Stop */}
                          {effectiveState === 'running' && (
                            <>
                              <MagneticButton
                                onClick={() => pause()}
                                className="p-1.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1d26] text-amber-400 border border-[#292a33] transition-colors cursor-pointer"
                                title="Pause Task"
                                aria-label="Pause Task"
                              >
                                <Pause size={11} fill="currentColor" aria-hidden="true" />
                              </MagneticButton>
                              <MagneticButton
                                onClick={() => stop()}
                                className="p-1.5 rounded-lg bg-red-950/60 hover:bg-red-900/70 text-red-300 border border-red-500/30 transition-colors cursor-pointer"
                                title="Stop Task"
                                aria-label="Stop Task"
                              >
                                <StopCircle size={11} fill="currentColor" aria-hidden="true" />
                              </MagneticButton>
                            </>
                          )}

                          {/* Pausing: Disabled Pause with spinner, Stop enabled */}
                          {effectiveState === 'pausing' && (
                            <>
                              <MagneticButton
                                disabled
                                className="p-1.5 rounded-lg bg-[#0d0e12] text-amber-400/60 border border-[#292a33] cursor-not-allowed"
                                title="Pausing at safe point..."
                                aria-label="Pausing at safe point"
                              >
                                <RefreshCw size={11} className="animate-spin text-amber-400" aria-hidden="true" />
                              </MagneticButton>
                              <MagneticButton
                                onClick={() => stop()}
                                className="p-1.5 rounded-lg bg-red-950/60 hover:bg-red-900/70 text-red-300 border border-red-500/30 transition-colors cursor-pointer"
                                title="Stop Task"
                                aria-label="Stop Task"
                              >
                                <StopCircle size={11} fill="currentColor" aria-hidden="true" />
                              </MagneticButton>
                            </>
                          )}

                          {/* Paused: Show Resume and Stop */}
                          {effectiveState === 'paused' && (
                            <>
                              <MagneticButton
                                onClick={() => resume()}
                                className="flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[10px] font-semibold transition-colors cursor-pointer"
                                title="Resume Task"
                                aria-label="Resume Task"
                              >
                                <Play size={10} fill="currentColor" aria-hidden="true" />
                                <span>Resume</span>
                              </MagneticButton>
                              <MagneticButton
                                onClick={() => stop()}
                                className="p-1.5 rounded-lg bg-red-950/60 hover:bg-red-900/70 text-red-300 border border-red-500/30 transition-colors cursor-pointer"
                                title="Stop Task"
                                aria-label="Stop Task"
                              >
                                <StopCircle size={11} fill="currentColor" aria-hidden="true" />
                              </MagneticButton>
                            </>
                          )}

                          {/* Stopping: Disable conflicting controls and show clear status */}
                          {effectiveState === 'stopping' && (
                            <div
                              role="status"
                              aria-live="polite"
                              className="flex items-center gap-1 text-[10px] font-semibold text-red-300 bg-red-950/60 border border-red-500/30 px-2 py-1 rounded-lg"
                            >
                              <RefreshCw size={10} className="animate-spin text-red-400" aria-hidden="true" />
                              <span>Stopping…</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Pending Action Display */}
                    {pendingAction && isExecutionActive && (
                      <div className="flex items-center gap-2 text-[11px] text-amber-200 bg-amber-950/30 border border-amber-500/30 px-2.5 py-1.5 rounded-xl">
                        <span className="font-semibold uppercase tracking-wider text-[9px] text-amber-400 shrink-0">
                          Next
                        </span>
                        <span className="truncate">{pendingAction}</span>
                      </div>
                    )}

                    {/* Consequential Action Confirmation Prompt */}
                    {confirmationMessage && isExecutionActive && (
                      <div
                        ref={confirmationRef}
                        role="alertdialog"
                        aria-label="Confirmation required"
                        className="bg-amber-950/50 border border-amber-500/50 rounded-xl p-3 flex flex-col gap-2 text-xs"
                      >
                        <div className="flex items-center gap-1.5 text-amber-300 font-semibold uppercase text-[10px] tracking-wider">
                          <AlertCircle size={14} className="text-amber-400" aria-hidden="true" />
                          <span>Confirmation Required</span>
                        </div>
                        <p className="text-amber-100 text-[11px] leading-relaxed">
                          {confirmationMessage}
                        </p>
                        <div className="flex items-center gap-2 pt-1">
                          <MagneticButton
                            onClick={() => respondConfirmation(true)}
                            className="flex-1 bg-amber-600 hover:bg-amber-500 text-white font-semibold py-1.5 rounded-lg text-[10px] uppercase tracking-wider transition-colors cursor-pointer"
                          >
                            {confirmationMessage.endsWith('Send this email now?') ? 'Send email' : 'Proceed'}
                          </MagneticButton>
                          <MagneticButton
                            onClick={() => respondConfirmation(false)}
                            className="flex-1 bg-[#0d0e12] hover:bg-[#1c1d26] text-zinc-200 font-semibold py-1.5 rounded-lg text-[10px] uppercase tracking-wider transition-colors cursor-pointer border border-[#292a33]"
                          >
                            Cancel Action
                          </MagneticButton>
                        </div>
                      </div>
                    )}

                    {/* Goal */}
                    <div className="text-xs text-zinc-200 bg-[#0d0e12] px-3 py-2 rounded-xl border border-[#292a33]">
                      <span className="text-zinc-500 text-[10px] font-semibold uppercase tracking-wider block mb-0.5">
                        Goal
                      </span>
                      <span className="leading-relaxed break-words">{goal}</span>
                    </div>

                    {/* Live Status */}
                    {status && (
                      <div
                        role="status"
                        aria-live="polite"
                        className="flex items-center gap-2 text-[11px] text-zinc-300 px-0.5"
                      >
                        {isExecutionActive && effectiveState === 'running' && (
                          <RefreshCw size={12} className="animate-spin text-violet-400 shrink-0" aria-hidden="true" />
                        )}
                        <span className="text-violet-300 truncate">{status}</span>
                        {currentStep > 0 && (
                          <span className="ml-auto text-[10px] text-zinc-400 bg-[#0d0e12] border border-[#292a33] px-2 py-0.5 rounded-full shrink-0">
                            Step {currentStep}
                          </span>
                        )}
                      </div>
                    )}

                    {/* Human-Readable Progress Steps */}
                    {timeline && timeline.length > 0 && (
                      <ol
                        aria-label="Agent progress steps"
                        className="space-y-1.5 border-t border-[#292a33] pt-2.5 max-h-48 overflow-y-auto scrollbar-thin"
                      >
                        {timeline.map((item, stepIdx) => {
                          const { title, subtitle } = formatHumanStep(item);
                          return (
                            <li
                              key={item.id}
                              className="flex items-start gap-2 text-[11px] bg-[#0d0e12] px-2.5 py-2 rounded-xl border border-[#292a33]"
                            >
                              <span className="mt-0.5 shrink-0" aria-hidden="true">
                                {item.status === 'success' ? (
                                  <CheckCircle2 size={13} className="text-emerald-400" />
                                ) : item.status === 'error' ? (
                                  <XCircle size={13} className="text-red-400" />
                                ) : item.status === 'pending' ? (
                                  <Loader2 size={13} className="text-violet-400 animate-spin" />
                                ) : (
                                  <span className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-[#14151b] border border-[#292a33] text-[9px] text-zinc-400">
                                    {stepIdx + 1}
                                  </span>
                                )}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="text-zinc-200 leading-snug break-words">{title}</div>
                                {subtitle && (
                                  <div className="text-[10px] text-zinc-500 truncate mt-0.5" title={subtitle}>
                                    {subtitle}
                                  </div>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    )}

                    {/* Final Result Card (Safe Markdown + Tables) */}
                    {result && (
                      <div
                        className={`p-3 rounded-xl border ${
                          effectiveState === 'completed'
                            ? 'bg-emerald-950/25 border-emerald-500/30'
                            : effectiveState === 'error'
                              ? 'bg-red-950/25 border-red-500/30'
                              : 'bg-[#0d0e12] border-[#292a33]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-semibold text-[10px] uppercase tracking-wider mb-1.5 text-zinc-300">
                          {effectiveState === 'completed' && (
                            <CheckCircle2 size={12} className="text-emerald-400" aria-hidden="true" />
                          )}
                          {effectiveState === 'error' && (
                            <XCircle size={12} className="text-red-400" aria-hidden="true" />
                          )}
                          <span>Result</span>
                        </div>
                        <SafeMarkdown content={result} />
                      </div>
                    )}

                    {/* Collapsible Technical Details */}
                    {hasTechnicalDetails && (
                      <div className="border-t border-[#292a33] pt-2">
                        <MagneticButton
                          type="button"
                          onClick={() => toggleLogs(msg.id)}
                          aria-expanded={showLogs}
                          aria-controls={`tech-details-${msg.id}`}
                          className="flex items-center gap-1.5 text-[10px] text-zinc-400 hover:text-violet-300 font-medium transition-colors cursor-pointer"
                        >
                          <Terminal size={11} aria-hidden="true" />
                          <span>
                            {showLogs
                              ? 'Hide technical details'
                              : `Technical details${logs && logs.length > 0 ? ` (${logs.length})` : ''}`}
                          </span>
                          {showLogs ? <ChevronUp size={11} aria-hidden="true" /> : <ChevronDown size={11} aria-hidden="true" />}
                        </MagneticButton>
                        {showLogs && (
                          <div
                            id={`tech-details-${msg.id}`}
                            className="motion-pop mt-2 p-2.5 bg-[#0d0e12] rounded-xl text-[10px] font-mono text-zinc-400 max-h-40 overflow-y-auto space-y-1.5 border border-[#292a33]"
                          >
                            {timeline && timeline.length > 0 && (
                              <div className="space-y-1 pb-1.5 border-b border-[#292a33]">
                                {timeline.map((item) => (
                                  <div key={`tech-${item.id}`} className="flex items-baseline gap-1.5 break-all">
                                    <span className="text-zinc-600 shrink-0">{item.timestamp}</span>
                                    <span className="text-violet-400 uppercase shrink-0">[{item.actionType}]</span>
                                    <span className="text-zinc-300">{item.target || item.result}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                            {logs && logs.length > 0 && (
                              <div className="space-y-1">
                                {logs.map((log, i) => (
                                  <div key={i} className="border-b border-[#292a33]/50 last:border-b-0 pb-0.5 break-words">
                                    {log}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <span className="text-[9px] text-zinc-500 font-mono mt-1 px-1 uppercase tracking-tight">
                    {msg.model || 'Agent'}
                  </span>
                </div>
              );
            }

            // Standard Markdown / Intelligence Assistant Response
            return (
              <div key={msg.id} className="chat-message flex flex-col items-start max-w-[95%]">
                <div className="rounded-2xl rounded-bl-sm px-3.5 py-2.5 bg-[#14151b] text-zinc-200 border border-[#292a33] shadow-sm leading-relaxed">
                  <SafeMarkdown content={msg.content || '...'} />
                </div>
                <div className="flex items-center gap-2 mt-1 px-1">
                  <span className="text-[9px] text-zinc-500 font-mono uppercase tracking-tight">
                    {msg.model || 'Aria AI'}
                  </span>
                  <MagneticButton
                    type="button"
                    onClick={() => onCopyMessage(msg.content, msg.id)}
                    aria-label={copiedId === msg.id ? 'Copied message' : 'Copy message'}
                    title={copiedId === msg.id ? 'Copied' : 'Copy'}
                    className="text-zinc-500 hover:text-violet-400 transition-colors cursor-pointer"
                  >
                    {copiedId === msg.id ? (
                      <Check size={11} className="text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Copy size={11} aria-hidden="true" />
                    )}
                  </MagneticButton>
                </div>
              </div>
            );
          })
        )}
        {messages.length > 0 && <div ref={messagesEndRef} />}
      </div>

      <div className="shrink-0 rounded-2xl border border-[#343540] bg-[#1b1c24] p-2 focus-within:border-violet-400/70 transition-colors">
        <textarea
          ref={input}
          aria-label="Message Aria"
          value={inputValue}
          onChange={event => setInputValue(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!busy && inputValue.trim()) void onSendMessage();
            }
          }}
          placeholder="Ask Aria anything…"
          className="block w-full px-2 py-1.5 text-sm text-zinc-100 placeholder-zinc-400 outline-none resize-none max-h-36 [field-sizing:content] min-h-12"
          rows={2}
        />
        <div className="flex items-center gap-1">
          <MagneticButton
            className="flex items-center gap-2 min-w-0 text-xs text-zinc-400 hover:text-violet-200 px-2 cursor-pointer"
            onClick={() => window.dispatchEvent(new CustomEvent('aria-open-settings'))}
            title="Configure AI model"
          >
            <SlidersHorizontal size={14} className="shrink-0" />
            <span className="truncate">{providerName}</span>
          </MagneticButton>
          <div className="flex-1" />
          {messages.length > 0 && (
            <MagneticButton title="Clear chat" disabled={busy} className="icon-button" onClick={onClearHistory}>
              <Trash2 size={15} />
            </MagneticButton>
          )}
          <MagneticButton
            onClick={() => onSendMessage()}
            disabled={!inputValue.trim() || busy}
            aria-label="Send message"
            className="rounded-full p-2 bg-violet-500 hover:bg-violet-400 disabled:bg-[#383846] text-white disabled:text-zinc-400 cursor-pointer disabled:cursor-default"
          >
            {busy ? <RefreshCw size={17} className="animate-spin" /> : <ArrowUp size={17} />}
          </MagneticButton>
        </div>
      </div>
    </div>
  );
};
