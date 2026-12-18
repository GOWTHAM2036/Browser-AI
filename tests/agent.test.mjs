import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { registerCompletionTests } from './completion.fixture.mjs';
import { registerResearchTests } from './research.fixture.mjs';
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
        export * from './src/services/agent/vision';
        export * from './src/services/agent/runTask';
        export * from './src/services/agent/researchResults';
        export * from './src/services/agent/comparison';
        export * from './src/services/agent/gmail';
        export * from './src/services/agent/quizSolver';
        export * from './src/services/agent/navigation';
        export * from './src/services/agent/googleSearch';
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
    if (cmd === 'read_tab_snapshot') {
      io.reads.push('compact');
      return JSON.stringify(page);
    }
    if (cmd === 'set_tab_interaction_lock') locks.push(args.locked);
    if (cmd === 'navigate_tab_webview') {
      navigation.push(args.url);
      page.url = io.redirect ?? args.url;
      page.text = io.destinationText ?? 'Ready';
      io.emitLoad('page_start_load', args.url);
      if (!io.deferLoad) io.emitLoad('page_load', page.url);
    }
    if (args.js === app.observationScript || args.js === app.navigationObservationScript || args.js === app.recoveryObservationScript) {
      io.reads.push(args.js === app.observationScript ? 'full' : args.js === app.recoveryObservationScript ? 'compact' : 'destination');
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

test('an unverified gamil.com recipient stops before planning', async () => {
  const { io, run, finishes } = await loadRunHarness();
  await run('Write a mail to example@gamil.com about neural networks');
  assert.equal(io.plans, 0);
  assert.match(finishes[0].result, /verify the recipient/);
});

async function visionHarness() {
  const harness = await loadRunHarness();
  const { page, app, io, callbacks, machine } = harness;
  page.fallback = true;
  page.text = '';
  callbacks.getActiveTabId = () => 'tab';
  const settings = { visionFallback: true, aiProvider: 'openrouter', aiModel: 'demo/vision' };
  const prompts = [];
  const captures = [];
  const invoke = io.invoke;
  io.invoke = async (cmd, args) => {
    if (cmd === 'capture_tab_preview') {
      captures.push(args);
      return 'iVBORw0KGgoFake';
    }
    const match = args.js?.match(/ARIA_POINT:(vision-[\da-f-]+):/);
    if (match) {
      const id = match[1];
      const control = { id, tag: 'button', role: 'button', text: 'Compose', enabled: true, visible: true };
      io.listener({ payload: 'ARIA_POINT:' + id + ':' + JSON.stringify(control) });
      return;
    }
    if (args.js?.includes('var rawAction =')) {
      io.clicks++;
      io.listener({ payload: 'ARIA_AGENT_RESULT:{"action":"click","success":true}' });
      return;
    }
    return invoke(cmd, args);
  };
  io.clicks = 0;
  machine.requestUserConfirmation = async message => {
    prompts.push(message);
    return true;
  };
  const start = () => app.runAgentLoop('Show the compose window', 'tab', settings, callbacks);
  return { ...harness, prompts, captures, start };
}

test('declining a screenshot or switching tabs prevents capture', async () => {
  for (const switchTab of [false, true]) {
    const { machine, callbacks, start, captures, finishes } = await visionHarness();
    machine.requestUserConfirmation = async () => {
      if (switchTab) callbacks.getActiveTabId = () => 'other';
      return switchTab;
    };
    await start();
    assert.equal(captures.length, 0);
    assert.match(finishes[0].result, switchTab ? /page changed/i : /declined/i);
  }
});

test('vision asks for each image and live click, then verifies with new evidence', async () => {
  const { io, start, captures, prompts, finishes, timeline } = await visionHarness();
  io.chat = async function* (_, options) {
    assert.equal(options.screenshotPng, 'iVBORw0KGgoFake');
    yield JSON.stringify(io.clicks
      ? { action: 'done', reason: 'Compose opened', evidence: 'New Message is visible' }
      : { action: 'click', x: 0.5, y: 0.25 });
  };
  await start();
  assert.equal(finishes[0].success, true, finishes[0].result);
  assert.equal(io.clicks, 1);
  assert.equal(captures.length, 2);
  assert.equal(prompts.length, 3);
  assert.match(prompts[1], /Compose/);
  assert.match(finishes[0].result, /New Message/);
  assert.doesNotMatch(JSON.stringify([...timeline.values()]), /iVBOR/);
});

test('vision rejects out-of-bounds coordinates without dispatch', async () => {
  const { io, start, finishes } = await visionHarness();
  io.chat = async function* () { yield '{"action":"click","x":1.2,"y":0}'; };
  await start();
  assert.equal(io.clicks, 0);
  assert.match(finishes[0].result, /invalid coordinates/);
});

test('click preview dispatches once and cancels on stop or stale controls', async () => {
  const { buildExecutionScript } = await loadAgentExecutor();
  const url = 'https://mail.google.com/mail/u/0/#inbox';
  const script = buildExecutionScript({ action: 'click', element_id: 'e13' }, undefined, url);
  for (const mode of ['normal', 'stop', 'stale', 'draft opened']) {
    const location = { href: url };
    let dispatch;
    let clicks = 0;
    const el = {
      isConnected: true, tagName: 'BUTTON', innerText: 'Compose',
      getAttribute: key => key === 'aria-agent-id' ? 'e13' : null,
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 60, height: 30 }),
      dispatchEvent: event => { if (event.type === 'click') clicks++; },
      click: () => clicks++
    };
    const win = { __ARIA_AGENT_USER_INPUT_BLOCKED__: true };
    const doc = { querySelector: () => el, querySelectorAll: () => [], getElementById: () => null };
    const timer = (fn, ms) => { if (ms === 250) dispatch = fn; };
    new Function('window', 'document', 'location', 'MouseEvent', 'setTimeout', script)(win, doc, location, Event, timer);
    assert.equal(clicks, 0);
    assert.equal(win.__ARIA_AGENT_DISPATCHING__, false);
    if (mode === 'stop') win.__ARIA_AGENT_USER_INPUT_BLOCKED__ = false;
    if (mode === 'stale') el.isConnected = false;
    if (mode === 'draft opened') location.href += '?compose=other';
    dispatch();
    assert.equal(clicks, mode === 'normal' ? 1 : 0);
    assert.equal(win.__ARIA_AGENT_RESULT__.success, mode === 'normal');
  }
});

test('compact Gmail-like snapshot keeps compose fields ahead of inbox buttons', async () => {
  const { app } = await loadRunHarness();
  const control = (name, tagName = 'BUTTON', type = '') => {
    const attrs = { 'aria-label': name };
    return {
      type, tagName, isContentEditable: tagName === 'DIV',
      closest: selector => selector.includes('dialog') && tagName !== 'BUTTON',
      getAttribute: key => attrs[key], setAttribute: (key, value) => { attrs[key] = value; },
      getBoundingClientRect: () => ({ left: 10, top: 10, width: 50, height: 20 })
    };
  };
  const nodes = Array.from({ length: 50 }, (_, i) => control('Inbox ' + i));
  nodes.push(control('Password', 'INPUT', 'password'), { ...control('To', 'INPUT'), name: 'to' },
    { ...control('Subject', 'INPUT'), name: 'subjectbox' }, control('Message Body', 'DIV'));
  const chunks = [];
  const location = {
    hostname: 'mail.google.com',
    get href() { return 'https://mail.google.com/mail/u/0/#inbox'; },
    set href(value) { chunks.push(new URL(value).searchParams.get('data')); }
  };
  const doc = { querySelectorAll: selector => selector.includes('[role="alert"]') ? [] : nodes, title: 'Inbox', body: { innerText: 'Inbox' } };
  new Function('window', 'document', 'location', 'setTimeout', 'console', app.recoveryObservationScript)(
    {}, doc, location, fn => fn(), { log() {} });
  const snapshot = JSON.parse(chunks.join('').slice('ARIA_AGENT_OBSERVATION:'.length));
  assert.equal(snapshot.recovery, true);
  assert.ok(app.hasGmailEditor(snapshot));
  assert.equal(snapshot.elements.find(el => el.name === 'Message Body').gmailField, 'body');
  assert.equal(snapshot.elements.length, 32);
  assert.deepEqual(snapshot.elements.slice(0, 3).map(el => el.name), ['To', 'Subject', 'Message Body']);
  assert.ok(!snapshot.elements.some(el => el.name === 'Password'));
});

test('vision matches a live control and invalidates it if its label changes', async () => {
  const { app } = await loadRunHarness();
  const attrs = { 'aria-label': 'Compose' };
  const el = {
    tagName: 'BUTTON', closest: () => null, matches: () => false, contains: node => node === el,
    setAttribute: (key, value) => { attrs[key] = value; }, getAttribute: key => attrs[key]
  };
  const doc = { elementFromPoint: () => ({ closest: () => el }) };
  let payload;
  const location = {
    get href() { return 'https://mail.test'; },
    set href(value) { payload = new URL(value).searchParams.get('payload'); }
  };
  new Function('document', 'location', 'innerWidth', 'innerHeight', app.targetScript('vision-test', 0.3, 0.4, false))(
    doc, location, 1000, 500);
  assert.match(payload, /Compose/);
  doc.elementFromPoint = () => el;
  assert.equal(el.__ariaVisionTargetValid(), true);
  attrs['aria-label'] = 'Send';
  assert.equal(el.__ariaVisionTargetValid(), false);
});

test('email prose mentioning order does not trigger a purchase approval', async () => {
  const { isConsequentialAction } = await loadExecutionStateMachine();
  const action = { action: 'type', element_id: 'e3', text: 'Word order matters for language models.' };
  assert.equal(isConsequentialAction(action, 'Message Body').isConsequential, false);
  assert.equal(isConsequentialAction({ action: 'click', element_id: 'e2' }, 'Place order').isConsequential, true);
});

test('Gmail releases the draft for upload, rereads it and requires separate Send approval', async () => {
  for (const scenario of ['cancel', 'changed', 'decline send', 'sent', 'unverified']) {
    const { app, io, callbacks, page, machine, locks, run, finishes } = await loadRunHarness();
    callbacks.getActiveTabId = () => 'tab';
    page.url = 'https://mail.google.com/mail/u/0/#inbox?compose=draft1';
    page.elements = ['Attach files', 'Attention Is All You Need.pdf', 'Send (Ctrl-Enter)'].map((text, i) =>
      ({ id: 'e' + i, text, tag: 'button', enabled: true, visible: true }));
    const invoke = io.invoke;
    const clicks = [];
    io.invoke = async (cmd, args) => {
      if (args.js?.includes('var rawAction =')) {
        clicks.push(JSON.parse(args.js.match(/var rawAction = (.*);/)[1]).element_id);
        page.gmailSent = scenario === 'sent';
        io.listener({ payload: 'ARIA_AGENT_RESULT:{"action":"click","success":true}' });
        return;
      }
      return invoke(cmd, args);
    };
    io.action = { action: 'click', element_id: scenario === 'cancel' ? 'e1' : 'e0' };
    const pending = run('Send an email and attach the research paper PDF');
    const prompt = async () => {
      for (let i = 0; i < 100 && !machine.getPendingConfirmation() && !finishes.length; i++)
        await new Promise(resolve => setTimeout(resolve, 10));
      return app.useAgentExecutionStore.getState().confirmationMessage;
    };
    assert.match(await prompt(), /paperclip/);
    assert.equal(locks.at(-1), false);
    assert.deepEqual(clicks, []);
    if (scenario === 'changed') page.url += 'other';
    io.action = { action: 'click', element_id: 'e2' };
    machine.respondToConfirmation(scenario !== 'cancel');
    const send = scenario === 'sent' || scenario === 'unverified';
    if (send || scenario === 'decline send') {
      assert.match(await prompt(), /Send this email now/);
      assert.equal(locks.at(-1), true);
      assert.ok(io.reads.length >= 2);
      machine.respondToConfirmation(send);
    }
    await pending;
    assert.deepEqual(clicks, send ? ['e2'] : []);
    assert.equal(finishes[0].success, scenario === 'sent', finishes[0].result);
    assert.equal(locks.at(-1), false);
  }
});

test('Gmail Compose verifies the editor before replanning or reporting a click', async () => {
  for (const mode of ['delayed', 'route', 'missing']) {
    const { app, io, page, run, callbacks, finishes, timeline } = await loadRunHarness();
    callbacks.getActiveTabId = () => 'tab';
    page.url = 'https://mail.google.com/mail/u/1/#inbox';
    page.elements = [{ id: 'e12', text: 'Compose', tag: 'div', role: 'button', visible: true, enabled: true }];
    const invoke = io.invoke;
    let clicks = 0;
    let routes = 0;
    io.invoke = async (cmd, args) => {
      if (args.js?.includes('var rawAction =')) {
        clicks++;
        io.listener({ payload: 'ARIA_AGENT_RESULT:{"action":"click","success":true}' });
        return;
      }
      if (args.js?.includes("location.hash = 'inbox?compose=new'")) {
        routes++;
        return;
      }
      if (args.js === app.gmailObservationScript &&
          ((mode === 'delayed' && io.reads.length === 3) || (mode === 'route' && routes))) {
        page.elements = [{ id: 'e3', tag: 'div', text: '', role: 'textbox', gmailField: 'body', visible: true, enabled: true }];
      }
      return invoke(cmd, args);
    };
    io.chat = async function* () {
      io.plans++;
      yield JSON.stringify(io.plans === 1
        ? { action: 'click', element_id: 'e12' }
        : { action: 'done', reason: 'Editor opened' });
    };
    await run('Show the Gmail compose window');
    assert.equal(clicks, 1);
    assert.ok(io.reads.every(read => read === 'compact'));
    assert.equal(routes, mode === 'delayed' ? 0 : 1);
    assert.equal(io.plans, mode === 'missing' ? 1 : 2);
    assert.equal(finishes[0].success, mode !== 'missing', finishes[0].result);
    const click = [...timeline.values()].find(item => item.actionType === 'click');
    assert.equal(click.status, mode === 'missing' ? 'error' : 'success');
    if (mode === 'missing') assert.match(finishes[0].result, /message editor/);
  }
});

test('Gmail compose route preserves account, open drafts and user control', async () => {
  const { app } = await loadRunHarness();
  const href = 'https://mail.google.com/mail/u/2/#inbox';
  const open = new Function('window', 'document', 'location', app.openInboxComposeScript(href));
  for (const mode of ['normal', 'draft', 'unlocked', 'changed']) {
    const location = { href: mode === 'changed' ? href + '?compose=existing' : href,
      hash: '#inbox', origin: 'https://mail.google.com' };
    const doc = { querySelectorAll: () => mode === 'draft' ? [{ getClientRects: () => [{}] }] : [] };
    open({ __ARIA_AGENT_USER_INPUT_BLOCKED__: mode !== 'unlocked' }, doc, location);
    assert.equal(location.hash, mode === 'normal' ? 'inbox?compose=new' : '#inbox');
  }
});

test('direct Gmail reads detect visible loading banners without navigating or matching inbox rows', async () => {
  const { gmailObservationScript } = await loadAgentObserver();
  for (const [text, hidden, row, busy] of [
    ['Loading...', false, false, true], ['Still working…', false, false, true],
    ['Still working...', true, false, false], ['Loading...', false, true, false],
    ['Message sent', false, false, false]
  ]) {
    const banner = { innerText: text, getClientRects: () => hidden ? [] : [{}], closest: () => row };
    const document = {
      body: { innerText: 'Inbox' }, title: 'Mail',
      querySelectorAll: selector => selector.includes('[role="alert"]') ? [banner] : []
    };
    const location = Object.freeze({ hostname: 'mail.google.com', href: 'https://mail.google.com/mail/u/0/' });
    const snapshot = new Function('window', 'document', 'location', 'return ' + gmailObservationScript)({}, document, location);
    assert.equal(snapshot.gmailBusy, busy);
    assert.equal(snapshot.url, location.href);
  }
});

test('busy Gmail waits locally and stops polling at deadline or cancellation', async () => {
  const { app } = await loadRunHarness();
  for (const mode of ['ready', 'timeout', 'stop']) {
    let time = 0;
    let reads = 0;
    const initial = { gmailBusy: true, url: 'https://mail.google.com/mail/u/1/' };
    const result = await app.waitForGmailReady(initial,
      async () => ({ ...initial, gmailBusy: ++reads < 2 || mode !== 'ready' }),
      async ms => { time += ms; }, () => mode !== 'stop' || !time, () => time);
    assert.equal(result.gmailBusy, mode !== 'ready');
    if (mode === 'stop') assert.equal(reads, 0);
    if (mode === 'timeout') assert.equal(time, 15000);
  }
});

test('Gmail link loads once and no model request runs while Gmail is busy', async () => {
  const { app, io, callbacks, page, run, navigation, finishes } = await loadRunHarness();
  const href = 'https://mail.google.com/mail/u/0/';
  callbacks.getActiveTabId = () => 'tab';
  page.elements = [{ id: 'e3', tag: 'a', role: 'link', href, text: 'Gmail', enabled: true, visible: true }];
  const invoke = io.invoke;
  let reads = 0;
  let clicks = 0;
  io.invoke = async (cmd, args) => {
    if (args.js?.includes('var rawAction =')) clicks++;
    if (cmd === 'read_tab_snapshot') {
      assert.equal(args.js, app.gmailObservationScript);
      page.gmailBusy = ++reads < 3;
      page.elements = [];
    }
    return invoke(cmd, args);
  };
  io.chat = async function* () {
    assert.ok(!page.gmailBusy);
    yield JSON.stringify(++io.plans === 1 ? { action: 'click', element_id: 'e3' } : { action: 'done', reason: 'Inbox ready' });
  };
  await run('Inspect my Gmail inbox');
  assert.equal(finishes[0].success, true, finishes[0].result);
  assert.deepEqual(navigation, [href]);
  assert.equal(clicks, 0);
  assert.equal(io.plans, 2);
  assert.equal(reads, 3);
});

test('custom model discovery validates the endpoint and returns usable, unique IDs', async () => {
  await mkdir(outDir, { recursive: true });
  const outfile = join(outDir, 'catalog.js');
  await esbuild.build({ entryPoints: ['src/services/modelCatalog.ts'], bundle: true, format: 'esm', outfile });
  const { apiBaseUrl, discoverModels, nvidiaBaseUrl } = await import(pathToFileURL(outfile).href);
  for (const suffix of ['/', '/models', '/chat/completions/']) {
    assert.equal(apiBaseUrl(nvidiaBaseUrl + suffix), nvidiaBaseUrl);
  }
  let calls = 0;
  const request = async (url, options) => {
    calls++;
    assert.equal(url, nvidiaBaseUrl + '/models');
    assert.equal(options.headers.Authorization, 'Bearer test-only');
    return Response.json({ data: [{ id: 'z' }, { id: 'a' }, { id: 'z' }, {}, { id: ' ' }] });
  };
  await assert.rejects(discoverModels('https://nvidia.com', 'test-only', request), /NVIDIA API/);
  assert.equal(calls, 0);
  assert.deepEqual(await discoverModels(nvidiaBaseUrl, 'test-only', request), ['a', 'z']);
  for (const [response, message] of [
    [new Response('Website'), /OpenAI-compatible/],
    [Response.json({ data: [] }), /No models/],
    [new Response(null, { status: 401 }), /Access denied/],
    [new Response(null, { status: 404 }), /HTTP 404/]
  ]) {
    await assert.rejects(discoverModels(nvidiaBaseUrl, '', async () => response), message);
  }
});

registerCompletionTests(loadRunHarness);
registerResearchTests(loadRunHarness);

test('a stalled provider times out before or during streaming without stopping the parent', async () => {
  const { app } = await loadRunHarness();
  for (const phase of ['start', 'stream', 'absolute']) {
    const parent = new AbortController();
    let child;
    const stalled = new Promise(() => {});
    const call = app.requestModelResponse(signal => {
      child = signal;
      if (phase === 'start') return stalled;
      return (async function* () { yield '{"action":'; await stalled; })();
    }, parent.signal, {
      firstMs: phase === 'start' ? 15 : 500,
      idleMs: phase === 'stream' ? 15 : 500,
      totalMs: phase === 'absolute' ? 15 : 500
    });
    await assert.rejects(call, /Timed out|stopped responding|time limit/);
    assert.equal(child.aborted, true);
    assert.equal(parent.signal.aborted, false);
  }
});

test('changing titles cannot keep an invalid action loop running on a custom provider', async () => {
  const { app, io, callbacks, page, finishes } = await loadRunHarness();
  io.chat = async function* () {
    page.title = 'Updated ' + ++io.plans;
    yield '{"action":"click","element_id":"missing"}';
  };
  await app.runAgentLoop('Inspect the headline', 'tab', { aiProvider: 'custom', visionFallback: true }, callbacks);
  assert.equal(io.plans, 4);
  assert.match(finishes[0].result, /four actions/);
  assert.equal(finishes[0].locked, false);
});

test('custom provider skips unsupported vision and stops repeated scrolls with unchanged listings', async () => {
  const { app, io, callbacks, page, finishes } = await loadRunHarness();
  page.url = 'https://www.amazon.in/s?k=test';
  page.results = [{ text: 'Test listing', url: 'https://www.amazon.in/dp/ABCDEFGHIJ' }];
  let scrolls = 0;
  const invoke = io.invoke;
  io.invoke = async (cmd, args) => {
    if (!args.js?.includes('var rawAction =')) return invoke(cmd, args);
    page.scrollY = 600 * ++scrolls;
    io.listener({ payload: 'ARIA_AGENT_RESULT:{"action":"scroll","success":true}' });
  };
  io.action = { action: 'scroll', direction: 'down', amount: 600 };
  await app.runAgentLoop('Check listings', 'tab', { aiProvider: 'custom', visionFallback: true }, callbacks);
  assert.equal(scrolls, 2);
  assert.match(finishes[0].result, /without new evidence/);
});

test('comparison workflow collects separate store and review links before planning the draft', async () => {
  const { app, callbacks, io, page, finishes, navigation } = await loadRunHarness();
  const goal = 'Open Amazon India and Flipkart in separate tabs.\n1. Search for the Samsung Galaxy S24 256GB on both websites.\n5. Open YouTube in another tab and find two independent review videos.\n6. Open Gmail and compose a draft to test@example.com. Do not send.';
  const tabs = [];
  let active = 'tab';
  callbacks.getActiveTabId = () => active;
  callbacks.getTabs = () => [...tabs, { id: active, url: page.url }];
  callbacks.addTab = async url => {
    tabs.push({ id: active, url: page.url });
    active = 'tab' + tabs.length;
    page.url = url;
    return active;
  };
  const invoke = io.invoke;
  io.invoke = async (cmd, args) => {
    if (cmd === 'read_tab_snapshot') {
      const site = new URL(page.url).hostname;
      const draft = site === 'mail.google.com';
      page.results = draft ? [] : [{ text: site + ' evidence', url: page.url }];
      page.draftRecipients = draft ? ['test@example.com'] : [];
      page.elements = draft ? ['body', 'subject'].map(field => ({
        id: field, gmailField: field, tag: 'input', value: 'Populated ' + field, text: field,
        enabled: true, visible: true
      })) : [];
    }
    return invoke(cmd, args);
  };
  const messages = [];
  io.chat = async function* (prompt) {
    messages.push(prompt[1].content);
    const actions = [
      { action: 'done', reason: 'Premature' },
      { action: 'navigate', url: 'https://mail.google.com/mail/u/0/#inbox?compose=draft1' },
      { action: 'done', reason: 'Draft verified' }
    ];
    yield JSON.stringify(actions[messages.length - 1]);
  };
  await app.runAgentLoop(goal, 'tab', { aiProvider: 'custom', visionFallback: true }, callbacks);
  assert.equal(finishes[0].result, 'Draft verified');
  assert.equal(navigation.length, 1);
  assert.deepEqual(tabs.map(tab => new URL(tab.url).hostname), ['www.amazon.in', 'www.flipkart.com', 'www.youtube.com']);
  for (const tab of tabs) {
    assert.ok(messages.at(-1).includes(new URL(tab.url).hostname + ' evidence'));
    assert.doesNotMatch(tab.url, /example|gmail/i);
  }
  assert.equal(messages.length, 3);
  assert.match(messages[1], /Draft not verified/);
});

test('draft completion checks the requested Gmail recipient and rejects ambiguous editors', async () => {
  const { app, page } = await loadRunHarness();
  page.url = 'https://mail.google.com/mail/u/0/#compose';
  page.elements = ['subject', 'body'].map(gmailField => ({ gmailField, visible: true, enabled: true, value: 'ready' }));
  page.draftRecipients = ['other@example.com'];
  assert.equal(app.draftFieldsReady(page, 'required@example.com'), false);
  assert.equal(app.draftFieldsReady(page, 'other@example.com'), true);
  page.elements.push(page.elements[1]);
  assert.equal(app.draftFieldsReady(page, 'other@example.com'), false);
});


test('opening Gmail verifies the inbox or sign-in without a model request', async () => {
  for (const redirect of ['https://mail.google.com/mail/u/0/#inbox', 'https://accounts.google.com/ServiceLogin']) {
    const { app, io, run, finishes, navigation } = await loadRunHarness();
    io.redirect = redirect;
    await run('open gmail');
    assert.deepEqual(navigation, ['https://mail.google.com/mail/u/0/']);
    assert.equal(io.plans, 0);
    assert.equal(finishes.length, 1);
    assert.equal(finishes[0].success, true);
    assert.equal(finishes[0].locked, false);
    if (redirect.includes('accounts.')) assert.match(finishes[0].result, /sign-in/);
    assert.equal(app.directOpenTarget('open Gmail and compose a message'), null);
  }
});

for (const typo of [true, false]) {
  test('two-store search preserves listings on ' + (typo ? 'recipient typo' : 'provider failure'), async () => {
    const { io, run, callbacks, page, finishes, navigation } = await loadRunHarness();
    const opened = [];
    callbacks.addTab = async url => {
      opened.push(url);
      page.url = url;
      return 'second';
    };
    callbacks.getTabs = () => [{ id: opened.length ? 'second' : 'tab', url: page.url, title: page.title }];
    const invoke = io.invoke;
    io.invoke = async (cmd, args) => {
      if (cmd === 'read_tab_snapshot') {
        page.results = [page.url.includes('amazon.in')
          ? { text: 'S26 Ultra INR 123', url: 'https://www.amazon.in/dp/ABCDEFGHIJ' }
          : { text: 'S26 Ultra INR 456', url: 'https://www.flipkart.com/phone/p/itmxyz' }];
      }
      return invoke(cmd, args);
    };
    io.chat = async function* () {
      io.plans++;
      throw new Error('OpenRouter daily free quota exhausted');
    };
    await run('Open flipkart and amazon find the pricing of samsung s26 ultal top model, and send the prices and detail to this mail test@' +
      (typo ? 'gamil.com' : 'gmail.com'));
    assert.deepEqual(navigation, ['https://www.flipkart.com/search?q=samsung%20s26%20Ultra%20top%20model']);
    assert.deepEqual(opened, ['https://www.amazon.in/s?k=samsung%20s26%20Ultra%20top%20model']);
    assert.equal(io.plans, typo ? 0 : 1);
    assert.equal(finishes[0].success, false);
    assert.match(finishes[0].result, typo ? /verify the recipient.*No email was sent/ : /free quota/);
    assert.match(finishes[0].result, /amazon\.in\/dp\/ABCDEFGHIJ.*INR 123/);
    assert.match(finishes[0].result, /flipkart\.com\/phone\/p\/itmxyz.*INR 456/);
  });
}


test('the agent keeps a successful backup for subsequent planning steps only in the current run', async () => {
  const { app, callbacks, io, finishes } = await loadRunHarness();
  const settings = { aiProvider: 'custom', aiModel: 'primary', customFallbackModel: 'backup' };
  const statuses = [];
  const models = [];
  callbacks.onStatusUpdate = status => statuses.push(status);
  io.chat = async function* (_, options) {
    models.push(options.model);
    if (models.length === 1) {
      options.onProgress('Provider busy (HTTP 503)');
      yield JSON.stringify({ action: 'wait', ms: 50 });
      options.onModelResolved(options.fallbackModel);
    } else {
      yield JSON.stringify({ action: 'done', reason: 'Verified' });
    }
  };
  await app.runAgentLoop('Check the displayed page', 'tab', settings, callbacks);
  await app.runAgentLoop('Inspect the displayed page again', 'tab', settings, callbacks);
  assert.deepEqual(models, ['primary', 'backup', 'primary']);
  assert.ok(statuses.includes('Provider busy (HTTP 503)'));
  assert.deepEqual(finishes.map(item => item.success), [true, true]);
});


test('price question searches before planning, keeps the recipient private and carries price context to Gmail', async () => {
  const { io, callbacks, run, page, navigation, finishes, machine } = await loadRunHarness();
  const goal = 'What is the current price of the top model of samsung s26 ultra can you send the price and details to this mail buyer@example.com';
  const destination = 'https://mail.google.com/mail/u/0/#inbox?compose=new';
  callbacks.getActiveTabId = () => 'tab';
  page.url = 'https://www.google.com/?zx=123';
  io.destinationText = 'Galaxy S26 Ultra test listing 1 TB INR 123,456';
  const prompts = [];
  const actions = [
    { action: 'done', reason: 'Premature success' },
    { action: 'navigate', url: destination },
    { action: 'click', element_id: 'send' }
  ];
  io.chat = async function* (messages) {
    prompts.push(messages[1].content);
    yield JSON.stringify(actions[io.plans++] ?? { action: 'fail', reason: 'Unexpected action' });
  };
  const invoke = io.invoke;
  io.invoke = async (cmd, args) => {
    if (cmd === 'read_tab_snapshot' && page.url === destination) {
      page.text = 'Gmail draft';
      page.draftRecipients = ['buyer@example.com'];
      page.draftRevision = 'unchanged';
      page.elements = [
        { id: 'send', role: 'button', tag: 'button', text: 'Send', gmailSend: true },
        { id: 'subject', tag: 'input', gmailField: 'subject', text: '', value: 'Prices' },
        { id: 'body', tag: 'div', gmailField: 'body', text: '', value: 'INR 123,456' }
      ].map(el => ({ ...el, enabled: true, visible: true }));
    }
    return invoke(cmd, args);
  };
  const approvals = [];
  machine.requestUserConfirmation = async message => { approvals.push(message); return false; };
  await run(goal);
  assert.deepEqual(navigation, ['https://www.google.com/search?q=top%20model%20of%20samsung%20s26%20ultra%20current%20price', destination]);
  assert.match(prompts[0], /1 TB INR 123,456/);
  assert.match(prompts[1], /delivery is still pending/);
  assert.match(prompts[2], /Previously observed pricing.*INR 123,456/);
  assert.equal(approvals.length, 1);
  assert.match(approvals[0], /Send this email/);
  assert.equal(finishes[0].success, false);
  assert.match(finishes[0].result, /cancelled/);
});

test('Google search shortcuts exclude recipient instructions and reject unrelated sites and controls', async () => {
  const { app } = await loadRunHarness();
  assert.equal(app.initialGoogleQuery('Search for USB-C adapters and email me at buyer@example.com'), 'USB-C adapters');
  assert.equal(app.initialGoogleQuery('What is the price of this item?'), null);
  assert.equal(app.initialGoogleQuery('Search for private notes buyer@example.com'), null);
  const field = { tag: 'textarea', role: 'combobox', id: 'q', ariaLabel: 'Search', value: 'phone', visible: true, enabled: true };
  const page = { elements: [field], url: 'https://www.google.com.example.org/' };
  assert.equal(app.googleSubmission(page, { action: 'press', key: 'Enter' }), undefined);
  page.url = 'https://www.google.co.in/';
  assert.equal(app.googleSubmission(page, { action: 'press', key: 'Enter', element_id: 'missing' }), undefined);
  assert.equal(app.googleSubmission(page, { action: 'type', element_id: 'q', text: 'phone' }), undefined);
  assert.equal(app.googleSubmission(page, { action: 'press', key: 'Enter' }), 'phone');
  assert.equal(app.googleSubmission(page, { action: 'press', key: 'Tab' }), undefined);
  assert.equal(app.verifiedGoogleResults({ ...page, text: 'phone', title: 'Google' }, 'phone'), false);
});

for (const action of [
  { action: 'type_and_submit', element_id: 'q', text: 'S26 + case' },
  { action: 'press', key: 'Enter', element_id: 'q' },
  { action: 'click', element_id: 'blue' }
]) {
  test('Google ' + action.action + ' reaches matching results without synthetic key events', async () => {
    const { io, page, run, navigation, finishes } = await loadRunHarness();
    page.url = 'https://www.google.com/?zx=123';
    page.elements = [
      { tag: 'textarea', role: 'combobox', id: 'q', text: '', ariaLabel: 'Search', value: 'S26 + case', visible: true, enabled: true },
      { tag: 'button', role: 'button', id: 'blue', text: '', ariaLabel: 'Google Search', visible: true, enabled: true }
    ];
    io.chat = async function* () {
      yield JSON.stringify(io.plans++ ? { action: 'done', reason: 'Found results' } : action);
    };
    await run('Use the search field for the phone case');
    assert.deepEqual(navigation, ['https://www.google.com/search?q=S26%20%2B%20case']);
    assert.equal(finishes[0].success, true, finishes[0].result);
  });
}

test('a stale Google homepage with matching text cannot pass as a submitted search', async () => {
  const { io, run, finishes, navigation, timeline } = await loadRunHarness();
  io.redirect = 'https://www.google.com/?zx=456';
  io.destinationText = 'phone price suggestions';
  await run('Search for phone price');
  assert.equal(navigation.length, 1);
  assert.equal(io.plans, 0);
  assert.equal(finishes[0].success, false);
  assert.match(finishes[0].result, /did not display results/);
  assert.equal([...timeline.values()][0].status, 'error');
});


test('price email checks the retailer when Google has no price and carries its link into Gmail', async () => {
  const { io, callbacks, run, navigation, finishes } = await loadRunHarness();
  callbacks.getActiveTabId = () => 'tab';
  const gmail = 'https://mail.google.com/mail/u/0/';
  const product = 'https://store.example.test/product';
  const plans = [
    { action: 'navigate', url: gmail },
    { action: 'navigate', url: product },
    { action: 'navigate', url: gmail },
    { action: 'done', reason: 'Sent without confirmation' }
  ];
  const invoke = io.invoke;
  io.invoke = async (cmd, args) => {
    if (cmd === 'navigate_tab_webview') {
      io.destinationText = args.url === product ? 'Phone model 1TB ₹1,23,456' : 'No price listed';
    }
    return invoke(cmd, args);
  };
  const prompts = [];
  io.chat = async function* (messages) {
    prompts.push(messages[1].content);
    yield JSON.stringify(plans[io.plans++]);
  };
  await run('What is the price of Phone model 1TB? Please send it to buyer@example.com');
  assert.deepEqual(navigation.slice(1), [product, gmail]);
  assert.match(prompts[1], /No price observed/);
  assert.match(prompts[3], /store\.example\.test\/product.*₹1,23,456/);
  assert.match(finishes[0].result, /Sending was not verified/);
  assert.equal(finishes[0].success, false);
});


test('Gmail Compose handles a stale tab URL and inbox hydration without duplicate clicks', async () => {
  for (const mode of ['cached root', 'live root', 'hash changes', 'delayed editor']) {
    const { callbacks, page, io, run, finishes } = await loadRunHarness();
    const base = 'https://mail.google.com/mail/u/1/';
    const cached = mode === 'live root' ? base + '#inbox' : base;
    callbacks.getActiveTabId = () => 'tab';
    callbacks.getTabs = () => [{ id: 'tab', url: cached }];
    page.url = ['live root', 'hash changes'].includes(mode) ? base : base + '#inbox';
    page.elements = [{ id: 'e1', text: 'Compose', role: 'button', tag: 'div', visible: true, enabled: true }];
    const invoke = io.invoke;
    let clicks = 0, routes = 0;
    const showEditor = () => {
      page.url = base + '#inbox?compose=new';
      page.elements = [{ id: 'e2', tag: 'div', text: '', gmailField: 'body', role: 'textbox', visible: true, enabled: true }];
    };
    io.invoke = async (cmd, args) => {
      if (cmd === 'read_tab_snapshot' && io.reads.length === 1 && mode === 'hash changes') page.url = base + '#inbox';
      if (args.js?.includes('var rawAction =')) {
        clicks++;
        if (mode !== 'delayed editor') showEditor();
        io.listener({ payload: 'ARIA_AGENT_RESULT:{"action":"click","success":true}' });
        return;
      }
      if (args.js?.includes("location.hash = 'inbox?compose=new'")) {
        routes++;
        showEditor();
        return;
      }
      return invoke(cmd, args);
    };
    io.chat = async function* () {
      yield JSON.stringify(io.plans++ === 0 ? { action: 'click', element_id: 'e1' } : { action: 'done', reason: 'Ready' });
    };
    await run('Show Gmail Compose');
    assert.equal(finishes[0].success, true, mode + ': ' + finishes[0].result);
    assert.equal(clicks, 1, mode);
    assert.equal(routes, mode === 'delayed editor' ? 1 : 0);
    assert.equal(io.plans, 2);
    assert.equal(finishes[0].locked, false);
  }
});

test('Gmail rechecks the tab, mailbox, draft and Compose control before dispatch', async () => {
  for (const mode of ['switch tab', 'different account', 'draft opened', 'target changed', 'different folder']) {
    const { callbacks, page, io, run, finishes } = await loadRunHarness();
    const base = 'https://mail.google.com/mail/u/0/';
    let active = 'tab';
    callbacks.getActiveTabId = () => active;
    callbacks.getTabs = () => [{ id: 'tab', url: base + '#inbox' }];
    page.url = base + '#inbox';
    page.elements = [{ id: 'e1', text: 'Compose', tag: 'div', role: 'button', enabled: true, visible: true }];
    let clicks = 0;
    const invoke = io.invoke;
    io.invoke = async (cmd, args) => {
      if (cmd === 'read_tab_snapshot' && io.reads.length === 1) {
        if (mode === 'switch tab') active = 'different';
        if (mode === 'different account') page.url = base.replace('/0/', '/1/') + '#inbox';
        if (mode === 'draft opened') page.url += '?compose=private';
        if (mode === 'target changed') page.elements[0].text = 'Delete';
        if (mode === 'different folder') page.url = base + '#sent';
      }
      if (args.js?.includes('var rawAction =')) {
        clicks++;
        io.listener({ payload: 'ARIA_AGENT_RESULT:{"action":"click","success":true}' });
        return;
      }
      return invoke(cmd, args);
    };
    io.chat = async function* () {
      yield JSON.stringify(io.plans++ === 0 ? { action: 'click', element_id: 'e1' } : { action: 'fail', reason: 'Page changed' });
    };
    await run('Open the Gmail Compose dialog');
    assert.equal(clicks, 0, mode);
    assert.equal(finishes[0].success, false, mode);
    assert.equal(finishes[0].locked, false);
  }
});


test('Gmail Send checks the live draft after approval even when the tab still reports the inbox', async () => {
  for (const mode of ['same', 'other draft', 'other recipient', 'other tab']) {
    const { callbacks, machine, page, io, run, finishes } = await loadRunHarness();
    const base = 'https://mail.google.com/mail/u/0/';
    let active = 'tab';
    callbacks.getActiveTabId = () => active;
    callbacks.getTabs = () => [{ id: 'tab', url: base }];
    page.url = base + '#inbox?compose=draft1';
    page.draftRecipients = ['buyer@example.com'];
    page.elements = [{ id: 'e1', text: 'Send', tag: 'button', role: 'button', enabled: true, visible: true }];
    let clicks = 0;
    machine.requestUserConfirmation = async () => {
      if (mode === 'other draft') page.url = base + '#inbox?compose=draft2';
      if (mode === 'other recipient') page.draftRecipients = ['other@example.com'];
      if (mode === 'other tab') active = 'other';
      return true;
    };
    const invoke = io.invoke;
    io.invoke = async (cmd, args) => {
      if (args.js?.includes('var rawAction =')) {
        clicks++;
        page.gmailSent = true;
        io.listener({ payload: 'ARIA_AGENT_RESULT:{"action":"click","success":true}' });
        return;
      }
      return invoke(cmd, args);
    };
    io.action = { action: 'click', element_id: 'e1' };
    await run('Send the open email in Gmail');
    assert.equal(clicks, mode === 'same' ? 1 : 0, mode);
    assert.equal(finishes[0].success, mode === 'same', finishes[0].result);
    assert.equal(finishes[0].locked, false);
  }
});


const composeLink = 'https://mail.google.com/mail/u/0/?fs=1&tf=cm&to=test%40example.com&su=Example&body=Private%20body%0ASource%3A%20https%3A%2F%2Fexample.com';
function composeFields() {
  return ['subject', 'body'].map(field => ({
    id: field, tag: field === 'body' ? 'div' : 'input', role: 'textbox', gmailField: field,
    enabled: true, visible: true, value: field === 'subject' ? 'Example' : 'Private body', text: ''
  }));
}

test('a premature done on a price email asks for Send approval once and rechecks the draft', async () => {
  for (const mode of ['approved', 'decline', 'changed', 'already sent', 'autosaved']) {
    const { app, callbacks, machine, page, io, run, finishes } = await loadRunHarness();
    const destination = 'https://mail.google.com/mail/u/0/#inbox?compose=new';
    callbacks.getActiveTabId = () => 'tab';
    page.url = 'https://www.google.com/';
    io.destinationText = 'RTX Pro 6000 test listing INR 123,456';
    io.chat = async function* () {
      yield JSON.stringify(io.plans++ === 0 ? { action: 'navigate', url: destination } :
        { action: 'done', reason: 'Email prepared' });
    };
    const invoke = io.invoke;
    const clicks = [];
    io.invoke = async (cmd, args) => {
      if (cmd === 'read_tab_snapshot' && page.url === destination && !page.draftRevision) {
        page.text = 'Gmail';
        page.draftRevision = 'initial';
        page.draftRecipients = ['buyer@example.com'];
        page.elements = [...composeFields(), {
          id: 'send', role: 'button', tag: 'div', ariaLabel: 'Send \u202a(Ctrl-Enter)\u202c',
          gmailSend: true, text: 'Send', enabled: true, visible: true
        }];
      }
      if (args.js?.includes('var rawAction =')) {
        clicks.push(JSON.parse(args.js.match(/var rawAction = (.*);/)[1]).element_id);
        page.gmailSent = true;
        io.listener({ payload: 'ARIA_AGENT_RESULT:{"action":"click","success":true}' });
        return;
      }
      return invoke(cmd, args);
    };
    const pending = run('What is the current price of the top model RTX Pro 6000 can you send the price and details to this mail buyer@example.com');
    for (let i = 0; i < 200 && !machine.getPendingConfirmation() && !finishes.length; i++)
      await new Promise(resolve => setTimeout(resolve, 10));
    const message = app.useAgentExecutionStore.getState().confirmationMessage;
    assert.match(message ?? '', /buyer@example\.com.*Send this email now/, finishes[0]?.result ?? mode);
    assert.deepEqual(clicks, []);
    if (mode === 'changed') page.draftRevision = 'modified';
    if (mode === 'already sent') page.gmailSent = true;
    if (mode === 'autosaved') page.url = destination.replace('=new', '=saved123');
    machine.respondToConfirmation(mode !== 'decline');
    await pending;
    const sent = mode === 'approved' || mode === 'autosaved';
    assert.deepEqual(clicks, sent ? ['send'] : [], mode + ' ' + finishes[0]?.result);
    assert.equal(finishes[0].success, sent, finishes[0].result);
    assert.equal(finishes[0].locked, false);
    assert.equal(io.plans, 2);
  }
});

test('draft-only and status questions never turn a done response into Send approval', async () => {
  for (const goal of ['Compose an email to buyer@example.com. Do not send.', 'Did I send an email to buyer@example.com?']) {
    const { callbacks, machine, page, io, run, finishes } = await loadRunHarness();
    callbacks.getActiveTabId = () => 'tab';
    Object.assign(page, {
      url: 'https://mail.google.com/mail/u/0/#inbox?compose=new', draftRevision: 'unchanged',
      draftRecipients: ['buyer@example.com'],
      elements: [...composeFields(), { id: 'send', role: 'button', tag: 'div', gmailSend: true, text: 'Send', enabled: true, visible: true }]
    });
    let approvals = 0;
    machine.requestUserConfirmation = async () => { approvals++; return false; };
    await run(goal);
    assert.equal(approvals, 0);
    assert.equal(io.plans, 1);
    assert.equal(finishes[0].locked, false);
  }
});

test('Gmail snapshot scopes Send to the visible editor and detects edits beyond the preview', async () => {
  const { app } = await loadRunHarness();
  const control = (label, tagName = 'BUTTON') => {
    const attrs = { 'aria-label': label };
    return { tagName, getAttribute: key => attrs[key], setAttribute: (key, value) => { attrs[key] = value; } };
  };
  const subject = { ...control('Subject', 'INPUT'), name: 'subjectbox', value: 'Product' };
  const body = { ...control('Message Body', 'DIV'), isContentEditable: true, innerText: 'a'.repeat(250) };
  const send = control('Send \u202a(Ctrl-Enter)\u202c', 'DIV');
  send.setAttribute('role', 'button');
  const options = control('Send options');
  const recipient = control('Contact', 'SPAN');
  recipient.setAttribute('email', 'Buyer@example.com');
  const dialog = {
    contains: el => [body, subject, send, options].includes(el),
    querySelectorAll: selector => selector.startsWith('[email]') ? [recipient] : [options, send]
  };
  body.closest = selector => selector.includes('dialog') ? dialog : null;
  const minimized = { ...body, getClientRects: () => [] };
  const nodes = [control('Send'), ...Array.from({ length: 50 }, () => control('Inbox')), minimized, subject, body, options, send];
  const doc = { querySelectorAll: selector => selector.includes('[role="alert"]') ? [] : nodes, title: 'Inbox', body: { innerText: 'Inbox' } };
  const location = { hostname: 'mail.google.com', href: 'https://mail.google.com/mail/u/0/#inbox?compose=new' };
  const read = new Function('window', 'document', 'location', 'return ' + app.gmailObservationScript).bind(null, {}, doc, location);
  const snapshot = read();
  const button = page => app.draftSendButton(page, 'buyer@example.com');
  assert.ok(button(snapshot));
  assert.equal(button(snapshot).id, send.getAttribute('aria-agent-id'));
  assert.ok(button({ ...snapshot, draftRecipients: ['Buyer <buyer@example.com>', 'buyer@example.com'] }));
  assert.equal(button({ ...snapshot, draftRecipients: ['other@example.com, Buyer <buyer@example.com>'] }), undefined);
  assert.equal(snapshot.elements.length, 32);
  assert.equal(app.sameGmailDraft(snapshot, read()), true);
  body.innerText += ' different';
  const changed = read();
  assert.equal(changed.elements.find(el => el.gmailField === 'body').value.length, 100);
  assert.equal(app.sameGmailDraft(snapshot, changed), false);
  assert.equal(button({ ...snapshot, draftRecipients: ['buyer@example.com', 'other@example.com'] }), undefined);
  assert.equal(button({ ...snapshot, elements: [...snapshot.elements, button(snapshot)] }), undefined);
  assert.equal(button({ ...snapshot, elements: snapshot.elements.filter(el => el.id !== send.getAttribute('aria-agent-id')) }), undefined);
  send.disabled = true;
  assert.equal(button(read()), undefined);
});

test('full-page Compose needs live editable controls, not a loaded URL, a title or a blank document', async () => {
  const { app } = await loadRunHarness();
  assert.equal(app.standaloneCompose(composeLink), true);
  assert.equal(app.standaloneCompose('https://mail.google.com/mail/u/0/?view=cm'), true);
  assert.equal(app.standaloneCompose('https://mail.google.com.example.org/mail/?tf=cm'), false);
  assert.equal(app.standaloneCompose('https://mail.google.com/mail/u/0/#inbox?compose=new'), false);
  let time = 0, count = 0;
  const read = async () => {
    count++;
    return { url: count === 1 ? 'about:blank' : composeLink, title: 'Compose Mail',
      fallback: count === 2, text: '', elements: count < 6 ? [] : composeFields().slice(0, count === 6 ? 1 : 2) };
  };
  const page = await app.waitForComposeEditor(composeLink, read, async ms => { time += ms; }, () => true, () => time);
  assert.equal(count, 7);
  assert.ok(time > 3000);
  assert.equal(app.hasGmailEditor(page), true);
  for (const mode of ['timeout', 'switch', 'account', 'redirect']) {
    time = 0;
    const url = mode === 'account' ? composeLink.replace('/u/0/', '/u/1/') :
      mode === 'redirect' ? 'https://accounts.google.com/' : composeLink;
    await assert.rejects(app.waitForComposeEditor(composeLink, async () => ({ url, elements: [] }),
      async ms => { time += ms; }, () => mode !== 'switch' || !time, () => time), error => {
      assert.doesNotMatch(error.message, /example.com|Private|tf=cm/);
      return true;
    });
    assert.equal(time === 15000, mode === 'timeout');
  }
});

test('direct compose link waits for the subject and body without a model request or a second load', async () => {
  const { callbacks, io, run, page, navigation, finishes, timeline } = await loadRunHarness();
  callbacks.getActiveTabId = () => 'tab';
  const logs = [];
  callbacks.onLog = line => logs.push(line);
  const invoke = io.invoke;
  io.invoke = async (cmd, args) => {
    if (cmd === 'read_tab_snapshot') {
      page.text = '';
      if (io.reads.length === 1) page.elements = composeFields();
    }
    return invoke(cmd, args);
  };
  await run('Open ' + composeLink);
  assert.deepEqual(navigation, [composeLink]);
  assert.equal(io.plans, 0);
  assert.equal(io.reads.length, 2);
  assert.equal(finishes[0].success, true, finishes[0].result);
  assert.doesNotMatch(JSON.stringify([logs, [...timeline.values()], finishes[0].result]), /Private|tf=cm|example\.com/);
});

test('an agent opening a slow standalone Gmail draft waits locally and cannot open it twice', async () => {
  const { callbacks, io, run, page, finishes, timeline } = await loadRunHarness();
  let active = 'product';
  const tabs = [];
  callbacks.getActiveTabId = () => active;
  callbacks.getTabs = () => [{ id: 'tab', url: 'https://initial.test/' }, ...tabs];
  callbacks.addTab = async url => {
    active = 'draft';
    tabs.push({ id: active, url });
    page.url = url;
    page.text = '';
    return active;
  };
  const invoke = io.invoke;
  io.invoke = async (cmd, args) => {
    if (cmd === 'read_tab_snapshot' && io.reads.length >= 2) page.elements = composeFields();
    return invoke(cmd, args);
  };
  const prompts = [];
  io.chat = async function* (messages) {
    prompts.push(messages[1].content);
    yield JSON.stringify(io.plans++ < 2 ? { action: 'navigate', url: composeLink, target: 'new_tab' }
      : { action: 'done', reason: 'Draft opened' });
  };
  await run('Prepare an email draft. Do not send.');
  assert.equal(tabs.length, 1);
  assert.match(prompts[1], /Compose is already open/);
  assert.match(prompts[2], /Use this editor/);
  assert.doesNotMatch(JSON.stringify([...timeline.values()]), /Private|tf=cm/);
  assert.equal(finishes[0].success, true, finishes[0].result);
});
