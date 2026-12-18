import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build, transform } from 'esbuild';

const source = await readFile(new URL('../src/services/sse.ts', import.meta.url), 'utf8');
const { code } = await transform(source, { loader: 'ts', format: 'esm' });
const { readChatStream } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));

function fixture(data, { close = false, byteChunks = false } = {}) {
  const bytes = new TextEncoder().encode(data);
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      if (byteChunks) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      } else {
        controller.enqueue(bytes);
      }
      if (close) controller.close();
    },
    cancel() {
      cancelled = true;
      // Some native requests are slow to cancel even after a terminal frame.
      return new Promise(() => {});
    }
  });
  return { body, cancelled: () => cancelled };
}

async function collect(body, format) {
  let output = '';
  for await (const text of readChatStream(body, format)) output += text;
  return output;
}

test('OpenAI stream stops on DONE without waiting for EOF or native cancellation', { timeout: 1000 }, async () => {
  const stream = fixture(': keepalive\r\n\r\ndata:{"choices":[{"delta":{"content":"hello 🌍"}}]}\r\n\r\ndata: [DONE]\r\n\r\n',
    { byteChunks: true });
  assert.equal(await collect(stream.body), 'hello 🌍');
  assert.equal(stream.cancelled(), true);
  assert.equal(stream.body.locked, false);
});

test('the final model token is retained even when the socket stays open', { timeout: 1000 }, async () => {
  for (const [format, data] of [
    ['openai', 'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n'],
    ['anthropic', 'data: {"type":"content_block_delta","delta":{"text":"done"}}\n\ndata:{"type":"message_stop"}\n'],
    ['gemini', 'data: {"candidates":[{"content":{"parts":[{"text":"do"},{"text":"ne"}]},"finishReason":"STOP"}]}\n'],
    ['ollama', '{"message":{"content":"done"},"done":true}\n']
  ]) {
    const stream = fixture(data);
    assert.equal(await collect(stream.body, format), 'done');
    assert.equal(stream.cancelled(), true);
    assert.equal(stream.body.locked, false);
  }
});

test('stream flushes a final record with no trailing newline on EOF', async () => {
  const stream = fixture('data: {"choices":[{"text":"last"}]}', { close: true });
  assert.equal(await collect(stream.body), 'last');
  assert.equal(stream.cancelled(), false);
  assert.equal(stream.body.locked, false);
});

test('provider errors, truncated output and empty plans fail without leaking raw data', async () => {
  for (const [payload, pattern] of [
    ['{"error":{"message":"private-data"}}', /stream error/],
    ['{"choices":[{"finish_reason":"length"}]}', /stopped before completing/],
    ['malformed-private-data', /Invalid model stream/],
    ['[DONE]', /no text/]
  ]) {
    const stream = fixture('data: ' + payload + '\n\n');
    await assert.rejects(collect(stream.body), error => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /private-data/);
      return true;
    });
    assert.equal(stream.cancelled(), true);
    assert.equal(stream.body.locked, false);
  }
});

test('a consumer exiting early releases its model stream', async () => {
  const stream = fixture('data: {"choices":[{"text":"part"}]}\n');
  const iterator = readChatStream(stream.body);
  assert.equal((await iterator.next()).value, 'part');
  await iterator.return();
  assert.equal(stream.cancelled(), true);
  assert.equal(stream.body.locked, false);
});


async function providerHarness() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: "export * from './src/services/ai'; export { requests, replies } from '@tauri-apps/plugin-http';"
    },
    bundle: true, write: false, format: 'esm',
    plugins: [{
      name: 'mock-tauri',
      setup(ctx) {
        ctx.onResolve({ filter: /^@tauri-apps\// }, ({ path }) => ({ path, namespace: 'fake' }));
        ctx.onLoad({ filter: /.*/, namespace: 'fake' }, ({ path }) => ({
          contents: path.endsWith('plugin-http')
            ? 'export const requests = [], replies = []; export async function fetch(url, opts) { requests.push({ url, opts }); return replies.shift(); }'
            : 'export async function invoke() { throw Error("Unexpected native access"); }'
        }));
      }
    }]
  });
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64') + '#' + crypto.randomUUID());
}

const geminiEntry = id => ({ name: 'models/' + id, supportedGenerationMethods: ['generateContent'] });

test('missing Gemini Flash retries once with a compatible catalog model and keeps keys out of URLs', async () => {
  const { GeminiProvider, replies, requests } = await providerHarness();
  replies.push(
    new Response(null, { status: 404 }),
    Response.json({ models: [geminiEntry('gemini-2.0-flash'), geminiEntry('gemini-5.0-pro')], nextPageToken: 'next' }),
    Response.json({ models: [geminiEntry('gemini-5.0-flash'), geminiEntry('gemini-5.0-flash-image')] }),
    new Response('data: {"candidates":[{"content":{"parts":[{"text":"OK"}]},"finishReason":"STOP"}]}\n\n')
  );
  const selected = [];
  const stream = new GeminiProvider().chat([{ role: 'user', content: 'Hi' }], {
    model: 'models/gemini-2.0-flash', apiKey: 'dummy-key', onModelResolved: id => selected.push(id)
  });
  let output = '';
  for await (const text of stream) output += text;
  assert.equal(output, 'OK');
  assert.deepEqual(selected, ['gemini-5.0-flash']);
  assert.equal(requests.length, 4);
  assert.match(requests[2].url, /pageToken=next/);
  assert.match(requests[3].url, /gemini-5\.0-flash:streamGenerateContent/);
  assert.equal(requests[0].opts.body, requests[3].opts.body);
  for (const { url, opts } of requests) {
    assert.doesNotMatch(url, /dummy-key/);
    assert.equal(opts.headers['x-goog-api-key'], 'dummy-key');
  }
});

test('Gemini does not silently switch from Flash to Pro or retry a quota error', async () => {
  const { GeminiProvider, replies, requests } = await providerHarness();
  const chat = () => new GeminiProvider().chat([], { model: 'gemini-2.0-flash', apiKey: 'fake' }).next();
  replies.push(new Response(null, { status: 404 }), Response.json({ models: [geminiEntry('gemini-5.0-pro')] }));
  await assert.rejects(chat(), /Refresh Models/);
  replies.push(new Response(null, { status: 429 }));
  await assert.rejects(chat(), /rate limit/);
  assert.equal(requests.length, 3);
});

test('OpenRouter reports daily exhaustion once without printing account metadata', async () => {
  const { OpenRouterProvider, replies, requests } = await providerHarness();
  replies.push(Response.json({ error: { message: 'free-models-per-day', metadata: { user_id: 'private' } } }, { status: 429 }));
  await assert.rejects(new OpenRouterProvider().chat([], { model: 'openrouter/free', apiKey: 'fake' }).next(), error => {
    assert.match(error.message, /daily free quota/);
    assert.doesNotMatch(error.message, /private|metadata/);
    return true;
  });
  assert.equal(requests.length, 1);
});


const customOptions = { apiKey: 'dummy-key', baseUrl: 'https://example.test/v1', model: 'primary' };
const busy = (wait = '0', status = 503) => Response.json({
  type: 'Overloaded', message: 'private queue max_wait_ms limit reached'
}, { status, headers: { 'Retry-After': wait } });
const answer = () => new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\n');

test('a full queue retries the same custom model once by default', async () => {
  const { CustomOpenAIProvider, requests, replies } = await providerHarness();
  replies.push(busy(), answer());
  const progress = [];
  const stream = new CustomOpenAIProvider().chat([{ role: 'user', content: 'Test' }], {
    ...customOptions, onProgress: text => progress.push(text)
  });
  let text = '';
  for await (const chunk of stream) text += chunk;
  assert.equal(text, 'OK');
  assert.equal(progress.length, 1);
  assert.match(progress[0], /503.*same model/);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].opts.body, requests[1].opts.body);
});

test('a configured backup uses the same endpoint and is selected only after a complete response', async () => {
  const { CustomOpenAIProvider, requests, replies } = await providerHarness();
  replies.push(busy('0', 502), answer());
  const resolved = [];
  const stream = new CustomOpenAIProvider().chat([], {
    ...customOptions, fallbackModel: 'backup', onModelResolved: model => resolved.push(model)
  });
  assert.equal((await stream.next()).value, 'OK');
  assert.deepEqual(resolved, []);
  assert.equal((await stream.next()).done, true);
  assert.deepEqual(resolved, ['backup']);
  assert.deepEqual(requests.map(req => JSON.parse(req.opts.body).model), ['primary', 'backup']);
  for (const { url, opts } of requests) {
    assert.equal(url, 'https://example.test/v1/chat/completions');
    assert.equal(opts.headers.Authorization, 'Bearer dummy-key');
  }
});

test('persistent overload stops after the retry without exposing the provider payload', async () => {
  const { CustomOpenAIProvider, requests, replies } = await providerHarness();
  replies.push(busy(), busy());
  await assert.rejects(new CustomOpenAIProvider().chat([], customOptions).next(), error => {
    assert.match(error.message, /503.*after one retry/);
    assert.doesNotMatch(error.message, /private|queue|dummy-key/);
    return true;
  });
  assert.equal(requests.length, 2);
});

test('authentication, quota errors and long Retry-After values never trigger another request', async () => {
  const { CustomOpenAIProvider, requests, replies } = await providerHarness();
  for (const status of [400, 401, 403, 404, 429, 503]) {
    const before = requests.length;
    replies.push(busy('120', status));
    await assert.rejects(new CustomOpenAIProvider().chat([], { ...customOptions, fallbackModel: 'backup' }).next(),
      new RegExp('HTTP ' + status));
    assert.equal(requests.length, before + 1);
  }
});

test('Stop interrupts the custom provider delay before another request', { timeout: 1500 }, async () => {
  const { CustomOpenAIProvider, requests, replies } = await providerHarness();
  replies.push(busy('6'));
  const controller = new AbortController();
  const stream = new CustomOpenAIProvider().chat([], {
    ...customOptions, signal: controller.signal, onProgress: () => setTimeout(() => controller.abort(), 10)
  });
  await assert.rejects(stream.next(), { name: 'AbortError' });
  assert.equal(requests.length, 1);
});

test('a broken response stream is never replayed', async () => {
  const { CustomOpenAIProvider, requests, replies } = await providerHarness();
  replies.push(new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: {"error":{"code":503}}\n\n'));
  const stream = new CustomOpenAIProvider().chat([], { ...customOptions, fallbackModel: 'backup' });
  assert.equal((await stream.next()).value, 'partial');
  await assert.rejects(stream.next(), /stream error/);
  assert.equal(requests.length, 1);
});
