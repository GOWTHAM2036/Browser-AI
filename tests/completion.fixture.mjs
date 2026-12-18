import assert from 'node:assert/strict';
import test from 'node:test';

const draftUrl = 'https://mail.google.com/mail/u/0/#inbox?compose=draft1';

async function setup(loadRunHarness, element, plans, onDispatch) {
  const harness = await loadRunHarness();
  const { callbacks, page, io } = harness;
  callbacks.getActiveTabId = () => 'tab';
  page.elements = [{ id: 'e1', text: '', visible: true, enabled: true, ...element }];
  io.chat = async function* () {
    yield JSON.stringify(plans[io.plans++] ?? { action: 'fail', reason: 'Unexpected extra planning turn' });
  };
  const dispatched = [];
  const invoke = io.invoke;
  io.invoke = async (cmd, args) => {
    const match = args.js?.match(/var rawAction = (.*);/);
    if (!match) return invoke(cmd, args);
    const action = JSON.parse(match[1]);
    dispatched.push(action.action);
    onDispatch(action, page);
    io.listener({ payload: 'ARIA_AGENT_RESULT:' + JSON.stringify({ action: action.action, success: true }) });
  };
  return { ...harness, dispatched };
}

export function registerCompletionTests(loadRunHarness) {
  test('a search field must be submitted before accepting a search result', async () => {
    const { run, finishes, dispatched } = await setup(loadRunHarness,
      { tag: 'input', type: 'search', role: 'searchbox', ariaLabel: 'Search', value: '' },
      [
        { action: 'type', element_id: 'e1', text: 'paper' },
        { action: 'done', reason: 'Premature' },
        { action: 'press', key: 'Enter', element_id: 'e1' },
        { action: 'done', reason: 'Found the paper' }
      ],
      (action, page) => {
        if (action.action === 'type') page.elements[0].value = action.text;
        if (action.action === 'press') {
          page.url = 'https://initial.test/results?q=paper';
          page.text = 'Paper search results';
        }
      });
    await run('Find the paper using the search box');
    assert.deepEqual(dispatched, ['type', 'press']);
    assert.equal(finishes[0].success, true, finishes[0].result);
    assert.equal(finishes[0].result, 'Found the paper');
  });

  test('a Gmail draft can finish after typing its body even when the goal mentions find or search', async () => {
    const { page, run, finishes, dispatched, io } = await setup(loadRunHarness,
      { tag: 'div', role: 'textbox', gmailField: 'body', ariaLabel: 'Message Body' },
      [
        { action: 'type', element_id: 'e1', text: 'The paper is ready.' },
        { action: 'done', reason: 'Draft updated' }
      ],
      (action, page) => { page.elements[0].text = action.text; });
    page.url = draftUrl;
    page.text = 'Search results: The paper is ready.';
    await run('Find the search result on this page and put it in the open Gmail draft. Do not send.');
    assert.equal(finishes[0].success, true, finishes[0].result);
    assert.deepEqual(dispatched, ['type']);
    assert.equal(io.plans, 2);
  });

  for (const sent of [true, false]) {
    test('ordinary Gmail Send stops after one click and checks for a new confirmation, sent=' + sent, async () => {
      const { machine, page, run, finishes, dispatched, io } = await setup(loadRunHarness,
        { tag: 'button', role: 'button', text: 'Send (Ctrl-Enter)' },
        [
          { action: 'click', element_id: 'e1' },
          { action: 'done', reason: 'Unverified claim' }
        ],
        (_, page) => { page.gmailSent = sent; });
      page.url = draftUrl;
      const approvals = [];
      machine.requestUserConfirmation = async message => { approvals.push(message); return true; };
      await run('Send the open email in Gmail.');
      assert.equal(approvals.length, 1);
      assert.match(approvals[0], /send/i);
      assert.deepEqual(dispatched, ['click']);
      assert.equal(io.plans, 1);
      assert.equal(finishes[0].success, sent, finishes[0].result);
      assert.equal(finishes[0].locked, false);
    });
  }
}
