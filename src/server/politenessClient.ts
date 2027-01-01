import { detectAudioMagicBytes, validateExternalAudioUrl } from '../shared/rules';

export const DEFAULT_POLITE_USER_AGENT =
  'FlowSoundCuratorV5/5.0 (https://localhost; polite-catalog-scanner)';

export const WIKIMEDIA_DESCRIPTIVE_USER_AGENT =
  'FlowSoundCurator/5.0 (https://localhost; catalog-curator@localhost) NodeFetch/22';

export interface RobotsRuleSet {
  fetchedAt: number;
  allowPaths: string[];
  disallowPaths: string[];
  crawlDelayMs?: number;
}

export type PoliteRequestMode = 'bulk_scan' | 'wikimedia_api' | 'user_click';

export interface PoliteFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  userAgent?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  useQueryCache?: boolean;
  cacheTtlMs?: number;
  skipRobots?: boolean;
  requestMode?: PoliteRequestMode;
  allowHostsBypassCheck?: boolean; // Only for internal/local unit test servers if explicitly flagged
}

export interface PoliteFetchResult {
  ok: boolean;
  status: number;
  finalUrl: string;
  contentType: string;
  contentLength?: number;
  contentRangeTotalBytes?: number;
  fromCache: boolean;
  buffer: Buffer;
  text?: string;
  error?: string;
  robotsDisallowed?: boolean;
  retryAfterMs?: number;
}

export function parseRetryAfterMs(headerVal: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  if (!trimmed) return undefined;
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec >= 0) {
    return Math.min(120_000, Math.round(sec * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(120_000, Math.max(0, dateMs - nowMs));
  }
  return undefined;
}

export function parseRobotsTxt(robotsBody: string): RobotsRuleSet {
  const lines = robotsBody.split(/\r?\n/);
  const allowPaths: string[] = [];
  const disallowPaths: string[] = [];
  let crawlDelayMs: number | undefined;
  let inStarBlock = false;
  let inMatchingBlock = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      const ua = val.toLowerCase();
      inStarBlock = ua === '*';
      inMatchingBlock = ua === '*' || ua.includes('flowsoundcurator');
    } else if ((inStarBlock || inMatchingBlock) && key === 'allow') {
      if (val) allowPaths.push(val);
    } else if ((inStarBlock || inMatchingBlock) && key === 'disallow') {
      if (val) disallowPaths.push(val);
    } else if ((inStarBlock || inMatchingBlock) && key === 'crawl-delay') {
      const sec = Number(val);
      if (Number.isFinite(sec) && sec > 0) {
        crawlDelayMs = Math.min(5000, Math.round(sec * 1000));
      }
    }
  }

  return {
    fetchedAt: Date.now(),
    allowPaths,
    disallowPaths,
    crawlDelayMs,
  };
}

export function isPathAllowedByRobots(pathnameAndSearch: string, rules: RobotsRuleSet): boolean {
  let longestAllow = -1;
  let longestDisallow = -1;

  for (const rule of rules.allowPaths) {
    if (rule.startsWith('/') && pathnameAndSearch.startsWith(rule)) {
      longestAllow = Math.max(longestAllow, rule.length);
    }
  }
  for (const rule of rules.disallowPaths) {
    if (rule === '/') {
      longestDisallow = Math.max(longestDisallow, 1);
    } else if (rule.startsWith('/') && pathnameAndSearch.startsWith(rule)) {
      longestDisallow = Math.max(longestDisallow, rule.length);
    }
  }

  if (longestDisallow === -1) return true;
  if (longestAllow >= longestDisallow) return true;
  return false;
}

interface HostState {
  activeCount: number;
  queue: Array<() => void>;
  lastRequestAt: number;
  blockedUntil: number;
  robots?: RobotsRuleSet;
  robotsFetching?: Promise<RobotsRuleSet>;
}

export class PoliteHttpClient {
  private readonly maxConcurrentPerHost: number;
  private readonly minDelayMsPerHost: number;
  private readonly maxQueryCacheEntries: number;
  private readonly hostStates = new Map<string, HostState>();
  private readonly queryCache = new Map<
    string,
    { expiresAt: number; result: PoliteFetchResult }
  >();
  private readonly fetchImpl: typeof fetch;

  constructor(options?: {
    maxConcurrentPerHost?: number;
    minDelayMsPerHost?: number;
    maxQueryCacheEntries?: number;
    fetchImpl?: typeof fetch;
  }) {
    this.maxConcurrentPerHost = options?.maxConcurrentPerHost ?? 2;
    this.minDelayMsPerHost = options?.minDelayMsPerHost ?? 160;
    this.maxQueryCacheEntries = options?.maxQueryCacheEntries ?? 300;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  clearCaches(): void {
    this.queryCache.clear();
  }

  private getHostState(host: string): HostState {
    const key = host.toLowerCase();
    let state = this.hostStates.get(key);
    if (!state) {
      state = { activeCount: 0, queue: [], lastRequestAt: 0, blockedUntil: 0 };
      this.hostStates.set(key, state);
    }
    return state;
  }

  private async acquireHostSlot(host: string, signal?: AbortSignal): Promise<() => void> {
    const state = this.getHostState(host);
    if (state.activeCount >= this.maxConcurrentPerHost) {
      await new Promise<void>((resolve, reject) => {
        let waiter: () => void;
        const onAbort = () => {
          const idx = state.queue.indexOf(waiter);
          if (idx >= 0) state.queue.splice(idx, 1);
          reject(new Error('İşlem iptal edildi.'));
        };
        if (signal?.aborted) {
          reject(new Error('İşlem iptal edildi.'));
          return;
        }
        waiter = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        state.queue.push(waiter);
      });
    }

    state.activeCount++;
    const now = Date.now();
    if (state.blockedUntil > now) {
      const waitMs = Math.min(8000, state.blockedUntil - now);
      await new Promise((r) => setTimeout(r, waitMs));
    }
    const elapsed = Date.now() - state.lastRequestAt;
    const minGap = Math.max(this.minDelayMsPerHost, state.robots?.crawlDelayMs ?? 0);
    if (elapsed < minGap) {
      await new Promise((r) => setTimeout(r, minGap - elapsed));
    }
    state.lastRequestAt = Date.now();

    return () => {
      state.activeCount = Math.max(0, state.activeCount - 1);
      const next = state.queue.shift();
      if (next) next();
    };
  }

  private async getRobotsRules(
    origin: string,
    host: string,
    userAgent: string,
    signal?: AbortSignal
  ): Promise<RobotsRuleSet> {
    const state = this.getHostState(host);
    if (state.robots && Date.now() - state.robots.fetchedAt < 30 * 60 * 1000) {
      return state.robots;
    }
    if (state.robotsFetching) return state.robotsFetching;

    state.robotsFetching = (async () => {
      try {
        const robotsUrl = `${origin}/robots.txt`;
        const check = validateExternalAudioUrl(robotsUrl);
          if (!check.valid) {
            return { fetchedAt: Date.now(), allowPaths: [], disallowPaths: [] };
          }
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 3500);
          try {
            const combinedSignal = signal
              ? AbortSignal.any([signal, ctrl.signal])
              : ctrl.signal;
            const res = await this.fetchImpl(robotsUrl, {
              method: 'GET',
              redirect: 'manual',
              signal: combinedSignal,
              headers: { 'User-Agent': userAgent },
            });
            if (res.ok) {
              const body = (await res.text()).slice(0, 64 * 1024);
              const parsed = parseRobotsTxt(body);
              state.robots = parsed;
              return parsed;
            }
          } finally {
            clearTimeout(timer);
          }
        } catch {
          // Treat unreachable robots.txt permissively for crawl rules while normal HTTP status governs endpoint
        }
        const fallback: RobotsRuleSet = { fetchedAt: Date.now(), allowPaths: [], disallowPaths: [] };
        state.robots = fallback;
        return fallback;
      })().finally(() => {
        state.robotsFetching = undefined;
      });

    return state.robotsFetching;
  }

  /**
   * Executes a guarded HTTPS request with:
   * - Allowlist + SSRF validation on EVERY redirect hop (redirect: 'manual', max 5 hops)
   * - Per-host concurrency & delay limits
   * - 429 / Retry-After respect
   * - Narrow robots.txt policy (Aşama 1b):
   *    (i) 'bulk_scan': strictly obeys robots.txt (search/HTML pages & bulk audio dirs skipped with 451)
   *    (ii) 'wikimedia_api': permits commons.wikimedia.org/w/api.php under Wikimedia API UA & slow rate policy
   *    (iii) 'user_click': permits fetching ONE known direct audio file URL on explicit user play/select
   *         (NEVER search/HTML pages, NEVER bypasses 403/429/login walls)
   */
  async request(rawUrl: string, options: PoliteFetchOptions = {}): Promise<PoliteFetchResult> {
    const requestMode: PoliteRequestMode = options.requestMode ?? 'bulk_scan';
    const userAgent =
      options.userAgent ??
      (requestMode === 'wikimedia_api'
        ? WIKIMEDIA_DESCRIPTIVE_USER_AGENT
        : DEFAULT_POLITE_USER_AGENT);
    const maxBytes = options.maxBytes ?? 28 * 1024 * 1024;
    const timeoutMs = options.timeoutMs ?? 12_000;
    const cacheTtlMs = options.cacheTtlMs ?? 15 * 60 * 1000;
    const rangeKey = options.headers?.Range || options.headers?.range || '';
    const cacheKey = `${requestMode}|${rawUrl}|${rangeKey}|${userAgent}`;

    if (options.useQueryCache) {
      const hit = this.queryCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return { ...hit.result, fromCache: true };
      }
    }

    let currentUrl = rawUrl;
    for (let hop = 0; hop < 6; hop++) {
      if (!options.allowHostsBypassCheck) {
        const check = validateExternalAudioUrl(currentUrl);
        if (!check.valid || !check.url) {
          return {
            ok: false,
            status: 0,
            finalUrl: currentUrl,
            contentType: '',
            fromCache: false,
            buffer: Buffer.alloc(0),
            error: check.reason || `SSRF/Allowlist engeli: ${currentUrl}`,
          };
        }
      }

      const parsed = new URL(currentUrl);
      const isWikimediaApiEndpoint =
        requestMode === 'wikimedia_api' &&
        parsed.hostname.toLowerCase() === 'commons.wikimedia.org' &&
        parsed.pathname === '/w/api.php';
      const isDirectAudioUserClick =
        requestMode === 'user_click' &&
        /\.(mp3|ogg|wav|flac|m4a|opus)(?:$|[?#])/i.test(parsed.pathname);

      if (isWikimediaApiEndpoint) {
        // Wikimedia API etiquette: low rate (>= 550ms) and descriptive User-Agent
        const hs = this.getHostState(parsed.hostname);
        const now = Date.now();
        if (hs.lastRequestAt > 0 && now - hs.lastRequestAt < 550) {
          await new Promise((r) => setTimeout(r, 550 - (now - hs.lastRequestAt)));
        }
      }

      if (
        !options.skipRobots &&
        !isWikimediaApiEndpoint &&
        !isDirectAudioUserClick &&
        parsed.pathname !== '/robots.txt'
      ) {
        const robots = await this.getRobotsRules(
          parsed.origin,
          parsed.hostname,
          userAgent,
          options.signal
        );
        const pathWithQuery = `${parsed.pathname}${parsed.search}`;
        if (!isPathAllowedByRobots(pathWithQuery, robots)) {
          return {
            ok: false,
            status: 451,
            finalUrl: currentUrl,
            contentType: '',
            fromCache: false,
            buffer: Buffer.alloc(0),
            robotsDisallowed: true,
            error: `robots.txt kuralına saygı gereği atlandı (${parsed.hostname}${parsed.pathname})`,
          };
        }
      }

      const release = await this.acquireHostSlot(parsed.hostname, options.signal);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const onOuterAbort = () => ctrl.abort();
      options.signal?.addEventListener('abort', onOuterAbort, { once: true });

      try {
        const res = await this.fetchImpl(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: ctrl.signal,
          headers: {
            'User-Agent': userAgent,
            Accept: '*/*',
            ...(options.headers ?? {}),
          },
        });

        // Follow redirects manually while validating EVERY hop against SSRF/allowlist!
        if ([301, 302, 303, 307, 308].includes(res.status)) {
          await res.body?.cancel().catch(() => {});
          const location = res.headers.get('location');
          if (!location) {
            return {
              ok: false,
              status: res.status,
              finalUrl: currentUrl,
              contentType: res.headers.get('content-type') || '',
              fromCache: false,
              buffer: Buffer.alloc(0),
              error: `Yönlendirme Location başlığı eksik (HTTP ${res.status})`,
            };
          }
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }

        if (res.status === 429 || res.status === 503) {
          const retryMs = parseRetryAfterMs(res.headers.get('retry-after')) ?? 15_000;
          const hs = this.getHostState(parsed.hostname);
          hs.blockedUntil = Math.max(hs.blockedUntil, Date.now() + retryMs);
          return {
            ok: false,
            status: res.status,
            finalUrl: currentUrl,
            contentType: res.headers.get('content-type') || '',
            fromCache: false,
            buffer: Buffer.alloc(0),
            retryAfterMs: retryMs,
            error: `HTTP ${res.status} — Retry-After=${Math.round(retryMs / 1000)}s beklendi.`,
          };
        }

        const contentType = res.headers.get('content-type') || '';
        const declaredLen = Number(res.headers.get('content-length') || 0) || undefined;
        if (declaredLen && declaredLen > maxBytes) {
          await res.body?.cancel().catch(() => {});
          return {
            ok: false,
            status: res.status,
            finalUrl: currentUrl,
            contentType,
            contentLength: declaredLen,
            fromCache: false,
            buffer: Buffer.alloc(0),
            error: `Yanıt boyutu ${(declaredLen / 1048576).toFixed(1)} MB > sınır (${(
              maxBytes / 1048576
            ).toFixed(1)} MB).`,
          };
        }

        // Stream with hard byte ceiling so unbounded responses cannot exhaust memory
        const chunks: Uint8Array[] = [];
        let received = 0;
        const reader = res.body?.getReader();
        if (reader) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              received += value.byteLength;
              if (received > maxBytes) {
                await reader.cancel().catch(() => {});
                return {
                  ok: false,
                  status: res.status,
                  finalUrl: currentUrl,
                  contentType,
                  fromCache: false,
                  buffer: Buffer.alloc(0),
                  error: `Akış boyutu sınırı (${(maxBytes / 1048576).toFixed(1)} MB) aşıldı.`,
                };
              }
              chunks.push(value);
            }
          }
        }
        const buffer = reader
          ? Buffer.concat(chunks)
          : Buffer.from(await res.arrayBuffer());
        const contentRange = res.headers.get('content-range') || '';
        const totalMatch = contentRange.match(/\/(\d+)$/);
        const contentRangeTotalBytes = totalMatch ? Number(totalMatch[1]) : undefined;

        const out: PoliteFetchResult = {
          ok: res.ok,
          status: res.status,
          finalUrl: currentUrl,
          contentType,
          contentLength: declaredLen ?? buffer.byteLength,
          contentRangeTotalBytes,
          fromCache: false,
          buffer,
          text:
            contentType.includes('text') || contentType.includes('json') || !res.ok
              ? buffer.toString('utf-8')
              : undefined,
          error: res.ok ? undefined : `HTTP ${res.status}`,
        };

        if (options.useQueryCache && res.ok) {
          if (this.queryCache.size >= this.maxQueryCacheEntries) {
            const oldestKey = this.queryCache.keys().next().value;
            if (oldestKey) this.queryCache.delete(oldestKey);
          }
          this.queryCache.set(cacheKey, {
            expiresAt: Date.now() + cacheTtlMs,
            result: out,
          });
        }

        return out;
      } catch (err) {
        return {
          ok: false,
          status: 0,
          finalUrl: currentUrl,
          contentType: '',
          fromCache: false,
          buffer: Buffer.alloc(0),
          error: err instanceof Error ? err.message : 'Ağ isteği başarısız.',
        };
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onOuterAbort);
        release();
      }
    }

    return {
      ok: false,
      status: 0,
      finalUrl: currentUrl,
      contentType: '',
      fromCache: false,
      buffer: Buffer.alloc(0),
      error: 'Çok fazla yönlendirme (max 5 redirect).',
    };
  }

  /**
   * Metadata-first audio probe: fetches ONLY first 32 KB via HTTP Range to verify real audio magic bytes
   * (`RIFF`/`OggS`/`ID3`/`fLaC`) and reject disguised HTTP 200 HTML pages without downloading multi-MB tracks.
   */
  async probeRemoteAudioHeader(
    rawUrl: string,
    options: {
      userAgent?: string;
      signal?: AbortSignal;
      requestMode?: PoliteRequestMode;
      allowHostsBypassCheck?: boolean;
    } = {}
  ): Promise<{
    valid: boolean;
    status: number;
    detectedFormat: string;
    contentType: string;
    totalBytes?: number;
    buffer?: Buffer;
    reason?: string;
    finalUrl: string;
  }> {
    const res = await this.request(rawUrl, {
      userAgent: options.userAgent,
      signal: options.signal,
      timeoutMs: 9000,
      maxBytes: 256 * 1024,
      headers: { Range: 'bytes=0-32767' },
      useQueryCache: true,
      requestMode: options.requestMode,
      allowHostsBypassCheck: options.allowHostsBypassCheck,
    });

    if (!res.ok) {
      return {
        valid: false,
        status: res.status,
        detectedFormat: 'http_error',
        contentType: res.contentType,
        reason: res.error || `HTTP ${res.status}`,
        finalUrl: res.finalUrl,
      };
    }

    if (/text\/html|application\/json|text\/plain/i.test(res.contentType)) {
      return {
        valid: false,
        status: res.status,
        detectedFormat: 'non_audio_mime',
        contentType: res.contentType,
        reason: `HTML/JSON yanıtı ses değil (${res.contentType}).`,
        finalUrl: res.finalUrl,
      };
    }

    const magic = detectAudioMagicBytes(res.buffer);
    if (!magic.valid) {
      return {
        valid: false,
        status: res.status,
        detectedFormat: magic.detectedFormat,
        contentType: res.contentType,
        reason: magic.reason || 'Geçersiz ses başlığı.',
        finalUrl: res.finalUrl,
      };
    }

    return {
      valid: true,
      status: res.status,
      detectedFormat: magic.detectedFormat,
      contentType: res.contentType,
      totalBytes: res.contentRangeTotalBytes ?? res.contentLength ?? res.buffer.byteLength,
      buffer: res.buffer,
      finalUrl: res.finalUrl,
    };
  }
}

export const politeHttpClient = new PoliteHttpClient();
