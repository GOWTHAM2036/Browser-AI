import { delay } from './delay';
import { geminiModels, geminiResponse } from './gemini';
import { readChatStream } from './sse';
import { apiBaseUrl, discoverModels } from './modelCatalog';
import { invoke } from '@tauri-apps/api/core';
import { fetch } from '@tauri-apps/plugin-http';

function withScreenshot(messages: { role: string; content: string }[], image?: string) {
  if (!image) return messages;
  return messages.map((message, index) => index === messages.length - 1 ? {
    role: message.role,
    content: [
      { type: 'text', text: message.content },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,' + image } }
    ]
  } : message);
}

export interface ChatOptions {
  screenshotPng?: string;
  signal?: AbortSignal;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  fallbackModel?: string;
  onProgress?: (status: string) => void;
  onModelResolved?: (model: string) => void;
}

export interface AIProvider {
  id: string;
  name: string;
  type: 'local' | 'cloud';
  isAvailable(): Promise<boolean>;
  listModels(): Promise<string[]>;
  chat(messages: { role: string; content: string }[], options: ChatOptions): AsyncIterableIterator<string>;
}

// === SECURE KEYCHAIN HELPERS ===
export async function saveApiKey(providerId: string, apiKey: string): Promise<void> {
  try {
    await invoke('save_credential', { service: 'aria-ai-keys', username: providerId, secret: apiKey });
  } catch {
    localStorage.setItem(`aria_key_${providerId}`, apiKey);
  }
}

export async function getApiKey(providerId: string): Promise<string | null> {
  try {
    const key = await invoke<string>('get_credential', { service: 'aria-ai-keys', username: providerId });
    if (key) return key;
  } catch {}
  return localStorage.getItem(`aria_key_${providerId}`);
}

export async function deleteApiKey(providerId: string): Promise<void> {
  try {
    await invoke('delete_credential', { service: 'aria-ai-keys', username: providerId });
  } catch {}
  localStorage.removeItem(`aria_key_${providerId}`);
}

// === OLLAMA PROVIDER ===
export class OllamaProvider implements AIProvider {
  id = 'ollama';
  name = 'Ollama';
  type: 'local' | 'cloud' = 'local';
  private baseUrl = 'http://localhost:11434';

  async isAvailable(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`);
      return res.ok;
    } catch {
      return false;
    }
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, { signal });
      if (!res.ok) return [];
      const data = await res.json();
      return data.models?.map((m: any) => m.name) || [];
    } catch {
      return [];
    }
  }

  async *chat(messages: { role: string; content: string }[], options: ChatOptions): AsyncIterableIterator<string> {
    const available = await this.listModels(options.signal);
    
    // Resolve target model name
    let targetModel = (options.model || '').trim();
    if (!targetModel) {
      targetModel = available[0] || 'qwen2.5:latest';
    } else {
      const match = available.find(m => m === targetModel || m.startsWith(targetModel + ':') || targetModel.startsWith(m.split(':')[0]));
      if (match) {
        targetModel = match;
      }
    }

    // 1. Check if model is installed. If not, trigger download
    if (!available.includes(targetModel) && targetModel) {
      if (options.onProgress) options.onProgress(`Model ${targetModel} not installed. Pulling...`);
      try {
        const pullRes = await fetch(`${this.baseUrl}/api/pull`, {
          signal: options.signal,
          method: 'POST',
          body: JSON.stringify({ name: targetModel, stream: true })
        });
        
        if (pullRes.ok && pullRes.body) {
          const pullReader = pullRes.body.getReader();
          const decoder = new TextDecoder();
          let pullBuffer = '';
          
          while (true) {
            const { done, value } = await pullReader.read();
            if (done) break;
            pullBuffer += decoder.decode(value);
            const lines = pullBuffer.split('\n');
            pullBuffer = lines.pop() || '';
            for (const line of lines) {
              if (line.trim()) {
                const data = JSON.parse(line);
                if (data.completed && data.total) {
                  const pct = Math.round((data.completed / data.total) * 100);
                  if (options.onProgress) options.onProgress(`Downloading model: ${pct}%`);
                } else if (data.status) {
                  if (options.onProgress) options.onProgress(data.status);
                }
              }
            }
          }
        }
      } catch (e) {
        yield `[Error pulling model: ${e}]`;
        return;
      }
    }

    const cleanMessages = messages
      .filter(m => m && typeof m.content === 'string' && m.content.trim().length > 0)
      .map(m => ({
        role: m.role === 'assistant' ? 'assistant' : (m.role === 'system' ? 'system' : 'user'),
        content: m.content
      }));

    // 2. Run chat completion
    const res = await fetch(`${this.baseUrl}/api/chat`, {
      signal: options.signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: targetModel,
        messages: cleanMessages,
        stream: true
      })
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let detail = res.statusText;
      try {
        const parsed = JSON.parse(errText);
        if (parsed.error) detail = parsed.error;
      } catch {}
      throw new Error(`Ollama chat error: ${detail}`);
    }

    yield* readChatStream(res.body, 'ollama');
  }
}

// === LM STUDIO PROVIDER ===
export class LMStudioProvider implements AIProvider {
  id = 'lm_studio';
  name = 'LM Studio';
  type: 'local' | 'cloud' = 'local';
  private baseUrl = 'http://localhost:1234/v1';

  async isAvailable(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/models`);
      return res.ok;
    } catch {
      return false;
    }
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    try {
      const res = await fetch(`${this.baseUrl}/models`, { signal });
      if (!res.ok) return [];
      const data = await res.json();
      return data.data?.map((m: any) => m.id) || [];
    } catch {
      return [];
    }
  }

  async *chat(messages: { role: string; content: string }[], options: ChatOptions): AsyncIterableIterator<string> {
    let targetModel = (options.model || '').trim();
    if (!targetModel) {
      const models = await this.listModels(options.signal);
      targetModel = models[0] || 'default';
    }

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      signal: options.signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: targetModel,
        messages: messages.map(m => ({ role: m.role, content: m.content })),
        stream: true
      })
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let detail = res.statusText;
      try {
        const parsed = JSON.parse(errText);
        if (parsed.error?.message) detail = parsed.error.message;
        else if (parsed.error) detail = String(parsed.error);
      } catch {}
      throw new Error(`LM Studio chat error: ${detail}`);
    }

    yield* readChatStream(res.body);
  }
}

// === OPENAI PROVIDER ===
export class OpenAIProvider implements AIProvider {
  id = 'openai';
  name = 'OpenAI';
  type: 'local' | 'cloud' = 'cloud';
  private defaultModels = ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'gpt-3.5-turbo'];

  async isAvailable(): Promise<boolean> {
    const key = await getApiKey(this.id);
    return !!key;
  }

  async listModels(): Promise<string[]> {
    return this.defaultModels;
  }

  async *chat(messages: { role: string; content: string }[], options: ChatOptions): AsyncIterableIterator<string> {
    const key = options.apiKey || (await getApiKey(this.id));
    if (!key) throw new Error('OpenAI API Key not configured');

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      signal: options.signal,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify({
        model: options.model,
        messages: withScreenshot(messages, options.screenshotPng),
        stream: true
      })
    });

    if (!res.ok) {
      if (options.screenshotPng) throw new Error('Image request rejected (' + res.status + ').');
      const errText = await res.text();
      throw new Error(`OpenAI error: ${res.statusText} - ${errText}`);
    }

    yield* readChatStream(res.body);
  }
}

// === ANTHROPIC PROVIDER ===
export class AnthropicProvider implements AIProvider {
  id = 'anthropic';
  name = 'Anthropic Claude';
  type: 'local' | 'cloud' = 'cloud';
  private defaultModels = ['claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest', 'claude-3-opus-20240229'];

  async isAvailable(): Promise<boolean> {
    const key = await getApiKey(this.id);
    return !!key;
  }

  async listModels(): Promise<string[]> {
    return this.defaultModels;
  }

  async *chat(messages: { role: string; content: string }[], options: ChatOptions): AsyncIterableIterator<string> {
    const key = options.apiKey || (await getApiKey(this.id));
    if (!key) throw new Error('Anthropic API Key not configured');

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      signal: options.signal,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'dangerously-allow-html': 'true'
      },
      body: JSON.stringify({
        model: options.model,
        messages: messages.filter(m => m.role !== 'system'),
        system: messages.find(m => m.role === 'system')?.content,
        max_tokens: 4096,
        stream: true
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Anthropic error: ${res.statusText} - ${errText}`);
    }

    yield* readChatStream(res.body, 'anthropic');
  }
}

// === GEMINI PROVIDER ===
export class GeminiProvider implements AIProvider {
  id = 'gemini';
  name = 'Google Gemini';
  type: 'local' | 'cloud' = 'cloud';

  async isAvailable(): Promise<boolean> {
    const key = await getApiKey(this.id);
    return !!key;
  }

  async listModels(): Promise<string[]> {
    return geminiModels(await getApiKey(this.id) || '');
  }

  async *chat(messages: { role: string; content: string }[], options: ChatOptions): AsyncIterableIterator<string> {
    const key = options.apiKey || (await getApiKey(this.id));
    if (!key) throw new Error('Gemini API Key not configured');

    const system = messages.filter(m => m.role === 'system').map(m => ({ text: m.content }));
    const res = await geminiResponse(key, options.model, JSON.stringify({
      systemInstruction: system.length ? { parts: system } : undefined,
      contents: messages.filter(m => m.role !== 'system').map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      }))
    }), options.signal, options.onModelResolved);
    yield* readChatStream(res.body, 'gemini');
  }
}

// === CUSTOM OPENAI COMPATIBLE ===
export function previewCustomModels(base: string, key: string) {
  return discoverModels(base, key, fetch);
}

// Keep one retry inside the agent's existing first-token deadline. A provider
// asking for a longer pause should not be retried earlier than requested.
const transientErrors = new Set([408, 500, 502, 503, 504]);
const maxRetryWaitMs = 8000;

function retryWaitMs(response: Response): number {
  const value = response.headers.get('Retry-After')?.trim();
  if (value) {
    if (/^\d+$/.test(value)) return Number(value) * 1000;
    const time = Date.parse(value);
    if (Number.isFinite(time)) return Math.max(0, time - Date.now());
  }
  return 800 + Math.floor(Math.random() * 400);
}

function customProviderError(status: number): Error {
  const prefix = 'Custom provider (HTTP ' + status + '). ';
  if (transientErrors.has(status)) {
    return new Error(prefix + 'Still unavailable after one retry. Try later or change models in Settings → AI Providers.');
  }
  if (status === 429) return new Error(prefix + 'Rate limit reached. Wait for the reset or check your quota.');
  if (status === 401 || status === 403) return new Error(prefix + 'Check your API key and model permissions.');
  return new Error(prefix + 'Check the base URL and selected model.');
}

export class CustomOpenAIProvider implements AIProvider {
  id = 'custom';
  name = 'Custom OpenAI-Compatible';
  type: 'local' | 'cloud' = 'cloud';

  async isAvailable(): Promise<boolean> {
    return this.listModels().then(models => models.length > 0, () => false);
  }

  async listModels(): Promise<string[]> {
    return discoverModels(localStorage.getItem('aria_custom_url') || '', await getApiKey(this.id) || '', fetch);
  }

  async *chat(messages: { role: string; content: string }[], options: ChatOptions): AsyncIterableIterator<string> {
    const key = options.apiKey || (await getApiKey(this.id));
    const baseUrl = apiBaseUrl(options.baseUrl || localStorage.getItem('aria_custom_url') || '');

    const { signal, onProgress } = options;
    const request = (model: string) => {
      signal?.throwIfAborted();
      return fetch(baseUrl + '/chat/completions', {
        signal,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(key ? { Authorization: 'Bearer ' + key } : {})
        },
        body: JSON.stringify({ model, messages, stream: true })
      });
    };

    let model = options.model;
    let response = await request(model);
    // Retry rejected requests only. Never restart a stream or replay a browser action.
    if (transientErrors.has(response.status)) {
      void response.body?.cancel().catch(() => {});
      signal?.throwIfAborted();
      const waitMs = retryWaitMs(response);
      if (waitMs > maxRetryWaitMs) {
        throw new Error('Custom provider (HTTP ' + response.status + ') requested a longer wait. Try again later.');
      }
      model = options.fallbackModel?.trim() || options.model;
      const target = model === options.model ? 'the same model' : 'backup model ' + model;
      onProgress?.('Provider busy (HTTP ' + response.status + '). Retrying once with ' + target + ' in ' + Math.ceil(waitMs / 1000) + 's…');
      await delay(waitMs, signal);
      response = await request(model);
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw customProviderError(response.status);
    }
    signal?.throwIfAborted();
    yield* readChatStream(response.body);
    if (model !== options.model) options.onModelResolved?.(model);
  }
}

// === OPENROUTER PROVIDER ===
export class OpenRouterProvider implements AIProvider {
  id = 'openrouter';
  name = 'OpenRouter (Free & Premium)';
  type: 'local' | 'cloud' = 'cloud';
  private defaultModels = [
    'openrouter/free',
    'google/gemma-4-31b-it:free',
    'google/gemma-4-26b-a4b-it:free',
    'openai/gpt-oss-20b:free',
    'nvidia/nemotron-3.5-lightning:free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'nvidia/nemotron-3-nano-30b-a3b:free',
    'z-ai/glm-5.2:free',
    'cohere/north-mini-code:free',
    'meta-llama/llama-3.3-70b-instruct:free',
    'deepseek/deepseek-r1:free',
    'deepseek/deepseek-chat:free',
    'qwen/qwen-2.5-coder-32b-instruct:free',
    'mistralai/mistral-small-24b-instruct-2501:free',
    'microsoft/phi-3-medium-128k-instruct:free'
  ];

  async isAvailable(): Promise<boolean> {
    const key = await getApiKey(this.id);
    return !!key;
  }

  async listModels(): Promise<string[]> {
    try {
      const key = await getApiKey(this.id);
      const res = await fetch('https://openrouter.ai/api/v1/models', {
        headers: key ? { Authorization: `Bearer ${key}` } : {}
      });
      if (!res.ok) return this.defaultModels;
      const data = await res.json();
      const freeModels = (data.data || [])
        .filter((m: any) => typeof m.id === 'string' && (m.id.endsWith(':free') || m.id === 'openrouter/free' || (m.pricing && m.pricing.prompt === '0')))
        .map((m: any) => m.id);
      const combined = ['openrouter/free', ...freeModels, ...this.defaultModels];
      return Array.from(new Set(combined));
    } catch {
      return this.defaultModels;
    }
  }

  async *chat(messages: { role: string; content: string }[], options: ChatOptions): AsyncIterableIterator<string> {
    const key = options.apiKey || (await getApiKey(this.id));
    if (!key) throw new Error('OpenRouter API Key not configured');

    let modelToUse = options.model || 'openrouter/free';
    // If model name is from a local provider (like 'gemma3:4b', 'llama3', etc. with no slash) or dead endpoint, fix to openrouter/free
    if (options.screenshotPng && (!modelToUse.includes('/') || modelToUse.includes('gemini-2.0-flash-exp'))) {
      throw new Error('Choose a valid OpenRouter vision model.');
    }
    if (!modelToUse.includes('/') || modelToUse.includes('gemini-2.0-flash-exp')) {
      modelToUse = 'openrouter/free';
    }

    let res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      signal: options.signal,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'HTTP-Referer': 'https://github.com/Browser-AI/ARIA',
        'X-Title': 'ARIA Browser AI'
      },
      body: JSON.stringify({
        model: modelToUse,
        messages: withScreenshot(messages, options.screenshotPng),
        stream: true
      })
    });

    // If specific model returned 400 (e.g. invalid model ID) or 404, fallback to openrouter/free
    if (!options.screenshotPng && !res.ok && (res.status === 400 || res.status === 404) && modelToUse !== 'openrouter/free') {
      console.warn(`[OpenRouter] Model ${modelToUse} returned ${res.status}. Falling back to openrouter/free...`);
      res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        signal: options.signal,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
          'HTTP-Referer': 'https://github.com/Browser-AI/ARIA',
          'X-Title': 'ARIA Browser AI'
        },
        body: JSON.stringify({
          model: 'openrouter/free',
          messages,
          stream: true
        })
      });
    }

    if (!res.ok) {
      if (res.status === 429) {
        const details = await res.json().catch(() => null);
        const daily = details?.error?.metadata?.limit_source === 'openrouter_free_tier_daily' ||
          String(details?.error?.message || '').includes('free-models-per-day');
        throw new Error(daily
          ? 'OpenRouter daily free quota exhausted. Wait for the reset or choose another provider in Settings → AI Providers.'
          : 'OpenRouter rate limit reached. Try later or choose another provider in Settings → AI Providers.');
      }
      throw new Error('OpenRouter request failed (HTTP ' + res.status + '). Check the model and API key.');
    }

    yield* readChatStream(res.body);
  }
}

// === PROVIDER REGISTER ===
export const providers: AIProvider[] = [
  new OpenRouterProvider(),
  new OllamaProvider(),
  new LMStudioProvider(),
  new OpenAIProvider(),
  new AnthropicProvider(),
  new GeminiProvider(),
  new CustomOpenAIProvider()
];

export async function getActiveProvider(providerId: string): Promise<AIProvider | undefined> {
  return providers.find(p => p.id === providerId);
}
