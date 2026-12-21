// client.js — reverse-engineered client for dotplays.com's video downloader.
//
// Recovered protocol (from https://www.dotplays.com/js/dl.js):
//
//   POST {base}/api/extract
//   Content-Type: application/json
//   Accept: application/json
//   body: {"url":"<public post url>"}
//
// There is no CSRF token, signature, nonce or auth header. The request is a plain same-origin
// fetch() in the browser, so the site's HttpOnly connect.sid cookie is optional (verified: the
// endpoint works without any cookie).
//
// Success: { success:true, platform, platformName, metadata:{title,author}, expiresAt,
//            items:[{ type, thumbnail, duration, formats:[{ type, ext, label, size, url, ... }] }] }
// Failure: { success:false, error:{ code } }  (HTTP 429 carries Retry-After / retryAfter)
//
// Format urls are relative ("/dl?k=<opaque token>"). Prefixing them with the base URL gives a
// direct download that works without calling /api/prepare (verified for TikTok and X, video + MP3).

const DEFAULT_BASE_URL = 'https://www.dotplays.com';
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 45000;

// Upstream error code -> HTTP status our own API returns. Any code not listed here is treated as
// an unexpected upstream error (likely the site changed) and surfaces as 502 UPSTREAM_ERROR.
const STATUS_BY_UPSTREAM_CODE = {
  INVALID_URL: 400,
  URL_VALIDATION_FAILED: 422,
  UNSUPPORTED_PLATFORM: 422,
  UNSUPPORTED_CONTENT_TYPE: 422,
  SHORT_URL_RESOLVE_FAILED: 422,
  VIDEO_PRIVATE: 422,
  VIDEO_NOT_FOUND: 422,
  NO_MEDIA: 422,
  LOGIN_REQUIRED: 422,
  LIVE_STREAM_UNAVAILABLE: 422,
  GEO_RESTRICTED: 422,
  RATE_LIMITED: 429,
  PLATFORM_ADAPTER_ERROR: 502,
  EXTRACTION_TIMEOUT: 502,
  PLATFORM_MAINTENANCE: 503,
};

const MESSAGES = {
  INVALID_URL: 'dotplays rejected the URL as invalid',
  URL_VALIDATION_FAILED: 'dotplays rejected the URL as invalid',
  UNSUPPORTED_PLATFORM: 'This platform is not supported by dotplays',
  UNSUPPORTED_CONTENT_TYPE: 'That link is not a supported video/media post',
  SHORT_URL_RESOLVE_FAILED: 'dotplays could not resolve this short link',
  VIDEO_PRIVATE: 'This video is private',
  VIDEO_NOT_FOUND: 'Video not found (deleted or wrong link)',
  NO_MEDIA: 'No downloadable media found in this post',
  LOGIN_REQUIRED: 'This content requires a login and cannot be fetched',
  LIVE_STREAM_UNAVAILABLE: 'Live streams are not supported',
  GEO_RESTRICTED: 'This content is geo-restricted',
  RATE_LIMITED: 'dotplays rate limit reached; retry later',
  PLATFORM_ADAPTER_ERROR: 'dotplays failed to talk to the source platform',
  EXTRACTION_TIMEOUT: 'dotplays timed out talking to the source platform',
  PLATFORM_MAINTENANCE: 'dotplays is in maintenance for this platform',
};

export class DotplaysError extends Error {
  constructor(code, message, { status = 502, upstreamCode = null, retryAfter = null } = {}) {
    super(message);
    this.name = 'DotplaysError';
    this.code = code;
    this.status = status;
    this.upstreamCode = upstreamCode;
    this.retryAfter = retryAfter;
  }
}

export function createClient(options = {}) {
  const baseUrl = String(options.baseUrl || process.env.DOTPLAYS_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const userAgent = options.userAgent || process.env.DOTPLAYS_USER_AGENT || DEFAULT_USER_AGENT;
  const cookie = options.cookie ?? process.env.DOTPLAYS_COOKIE ?? '';
  const timeoutMs = Number(options.timeoutMs || process.env.UPSTREAM_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;

  function requestHeaders() {
    const headers = {
      'User-Agent': userAgent,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: baseUrl,
      Referer: `${baseUrl}/video-downloader`,
    };
    if (cookie) headers.Cookie = cookie;
    return headers;
  }

  // POST /api/extract -> validated upstream JSON, or throws DotplaysError.
  async function extract(url) {
    const target = validateUrl(url);

    let res;
    let raw;
    try {
      res = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: requestHeaders(),
        body: JSON.stringify({ url: target }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      raw = await res.text();
    } catch (err) {
      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new DotplaysError('UPSTREAM_TIMEOUT', `dotplays did not answer within ${timeoutMs} ms`, { status: 504 });
      }
      const reason = err?.cause?.code || err?.message || String(err);
      throw new DotplaysError('UPSTREAM_UNREACHABLE', `Could not reach dotplays: ${reason}`, { status: 502 });
    }

    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      // handled below
    }
    if (!data || typeof data !== 'object') {
      throw new DotplaysError('UPSTREAM_BAD_RESPONSE', `dotplays returned a non-JSON response (HTTP ${res.status}); the site may have changed`, {
        status: 502,
      });
    }

    if (data.success === true) {
      const wellFormed =
        Array.isArray(data.items) && data.items.every((it) => it && Array.isArray(it.formats));
      if (!wellFormed) {
        throw new DotplaysError('UPSTREAM_BAD_RESPONSE', 'dotplays response is missing items/formats; the site may have changed', {
          status: 502,
        });
      }
      return data;
    }

    // { success:false, error:{ code } }
    const upstreamCode = data.error?.code || (res.status === 429 ? 'RATE_LIMITED' : null);
    const status = STATUS_BY_UPSTREAM_CODE[upstreamCode];
    if (status !== undefined) {
      const retryAfter = upstreamCode === 'RATE_LIMITED' ? Number(data.retryAfter || res.headers.get('retry-after')) || 30 : null;
      const platform = data.platformName ? ` (${data.platformName})` : '';
      throw new DotplaysError(upstreamCode, (MESSAGES[upstreamCode] || upstreamCode) + platform, { status, upstreamCode, retryAfter });
    }

    const detail = upstreamCode ? `, code ${upstreamCode}` : '';
    throw new DotplaysError(
      'UPSTREAM_ERROR',
      `dotplays returned an unexpected error (HTTP ${res.status}${detail}); the site may have changed`,
      { status: 502, upstreamCode },
    );
  }

  // Flatten upstream items/formats into [{ item, quality, type, ext, size, url }] with absolute URLs.
  function toDownloads(data) {
    const downloads = [];
    data.items.forEach((item, i) => {
      for (const f of item.formats) {
        if (!f || typeof f.url !== 'string' || !f.url) continue;
        const quality = f.label || [f.type, f.ext && String(f.ext).toUpperCase()].filter(Boolean).join(' ') || 'media';
        downloads.push({
          item: i + 1,
          quality,
          type: f.type || null,
          ext: f.ext || null,
          size: f.size ?? null,
          url: new URL(f.url, `${baseUrl}/`).href,
        });
      }
    });
    return downloads;
  }

  return { baseUrl, extract, toDownloads };
}

function validateUrl(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new DotplaysError('INVALID_URL', 'Provide a video URL as { "url": "https://..." }', { status: 400 });
  }
  let parsed = null;
  try {
    parsed = new URL(input.trim());
  } catch {
    // handled below
  }
  if (!parsed || !/^https?:$/.test(parsed.protocol)) {
    throw new DotplaysError('INVALID_URL', 'url must be a valid http(s) link', { status: 400 });
  }
  return parsed.href;
}
