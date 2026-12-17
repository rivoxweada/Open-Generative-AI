import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

const MODEL = 'nemotron-3-nano-omni-reasoning';
const MAX_MESSAGES = 40;
const MAX_MESSAGE_LENGTH = 20000;

export async function POST(request) {
  try {
    const apiKey = process.env.FREELLMAPI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: 'FreeLLMAPI key is not configured on the server.' },
        { status: 503 }
      );
    }

    const body = await request.json();
    if (!Array.isArray(body.messages) || body.messages.length === 0 ||
        body.messages.length > MAX_MESSAGES) {
      return NextResponse.json({ error: 'Invalid message history.' }, { status: 400 });
    }

    const messages = [];
    for (const message of body.messages) {
      if (!message || !['user', 'assistant'].includes(message.role) ||
          typeof message.content !== 'string' ||
          message.content.length === 0 ||
          message.content.length > MAX_MESSAGE_LENGTH) {
        return NextResponse.json({ error: 'Invalid message format.' }, { status: 400 });
      }
      messages.push({ role: message.role, content: message.content });
    }

    const endpoint = process.env.FREELLMAPI_BASE_URL ||
      'http://127.0.0.1:3001/v1/chat/completions';

    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: MODEL,
        messages,
        temperature: 0.7,
        max_tokens: 2048,
      }),
      signal: AbortSignal.timeout(90000),
      cache: 'no-store',
    });

    if (!upstream.ok) {
      console.error('FreeLLMAPI upstream returned HTTP', upstream.status);
      return NextResponse.json(
        { error: `The model service returned HTTP ${upstream.status}. Check FreeLLMAPI.` },
        { status: 502 }
      );
    }

    const data = await upstream.json();
    const reply = data?.choices?.[0]?.message?.content;

    if (typeof reply !== 'string' || !reply.trim()) {
      return NextResponse.json(
        { error: 'The model service returned an empty response.' },
        { status: 502 }
      );
    }

    return NextResponse.json({ reply: reply.trim(), model: MODEL });
  } catch (error) {
    console.error('FreeLLMAPI chat error:', error.name || 'UnknownError');
    const timedOut = error.name === 'TimeoutError';
    return NextResponse.json(
      { error: timedOut ? 'The model request timed out.' : 'Unable to reach FreeLLMAPI.' },
      { status: timedOut ? 504 : 502 }
    );
  }
}
