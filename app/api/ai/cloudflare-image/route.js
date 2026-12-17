import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

const MODEL = '@cf/black-forest-labs/flux-1-schnell';
const DIMENSIONS = {
  '1:1': [1024, 1024],
  '3:4': [768, 1024],
  '4:3': [1024, 768],
  '9:16': [576, 1024],
  '16:9': [1024, 576],
  '3:2': [960, 640],
  '2:3': [640, 960],
  '5:4': [1024, 832],
  '4:5': [832, 1024],
  '21:9': [1024, 448],
};

export async function POST(request) {
  try {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const apiToken = process.env.CLOUDFLARE_API_TOKEN;

    if (!accountId || !apiToken) {
      return NextResponse.json(
        { error: 'Cloudflare credentials are not configured on the server.' },
        { status: 503 }
      );
    }

    const body = await request.json();
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const aspectRatio = body.aspect_ratio || '1:1';

    if (!prompt || prompt.length > 2048) {
      return NextResponse.json(
        { error: 'Enter a prompt between 1 and 2048 characters.' },
        { status: 400 }
      );
    }

    if (!Object.hasOwn(DIMENSIONS, aspectRatio)) {
      return NextResponse.json({ error: 'Unsupported image aspect ratio.' }, { status: 400 });
    }

    const payload = { prompt, steps: 4 };

    const upstream = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(90000),
        cache: 'no-store',
      }
    );

    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => '');
      console.error('Cloudflare image API returned HTTP', upstream.status, detail.slice(0, 500));
      return NextResponse.json(
        { error: `Cloudflare image service returned HTTP ${upstream.status}. ${detail.slice(0, 250)}` },
        { status: 502 }
      );
    }

    const contentType = upstream.headers.get('content-type') || '';
    let imageData;

    if (contentType.includes('image/')) {
      const bytes = Buffer.from(await upstream.arrayBuffer());
      imageData = `data:${contentType.split(';')[0]};base64,${bytes.toString('base64')}`;
    } else {
      const data = await upstream.json();
      const image = data?.result?.image || data?.result?.images?.[0] || data?.image;

      if (typeof image !== 'string' || !image.length) {
        console.error('Cloudflare image response did not contain an image.');
        return NextResponse.json(
          { error: 'Cloudflare returned a response without an image.' },
          { status: 502 }
        );
      }

      imageData = image.startsWith('data:')
        ? image
        : `data:image/png;base64,${image}`;
    }

    return NextResponse.json({ url: imageData, model: MODEL });
  } catch (error) {
    console.error('Cloudflare image generation error:', error.name || 'UnknownError');
    const timedOut = error.name === 'TimeoutError';
    return NextResponse.json(
      { error: timedOut ? 'Cloudflare image generation timed out.' : 'Unable to complete the Cloudflare image request.' },
      { status: timedOut ? 504 : 502 }
    );
  }
}
