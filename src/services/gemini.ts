import { fetch } from '@tauri-apps/plugin-http';

const modelsEndpoint = 'https://generativelanguage.googleapis.com/v1beta/models';
const flash = /^gemini-\d+(?:\.\d+)?-flash$/;
const retired = /^gemini-(?:1\.5-(?:flash|pro)|2\.0-flash)(?:-\d+)?$/;

function modelId(name: string) {
  const id = name.trim().replace(/^models\//, '');
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(id)) throw new Error('Select a Gemini model in Settings → AI Providers.');
  return id;
}

function geminiError(status: number) {
  if (status === 404) return new Error('This Gemini model is unavailable. Refresh Models in Settings → AI Providers and save an available model.');
  if (status === 429) return new Error('Gemini rate limit reached. Wait for your quota to reset or choose another provider.');
  if ([400, 401, 403].includes(status)) return new Error('Gemini rejected the request. Check the selected model, API key and access.');
  return new Error('Gemini request failed (HTTP ' + status + ').');
}

export async function geminiModels(key: string, parent?: AbortSignal) {
  if (!key.trim()) throw new Error('Enter a Gemini API key and click Refresh Models.');
  const signal = parent ? AbortSignal.any([parent, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
  const names = new Set<string>();
  const tokens = new Set<string>();
  let token = '';
  do {
    const url = new URL(modelsEndpoint);
    url.searchParams.set('pageSize', '1000');
    if (token) url.searchParams.set('pageToken', token);
    const response = await fetch(url.href, { headers: { 'x-goog-api-key': key.trim() }, signal });
    if (!response.ok) throw geminiError(response.status);
    const catalog = await response.json();
    if (!Array.isArray(catalog?.models)) throw new Error('Gemini returned an invalid model list.');
    for (const entry of catalog.models) {
      if (!entry?.supportedGenerationMethods?.includes('generateContent') ||
          !/^models\/gemini-[a-z0-9_.-]+$/i.test(entry.name)) continue;
      const id = modelId(entry.name);
      if (!retired.test(id) && !/-(?:tts|image|audio|embedding|robotics)(?:-|$)/i.test(id)) names.add(id);
    }
    token = typeof catalog.nextPageToken === 'string' ? catalog.nextPageToken : '';
    if (tokens.has(token)) throw new Error('Gemini repeated a catalog page.');
    tokens.add(token);
  } while (token);
  if (!names.size) throw new Error('Gemini returned no compatible text models.');
  return [...names].sort((a, b) => Number(flash.test(b)) - Number(flash.test(a)) ||
    b.localeCompare(a, 'en', { numeric: true }));
}

export async function geminiResponse(
  key: string, selected: string, body: string, signal?: AbortSignal, onResolved?: (id: string) => void
) {
  const request = (id: string) => fetch(modelsEndpoint + '/' + id + ':streamGenerateContent?alt=sse', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key.trim() }, body
  });
  const id = modelId(selected);
  let response = await request(id);
  // Only retry a missing Flash model, once, within the same provider and family.
  if (response.status === 404 && flash.test(id)) {
    void response.body?.cancel().catch(() => {});
    const catalog = await geminiModels(key, signal);
    const replacement = catalog.find(model => model !== id && flash.test(model));
    if (!replacement) throw geminiError(404);
    signal?.throwIfAborted();
    onResolved?.(replacement);
    response = await request(replacement);
  }
  if (!response.ok) throw geminiError(response.status);
  return response;
}
