import { parseFilesWithBackend } from '../../../src/intake/llmClient.js';

export const runtime = 'nodejs';
export const config = { api: { bodyParser: false } };

export async function POST(req) {
  const formData = await req.formData();
  const fileEntries = formData.getAll('files');
  const filePassword = formData.get('filePassword') || '';

  const files = await Promise.all(
    fileEntries.map(async (entry) => {
      const buf = await entry.arrayBuffer();
      return new File([buf], entry.name, { type: entry.type });
    })
  );

  try {
    const result = await parseFilesWithBackend({ files, filePassword });
    return Response.json(result);
  } catch (err) {
    return Response.json(
      { error: String(err?.message || err) },
      { status: 502 }
    );
  }
}
