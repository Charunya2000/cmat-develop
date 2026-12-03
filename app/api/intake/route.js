import { runIntakeTask } from '../../../src/intake/runIntakeTask.js';

export const runtime = 'nodejs';

// Increase body size limit for file uploads
export const config = { api: { bodyParser: false } };

function sseStream(run) {
  const encoder = new TextEncoder();
  const send = (controller, data) =>
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));

  const stream = new ReadableStream({
    async start(controller) {
      try {
        const reply = await run((token) => send(controller, { token }));
        send(controller, { done: true, reply });
      } catch (err) {
        send(controller, { error: String(err?.message || err) });
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}

async function reconstructFiles(formData) {
  const entries = formData.getAll('files');
  return Promise.all(
    entries.map(async (entry) => {
      const buf = await entry.arrayBuffer();
      return new File([buf], entry.name, { type: entry.type });
    })
  );
}

export async function POST(req) {
  const formData = await req.formData();
  const payloadStr = formData.get('payload') || '{}';
  const payload = JSON.parse(payloadStr);
  const files = await reconstructFiles(formData);

  return sseStream((onToken) =>
    runIntakeTask({
      messages: payload.messages ?? [],
      files,
      llmEnabled: payload.llmEnabled ?? true,
      modelProvider: payload.modelProvider ?? 'gpt',
      ruleConfig: payload.ruleConfig ?? null,
      onToken,
    })
  );
}
