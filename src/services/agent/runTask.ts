import { globalAgentStateMachine as machine } from './executionStateMachine';

export interface TaskResult {
  result: string;
  success: boolean;
}

interface TaskCallbacks {
  msgId?: string;
  onFinish: (result: string, success: boolean, stopped?: boolean) => void;
  isCancelled?: () => boolean;
  isPaused?: () => boolean;
}

// Both runners must release their webview in finally before publishing a result.
export async function runTask(
  tabId: string,
  goal: string,
  callbacks: TaskCallbacks,
  execute: (signal: AbortSignal) => Promise<TaskResult>
): Promise<void> {
  const runId = crypto.randomUUID();
  if (!machine.startRun(runId, callbacks.msgId ?? runId, tabId, goal)) {
    callbacks.onFinish('Another agent run is active or stopping.', false);
    return;
  }

  const signal = machine.getSignal()!;
  let outcome: TaskResult;
  try {
    outcome = await execute(signal);
  } catch (error) {
    outcome = { result: error instanceof Error ? error.message : String(error), success: false };
  }

  if (machine.getRunId() !== runId) return;
  if (signal.aborted || callbacks.isCancelled?.()) {
    machine.requestStop();
    machine.confirmStopped();
    callbacks.onFinish('Stopped by user.', false, true);
  } else {
    machine.finishRun(outcome.success);
    callbacks.onFinish(outcome.result, outcome.success);
  }
}

export { delay } from '../delay';

// Use a separate request signal so a provider timeout is a failed step,
// while the user's Stop command still cancels the entire run immediately.
export async function requestModelResponse(
  start: (signal: AbortSignal) => AsyncIterable<string> | Promise<AsyncIterable<string>>,
  parent?: AbortSignal,
  limits = { firstMs: 45000, idleMs: 20000, totalMs: 90000 }
): Promise<string> {
  parent?.throwIfAborted();
  const request = new AbortController();
  const { signal } = request;
  const stop = () => request.abort(parent?.reason);
  parent?.addEventListener('abort', stop, { once: true });
  const timeout = (reason: string) => request.abort(new Error(reason + ' Check the provider or choose a faster model.'));
  const total = setTimeout(() => timeout('Model request exceeded its time limit.'), limits.totalMs);
  let idle = setTimeout(() => timeout('Timed out waiting for the model to respond.'), limits.firstMs);
  const collect = async () => {
    const stream = await start(signal);
    signal.throwIfAborted();
    let response = '';
    for await (const chunk of stream) {
      signal.throwIfAborted();
      if (!chunk) continue;
      clearTimeout(idle);
      idle = setTimeout(() => timeout('The model stopped responding mid-answer.'), limits.idleMs);
      response += chunk;
    }
    return response;
  };
  try {
    // Providers may ignore AbortSignal or block inside an async iterator.
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return await Promise.race([collect(), cancelled]);
  } finally {
    clearTimeout(total);
    clearTimeout(idle);
    parent?.removeEventListener('abort', stop);
  }
}
