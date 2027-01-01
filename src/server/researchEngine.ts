import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GAME_THEME_MAP } from '../shared/themes';
import { SOUND_EVENT_MAP } from '../shared/taxonomy';
import {
  allocateNextCandidateId,
  computeOverlappingWindows,
  inferSourceAuthenticityClass,
  sanitizeFilename,
  validateExternalAudioUrl,
} from '../shared/rules';
import type {
  CandidateAudio,
  ExternalSourceImportItem,
  GameCode,
  SoundCategory,
  SoundEventId,
  SourceOriginType,
  SourcePreference,
  UnreachableSourceRecord,
} from '../shared/types';
import {
  analyzePcmSignal,
  decodeToFloat32Pcm,
  formatSourceAudioFormat,
  probeAudioFile,
} from './audioDsp';
import { verifyBinaryAudioBuffer } from './sourceAdapters';

const BANNED_TITLE_OR_DESC_REGEX =
  /\b(voice|vocal|speech|talking|scream|gun|gunshot|rifle|pistol|explosion|siren|alarm|ringtone|horror|jump\s?scare|meme|fart|laugh|cabbage|vegetable|squish|splat|slime|gore|vomit|burp|cough|sneeze|snore|toilet|flush|bark|meow|rooster|chicken|car\s+horn|traffic|crowd|applause|cheer|kazoo|clown|cartoon|boing|slapstick|doorframe|electronic\s+drums?|drum\s*(?:kit|loop|beat|pedal|snare|kick)|macbook|trackpad|laptop|dial[\s-]*up|dial\s+tone|modem|call\s+ends?|walkie[\s-]*talkie|keypad\s+tones?|dtmf|flamenco|mariachi|polka|reggae|salsa|pinball|game\s+over|power[\s-]*up|1[\s-]*up|extra\s+life|light\s+switch|wall\s+switch|doorbell|starry|dreamcatcher|butterfly|lasolisa|robot\s+claw|empires?\s+strikes?\s+back|star\s+wars|lightsaber|dissonant|clap)\b/i;

const BANNED_UCS_CATEGORY_REGEX =
  /^(TOON|VOX|WEAP|GORE|EXPL|ANIM|VEHI|CROWD|SIRN|ALRM|HUMAN|BIRD|DOG|CAT|CAR|GUN|FOOD|FART|LAUG)/i;

const THEME_ANTI_SLOP_REGEX: Record<GameCode, RegExp> = {
  witcher3:
    /\b(fairy|sparkle|twinkle|level\s?up|magic\s+harp|pixie|cartoon|boing|8[- ]?bit|16[- ]?bit|chiptune|arcade|laser|sci[- ]?fi|cyber|robot|synthwave|dubstep|techno|retro\s+game|power\s?up|coin\s+collect|video\s+game\s+jingle|glitter)\b/i,
  cyberpunk:
    /\b(8[- ]?bit|16[- ]?bit|chiptune|nes|snes|gameboy|arcade|retro\s+game|pixel|atari|cartoon|boing|medieval|harp|lute|banjo|acoustic\s+guitar|violin|flute|horse|farm|bird|forest|fairy|magic\s+wand|sparkle|square\s+wave)\b/i,
  gta6:
    /\b(8[- ]?bit|16[- ]?bit|chiptune|arcade|cartoon|boing|medieval|harp|lute|cathedral|dungeon|horror|monster|dragon|laser\s+gun|alien|fairy|magic\s+wand|violin|cello|viola|orchestra(?:l)?|flamenco|pinball|dial[\s-]*up|modem|game\s+over|power[\s-]*up|dissonant|sting|clap)\b/i,
  rdr2:
    /\b(8[- ]?bit|16[- ]?bit|chiptune|arcade|cartoon|boing|sci[- ]?fi|cyber|laser|futuristic|robot|synthwave|dubstep|techno|hologram|spacecraft|fairy|sparkle)\b/i,
  eldenring:
    /\b(8[- ]?bit|16[- ]?bit|chiptune|arcade|cartoon|boing|sci[- ]?fi|cyber|laser|smartphone|whatsapp|iphone|disco|funk|synthwave|fairy|sparkle|twinkle|level\s?up|apple|magic\s+mouse|computer\s+mouse|microwave|pendulum|wheelbarrow|washing\s+machine|printer|keyboard|toaster|vacuum|kitchen|office|plastic|battery)\b/i,
  ds2:
    /\b(8[- ]?bit|16[- ]?bit|chiptune|arcade|cartoon|boing|medieval|harp|lute|banjo|cowboy|fairy|sparkle|party|crowd|comedy|electronic\s+drums?|macbook|trackpad|flamenco|walkie[\s-]*talkie|dial\s+tone|light\s+switch|robot|star\s+wars|power[\s-]*up|starry|dreamcatcher|butterfly|chimes\s+"?dream|lasolisa|violin|cello)\b/i,
  paper:
    /\b(8[- ]?bit|16[- ]?bit|chiptune|arcade|cartoon|boing|sci[- ]?fi|laser|explosion|dubstep|heavy\s+metal|distorted|horror|monster|fairy|sparkle)\b/i,
};

export interface AntiSlopEvaluation {
  blocked: boolean;
  matchedRule: string | null;
  matchedTerm: string | null;
}

/**
 * Normalizes underscores, plus signs, and dots into spaces so tokens like
 * "19_8Bit_Buildup", "intro_flamenco.wav", and "Clap+FilterRetro" cannot bypass \b boundaries.
 */
export function normalizeAntiSlopText(input: string): string {
  return input.replace(/[_+.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function evaluateAntiSlop(
  title: string,
  description: string,
  gameCode: GameCode,
  ucsCategories?: string[]
): AntiSlopEvaluation {
  const normalized = normalizeAntiSlopText(`${title} ${description}`);

  const globalMatch = normalized.match(BANNED_TITLE_OR_DESC_REGEX);
  if (globalMatch) {
    return {
      blocked: true,
      matchedRule: 'BANNED_TITLE_OR_DESC',
      matchedTerm: globalMatch[0],
    };
  }

  if (ucsCategories && ucsCategories.length > 0) {
    const ucsHit = ucsCategories.find((cat) => BANNED_UCS_CATEGORY_REGEX.test(cat));
    if (ucsHit) {
      return {
        blocked: true,
        matchedRule: 'BANNED_UCS_CATEGORY',
        matchedTerm: ucsHit,
      };
    }
  }

  const themeAntiSlop = THEME_ANTI_SLOP_REGEX[gameCode];
  if (themeAntiSlop) {
    const themeMatch = normalized.match(themeAntiSlop);
    if (themeMatch) {
      return {
        blocked: true,
        matchedRule: `THEME_ANTI_SLOP[${gameCode}]`,
        matchedTerm: themeMatch[0],
      };
    }
  }

  return { blocked: false, matchedRule: null, matchedTerm: null };
}

const THEME_TIMBRE_KEYWORDS: Record<GameCode, string[]> = {
  witcher3: [
    'celtic',
    'harp',
    'lute',
    'acoustic',
    'wood',
    'wooden',
    'parchment',
    'paper',
    'page',
    'book',
    'leather',
    'quill',
    'string',
    'pluck',
    'cello',
    'medieval',
    'folk',
    'warm',
    'natural',
    'organic',
    'resonance',
    'decay',
    'knock',
    'thud',
  ],
  cyberpunk: [
    'cyber',
    'synth',
    'analog',
    'digital',
    'hud',
    'interface',
    'ui',
    'sci-fi',
    'scifi',
    'futuristic',
    'electronic',
    'relay',
    'pulse',
    'glitch',
    'sub',
    'dark',
    'neon',
    'holo',
    'clean',
    'minimal',
    'tech',
    'ping',
  ],
  gta6: [
    'modern',
    'smartphone',
    'glass',
    'ui',
    'interface',
    'rhodes',
    'electric piano',
    'synthwave',
    'warm',
    'sleek',
    'minimal',
    'clean',
    'chime',
    'click',
    'tap',
    'whoosh',
    'pop',
  ],
  rdr2: [
    'wood',
    'wooden',
    'brass',
    'metal',
    'latch',
    'paper',
    'page',
    'book',
    'leather',
    'acoustic',
    'guitar',
    'western',
    'vintage',
    'analog',
    'pen',
    'ink',
    'warm',
    'tactile',
    'dry',
  ],
  eldenring: [
    'stone',
    'bronze',
    'brass',
    'iron',
    'temple',
    'bell',
    'gong',
    'cello',
    'orchestral',
    'dark',
    'cathedral',
    'resonant',
    'ancient',
    'chime',
    'deep',
    'low',
    'ritual',
  ],
  ds2: [
    'sonar',
    'radar',
    'ping',
    'blip',
    'electronic',
    'minimal',
    'clean',
    'sine',
    'ambient',
    'digital',
    'relay',
    'scanner',
    'telemetry',
    'sci-fi',
    'soft',
    'pulse',
  ],
  paper: [
    'paper',
    'page',
    'book',
    'pencil',
    'pen',
    'desk',
    'wood',
    'tap',
    'rustle',
    'fold',
    'piano',
    'marimba',
    'soft',
    'dry',
    'minimal',
    'tactile',
    'notebook',
    'acoustic',
  ],
};

const THEME_UI_SEARCH_QUERIES: Record<GameCode, string[]> = {
  cyberpunk: ['modern ui click clean', 'futuristic interface tap', 'minimal digital select'],
  gta6: ['smartphone ui tap', 'modern interface click clean', 'minimal glass ui select'],
  rdr2: ['wood click tactile', 'paper page turn short', 'brass click minimal'],
  witcher3: ['wooden button click', 'parchment rustle short', 'subtle harp pluck'],
  eldenring: ['stone click low', 'subtle brass chime short', 'menu select dark'],
  ds2: ['minimal digital blip', 'sonar ping soft', 'clean electronic ui tap'],
  paper: ['paper tap dry', 'pencil tap desk', 'book page flip short'],
};

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Araştırma kullanıcı tarafından iptal edildi.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface FreesoundParsedHit {
  id: string;
  title: string;
  author: string;
  pageUrl: string;
  previewLqUrl: string;
  previewHqUrl: string;
  licenseInfo: string;
  description: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isLicenseVerifiedText(licenseInfo: string): boolean {
  return /creative commons|cc0|cc-by|attribution|public domain|pdm|royalty[- ]?free/i.test(
    licenseInfo
  );
}

/**
 * Parses real Freesound public search HTML into structured downloadable CC audio candidates.
 * Requires ZERO API keys. Never fabricates URLs or metadata.
 */
export function parseFreesoundSearchHtml(html: string): FreesoundParsedHit[] {
  const hits: FreesoundParsedHit[] = [];
  const seenIds = new Set<string>();

  const mp3Regex = /data-mp3="(https:\/\/cdn\.freesound\.org\/previews\/[^"]+-lq\.mp3)"/g;
  const mp3Matches: Array<{ url: string; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = mp3Regex.exec(html)) !== null) {
    mp3Matches.push({ url: m[1], index: m.index });
  }

  for (let i = 0; i < mp3Matches.length; i++) {
    const startIdx = mp3Matches[i].index;
    const nextIdx = i + 1 < mp3Matches.length ? mp3Matches[i + 1].index : startIdx + 14000;
    const block = html.slice(startIdx, Math.min(nextIdx, startIdx + 14000));

    const previewLqUrl = mp3Matches[i].url;
    const linkMatch = block.match(/href="(\/people\/([^/"]+)\/sounds\/(\d+)\/)"/);
    if (!linkMatch) continue;

    const relPath = linkMatch[1];
    const author = decodeHtmlEntities(linkMatch[2]);
    const id = linkMatch[3];
    if (seenIds.has(id)) continue;

    const escapedRelPath = relPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const titleMatch =
      block.match(new RegExp(`href="${escapedRelPath}"[^>]*>([^<]+)<`)) ||
      block.match(new RegExp(`href="${escapedRelPath}"[^>]*title="([^"]+)"`)) ||
      block.match(/data-title="([^"]+)"/) ||
      block.match(/class="bw-link--black"[^>]*>([^<]+)</);

    const title = titleMatch ? decodeHtmlEntities(titleMatch[1]) : `Freesound #${id}`;
    const licenseMatch = block.match(/title="License:\s*([^"]+)"/i);
    const licenseInfo = licenseMatch
      ? decodeHtmlEntities(licenseMatch[1])
      : 'Hak durumu doğrulanamadı';
    const descMatch = block.match(/class="bw-player__description"[^>]*title="([^"]+)"/);
    const description = descMatch ? decodeHtmlEntities(descMatch[1]) : '';

    const combinedText = normalizeAntiSlopText(`${title} ${description}`);
    if (BANNED_TITLE_OR_DESC_REGEX.test(combinedText)) {
      continue;
    }

    seenIds.add(id);
    hits.push({
      id,
      title,
      author,
      pageUrl: `https://freesound.org${relPath}`,
      previewLqUrl,
      previewHqUrl: previewLqUrl.replace(/-lq\.mp3$/, '-hq.mp3'),
      licenseInfo,
      description,
    });
  }

  return hits;
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Response> {
  const check = validateExternalAudioUrl(url);
  if (!check.valid) {
    throw new Error(check.reason || 'Engellenen veya desteklenmeyen URL.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'FlowAISoundCurator/3.0 (Zero-API Audio Research)',
        Accept: '*/*',
      },
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function downloadAndAnalyzeCandidate(
  hit: FreesoundParsedHit,
  candidateId: string,
  gameCode: GameCode,
  categoryHint: SoundCategory | 'auto',
  candidatesDir: string,
  seenHashes: Set<string>,
  signal?: AbortSignal
): Promise<CandidateAudio> {
  let downloadUrl = hit.previewHqUrl;
  let response = await fetchWithTimeout(downloadUrl, 15000, signal);
  if (!response.ok) {
    downloadUrl = hit.previewLqUrl;
    response = await fetchWithTimeout(downloadUrl, 15000, signal);
  }
  if (!response.ok) {
    throw new Error(`Ses dosyası indirilemedi (HTTP ${response.status}).`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const binCheck = verifyBinaryAudioBuffer(
    buffer,
    response.headers.get('content-type') || undefined
  );
  if (!binCheck.valid) {
    throw new Error(binCheck.reason || 'İndirilen dosya geçerli ses ikilisi değil.');
  }
  if (seenHashes.has(binCheck.sha256)) {
    throw new Error('Aynı SHA-256 içeriğine sahip yinelenen ses atlandı.');
  }

  const storedFilename = sanitizeFilename(`${candidateId}_${hit.title}.mp3`);
  const storedPath = path.join(candidatesDir, storedFilename);
  await fs.mkdir(candidatesDir, { recursive: true });
  await fs.writeFile(storedPath, buffer);

  try {
    const probe = await probeAudioFile(storedPath);
    const pcm = await decodeToFloat32Pcm(storedPath, probe.sampleRateHz, probe.channels, signal);
    const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));

    if (dsp.isSilent || dsp.hasNaN) {
      await fs.unlink(storedPath).catch(() => {});
      throw new Error('İndirilen ses tamamen sessiz veya bozuk PCM içeriyor.');
    }

    seenHashes.add(binCheck.sha256);
    const segments = computeOverlappingWindows(dsp.durationSec, 12, 2, 3);
    const licenseVerified = isLicenseVerifiedText(hit.licenseInfo);
    const originType: SourceOriginType = licenseVerified
      ? 'licensed_alternative'
      : 'uncertain_rights';

    return {
      id: candidateId,
      gameCode,
      targetCategoryHint: categoryHint,
      targetEventHint: categoryHint === 'auto' ? 'ui_click' : categoryHint,
      originType,
      sourceClass: inferSourceAuthenticityClass(originType, undefined, 'Freesound', {
        antiSlopBlocked: false,
        referenceMatched: false,
      }),
      sha256: binCheck.sha256,
      magicFormat: binCheck.detectedFormat,
      sourceFormat: formatSourceAudioFormat(probe, /\/previews\//i.test(downloadUrl)),
      isPreview: /\/previews\//i.test(downloadUrl),
      sourceName: 'Freesound',
      sourceTitle: hit.title,
      sourceAuthor: hit.author,
      sourceUrl: hit.pageUrl,
      audioDownloadUrl: downloadUrl,
      licenseInfo: hit.licenseInfo,
      licenseVerified,
      originalFilename: `${hit.id}.mp3`,
      storedFilename,
      mimeType: 'audio/mpeg',
      fileSizeBytes: buffer.byteLength,
      dsp,
      segments,
      status: 'collected',
      createdAt: new Date().toISOString(),
    };
  } catch (err) {
    await fs.unlink(storedPath).catch(() => {});
    throw err;
  }
}

export interface ResearchProgressCallback {
  (phase: string, detail: string, completed: number, total: number): void;
}

export interface ResearchRunResult {
  candidates: CandidateAudio[];
  unreachableSources: UnreachableSourceRecord[];
}

/**
 * Zero-API Freesound CC licensed-alternative fetcher.
 * Strict Source Quality Gate: only runs when user selects `licensed` or `both`,
 * verifies real binary magic bytes + SHA-256 + FFprobe PCM, and tags as Class D (never Class A).
 */
export async function runAutonomousAudioResearch(
  gameCode: GameCode,
  sourcePreference: SourcePreference,
  candidatesDir: string,
  options: {
    maxPerCategory?: number;
    existingIds?: string[];
    existingUrls?: Set<string>;
    existingHashes?: Set<string>;
    signal?: AbortSignal;
    onProgress?: ResearchProgressCallback;
  } = {}
): Promise<ResearchRunResult> {
  const theme = GAME_THEME_MAP[gameCode];
  const maxPerCategory = options.maxPerCategory ?? 5;
  const { signal, onProgress } = options;

  const candidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  const seenSoundIds = new Set<string>();
  const usedIds = [...(options.existingIds ?? [])];
  const existingUrls = options.existingUrls ?? new Set<string>();
  const seenHashes = new Set<string>(options.existingHashes ?? []);

  // Strict Source Quality Gate: if user requested ONLY original sources, do NOT flood with Freesound!
  if (sourcePreference === 'original') {
    return { candidates, unreachableSources };
  }

  const totalSteps = 3 + maxPerCategory * 3;
  let completedSteps = 0;

  const categoryPlans: Array<{
    category: SoundCategory | 'auto';
    labelTr: string;
    queries: string[];
    durationFilter: string;
    maxHits: number;
  }> = [
    {
      category: 'auto',
      labelTr: 'Lisanslı Alternatif Adaylar Taranıyor (Mikro UI / Menü)',
      queries: THEME_UI_SEARCH_QUERIES[gameCode] ?? ['minimal ui click'],
      durationFilter: 'duration:[0.04 TO 1.6]',
      maxHits: Math.min(4, maxPerCategory),
    },
    {
      category: 'start',
      labelTr: 'Lisanslı Alternatif Adaylar Taranıyor (Start / Aktivasyon)',
      queries: theme.startSearchQueries,
      durationFilter: 'duration:[0.25 TO 8]',
      maxHits: maxPerCategory,
    },
    {
      category: 'end',
      labelTr: 'Lisanslı Alternatif Adaylar Taranıyor (Complete / Çözülme)',
      queries: theme.endSearchQueries,
      durationFilter: 'duration:[0.8 TO 14]',
      maxHits: maxPerCategory,
    },
  ];

  let freesoundRequestIndex = 0;

  for (const plan of categoryPlans) {
    if (signal?.aborted) {
      throw new Error('Araştırma kullanıcı tarafından iptal edildi.');
    }

    const collectedHits: FreesoundParsedHit[] = [];
    const authorCounts = new Map<string, number>();

    onProgress?.(
      plan.labelTr,
      `${theme.name} için anahtarsız CC0/CC-BY referans eşleşmeli adaylar aranıyor...`,
      ++completedSteps,
      totalSteps
    );

    for (const query of plan.queries) {
      if (collectedHits.length >= plan.maxHits + 3) break;
      if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');

      // Polite spacing between Freesound search pages to avoid HTTP 429 rate limiting
      if (freesoundRequestIndex > 0) {
        await sleepWithAbort(950, signal);
      }
      freesoundRequestIndex++;

      const searchUrl = `https://freesound.org/search/?q=${encodeURIComponent(
        query
      )}&f=${encodeURIComponent(plan.durationFilter)}&s=score+desc`;

      try {
        let res = await fetchWithTimeout(searchUrl, 12000, signal);
        // Backoff retry on temporary HTTP 429 / 503
        for (const backoffMs of [2200, 4500]) {
          if (res.status !== 429 && res.status !== 503) break;
          await sleepWithAbort(backoffMs, signal);
          res = await fetchWithTimeout(searchUrl, 12000, signal);
        }
        if (!res.ok) {
          unreachableSources.push({
            id: crypto.randomUUID(),
            gameCode,
            sourceName: `Freesound Arama (${query})`,
            url: searchUrl,
            originType: 'licensed_alternative',
            accessType: 'AUDIO_PREVIEW',
            reason: `Arama isteği HTTP ${res.status} döndürdü.`,
            rightsNote: 'Erişilemeyen arama sayfası atlandı.',
            checkedAt: new Date().toISOString(),
          });
          continue;
        }
        const html = await res.text();
        const parsedHits = parseFreesoundSearchHtml(html);
        for (const hit of parsedHits) {
          if (evaluateAntiSlop(hit.title, hit.description, gameCode).blocked) {
            continue;
          }
          const authorKey = hit.author.toLowerCase();
          if (
            !seenSoundIds.has(hit.id) &&
            !existingUrls.has(hit.pageUrl) &&
            (authorCounts.get(authorKey) ?? 0) < 2
          ) {
            seenSoundIds.add(hit.id);
            authorCounts.set(authorKey, (authorCounts.get(authorKey) ?? 0) + 1);
            collectedHits.push(hit);
          }
        }
      } catch (err) {
        if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');
        unreachableSources.push({
          id: crypto.randomUUID(),
          gameCode,
          sourceName: `Freesound Arama (${query})`,
          url: searchUrl,
          originType: 'licensed_alternative',
          accessType: 'AUDIO_PREVIEW',
          reason: err instanceof Error ? err.message : 'Bağlantı zaman aşımı.',
          rightsNote: 'Erişilemeyen kaynak işlenmedi.',
          checkedAt: new Date().toISOString(),
        });
      }
    }

    let downloadedCount = 0;
    for (const hit of collectedHits) {
      if (downloadedCount >= plan.maxHits) break;
      if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');

      onProgress?.(
        'Gerçek Ses İkilileri İndiriliyor ve Doğrulanıyor',
        `${hit.title} (${hit.author}) indiriliyor (Magic Bytes + SHA-256 + FFprobe)...`,
        Math.min(totalSteps, ++completedSteps),
        totalSteps
      );

      const candidateId = allocateNextCandidateId(gameCode, usedIds);
      try {
        const candidate = await downloadAndAnalyzeCandidate(
          hit,
          candidateId,
          gameCode,
          plan.category,
          candidatesDir,
          seenHashes,
          signal
        );
        usedIds.push(candidateId);
        candidates.push(candidate);
        downloadedCount++;
      } catch (err) {
        if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');
        unreachableSources.push({
          id: crypto.randomUUID(),
          gameCode,
          sourceName: `Freesound — ${hit.title}`,
          url: hit.pageUrl,
          originType: 'licensed_alternative',
          accessType: 'AUDIO_PREVIEW',
          reason: err instanceof Error ? err.message : 'Ses indirilemedi veya doğrulanamadı.',
          rightsNote: hit.licenseInfo,
          checkedAt: new Date().toISOString(),
        });
      }
    }
  }

  return { candidates, unreachableSources };
}

/**
 * Downloads and verifies external audio URLs or Playground-researched JSON source items.
 * Strictly checks allowlist, magic bytes, SHA-256 deduplication, and FFprobe PCM integrity.
 */
export async function ingestExternalSourcesFromList(
  gameCode: GameCode,
  items: ExternalSourceImportItem[],
  candidatesDir: string,
  options: {
    existingIds?: string[];
    existingHashes?: Set<string>;
    signal?: AbortSignal;
    onProgress?: ResearchProgressCallback;
  } = {}
): Promise<ResearchRunResult> {
  const candidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  const usedIds = [...(options.existingIds ?? [])];
  const seenHashes = new Set<string>(options.existingHashes ?? []);
  const { signal, onProgress } = options;

  await fs.mkdir(candidatesDir, { recursive: true });

  for (let i = 0; i < items.length; i++) {
    if (signal?.aborted) throw new Error('URL içe aktarma iptal edildi.');
    const item = items[i];
    const targetUrl = (item.audioUrl || item.url || '').trim();
    const displayTitle = (item.title || targetUrl || `Harici Kaynak #${i + 1}`).trim();

    onProgress?.(
      'Harici URL Kaynakları İndiriliyor',
      `${displayTitle} doğrulanıyor (${i + 1}/${items.length})...`,
      i + 1,
      items.length
    );

    const check = validateExternalAudioUrl(targetUrl);
    if (!check.valid) {
      unreachableSources.push({
        id: crypto.randomUUID(),
        gameCode,
        sourceName: item.sourceName || displayTitle,
        url: targetUrl || '(boş)',
        originType: item.originType || 'uncertain_rights',
        accessType: 'ACCESS_RESTRICTED',
        reason: check.reason || 'URL izin verilen ses alan adları listesinde değil.',
        rightsNote: item.licenseInfo || 'Hak durumu doğrulanmadı',
        checkedAt: new Date().toISOString(),
      });
      continue;
    }

    try {
      let resolvedAudioUrl = targetUrl;
      let resolvedTitle = item.title?.trim() || '';
      const resolvedAuthor = item.author?.trim() || 'Harici Kaynak';
      let resolvedLicense = item.licenseInfo?.trim() || '';
      const pageUrl = item.url?.trim() || targetUrl;

      if (/^https:\/\/(www\.)?freesound\.org\/people\/[^/]+\/sounds\/\d+\/?/i.test(targetUrl)) {
        const pageRes = await fetchWithTimeout(targetUrl, 12000, signal);
        if (!pageRes.ok) {
          throw new Error(`Freesound sayfasına erişilemedi (HTTP ${pageRes.status}).`);
        }
        const html = await pageRes.text();
        const mp3Match =
          html.match(/data-mp3="(https:\/\/cdn\.freesound\.org\/previews\/[^"]+-hq\.mp3)"/) ||
          html.match(/data-mp3="(https:\/\/cdn\.freesound\.org\/previews\/[^"]+-lq\.mp3)"/) ||
          html.match(/(https:\/\/cdn\.freesound\.org\/previews\/[^"'\s]+-(?:hq|lq)\.mp3)/);
        if (!mp3Match) {
          throw new Error('Freesound sayfasında doğrudan indirilebilir önizleme sesi bulunamadı.');
        }
        resolvedAudioUrl = mp3Match[1].replace(/-lq\.mp3$/, '-hq.mp3');
        if (!resolvedTitle) {
          const tMatch = html.match(/<title>([^<]+)<\/title>/i);
          resolvedTitle = tMatch
            ? decodeHtmlEntities(tMatch[1].replace(/\s+by\s+.*$/i, ''))
            : 'Freesound Sesi';
        }
        if (!resolvedLicense) {
          const lMatch = html.match(/title="License:\s*([^"]+)"/i);
          resolvedLicense = lMatch ? decodeHtmlEntities(lMatch[1]) : 'Hak durumu belirsiz';
        }
      }

      const audioRes = await fetchWithTimeout(resolvedAudioUrl, 18000, signal);
      if (!audioRes.ok) {
        throw new Error(`Ses dosyası indirilemedi (HTTP ${audioRes.status}).`);
      }

      const contentType = audioRes.headers.get('content-type') || '';
      const buffer = Buffer.from(await audioRes.arrayBuffer());
      if (buffer.byteLength > 40 * 1024 * 1024) {
        throw new Error('Dosya boyutu 40 MB sınırını aşıyor.');
      }

      const binCheck = verifyBinaryAudioBuffer(buffer, contentType);
      if (!binCheck.valid) {
        throw new Error(binCheck.reason || 'İndirilen yanıt geçerli bir ses dosyası değil.');
      }
      if (seenHashes.has(binCheck.sha256)) {
        throw new Error('Aynı SHA-256 içeriğine sahip yinelenen ses atlandı.');
      }

      const candidateId = allocateNextCandidateId(gameCode, usedIds);
      const urlPathName = new URL(resolvedAudioUrl).pathname;
      const extMatch = path.extname(urlPathName).toLowerCase();
      const safeExt = ['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.opus'].includes(extMatch)
        ? extMatch
        : `.${binCheck.detectedFormat}`;

      const baseTitle = resolvedTitle || path.parse(urlPathName).name || candidateId;
      const storedFilename = sanitizeFilename(`${candidateId}_${baseTitle}${safeExt}`);
      const storedPath = path.join(candidatesDir, storedFilename);
      await fs.writeFile(storedPath, buffer);

      try {
        const probe = await probeAudioFile(storedPath);
        const pcm = await decodeToFloat32Pcm(storedPath, probe.sampleRateHz, probe.channels, signal);
        const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));
        if (dsp.isSilent || dsp.hasNaN) {
          throw new Error('İndirilen ses tamamen sessiz veya bozuk PCM içeriyor.');
        }

        const licenseInfo = resolvedLicense || 'Hak durumu doğrulanmadı';
        const licenseVerified = isLicenseVerifiedText(licenseInfo);
        const originType: SourceOriginType =
          item.originType && item.originType !== 'licensed_alternative'
            ? item.originType
            : licenseVerified
            ? 'licensed_alternative'
            : 'uncertain_rights';
        const sourceClass = inferSourceAuthenticityClass(
          originType,
          item.sourceClass,
          item.sourceName
        );

        seenHashes.add(binCheck.sha256);
        usedIds.push(candidateId);
        candidates.push({
          id: candidateId,
          gameCode,
          targetCategoryHint:
            item.categoryHint === 'start' || item.categoryHint === 'end'
              ? item.categoryHint
              : 'auto',
          targetEventHint: item.eventHint ?? 'auto',
          originType,
          sourceClass,
          isReference: Boolean(item.isReference),
          sha256: binCheck.sha256,
          magicFormat: binCheck.detectedFormat,
          sourceFormat: formatSourceAudioFormat(
            probe,
            /\/previews\/|static\.zhincore\.eu\/cp\/sfx\//i.test(resolvedAudioUrl)
          ),
          isPreview: /\/previews\/|static\.zhincore\.eu\/cp\/sfx\//i.test(resolvedAudioUrl),
          sourceName: item.sourceName || new URL(pageUrl).hostname,
          sourceTitle: baseTitle,
          sourceAuthor: resolvedAuthor,
          sourceUrl: pageUrl,
          audioDownloadUrl: resolvedAudioUrl,
          licenseInfo,
          licenseVerified,
          originalFilename: path.basename(urlPathName) || `${candidateId}${safeExt}`,
          storedFilename,
          mimeType: contentType.split(';')[0] || `audio/${safeExt.slice(1)}`,
          fileSizeBytes: buffer.byteLength,
          dsp,
          segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 3),
          status: 'collected',
          createdAt: new Date().toISOString(),
        });
      } catch (decodeErr) {
        await fs.unlink(storedPath).catch(() => {});
        throw decodeErr;
      }
    } catch (err) {
      if (signal?.aborted) throw new Error('URL içe aktarma iptal edildi.');
      unreachableSources.push({
        id: crypto.randomUUID(),
        gameCode,
        sourceName: item.sourceName || displayTitle,
        url: targetUrl,
        originType: item.originType || 'uncertain_rights',
        accessType: 'UNAVAILABLE',
        reason: err instanceof Error ? err.message : 'Ses indirilemedi veya bozuk.',
        rightsNote: item.licenseInfo || 'Hak durumu doğrulanmadı',
        checkedAt: new Date().toISOString(),
      });
    }
  }

  return { candidates, unreachableSources };
}

export interface DiscoveryHit {
  id: string;
  sourceName: string;
  title: string;
  author: string;
  pageUrl: string;
  downloadUrl: string;
  fallbackDownloadUrl?: string;
  licenseInfo: string;
  description: string;
  durationHintSec?: number;
  ucsCategories?: string[];
}

export interface EventDurationSearchWindow {
  minSec: number;
  maxSec: number;
  idealSec: number;
  dspMinAcceptedSec: number;
  freesoundFilter: string;
}

export interface MissingEventSearchPlan {
  eventId: SoundEventId;
  gameCode: GameCode;
  freesoundQueries: string[];
  bigSoundBankQueries: string[];
  wikimediaQueries: string[];
  roleKeywords: string[];
  durationWindow: EventDurationSearchWindow;
}

function parseDurationStringToSec(raw: string): number | undefined {
  const parts = raw
    .trim()
    .split(':')
    .map((p) => Number.parseFloat(p));
  if (parts.some((n) => !Number.isFinite(n))) return undefined;
  if (parts.length === 2) {
    return Number((parts[0] * 60 + parts[1]).toFixed(2));
  }
  if (parts.length === 3) {
    return Number((parts[0] * 3600 + parts[1] * 60 + parts[2]).toFixed(2));
  }
  return undefined;
}

/**
 * Parses BigSoundBank (CC0) HTML search pages into structured DiscoveryHit items.
 * Rejects banned UCS categories (e.g. TOONBoing) and off-identity slop.
 * Enforces strict bigsoundbank.com origin on all resolved links.
 */
export function parseBigSoundBankSearchHtml(html: string): DiscoveryHit[] {
  const hits: DiscoveryHit[] = [];
  const seenIds = new Set<string>();

  const blockRegex = /<div\s+class=['"]resultat_\d+['"][^>]*>/gi;
  const blockStarts: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(html)) !== null) {
    blockStarts.push(match.index);
  }

  for (let i = 0; i < blockStarts.length; i++) {
    const start = blockStarts[i];
    const end = i + 1 < blockStarts.length ? blockStarts[i + 1] : Math.min(html.length, start + 6000);
    const block = html.slice(start, Math.min(end, start + 6000));

    const headingMatch = block.match(
      /<h2[^>]*>\s*<a[^>]+href=['"]([^'"]+)['"][^>]*>([^<]+)<\/a>/i
    );
    const mp3Match =
      block.match(/<source[^>]+src=['"]([^'"]+\.mp3)['"]/i) ||
      block.match(/(\/UPLOAD\/mp3\/[^'"\s]+\.mp3)/i);

    if (!headingMatch || !mp3Match) continue;

    let pageUrl: string;
    let downloadUrl: string;
    try {
      const resolvedPage = new URL(headingMatch[1], 'https://bigsoundbank.com');
      const resolvedDownload = new URL(mp3Match[1], 'https://bigsoundbank.com');
      if (
        (resolvedPage.hostname !== 'bigsoundbank.com' &&
          resolvedPage.hostname !== 'www.bigsoundbank.com') ||
        (resolvedDownload.hostname !== 'bigsoundbank.com' &&
          resolvedDownload.hostname !== 'www.bigsoundbank.com')
      ) {
        continue;
      }
      pageUrl = resolvedPage.toString();
      downloadUrl = resolvedDownload.toString();
    } catch {
      continue;
    }

    const title = decodeHtmlEntities(headingMatch[2]);
    const ucsCategories: string[] = [];
    const catRegex = /CatID=([A-Za-z0-9_-]+)/gi;
    let catMatch: RegExpExecArray | null;
    while ((catMatch = catRegex.exec(block)) !== null) {
      if (!ucsCategories.includes(catMatch[1])) {
        ucsCategories.push(catMatch[1]);
      }
    }

    if (ucsCategories.some((cat) => BANNED_UCS_CATEGORY_REGEX.test(cat))) {
      continue;
    }

    const lengthMatch = block.match(/Length:\s*(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?)/i);
    const durationHintSec = lengthMatch ? parseDurationStringToSec(lengthMatch[1]) : undefined;

    const plainText = decodeHtmlEntities(
      block
        .replace(/<h2[\s\S]*?<\/h2>/i, ' ')
        .replace(/<audio[\s\S]*?<\/audio>/i, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/Length:\s*\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\.?/i, ' ')
    );

    if (BANNED_TITLE_OR_DESC_REGEX.test(normalizeAntiSlopText(`${title} ${plainText}`))) {
      continue;
    }

    const idMatch =
      downloadUrl.match(/\/(\d+)\.mp3$/i) || pageUrl.match(/-s(\d+)\.html$/i);
    const id = idMatch
      ? `bsb_${idMatch[1]}`
      : `bsb_${crypto.createHash('sha1').update(downloadUrl).digest('hex').slice(0, 8)}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    hits.push({
      id,
      sourceName: 'BigSoundBank (CC0)',
      title,
      author: 'BigSoundBank',
      pageUrl,
      downloadUrl,
      licenseInfo: 'Creative Commons 0 (CC0 Public Domain)',
      description: plainText,
      durationHintSec,
      ucsCategories,
    });
  }

  return hits;
}

/**
 * Derives an event-accurate search duration window directly from SOUND_EVENT_MAP
 * so non-micro events avoid KAYNAK_KISA short clips while micro events allow crisp short hits.
 */
export function buildEventDurationSearchWindow(eventId: SoundEventId): EventDurationSearchWindow {
  const spec = SOUND_EVENT_MAP[eventId];
  const isMicro = spec.importance === 'micro';

  const minSec = isMicro
    ? Math.max(spec.hardMinSec, Number((spec.minPreferredSec * 0.6).toFixed(2)))
    : spec.minPreferredSec;

  const maxSec = Number(
    Math.min(
      12,
      Math.max(isMicro ? 2.5 : spec.maxPreferredSec * 2.2, spec.hardMaxSec)
    ).toFixed(2)
  );

  const dspMinAcceptedSec = isMicro
    ? spec.hardMinSec
    : Number(Math.max(spec.hardMinSec * 0.9, minSec * 0.9).toFixed(2));

  return {
    minSec,
    maxSec,
    idealSec: spec.idealSec,
    dspMinAcceptedSec,
    freesoundFilter: `duration:[${minSec} TO ${maxSec}]`,
  };
}

type MissingEventQueryBlueprint = {
  freesoundQueries: string[];
  bigSoundBankQueries?: string[];
  wikimediaQueries?: string[];
  roleKeywords: string[];
};

const THEME_MISSING_EVENT_QUERIES: Record<
  GameCode,
  Partial<Record<SoundEventId, MissingEventQueryBlueprint>>
> = {
  witcher3: {
    start: {
      freesoundQueries: ['celtic harp pluck warm', 'medieval lute chord acoustic', 'acoustic harp phrase'],
      bigSoundBankQueries: ['harp', 'lute'],
      roleKeywords: ['harp', 'celtic', 'lute', 'acoustic', 'pluck', 'chord', 'warm'],
    },
    end: {
      freesoundQueries: ['celtic harp resolution chord', 'medieval lute arpeggio', 'acoustic harp decay'],
      bigSoundBankQueries: ['harp', 'cello'],
      roleKeywords: ['harp', 'lute', 'chord', 'arpeggio', 'resolve', 'decay', 'warm'],
    },
    ui_open: {
      freesoundQueries: ['page turn parchment', 'book page flip dry', 'paper rustle soft'],
      bigSoundBankQueries: ['page', 'paper'],
      roleKeywords: ['page', 'paper', 'parchment', 'book', 'turn', 'flip', 'rustle'],
    },
    ui_close: {
      freesoundQueries: ['book close soft', 'wooden box close', 'leather book shut'],
      bigSoundBankQueries: ['book', 'wood'],
      roleKeywords: ['book', 'close', 'wood', 'box', 'leather', 'shut', 'soft'],
    },
    ui_toggle_on: {
      freesoundQueries: ['wooden click tactile', 'wood switch latch', 'wooden block tap'],
      bigSoundBankQueries: ['wood', 'click'],
      roleKeywords: ['wood', 'wooden', 'click', 'switch', 'latch', 'tap', 'tactile'],
    },
    ui_toggle_off: {
      freesoundQueries: ['wood knock soft', 'wooden tap dull', 'wood latch close'],
      bigSoundBankQueries: ['wood', 'knock'],
      roleKeywords: ['wood', 'wooden', 'knock', 'tap', 'dull', 'latch', 'off'],
    },
    ui_save: {
      freesoundQueries: ['lute pluck single warm', 'quill writing paper', 'celtic harp single note'],
      bigSoundBankQueries: ['paper', 'harp'],
      roleKeywords: ['lute', 'harp', 'pluck', 'quill', 'paper', 'note', 'warm'],
    },
    ui_click: {
      freesoundQueries: ['wood tap dry', 'wooden click short', 'wood block click'],
      bigSoundBankQueries: ['wood', 'tap'],
      roleKeywords: ['wood', 'wooden', 'tap', 'click', 'dry', 'block', 'short'],
    },
    ui_select: {
      freesoundQueries: ['wooden block hit soft', 'wood click resonant', 'wooden button press'],
      bigSoundBankQueries: ['wood', 'knock'],
      roleKeywords: ['wood', 'wooden', 'block', 'click', 'select', 'resonant'],
    },
    ui_tab: {
      freesoundQueries: ['page flip short', 'paper rustle quick', 'parchment slide'],
      bigSoundBankQueries: ['page', 'paper'],
      roleKeywords: ['page', 'paper', 'parchment', 'flip', 'rustle', 'slide'],
    },
    ui_slider: {
      freesoundQueries: ['wood tick short', 'wooden click tiny', 'dry wood tap'],
      bigSoundBankQueries: ['tick', 'wood'],
      roleKeywords: ['wood', 'tick', 'click', 'short', 'dry', 'tap'],
    },
    pause: {
      freesoundQueries: ['wooden hit damped', 'muted acoustic string', 'soft wood knock'],
      bigSoundBankQueries: ['wood', 'knock'],
      roleKeywords: ['wood', 'knock', 'hit', 'muted', 'string', 'damped', 'soft'],
    },
    resume: {
      freesoundQueries: ['celtic harp single pluck', 'lute string pluck warm', 'acoustic string note'],
      bigSoundBankQueries: ['harp', 'string'],
      roleKeywords: ['harp', 'lute', 'pluck', 'string', 'warm', 'acoustic'],
    },
    break_start: {
      freesoundQueries: ['medieval lute chord warm', 'acoustic celtic harp decay', 'warm cello note'],
      bigSoundBankQueries: ['harp', 'cello'],
      roleKeywords: ['lute', 'harp', 'chord', 'acoustic', 'warm', 'cello', 'decay'],
    },
    break_end: {
      freesoundQueries: ['celtic harp arpeggio', 'acoustic harp phrase warm', 'lute melody short'],
      bigSoundBankQueries: ['harp', 'lute'],
      roleKeywords: ['harp', 'arpeggio', 'celtic', 'lute', 'warm', 'acoustic'],
    },
    theme_switch: {
      freesoundQueries: ['celtic harp chord acoustic', 'medieval lute strum', 'acoustic folk harp'],
      bigSoundBankQueries: ['harp', 'cello'],
      roleKeywords: ['celtic', 'harp', 'lute', 'chord', 'strum', 'acoustic', 'medieval'],
    },
    deepfocus_enter: {
      freesoundQueries: ['cello drone warm low', 'acoustic string swell', 'bowed cello soft'],
      bigSoundBankQueries: ['cello', 'drone'],
      roleKeywords: ['cello', 'drone', 'string', 'swell', 'low', 'warm', 'bowed'],
    },
    error: {
      freesoundQueries: ['dull wood thud', 'low wooden knock muted', 'muted lute string thud'],
      bigSoundBankQueries: ['wood', 'thud'],
      roleKeywords: ['wood', 'thud', 'knock', 'dull', 'low', 'muted'],
    },
    notification: {
      freesoundQueries: ['celtic harp single note', 'acoustic lute single note', 'warm harp pluck decay'],
      bigSoundBankQueries: ['harp', 'bell'],
      roleKeywords: ['harp', 'celtic', 'lute', 'note', 'pluck', 'warm', 'decay', 'acoustic'],
    },
  },
  cyberpunk: {
    start: {
      freesoundQueries: ['cyberpunk synth activation', 'futuristic hud boot clean', 'analog synth swell short'],
      bigSoundBankQueries: ['synth', 'electronic'],
      roleKeywords: ['cyberpunk', 'synth', 'hud', 'futuristic', 'analog', 'boot', 'clean'],
    },
    end: {
      freesoundQueries: ['analog synth chord resolve', 'dark synth pad decay', 'futuristic mission complete'],
      bigSoundBankQueries: ['synth', 'chord'],
      roleKeywords: ['synth', 'analog', 'chord', 'pad', 'resolve', 'decay', 'futuristic'],
    },
    ui_open: {
      freesoundQueries: ['futuristic ui open', 'sci fi interface slide', 'hologram menu open'],
      bigSoundBankQueries: ['electronic', 'whoosh'],
      roleKeywords: ['ui', 'open', 'interface', 'sci-fi', 'slide', 'hud', 'futuristic'],
    },
    ui_close: {
      freesoundQueries: ['futuristic ui close', 'interface menu close', 'sci fi panel shut'],
      bigSoundBankQueries: ['electronic', 'switch'],
      roleKeywords: ['ui', 'close', 'interface', 'panel', 'shut', 'sci-fi'],
    },
    ui_toggle_on: {
      freesoundQueries: ['electronic relay click', 'digital switch on clean', 'futuristic toggle on'],
      bigSoundBankQueries: ['switch', 'click'],
      roleKeywords: ['relay', 'switch', 'electronic', 'digital', 'toggle', 'click', 'clean'],
    },
    ui_toggle_off: {
      freesoundQueries: ['electronic switch off', 'digital toggle down', 'relay click off'],
      bigSoundBankQueries: ['switch', 'click'],
      roleKeywords: ['switch', 'toggle', 'relay', 'digital', 'electronic', 'off'],
    },
    ui_slider: {
      freesoundQueries: ['digital tick minimal', 'dial click electronic', 'clean ui tick'],
      bigSoundBankQueries: ['tick', 'click'],
      roleKeywords: ['digital', 'tick', 'dial', 'click', 'minimal', 'ui'],
    },
    ui_save: {
      freesoundQueries: ['futuristic confirm chime', 'clean synth confirm', 'hud data saved tone'],
      bigSoundBankQueries: ['electronic', 'chime'],
      roleKeywords: ['confirm', 'synth', 'chime', 'hud', 'clean', 'futuristic', 'data'],
    },
    pause: {
      freesoundQueries: ['analog synth power down', 'dark synth drop clean', 'hud suspend tone'],
      bigSoundBankQueries: ['electronic', 'synth'],
      roleKeywords: ['power down', 'synth', 'drop', 'hud', 'suspend', 'analog', 'dark'],
    },
    resume: {
      freesoundQueries: ['analog synth power up', 'clean synth rise short', 'hud resume tone'],
      bigSoundBankQueries: ['electronic', 'synth'],
      roleKeywords: ['power up', 'synth', 'rise', 'hud', 'resume', 'analog'],
    },
    break_start: {
      freesoundQueries: ['warm analog synth pad', 'cyberpunk ambient chord', 'soft synth decay'],
      bigSoundBankQueries: ['synth', 'ambient'],
      roleKeywords: ['analog', 'pad', 'synth', 'chord', 'ambient', 'warm', 'decay'],
    },
    break_end: {
      freesoundQueries: ['clean electronic chime', 'futuristic synth pluck', 'hud gentle alert'],
      bigSoundBankQueries: ['chime', 'electronic'],
      roleKeywords: ['electronic', 'chime', 'synth', 'pluck', 'hud', 'clean'],
    },
    theme_switch: {
      freesoundQueries: ['cyberpunk synth chord', 'analog dark synth swell', 'futuristic interface boot'],
      bigSoundBankQueries: ['synth', 'electronic'],
      roleKeywords: ['cyberpunk', 'synth', 'chord', 'analog', 'dark', 'swell', 'futuristic'],
    },
    deepfocus_enter: {
      freesoundQueries: ['sub bass drone dark', 'analog dark synth pad', 'deep synth low swell'],
      bigSoundBankQueries: ['drone', 'bass'],
      roleKeywords: ['sub', 'drone', 'dark', 'synth', 'bass', 'deep', 'pad'],
    },
    error: {
      freesoundQueries: ['clean access denied tone', 'low electronic error', 'hud invalid beep subtle'],
      bigSoundBankQueries: ['beep', 'error'],
      roleKeywords: ['error', 'denied', 'low', 'electronic', 'hud', 'invalid'],
    },
    notification: {
      freesoundQueries: ['sci fi ping clean', 'futuristic digital ping', 'minimal hud notification'],
      bigSoundBankQueries: ['ping', 'electronic'],
      roleKeywords: ['ping', 'sci-fi', 'digital', 'hud', 'notification', 'clean', 'minimal'],
    },
  },
  gta6: {
    ui_open: {
      freesoundQueries: ['modern ui whoosh soft', 'smartphone interface open', 'sleek glass slide'],
      bigSoundBankQueries: ['whoosh', 'pop'],
      roleKeywords: ['ui', 'whoosh', 'interface', 'modern', 'glass', 'slide', 'open'],
    },
    ui_close: {
      freesoundQueries: ['modern ui back soft', 'interface close sleek', 'glass tap dismiss'],
      bigSoundBankQueries: ['click', 'pop'],
      roleKeywords: ['ui', 'back', 'close', 'interface', 'glass', 'modern'],
    },
    ui_toggle_on: {
      freesoundQueries: ['modern toggle switch', 'smartphone ui toggle', 'clean click on'],
      bigSoundBankQueries: ['switch', 'click'],
      roleKeywords: ['toggle', 'switch', 'ui', 'smartphone', 'modern', 'clean'],
    },
    ui_toggle_off: {
      freesoundQueries: ['soft switch off', 'minimal ui click off', 'modern toggle down'],
      bigSoundBankQueries: ['switch', 'click'],
      roleKeywords: ['switch', 'off', 'soft', 'click', 'toggle', 'minimal'],
    },
    ui_save: {
      freesoundQueries: ['electric piano chord short', 'warm rhodes chime', 'modern synth confirm'],
      bigSoundBankQueries: ['piano', 'chime'],
      roleKeywords: ['electric piano', 'rhodes', 'chime', 'synth', 'warm', 'modern'],
    },
    pause: {
      freesoundQueries: ['warm synth mute', 'soft bass thud clean', 'modern menu pause'],
      bigSoundBankQueries: ['thud', 'synth'],
      roleKeywords: ['synth', 'mute', 'soft', 'thud', 'warm', 'modern'],
    },
    resume: {
      freesoundQueries: ['warm rhodes chord short', 'modern synth pluck', 'electric piano note'],
      bigSoundBankQueries: ['piano', 'synth'],
      roleKeywords: ['rhodes', 'chord', 'synth', 'pluck', 'electric piano', 'warm'],
    },
    theme_switch: {
      freesoundQueries: ['warm synthwave chord', 'electric piano lush chord', 'vice synth pad short'],
      bigSoundBankQueries: ['synth', 'piano'],
      roleKeywords: ['synthwave', 'electric piano', 'rhodes', 'chord', 'warm', 'pad'],
    },
    error: {
      freesoundQueries: ['low muted error tone', 'soft dull thud ui', 'subtle negative tone'],
      bigSoundBankQueries: ['thud', 'beep'],
      roleKeywords: ['low', 'error', 'muted', 'thud', 'soft', 'subtle'],
    },
    notification: {
      freesoundQueries: ['modern glass notification', 'warm glass chime soft', 'sleek smartphone chime'],
      bigSoundBankQueries: ['chime', 'glass'],
      roleKeywords: ['modern', 'notification', 'glass', 'chime', 'warm', 'soft'],
    },
  },
  rdr2: {
    ui_open: {
      freesoundQueries: ['ledger page turn dry', 'paper page flip book', 'leather journal open'],
      bigSoundBankQueries: ['page', 'paper'],
      roleKeywords: ['page', 'paper', 'turn', 'flip', 'book', 'leather', 'journal'],
    },
    ui_close: {
      freesoundQueries: ['hardcover book close', 'wooden drawer close soft', 'leather journal shut'],
      bigSoundBankQueries: ['book', 'wood'],
      roleKeywords: ['book', 'close', 'wood', 'leather', 'shut', 'soft'],
    },
    ui_toggle_on: {
      freesoundQueries: ['brass latch click', 'metal mechanical click', 'vintage brass switch'],
      bigSoundBankQueries: ['metal', 'click'],
      roleKeywords: ['brass', 'click', 'metal', 'latch', 'vintage', 'mechanical'],
    },
    ui_toggle_off: {
      freesoundQueries: ['wooden latch close', 'dry wood click soft', 'brass click low'],
      bigSoundBankQueries: ['wood', 'click'],
      roleKeywords: ['wood', 'latch', 'click', 'brass', 'dry', 'soft'],
    },
    ui_save: {
      freesoundQueries: ['acoustic guitar harmonic', 'fountain pen paper scratch', 'warm guitar single note'],
      bigSoundBankQueries: ['guitar', 'paper'],
      roleKeywords: ['guitar', 'harmonic', 'acoustic', 'pen', 'paper', 'warm'],
    },
    pause: {
      freesoundQueries: ['warm wood knock muted', 'acoustic guitar palm mute', 'soft wooden thud'],
      bigSoundBankQueries: ['wood', 'knock'],
      roleKeywords: ['wood', 'knock', 'guitar', 'mute', 'warm', 'soft'],
    },
    resume: {
      freesoundQueries: ['acoustic guitar single pluck', 'warm folk guitar note', 'clean guitar string'],
      bigSoundBankQueries: ['guitar', 'string'],
      roleKeywords: ['guitar', 'pluck', 'acoustic', 'warm', 'string', 'note'],
    },
    theme_switch: {
      freesoundQueries: ['acoustic guitar warm chord', 'western guitar strum slow', 'folk guitar resonance'],
      bigSoundBankQueries: ['guitar', 'chord'],
      roleKeywords: ['guitar', 'chord', 'acoustic', 'strum', 'warm', 'western'],
    },
    error: {
      freesoundQueries: ['dull wood knock low', 'heavy wooden thud muted', 'leather thud soft'],
      bigSoundBankQueries: ['wood', 'thud'],
      roleKeywords: ['wood', 'thud', 'knock', 'dull', 'low', 'muted'],
    },
    notification: {
      freesoundQueries: ['acoustic guitar single note', 'soft brass bell resonant', 'warm guitar chime'],
      bigSoundBankQueries: ['guitar', 'bell'],
      roleKeywords: ['guitar', 'note', 'brass', 'bell', 'warm', 'acoustic'],
    },
  },
  eldenring: {
    ui_click: {
      freesoundQueries: ['wooden click', 'wood tap', 'stone tap'],
      bigSoundBankQueries: ['wood', 'stone'],
      roleKeywords: ['wood', 'wooden', 'stone', 'click', 'tap', 'ui', 'short'],
    },
    ui_select: {
      freesoundQueries: ['stone hit', 'wooden click', 'metal click'],
      bigSoundBankQueries: ['stone', 'wood'],
      roleKeywords: ['stone', 'wood', 'metal', 'hit', 'click', 'select', 'resonant'],
    },
    ui_open: {
      freesoundQueries: ['page turn', 'paper slide', 'stone slide'],
      bigSoundBankQueries: ['page', 'stone'],
      roleKeywords: ['page', 'paper', 'parchment', 'turn', 'slide', 'stone', 'open'],
    },
    ui_close: {
      freesoundQueries: ['book close', 'wood knock', 'stone thud'],
      bigSoundBankQueries: ['book', 'stone'],
      roleKeywords: ['book', 'close', 'wood', 'stone', 'thud', 'knock', 'deep'],
    },
    ui_tab: {
      freesoundQueries: ['paper slide', 'page flip', 'wood tap'],
      bigSoundBankQueries: ['page', 'paper'],
      roleKeywords: ['paper', 'page', 'slide', 'flip', 'parchment', 'tap'],
    },
    ui_toggle_on: {
      freesoundQueries: ['metal latch', 'wooden click', 'iron click'],
      bigSoundBankQueries: ['metal', 'wood'],
      roleKeywords: ['metal', 'latch', 'iron', 'wood', 'click', 'lock', 'switch'],
    },
    ui_toggle_off: {
      freesoundQueries: ['wood knock', 'metal latch', 'stone tap'],
      bigSoundBankQueries: ['wood', 'stone'],
      roleKeywords: ['wood', 'knock', 'stone', 'tap', 'metal', 'latch', 'dull'],
    },
    ui_slider: {
      freesoundQueries: ['wooden click', 'wood tick', 'wood tap'],
      bigSoundBankQueries: ['wood', 'tick'],
      roleKeywords: ['wood', 'wooden', 'tick', 'click', 'tap', 'short'],
    },
    ui_save: {
      freesoundQueries: ['singing bowl', 'bronze bell', 'temple bell'],
      bigSoundBankQueries: ['bell', 'gong'],
      roleKeywords: ['singing bowl', 'bronze', 'bell', 'temple', 'chime', 'resonant'],
    },
    pause: {
      freesoundQueries: ['low gong', 'temple gong', 'stone hit'],
      bigSoundBankQueries: ['gong', 'stone'],
      roleKeywords: ['gong', 'low', 'temple', 'stone', 'bronze', 'deep', 'resonant'],
    },
    resume: {
      freesoundQueries: ['bronze bell', 'brass bell', 'singing bowl'],
      bigSoundBankQueries: ['bell', 'gong'],
      roleKeywords: ['bronze', 'brass', 'bell', 'bowl', 'chime', 'warm', 'resonant'],
    },
    break_start: {
      freesoundQueries: ['tibetan bowl', 'singing bowl', 'temple bell'],
      bigSoundBankQueries: ['gong', 'bell'],
      roleKeywords: ['tibetan', 'bowl', 'singing', 'bell', 'temple', 'resonant', 'calm'],
    },
    break_end: {
      freesoundQueries: ['temple bell', 'bronze bell', 'tibetan bowl'],
      bigSoundBankQueries: ['bell', 'gong'],
      roleKeywords: ['temple', 'bronze', 'bell', 'bowl', 'chime', 'resonant'],
    },
    theme_switch: {
      freesoundQueries: ['cello note', 'war horn', 'low gong'],
      bigSoundBankQueries: ['cello', 'gong'],
      roleKeywords: ['cello', 'horn', 'brass', 'gong', 'dark', 'orchestral', 'deep'],
    },
    deepfocus_enter: {
      freesoundQueries: ['dark drone', 'low gong', 'tibetan bowl'],
      bigSoundBankQueries: ['gong', 'drone'],
      roleKeywords: ['drone', 'dark', 'low', 'gong', 'bowl', 'deep', 'ambient'],
    },
    error: {
      freesoundQueries: ['stone thud', 'wood knock', 'low gong'],
      bigSoundBankQueries: ['stone', 'wood'],
      roleKeywords: ['stone', 'thud', 'wood', 'knock', 'deep', 'dull', 'low'],
    },
    notification: {
      freesoundQueries: ['brass bell', 'singing bowl', 'bronze bell'],
      bigSoundBankQueries: ['bell', 'gong'],
      roleKeywords: ['brass', 'bronze', 'bell', 'bowl', 'chime', 'resonant'],
    },
  },
  ds2: {
    ui_open: {
      freesoundQueries: ['clean sci fi open', 'minimal telemetry whoosh', 'soft scanner open'],
      bigSoundBankQueries: ['electronic', 'whoosh'],
      roleKeywords: ['sci-fi', 'open', 'whoosh', 'minimal', 'scanner', 'clean'],
    },
    ui_close: {
      freesoundQueries: ['minimal digital close', 'clean telemetry off', 'soft electronic close'],
      bigSoundBankQueries: ['electronic', 'click'],
      roleKeywords: ['digital', 'close', 'minimal', 'electronic', 'clean'],
    },
    ui_toggle_on: {
      freesoundQueries: ['precision relay click', 'clean electronic click', 'minimal switch on'],
      bigSoundBankQueries: ['switch', 'click'],
      roleKeywords: ['relay', 'click', 'electronic', 'switch', 'minimal', 'clean'],
    },
    ui_toggle_off: {
      freesoundQueries: ['soft relay off', 'minimal switch click', 'clean digital tick'],
      bigSoundBankQueries: ['switch', 'click'],
      roleKeywords: ['switch', 'off', 'soft', 'click', 'relay', 'minimal'],
    },
    ui_save: {
      freesoundQueries: ['soft sonar ping clean', 'minimal radar ping', 'clean telemetry confirm'],
      bigSoundBankQueries: ['sonar', 'ping'],
      roleKeywords: ['sonar', 'radar', 'ping', 'clean', 'minimal', 'telemetry'],
    },
    pause: {
      freesoundQueries: ['soft sine pitch down', 'minimal electronic suspend', 'clean low telemetry tone'],
      bigSoundBankQueries: ['electronic', 'beep'],
      roleKeywords: ['sine', 'down', 'soft', 'minimal', 'electronic', 'tone'],
    },
    resume: {
      freesoundQueries: ['soft sonar blip', 'clean radar ping up', 'minimal telemetry wake'],
      bigSoundBankQueries: ['sonar', 'ping'],
      roleKeywords: ['sonar', 'blip', 'ping', 'soft', 'clean', 'minimal'],
    },
    theme_switch: {
      freesoundQueries: ['minimal ambient synth chord', 'clean atmospheric swell', 'ethereal sonar pad'],
      bigSoundBankQueries: ['ambient', 'synth'],
      roleKeywords: ['ambient', 'chord', 'synth', 'swell', 'minimal', 'clean'],
    },
    error: {
      freesoundQueries: ['soft low telemetry beep', 'clean muted error tone', 'minimal electronic deny'],
      bigSoundBankQueries: ['beep', 'error'],
      roleKeywords: ['low', 'beep', 'error', 'tone', 'soft', 'minimal'],
    },
    notification: {
      freesoundQueries: ['clean sonar ping soft', 'minimal radar ping gentle', 'soft digital ping'],
      bigSoundBankQueries: ['sonar', 'ping'],
      roleKeywords: ['sonar', 'ping', 'clean', 'soft', 'minimal', 'radar'],
    },
  },
  paper: {
    ui_open: {
      freesoundQueries: ['paper unfold soft', 'notebook page turn dry', 'book page flip crisp'],
      bigSoundBankQueries: ['paper', 'page'],
      roleKeywords: ['paper', 'unfold', 'page', 'turn', 'notebook', 'soft', 'dry'],
    },
    ui_close: {
      freesoundQueries: ['notebook close soft', 'paper fold gentle', 'book shut quiet'],
      bigSoundBankQueries: ['book', 'paper'],
      roleKeywords: ['book', 'close', 'paper', 'fold', 'notebook', 'soft'],
    },
    ui_toggle_on: {
      freesoundQueries: ['mechanical pen click clean', 'wooden desk tap crisp', 'stationery click'],
      bigSoundBankQueries: ['pen', 'click'],
      roleKeywords: ['pen', 'click', 'wood', 'tap', 'crisp', 'clean'],
    },
    ui_toggle_off: {
      freesoundQueries: ['soft pen click off', 'dry paper tap muted', 'desk wood tap soft'],
      bigSoundBankQueries: ['pen', 'paper'],
      roleKeywords: ['pen', 'click', 'paper', 'tap', 'soft', 'dry'],
    },
    ui_save: {
      freesoundQueries: ['pencil writing paper short', 'soft felt piano note', 'warm acoustic piano single'],
      bigSoundBankQueries: ['pencil', 'piano'],
      roleKeywords: ['pencil', 'paper', 'piano', 'note', 'soft', 'felt', 'warm'],
    },
    pause: {
      freesoundQueries: ['soft paper rustle calm', 'gentle felt piano low note', 'quiet notebook rest'],
      bigSoundBankQueries: ['paper', 'piano'],
      roleKeywords: ['paper', 'rustle', 'piano', 'soft', 'calm', 'gentle'],
    },
    resume: {
      freesoundQueries: ['warm felt piano single note', 'crisp page flip soft', 'soft marimba note'],
      bigSoundBankQueries: ['piano', 'page'],
      roleKeywords: ['piano', 'note', 'page', 'flip', 'warm', 'soft'],
    },
    theme_switch: {
      freesoundQueries: ['warm felt piano chord', 'soft acoustic piano cadence', 'gentle acoustic chord'],
      bigSoundBankQueries: ['piano', 'chord'],
      roleKeywords: ['piano', 'chord', 'acoustic', 'warm', 'felt', 'gentle'],
    },
    error: {
      freesoundQueries: ['soft desk knock dull', 'paper thud muted', 'quiet wood knock low'],
      bigSoundBankQueries: ['wood', 'knock'],
      roleKeywords: ['paper', 'thud', 'desk', 'knock', 'soft', 'dull'],
    },
    notification: {
      freesoundQueries: ['soft felt piano single note', 'warm wood marimba note', 'gentle acoustic bell'],
      bigSoundBankQueries: ['piano', 'marimba'],
      roleKeywords: ['piano', 'marimba', 'soft', 'wood', 'warm', 'note'],
    },
  },
};

/**
 * Builds a multi-source search plan for any SoundEventId.
 * Automatically resolves secondary/extended events via SOUND_EVENT_MAP[eventId].fallbackAliasOf
 * while keeping the exact event's own duration window.
 */
export function getMissingEventSearchPlan(
  gameCode: GameCode,
  eventId: SoundEventId
): MissingEventSearchPlan {
  const durationWindow = buildEventDurationSearchWindow(eventId);
  const spec = SOUND_EVENT_MAP[eventId];
  const themeMap = THEME_MISSING_EVENT_QUERIES[gameCode] ?? {};

  let blueprint = themeMap[eventId];
  if (!blueprint && spec.fallbackAliasOf) {
    blueprint = themeMap[spec.fallbackAliasOf];
  }

  if (!blueprint) {
    const theme = GAME_THEME_MAP[gameCode];
    if (eventId.startsWith('ui_')) {
      const uiQueries =
        THEME_UI_SEARCH_QUERIES[gameCode] ?? [
          'minimal ui click',
          'soft interface tap',
          'clean tactile click',
        ];
      blueprint = {
        freesoundQueries: uiQueries,
        bigSoundBankQueries: ['click', 'paper'],
        roleKeywords: ['ui', 'click', 'tap', 'minimal', 'soft', 'clean'],
      };
    } else if (spec.importance === 'signature' || eventId === 'end') {
      const queries = [...theme.endSearchQueries, ...theme.startSearchQueries].slice(0, 3);
      blueprint = {
        freesoundQueries:
          queries.length >= 3 ? queries : [...queries, `${theme.name} acoustic chord`],
        bigSoundBankQueries: ['chord', 'bell'],
        roleKeywords: THEME_TIMBRE_KEYWORDS[gameCode].slice(0, 6),
      };
    } else {
      const queries = [...theme.startSearchQueries, ...theme.endSearchQueries].slice(0, 3);
      blueprint = {
        freesoundQueries:
          queries.length >= 3 ? queries : [...queries, `${theme.name} subtle tone`],
        bigSoundBankQueries: ['chime', 'wood'],
        roleKeywords: THEME_TIMBRE_KEYWORDS[gameCode].slice(0, 6),
      };
    }
  }

  const freesoundQueries = Array.from(new Set(blueprint.freesoundQueries));
  while (freesoundQueries.length < 3) {
    const fallbackPool = [
      ...GAME_THEME_MAP[gameCode].startSearchQueries,
      ...(THEME_UI_SEARCH_QUERIES[gameCode] ?? []),
    ];
    const next = fallbackPool.find((q) => !freesoundQueries.includes(q));
    if (!next) break;
    freesoundQueries.push(next);
  }

  const bigSoundBankQueries =
    blueprint.bigSoundBankQueries && blueprint.bigSoundBankQueries.length > 0
      ? blueprint.bigSoundBankQueries
      : freesoundQueries.slice(0, 2).map((q) => q.split(/\s+/)[0]);

  const wikimediaQueries =
    blueprint.wikimediaQueries && blueprint.wikimediaQueries.length > 0
      ? blueprint.wikimediaQueries
      : freesoundQueries.slice(0, 2);

  return {
    eventId,
    gameCode,
    freesoundQueries,
    bigSoundBankQueries,
    wikimediaQueries,
    roleKeywords: blueprint.roleKeywords,
    durationWindow,
  };
}

/**
 * Scores a discovery candidate from 0..100 for theme authenticity, role fit, license safety, and duration fit.
 * Returns -1 to hard-block off-identity slop, banned UCS categories, or non-micro too-short hits.
 */
export function scoreDiscoveryHit(
  hit: DiscoveryHit,
  gameCode: GameCode,
  eventId: SoundEventId,
  roleKeywords: string[],
  durationWindow: EventDurationSearchWindow
): number {
  const antiSlop = evaluateAntiSlop(hit.title, hit.description, gameCode, hit.ucsCategories);
  if (antiSlop.blocked) {
    return -1;
  }

  const lower = normalizeAntiSlopText(`${hit.title} ${hit.description}`).toLowerCase();

  const spec = SOUND_EVENT_MAP[eventId];
  if (
    typeof hit.durationHintSec === 'number' &&
    Number.isFinite(hit.durationHintSec) &&
    hit.durationHintSec > 0
  ) {
    if (spec.importance !== 'micro' && hit.durationHintSec < durationWindow.dspMinAcceptedSec * 0.75) {
      return -1;
    }
    if (hit.durationHintSec > durationWindow.maxSec * 3.5) {
      return -1;
    }
  }

  let score = 55;

  if (/cc0|public domain|creative commons 0/i.test(hit.licenseInfo)) {
    score += 12;
  } else if (isLicenseVerifiedText(hit.licenseInfo)) {
    score += 8;
  } else {
    score -= 12;
  }

  const timbreKeywords = THEME_TIMBRE_KEYWORDS[gameCode] ?? [];
  let timbreBonus = 0;
  for (const kw of timbreKeywords) {
    if (lower.includes(kw.toLowerCase())) {
      timbreBonus += 5;
      if (timbreBonus >= 20) break;
    }
  }
  score += Math.min(20, timbreBonus);

  let roleBonus = 0;
  for (const kw of roleKeywords) {
    if (lower.includes(kw.toLowerCase())) {
      roleBonus += 4;
      if (roleBonus >= 12) break;
    }
  }
  score += Math.min(12, roleBonus);

  if (typeof hit.durationHintSec === 'number' && Number.isFinite(hit.durationHintSec)) {
    const d = hit.durationHintSec;
    if (d >= durationWindow.minSec && d <= durationWindow.maxSec) {
      const dist = Math.abs(d - durationWindow.idealSec);
      const span = Math.max(0.25, durationWindow.maxSec - durationWindow.minSec);
      score += dist <= span * 0.35 ? 10 : 6;
    } else if (d >= durationWindow.dspMinAcceptedSec && d <= durationWindow.maxSec * 1.5) {
      score += 2;
    } else {
      score -= 10;
    }
  }

  return Math.max(0, Math.min(100, Math.round(score)));
}

async function searchWikimediaCommonsAudio(
  query: string,
  signal?: AbortSignal
): Promise<DiscoveryHit[]> {
  const apiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=6&gsrsearch=${encodeURIComponent(
    `${query} filetype:audio`
  )}&prop=imageinfo&iiprop=url|extmetadata|mime|size&format=json`;

  const res = await fetchWithTimeout(apiUrl, 10000, signal);
  if (!res.ok) return [];
  const data = (await res.json()) as {
    query?: {
      pages?: Record<
        string,
        {
          pageid?: number;
          title?: string;
          imageinfo?: Array<{
            url?: string;
            descriptionurl?: string;
            mime?: string;
            size?: number;
            duration?: number;
            extmetadata?: {
              LicenseShortName?: { value?: string };
              Artist?: { value?: string };
              ImageDescription?: { value?: string };
            };
          }>;
        }
      >;
    };
  };

  const pages = data.query?.pages ? Object.values(data.query.pages) : [];
  const hits: DiscoveryHit[] = [];

  for (const page of pages) {
    const info = page.imageinfo?.[0];
    if (!info?.url || !info.mime?.startsWith('audio/')) continue;
    if (info.size && info.size > 15 * 1024 * 1024) continue;
    const urlCheck = validateExternalAudioUrl(info.url);
    if (!urlCheck.valid) continue;

    const rawTitle = (page.title || '')
      .replace(/^File:/i, '')
      .replace(/\.[^.]+$/, '')
      .replace(/_/g, ' ');
    const licenseInfo = decodeHtmlEntities(
      (info.extmetadata?.LicenseShortName?.value || 'Wikimedia Commons').replace(/<[^>]+>/g, '')
    );
    if (!isLicenseVerifiedText(licenseInfo)) continue;

    const description = decodeHtmlEntities(
      (info.extmetadata?.ImageDescription?.value || '').replace(/<[^>]+>/g, '')
    );
    if (BANNED_TITLE_OR_DESC_REGEX.test(normalizeAntiSlopText(`${rawTitle} ${description}`))) continue;

    hits.push({
      id: `wm_${page.pageid ?? crypto.createHash('sha1').update(info.url).digest('hex').slice(0, 8)}`,
      sourceName: 'Wikimedia Commons',
      title: rawTitle || 'Wikimedia Audio',
      author: decodeHtmlEntities(
        (info.extmetadata?.Artist?.value || 'Wikimedia Contributor').replace(/<[^>]+>/g, '')
      ),
      pageUrl: info.descriptionurl || info.url,
      downloadUrl: info.url,
      licenseInfo,
      description,
      durationHintSec: typeof info.duration === 'number' ? info.duration : undefined,
    });
  }

  return hits;
}

async function downloadDiscoveryHitAndAnalyze(
  hit: DiscoveryHit,
  candidateId: string,
  gameCode: GameCode,
  eventId: SoundEventId,
  durationWindow: EventDurationSearchWindow,
  candidatesDir: string,
  seenHashes: Set<string>,
  signal?: AbortSignal
): Promise<CandidateAudio> {
  let downloadUrl = hit.downloadUrl;
  let response = await fetchWithTimeout(downloadUrl, 15000, signal);
  if (!response.ok && hit.fallbackDownloadUrl) {
    downloadUrl = hit.fallbackDownloadUrl;
    response = await fetchWithTimeout(downloadUrl, 15000, signal);
  }
  if (!response.ok) {
    throw new Error(`Ses dosyası indirilemedi (HTTP ${response.status}).`);
  }

  const contentType = response.headers.get('content-type') || '';
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > 30 * 1024 * 1024) {
    throw new Error('Ses dosyası 30 MB sınırını aşıyor.');
  }

  const binCheck = verifyBinaryAudioBuffer(buffer, contentType);
  if (!binCheck.valid) {
    throw new Error(binCheck.reason || 'İndirilen dosya geçerli ses ikilisi değil.');
  }
  if (seenHashes.has(binCheck.sha256)) {
    throw new Error('Aynı SHA-256 içeriğine sahip yinelenen ses atlandı.');
  }

  const extFromUrl = path.extname(new URL(downloadUrl).pathname).toLowerCase();
  const safeExt = ['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.opus'].includes(extFromUrl)
    ? extFromUrl
    : `.${binCheck.detectedFormat}`;

  const storedFilename = sanitizeFilename(`${candidateId}_${hit.title}${safeExt}`);
  const storedPath = path.join(candidatesDir, storedFilename);
  await fs.mkdir(candidatesDir, { recursive: true });
  await fs.writeFile(storedPath, buffer);

  try {
    const probe = await probeAudioFile(storedPath);
    const pcm = await decodeToFloat32Pcm(storedPath, probe.sampleRateHz, probe.channels, signal);
    const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));

    if (dsp.isSilent || dsp.hasNaN) {
      throw new Error('İndirilen ses tamamen sessiz veya bozuk PCM içeriyor.');
    }
    if (dsp.durationSec < durationWindow.dspMinAcceptedSec) {
      throw new Error(
        `Kaynak süresi (${dsp.durationSec.toFixed(2)} s) ${eventId} alt sınırının (${durationWindow.dspMinAcceptedSec.toFixed(2)} s) altında (KAYNAK_KISA önlendi).`
      );
    }

    seenHashes.add(binCheck.sha256);
    const segments = computeOverlappingWindows(dsp.durationSec, 12, 2, 3);
    const licenseVerified = isLicenseVerifiedText(hit.licenseInfo);
    const originType: SourceOriginType = licenseVerified
      ? 'licensed_alternative'
      : 'uncertain_rights';
    const catHint: SoundCategory | 'auto' =
      eventId === 'start' ? 'start' : eventId === 'end' ? 'end' : 'auto';

    return {
      id: candidateId,
      gameCode,
      targetCategoryHint: catHint,
      targetEventHint: eventId,
      originType,
      sourceClass: inferSourceAuthenticityClass(originType, undefined, hit.sourceName, {
        antiSlopBlocked: false,
        referenceMatched: false,
      }),
      sha256: binCheck.sha256,
      magicFormat: binCheck.detectedFormat,
      sourceFormat: formatSourceAudioFormat(probe, /\/previews\//i.test(downloadUrl)),
      isPreview: /\/previews\//i.test(downloadUrl),
      sourceName: hit.sourceName,
      sourceTitle: hit.title,
      sourceAuthor: hit.author,
      sourceUrl: hit.pageUrl,
      audioDownloadUrl: downloadUrl,
      licenseInfo: hit.licenseInfo,
      licenseVerified,
      originalFilename: `${hit.id}${safeExt}`,
      storedFilename,
      mimeType: contentType.split(';')[0] || `audio/${safeExt.slice(1)}`,
      fileSizeBytes: buffer.byteLength,
      dsp,
      segments,
      status: 'collected',
      createdAt: new Date().toISOString(),
    };
  } catch (err) {
    await fs.unlink(storedPath).catch(() => {});
    throw err;
  }
}

const FREESOUND_FILLER_ADJECTIVES = new Set([
  'soft',
  'subtle',
  'muted',
  'warm',
  'gentle',
  'clean',
  'minimal',
  'dark',
  'single',
  'short',
  'low',
  'deep',
  'quiet',
  'tiny',
  'quick',
  'dull',
  'dry',
  'sleek',
  'ancient',
  'heavy',
  'calm',
  'lush',
  'ethereal',
  'resonant',
  'tactile',
]);

/**
 * Freesound applies strict boolean AND across all query tokens, so 3–4 word
 * queries with soft adjectives often return 0 hits. This simplifies over-constrained
 * queries to their top 2 core noun/verb tokens as a fallback.
 */
export function simplifyFreesoundQuery(query: string): string | null {
  const tokens = query
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length <= 2) return null;
  const core = tokens.filter((t) => !FREESOUND_FILLER_ADJECTIVES.has(t.toLowerCase()));
  const picked = (core.length >= 2 ? core : tokens).slice(0, 2).join(' ');
  return picked.toLowerCase() === query.trim().toLowerCase() ? null : picked;
}

/**
 * Targeted Zero-API multi-source fetcher focused strictly on a theme's currently MISSING events.
 * Combines Freesound (with polite rate-limit pacing, in-run query caching, 2-word backoff, and page-2
 * pagination when page-1 hits are already collected) + BigSoundBank (CC0) + Wikimedia Commons,
 * with event-accurate duration windows, theme anti-slop pre-filtering, relevance ranking, and DSP gates.
 */
export async function runMissingEventsTargetedResearch(
  gameCode: GameCode,
  missingEventIds: SoundEventId[],
  candidatesDir: string,
  options: {
    maxPerEvent?: number;
    existingIds?: string[];
    existingUrls?: Set<string>;
    existingHashes?: Set<string>;
    signal?: AbortSignal;
    onProgress?: ResearchProgressCallback;
  } = {}
): Promise<ResearchRunResult> {
  const maxPerEvent = Math.min(3, Math.max(1, options.maxPerEvent ?? 2));
  const { signal, onProgress } = options;
  const candidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  const usedIds = [...(options.existingIds ?? [])];
  const existingUrls = new Set<string>(options.existingUrls ?? []);
  const seenHashes = new Set<string>(options.existingHashes ?? []);
  const seenHitKeys = new Set<string>();
  const freesoundCache = new Map<string, DiscoveryHit[]>();
  const bsbCache = new Map<string, DiscoveryHit[]>();

  const targetEvents = missingEventIds.slice(0, 20);
  const totalSteps = Math.max(1, targetEvents.length * 2);
  let completedSteps = 0;
  let lastFreesoundNetAt = 0;

  const fetchFreesoundPage = async (
    eventId: SoundEventId,
    query: string,
    durationFilter: string,
    page = 1
  ): Promise<DiscoveryHit[]> => {
    const searchUrl = `https://freesound.org/search/?q=${encodeURIComponent(
      query
    )}&f=${encodeURIComponent(durationFilter)}&s=score+desc${page > 1 ? `&page=${page}` : ''}`;

    const cached = freesoundCache.get(searchUrl);
    if (cached) return cached;

    if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');
    const elapsed = Date.now() - lastFreesoundNetAt;
    if (lastFreesoundNetAt > 0 && elapsed < 1550) {
      await sleepWithAbort(1550 - elapsed, signal);
    }
    lastFreesoundNetAt = Date.now();

    try {
      let res = await fetchWithTimeout(searchUrl, 12000, signal);
      for (const fallbackBackoffMs of [3500, 7000]) {
        if (res.status !== 429 && res.status !== 503) break;
        const retryAfterSec = Number.parseFloat(res.headers.get('retry-after') || '');
        const waitMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(12000, Math.ceil(retryAfterSec * 1000))
            : fallbackBackoffMs;
        await sleepWithAbort(waitMs, signal);
        lastFreesoundNetAt = Date.now();
        res = await fetchWithTimeout(searchUrl, 12000, signal);
      }
      if (!res.ok) {
        unreachableSources.push({
          id: crypto.randomUUID(),
          gameCode,
          sourceName: `Freesound Eksik Olay (${eventId}: ${query})`,
          url: searchUrl,
          originType: 'licensed_alternative',
          accessType: 'AUDIO_PREVIEW',
          reason: `Arama isteği HTTP ${res.status} döndürdü.`,
          rightsNote: 'Erişilemeyen arama sayfası atlandı.',
          checkedAt: new Date().toISOString(),
        });
        freesoundCache.set(searchUrl, []);
        return [];
      }
      const html = await res.text();
      const parsedHits = parseFreesoundSearchHtml(html).map<DiscoveryHit>((h) => ({
        id: h.id,
        sourceName: 'Freesound',
        title: h.title,
        author: h.author,
        pageUrl: h.pageUrl,
        downloadUrl: h.previewHqUrl,
        fallbackDownloadUrl: h.previewLqUrl,
        licenseInfo: h.licenseInfo,
        description: h.description,
      }));
      freesoundCache.set(searchUrl, parsedHits);
      return parsedHits;
    } catch (err) {
      if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');
      unreachableSources.push({
        id: crypto.randomUUID(),
        gameCode,
        sourceName: `Freesound Eksik Olay (${eventId}: ${query})`,
        url: searchUrl,
        originType: 'licensed_alternative',
        accessType: 'AUDIO_PREVIEW',
        reason: err instanceof Error ? err.message : 'Bağlantı zaman aşımı.',
        rightsNote: 'Erişilemeyen kaynak işlenmedi.',
        checkedAt: new Date().toISOString(),
      });
      freesoundCache.set(searchUrl, []);
      return [];
    }
  };

  for (const eventId of targetEvents) {
    if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');
    const plan = getMissingEventSearchPlan(gameCode, eventId);
    const rankedPool: Array<{ hit: DiscoveryHit; score: number }> = [];

    onProgress?.(
      `Eksik Olay Taranıyor: ${eventId}`,
      `${GAME_THEME_MAP[gameCode].name} için ${eventId} (${plan.durationWindow.minSec}–${plan.durationWindow.maxSec} s) çoklu kaynak taraması...`,
      ++completedSteps,
      totalSteps
    );

    const pushScoredHits = (incoming: DiscoveryHit[]): number => {
      let added = 0;
      for (const hit of incoming) {
        const key = `${hit.sourceName}:${hit.id}`;
        if (seenHitKeys.has(key) || existingUrls.has(hit.pageUrl)) continue;
        const score = scoreDiscoveryHit(
          hit,
          gameCode,
          eventId,
          plan.roleKeywords,
          plan.durationWindow
        );
        if (score < 40) continue;
        seenHitKeys.add(key);
        rankedPool.push({ hit, score });
        added++;
      }
      return added;
    };

    for (const query of plan.freesoundQueries) {
      if (rankedPool.length >= maxPerEvent * 3) break;
      if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');

      let parsedHits = await fetchFreesoundPage(
        eventId,
        query,
        plan.durationWindow.freesoundFilter,
        1
      );
      let activeQuery = query;

      // If an over-constrained 3–4 word query returned 0 hits, retry once with its 2 core words
      if (parsedHits.length === 0) {
        const simplified = simplifyFreesoundQuery(query);
        if (simplified) {
          activeQuery = simplified;
          parsedHits = await fetchFreesoundPage(
            eventId,
            simplified,
            plan.durationWindow.freesoundFilter,
            1
          );
        }
      }

      const addedFromPage1 = pushScoredHits(parsedHits);

      // If page 1 returned sounds but every single one was already collected/seen in earlier runs,
      // paginate to page 2 so subsequent targeted harvests discover fresh candidates.
      if (parsedHits.length >= 4 && addedFromPage1 === 0 && rankedPool.length < maxPerEvent * 2) {
        const page2Hits = await fetchFreesoundPage(
          eventId,
          activeQuery,
          plan.durationWindow.freesoundFilter,
          2
        );
        pushScoredHits(page2Hits);
      }
    }

    if (rankedPool.length < maxPerEvent * 2) {
      for (const bsbQuery of plan.bigSoundBankQueries.slice(0, 2)) {
        if (rankedPool.length >= maxPerEvent * 3) break;
        if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');
        const bsbUrl = `https://bigsoundbank.com/search?q=${encodeURIComponent(bsbQuery)}`;
        const cachedBsb = bsbCache.get(bsbUrl);
        if (cachedBsb) {
          pushScoredHits(cachedBsb);
          continue;
        }
        try {
          const res = await fetchWithTimeout(bsbUrl, 10000, signal);
          if (res.ok) {
            const html = await res.text();
            const parsed = parseBigSoundBankSearchHtml(html);
            bsbCache.set(bsbUrl, parsed);
            pushScoredHits(parsed);
          } else {
            bsbCache.set(bsbUrl, []);
          }
        } catch {
          // Non-fatal secondary CC0 source
        }
      }
    }

    if (rankedPool.length < maxPerEvent) {
      for (const wmQuery of plan.wikimediaQueries.slice(0, 1)) {
        if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');
        try {
          const wmHits = await searchWikimediaCommonsAudio(wmQuery, signal);
          pushScoredHits(wmHits);
        } catch {
          // Non-fatal tertiary fallback
        }
      }
    }

    rankedPool.sort((a, b) => b.score - a.score);

    let downloaded = 0;
    for (const { hit } of rankedPool) {
      if (downloaded >= maxPerEvent) break;
      if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');

      const candidateId = allocateNextCandidateId(gameCode, usedIds);
      try {
        const cand = await downloadDiscoveryHitAndAnalyze(
          hit,
          candidateId,
          gameCode,
          eventId,
          plan.durationWindow,
          candidatesDir,
          seenHashes,
          signal
        );
        usedIds.push(candidateId);
        existingUrls.add(hit.pageUrl);
        candidates.push(cand);
        downloaded++;
      } catch (err) {
        if (signal?.aborted) throw new Error('Araştırma kullanıcı tarafından iptal edildi.');
        unreachableSources.push({
          id: crypto.randomUUID(),
          gameCode,
          sourceName: `${hit.sourceName} (${eventId}) — ${hit.title}`,
          url: hit.pageUrl,
          originType: 'licensed_alternative',
          accessType: 'AUDIO_PREVIEW',
          reason: err instanceof Error ? err.message : 'Ses indirilemedi veya doğrulanamadı.',
          rightsNote: hit.licenseInfo,
          checkedAt: new Date().toISOString(),
        });
      }
    }
    completedSteps = Math.min(totalSteps, completedSteps + 1);
  }

  return { candidates, unreachableSources };
}

