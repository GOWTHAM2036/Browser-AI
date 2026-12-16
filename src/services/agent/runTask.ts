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

// Stop should also interrupt pacing delays and providers that are slow to honor abort.
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function readModelResponse(stream: AsyncIterable<string>, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const collect = async () => {
    let response = '';
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      response += chunk;
    }
    return response;
  };
  if (!signal) return collect();

  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    collect().then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
