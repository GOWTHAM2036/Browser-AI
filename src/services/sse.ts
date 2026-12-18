type StreamFormat = 'openai' | 'anthropic' | 'gemini' | 'ollama';

interface Frame {
  text?: string;
  done?: boolean;
}

function decodeFrame(payload: string, format: StreamFormat): Frame {
  if (payload === '[DONE]') return { done: true };
  let data;
  try {
    data = JSON.parse(payload);
  } catch {
    throw new Error('Invalid model stream data.');
  }
  if (!data || data.error || data.type === 'error') {
    // Provider errors may echo the request. Never include the response body.
    throw new Error('The model provider reported a stream error.');
  }

  if (format === 'anthropic') {
    if (data.delta?.stop_reason === 'max_tokens') throw new Error('Model output was truncated.');
    return {
      text: data.type === 'content_block_delta' ? data.delta?.text : undefined,
      done: data.type === 'message_stop'
    };
  }
  if (format === 'gemini') {
    const candidate = data.candidates?.[0];
    if (data.promptFeedback?.blockReason || (candidate?.finishReason && candidate.finishReason !== 'STOP')) {
      throw new Error('The model stopped before completing its response.');
    }
    return {
      text: candidate?.content?.parts?.filter((part: { thought?: boolean }) => !part.thought)
        .map((part: { text?: string }) => part.text).join(''),
      done: candidate?.finishReason === 'STOP'
    };
  }
  if (format === 'ollama') {
    if (data.done_reason === 'length') throw new Error('Model output was truncated.');
    return { text: data.message?.content, done: data.done };
  }

  const choice = data.choices?.[0];
  if (choice?.error || ['error', 'content_filter', 'length'].includes(choice?.finish_reason)) {
    throw new Error('The model stopped before completing its response.');
  }
  return {
    text: choice?.delta?.content ?? choice?.text,
    done: Boolean(choice?.finish_reason)
  };
}

// These providers send one JSON record per data line (plain NDJSON for Ollama).
// A terminal frame ends generation even if the server leaves the socket open.
export async function* readChatStream(body: ReadableStream<Uint8Array> | null, format: StreamFormat = 'openai') {
  if (!body) throw new Error('The model provider returned no response body.');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let ended = false;
  let received = false;
  try {
    while (!ended) {
      const { done, value } = await reader.read();
      ended = done;
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r\n?|\n/);
      buffer = done ? '' : lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (format !== 'ollama' && !trimmed.startsWith('data:')) continue;
        const payload = format === 'ollama' ? trimmed : trimmed.slice(5).trim();
        if (!payload) continue;
        const frame = decodeFrame(payload, format);
        if (typeof frame.text === 'string' && frame.text) {
          received = true;
          yield frame.text;
        }
        if (frame.done) {
          if (!received) throw new Error('The model provider returned no text.');
          return;
        }
      }
    }
    if (!received) throw new Error('The model provider returned no text.');
  } finally {
    // Tauri releases its native response handle on cancel; releaseLock alone
    // leaves the request alive. A stalled cancellation must not block the UI.
    if (!ended) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
