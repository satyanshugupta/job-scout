export type AskJson = (prompt: string, schema: object) => Promise<unknown>;

/** Minimal Gemini client. Retries once on a rate limit, then gives up so the caller can fall back. */
export function geminiClient(apiKey: string, model: string): AskJson {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  return async (prompt, schema) => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', responseSchema: schema },
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (res.status === 429 && attempt === 0) {
        await new Promise((done) => setTimeout(done, 20_000));
        continue;
      }
      if (!res.ok) throw new Error(`Gemini returned HTTP ${res.status}`);
      const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
      return JSON.parse(text);
    }
  };
}
