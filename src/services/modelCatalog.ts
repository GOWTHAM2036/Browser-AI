export const nvidiaBaseUrl = 'https://integrate.api.nvidia.com/v1';

export function apiBaseUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error('Enter the OpenAI-compatible API base URL.');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTP or HTTPS API base URL without credentials, query or fragment.');
  }
  if (['www.nvidia.com', 'nvidia.com', 'build.nvidia.com'].includes(url.hostname)) {
    throw new Error('Use the NVIDIA API endpoint ' + nvidiaBaseUrl);
  }
  return url.href.replace(/\/+$/, '').replace(/\/(models|chat\/completions)$/i, '');
}

export async function discoverModels(base: string, key: string, request: typeof fetch) {
  const url = apiBaseUrl(base) + '/models';
  const signal = AbortSignal.timeout(12000);
  let response: Response;
  try {
    response = await request(url, {
      signal,
      headers: key.trim() ? { Authorization: 'Bearer ' + key.trim() } : {}
    });
  } catch {
    throw new Error(signal.aborted ? 'Model discovery timed out. Retry or enter a model ID.' :
      'Could not reach the model endpoint. Check the base URL and network.');
  }
  if (!response.ok) {
    if ([401, 403].includes(response.status)) throw new Error('Access denied. Check your API key and permissions.');
    throw new Error('Model endpoint returned HTTP ' + response.status + '. Check the API base URL.');
  }
  const body = await response.json().catch(() => null);
  if (!Array.isArray(body?.data)) throw new Error('Expected an OpenAI-compatible model list. Check the API base URL.');
  const ids = new Set<string>();
  for (const entry of body.data) {
    if (typeof entry?.id === 'string' && entry.id.trim()) ids.add(entry.id.trim());
  }
  if (!ids.size) throw new Error('No models returned. Check your access or enter a model ID manually.');
  return [...ids].sort();
}
