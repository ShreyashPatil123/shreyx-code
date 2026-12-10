import dns from 'node:dns/promises';
import net from 'node:net';

export interface ValidatedPublicUrl {
  url: URL;
  resolvedAddresses: string[];
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  sessionKey?: string;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  fetchFn?: typeof fetch;
}

export interface SafeFetchResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
  truncated: boolean;
  bytesRead: number;
  retrievedAt: string;
}

export interface ExtractedPageContent {
  url: string;
  title: string;
  description: string;
  publisher: string;
  publishedAt?: string;
  headings: string[];
  text: string;
  excerpt: string;
  links: Array<{ text: string; url: string }>;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.intranet',
  '.corp',
  '.home.arpa',
];

const ALLOWED_CONTENT_TYPE_PREFIXES = [
  'text/',
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/xhtml+xml',
  'application/rss+xml',
  'application/atom+xml',
  'application/javascript',
  'application/vnd.github',
];

// Sliding-window per-session rate limiter (max 30 outbound research fetches per 60s)
const SESSION_RATE_WINDOW_MS = 60_000;
const SESSION_MAX_REQUESTS = 30;
const sessionRequestTimestamps = new Map<string, number[]>();

export function checkResearchRateLimit(sessionKey = 'global'): { allowed: boolean; retryAfterMs?: number } {
  const now = Date.now();
  const cutoff = now - SESSION_RATE_WINDOW_MS;
  const existing = (sessionRequestTimestamps.get(sessionKey) ?? []).filter((t) => t > cutoff);
  if (existing.length >= SESSION_MAX_REQUESTS) {
    const oldest = existing[0] ?? now;
    sessionRequestTimestamps.set(sessionKey, existing);
    return { allowed: false, retryAfterMs: Math.max(500, oldest + SESSION_RATE_WINDOW_MS - now) };
  }
  existing.push(now);
  sessionRequestTimestamps.set(sessionKey, existing);
  return { allowed: true };
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

/**
 * Returns true if an IPv4 or IPv6 address belongs to loopback, RFC1918 private networks,
 * link-local / cloud metadata (169.254.169.254), CGNAT, multicast, or unspecified space.
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:169.254.169.254
  const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4Mapped) {
    return isBlockedIpAddress(v4Mapped[1]);
  }
  // Handle hex IPv4-mapped IPv6 like ::ffff:7f00:1 or ::ffff:a9fe:a9fe
  const v4MappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isBlockedIpAddress(dotted);
  }

  const version = net.isIP(ip);
  if (version === 4) {
    const octets = parseIpv4Octets(ip);
    if (!octets) return true;
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8 unspecified
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
    if (a === 192 && b === 0 && octets[2] === 0) return true; // 192.0.0.0/24 IETF protocol
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
    if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
    return false;
  }

  if (version === 6) {
    const normalized = ip.split('%')[0]; // strip zone index
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // fc00::/7 unique local
    if (
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true; // fe80::/10 link-local
    }
    if (normalized.startsWith('ff')) return true; // ff00::/8 multicast
    if (normalized.startsWith('0:') || normalized === '0:0:0:0:0:0:0:1' || normalized === '0:0:0:0:0:0:0:0') {
      return true;
    }
    return false;
  }

  return true;
}

/**
 * Validates that a URL uses HTTP/HTTPS, has no embedded credentials, does not target
 * localhost/internal/metadata hostnames, and resolves strictly to public IP addresses.
 */
export async function validateAndResolvePublicUrl(
  rawUrl: string,
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>
): Promise<ValidatedPublicUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked URL protocol "${parsed.protocol}". Only http:// and https:// are allowed.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not permitted.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new Error('URL must include a hostname.');
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new Error(`Blocked access to internal or restricted host "${hostname}".`);
  }

  // If hostname is a literal IP address, validate it directly
  if (net.isIP(hostname) !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error(`Blocked access to private or restricted IP address "${hostname}".`);
    }
    return { url: parsed, resolvedAddresses: [hostname] };
  }

  // Resolve DNS records and reject if ANY resolved address is private/loopback/metadata
  const resolver =
    lookupFn ??
    ((host: string) => dns.lookup(host, { all: true, verbatim: true }));
  let records: Array<{ address: string; family: number }>;
  try {
    records = await resolver(hostname);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`DNS resolution failed for "${hostname}": ${msg}`);
  }

  if (!records || records.length === 0) {
    throw new Error(`No DNS records found for "${hostname}".`);
  }

  const resolvedAddresses: string[] = [];
  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      throw new Error(
        `Blocked request to "${hostname}" because it resolves to restricted address "${rec.address}".`
      );
    }
    resolvedAddresses.push(rec.address);
  }

  return { url: parsed, resolvedAddresses };
}

export function isAllowedContentType(contentType: string): boolean {
  const normalized = contentType.toLowerCase().split(';')[0].trim();
  if (!normalized) return true; // Some endpoints omit content-type on plain text
  return ALLOWED_CONTENT_TYPE_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * Fetches a public web resource safely with:
 * - Pre-request URL + DNS IP validation
 * - Manual redirect validation on every hop (max 5 redirects)
 * - Timeout enforcement (default 12s)
 * - Strict content-type filtering (blocks binary/executable downloads)
 * - Streaming response size cap (default 1.5 MB)
 * - Per-session rate limiting
 */
export async function safePublicFetch(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxBytes = options.maxBytes ?? 1_500_000;
  const maxRedirects = options.maxRedirects ?? 5;
  const fetchImpl = options.fetchFn ?? fetch;

  const rate = checkResearchRateLimit(options.sessionKey ?? 'global');
  if (!rate.allowed) {
    throw new Error(
      `Web research rate limit reached. Please wait ${Math.ceil((rate.retryAfterMs ?? 2000) / 1000)}s before fetching more pages.`
    );
  }

  let currentUrl = rawUrl.trim();
  let hop = 0;

  while (hop <= maxRedirects) {
    const validated = await validateAndResolvePublicUrl(currentUrl, options.lookupFn);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res: Response;
    try {
      res = await fetchImpl(validated.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'ShreyXCode-Research/1.0 (+https://shreyx.local)',
          Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.1',
          ...(options.headers ?? {}),
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Fetch failed for ${validated.url.hostname}: ${msg}`);
    }

    // Handle 3xx redirects manually so every target hop is re-validated against SSRF rules
    if (res.status >= 300 && res.status < 400) {
      clearTimeout(timer);
      const loc = res.headers.get('location');
      if (!loc) {
        throw new Error(`Redirect (${res.status}) missing Location header from ${validated.url.hostname}.`);
      }
      if (hop >= maxRedirects) {
        throw new Error(`Too many redirects (exceeded ${maxRedirects}) while fetching ${rawUrl}.`);
      }
      currentUrl = new URL(loc, validated.url).toString();
      hop += 1;
      continue;
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (!isAllowedContentType(contentType)) {
      clearTimeout(timer);
      throw new Error(`Blocked unsupported or binary content type "${contentType}".`);
    }

    // Stream response up to maxBytes to prevent memory exhaustion
    let body = '';
    let bytesRead = 0;
    let truncated = false;
    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8', { fatal: false });
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          if (bytesRead + value.byteLength > maxBytes) {
            const allowedSlice = value.subarray(0, Math.max(0, maxBytes - bytesRead));
            body += decoder.decode(allowedSlice, { stream: false });
            bytesRead += allowedSlice.byteLength;
            truncated = true;
            try {
              await reader.cancel();
            } catch {
              // Ignore cancel errors
            }
            break;
          }
          body += decoder.decode(value, { stream: true });
          bytesRead += value.byteLength;
        }
        body += decoder.decode();
      } else {
        const text = await res.text();
        if (Buffer.byteLength(text, 'utf8') > maxBytes) {
          body = text.slice(0, maxBytes);
          bytesRead = maxBytes;
          truncated = true;
        } else {
          body = text;
          bytesRead = Buffer.byteLength(text, 'utf8');
        }
      }
    } finally {
      clearTimeout(timer);
    }

    return {
      url: rawUrl,
      finalUrl: validated.url.toString(),
      status: res.status,
      contentType,
      body,
      truncated,
      bytesRead,
      retrievedAt: new Date().toISOString(),
    };
  }

  throw new Error(`Exceeded redirect limit for ${rawUrl}.`);
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Safely converts fetched HTML or plain text into clean readable structured content,
 * removing scripts, styles, hidden elements, and extracting title, publisher, headings, and links.
 */
export function extractReadablePageContent(rawBody: string, pageUrl: string): ExtractedPageContent {
  let publisher = '';
  try {
    publisher = new URL(pageUrl).hostname.replace(/^www\./i, '');
  } catch {
    publisher = 'web';
  }

  // Plain text / JSON / Markdown fallback
  const looksLikeHtml = /<(?:!doctype|html|head|body|main|article|div|p|h1)\b/i.test(rawBody);
  if (!looksLikeHtml) {
    const cleanText = rawBody.replace(/\r\n/g, '\n').trim();
    return {
      url: pageUrl,
      title: publisher,
      description: '',
      publisher,
      headings: [],
      text: cleanText.slice(0, 24_000),
      excerpt: cleanText.slice(0, 280),
      links: [],
    };
  }

  const titleMatch = rawBody.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : publisher;

  const descMatch =
    rawBody.match(/<meta\b[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ??
    rawBody.match(/<meta\b[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i) ??
    rawBody.match(/<meta\b[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
  const description = descMatch ? decodeHtmlEntities(descMatch[1].trim()) : '';

  const pubDateMatch =
    rawBody.match(/<meta\b[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i) ??
    rawBody.match(/<time\b[^>]+datetime=["']([^"']+)["']/i);
  const publishedAt = pubDateMatch ? pubDateMatch[1].trim() : undefined;

  // Strip non-content active/layout blocks before extracting headings/text
  let stripped = rawBody
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  // Extract headings
  const headings: string[] = [];
  const headingRx = /<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let hm: RegExpExecArray | null;
  while ((hm = headingRx.exec(stripped)) !== null && headings.length < 30) {
    const hText = decodeHtmlEntities(hm[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    if (hText) headings.push(hText);
  }

  // Extract public links
  const links: Array<{ text: string; url: string }> = [];
  const seenUrls = new Set<string>();
  const linkRx = /<a\b[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = linkRx.exec(stripped)) !== null && links.length < 40) {
    try {
      const resolved = new URL(lm[1].trim(), pageUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
      const href = resolved.toString();
      if (seenUrls.has(href)) continue;
      const label = decodeHtmlEntities(lm[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      if (!label) continue;
      seenUrls.add(href);
      links.push({ text: label.slice(0, 120), url: href });
    } catch {
      // Skip invalid link hrefs
    }
  }

  // Prefer <main> or <article> when available for cleaner extraction
  const mainMatch = stripped.match(/<(?:main|article)\b[^>]*>([\s\S]*?)<\/(?:main|article)>/i);
  if (mainMatch && mainMatch[1].length > 300) {
    stripped = mainMatch[1];
  } else {
    stripped = stripped
      .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ')
      .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, ' ');
  }

  const text = decodeHtmlEntities(
    stripped
      .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim()
  ).slice(0, 24_000);

  const excerpt = (description || text.replace(/\s+/g, ' ')).slice(0, 280);

  return {
    url: pageUrl,
    title,
    description,
    publisher,
    publishedAt,
    headings,
    text,
    excerpt,
    links,
  };
}
