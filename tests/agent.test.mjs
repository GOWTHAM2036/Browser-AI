import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import * as esbuild from 'esbuild';

const repoRoot = resolve('.');
const outDir = join(repoRoot, '.tmp-test');

test('normalizeUrl handles search queries correctly', async () => {
  const { normalizeUrl } = await loadAgentUtils();

  assert.equal(normalizeUrl('duckduckgo.com'), 'https://duckduckgo.com');
  assert.equal(normalizeUrl('how to cook pasta', 'google'), 'https://www.google.com/search?q=how%20to%20cook%20pasta');
});

test('extractJsonFromText cleans markdown and comments', async () => {
  const { extractJsonFromText } = await loadAgentUtils();

  const text = 'Here is the result:\n```json\n{ "action": "click", "element_id": "1" }\n```\nHope it helps!';
  const json = extractJsonFromText(text);
  assert.equal(json.action, 'click');
  assert.equal(json.element_id, '1');

  const textWithComments = `{
    "action": "type" // comment
    , "text": "hello" /* block */
  }`;
  const json2 = extractJsonFromText(textWithComments);
  assert.equal(json2.action, 'type');
  assert.equal(json2.text, 'hello');
});

test('extractYouTubeQuery extracts clean search queries from user goals', async () => {
  const { extractYouTubeQuery } = await loadAgentLoop();

  assert.equal(extractYouTubeQuery('Open youtube and play the first video related to langchain'), 'langchain');
  assert.equal(extractYouTubeQuery('Open youtube and play langchain'), 'langchain');
  assert.equal(extractYouTubeQuery('play langchain tutorial on youtube'), 'langchain tutorial');
  assert.equal(extractYouTubeQuery('search for quantum computing on youtube'), 'quantum computing');
  assert.equal(extractYouTubeQuery('go to youtube and watch python crash course'), 'python crash course');
});

test('extractDirectDomain extracts explicit domains and websites', async () => {
  const { extractDirectDomain } = await loadAgentLoop();

  assert.equal(extractDirectDomain('Open youtube'), 'https://www.youtube.com');
  assert.equal(extractDirectDomain('Go to youtube.com'), 'https://www.youtube.com');
  assert.equal(extractDirectDomain('Open the flexbaba website and play the spiderman brand new day movie'), 'https://flexbaba.com');
  assert.equal(extractDirectDomain('Open flexbaba.com'), 'https://flexbaba.com');
  assert.equal(extractDirectDomain('Go to github.com and search for tauri'), 'https://github.com');
  assert.equal(extractDirectDomain('Visit netflix.com'), 'https://netflix.com');
  assert.equal(extractDirectDomain('Open flexbaba site'), 'https://flexbaba.com');
  assert.equal(extractDirectDomain('open learning.ccbp.in'), 'https://learning.ccbp.in');
  assert.equal(extractDirectDomain('open https://learning.ccbp.in/course?c_id=123&t_id=456'), 'https://learning.ccbp.in/course?c_id=123&t_id=456');

  // Ambiguous queries should return null to allow normal LLM planning
  assert.equal(extractDirectDomain('Find a spider man movie'), null);
  assert.equal(extractDirectDomain('play rock music'), null);
});

test('isQuizOrAssessmentGoal identifies quiz and assessment requests', async () => {
  const { isQuizOrAssessmentGoal } = await loadAgentLoop();

  assert.equal(isQuizOrAssessmentGoal('Answer all the question in the tab'), true);
  assert.equal(isQuizOrAssessmentGoal('solve all the questions on this page'), true);
  assert.equal(isQuizOrAssessmentGoal('complete the practice assessment'), true);
  assert.equal(isQuizOrAssessmentGoal('play youtube video'), false);
  assert.equal(isQuizOrAssessmentGoal('search for weather in tokyo'), false);
});

test('validateAgentAction validates type_and_submit and standalone actions', async () => {
  const { validateAgentAction } = await loadAgentActions();

  const v1 = validateAgentAction({ action: 'type_and_submit', element_id: 'e4', text: 'spider man brand new day' });
  assert.equal(v1.success, true);
  assert.equal(v1.data.action, 'type_and_submit');
  assert.equal(v1.data.element_id, 'e4');
  assert.equal(v1.data.text, 'spider man brand new day');

  const v2 = validateAgentAction({ action: 'type', element_id: 'e4', text: 'hello' });
  assert.equal(v2.success, true);
  assert.equal(v2.data.action, 'type');

  const v3 = validateAgentAction({ action: 'press', element_id: 'e4', key: 'Enter' });
  assert.equal(v3.success, true);
  assert.equal(v3.data.action, 'press');

  const v4 = validateAgentAction({ action: 'click', element_id: 'e1' });
  assert.equal(v4.success, true);

  const v5 = validateAgentAction({ action: 'type_and_submit', element_id: 'e4' });
  assert.equal(v5.success, false);
});

test('observationScript uses safe chunked IPC transport', async () => {
  const { observationScript } = await loadAgentObserver();
  assert.ok(observationScript.includes('https://tauri-ipc-bridge/chunk'));
  assert.ok(observationScript.includes('CHUNK_SIZE'));
  assert.ok(observationScript.includes('msgId'));
  assert.ok(observationScript.includes('location.href'));
  assert.ok(!observationScript.includes('aria-ipc.localhost'));
});

test('quizExtractScript uses reliable tauri-ipc-bridge transport and valid DOM selectors', async () => {
  const { quizExtractScript } = await loadQuizSolver();
  assert.ok(quizExtractScript.includes('https://tauri-ipc-bridge/data'));
  assert.ok(quizExtractScript.includes('https://tauri-ipc-bridge/chunk'));
  assert.ok(quizExtractScript.includes('CHUNK_SIZE'));
  assert.ok(quizExtractScript.includes('QUIZ_SNAPSHOT:'));
  assert.ok(quizExtractScript.includes('location.href'));
  assert.ok(!quizExtractScript.includes('aria-ipc.localhost'), 'Should not use broken aria-ipc.localhost fetch');
});

test('large DOM observation (100+ elements, 60KB) is chunked below URL limits and reassembles losslessly', async () => {
  // Simulate a rich MCQ practice page observation payload
  const elements = [];
  for (let i = 1; i <= 120; i++) {
    elements.push({
      id: `e${i}`,
      tag: i % 2 === 0 ? 'input' : 'label',
      role: i % 2 === 0 ? 'radio' : 'option',
      type: i % 2 === 0 ? 'radio' : undefined,
      name: `[Radio] Option ${i}: In the infix expression (A + (B * F) + (D - C)) / E, evaluate subexpression ${i}`,
      text: `Option choice ${i} for infix expression question`,
      visible: true,
      enabled: true,
      checked: i === 3,
      rect: { x: 100, y: i * 30, width: 450, height: 28 }
    });
  }

  const largeSnapshot = {
    url: 'https://learning.ccbp.in/mcq-practice',
    title: 'MCQ PRACTICE - Data Structures & Algorithms',
    text: 'In the infix expression (A + (B * F) + (D - C)) / E, which sub-expression is evaluated first? '.repeat(30),
    elements: elements
  };

  const rawPayload = 'ARIA_AGENT_OBSERVATION:' + JSON.stringify(largeSnapshot);
  const CHUNK_SIZE = 600;
  const total = Math.ceil(rawPayload.length / CHUNK_SIZE);
  const msgId = 'test_msg_123';

  assert.ok(rawPayload.length > 25000, `Payload should be large: ${rawPayload.length} chars`);
  assert.ok(total > 30, `Should produce > 30 chunks: ${total}`);

  const chunkUrls = [];
  const receivedChunks = new Map();

  for (let idx = 0; idx < total; idx++) {
    const slice = rawPayload.substring(idx * CHUNK_SIZE, (idx + 1) * CHUNK_SIZE);
    const chunkUrl = 'https://tauri-ipc-bridge/chunk?id=' + encodeURIComponent(msgId) +
                     '&index=' + idx +
                     '&total=' + total +
                     '&data=' + encodeURIComponent(slice);
    
    chunkUrls.push(chunkUrl);
    // CRITICAL: Every single chunk URL MUST be well below the WebView2/Chromium URL limit (2048 chars)
    assert.ok(chunkUrl.length < 1500, `Chunk URL ${idx} length ${chunkUrl.length} must be < 1500 chars`);

    // Parse back from query params as Rust would
    const urlObj = new URL(chunkUrl);
    const parsedData = urlObj.searchParams.get('data');
    receivedChunks.set(idx, parsedData);
  }

  // Reassemble
  let assembled = '';
  for (let idx = 0; idx < total; idx++) {
    assembled += receivedChunks.get(idx);
  }

  assert.equal(assembled, rawPayload, 'Reassembled payload must exactly match original');
  assert.ok(assembled.startsWith('ARIA_AGENT_OBSERVATION:'));
  const parsedObs = JSON.parse(assembled.substring('ARIA_AGENT_OBSERVATION:'.length));
  assert.equal(parsedObs.elements.length, 120);
  assert.equal(parsedObs.elements[2].checked, true);
});

test('createMinimalObservation generates safe fallback observation', async () => {
  const { createMinimalObservation } = await loadAgentObserver();
  const obs = createMinimalObservation('https://example.com', 'Example Page', 'Custom timeout note');
  assert.equal(obs.url, 'https://example.com');
  assert.equal(obs.title, 'Example Page');
  assert.equal(obs.text, 'Custom timeout note');
  assert.deepEqual(obs.elements, []);

  const defaultObs = createMinimalObservation();
  assert.equal(defaultObs.url, '');
  assert.equal(defaultObs.title, 'Untitled');
  assert.ok(defaultObs.text.includes('fallback'));
});

test('observationScript includes iframe traversal, snapshot caching, and resilient fallbacks', async () => {
  const { observationScript } = await loadAgentObserver();
  assert.ok(observationScript.includes('getAllDocs'), 'Should include iframe traversal via getAllDocs');
  assert.ok(observationScript.includes('window.__ARIA_AGENT_OBSERVATION__'), 'Should cache snapshot in window');
  assert.ok(observationScript.includes('[OBSERVE-ERROR-FALLBACK]'), 'Should log fallback on extraction errors');
});

test('executor includes multi-frame support for element resolution', async () => {
  const { buildExecutionScript } = await loadAgentExecutor();
  const script = buildExecutionScript({ action: 'click', element_id: 'e1' });
  assert.ok(script.includes('getAllDocs'), 'Executor should collect all frame documents');
  assert.ok(script.includes('IFRAME'), 'Executor should penetrate iframes during coordinate queries');
});

test('execution state machine: handles pause during execution and unblocks on resume', async () => {
  const { AgentExecutionStateMachine } = await loadExecutionStateMachine();
  const sm = new AgentExecutionStateMachine();

  assert.equal(sm.getState(), 'idle');
  const started = sm.startRun('run_1', 'msg_1', 'tab_1', 'Automate checkout');
  assert.equal(started, true);
  assert.equal(sm.getState(), 'running');
  assert.equal(sm.isRunning(), true);

  // Request pause
  const pauseRequested = sm.requestPause();
  assert.equal(pauseRequested, true);
  assert.equal(sm.getState(), 'pausing');
  assert.equal(sm.isPausing(), true);

  // Pause wait promise
  let resumeFinished = false;
  let resumeResult = false;
  const waitPromise = sm.waitForResume().then((res) => {
    resumeFinished = true;
    resumeResult = res;
    return res;
  });

  // State should now be paused
  assert.equal(sm.getState(), 'paused');
  assert.equal(sm.isPaused(), true);
  assert.equal(resumeFinished, false);

  // Resume execution
  const resumeRequested = sm.requestResume();
  assert.equal(resumeRequested, true);
  assert.equal(sm.getState(), 'running');
  assert.equal(sm.isRunning(), true);

  const unblocked = await waitPromise;
  assert.equal(unblocked, true);
  assert.equal(resumeResult, true);
});

test('execution state machine: stop during execution aborts signal and transitions cleanly to idle', async () => {
  const { AgentExecutionStateMachine } = await loadExecutionStateMachine();
  const sm = new AgentExecutionStateMachine();

  sm.startRun('run_2', 'msg_2', 'tab_1', 'Fill form');
  assert.equal(sm.getState(), 'running');
  assert.equal(sm.isAborted(), false);

  const stopRequested = sm.requestStop();
  assert.equal(stopRequested, true);
  assert.equal(sm.getState(), 'stopping');
  assert.equal(sm.isStopping(), true);
  assert.equal(sm.isAborted(), true);
  assert.equal(sm.getSignal()?.aborted, true);

  sm.confirmStopped();
  assert.equal(sm.getState(), 'idle');
  assert.equal(sm.getRunId(), null);
  assert.equal(sm.getPendingAction(), null);
});

test('execution state machine: blocks queued actions, illegal transitions, and unblocks pause on stop', async () => {
  const { AgentExecutionStateMachine, canTransition } = await loadExecutionStateMachine();
  const sm = new AgentExecutionStateMachine();

  // Illegal direct transitions
  assert.equal(canTransition('idle', 'paused'), false);
  assert.equal(canTransition('idle', 'stopping'), false);
  assert.equal(canTransition('stopping', 'running'), false);
  assert.equal(canTransition('stopping', 'pausing'), false);

  sm.startRun('run_3', 'msg_3', 'tab_1', 'Task');
  sm.requestPause();

  let unblockedResult = null;
  const pausePromise = sm.waitForResume().then((r) => {
    unblockedResult = r;
    return r;
  });

  assert.equal(sm.getState(), 'paused');

  // Stop while paused
  sm.requestStop();
  assert.equal(sm.getState(), 'stopping');
  assert.equal(sm.isAborted(), true);

  // Resume request must be rejected while stopping
  const cannotResume = sm.requestResume();
  assert.equal(cannotResume, false);

  // Pause promise must unblock with false
  const unblocked = await pausePromise;
  assert.equal(unblocked, false);
  assert.equal(unblockedResult, false);

  // startRun must be rejected while stopping
  const cannotStart = sm.startRun('run_4', 'msg_4', 'tab_1', 'Another task');
  assert.equal(cannotStart, false);
});

test('execution state machine: prevents duplicate concurrent runs', async () => {
  const { AgentExecutionStateMachine } = await loadExecutionStateMachine();
  const sm = new AgentExecutionStateMachine();

  const first = sm.startRun('run_a', 'msg_a', 'tab_1', 'First Goal');
  assert.equal(first, true);
  assert.equal(sm.getRunId(), 'run_a');

  // Attempt duplicate run without stopping
  const second = sm.startRun('run_b', 'msg_b', 'tab_1', 'Second Goal');
  assert.equal(second, false);
  assert.equal(sm.getRunId(), 'run_a');
  assert.equal(sm.getState(), 'running');
});

test('execution state machine: handles repeated pause, resume, and stop calls idempotently', async () => {
  const { AgentExecutionStateMachine } = await loadExecutionStateMachine();
  const sm = new AgentExecutionStateMachine();

  sm.startRun('run_idem', 'msg_idem', 'tab_1', 'Idempotency test');

  // Repeated pause requests
  assert.equal(sm.requestPause(), true);
  assert.equal(sm.requestPause(), true);
  sm.confirmPaused();
  assert.equal(sm.requestPause(), true);

  // Resume
  assert.equal(sm.requestResume(), true);
  // Repeated resume when already running
  assert.equal(sm.requestResume(), false);

  // Repeated stop requests
  assert.equal(sm.requestStop(), true);
  assert.equal(sm.requestStop(), true);
  sm.confirmStopped();
  assert.equal(sm.getState(), 'idle');
});

test('consequential action detection: identifies destructive, financial, and irreversible actions', async () => {
  const { isConsequentialAction } = await loadExecutionStateMachine();

  // Financial / checkout
  const buyCheck = isConsequentialAction({ action: 'click', element_id: 'e1' }, 'Buy Now Button');
  assert.equal(buyCheck.isConsequential, true);
  assert.ok(buyCheck.reason.includes('Consequential action detected'));

  const payCheck = isConsequentialAction({ action: 'click', element_id: 'e2' }, 'Proceed to Payment');
  assert.equal(payCheck.isConsequential, true);

  const orderCheck = isConsequentialAction({ action: 'click', element_id: 'e3' }, 'Place Order');
  assert.equal(orderCheck.isConsequential, true);

  // Destructive / deletion
  const deleteCheck = isConsequentialAction({ action: 'click', element_id: 'e4' }, 'Delete Database Record');
  assert.equal(deleteCheck.isConsequential, true);

  const termCheck = isConsequentialAction({ action: 'click', element_id: 'e5' }, 'Terminate Account');
  assert.equal(termCheck.isConsequential, true);

  // Subscription / wire
  const subCheck = isConsequentialAction({ action: 'type', element_id: 'e6', text: 'cancel subscription' });
  assert.equal(subCheck.isConsequential, true);

  const wireCheck = isConsequentialAction({ action: 'click', element_id: 'e7' }, 'Wire Transfer');
  assert.equal(wireCheck.isConsequential, true);

  // Harmless actions
  const harmlessClick = isConsequentialAction({ action: 'click', element_id: 'e8' }, 'Next Page');
  assert.equal(harmlessClick.isConsequential, false);
  assert.equal(harmlessClick.reason, '');

  const harmlessType = isConsequentialAction({ action: 'type_and_submit', element_id: 'e9', text: 'how to make pasta' });
  assert.equal(harmlessType.isConsequential, false);

  const harmlessScroll = isConsequentialAction({ action: 'scroll', direction: 'down', amount: 500 });
  assert.equal(harmlessScroll.isConsequential, false);
});

test('user confirmation workflow: pauses execution and resolves upon user response', async () => {
  const { AgentExecutionStateMachine } = await loadExecutionStateMachine();
  const sm = new AgentExecutionStateMachine();

  sm.startRun('run_confirm', 'msg_confirm', 'tab_1', 'Order food');

  // Trigger confirmation
  let confirmDone = false;
  let confirmResult = false;
  const promptPromise = sm.requestUserConfirmation('Confirm payment of $25.00?').then((r) => {
    confirmDone = true;
    confirmResult = r;
    return r;
  });

  assert.equal(sm.getState(), 'paused');
  const pending = sm.getPendingConfirmation();
  assert.ok(pending);
  assert.equal(pending.message, 'Confirm payment of $25.00?');
  assert.equal(confirmDone, false);

  // User accepts
  sm.respondToConfirmation(true);
  const accepted = await promptPromise;
  assert.equal(accepted, true);
  assert.equal(confirmResult, true);
  assert.equal(sm.getState(), 'running');

  // Test decline workflow
  const declinePromise = sm.requestUserConfirmation('Delete file?');
  assert.equal(sm.getState(), 'paused');
  sm.respondToConfirmation(false);
  const declined = await declinePromise;
  assert.equal(declined, false);
  assert.equal(sm.getPendingAction(), 'Action declined by user');
});

test('executor & DOM invalidation: detects disconnected or missing elements as stale', async () => {
  const { buildExecutionScript } = await loadAgentExecutor();

  const script = buildExecutionScript({ action: 'click', element_id: 'e99' });

  // Disconnected DOM element check
  assert.ok(script.includes('!el.isConnected'), 'Must verify element is connected in the document DOM');
  assert.ok(script.includes('stale: true'), 'Must set stale: true on disconnected or missing elements');
  assert.ok(script.includes('Element was disconnected from the DOM (stale reference)'), 'Must produce descriptive stale disconnect error');
  assert.ok(script.includes('Element not found in DOM or at coordinates (stale reference)'), 'Must report stale when element is missing');
});

test('in-page overlay: keeps browser fully interactive while paused with zero pointer locks', async () => {
  const { getInPageStatusScript } = await loadInPageOverlay();

  const pausedScript = getInPageStatusScript('Paused · Browser is interactive', 4, 'paused');

  // Paused script removes highlights and cursor
  assert.ok(pausedScript.includes('aria-inpage-highlight'), 'Should reference highlight removal');
  assert.ok(pausedScript.includes('aria-inpage-agent-cursor'), 'Should reference cursor removal');
  assert.ok(pausedScript.includes('removeChild'), 'Must remove overlay elements from DOM on pause');
  // Pointer events must not block user interaction
  assert.ok(pausedScript.includes('pointer-events:none;'), 'Status badge must have pointer-events:none to permit interaction');
  assert.ok(pausedScript.includes('PAUSED'), 'Status badge must display PAUSED label');
  // Pulse animation should be disabled when paused, active when running
  assert.equal(pausedScript.includes('animation:ariaPulse'), false, 'Pulse animation must be disabled when paused');
  const runningScript = getInPageStatusScript('Running step', 1, 'running');
  assert.equal(runningScript.includes('animation:ariaPulse'), true, 'Pulse animation must be active when running');
  assert.ok(runningScript.includes('ARIA AGENT'), 'Running badge must display ARIA AGENT label');
});

test('safe resume & user navigation conflict recovery in agentLoop', async () => {
  const { extractYouTubeQuery } = await loadAgentLoop();
  assert.ok(typeof extractYouTubeQuery === 'function');

  // Read agentLoop source to verify safe resume and conflict recovery semantics
  const agentLoopCode = await (await import('node:fs/promises')).readFile(
    join(repoRoot, 'src/services/agent/agentLoop.ts'),
    'utf-8'
  );

  // 1. Safe resume: clears stale observations and plans
  assert.ok(agentLoopCode.includes('wasJustResumed = true'), 'Must flag wasJustResumed on resume');
  assert.ok(agentLoopCode.includes('lastPageHash = null'), 'Must clear previous page attempts on resume');
  assert.ok(agentLoopCode.includes('previousObservationHash = null'), 'Must clear observation hash on resume');

  // 2. User navigation conflict recovery
  assert.ok(agentLoopCode.includes('curUrl.origin !== obsUrl.origin'), 'Must detect URL origin change by user');
  assert.ok(agentLoopCode.includes('[AGENT CONFLICT DETECTED]'), 'Must log conflict detection');
  assert.ok(agentLoopCode.includes('Invalidating plan and re-observing'), 'Must invalidate plan on URL mismatch');

  // 3. Stale element detection handling
  assert.ok(agentLoopCode.includes('if (execResult.stale)'), 'Must handle execResult.stale in main loop');
  assert.ok(agentLoopCode.includes('[AGENT STALE DETECTED]'), 'Must log stale element detection');
  assert.ok(agentLoopCode.includes('Discarding stale plan and re-observing'), 'Must discard stale plan on stale element');
});

test('interaction blocker: generates capturing listeners for all trusted user events and swallows them', async () => {
  const { getInPageInteractionBlockerScript } = await loadInPageOverlay();

  const blockerScript = getInPageInteractionBlockerScript(true);

  // Verifies state flag
  assert.ok(blockerScript.includes('window.__ARIA_AGENT_USER_INPUT_BLOCKED__ = true'), 'Must set input blocked flag to true');

  // Mouse & pointer events
  const mouseEvents = ['click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu'];
  for (const ev of mouseEvents) {
    assert.ok(blockerScript.includes(`'${ev}'`), `Must register capturing listener for ${ev}`);
  }

  // Keyboard typing events
  const keyboardEvents = ['keydown', 'keypress', 'keyup', 'beforeinput'];
  for (const ev of keyboardEvents) {
    assert.ok(blockerScript.includes(`'${ev}'`), `Must register capturing listener for ${ev}`);
  }

  // Scrolling & gestures
  assert.ok(blockerScript.includes("'wheel'"), 'Must register capturing listener for wheel scrolling');
  assert.ok(blockerScript.includes("'touchmove'"), 'Must register capturing listener for touch gestures');

  // Drag & drop & form submit
  assert.ok(blockerScript.includes("'dragstart'"), 'Must intercept drag start');
  assert.ok(blockerScript.includes("'drop'"), 'Must intercept drop');
  assert.ok(blockerScript.includes("'submit'"), 'Must intercept form submissions');

  // Capturing phase and non-passive wheel prevention
  assert.ok(blockerScript.includes('capture: true'), 'Must use capture phase to intercept before page elements');
  assert.ok(blockerScript.includes('passive: false'), 'Must set passive: false to allow preventDefault on wheel/touch');
  assert.ok(blockerScript.includes('e.preventDefault()'), 'Must prevent default behavior');
  assert.ok(blockerScript.includes('e.stopImmediatePropagation()'), 'Must stop immediate propagation');
});

test('interaction blocker: differentiates user hardware input from agent programmatic actions', async () => {
  const { getInPageInteractionBlockerScript } = await loadInPageOverlay();
  const { buildExecutionScript } = await loadAgentExecutor();

  const blockerScript = getInPageInteractionBlockerScript(true);
  const execScript = buildExecutionScript({ action: 'click', element_id: 'btn1' });

  // Blocker checks e.isTrusted
  assert.ok(blockerScript.includes('e.isTrusted === false'), 'Must allow untrusted (synthetic/programmatic) events');
  assert.ok(blockerScript.includes('window.__ARIA_AGENT_DISPATCHING__'), 'Must recognize agent dispatching window flag');

  // Executor sets and clears __ARIA_AGENT_DISPATCHING__
  assert.ok(execScript.includes('window.__ARIA_AGENT_DISPATCHING__ = true'), 'Executor must flag active agent dispatching');
  assert.ok(execScript.includes('window.__ARIA_AGENT_DISPATCHING__ = false'), 'Executor must clear dispatching flag on result or error');

  // Simulate event filtering logic in JavaScript
  let blockedState = true;
  let dispatchingState = false;

  function simulateShouldBlock(event) {
    if (!blockedState) return false;
    if (dispatchingState) return false;
    if (event && event.isTrusted === false) return false;
    return true;
  }

  // 1. User hardware click (isTrusted: true) -> BLOCKED
  assert.equal(simulateShouldBlock({ isTrusted: true, type: 'click' }), true, 'User hardware click must be blocked');

  // 2. User physical typing (isTrusted: true) -> BLOCKED
  assert.equal(simulateShouldBlock({ isTrusted: true, type: 'keydown', key: 'a' }), true, 'User typing must be blocked');

  // 3. User wheel scroll (isTrusted: true) -> BLOCKED
  assert.equal(simulateShouldBlock({ isTrusted: true, type: 'wheel' }), true, 'User scrolling must be blocked');

  // 4. Agent synthetic click (isTrusted: false) -> ALLOWED
  assert.equal(simulateShouldBlock({ isTrusted: false, type: 'click' }), false, 'Agent synthetic click must be allowed');

  // 5. Agent synthetic typing (isTrusted: false) -> ALLOWED
  assert.equal(simulateShouldBlock({ isTrusted: false, type: 'keydown', key: 'Enter' }), false, 'Agent synthetic keydown must be allowed');

  // 6. Agent dispatching window flag active -> ALLOWED even if event has no isTrusted
  dispatchingState = true;
  assert.equal(simulateShouldBlock({ isTrusted: true, type: 'click' }), false, 'Events during agent dispatching window must be allowed');
  dispatchingState = false;
});

test('interaction blocker: unblocking restores normal user interaction', async () => {
  const { getInPageInteractionBlockerScript, getInPageCleanupScript } = await loadInPageOverlay();

  const unblockScript = getInPageInteractionBlockerScript(false);
  const cleanupScript = getInPageCleanupScript();

  // Verifies unblock script sets flag to false and invokes release function
  assert.ok(unblockScript.includes('window.__ARIA_AGENT_USER_INPUT_BLOCKED__ = false'), 'Must clear input blocked flag');
  assert.ok(unblockScript.includes('window.__ARIA_RELEASE_INTERACTION_BLOCK__'), 'Must invoke release function');
  assert.ok(unblockScript.includes('aria-inpage-lock-style'), 'Must remove lock style element');

  // Verifies cleanup script cleans up block flag
  assert.ok(cleanupScript.includes('window.__ARIA_AGENT_USER_INPUT_BLOCKED__ = false'), 'Cleanup must clear input blocked flag');
  assert.ok(cleanupScript.includes('window.__ARIA_RELEASE_INTERACTION_BLOCK__'), 'Cleanup must invoke release function');

  // Test simulation: once unblocked, all user events pass through
  let blockedState = false;
  function simulateShouldBlock(event) {
    if (!blockedState) return false;
    if (event && event.isTrusted === false) return false;
    return true;
  }

  assert.equal(simulateShouldBlock({ isTrusted: true, type: 'click' }), false, 'User click allowed when unblocked');
  assert.equal(simulateShouldBlock({ isTrusted: true, type: 'keydown' }), false, 'User typing allowed when unblocked');
  assert.equal(simulateShouldBlock({ isTrusted: true, type: 'wheel' }), false, 'User scrolling allowed when unblocked');
});

test('agentLoop: manages webview interaction lock lifecycle (start, pause, resume, navigations, cleanup)', async () => {
  const agentLoopCode = await (await import('node:fs/promises')).readFile(
    join(repoRoot, 'src/services/agent/agentLoop.ts'),
    'utf-8'
  );

  // 1. Exports lock and release functions
  assert.ok(agentLoopCode.includes('export async function lockWebviewInteraction'), 'Must export lockWebviewInteraction');
  assert.ok(agentLoopCode.includes('export async function releaseWebviewInteractionLock'), 'Must export releaseWebviewInteractionLock');

  // 2. Locks webview at run start
  assert.ok(agentLoopCode.includes('await lockWebviewInteraction(initialTabId)'), 'Must lock webview interaction at start of agent run');

  // 3. Releases webview lock on pause
  assert.ok(agentLoopCode.includes('await releaseWebviewInteractionLock(controlledTabId)'), 'Must release interaction lock on pause boundary');

  // 4. Re-engages webview lock on resume
  assert.ok(agentLoopCode.includes('await lockWebviewInteraction(controlledTabId)'), 'Must re-lock webview interaction upon resume');


  // Cancellation and final release are exercised by the run tests below.
});

test('BrowserShell & Omnibox: disables address bar and navigation controls while agent is running', async () => {
  const browserShellCode = await (await import('node:fs/promises')).readFile(
    join(repoRoot, 'src/components/BrowserShell.tsx'),
    'utf-8'
  );
  const omniboxCode = await (await import('node:fs/promises')).readFile(
    join(repoRoot, 'src/components/Omnibox.tsx'),
    'utf-8'
  );
  const tabBarCode = await (await import('node:fs/promises')).readFile(
    join(repoRoot, 'src/components/TabBar.tsx'),
    'utf-8'
  );

  // 1. BrowserShell checks isAgentRunning
  assert.ok(browserShellCode.includes("executionState === 'running' || executionState === 'pausing'"), 'Must define isAgentRunning');
  assert.ok(browserShellCode.includes('disabled={!activeTab?.canGoBack || isAgentRunning}'), 'Back button must be disabled when agent is running');
  assert.ok(browserShellCode.includes('disabled={!activeTab?.canGoForward || isAgentRunning}'), 'Forward button must be disabled when agent is running');
  assert.ok(browserShellCode.includes('disabled={isAgentRunning}'), 'Reload and Home buttons must be disabled when agent is running');
  assert.ok(browserShellCode.includes('<Omnibox disabled={isAgentRunning} />'), 'Omnibox must receive disabled={isAgentRunning}');

  // 2. Omnibox handles disabled prop
  assert.ok(omniboxCode.includes('export interface OmniboxProps'), 'Omnibox must declare OmniboxProps');
  assert.ok(omniboxCode.includes('disabled = false'), 'Omnibox must default disabled to false');
  assert.ok(omniboxCode.includes('disabled={disabled}'), 'Omnibox input must pass disabled prop');
  assert.ok(omniboxCode.includes('if (disabled) return;'), 'Omnibox must guard handleInputChange when disabled');

  // 3. TabBar protects active running tab
  assert.ok(tabBarCode.includes('isAgentRunning && tab.id === activeTabId'), 'TabBar must protect active tab when agent is running');
  assert.ok(tabBarCode.includes('Agent running on this tab'), 'TabBar must show tooltip when agent is running on tab');
});

async function loadAgentUtils() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: [
      join(repoRoot, 'src/services/agent.ts'),
      join(repoRoot, 'src/services/utils.ts')
    ],
    outdir: outDir,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['@tauri-apps/api/core', '@tauri-apps/api/event']
  });
  return import(pathToFileURL(join(outDir, 'utils.js')).href + '?cache=' + Date.now());
}

async function loadAgentActions() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: [
      join(repoRoot, 'src/services/agent/actions.ts')
    ],
    outfile: join(outDir, 'actions.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['@tauri-apps/api/core', '@tauri-apps/api/event']
  });
  return import(pathToFileURL(join(outDir, 'actions.js')).href + '?cache=' + Date.now());
}

async function loadAgentExecutor() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: [
      join(repoRoot, 'src/services/agent/executor.ts')
    ],
    outfile: join(outDir, 'executor.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['@tauri-apps/api/core', '@tauri-apps/api/event']
  });
  return import(pathToFileURL(join(outDir, 'executor.js')).href + '?cache=' + Date.now());
}

async function loadAgentLoop() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: [
      join(repoRoot, 'src/services/agent/agentLoop.ts')
    ],
    outfile: join(outDir, 'agentLoop.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['@tauri-apps/api/core', '@tauri-apps/api/event', '@tauri-apps/plugin-http', 'zustand']
  });
  return import(pathToFileURL(join(outDir, 'agentLoop.js')).href + '?cache=' + Date.now());
}

async function loadAgentObserver() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: [
      join(repoRoot, 'src/services/agent/observer.ts')
    ],
    outfile: join(outDir, 'observer.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['@tauri-apps/api/core', '@tauri-apps/api/event']
  });
  return import(pathToFileURL(join(outDir, 'observer.js')).href + '?cache=' + Date.now());
}

async function loadQuizSolver() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: [
      join(repoRoot, 'src/services/agent/quizSolver.ts')
    ],
    outfile: join(outDir, 'quizSolver.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['@tauri-apps/api/core', '@tauri-apps/api/event', '@tauri-apps/plugin-http', 'zustand']
  });
  return import(pathToFileURL(join(outDir, 'quizSolver.js')).href + '?cache=' + Date.now());
}

async function loadExecutionStateMachine() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: [
      join(repoRoot, 'src/services/agent/executionStateMachine.ts')
    ],
    outfile: join(outDir, 'executionStateMachine.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['@tauri-apps/api/core', '@tauri-apps/api/event']
  });
  return import(pathToFileURL(join(outDir, 'executionStateMachine.js')).href + '?cache=' + Date.now());
}

async function loadInPageOverlay() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: [
      join(repoRoot, 'src/services/agent/inPageOverlay.ts')
    ],
    outfile: join(outDir, 'inPageOverlay.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['@tauri-apps/api/core', '@tauri-apps/api/event']
  });
  return import(pathToFileURL(join(outDir, 'inPageOverlay.js')).href + '?cache=' + Date.now());
}


/** Bundle the real runners and store together, replacing only their external I/O. */
async function loadRunHarness() {
  const fixtures = {
    '@tauri-apps/api/core': 'export const invoke = (...args) => io.invoke(...args)',
    '@tauri-apps/api/event': `
      export async function listen(name, handler) {
        if (name === 'tab-metadata-update') {
          io.metadata = handler;
          return () => { io.metadata = null; };
        }
        io.listener = handler;
        return () => { io.listener = null; };
      }`,
    '../ai': `
      export const getActiveProvider = () => ({ chat: (...args) => io.chat(...args) });
      export const getApiKey = () => undefined;`,
    './visualEvents': `
      export function emitAgentVisualEvent() {}
      export function hideAgentCursor() {}
      export function completeAgentVisualAction() {}`
  };
  await mkdir(outDir, { recursive: true });
  const outfile = join(outDir, 'runHarness.js');
  await esbuild.build({
    stdin: {
      resolveDir: repoRoot,
      contents: `
        export * from './src/services/agent/agentLoop';
        export * from './src/services/agent/quizSolver';
        export * from './src/services/agent/navigation';
        export * from './src/services/agent/observer';
        export * from './src/services/agent/messageState';
        export * from './src/store/agentExecutionStore';
        export * from './src/services/agent/executionStateMachine';
        export { io } from 'fixture-io';
      `
    },
    plugins: [{
      name: 'agent-fixtures',
      setup(build) {
        build.onResolve({ filter: /^fixture-io$/ }, () => ({ path: 'io', namespace: 'shared' }));
        build.onLoad({ filter: /.*/, namespace: 'shared' }, () => ({ contents: 'export const io = {}' }));
        build.onResolve({ filter: /.*/ }, ({ path }) =>
          Object.hasOwn(fixtures, path) ? { path, namespace: 'fixture' } : undefined);
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
          contents: "import { io } from 'fixture-io';\n" + fixtures[path]
        }));
      }
    }],
    bundle: true, format: 'esm', external: ['zustand'], outfile
  });
  const app = await import(pathToFileURL(outfile).href + '?id=' + crypto.randomUUID());
  const { io, globalAgentStateMachine: machine } = app;
  const finishes = [];
  const timeline = new Map();
  const navigation = [];
  const locks = [];
  const page = { url: 'https://initial.test/', title: 'Start', elements: [], text: 'Welcome' };
  io.reads = [];
  io.emitLoad = (type, url, label = 'tab-tab') => io.metadata?.({
    payload: { webview_label: label, payload: JSON.stringify({ type, url }) }
  });
  io.invoke = async (cmd, args) => {
    if (cmd === 'set_tab_interaction_lock') locks.push(args.locked);
    if (cmd === 'navigate_tab_webview') {
      navigation.push(args.url);
      page.url = io.redirect ?? args.url;
      page.text = io.destinationText ?? 'Ready';
      io.emitLoad('page_start_load', args.url);
      if (!io.deferLoad) io.emitLoad('page_load', page.url);
    }
    if (args.js === app.observationScript || args.js === app.navigationObservationScript) {
      io.reads.push(args.js === app.observationScript ? 'full' : 'destination');
      io.listener({ payload: 'ARIA_AGENT_OBSERVATION:' + JSON.stringify(page) });
    }
    if (args.js === app.quizExtractScript) {
      io.listener({ payload: 'QUIZ_SNAPSHOT:' + JSON.stringify({ isCompleted: true, options: [] }) });
    }
  };
  io.plans = 0;
  io.chat = async function* () {
    io.plans++;
    yield JSON.stringify(io.action ?? { action: 'done', reason: 'Task complete' });
  };
  const callbacks = {
    msgId: 'message-one', onStatusUpdate() {}, onLog() {},
    onTimelineUpdate: item => timeline.set(item.id, item),
    getTabs: () => [{ id: 'tab', url: page.url, title: page.title }],
    onFinish: (result, success, stopped) => finishes.push({
      result, success, stopped, state: app.useAgentExecutionStore.getState(), locked: locks.at(-1)
    })
  };
  const run = goal => app.runAgentLoop(goal, 'tab', {}, callbacks);
  return { app, machine, page, io, run, callbacks, finishes, navigation, timeline, locks };
}

test('direct open verifies login redirect once and leaves controls ready for another task', async () => {
  const { io, run, machine, callbacks, navigation, timeline, finishes } = await loadRunHarness();
  io.redirect = 'https://accounts.ccbp.in/login';
  const first = run('open learning.ccbp.in');
  assert.equal(machine.getMsgId(), callbacks.msgId);
  await first;
  assert.deepEqual(navigation, ['https://learning.ccbp.in']);
  assert.deepEqual(io.reads, ['destination']);
  assert.equal(io.metadata, null);
  assert.equal(io.plans, 0);
  assert.equal(timeline.size, 1);
  assert.equal([...timeline.values()][0].status, 'success');
  assert.equal(finishes.length, 1);
  const final = finishes[0];
  assert.match(final.result, /accounts\.ccbp\.in/);
  assert.equal(final.success, true);
  assert.equal(final.locked, false);
  assert.equal(final.state.executionState, 'completed');
  for (const key of ['runId', 'msgId', 'tabId', 'goal', 'pendingAction', 'confirmationMessage']) {
    assert.equal(final.state[key], null, key);
  }
  assert.equal(machine.requestStop(), false);
  machine.confirmStopped();
  assert.equal(machine.getState(), 'completed');
  callbacks.msgId = 'message-two';
  const second = run('read this page');
  assert.equal(machine.getMsgId(), 'message-two');
  await second;
  assert.equal(finishes.length, 2);
  assert.equal(finishes[1].state.executionState, 'completed');
  assert.equal(io.plans, 1);
});

test('unavailable YouTube page ends with an error instead of another navigation', async () => {
  const { run, io, finishes, navigation } = await loadRunHarness();
  io.destinationText = "This page isn't available. Sorry about that. Try searching for something else.";
  io.action = { action: 'navigate', url: 'https://www.youtube.com/@yourubw' };
  await run('open yourubw');
  assert.equal(navigation.length, 1);
  assert.equal(io.plans, 1);
  assert.match(finishes[0].result, /unavailable/);
  assert.equal(finishes[0].state.executionState, 'error');
  assert.equal(finishes[0].locked, false);
});

test('open verification respects full URLs and rejects unrelated pages and stale metadata', async () => {
  const { app } = await loadRunHarness();
  const target = 'https://example.com/Lesson?id=A';
  assert.equal(app.directOpenTarget('open ' + target), target);
  assert.equal(app.directOpenTarget('open example.com and search for tools'), null);
  assert.equal(app.directOpenTarget('open youtube and play music'), null);
  const page = { url: target, title: 'Lesson', text: 'Hello', elements: [] };
  assert.equal(app.verifyOpen(target, page).success, true);
  assert.equal(app.verifyOpen(target, app.createMinimalObservation(target, 'Lesson')), null);
  assert.equal(app.verifyOpen(target, { ...page, url: 'https://other.test/' }), null);
  assert.equal(app.verifyOpen(target, { ...page, url: 'https://example.com/' }), null);
  assert.equal(app.verifyOpen(target, { ...page, title: '404 Not Found' }).success, false);
});

test('Stop cancels planning, ignores late model actions, unlocks, and allows a new run', async () => {
  const { run, io, machine, finishes, navigation, locks } = await loadRunHarness();
  const planning = Promise.withResolvers();
  const lateResponse = Promise.withResolvers();
  io.chat = async function* (_, { signal }) {
    planning.resolve(signal);
    await lateResponse.promise;
    yield JSON.stringify({ action: 'navigate', url: 'https://unexpected.test' });
  };
  const running = run('open a result');
  const signal = await planning.promise;
  await machine.stopAndWait();
  await running;
  assert.equal(signal.aborted, true);
  lateResponse.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(navigation, []);
  assert.deepEqual(locks, [true, false]);
  assert.equal(io.listener, null);
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0].stopped, true);
  assert.equal(finishes[0].state.executionState, 'idle');
  assert.equal(machine.getRunId(), null);
  assert.equal(machine.startRun('next', 'new', 'tab', 'new task'), true);
});

test('stalled planning is bounded and a provider exception also ends the run', async () => {
  const { io, run, finishes } = await loadRunHarness();
  io.action = { action: 'click', element_id: 'missing' };
  await run('click a link');
  assert.equal(io.plans, 4);
  assert.equal(finishes[0].success, false);
  io.chat = async function* () { throw new Error('Offline'); };
  await run('read the page');
  assert.equal(finishes.length, 2);
  assert.match(finishes[1].result, /Offline/);
  assert.equal(finishes[1].state.executionState, 'error');
  assert.equal(finishes[1].locked, false);
});

test('quiz completion releases the lock and a saved completed card cannot inherit a later stop', async () => {
  const { app, callbacks, finishes, machine } = await loadRunHarness();
  await app.runAutoQuizSolver('tab', {}, callbacks);
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0].state.executionState, 'completed');
  assert.equal(finishes[0].locked, false);
  const previous = app.restoreMessage({
    running: true, paused: true, executionState: 'stopping', status: 'Completed',
    pendingAction: 'Stopping...', result: 'Opened', timeline: []
  });
  machine.startRun('other', 'message-two', 'tab', 'another task');
  machine.requestStop();
  assert.equal(previous.executionState, 'completed');
  assert.equal(previous.running, false);
  assert.equal(previous.paused, false);
  assert.equal(previous.pendingAction, undefined);
});

test('declining confirmation never leaves the runner paused or submits the action', async () => {
  const { run, io, machine, finishes, navigation } = await loadRunHarness();
  io.action = { action: 'navigate', url: 'https://example.com/checkout' };
  const pending = Promise.withResolvers();
  const unsubscribe = machine.subscribe(() => {
    if (machine.getPendingConfirmation()) pending.resolve();
  });
  const running = run('continue to checkout');
  await pending.promise;
  unsubscribe();
  assert.equal(machine.getState(), 'paused');
  assert.equal(machine.startRun('duplicate', 'duplicate', 'tab', 'duplicate'), false);
  machine.respondToConfirmation(false);
  await running;
  assert.deepEqual(navigation, []);
  assert.equal(finishes[0].success, false);
  assert.equal(finishes[0].state.executionState, 'error');
  assert.equal(finishes[0].state.confirmationMessage, null);
  assert.equal(finishes[0].locked, false);
});

test('Stop during DOM observation removes the listener and releases the webview', async () => {
  const { app, run, io, machine, finishes, locks } = await loadRunHarness();
  const observing = Promise.withResolvers();
  const invoke = io.invoke;
  io.invoke = async (cmd, args) => {
    if (args.js === app.observationScript) return observing.resolve();
    return invoke(cmd, args);
  };
  const running = run('read the page');
  await observing.promise;
  app.cancelActiveAgentRun();
  await running;
  assert.deepEqual(locks, [true, false]);
  assert.equal(io.listener, null);
  assert.equal(io.plans, 0);
  assert.equal(machine.getState(), 'idle');
  assert.equal(finishes.length, 1);
});

test('agent reuses a verified snapshot for the next plan and re-locks after navigation', async () => {
  const { run, io, finishes, locks } = await loadRunHarness();
  const actions = [
    { action: 'navigate', url: 'https://next.test/' },
    { action: 'done', reason: 'Arrived' }
  ];
  io.chat = async function* () { yield JSON.stringify(actions.shift()); };
  await run('follow the link');
  assert.equal(finishes[0].success, true);
  assert.deepEqual(io.reads, ['full', 'full']);
  assert.deepEqual(locks, [true, true, false]);
});

test('only a matching tab load wakes navigation, and Stop removes the listener', async () => {
  const { io, run, machine, finishes } = await loadRunHarness();
  io.deferLoad = true;
  const pending = run('open example.com');
  await new Promise(resolve => setImmediate(resolve));
  io.emitLoad('page_load', 'https://example.com/', 'tab-other');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(io.reads, []);
  assert.equal(typeof io.metadata, 'function');
  machine.requestStop();
  await pending;
  assert.equal(io.metadata, null);
  assert.equal(finishes[0].stopped, true);
  assert.equal(finishes[0].locked, false);
});

test('compact destination script reports the visible page without walking controls', async () => {
  const { navigationObservationScript } = await loadAgentObserver();
  const location = { href: 'https://example.com/' };
  const document = { title: 'Example', body: { innerText: 'Welcome' }, readyState: 'complete' };
  const window = { addEventListener() {} };
  new Function('window', 'document', 'location', navigationObservationScript)(window, document, location);
  const payload = new URL(location.href).searchParams.get('payload');
  assert.deepEqual(JSON.parse(payload.slice('ARIA_AGENT_OBSERVATION:'.length)), {
    url: 'https://example.com/', title: 'Example', text: 'Welcome', elements: []
  });
});

test('missing load events fall back to a destination check without repeating navigation', async () => {
  const { io, run, finishes, navigation } = await loadRunHarness();
  io.deferLoad = true;
  await run('open example.com');
  assert.equal(finishes[0].success, true);
  assert.deepEqual(navigation, ['https://example.com']);
  assert.deepEqual(io.reads, ['destination']);
  assert.equal(io.metadata, null);
});

test('a loading tab gets a new observation instead of a cached plan', async () => {
  const { run, io, callbacks, finishes } = await loadRunHarness();
  const tabs = callbacks.getTabs;
  callbacks.getTabs = () => tabs().map(tab => ({ ...tab, loading: true }));
  const actions = [
    { action: 'navigate', url: 'https://next.test/' },
    { action: 'done', reason: 'Arrived' }
  ];
  io.chat = async function* () { yield JSON.stringify(actions.shift()); };
  await run('follow the link');
  assert.equal(finishes[0].success, true);
  assert.deepEqual(io.reads, ['full', 'full', 'full']);
});
 
test('a failed observation is retried without asking the model to keep waiting', async () => {
  const { app, run, io, finishes } = await loadRunHarness();
  const invoke = io.invoke;
  let reads = 0;
  io.invoke = async (cmd, args) => {
    if (args.js === app.observationScript) {
      reads++;
      io.listener({ payload: 'ARIA_AGENT_OBSERVATION_ERROR:unavailable' });
      return;
    }
    return invoke(cmd, args);
  };
  await run('compare two offers');
  assert.equal(reads, 2);
  assert.equal(io.plans, 0);
  assert.equal(finishes[0].success, false);
  assert.equal(finishes[0].locked, false);
});

test('a blank page with only the agent badge is retried locally, while text-only pages work', async () => {
  const { page, io, run, finishes } = await loadRunHarness();
  page.text = 'ARIA AGENT | Step 2 | Observing page';
  await run('read this page');
  assert.equal(io.plans, 0);
  assert.equal(io.reads.length, 3);
  assert.equal(finishes[0].success, false);
  page.text = 'Samsung Galaxy S24 256GB in stock';
  await run('read this page');
  assert.equal(io.plans, 1);
  assert.equal(finishes[1].success, true);
});

test('compact recovery reads the current page when the full message is lost', async () => {
  const { app, io, run, finishes } = await loadRunHarness();
  const invoke = io.invoke;
  io.invoke = async (cmd, args) => {
    if (args.js === app.observationScript) return;
    if (args.js === app.recoveryObservationScript) {
      const location = { href: 'https://initial.test/' };
      const document = { title: 'Shop', body: { innerText: 'Available' }, querySelectorAll: () => [] };
      new Function('window', 'document', 'location', args.js)({ addEventListener() {} }, document, location);
      io.listener({ payload: new URL(location.href).searchParams.get('payload') });
      return;
    }
    return invoke(cmd, args);
  };
  await run('read this page');
  assert.equal(io.plans, 1);
  assert.equal(finishes[0].success, true);
});

test('comparison retains evidence across tabs and cannot finish after the first store', async () => {
  const { io, page, run, callbacks, finishes } = await loadRunHarness();
  const first = 'https://www.amazon.in/search';
  const second = 'https://www.flipkart.com/search';
  const duplicate = 'https://amazon.in/product';
  io.destinationText = 'S24 256GB first offer';
  const actions = [
    { action: 'navigate', url: first },
    { action: 'done', reason: 'Premature' },
    { action: 'navigate', url: duplicate, target: 'new_tab' },
    { action: 'done', reason: 'Duplicate store' },
    { action: 'navigate', url: second },
    { action: 'done', reason: 'Both offers compared' }
  ];
  const prompts = [];
  const opened = [];
  io.chat = async function* (messages) {
    prompts.push(messages[1].content);
    yield JSON.stringify(actions.shift());
  };
  callbacks.addTab = async url => {
    opened.push(url);
    page.url = url;
    page.text = url === duplicate ? 'Same shop' : 'S24 256GB second offer';
    return url === duplicate ? 'duplicate' : 'other';
  };
  callbacks.getTabs = () => [{ id: 'tab', url: first }, { id: 'other', url: second }, { id: 'duplicate', url: duplicate }];
  const tabs = callbacks.getTabs;
  callbacks.getTabs = () => opened.length ? tabs() : [{ id: 'tab', url: page.url }];
  await run('Compare Amazon India and Flipkart in separate tabs. Check both websites.');
  assert.deepEqual(opened, [duplicate, second]);
  assert.equal(finishes[0].result, 'Both offers compared');
  assert.match(prompts.at(-1), /first offer/);
  assert.match(prompts.at(-1), /second offer/);
  assert.doesNotMatch(prompts.at(-1), /Welcome/);
});

async function loadTabLayoutHarness() {
  await mkdir(outDir, { recursive: true });
  const outfile = join(outDir, 'tabLayout.js');
  await esbuild.build({
    stdin: {
      resolveDir: repoRoot,
      contents: `
        export { useBrowserStore } from './src/store/browserStore';
        export { syncTabLayout } from './src/services/tabLayout';
        export { calls } from 'test-shell';
      `
    },
    banner: { js: `
      const localStorage = { getItem: () => null, setItem() {} };
      const document = { documentElement: { classList: { toggle() {} } } };
    ` },
    plugins: [{
      name: 'test-shell',
      setup(build) {
        build.onResolve({ filter: /^(test-shell|@tauri-apps\/api\/(core|webview)|\.\.\/services\/db)$/ },
          () => ({ path: 'shell', namespace: 'mock' }));
        build.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `
          export const calls = [];
          export const invoke = async (cmd, args) => { calls.push({ cmd, ...args }); };
          export const getAllWebviews = async () => ['main', 'tab-a', 'tab-b', 'tab-orphan'].map(label => ({ label }));
          const empty = async () => [];
          export { empty as dbLoadTabs, empty as dbSaveTab, empty as dbDeleteTab,
            empty as dbAddHistory, empty as dbGetHistory, empty as dbGetBookmarks,
            empty as dbAddBookmark, empty as dbDeleteBookmark, empty as dbGetReadingList,
            empty as dbAddReadingListItem, empty as dbMarkReadingListRead, empty as dbDeleteReadingListItem };
        ` }));
      }
    }],
    bundle: true, format: 'esm', external: ['zustand'], outfile
  });
  return import(pathToFileURL(outfile).href + '?id=' + crypto.randomUUID());
}

test('two simultaneous shell mounts create only one startup tab', async () => {
  const { useBrowserStore, calls } = await loadTabLayoutHarness();
  const { initStore } = useBrowserStore.getState();
  await Promise.all([initStore(), initStore()]);
  assert.equal(useBrowserStore.getState().tabs.length, 1);
  assert.equal(calls.filter(call => call.cmd === 'create_tab_webview').length, 1);
});

test('sidebar layout hides leaked native views and only shows the latest tab inside its measured bounds', async () => {
  const { syncTabLayout, calls } = await loadTabLayoutHarness();
  const rect = { left: 0, top: 74, width: 840, height: 726 };
  await Promise.all([
    syncTabLayout('a', { ...rect, width: 1200 }, false, true),
    syncTabLayout('b', rect, false, true)
  ]);
  assert.deepEqual(calls.filter(c => c.x < 0).map(c => c.webviewLabel), ['tab-a', 'tab-orphan']);
  assert.deepEqual(calls.filter(c => c.x >= 0), [
    { cmd: 'resize_tab_webview', webviewLabel: 'tab-b', x: 0, y: 74, width: 840, height: 726 }
  ]);
  calls.length = 0;
  await syncTabLayout('a', { ...rect, left: 360 }, false, true);
  assert.equal(calls.at(-1).webviewLabel, 'tab-a');
  assert.equal(calls.at(-1).x, 360);
  calls.length = 0;
  await syncTabLayout('a', rect, true, true);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.x < 0));
});

test('background tabs pause players and block playlist autoplay until reselected', async () => {
  const { runInNewContext } = await import('node:vm');
  const { syncTabLayout, calls } = await loadTabLayoutHarness();
  const rect = { left: 0, top: 88, width: 900, height: 700 };
  const listeners = new Set();
  class Player {
    paused = false;
    pause() { this.paused = true; }
    play() {
      this.paused = false;
      for (const listener of listeners) listener({ target: this });
    }
  }
  const video = new Player();
  const audio = new Player();
  const context = {
    window: {}, HTMLMediaElement: Player,
    document: {
      querySelectorAll: selector => selector === 'video, audio' ? [video, audio] : [],
      addEventListener(type, fn, capture) { if (type === 'play' && capture) listeners.add(fn); },
      removeEventListener(type, fn, capture) { if (type === 'play' && capture) listeners.delete(fn); }
    }
  };
  const mediaCalls = () => calls.filter(c => c.cmd === 'eval_tab_webview');
  const apply = label => runInNewContext(mediaCalls().find(c => c.webviewLabel === label).js, context);

  await syncTabLayout('a', rect, false, true);
  apply('tab-a');
  assert.equal(video.paused, false);
  apply('tab-orphan');
  assert.ok(video.paused && audio.paused);
  calls.length = 0;
  await syncTabLayout('a', { ...rect, width: 720 }, false, true);
  assert.equal(mediaCalls().length, 0);
  await syncTabLayout('b', rect, false, true);
  apply('tab-a');
  const next = new Player();
  next.play();
  assert.equal(next.paused, true);
  assert.equal(listeners.size, 1);
  calls.length = 0;
  await syncTabLayout('a', rect, false, true);
  apply('tab-a');
  assert.equal(next.paused, true);
  next.play();
  assert.equal(next.paused, false);
  assert.equal(listeners.size, 0);
});

test('completed Aria cards render tables and safe links without active controls', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createElement } = await import('react');
  const outfile = join(outDir, 'sidebar.mjs');
  await esbuild.build({
    entryPoints: ['src/components/sidepanel/SidePanelChat.tsx'],
    bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile,
    plugins: [{
      name: 'mock-browser-store',
      setup(build) {
        build.onResolve({ filter: /store\/browserStore$/ }, () => ({ path: 'browser', namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const useBrowserStore = {};' }));
      },
    }],
  });
  const { SidePanelChat } = await import(pathToFileURL(outfile).href);
  const result = [
    '| Site | Price |', '| --- | --- |', '| [Store](https://example.org/) | ₹500 |',
    '', '[unsafe](javascript:alert(1))', '', '<script>alert(1)</script>',
  ].join('\n');
  const html = renderToStaticMarkup(createElement(SidePanelChat, {
    inputValue: '', providerName: 'Demo', messages: [{
      id: 'done', role: 'assistant', messageType: 'agent',
      agentData: { executionState: 'completed', status: 'Completed', goal: 'Compare', result, logs: ['internal trace'], timeline: [] },
    }],
  }));
  assert.match(html, /Agent status: Completed/);
  assert.match(html, /<table>/);
  assert.match(html, /href="https:\/\/example.org\/"/);
  assert.match(html, /₹500/);
  assert.doesNotMatch(html, /javascript:|<script|internal trace|Pause agent|Stop agent/i);
});
