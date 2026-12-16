import type { AgentExecutionState, AgentMessageData } from '../../types';

type FinalState = Extract<AgentExecutionState, 'completed' | 'error' | 'idle'>;

export function finishMessage(data: AgentMessageData, state: FinalState, result: string): AgentMessageData {
  const status = state === 'completed' ? 'Completed' : state === 'error' ? 'Error' : 'Stopped';
  return {
    ...data,
    executionState: state,
    status,
    result,
    running: false,
    paused: false,
    pendingAction: undefined,
    timeline: data.timeline.map(item => item.status === 'pending'
      ? { ...item, status: 'info', result: 'No result recorded' }
      : item)
  };
}

// Only final messages are persisted. Older versions also saved transient control state.
export function restoreMessage(data: AgentMessageData): AgentMessageData {
  const state = data.status === 'Completed' ? 'completed'
    : data.status === 'Stopped' || /^Aborted|stopped by user/i.test(data.result ?? '') ? 'idle' : 'error';
  return finishMessage(data, state, data.result ?? data.status);
}
