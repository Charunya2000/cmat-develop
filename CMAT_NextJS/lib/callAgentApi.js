'use client';

/**
 * Sends a task request to a Next.js API route and reads the SSE stream.
 *
 * @param {string} apiPath  - e.g. '/api/intake'
 * @param {object} opts
 *   @param {File[]}   opts.files        - uploaded File objects
 *   @param {object}   opts.payload      - JSON-serialisable task params (messages, modelProvider, …)
 *   @param {Function} [opts.onToken]    - called with each streamed token string
 * @returns {Promise<string>}  final complete reply text
 */
export async function callAgentApi(apiPath, { files = [], payload = {}, onToken } = {}) {
  const formData = new FormData();
  formData.append('payload', JSON.stringify(payload));
  files.forEach((f) => formData.append('files', f, f.name));

  const response = await fetch(apiPath, { method: 'POST', body: formData });

  if (!response.ok) {
    let detail = '';
    try { detail = await response.text(); } catch { /* ignore */ }
    throw new Error(`API ${response.status}: ${detail || response.statusText}`);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('Response body is not readable');

  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let finalReply = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE events are separated by double newlines
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() ?? '';

    for (const event of events) {
      const dataLines = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim());

      for (const dataStr of dataLines) {
        if (!dataStr || dataStr === '[DONE]') continue;
        let parsed;
        try { parsed = JSON.parse(dataStr); } catch { continue; }

        if (parsed.error) throw new Error(parsed.error);
        if (parsed.token) onToken?.(parsed.token);
        if (parsed.done && parsed.reply != null) finalReply = parsed.reply;
      }
    }
  }

  return finalReply;
}
