// Preloaded only in the spawned test CLI. Exercise the real oMLX HTTP adapter.
globalThis.fetch = async (url, options) => {
  const request = JSON.parse(options.body);
  if (url !== 'http://127.0.0.1:8000/v1/chat/completions' ||
      options.headers.authorization !== 'Bearer fixture' ||
      request.model !== 'Inkling-2-Mini-4bit' || !options.signal ||
      !request.messages[0].content || request.max_tokens !== 77) {
    throw new Error('Incorrect oMLX request');
  }
  if (request.messages[1].content.includes('simulate failure')) {
    return new Response('fixture error', { status: 503 });
  }
  return Response.json({ model: request.model, choices: [{ message: { content: 'fixture reply' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 42, completion_tokens: 2, total_tokens: 44 } });
};
