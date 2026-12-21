// server.js — minimal HTTP API around client.js.
//
//   GET  /health     -> 200 { ok: true }   (Docker / Koyeb health check)
//   GET  /           -> service info
//   POST /download   body: { "url": "<video url>" }
//   -> 200 { title, author, platform, expiresAt, downloads: [{ item, quality, type, ext, size, url }] }
//   -> 4xx/5xx { error: { code, message, retryAfter?, upstreamCode? } }
//
// Local run:   npm start  (loads .env if present)
// Container:   node server.js  (config comes from environment variables: PORT, DOTPLAYS_*, ...)
import express from 'express';
import { createClient, DotplaysError } from './client.js';

const port = Number(process.env.PORT) || 3000;
const client = createClient();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

app.get('/', (req, res) => {
  res.json({
    service: 'dotplays-api',
    endpoints: {
      'POST /download': 'body: { "url": "<public video url>" }',
      'GET /health': 'health check',
    },
  });
});

app.post('/download', async (req, res) => {
  const { url } = req.body ?? {};
  try {
    const data = await client.extract(url);
    res.json({
      title: data.metadata?.title || 'Untitled media',
      author: data.metadata?.author ?? null,
      platform: data.platform || null,
      expiresAt: data.expiresAt ? new Date(data.expiresAt * 1000).toISOString() : null,
      downloads: client.toDownloads(data),
    });
  } catch (err) {
    sendError(res, err);
  }
});

app.use((req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Use POST /download with { "url": "https://..." }' } });
});

app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON' } });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'BODY_TOO_LARGE', message: 'Request body must be under 16 KB' } });
  }
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } });
});

function sendError(res, err) {
  if (!(err instanceof DotplaysError)) {
    console.error(err);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } });
  }
  if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
  res.status(err.status).json({
    error: {
      code: err.code,
      message: err.message,
      ...(err.upstreamCode && err.upstreamCode !== err.code ? { upstreamCode: err.upstreamCode } : {}),
      ...(err.retryAfter ? { retryAfter: err.retryAfter } : {}),
    },
  });
}

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`dotplays-api listening on http://0.0.0.0:${port} (upstream: ${client.baseUrl})`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
