import { computeSha256Hex } from './fileTools';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  allocateNextCandidateId,
  allocateNextReferenceId,
  computeOverlappingWindows,
  detectAudioMagicBytes,
  sanitizeFilename,
  validateExternalAudioUrl,
} from '../shared/rules';
import type {
  CandidateAudio,
  DiscoveredGameEvent,
  GameCode,
  SoundEventId,
  SourceRegistryEntry,
  UnreachableSourceRecord,
} from '../shared/types';
import {
  analyzePcmSignal,
  decodeToFloat32Pcm,
  formatSourceAudioFormat,
  probeAudioFile,
} from './audioDsp';

async function safeFetch(url: string, timeoutMs = 12000, signal?: AbortSignal): Promise<Response> {
  const check = validateExternalAudioUrl(url);
  if (!check.valid) {
    throw new Error(check.reason || `Engellenen veya desteklenmeyen URL: ${url}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'FlowAISoundCurator/3.0 (Zero-API Verified Game Audio Researcher)',
        Accept: '*/*',
      },
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export interface BinaryAudioValidation {
  valid: boolean;
  detectedFormat: string;
  sha256: string;
  reason?: string;
}

/**
 * Verifies real binary magic bytes, MIME, size, and SHA-256 hash.
 * NEVER accepts HTTP 200 HTML/JSON responses as audio!
 */
export function verifyBinaryAudioBuffer(
  buffer: Buffer,
  declaredMime?: string
): BinaryAudioValidation {
  const sha256 = computeSha256Hex(buffer);
  if (declaredMime && /text\/html|application\/json|text\/plain/i.test(declaredMime)) {
    return {
      valid: false,
      detectedFormat: 'non_audio_mime',
      sha256,
      reason: `Yanıt ses değil (${declaredMime}).`,
    };
  }
  if (buffer.byteLength < 256) {
    return {
      valid: false,
      detectedFormat: 'too_small',
      sha256,
      reason: `Dosya boyutu çok küçük (${buffer.byteLength} bayt).`,
    };
  }
  const magic = detectAudioMagicBytes(buffer);
  if (!magic.valid) {
    return {
      valid: false,
      detectedFormat: magic.detectedFormat,
      sha256,
      reason: magic.reason || 'Geçersiz ses ikili başlığı.',
    };
  }
  return {
    valid: true,
    detectedFormat: magic.detectedFormat,
    sha256,
  };
}

function mapCyberpunkEventToFlowHint(eventName: string): SoundEventId | undefined {
  const lower = eventName.toLowerCase();
  if (/quest_complete|jingle_quest_complete|gig_complete/.test(lower)) return 'end';
  if (/quest_new|quest_start|jingle_quest|focus_start|scanner_start/.test(lower)) return 'start';
  if (/hover|mouse_over/.test(lower)) return 'ui_hover';
  if (/click|press|tap/.test(lower)) return 'ui_click';
  if (/select|confirm|accept/.test(lower)) return 'ui_select';
  if (/open|popup_open|menu_open/.test(lower)) return 'ui_open';
  if (/close|back|cancel|menu_close/.test(lower)) return 'ui_close';
  if (/tab|switch|scroll/.test(lower)) return 'ui_tab';
  if (/toggle_on|enable|activate/.test(lower)) return 'ui_toggle_on';
  if (/toggle_off|disable|deactivate/.test(lower)) return 'ui_toggle_off';
  if (/slider|tick|step/.test(lower)) return 'ui_slider';
  if (/save|craft|equip/.test(lower)) return 'ui_save';
  if (/error|fail|denied|locked/.test(lower)) return 'error';
  if (/notification|shard|message|holocall/.test(lower)) return 'notification';
  if (/pause/.test(lower)) return 'pause';
  return undefined;
}

export interface CyberpunkSoundDbResult {
  gameVersion: string;
  discoveredEvents: DiscoveredGameEvent[];
  referenceCandidates: CandidateAudio[];
  verifiedAudioCount: number;
  failedDownloadCount: number;
  unreachableSources: UnreachableSourceRecord[];
}

/**
 * Real Cyberpunk 2077 SoundDB API adapter (sounddb.zhincore.eu/v1/ + static.zhincore.eu/cp/sfx/<id>.ogg).
 * - Deduplicates by numeric SoundDB hash ID!
 * - Verifies OGG preview magic bytes (`OggS`), FFprobe decode, PCM non-silence, and SHA-256!
 * - Strictly labels proprietary game audio previews as Class A + `isReference: true` + `licenseVerified: false`
 *   (PROPRIETARY_GAME_AUDIO_REFERENCE) so authenticity and commercial rights are NEVER conflated.
 */
export async function queryCyberpunkSoundDb(
  candidatesDir: string,
  options: {
    queries?: string[];
    maxPreviewDownloads?: number;
    existingIds?: string[];
    existingRefIds?: string[];
    existingHashes?: Set<string>;
    existingSoundIds?: Set<string>;
    signal?: AbortSignal;
  } = {}
): Promise<CyberpunkSoundDbResult> {
  const queries = options.queries ?? [
    'ui_menu_onpress',
    'ui_menu_hover',
    'ui_menu_open',
    'ui_menu_close',
    'ui_jingle_quest',
    'ui_hacking',
    'ui_menu_scrolling',
    'ui_generic_fail',
  ];
  const maxPreviewDownloads = options.maxPreviewDownloads ?? 8;
  const usedIds = [...(options.existingIds ?? [])];
  const usedRefIds = [...(options.existingRefIds ?? [])];
  const seenSha = new Set<string>(options.existingHashes ?? []);
  const seenSoundIds = new Set<string>(options.existingSoundIds ?? []);

  let gameVersion = '2.3.1b-2';
  const discoveredEvents: DiscoveredGameEvent[] = [];
  const referenceCandidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  let verifiedAudioCount = 0;
  let failedDownloadCount = 0;

  try {
    const vRes = await safeFetch('https://sounddb.zhincore.eu/v1/version', 8000, options.signal);
    if (vRes.ok) {
      const vText = (await vRes.text()).replace(/^"|"$/g, '').trim();
      if (vText) gameVersion = vText;
    }
  } catch {
    // Keep fallback version string
  }

  const seenEventKeys = new Set<string>();
  const previewQueue: Array<{
    soundHashId: string;
    primaryEventName: string;
    tags: string[];
    bank: string;
    mappedHint?: SoundEventId;
  }> = [];

  for (const q of queries) {
    if (options.signal?.aborted) break;
    const apiUrl = `https://sounddb.zhincore.eu/v1/search/sounds?q=${encodeURIComponent(q)}&per_page=8`;
    try {
      const res = await safeFetch(apiUrl, 10000, options.signal);
      if (!res.ok) continue;
      const data = (await res.json()) as {
        items?: Array<{
          id?: string | number;
          events?: {
            PLAY?: Array<{ name?: string; tags?: string[]; bank?: string }>;
          };
        }>;
      };
      const items = Array.isArray(data.items) ? data.items : [];
      for (const item of items) {
        const soundHashId = String(item.id ?? '').trim();
        if (!soundHashId) continue;
        const playEvents = Array.isArray(item.events?.PLAY) ? item.events!.PLAY! : [];
        if (playEvents.length === 0) continue;

        const firstEv = playEvents[0];
        const primaryEventName = String(firstEv.name || `cp_sfx_${soundHashId}`);
        const tags = Array.isArray(firstEv.tags) ? firstEv.tags.map(String) : [];
        const bank = String(firstEv.bank || 'sfx_container');
        const mappedHint = mapCyberpunkEventToFlowHint(primaryEventName);
        const previewAudioUrl = `https://static.zhincore.eu/cp/sfx/${soundHashId}.ogg`;

        for (const ev of playEvents.slice(0, 3)) {
          const evName = String(ev.name || primaryEventName);
          const evKey = `cp:${soundHashId}:${evName}`;
          if (seenEventKeys.has(evKey)) continue;
          seenEventKeys.add(evKey);
          discoveredEvents.push({
            eventKey: evKey,
            gameCode: 'cyberpunk',
            sourceId: 'cp-sounddb-api',
            eventName: evName,
            soundHashId,
            soundsetOrBank: String(ev.bank || bank),
            tags: Array.isArray(ev.tags) ? ev.tags.map(String) : tags,
            mappedEventHint: mapCyberpunkEventToFlowHint(evName) ?? mappedHint,
            previewAudioUrl,
            gameVersion,
            originNote: 'original_game_event',
            discoveredAt: new Date().toISOString(),
          });
        }

        if (!seenSoundIds.has(soundHashId) && !/music|song|radio|soundtrack|jingle|mus_/i.test([primaryEventName,bank,...tags].join(' '))) {
          seenSoundIds.add(soundHashId);
          previewQueue.push({
            soundHashId,
            primaryEventName,
            tags,
            bank,
            mappedHint,
          });
        }
      }
    } catch (err) {
      unreachableSources.push({
        id: crypto.randomUUID(),
        gameCode: 'cyberpunk',
        sourceName: `SoundDB API (${q})`,
        url: apiUrl,
        originType: 'original_game',
        accessType: 'PUBLIC_DATA_ENDPOINT',
        reason: err instanceof Error ? err.message : 'SoundDB sorgusu başarısız.',
        rightsNote: 'Cyberpunk 2077 SoundDB kamu meta-veri uç noktası.',
        checkedAt: new Date().toISOString(),
      });
    }
  }

  // Fetch up to maxPreviewDownloads verified OggS reference previews (strict magic-byte + FFprobe check)
  await fs.mkdir(candidatesDir, { recursive: true });
  for (const item of previewQueue) {
    if (verifiedAudioCount >= maxPreviewDownloads || options.signal?.aborted) break;
    const previewUrl = `https://static.zhincore.eu/cp/sfx/${item.soundHashId}.ogg`;
    try {
      const res = await safeFetch(previewUrl, 10000, options.signal);
      if (!res.ok) {
        failedDownloadCount++;
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const binCheck = verifyBinaryAudioBuffer(buf, res.headers.get('content-type') || undefined);
      if (!binCheck.valid) {
        failedDownloadCount++;
        continue;
      }
      if (seenSha.has(binCheck.sha256)) {
        continue; // Exact hash duplicate skipped
      }

      const candidateId = allocateNextCandidateId('cyberpunk', usedIds);
      const refId = allocateNextReferenceId(usedRefIds);
      const storedFilename = sanitizeFilename(
        `${candidateId}_CP2077_${item.primaryEventName}_${item.soundHashId}.ogg`
      );
      const storedPath = path.join(candidatesDir, storedFilename);
      await fs.writeFile(storedPath, buf);

      try {
        const probe = await probeAudioFile(storedPath);
        const pcm = await decodeToFloat32Pcm(storedPath, probe.sampleRateHz, probe.channels, options.signal);
        const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));
        if (dsp.isSilent || dsp.hasNaN) {
          await fs.unlink(storedPath).catch(() => {});
          failedDownloadCount++;
          continue;
        }

        seenSha.add(binCheck.sha256);
        usedIds.push(candidateId);
        usedRefIds.push(refId);
        verifiedAudioCount++;

        // Mark discovered events matching this soundHashId as previewVerified
        for (const de of discoveredEvents) {
          if (de.soundHashId === item.soundHashId) {
            de.previewVerified = true;
          }
        }

        referenceCandidates.push({
          id: candidateId,
          gameCode: 'cyberpunk',
          targetCategoryHint: item.mappedHint === 'end' ? 'end' : item.mappedHint === 'start' ? 'start' : 'auto',
          targetEventHint: item.mappedHint ?? 'auto',
          originType: 'original_game',
          sourceClass: 'A',
          isReference: true,
          personalUseOnly: true,
          referenceId: refId,
          gameEventName: item.primaryEventName,
          gameSoundHashId: item.soundHashId,
          sha256: binCheck.sha256,
          magicFormat: binCheck.detectedFormat,
          sourceFormat: formatSourceAudioFormat(probe, true),
          isPreview: true,
          sourceName: `Cyberpunk 2077 SoundDB (v${gameVersion})`,
          sourceTitle: `${item.primaryEventName} [#${item.soundHashId}]`,
          sourceAuthor: 'CD PROJEKT RED (SoundDB OGG/Opus Önizleme — Tam Kaynak Değil)',
          sourceUrl: `https://sounddb.redmodding.org/sfx?q=${encodeURIComponent(item.soundHashId)}`,
          audioDownloadUrl: previewUrl,
          licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme — OGG/Opus Önizleme)',
          licenseVerified: false, // Honest separation: authentic Class A != open commercial redistribution license!
          originalFilename: `${item.soundHashId}.ogg`,
          storedFilename,
          mimeType: 'audio/ogg',
          fileSizeBytes: buf.byteLength,
          dsp,
          segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 2),
          status: 'collected',
          createdAt: new Date().toISOString(),
        });
      } catch {
        await fs.unlink(storedPath).catch(() => {});
        failedDownloadCount++;
      }
    } catch {
      failedDownloadCount++;
    }
  }

  return {
    gameVersion,
    discoveredEvents,
    referenceCandidates,
    verifiedAudioCount,
    failedDownloadCount,
    unreachableSources,
  };
}

function mapGenericEventToFlowHint(eventName: string, context = ''): SoundEventId | undefined {
  const text = `${eventName} ${context}`.toLowerCase();
  if (/mission_?complete|mission_?passed|quest_?complete|duel_general_end|gig_complete|victory/.test(text)) {
    return 'end';
  }
  if (/mission_?start|quest_?start|quest_?new|duel_general_start|objective_?new|focus_?start/.test(text)) {
    return 'start';
  }
  if (/\bpause\b|frontend_pause/.test(text)) return 'pause';
  if (/\bresume\b|unpause/.test(text)) return 'resume';
  if (/nav_?error|error|fail|denied|locked|invalid|cannot/.test(text)) return 'error';
  if (/hover|highlight|mouse_over|rollover/.test(text)) return 'ui_hover';
  if (/accept|select|confirm|decide/.test(text)) return 'ui_select';
  if (/click|press|tap/.test(text)) return 'ui_click';
  if (/\bback\b|cancel|menu_?close|close|exit|decline/.test(text)) return 'ui_close';
  if (/menu_?enter|open|popup|map_open|show_/.test(text)) return 'ui_open';
  if (/nav_?up|nav_?down|nav_?left|nav_?right|bumper|tab|scroll|switch|cycle/.test(text)) return 'ui_tab';
  if (/toggle_?on|enable|activate|switch_001/.test(text)) return 'ui_toggle_on';
  if (/toggle_?off|disable|deactivate|switch_002/.test(text)) return 'ui_toggle_off';
  if (/slider|tick|step|volume/.test(text)) return 'ui_slider';
  if (/save|confirmation|equip|craft/.test(text)) return 'ui_save';
  if (/waypoint|notification|alert|message|shard|ring|toast|phone_app.*alert/.test(text)) {
    return 'notification';
  }
  return undefined;
}

/**
 * Extracts a balanced JSON array literal starting at a given marker inside an HTML/JS payload.
 */
function extractEmbeddedJsonArray(source: string, marker: string): string | null {
  const start = source.indexOf(marker);
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  return null;
}

interface SixMicsSoundItem {
  g?: number;
  l?: string;
  d?: string;
  t?: Array<[string, number]>;
  u?: Array<[string, string]>;
}

const SIX_MICS_GROUPS: Record<number, string> = {
  0: 'Phone',
  1: 'Menus',
  2: 'HUD & alerts',
  3: 'Mission results',
  4: 'Money & rewards',
  5: 'Map',
  6: 'Weapons UI',
};

/**
 * Pure parser for GTA VI Explorer (`https://six.mics.dev/sounds`).
 * Extracts all embedded [SOUNDSET, EVENT] tuples (`originNote: 'original_game_event'`),
 * separates community labels (`l`) and context (`d`) into `tags`, and accurately detects
 * public read access vs `controlslist="nodownload"` reference restriction.
 */
export function parseGta6ExplorerHtml(
  html: string,
  nowIso = new Date().toISOString()
): {
  totalCatalogItems: number;
  totalUniqueTuples: number;
  verifiedTokens: string[];
  requiresAccount: boolean;
  hasNoDownloadPlayer: boolean;
  discoveredEvents: DiscoveredGameEvent[];
} {
  const requiresAccount =
    /<form[^>]+(?:login|signin|sign-in)|please\s+sign\s+in|log\s+in\s+to\s+access|401\s+unauthorized/i.test(
      html
    );
  const hasNoDownloadPlayer = /controlslist="[^"]*nodownload/i.test(html);

  const jsonLiteral = extractEmbeddedJsonArray(html, '[{"g":');
  let items: SixMicsSoundItem[] = [];
  if (jsonLiteral) {
    try {
      const parsed = JSON.parse(jsonLiteral);
      if (Array.isArray(parsed)) {
        items = parsed as SixMicsSoundItem[];
      }
    } catch {
      items = [];
    }
  }

  const allTuples: Array<{
    soundset: string;
    eventName: string;
    groupName?: string;
    hashId?: string;
    durationSec?: number;
    communityLabel?: string;
    description?: string;
    priorityRank: number;
  }> = [];
  const seenKeys = new Set<string>();

  for (const item of items) {
    const firstTake = Array.isArray(item.t) && item.t[0] ? item.t[0] : undefined;
    const hashId = firstTake && typeof firstTake[0] === 'string' ? firstTake[0] : undefined;
    const durationSec = firstTake && typeof firstTake[1] === 'number' ? firstTake[1] : undefined;
    const communityLabel = typeof item.l === 'string' ? item.l.trim() : undefined;
    const description = typeof item.d === 'string' ? item.d.trim() : undefined;
    const groupName = typeof item.g === 'number' ? SIX_MICS_GROUPS[item.g] : undefined;
    const tuples = Array.isArray(item.u) ? item.u : [];

    for (const pair of tuples) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const soundset = String(pair[0] ?? '').trim();
      const eventName = String(pair[1] ?? '').trim();
      if (!soundset || !eventName) continue;

      const key = `gta6:${soundset}:${eventName}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const isPriorityUi =
        /PHONE_APP|FRONTEND|PAUSE|SETTINGS|WAYPOINT|MISSION|HUD|MAP/i.test(soundset) ||
        /ACCEPT|BACK|SELECT|NAV_|PAUSE|SETTINGS|WAYPOINT|COMPLETE|OPEN|CLOSE/i.test(eventName);

      allTuples.push({
        soundset,
        eventName,
        groupName,
        hashId,
        durationSec,
        communityLabel,
        description,
        priorityRank: isPriorityUi ? 0 : 1,
      });
    }
  }

  allTuples.sort((a, b) => a.priorityRank - b.priorityRank);

  const discoveredEvents: DiscoveredGameEvent[] = allTuples.map((entry) => {
    const tags = ['six_mics_explorer', 'reference_only_nodownload'];
    if (entry.groupName) tags.push(`group:${entry.groupName}`);
    if (entry.communityLabel) tags.push(`community_label:${entry.communityLabel}`);
    if (entry.description) tags.push(`context:${entry.description}`);
    if (typeof entry.durationSec === 'number') tags.push(`duration:${entry.durationSec}s`);

    return {
      eventKey: `gta6:${entry.soundset}:${entry.eventName}`,
      gameCode: 'gta6',
      sourceId: 'gta6-six-mics-sounds',
      eventName: entry.eventName,
      soundHashId: entry.hashId,
      soundsetOrBank: entry.soundset,
      tags,
      mappedEventHint: mapGenericEventToFlowHint(
        entry.eventName,
        `${entry.soundset} ${entry.communityLabel ?? ''} ${entry.description ?? ''} ${entry.groupName ?? ''}`
      ),
      gameVersion: `GTA VI Explorer (${items.length} UI Kaydı)`,
      originNote: 'original_game_event',
      discoveredAt: nowIso,
    };
  });

  const targetTokens = [
    'PHONE_APP_SOUNDSET',
    'PHONE_APP_CAMERA_SOUNDSET',
    'PHONE_APP_SETTINGS_SOUNDSET',
    'NAV_UP',
    'NAV_DOWN',
    'NAV_LEFT',
    'NAV_ERROR',
    'ACCEPT',
    'BACK',
    'SELECT',
    'PAUSE',
    'SETTINGS',
    'WAYPOINT',
    'Mission',
  ];
  const verifiedTokens = targetTokens.filter((tok) => html.includes(tok));

  return {
    totalCatalogItems: items.length,
    totalUniqueTuples: allTuples.length,
    verifiedTokens,
    requiresAccount,
    hasNoDownloadPlayer,
    discoveredEvents,
  };
}

/**
 * Live GTA VI Explorer adapter (`https://six.mics.dev/sounds`).
 * Parses the full embedded JSON soundset catalog while honoring `controlslist="nodownload"`.
 */
export async function probeGta6Explorer(signal?: AbortSignal): Promise<{
  reachable: boolean;
  verifiedTokens: string[];
  totalCatalogItems: number;
  totalUniqueTuples: number;
  requiresAccount: boolean;
  discoveredEvents: DiscoveredGameEvent[];
  note: string;
}> {
  const res = await safeFetch('https://six.mics.dev/sounds', 12000, signal);
  if (!res.ok) {
    return {
      reachable: false,
      verifiedTokens: [],
      totalCatalogItems: 0,
      totalUniqueTuples: 0,
      requiresAccount: false,
      discoveredEvents: [],
      note: `six.mics.dev/sounds HTTP ${res.status} döndürdü.`,
    };
  }
  const html = await res.text();
  const parsed = parseGta6ExplorerHtml(html);

  return {
    reachable: true,
    verifiedTokens: parsed.verifiedTokens,
    totalCatalogItems: parsed.totalCatalogItems,
    totalUniqueTuples: parsed.totalUniqueTuples,
    requiresAccount: parsed.requiresAccount,
    discoveredEvents: parsed.discoveredEvents,
    note: `HTTP 200 doğrulandı: ${parsed.totalCatalogItems} UI öğesinden ${parsed.totalUniqueTuples} gerçek [SOUNDSET, EVENT] çiftinin tamamı çıkarıldı. ${
      parsed.hasNoDownloadPlayer
        ? 'Oynatıcı controlslist="nodownload" yalnızca referans modunda; kısıt aşılmadığı için ses akışı indirilmez.'
        : 'Doğrudan açık WAV/OGG indirme uç noktası yok.'
    }`,
  };
}

/**
 * Pure parser for femga/rdr3_discoveries multi-line Lua soundset tables
 * (`["SOUNDSET"] = { "EVENT_1", "EVENT_2", }`) and `music_events.lua`.
 */
export function parseRdr2LuaFiles(
  files: {
    frontendSoundsetsLua?: string;
    soundsetsLua?: string;
    musicEventsLua?: string;
  },
  nowIso = new Date().toISOString()
): { discoveredEvents: DiscoveredGameEvent[]; lineCount: number } {
  const collected: Array<{
    soundset: string;
    eventName: string;
    sourceTag: string;
    priority: number;
  }> = [];
  const seen = new Set<string>();
  let totalLines = 0;

  const parseSoundsetTable = (luaText: string, sourceTag: string) => {
    const lines = luaText.split(/\r?\n/);
    totalLines += lines.length;
    let currentSet: string | null = null;

    for (const rawLine of lines) {
      const noComment = rawLine.replace(/--.*$/, '').trim();
      if (!noComment) continue;

      const setMatch = noComment.match(/^\[\s*["']([^"']+)["']\s*\]\s*=\s*\{/);
      if (setMatch) {
        currentSet = setMatch[1].trim();
        if (/\}/.test(noComment.slice(setMatch[0].length))) {
          currentSet = null;
        }
        continue;
      }

      if (currentSet && /^\},?$/.test(noComment)) {
        currentSet = null;
        continue;
      }

      if (currentSet) {
        const quotedMatches = [...noComment.matchAll(/["']([A-Za-z0-9_.\-]{2,80})["']/g)];
        for (const qm of quotedMatches) {
          const eventName = qm[1].trim();
          const key = `rdr2:${currentSet}:${eventName}`;
          if (seen.has(key)) continue;
          seen.add(key);

          const isUiOrMission =
            /HUD|MENU|FRONTEND|PAUSE|NAV|SELECT|BACK|ACCEPT|CANCEL|MAP|CATALOG|JOURNAL|MISSION|COMPLETE|FAIL|HONOR|BOUNTY|ALERT|CHALLENGE|PLAYER/i.test(
              `${currentSet} ${eventName}`
            );

          collected.push({
            soundset: currentSet,
            eventName,
            sourceTag,
            priority: isUiOrMission ? 0 : 1,
          });
        }
      }
    }
  };

  if (files.frontendSoundsetsLua) {
    parseSoundsetTable(files.frontendSoundsetsLua, 'frontend_soundsets.lua');
  }
  if (files.soundsetsLua) {
    parseSoundsetTable(files.soundsetsLua, 'soundsets.lua');
  }

  if (files.musicEventsLua) {
    const lines = files.musicEventsLua.split(/\r?\n/);
    totalLines += lines.length;
    for (const rawLine of lines) {
      const match = rawLine.match(/["']([A-Z0-9_]{4,80}(?:_START|_END|_OS|_STOP|_WIN|_FAIL|_INTRO|_OUTRO|_COMPLETE))["']/);
      if (!match) continue;
      const eventName = match[1].trim();
      const soundset = 'MUSIC_EVENTS';
      const key = `rdr2:${soundset}:${eventName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push({
        soundset,
        eventName,
        sourceTag: 'music_events.lua',
        priority: /DUEL|MISSION|CH\d|FINALE|COMPLETE|END|START/i.test(eventName) ? 0 : 2,
      });
    }
  }

  collected.sort((a, b) => a.priority - b.priority);

  const discoveredEvents: DiscoveredGameEvent[] = collected.slice(0, 250).map((item) => ({
    eventKey: `rdr2:${item.soundset}:${item.eventName}`,
    gameCode: 'rdr2',
    sourceId: 'rdr2-femga-soundsets',
    eventName: item.eventName,
    soundsetOrBank: item.soundset,
    tags: ['rdr3_discoveries', item.sourceTag],
    mappedEventHint: mapGenericEventToFlowHint(item.eventName, item.soundset),
    gameVersion: 'RDR2 / RDR3 Soundsets',
    originNote: 'original_game_event',
    discoveredAt: nowIso,
  }));

  return { discoveredEvents, lineCount: totalLines };
}

/**
 * Live RDR2 femga/rdr3_discoveries Lua soundsets + music events adapter.
 */
export async function fetchRdr2FrontendSoundsets(
  signal?: AbortSignal
): Promise<{ discoveredEvents: DiscoveredGameEvent[]; lineCount: number }> {
  const urls = {
    frontend:
      'https://raw.githubusercontent.com/femga/rdr3_discoveries/master/audio/frontend_soundsets/frontend_soundsets.lua',
    soundsets:
      'https://raw.githubusercontent.com/femga/rdr3_discoveries/master/audio/soundsets/soundsets.lua',
    music:
      'https://raw.githubusercontent.com/femga/rdr3_discoveries/master/audio/music_events/music_events.lua',
  };

  const [resFe, resSs, resMu] = await Promise.allSettled([
    safeFetch(urls.frontend, 10000, signal),
    safeFetch(urls.soundsets, 10000, signal),
    safeFetch(urls.music, 10000, signal),
  ]);

  const frontendSoundsetsLua =
    resFe.status === 'fulfilled' && resFe.value.ok ? await resFe.value.text() : undefined;
  const soundsetsLua =
    resSs.status === 'fulfilled' && resSs.value.ok ? await resSs.value.text() : undefined;
  const musicEventsLua =
    resMu.status === 'fulfilled' && resMu.value.ok ? await resMu.value.text() : undefined;

  if (!frontendSoundsetsLua && !soundsetsLua && !musicEventsLua) {
    throw new Error('femga/rdr3_discoveries Lua ses tablolarına erişilemedi.');
  }

  return parseRdr2LuaFiles({ frontendSoundsetsLua, soundsetsLua, musicEventsLua });
}

/**
 * Pure parser for Elden Ring Wwise identifiers from `vswarte/rewwise/default_dictionary.txt`
 * combined with Yonder `wwise/events/` documentation schema (`f`=Menu, `s`=SFX, `m`=BGM).
 */
export function parseEldenRingWwiseSources(
  dictText: string,
  yonderHtml = '',
  nowIso = new Date().toISOString()
): { discoveredEvents: DiscoveredGameEvent[]; totalDictionaryLines: number } {
  const discoveredEvents: DiscoveredGameEvent[] = [];
  const seen = new Set<string>();
  const lines = dictText.split(/\r?\n/);

  const pushEvent = (
    evName: string,
    sourceId: string,
    bank: string,
    tags: string[],
    originNote: DiscoveredGameEvent['originNote'],
    hint?: SoundEventId
  ) => {
    const key = `er:${evName}`;
    if (seen.has(key)) return;
    seen.add(key);
    discoveredEvents.push({
      eventKey: key,
      gameCode: 'eldenring',
      sourceId,
      eventName: evName,
      soundsetOrBank: bank,
      tags,
      mappedEventHint: hint ?? mapGenericEventToFlowHint(evName, bank),
      gameVersion: 'Elden Ring Wwise Soundbanks',
      originNote,
      discoveredAt: nowIso,
    });
  };

  // 1. Named UI/Menu states & switches from rewwise dictionary
  for (const raw of lines) {
    const sym = raw.trim();
    if (!sym || sym.startsWith('#')) continue;
    if (/^(FE_|IsMenu|Menu_|UI_)/i.test(sym) && /^[A-Za-z0-9_]+$/.test(sym)) {
      pushEvent(sym, 'er-rewwise', 'Frontend / Menu State (rewwise)', ['rewwise', 'ui_state'], 'original_game_event');
      if (discoveredEvents.length >= 12) break;
    }
  }

  // 2. Menu/Frontend Wwise events (`Play_f*` & `Stop_f*` per Yonder docs: f = Menu)
  let menuPlayCount = 0;
  for (const raw of lines) {
    const sym = raw.trim();
    if (/^Play_f\d{6,10}$/.test(sym)) {
      pushEvent(
        sym,
        'er-rewwise',
        'cs_main / Menu Frontend (Play_f*)',
        ['rewwise', 'wwise_menu_event', 'yonder_type_f'],
        'original_game_event',
        menuPlayCount === 0 ? 'ui_open' : menuPlayCount === 1 ? 'ui_select' : menuPlayCount === 2 ? 'ui_click' : undefined
      );
      menuPlayCount++;
      if (menuPlayCount >= 22) break;
    }
  }

  let menuStopCount = 0;
  for (const raw of lines) {
    const sym = raw.trim();
    if (/^Stop_f\d{6,10}$/.test(sym)) {
      pushEvent(
        sym,
        'er-rewwise',
        'cs_main / Menu Stop (Stop_f*)',
        ['rewwise', 'wwise_menu_stop', 'yonder_type_f'],
        'original_game_event',
        menuStopCount === 0 ? 'ui_close' : undefined
      );
      menuStopCount++;
      if (menuStopCount >= 6) break;
    }
  }

  // 3. Key core SFX & BGM event IDs (`Play_s00*` / `Play_m*`)
  let sfxCount = 0;
  for (const raw of lines) {
    const sym = raw.trim();
    if (/^Play_s00\d{7}$/.test(sym)) {
      pushEvent(sym, 'er-rewwise', 'Core System SFX (Play_s*)', ['rewwise', 'wwise_sfx', 'yonder_type_s'], 'original_game_event');
      sfxCount++;
      if (sfxCount >= 12) break;
    }
  }

  // 4. Verified Yonder Wwise schema patterns present on https://ndahn.github.io/yonder/wwise/events/
  if (yonderHtml) {
    const schemaPatterns: Array<{ regex: RegExp; name: string; bank: string; hint?: SoundEventId }> = [
      { regex: /Menu/i, name: 'Play_f<9-digit> (Menu/UI Event Schema)', bank: 'Yonder Wwise Docs — Type f (Menu)', hint: 'ui_select' },
      { regex: /Sfx/i, name: 'Play_s<9-digit> (Gameplay SFX Schema)', bank: 'Yonder Wwise Docs — Type s (SFX)' },
      { regex: /Bgm/i, name: 'Play_m<9-digit> (BGM / Boss Stinger Schema)', bank: 'Yonder Wwise Docs — Type m (BGM)', hint: 'end' },
      { regex: /Voice/i, name: 'Play_v<9-digit> (Voice Event Schema)', bank: 'Yonder Wwise Docs — Type v (Voice)' },
    ];
    for (const sp of schemaPatterns) {
      if (sp.regex.test(yonderHtml)) {
        pushEvent(sp.name, 'er-yonder-wwise', sp.bank, ['yonder', 'wwise_schema'], 'documentation_clue', sp.hint);
      }
    }
  }

  return { discoveredEvents, totalDictionaryLines: lines.length };
}

/**
 * Live Elden Ring Wwise adapter: queries Yonder Wwise reference AND vswarte/rewwise default_dictionary.txt.
 */
export async function fetchEldenRingWwiseEvents(
  signal?: AbortSignal
): Promise<{ discoveredEvents: DiscoveredGameEvent[]; totalDictionaryLines: number; yonderReachable: boolean }> {
  const yonderUrl = 'https://ndahn.github.io/yonder/wwise/events/';
  const dictUrl =
    'https://raw.githubusercontent.com/vswarte/rewwise/main/format/src/bin/default_dictionary.txt';

  const [yonderRes, dictRes] = await Promise.allSettled([
    safeFetch(yonderUrl, 10000, signal),
    safeFetch(dictUrl, 14000, signal),
  ]);

  const yonderHtml =
    yonderRes.status === 'fulfilled' && yonderRes.value.ok ? await yonderRes.value.text() : '';
  const dictText =
    dictRes.status === 'fulfilled' && dictRes.value.ok ? await dictRes.value.text() : '';

  if (!yonderHtml && !dictText) {
    throw new Error('Ne Yonder Wwise sayfasına ne de rewwise sözlüğüne erişilemedi.');
  }

  const parsed = parseEldenRingWwiseSources(dictText, yonderHtml);
  return {
    discoveredEvents: parsed.discoveredEvents,
    totalDictionaryLines: parsed.totalDictionaryLines,
    yonderReachable: Boolean(yonderHtml),
  };
}

/**
 * Pure parser for The Witcher 3 REDkit Confluence REST API documentation (`HOW-TO: Implement sounds and use Wwise`).
 */
export function parseWitcher3RedkitConfluence(
  storageHtml: string,
  pageTitle = 'HOW-TO: Implement sounds and use Wwise',
  nowIso = new Date().toISOString()
): { discoveredEvents: DiscoveredGameEvent[]; wwiseVersion: string } {
  const plain = storageHtml
    .replace(/<[^>]+>/g, ' ')
    .replace(/&rsquo;|&ldquo;|&rdquo;|&nbsp;|&amp;/g, ' ')
    .replace(/\s+/g, ' ');

  const versionMatch = plain.match(/\b(2023\.\d+\.\d+)\b/);
  const wwiseVersion = versionMatch ? `Wwise ${versionMatch[1]}` : 'W3 REDkit / Wwise';

  const knownHooks: Array<{
    token: string;
    bank: string;
    hint?: SoundEventId;
  }> = [
    { token: 'CSoundEmitterComponent', bank: 'REDkit Entity Sound Component', hint: 'start' },
    { token: 'CFXTrackItemSoundEvent', bank: 'REDkit Effect Track SoundEvent' },
    { token: 'SoundEventScene', bank: 'REDkit Scene Scripting Function' },
    { token: 'soundEventName', bank: 'Wwise Event Property' },
    { token: 'soundEvents', bank: 'Sound Ambient Area Property' },
    { token: 'soundEventOnEnter', bank: 'Sound Area Enter Trigger', hint: 'ui_open' },
    { token: 'soundEventOnExit', bank: 'Sound Area Exit Trigger', hint: 'ui_close' },
    { token: 'soundEventOnAttach', bank: 'World Attach Global Event', hint: 'start' },
    { token: 'soundEventOnDetach', bank: 'World Detach Global Event', hint: 'end' },
    { token: 'soundBankDependency', bank: 'SoundBank Load Dependency' },
    { token: 'banksDependency', bank: 'World / Area SoundBank Dependency' },
    { token: 'wallaSoundEvents', bank: 'Crowd Walla SoundEvent Array' },
    { token: 'extAnimEvents', bank: 'Animation Timeline SoundEvent' },
    { token: 'amb_interior', bank: 'Wwise RTPC Global Game Parameter' },
    { token: 'w3_audio', bank: 'REDkit Wwise Project (.wproj)' },
    { token: 'footsteps', bank: 'generic -> movement -> footsteps' },
  ];

  const discoveredEvents: DiscoveredGameEvent[] = [];
  const seen = new Set<string>();

  for (const hook of knownHooks) {
    if (!plain.includes(hook.token)) continue;
    const key = `w3:redkit:${hook.token}`;
    if (seen.has(key)) continue;
    seen.add(key);
    discoveredEvents.push({
      eventKey: key,
      gameCode: 'witcher3',
      sourceId: 'w3-redkit-audio',
      eventName: hook.token,
      soundsetOrBank: hook.bank,
      tags: ['w3_redkit_confluence', pageTitle],
      mappedEventHint: hook.hint,
      gameVersion: wwiseVersion,
      originNote: 'documentation_clue',
      discoveredAt: nowIso,
    });
  }

  return { discoveredEvents, wwiseVersion };
}

/**
 * Live Witcher 3 REDkit Confluence REST API adapter (`cdprojektred.atlassian.net`).
 */
export async function fetchWitcher3AudioRegistry(
  signal?: AbortSignal
): Promise<{ discoveredEvents: DiscoveredGameEvent[]; wwiseVersion: string; relatedPagesCount: number }> {
  const pageUrl =
    'https://cdprojektred.atlassian.net/wiki/rest/api/content/6327994?expand=body.storage';
  const searchUrl =
    'https://cdprojektred.atlassian.net/wiki/rest/api/content/search?cql=space=W3REDkit+AND+(text~%22SoundEvent%22+OR+text~%22audio%22)&limit=10';

  const [pageRes, searchRes] = await Promise.allSettled([
    safeFetch(pageUrl, 12000, signal),
    safeFetch(searchUrl, 10000, signal),
  ]);

  if (pageRes.status !== 'fulfilled' || !pageRes.value.ok) {
    const status = pageRes.status === 'fulfilled' ? pageRes.value.status : 'network_error';
    throw new Error(`W3 REDkit Confluence API erişilemedi (${status}).`);
  }

  const pageJson = (await pageRes.value.json()) as {
    title?: string;
    body?: { storage?: { value?: string } };
  };
  const storageHtml = pageJson.body?.storage?.value || '';
  const parsed = parseWitcher3RedkitConfluence(storageHtml, pageJson.title);

  let relatedPagesCount = 0;
  if (searchRes.status === 'fulfilled' && searchRes.value.ok) {
    const searchJson = (await searchRes.value.json()) as {
      results?: Array<{ id?: string; title?: string }>;
    };
    const results = Array.isArray(searchJson.results) ? searchJson.results : [];
    relatedPagesCount = results.length;
  }

  return {
    discoveredEvents: parsed.discoveredEvents,
    wwiseVersion: parsed.wwiseVersion,
    relatedPagesCount,
  };
}

/**
 * Pure parser for Death Stranding 2 Decima/Odradek Wwise research tools and sound design attribution.
 */
export function parseDs2OdradekSources(
  inputs: {
    namerReadmeEn?: string;
    buildManifestPy?: string;
    schapplerHtml?: string;
    guidelineOk?: boolean;
  },
  nowIso = new Date().toISOString()
): { discoveredEvents: DiscoveredGameEvent[] } {
  const discoveredEvents: DiscoveredGameEvent[] = [];
  const seen = new Set<string>();

  const pushClue = (
    eventName: string,
    sourceId: string,
    bank: string,
    tags: string[],
    hint?: SoundEventId
  ) => {
    const key = `ds2:${sourceId}:${eventName}`;
    if (seen.has(key)) return;
    seen.add(key);
    discoveredEvents.push({
      eventKey: key,
      gameCode: 'ds2',
      sourceId,
      eventName,
      soundsetOrBank: bank,
      tags,
      mappedEventHint: hint,
      gameVersion: 'Death Stranding 2 (Decima / Wwise)',
      originNote: 'documentation_clue',
      discoveredAt: nowIso,
    });
  };

  const readme = inputs.namerReadmeEn || '';
  if (readme) {
    const resourceTableMatches = [
      ...readme.matchAll(/\|\s*(WwiseWemResource|WwiseBankResource|GraphSoundResource|GraphProgramResource|NodeConstantsResource|WwiseID)\s*\|\s*([\d,]+)\s*\|/g),
    ];
    for (const m of resourceTableMatches) {
      const resType = m[1];
      const count = m[2];
      pushClue(
        resType,
        'ds2-odradek-namer',
        `Decima streaming_graph.core (${count} DS2 nesnesi)`,
        ['odradek_wwise_namer', 'ds2_graph_resource'],
        resType === 'WwiseID' ? 'ui_select' : undefined
      );
    }

    if (readme.includes('streaming_graph.core')) {
      pushClue(
        'streaming_graph.core',
        'ds2-odradek-tool',
        'DS2 LocalCacheWinGame Decima Graph',
        ['odradek', 'decima_container']
      );
    }
    if (readme.includes('wwiser.pyz')) {
      pushClue(
        'wwiser_TXTP_sound_wem_mapping',
        'ds2-odradek-namer',
        'BNK -> TXTP -> WEM Mapping Pipeline',
        ['odradek_wwise_namer', 'wwiser']
      );
    }
  }

  const pyText = inputs.buildManifestPy || '';
  if (pyText.includes('fnv1_32_hash')) {
    pushClue(
      'fnv1_32_hash (Wwise Event ID Hash)',
      'ds2-odradek-namer',
      'Odradek-wwise-namer / build_audio_manifest.py',
      ['wwise_fnv1_32', 'ds2_manifest']
    );
  }

  const sch = inputs.schapplerHtml || '';
  if (/Death Stranding 2/i.test(sch)) {
    const cleanSch = sch.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const roleMatches = [
      { pat: /Sound Design Supervisor/i, name: 'Sound_Design_Supervisor: Stephen Schappler' },
      { pat: /D\.I\.C\.E\. Awards/i, name: 'DS2_Audio_Reference: Weapons_Haptics_Foley_UI' },
    ];
    for (const rm of roleMatches) {
      if (rm.pat.test(cleanSch)) {
        pushClue(rm.name, 'ds2-schappler-project', 'Kojima Productions / PlayStation Audio Team', [
          'stephen_schappler',
          'ds2_2025',
        ]);
      }
    }
  }

  if (inputs.guidelineOk) {
    pushClue(
      'DS2_Streaming_Rights_Guideline_Verified',
      'ds2-kojima-guideline',
      'Kojima Productions Official Guideline',
      ['rights_compliance', 'no_ds1_confusion']
    );
  }

  return { discoveredEvents };
}

/**
 * Live Death Stranding 2 Priority Source Registry adapter.
 * Queries Odradek / Odradek-wwise-namer / Stephen Schappler / Kojima Productions guideline honestly.
 * NEVER mixes DS1 assets as DS2_ORIGINAL.
 */
export async function fetchDs2OdradekRegistry(signal?: AbortSignal): Promise<{
  discoveredEvents: DiscoveredGameEvent[];
  odradekStars?: number;
  guidelineOk: boolean;
}> {
  const [odradekRes, readmeRes, pyRes, schRes, guideRes] = await Promise.allSettled([
    safeFetch('https://api.github.com/repos/ShadelessFox/odradek', 10000, signal),
    safeFetch('https://raw.githubusercontent.com/laiyoi/Odradek-wwise-namer/main/README_EN.md', 10000, signal),
    safeFetch(
      'https://raw.githubusercontent.com/laiyoi/Odradek-wwise-namer/main/pyscript/build_audio_manifest.py',
      10000,
      signal
    ),
    safeFetch('https://www.stephenschappler.com/project/death-stranding-2/', 10000, signal),
    safeFetch('https://www.kojimaproductions.jp/en/deathstranding2-streaming-guideline', 10000, signal),
  ]);

  let odradekStars: number | undefined;
  if (odradekRes.status === 'fulfilled' && odradekRes.value.ok) {
    const repoJson = (await odradekRes.value.json()) as { stargazers_count?: number };
    odradekStars = repoJson.stargazers_count;
  }

  const namerReadmeEn =
    readmeRes.status === 'fulfilled' && readmeRes.value.ok ? await readmeRes.value.text() : '';
  const buildManifestPy =
    pyRes.status === 'fulfilled' && pyRes.value.ok ? await pyRes.value.text() : '';
  const schapplerHtml =
    schRes.status === 'fulfilled' && schRes.value.ok ? await schRes.value.text() : '';
  const guidelineOk = guideRes.status === 'fulfilled' && guideRes.value.ok;

  if (!namerReadmeEn && !schapplerHtml && !guidelineOk) {
    throw new Error('Death Stranding 2 öncelikli kaynaklarından canlı yanıt alınamadı.');
  }

  const parsed = parseDs2OdradekSources({
    namerReadmeEn,
    buildManifestPy,
    schapplerHtml,
    guidelineOk,
  });

  return {
    discoveredEvents: parsed.discoveredEvents,
    odradekStars,
    guidelineOk,
  };
}

interface VerifiedReferenceSeedSpec {
  sourceId: string;
  gameCode: Exclude<GameCode, 'cyberpunk' | 'paper'>;
  soundKey: string;
  eventName: string;
  soundsetOrBank: string;
  gameVersion: string;
  title: string;
  sourceName: string;
  sourceAuthor: string;
  pageUrl: string;
  audioUrl: string;
  originType: 'original_game' | 'original_soundtrack';
  sourceClass: 'B' | 'C';
  licenseInfo: string;
  targetCategoryHint: 'start' | 'end' | 'auto';
  targetEventHint: SoundEventId | 'auto';
}

const VERIFIED_REFERENCE_AUDIO_SEEDS: readonly VerifiedReferenceSeedSpec[] = [
  // ================= GTA 6 (Class C Official Trailer 2 OST Reference) =================
  {
    sourceId: 'gta6-archive-trailer-ost',
    gameCode: 'gta6',
    soundKey: 'GTA6_REF_TRAILER2_HOT_TOGETHER',
    eventName: 'GTA6_TRAILER2_OST_HOT_TOGETHER',
    soundsetOrBank: 'GTA VI Official Trailer 2 Soundtrack (Class C)',
    gameVersion: 'Grand Theft Auto VI — Official Trailer 2 OST Reference',
    title: 'The Pointer Sisters — Hot Together (GTA VI Official Trailer 2 OST)',
    sourceName: 'Internet Archive — GTA VI Official Trailer 2 Müzik Referansı (Sınıf C)',
    sourceAuthor: 'The Pointer Sisters / Rockstar Games Trailer 2 (Resmî Fragman OST)',
    pageUrl: 'https://archive.org/details/y2meta.net_320kbps-the-pointer-sisters-hot-together-gta-vi-trailer-lyrics',
    audioUrl: 'https://archive.org/download/y2meta.net_320kbps-the-pointer-sisters-hot-together-gta-vi-trailer-lyrics/y2meta.net_320kbps-the-pointer-sisters-hot-together-gta-vi-trailer-lyrics.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Tonal/Atmosfer Referansı)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },

  // ================= ELDEN RING (Class B Gameplay Recordings + Class C OST) =================
  {
    sourceId: 'er-verified-ui-recordings',
    gameCode: 'eldenring',
    soundKey: 'ER_REF_SITE_OF_GRACE',
    eventName: 'SITE_OF_GRACE_DISCOVERED',
    soundsetOrBank: 'Elden Ring Gameplay UI/Grace',
    gameVersion: 'Elden Ring Gameplay SFX Recordings',
    title: 'Site of Grace Discovered (Elden Ring Gameplay Recording)',
    sourceName: 'Elden Ring — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'FromSoftware / Bandai Namco (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=elden%20ring',
    audioUrl: 'https://www.myinstants.com/media/sounds/elden-ring-grace.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },
  {
    sourceId: 'er-verified-ui-recordings',
    gameCode: 'eldenring',
    soundKey: 'ER_REF_VICTORY_FELLED',
    eventName: 'ENEMY_FELLED_VICTORY',
    soundsetOrBank: 'Elden Ring Gameplay Banner Stinger',
    gameVersion: 'Elden Ring Gameplay SFX Recordings',
    title: 'Enemy / Legend Felled Victory Stinger (Elden Ring Recording)',
    sourceName: 'Elden Ring — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'FromSoftware / Bandai Namco (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=elden%20ring',
    audioUrl: 'https://www.myinstants.com/media/sounds/elden-ring-victory-sounds.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },
  {
    sourceId: 'er-verified-ui-recordings',
    gameCode: 'eldenring',
    soundKey: 'ER_REF_PARRY',
    eventName: 'PARRY_STINGER',
    soundsetOrBank: 'Elden Ring Combat/UI Transient',
    gameVersion: 'Elden Ring Gameplay SFX Recordings',
    title: 'Elden Ring Parry Impact Resonance (Gameplay Recording)',
    sourceName: 'Elden Ring — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'FromSoftware / Bandai Namco (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=elden%20ring',
    audioUrl: 'https://www.myinstants.com/media/sounds/elden-ring-parry.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'auto',
    targetEventHint: 'ui_select',
  },
  {
    sourceId: 'er-verified-ui-recordings',
    gameCode: 'eldenring',
    soundKey: 'ER_REF_CRITICAL_STRIKE',
    eventName: 'CRITICAL_STRIKE',
    soundsetOrBank: 'Elden Ring Heavy Transient',
    gameVersion: 'Elden Ring Gameplay SFX Recordings',
    title: 'Elden Ring Critical Strike Stinger (Gameplay Recording)',
    sourceName: 'Elden Ring — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'FromSoftware / Bandai Namco (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=elden%20ring',
    audioUrl: 'https://www.myinstants.com/media/sounds/elden-ring-critical-hit.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'start',
    targetEventHint: 'start',
  },
  {
    sourceId: 'er-verified-ui-recordings',
    gameCode: 'eldenring',
    soundKey: 'ER_REF_YOU_DIED',
    eventName: 'YOU_DIED_STINGER',
    soundsetOrBank: 'Elden Ring Banner Stinger',
    gameVersion: 'Elden Ring Gameplay SFX Recordings',
    title: 'Elden Ring — You Died / Failure Banner Stinger (Gameplay Recording)',
    sourceName: 'Elden Ring — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'FromSoftware / Bandai Namco (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=elden%20ring',
    audioUrl: 'https://www.myinstants.com/media/sounds/elden-ring-death.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'auto',
    targetEventHint: 'error',
  },
  {
    sourceId: 'er-verified-ui-recordings',
    gameCode: 'eldenring',
    soundKey: 'ER_REF_RUNE_KILL',
    eventName: 'RUNE_ABSORB_CHIME',
    soundsetOrBank: 'Elden Ring Rune/UI Feedback',
    gameVersion: 'Elden Ring Gameplay SFX Recordings',
    title: 'Elden Ring — Enemy Slain / Rune Feedback (Gameplay Recording)',
    sourceName: 'Elden Ring — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'FromSoftware / Bandai Namco (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=elden%20ring',
    audioUrl: 'https://www.myinstants.com/media/sounds/elden-ring-kill.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'auto',
    targetEventHint: 'ui_check',
  },
  {
    sourceId: 'er-archive-ost',
    gameCode: 'eldenring',
    soundKey: 'ER_OST_OLD_WARRIORS',
    eventName: 'ELDEN_RING_OST_OLD_WARRIORS',
    soundsetOrBank: 'Elden Ring Original Soundtrack',
    gameVersion: 'Elden Ring OST',
    title: 'Elden Ring OST — Old Warriors (Orchestral Brass/Strings Motif)',
    sourceName: 'Internet Archive — Elden Ring OST (Sınıf C)',
    sourceAuthor: 'FromSoftware / Tsukasa Saitoh',
    pageUrl: 'https://archive.org/details/elden-ring-ost-31-old-warriors',
    audioUrl:
      'https://archive.org/download/elden-ring-ost-31-old-warriors/Elden%20Ring%20OST%2031%20Old%20Warriors.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },
  {
    sourceId: 'er-archive-ost',
    gameCode: 'eldenring',
    soundKey: 'ER_OST_ROUNDTABLE_HOLD',
    eventName: 'ELDEN_RING_OST_ROUNDTABLE_HOLD',
    soundsetOrBank: 'Elden Ring Official Soundtrack',
    gameVersion: 'Elden Ring Official OST (67 Tracks)',
    title: 'Elden Ring Official OST — 1-08 Roundtable Hold (Sanctuary Strings)',
    sourceName: 'Internet Archive — Elden Ring Official OST (Sınıf C)',
    sourceAuthor: 'FromSoftware / Yuka Kitamura',
    pageUrl:
      'https://archive.org/details/shoi-miyazawa-yuka-kitamura-yoshimi-kudo-tai-tomisawa-elden-ring-original-game-soundtrack',
    audioUrl:
      'https://archive.org/download/shoi-miyazawa-yuka-kitamura-yoshimi-kudo-tai-tomisawa-elden-ring-original-game-soundtrack/1-08%20Roundtable%20Hold.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'end',
    targetEventHint: 'break_start',
  },
  {
    sourceId: 'er-archive-ost',
    gameCode: 'eldenring',
    soundKey: 'ER_OST_MAIN_THEME',
    eventName: 'ELDEN_RING_OST_MAIN_THEME',
    soundsetOrBank: 'Elden Ring Official Soundtrack',
    gameVersion: 'Elden Ring Official OST (67 Tracks)',
    title: 'Elden Ring Official OST — 1-01 Elden Ring (Main Brass/Choir Theme)',
    sourceName: 'Internet Archive — Elden Ring Official OST (Sınıf C)',
    sourceAuthor: 'FromSoftware / Tsukasa Saitoh',
    pageUrl:
      'https://archive.org/details/shoi-miyazawa-yuka-kitamura-yoshimi-kudo-tai-tomisawa-elden-ring-original-game-soundtrack',
    audioUrl:
      'https://archive.org/download/shoi-miyazawa-yuka-kitamura-yoshimi-kudo-tai-tomisawa-elden-ring-original-game-soundtrack/1-01%20Elden%20Ring.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'start',
    targetEventHint: 'theme_switch',
  },
  {
    sourceId: 'er-archive-ost',
    gameCode: 'eldenring',
    soundKey: 'ER_OST_LIMGRAVE',
    eventName: 'ELDEN_RING_OST_LIMGRAVE',
    soundsetOrBank: 'Elden Ring Official Soundtrack',
    gameVersion: 'Elden Ring Official OST (67 Tracks)',
    title: 'Elden Ring Official OST — 1-04 Limgrave (Atmospheric Cello Motif)',
    sourceName: 'Internet Archive — Elden Ring Official OST (Sınıf C)',
    sourceAuthor: 'FromSoftware / Tsukasa Saitoh',
    pageUrl:
      'https://archive.org/details/shoi-miyazawa-yuka-kitamura-yoshimi-kudo-tai-tomisawa-elden-ring-original-game-soundtrack',
    audioUrl:
      'https://archive.org/download/shoi-miyazawa-yuka-kitamura-yoshimi-kudo-tai-tomisawa-elden-ring-original-game-soundtrack/1-04%20Limgrave.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'auto',
    targetEventHint: 'deepfocus_enter',
  },
  {
    sourceId: 'er-archive-ost',
    gameCode: 'eldenring',
    soundKey: 'ER_OST_SONG_OF_HONOR',
    eventName: 'ELDEN_RING_OST_SONG_OF_HONOR',
    soundsetOrBank: 'Elden Ring Official Soundtrack',
    gameVersion: 'Elden Ring Official OST (67 Tracks)',
    title: 'Elden Ring Official OST — 2-24 Song of Honor (Ceremonial Resolution)',
    sourceName: 'Internet Archive — Elden Ring Official OST (Sınıf C)',
    sourceAuthor: 'FromSoftware / Shoi Miyazawa',
    pageUrl:
      'https://archive.org/details/shoi-miyazawa-yuka-kitamura-yoshimi-kudo-tai-tomisawa-elden-ring-original-game-soundtrack',
    audioUrl:
      'https://archive.org/download/shoi-miyazawa-yuka-kitamura-yoshimi-kudo-tai-tomisawa-elden-ring-original-game-soundtrack/2-24%20Song%20of%20Honor.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },

  // ================= THE WITCHER 3 (Class B Gameplay Recordings + Class C OST) =================
  {
    sourceId: 'w3-verified-ui-recordings',
    gameCode: 'witcher3',
    soundKey: 'W3_REF_QUEST_COMPLETED',
    eventName: 'QUEST_COMPLETED_CHIME',
    soundsetOrBank: 'The Witcher 3 Quest UI',
    gameVersion: 'The Witcher 3 Gameplay UI Recordings',
    title: 'The Witcher 3 — Quest Completed Sound (Gameplay Recording)',
    sourceName: 'The Witcher 3 — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'CD PROJEKT RED (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=witcher%203',
    audioUrl: 'https://www.myinstants.com/media/sounds/the_witcher_3_quests_completed_sound.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },
  {
    sourceId: 'w3-verified-ui-recordings',
    gameCode: 'witcher3',
    soundKey: 'W3_REF_LEVEL_UP',
    eventName: 'LEVEL_UP_STINGER',
    soundsetOrBank: 'The Witcher 3 Progression UI',
    gameVersion: 'The Witcher 3 Gameplay UI Recordings',
    title: 'The Witcher 3 — Level Up Stinger (Gameplay Recording)',
    sourceName: 'The Witcher 3 — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'CD PROJEKT RED (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=witcher%203',
    audioUrl: 'https://www.myinstants.com/media/sounds/level-up_MnUK4hY.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'start',
    targetEventHint: 'start',
  },
  {
    sourceId: 'w3-verified-ui-recordings',
    gameCode: 'witcher3',
    soundKey: 'W3_REF_GWENT_CONFIRM',
    eventName: 'GWENT_UI_CONFIRM',
    soundsetOrBank: 'The Witcher 3 Gwent UI',
    gameVersion: 'The Witcher 3 Gameplay UI Recordings',
    title: 'The Witcher 3 — Gwent Confirm UI Click (Gameplay Recording)',
    sourceName: 'The Witcher 3 — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'CD PROJEKT RED (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=witcher%203',
    audioUrl: 'https://www.myinstants.com/media/sounds/gwent-confirm.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'auto',
    targetEventHint: 'ui_select',
  },
  {
    sourceId: 'w3-archive-ost',
    gameCode: 'witcher3',
    soundKey: 'W3_OST_WHISPERS_OF_OXENFURT',
    eventName: 'W3_OST_WHISPERS_OF_OXENFURT',
    soundsetOrBank: 'The Witcher 3 Wild Hunt OST',
    gameVersion: 'The Witcher 3 OST',
    title: "The Witcher 3 OST — Whispers of Oxenfurt (Instrumental Motif)",
    sourceName: 'Internet Archive — The Witcher 3 OST (Sınıf C)',
    sourceAuthor: 'CD PROJEKT RED / Marcin Przybyłowicz',
    pageUrl: 'https://archive.org/details/the-witcher-3-gamerips',
    audioUrl:
      'https://archive.org/download/the-witcher-3-gamerips/High%20Quality%20Gamerips%20of%20The%20Witcher%203%20-%20The%20Wild%20Hunt/The%20Witcher%203%20Wild%20Hunt%20Unofficial%20Tracks/%27Whispers%20of%20Oxenfurt%27%20Instrumental%20Extended.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },
  {
    sourceId: 'w3-archive-ost',
    gameCode: 'witcher3',
    soundKey: 'W3_OST_VELEN_NATURE',
    eventName: 'W3_OST_VELEN_NATURE',
    soundsetOrBank: 'The Witcher 3 Wild Hunt OST',
    gameVersion: 'The Witcher 3 OST',
    title: 'The Witcher 3 OST — Velen Nature Theme (Acoustic Folk Texture)',
    sourceName: 'Internet Archive — The Witcher 3 OST (Sınıf C)',
    sourceAuthor: 'CD PROJEKT RED / Marcin Przybyłowicz',
    pageUrl: 'https://archive.org/details/the-witcher-3-gamerips',
    audioUrl:
      'https://archive.org/download/the-witcher-3-gamerips/High%20Quality%20Gamerips%20of%20The%20Witcher%203%20-%20The%20Wild%20Hunt/The%20Witcher%203%20Wild%20Hunt%20Unofficial%20Tracks/Velen%20Nature%20Theme%20Extended.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'auto',
    targetEventHint: 'break_start',
  },
  {
    sourceId: 'w3-archive-ost',
    gameCode: 'witcher3',
    soundKey: 'W3_OST_KAER_MORHEN',
    eventName: 'W3_OST_KAER_MORHEN',
    soundsetOrBank: 'The Witcher 3 Official OST',
    gameVersion: 'The Witcher 3 Official OST',
    title: 'The Witcher 3 Official OST — 16 Kaer Morhen (Lute & Strings Home Motif)',
    sourceName: 'Internet Archive — The Witcher 3 Official OST (Sınıf C)',
    sourceAuthor: 'CD PROJEKT RED / Marcin Przybyłowicz',
    pageUrl: 'https://archive.org/details/witcher30st',
    audioUrl: 'https://archive.org/download/witcher30st/16%20-%20Kaer%20Morhen.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },
  {
    sourceId: 'w3-archive-ost',
    gameCode: 'witcher3',
    soundKey: 'W3_OST_SPIKEROOG',
    eventName: 'W3_OST_SPIKEROOG',
    soundsetOrBank: 'The Witcher 3 Official OST',
    gameVersion: 'The Witcher 3 Official OST',
    title: 'The Witcher 3 Official OST — 08 Spikeroog (Skellige Harp & Folk Strings)',
    sourceName: 'Internet Archive — The Witcher 3 Official OST (Sınıf C)',
    sourceAuthor: 'CD PROJEKT RED / Marcin Przybyłowicz',
    pageUrl: 'https://archive.org/details/witcher30st',
    audioUrl: 'https://archive.org/download/witcher30st/08%20-%20Spikeroog.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'auto',
    targetEventHint: 'deepfocus_enter',
  },
  {
    sourceId: 'w3-archive-ost',
    gameCode: 'witcher3',
    soundKey: 'W3_OST_AFTER_THE_STORM',
    eventName: 'W3_OST_AFTER_THE_STORM',
    soundsetOrBank: 'The Witcher 3 Official OST',
    gameVersion: 'The Witcher 3 Official OST',
    title: 'The Witcher 3 Official OST — 27 After The Storm (Calm Resolution Motif)',
    sourceName: 'Internet Archive — The Witcher 3 Official OST (Sınıf C)',
    sourceAuthor: 'CD PROJEKT RED / Marcin Przybyłowicz',
    pageUrl: 'https://archive.org/details/witcher30st',
    audioUrl: 'https://archive.org/download/witcher30st/27%20-%20After%20The%20Storm.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'end',
    targetEventHint: 'break_end',
  },
  {
    sourceId: 'w3-archive-ost',
    gameCode: 'witcher3',
    soundKey: 'W3_DLC_BLOOD_AND_WINE',
    eventName: 'W3_DLC_BLOOD_AND_WINE',
    soundsetOrBank: 'The Witcher 3 Blood and Wine OST',
    gameVersion: 'Blood and Wine DLC OST',
    title: 'The Witcher 3: Blood and Wine OST — 01 Blood and Wine (Toussaint Theme)',
    sourceName: 'Internet Archive — Witcher 3 Blood & Wine OST (Sınıf C)',
    sourceAuthor: 'CD PROJEKT RED / Marcin Przybyłowicz',
    pageUrl: 'https://archive.org/details/the-witcher-3-wild-hunt-dlc-blood-and-wine-ost',
    audioUrl:
      'https://archive.org/download/the-witcher-3-wild-hunt-dlc-blood-and-wine-ost/01%20Blood%20and%20Wine.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'start',
    targetEventHint: 'theme_switch',
  },

  // ================= RED DEAD REDEMPTION 2 (Class B Gameplay Recordings + Class C OST & Gamerip) =================
  {
    sourceId: 'rdr2-verified-ui-recordings',
    gameCode: 'rdr2',
    soundKey: 'RDR2_REF_HIGH_HONOR',
    eventName: 'HIGH_HONOR_CHIME',
    soundsetOrBank: 'RDR2 Honor HUD',
    gameVersion: 'RDR2 Gameplay UI Recordings',
    title: 'RDR2 — High Honor Chime (Gameplay Recording)',
    sourceName: 'RDR2 — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'Rockstar Games (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=rdr2',
    audioUrl: 'https://www.myinstants.com/media/sounds/high-honor-rdr2.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },
  {
    sourceId: 'rdr2-verified-ui-recordings',
    gameCode: 'rdr2',
    soundKey: 'RDR2_REF_LOW_HONOR',
    eventName: 'LOW_HONOR_CUE',
    soundsetOrBank: 'RDR2 Honor HUD',
    gameVersion: 'RDR2 Gameplay UI Recordings',
    title: 'RDR2 — Low Honor Cue (Gameplay Recording)',
    sourceName: 'RDR2 — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'Rockstar Games (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=rdr2',
    audioUrl: 'https://www.myinstants.com/media/sounds/rdr2-low-honour-sound.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'auto',
    targetEventHint: 'error',
  },
  {
    sourceId: 'rdr2-verified-ui-recordings',
    gameCode: 'rdr2',
    soundKey: 'RDR2_REF_DEAD_EYE',
    eventName: 'DEAD_EYE_ACTIVATE',
    soundsetOrBank: 'RDR2 Dead Eye Mechanics',
    gameVersion: 'RDR2 Gameplay UI Recordings',
    title: 'RDR2 — Dead Eye Activation Sound (Gameplay Recording)',
    sourceName: 'RDR2 — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'Rockstar Games (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=rdr2',
    audioUrl:
      'https://www.myinstants.com/media/sounds/arthur-morgan-dead-eye-sound-effect-red-dead-redemption-ii-mp3cut-mp3cut.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'start',
    targetEventHint: 'start',
  },
  {
    sourceId: 'rdr2-verified-ui-recordings',
    gameCode: 'rdr2',
    soundKey: 'RDR2_REF_GUITAR_STINGER',
    eventName: 'RDR2_GUITAR_COWBOY_STINGER',
    soundsetOrBank: 'RDR2 Frontier Acoustic Stinger',
    gameVersion: 'RDR2 Gameplay UI Recordings',
    title: 'RDR2 — Western Acoustic Guitar Stinger (Gameplay Recording)',
    sourceName: 'RDR2 — Doğrulanmış Oyun İçi Kayıt (Sınıf B)',
    sourceAuthor: 'Rockstar Games (Referans Kayıt)',
    pageUrl: 'https://www.myinstants.com/en/search/?name=rdr2',
    audioUrl: 'https://www.myinstants.com/media/sounds/guitar-rdr2-cowboy.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'start',
    targetEventHint: 'notification',
  },
  {
    sourceId: 'rdr2-archive-ost',
    gameCode: 'rdr2',
    soundKey: 'RDR2_OST_MOONLIGHT',
    eventName: 'RDR2_OST_MOONLIGHT',
    soundsetOrBank: 'The Music of RDR2 OST',
    gameVersion: 'RDR2 Original Soundtrack',
    title: 'RDR2 OST — Moonlight (Warm Acoustic Guitar/String Texture)',
    sourceName: 'Internet Archive — RDR2 OST (Sınıf C)',
    sourceAuthor: 'Rockstar Games / Woody Jackson',
    pageUrl: 'https://archive.org/details/the-music-of-red-dead-redemption-2',
    audioUrl:
      'https://archive.org/download/the-music-of-red-dead-redemption-2/The%20Music%20of%20Red%20Dead%20Redemption%202/02%20Moonlight.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },
  {
    sourceId: 'rdr2-archive-ost',
    gameCode: 'rdr2',
    soundKey: 'RDR2_OST_MOUNTAIN_FINALE',
    eventName: 'RDR2_OST_MOUNTAIN_FINALE',
    soundsetOrBank: 'The Music of RDR2 OST',
    gameVersion: 'RDR2 Original Soundtrack',
    title: 'RDR2 OST — Mountain Finale (Western Frontier Motif)',
    sourceName: 'Internet Archive — RDR2 OST (Sınıf C)',
    sourceAuthor: 'Rockstar Games / Woody Jackson',
    pageUrl: 'https://archive.org/details/the-music-of-red-dead-redemption-2',
    audioUrl:
      'https://archive.org/download/the-music-of-red-dead-redemption-2/The%20Music%20of%20Red%20Dead%20Redemption%202/04%20Mountain%20Finale.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'start',
    targetEventHint: 'theme_switch',
  },
  {
    sourceId: 'rdr2-archive-ost',
    gameCode: 'rdr2',
    soundKey: 'RDR2_OST_MOUNTAIN_BANJO',
    eventName: 'RDR2_OST_MOUNTAIN_BANJO',
    soundsetOrBank: 'The Music of RDR2 OST',
    gameVersion: 'RDR2 Original Soundtrack',
    title: 'RDR2 OST — Mountain Banjo (Acoustic Pluck Frontier Texture)',
    sourceName: 'Internet Archive — RDR2 OST (Sınıf C)',
    sourceAuthor: 'Rockstar Games / Rhiannon Giddens',
    pageUrl: 'https://archive.org/details/the-music-of-red-dead-redemption-2',
    audioUrl:
      'https://archive.org/download/the-music-of-red-dead-redemption-2/The%20Music%20of%20Red%20Dead%20Redemption%202/09%20Mountain%20Banjo.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'auto',
    targetEventHint: 'break_start',
  },
  {
    sourceId: 'rdr2-archive-ost',
    gameCode: 'rdr2',
    soundKey: 'RDR2_OST_MOUNTAIN_HYMN',
    eventName: 'RDR2_OST_MOUNTAIN_HYMN',
    soundsetOrBank: 'The Music of RDR2 OST',
    gameVersion: 'RDR2 Original Soundtrack',
    title: 'RDR2 OST — Mountain Hymn (Warm Frontier Resolution)',
    sourceName: 'Internet Archive — RDR2 OST (Sınıf C)',
    sourceAuthor: 'Rockstar Games / Rhiannon Giddens',
    pageUrl: 'https://archive.org/details/the-music-of-red-dead-redemption-2',
    audioUrl:
      'https://archive.org/download/the-music-of-red-dead-redemption-2/The%20Music%20of%20Red%20Dead%20Redemption%202/08%20Mountain%20Hymn.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },
  {
    sourceId: 'rdr2-archive-ost',
    gameCode: 'rdr2',
    soundKey: 'RDR2_GAMERIP_COLTER',
    eventName: 'RDR2_GAMERIP_CHAPTER1_COLTER',
    soundsetOrBank: 'RDR2 Official Score Gamerip (100 Tracks)',
    gameVersion: 'RDR2 Gamerip Score (2018)',
    title: 'RDR2 Score Gamerip — 02 Chapter 1 Colter (Short Atmospheric Cue, 33s)',
    sourceName: 'Internet Archive — RDR2 Score Gamerip (Sınıf C)',
    sourceAuthor: 'Rockstar Games / Woody Jackson',
    pageUrl: 'https://archive.org/details/181.-a-kind-and-benevolent-despot-whatever-it-takes-to-survive',
    audioUrl:
      'https://archive.org/download/181.-a-kind-and-benevolent-despot-whatever-it-takes-to-survive/Red%20Dead%20Redemption%20II%20%28PS4%2C%20Windows%2C%20Xbox%20One%29%20%28gamerip%29%20%282018%29/02.%20Chapter%201%20Colter.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'auto',
    targetEventHint: 'deepfocus_enter',
  },
  {
    sourceId: 'rdr2-archive-ost',
    gameCode: 'rdr2',
    soundKey: 'RDR2_GAMERIP_HIDING_OUT',
    eventName: 'RDR2_GAMERIP_HIDING_OUT',
    soundsetOrBank: 'RDR2 Official Score Gamerip (100 Tracks)',
    gameVersion: 'RDR2 Gamerip Score (2018)',
    title: 'RDR2 Score Gamerip — 170 Banking The Old American Art (30s Cue)',
    sourceName: 'Internet Archive — RDR2 Score Gamerip (Sınıf C)',
    sourceAuthor: 'Rockstar Games / Woody Jackson',
    pageUrl: 'https://archive.org/details/181.-a-kind-and-benevolent-despot-whatever-it-takes-to-survive',
    audioUrl:
      'https://archive.org/download/181.-a-kind-and-benevolent-despot-whatever-it-takes-to-survive/Red%20Dead%20Redemption%20II%20%28PS4%2C%20Windows%2C%20Xbox%20One%29%20%28gamerip%29%20%282018%29/170.%20Banking%20The%20Old%20American%20Art%20%28Hiding%20Out%29.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'start',
    targetEventHint: 'start',
  },
  {
    sourceId: 'rdr2-archive-ost',
    gameCode: 'rdr2',
    soundKey: 'RDR2_GAMERIP_FRIENDS',
    eventName: 'RDR2_GAMERIP_FRIENDS_LOW_PLACES',
    soundsetOrBank: 'RDR2 Official Score Gamerip (100 Tracks)',
    gameVersion: 'RDR2 Gamerip Score (2018)',
    title: 'RDR2 Score Gamerip — 113 Friends In Very Low Places (46s Cue)',
    sourceName: 'Internet Archive — RDR2 Score Gamerip (Sınıf C)',
    sourceAuthor: 'Rockstar Games / Woody Jackson',
    pageUrl: 'https://archive.org/details/181.-a-kind-and-benevolent-despot-whatever-it-takes-to-survive',
    audioUrl:
      'https://archive.org/download/181.-a-kind-and-benevolent-despot-whatever-it-takes-to-survive/Red%20Dead%20Redemption%20II%20%28PS4%2C%20Windows%2C%20Xbox%20One%29%20%28gamerip%29%20%282018%29/113.%20Friends%20In%20Very%20Low%20Places.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    licenseInfo: 'PROPRIETARY_OST_REFERENCE (Yalnızca Referans / Müzikal Doku)',
    targetCategoryHint: 'end',
    targetEventHint: 'break_end',
  },

  // ================= DEATH STRANDING 2 (Class B Direct DS2 Recordings — NO DS1 mixing!) =================
  {
    sourceId: 'ds2-archive-magellan-jingles',
    gameCode: 'ds2',
    soundKey: 'DS2_MAGELLAN_01',
    eventName: 'DHV_MAGELLAN_HORN_ORIGINAL',
    soundsetOrBank: 'DS2 DHV Magellan Jingles',
    gameVersion: 'Death Stranding 2: On The Beach',
    title: 'DS2 — DHV Magellan Horn Jingle Original (Class B Recording)',
    sourceName: 'Death Stranding 2 — DHV Magellan Jingles (Sınıf B)',
    sourceAuthor: 'Kojima Productions / Sony Interactive Entertainment (Referans)',
    pageUrl: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
    audioUrl: 'https://archive.org/download/dhv-magellan-horn-jingle-sounds/01_DHVMagellanHorn_Original.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'start',
    targetEventHint: 'start',
  },
  {
    sourceId: 'ds2-archive-magellan-jingles',
    gameCode: 'ds2',
    soundKey: 'DS2_MAGELLAN_02',
    eventName: 'DHV_MAGELLAN_HORN_CLEANED',
    soundsetOrBank: 'DS2 DHV Magellan Jingles',
    gameVersion: 'Death Stranding 2: On The Beach',
    title: 'DS2 — DHV Magellan Horn Cleaned Signal (Class B Recording)',
    sourceName: 'Death Stranding 2 — DHV Magellan Jingles (Sınıf B)',
    sourceAuthor: 'Kojima Productions / Sony Interactive Entertainment (Referans)',
    pageUrl: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
    audioUrl: 'https://archive.org/download/dhv-magellan-horn-jingle-sounds/02_DHVMagellanHorn_Cleaned.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'start',
    targetEventHint: 'start',
  },
  {
    sourceId: 'ds2-archive-magellan-jingles',
    gameCode: 'ds2',
    soundKey: 'DS2_MAGELLAN_03',
    eventName: 'DHV_MAGELLAN_HORN_IDLE',
    soundsetOrBank: 'DS2 DHV Magellan Jingles',
    gameVersion: 'Death Stranding 2: On The Beach',
    title: 'DS2 — DHV Magellan Horn Idle Tone (Class B Recording)',
    sourceName: 'Death Stranding 2 — DHV Magellan Jingles (Sınıf B)',
    sourceAuthor: 'Kojima Productions / Sony Interactive Entertainment (Referans)',
    pageUrl: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
    audioUrl: 'https://archive.org/download/dhv-magellan-horn-jingle-sounds/03_DHVMagellanHorn_Idle.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'auto',
    targetEventHint: 'break_start',
  },
  {
    sourceId: 'ds2-archive-magellan-jingles',
    gameCode: 'ds2',
    soundKey: 'DS2_MAGELLAN_04',
    eventName: 'DHV_MAGELLAN_HORN_HEAVY',
    soundsetOrBank: 'DS2 DHV Magellan Jingles',
    gameVersion: 'Death Stranding 2: On The Beach',
    title: 'DS2 — DHV Magellan Horn Heavy Resonance (Class B Recording)',
    sourceName: 'Death Stranding 2 — DHV Magellan Jingles (Sınıf B)',
    sourceAuthor: 'Kojima Productions / Sony Interactive Entertainment (Referans)',
    pageUrl: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
    audioUrl: 'https://archive.org/download/dhv-magellan-horn-jingle-sounds/04_DHVMagellanHorn_Heavy.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'auto',
    targetEventHint: 'theme_switch',
  },
  {
    sourceId: 'ds2-archive-magellan-jingles',
    gameCode: 'ds2',
    soundKey: 'DS2_MAGELLAN_05',
    eventName: 'DHV_MAGELLAN_HORN_ROTATE',
    soundsetOrBank: 'DS2 DHV Magellan Jingles',
    gameVersion: 'Death Stranding 2: On The Beach',
    title: 'DS2 — DHV Magellan Horn Rotate Signal (Class B Recording)',
    sourceName: 'Death Stranding 2 — DHV Magellan Jingles (Sınıf B)',
    sourceAuthor: 'Kojima Productions / Sony Interactive Entertainment (Referans)',
    pageUrl: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
    audioUrl: 'https://archive.org/download/dhv-magellan-horn-jingle-sounds/05_DHVMagellanHorn_Rotate.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'auto',
    targetEventHint: 'deepfocus_enter',
  },
  {
    sourceId: 'ds2-archive-magellan-jingles',
    gameCode: 'ds2',
    soundKey: 'DS2_MAGELLAN_06',
    eventName: 'DHV_MAGELLAN_HORN_RISE',
    soundsetOrBank: 'DS2 DHV Magellan Jingles',
    gameVersion: 'Death Stranding 2: On The Beach',
    title: 'DS2 — DHV Magellan Horn Rise Cue (Class B Recording)',
    sourceName: 'Death Stranding 2 — DHV Magellan Jingles (Sınıf B)',
    sourceAuthor: 'Kojima Productions / Sony Interactive Entertainment (Referans)',
    pageUrl: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
    audioUrl: 'https://archive.org/download/dhv-magellan-horn-jingle-sounds/06_DHVMagellanHorn_Rise.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'start',
    targetEventHint: 'notification',
  },
  {
    sourceId: 'ds2-archive-magellan-jingles',
    gameCode: 'ds2',
    soundKey: 'DS2_MAGELLAN_07',
    eventName: 'DHV_MAGELLAN_HORN_SUBMERGE',
    soundsetOrBank: 'DS2 DHV Magellan Jingles',
    gameVersion: 'Death Stranding 2: On The Beach',
    title: 'DS2 — DHV Magellan Horn Submerge Resolve (Class B Recording)',
    sourceName: 'Death Stranding 2 — DHV Magellan Jingles (Sınıf B)',
    sourceAuthor: 'Kojima Productions / Sony Interactive Entertainment (Referans)',
    pageUrl: 'https://archive.org/details/dhv-magellan-horn-jingle-sounds',
    audioUrl: 'https://archive.org/download/dhv-magellan-horn-jingle-sounds/07_DHVMagellanHorn_Submerge.mp3',
    originType: 'original_game',
    sourceClass: 'B',
    licenseInfo: 'PROPRIETARY_GAME_AUDIO_REFERENCE (Yalnızca Referans / Kişisel Dinleme)',
    targetCategoryHint: 'end',
    targetEventHint: 'end',
  },
];

async function fetchVerifiedReferenceCandidates(
  gameCode: Exclude<GameCode, 'cyberpunk' | 'paper'>,
  candidatesDir: string,
  options: {
    existingIds?: string[];
    existingRefIds?: string[];
    existingHashes?: Set<string>;
    existingSoundIds?: Set<string>;
    signal?: AbortSignal;
  }
): Promise<{
  candidates: CandidateAudio[];
  discoveredEvents: DiscoveredGameEvent[];
  unreachableSources: UnreachableSourceRecord[];
  countsBySourceId: Record<string, { ok: number; fail: number }>;
}> {
  const seeds = VERIFIED_REFERENCE_AUDIO_SEEDS.filter((s) => s.gameCode === gameCode);
  const usedIds = [...(options.existingIds ?? [])];
  const usedRefIds = [...(options.existingRefIds ?? [])];
  const seenSha = new Set<string>(options.existingHashes ?? []);
  const seenSoundIds = new Set<string>(options.existingSoundIds ?? []);
  const candidates: CandidateAudio[] = [];
  const discoveredEvents: DiscoveredGameEvent[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  const countsBySourceId: Record<string, { ok: number; fail: number }> = {};

  await fs.mkdir(candidatesDir, { recursive: true });

  for (const seed of seeds) {
    if (options.signal?.aborted) break;
    if (seed.sourceClass!=='C' && !/song|music|guitar|jingle|ost\b/i.test(seed.title+' '+seed.audioUrl) && !countsBySourceId[seed.sourceId]) {
      countsBySourceId[seed.sourceId] = { ok: 0, fail: 0 };
    }

    const pushEvent = (previewVerified: boolean) => {
      discoveredEvents.push({
        eventKey: `${seed.gameCode}:ref:${seed.soundKey}`,
        gameCode: seed.gameCode,
        sourceId: seed.sourceId,
        eventName: seed.eventName,
        soundHashId: seed.soundKey,
        soundsetOrBank: seed.soundsetOrBank,
        tags: [
          seed.sourceClass === 'B' ? 'class_b_gameplay_recording' : 'class_c_original_soundtrack',
          previewVerified?'audio_decoded':'metadata_only',
        ],
        mappedEventHint: seed.targetEventHint === 'auto' ? undefined : seed.targetEventHint,
        previewAudioUrl: previewVerified?seed.audioUrl:undefined,
        previewVerified,
        gameVersion: seed.gameVersion,
        originNote: 'original_game_event',
        discoveredAt: new Date().toISOString(),
      });
    };

    // Index music as metadata only. Audio editing uses files supplied by the user.
    if (seed.sourceClass === 'C' || /song|music|guitar|jingle|ost\b/i.test(seed.title+' '+seed.audioUrl)) {
      discoveredEvents.push({eventKey:seed.gameCode+':meta:'+seed.soundKey,gameCode,sourceId:seed.sourceId,
        eventName:seed.eventName,tags:['metadata_only'],soundsetOrBank:seed.soundsetOrBank,
        discoveredAt:new Date().toISOString(),originNote:'original_game_event',previewVerified:false});
      continue;
    }
    if (seenSoundIds.has(seed.soundKey)) {
      pushEvent(true);
      continue;
    }

    try {
      const res = await safeFetch(seed.audioUrl, 25000, options.signal);
      if (!res.ok) {
        countsBySourceId[seed.sourceId].fail++;
        pushEvent(false);
        unreachableSources.push({
          id: crypto.randomUUID(),
          gameCode: seed.gameCode,
          sourceName: seed.title,
          url: seed.audioUrl,
          originType: seed.originType,
          accessType: 'AUDIO_PREVIEW',
          reason: `HTTP ${res.status} döndü.`,
          rightsNote: seed.licenseInfo,
          checkedAt: new Date().toISOString(),
        });
        continue;
      }

      const buf = Buffer.from(await res.arrayBuffer());
      const binCheck = verifyBinaryAudioBuffer(buf, res.headers.get('content-type') || undefined);
      if (!binCheck.valid) {
        countsBySourceId[seed.sourceId].fail++;
        pushEvent(false);
        continue;
      }
      if (seenSha.has(binCheck.sha256)) {
        seenSoundIds.add(seed.soundKey);
        pushEvent(true);
        continue;
      }

      const cid = allocateNextCandidateId(seed.gameCode, usedIds);
      const refId = allocateNextReferenceId(usedRefIds);
      const ext = binCheck.detectedFormat === 'ogg' ? 'ogg' : binCheck.detectedFormat === 'wav' ? 'wav' : 'mp3';
      const storedFilename = sanitizeFilename(`${cid}_${seed.soundKey}.${ext}`);
      const storedPath = path.join(candidatesDir, storedFilename);
      await fs.writeFile(storedPath, buf);

      try {
        const probe = await probeAudioFile(storedPath);
        const pcm = await decodeToFloat32Pcm(storedPath, probe.sampleRateHz, probe.channels, options.signal);
        const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));
        if (dsp.isSilent || dsp.hasNaN) {
          await fs.unlink(storedPath).catch(() => {});
          countsBySourceId[seed.sourceId].fail++;
          pushEvent(false);
          continue;
        }

        seenSha.add(binCheck.sha256);
        seenSoundIds.add(seed.soundKey);
        usedIds.push(cid);
        usedRefIds.push(refId);
        countsBySourceId[seed.sourceId].ok++;
        pushEvent(true);

        const mimeType =
          ext === 'ogg' ? 'audio/ogg' : ext === 'wav' ? 'audio/wav' : 'audio/mpeg';

        candidates.push({
          id: cid,
          gameCode: seed.gameCode,
          targetCategoryHint: seed.targetCategoryHint,
          targetEventHint: seed.targetEventHint,
          originType: seed.originType,
          sourceClass: seed.sourceClass,
          isReference: true,
          referenceId: refId,
          gameEventName: seed.eventName,
          gameSoundHashId: seed.soundKey,
          sha256: binCheck.sha256,
          magicFormat: binCheck.detectedFormat,
          sourceFormat: formatSourceAudioFormat(probe, false),
          isPreview: false,
          sourceName: seed.sourceName,
          sourceTitle: seed.title,
          sourceAuthor: seed.sourceAuthor,
          sourceUrl: seed.pageUrl,
          audioDownloadUrl: seed.audioUrl,
          licenseInfo: seed.licenseInfo,
          licenseVerified: false, // Honest separation: proprietary Class B/C reference != commercial open license
          originalFilename: path.basename(new URL(seed.audioUrl).pathname) || storedFilename,
          storedFilename,
          mimeType,
          fileSizeBytes: buf.byteLength,
          dsp,
          segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 2),
          status: 'collected',
          createdAt: new Date().toISOString(),
        });
      } catch {
        await fs.unlink(storedPath).catch(() => {});
        countsBySourceId[seed.sourceId].fail++;
        pushEvent(false);
      }
    } catch (err) {
      countsBySourceId[seed.sourceId].fail++;
      pushEvent(false);
      unreachableSources.push({
        id: crypto.randomUUID(),
        gameCode: seed.gameCode,
        sourceName: seed.title,
        url: seed.audioUrl,
        originType: seed.originType,
        accessType: 'AUDIO_PREVIEW',
        reason: err instanceof Error ? err.message : 'Referans ses indirilemedi.',
        rightsNote: seed.licenseInfo,
        checkedAt: new Date().toISOString(),
      });
    }
  }

  return { candidates, discoveredEvents, unreachableSources, countsBySourceId };
}

/**
 * Live Paper direct CC0 source adapter:
 * 1) Real organic page-turn / paper CC0 files from LaSonotheque (direct WAV/MP3) -> Class B REF
 * 2) Real CC0 tactile UI archive from OpenGameArt (Kenney Interface Sounds ZIP)
 * Strictly verifies magic bytes, SHA-256 deduplication, and FFprobe PCM non-silence,
 * AND records verified DiscoveredGameEvent records for every real CC0 audio file.
 */
export async function fetchPaperDirectCc0Sources(
  candidatesDir: string,
  options: {
    existingIds?: string[];
    existingRefIds?: string[];
    existingHashes?: Set<string>;
    maxFiles?: number;
    signal?: AbortSignal;
  } = {}
): Promise<{
  candidates: CandidateAudio[];
  discoveredEvents: DiscoveredGameEvent[];
  verifiedAudioCount: number;
  failedDownloadCount: number;
  unreachableSources: UnreachableSourceRecord[];
}> {
  const usedIds = [...(options.existingIds ?? [])];
  const usedRefIds = [...(options.existingRefIds ?? [])];
  const seenSha = new Set<string>(options.existingHashes ?? []);
  const maxFiles = options.maxFiles ?? 10;
  const candidates: CandidateAudio[] = [];
  const discoveredEvents: DiscoveredGameEvent[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  let verifiedAudioCount = 0;
  let failedDownloadCount = 0;

  await fs.mkdir(candidatesDir, { recursive: true });

  // 1. LaSonotheque verified CC0 organic paper foley downloads
  const lasonoItems: Array<{
    id: string;
    eventName: string;
    title: string;
    pageUrl: string;
    audioUrl: string;
    eventHint: SoundEventId;
  }> = [
    {
      id: '0164',
      eventName: 'PAPER_PAGE_TURN_OPEN_0164',
      title: 'Page Qui Tourne (Organic Page Turn #0164)',
      pageUrl: 'https://lasonotheque.org/page-qui-tourne-s0164.html',
      audioUrl: 'https://lasonotheque.org/UPLOAD/mp3/0164.mp3',
      eventHint: 'ui_open',
    },
    {
      id: '0362',
      eventName: 'PAPER_PAGE_TURN_CLOSE_0362',
      title: 'Grande Page Qui Tourne (Large Page Turn #0362)',
      pageUrl: 'https://lasonotheque.org/grande-page-qui-tourne-1-s0362.html',
      audioUrl: 'https://lasonotheque.org/UPLOAD/mp3/0362.mp3',
      eventHint: 'ui_close',
    },
    {
      id: '2212',
      eventName: 'PAPER_PAGE_TAB_CRISP_2212',
      title: 'Pages Turn Crisp (#2212)',
      pageUrl: 'https://lasonotheque.org/pages-qu-on-tourne-5-s2212.html',
      audioUrl: 'https://lasonotheque.org/UPLOAD/mp3/2212.mp3',
      eventHint: 'ui_tab',
    },
  ];

  for (const item of lasonoItems) {
    // Always register verified event entry (and mark previewVerified if downloaded/already hashed)
    const addPaperEvent = (previewVerified: boolean) => {
      discoveredEvents.push({
        eventKey: `paper:lasono:${item.id}`,
        gameCode: 'paper',
        sourceId: 'paper-lasonotheque-page',
        eventName: item.eventName,
        soundHashId: `LS-${item.id}`,
        soundsetOrBank: 'LaSonotheque CC0 Foley',
        tags: ['cc0_public_domain', 'organic_paper_foley'],
        mappedEventHint: item.eventHint,
        previewAudioUrl: item.audioUrl,
        previewVerified,
        gameVersion: 'CC0 Direct Foley',
        originNote: 'original_game_event',
        discoveredAt: new Date().toISOString(),
      });
    };

    if (candidates.length >= maxFiles || options.signal?.aborted) break;
    try {
      const res = await safeFetch(item.audioUrl, 12000, options.signal);
      if (!res.ok) {
        failedDownloadCount++;
        addPaperEvent(false);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const binCheck = verifyBinaryAudioBuffer(buf, res.headers.get('content-type') || undefined);
      if (!binCheck.valid) {
        failedDownloadCount++;
        addPaperEvent(false);
        continue;
      }
      if (seenSha.has(binCheck.sha256)) {
        addPaperEvent(true);
        continue;
      }

      const cid = allocateNextCandidateId('paper', usedIds);
      const storedFilename = sanitizeFilename(`${cid}_lasono_${item.id}.mp3`);
      const storedPath = path.join(candidatesDir, storedFilename);
      await fs.writeFile(storedPath, buf);

      try {
        const probe = await probeAudioFile(storedPath);
        const pcm = await decodeToFloat32Pcm(storedPath, probe.sampleRateHz, probe.channels, options.signal);
        const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));
        if (dsp.isSilent || dsp.hasNaN) {
          await fs.unlink(storedPath).catch(() => {});
          failedDownloadCount++;
          addPaperEvent(false);
          continue;
        }
        const refId = allocateNextReferenceId(usedRefIds);
        seenSha.add(binCheck.sha256);
        usedIds.push(cid);
        usedRefIds.push(refId);
        verifiedAudioCount++;
        addPaperEvent(true);
        candidates.push({
          id: cid,
          gameCode: 'paper',
          targetCategoryHint: 'auto',
          targetEventHint: item.eventHint,
          originType: 'licensed_alternative',
          sourceClass: 'B',
          isReference: true,
          referenceId: refId,
          gameEventName: item.eventName,
          gameSoundHashId: `LS-${item.id}`,
          sha256: binCheck.sha256,
          magicFormat: binCheck.detectedFormat,
          sourceFormat: formatSourceAudioFormat(probe, false),
          isPreview: false,
          sourceName: 'LaSonotheque (CC0)',
          sourceTitle: item.title,
          sourceAuthor: 'Joseph SARDIN',
          sourceUrl: item.pageUrl,
          audioDownloadUrl: item.audioUrl,
          licenseInfo: 'Creative Commons 0 (Public Domain)',
          licenseVerified: true,
          originalFilename: `${item.id}.mp3`,
          storedFilename,
          mimeType: 'audio/mpeg',
          fileSizeBytes: buf.byteLength,
          dsp,
          segments: computeOverlappingWindows(dsp.durationSec, 10, 2, 2),
          status: 'collected',
          createdAt: new Date().toISOString(),
        });
      } catch {
        await fs.unlink(storedPath).catch(() => {});
        failedDownloadCount++;
        addPaperEvent(false);
      }
    } catch (err) {
      failedDownloadCount++;
      addPaperEvent(false);
      unreachableSources.push({
        id: crypto.randomUUID(),
        gameCode: 'paper',
        sourceName: `LaSonotheque — ${item.title}`,
        url: item.audioUrl,
        originType: 'licensed_alternative',
        accessType: 'DIRECT_AUDIO',
        reason: err instanceof Error ? err.message : 'İndirme başarısız.',
        rightsNote: 'LaSonotheque CC0',
        checkedAt: new Date().toISOString(),
      });
    }
  }

  // 2. OpenGameArt Kenney Interface Sounds CC0 ZIP (tactile soft clicks, ticks, back, error, confirmation)
  if (!options.signal?.aborted) {
    const zipUrl = 'https://opengameart.org/sites/default/files/kenney_interfaceSounds.zip';
    try {
      const res = await safeFetch(zipUrl, 15000, options.signal);
      if (res.ok) {
        const zipBuf = Buffer.from(await res.arrayBuffer());
        const zip = new AdmZip(zipBuf);
        const preferredNames: Array<{ pattern: RegExp; hint: SoundEventId; eventLabel: string }> = [
          { pattern: /click_001\.ogg$/i, hint: 'ui_click', eventLabel: 'KENNEY_CLICK_001' },
          { pattern: /select_001\.ogg$/i, hint: 'ui_select', eventLabel: 'KENNEY_SELECT_001' },
          { pattern: /back_001\.ogg$/i, hint: 'ui_close', eventLabel: 'KENNEY_BACK_001' },
          { pattern: /switch_001\.ogg$/i, hint: 'ui_toggle_on', eventLabel: 'KENNEY_SWITCH_ON_001' },
          { pattern: /switch_002\.ogg$/i, hint: 'ui_toggle_off', eventLabel: 'KENNEY_SWITCH_OFF_002' },
          { pattern: /tick_001\.ogg$/i, hint: 'ui_slider', eventLabel: 'KENNEY_TICK_001' },
          { pattern: /error_001\.ogg$/i, hint: 'error', eventLabel: 'KENNEY_ERROR_001' },
          { pattern: /confirmation_001\.ogg$/i, hint: 'ui_save', eventLabel: 'KENNEY_CONFIRMATION_001' },
        ];

        for (const pref of preferredNames) {
          const entry = zip
            .getEntries()
            .find((e) => !e.isDirectory && pref.pattern.test(e.entryName));
          if (!entry) continue;

          const data = entry.getData();
          const binCheck = verifyBinaryAudioBuffer(data, 'audio/ogg');
          if (!binCheck.valid) continue;

          const addKenneyEvent = (previewVerified: boolean) => {
            discoveredEvents.push({
              eventKey: `paper:kenney:${pref.eventLabel}`,
              gameCode: 'paper',
              sourceId: 'paper-oga-kenney',
              eventName: pref.eventLabel,
              soundHashId: binCheck.sha256.slice(0, 8),
              soundsetOrBank: 'Kenney Interface Sounds (CC0)',
              tags: ['cc0_public_domain', 'kenney_interface_ogg'],
              mappedEventHint: pref.hint,
              previewAudioUrl: zipUrl,
              previewVerified,
              gameVersion: 'Kenney Interface CC0',
              originNote: 'original_game_event',
              discoveredAt: new Date().toISOString(),
            });
          };

          if (seenSha.has(binCheck.sha256)) {
            addKenneyEvent(true);
            continue;
          }
          if (candidates.length >= maxFiles) {
            addKenneyEvent(false);
            continue;
          }

          const cid = allocateNextCandidateId('paper', usedIds);
          const baseName = path.basename(entry.entryName);
          const storedFilename = sanitizeFilename(`${cid}_kenney_${baseName}`);
          const storedPath = path.join(candidatesDir, storedFilename);
          await fs.writeFile(storedPath, data);

          try {
            const probe = await probeAudioFile(storedPath);
            const pcm = await decodeToFloat32Pcm(storedPath, probe.sampleRateHz, probe.channels, options.signal);
            const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));
            if (dsp.isSilent || dsp.hasNaN) {
              await fs.unlink(storedPath).catch(() => {});
              continue;
            }
            seenSha.add(binCheck.sha256);
            usedIds.push(cid);
            verifiedAudioCount++;
            addKenneyEvent(true);
            candidates.push({
              id: cid,
              gameCode: 'paper',
              targetCategoryHint: 'auto',
              targetEventHint: pref.hint,
              originType: 'licensed_alternative',
              sourceClass: 'D',
              sha256: binCheck.sha256,
              magicFormat: binCheck.detectedFormat,
              sourceFormat: formatSourceAudioFormat(probe, false),
              isPreview: false,
              sourceName: 'Kenney.nl / OpenGameArt (CC0)',
              sourceTitle: `Kenney Interface — ${path.parse(baseName).name}`,
              sourceAuthor: 'Kenney.nl',
              sourceUrl: 'https://opengameart.org/content/interface-sounds',
              audioDownloadUrl: zipUrl,
              licenseInfo: 'Creative Commons 0 (Public Domain)',
              licenseVerified: true,
              originalFilename: baseName,
              storedFilename,
              mimeType: 'audio/ogg',
              fileSizeBytes: data.byteLength,
              dsp,
              segments: computeOverlappingWindows(dsp.durationSec, 10, 2, 1),
              status: 'collected',
              createdAt: new Date().toISOString(),
            });
          } catch {
            await fs.unlink(storedPath).catch(() => {});
          }
        }
      }
    } catch (err) {
      failedDownloadCount++;
      unreachableSources.push({
        id: crypto.randomUUID(),
        gameCode: 'paper',
        sourceName: 'OpenGameArt — Kenney Interface Sounds ZIP',
        url: zipUrl,
        originType: 'licensed_alternative',
        accessType: 'DOWNLOADABLE_ARCHIVE',
        reason: err instanceof Error ? err.message : 'ZIP arşivi indirilemedi.',
        rightsNote: 'Kenney CC0',
        checkedAt: new Date().toISOString(),
      });
    }
  }

  return { candidates, discoveredEvents, verifiedAudioCount, failedDownloadCount, unreachableSources };
}

/**
 * Runs dedicated per-game priority source verification & authentic event/audio discovery.
 * NEVER fabricates results and NEVER auto-fills missing original game assets with generic Freesound results.
 */
export async function runThemePrioritySourceAdapter(
  gameCode: GameCode,
  candidatesDir: string,
  registry: SourceRegistryEntry[],
  options: {
    existingIds?: string[];
    existingRefIds?: string[];
    existingHashes?: Set<string>;
    existingSoundIds?: Set<string>;
    fetchReferencePreviews?: boolean;
    signal?: AbortSignal;
  } = {}
): Promise<{
  updatedRegistry: SourceRegistryEntry[];
  discoveredEvents: DiscoveredGameEvent[];
  acquiredCandidates: CandidateAudio[];
  unreachableSources: UnreachableSourceRecord[];
  summary: string;
}> {
  const updatedRegistry = registry.map((entry) => ({ ...entry }));
  const now = new Date().toISOString();
  const discoveredEvents: DiscoveredGameEvent[] = [];
  const acquiredCandidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  let summary = '';

  const updateEntry = (sourceId: string, patch: Partial<SourceRegistryEntry>) => {
    const idx = updatedRegistry.findIndex((e) => e.sourceId === sourceId);
    if (idx >= 0) {
      updatedRegistry[idx] = { ...updatedRegistry[idx], ...patch, verifiedAt: now };
    }
  };

  if (gameCode === 'cyberpunk') {
    const res = await queryCyberpunkSoundDb(candidatesDir, {
      maxPreviewDownloads: options.fetchReferencePreviews === false ? 0 : 8,
      existingIds: options.existingIds,
      existingRefIds: options.existingRefIds,
      existingHashes: options.existingHashes,
      existingSoundIds: options.existingSoundIds,
      signal: options.signal,
    });
    discoveredEvents.push(...res.discoveredEvents);
    acquiredCandidates.push(...res.referenceCandidates);
    unreachableSources.push(...res.unreachableSources);
    updateEntry('cp-sounddb-api', {
      gameVersion: res.gameVersion,
      acquisitionStatus: res.discoveredEvents.length?'verified_live':'unavailable',
      verifiedAudioCount: res.verifiedAudioCount,
      failedDownloadCount: res.failedDownloadCount,
    });
    summary = `Cyberpunk 2077 SoundDB (v${res.gameVersion}): ${res.discoveredEvents.length} gerçek oyun olayı doğrulandı, ${res.referenceCandidates.length} doğrulanmış OggS referans önizlemesi (Sınıf A — yalnızca referans) havuza eklendi.`;
  } else if (gameCode === 'gta6') {
    let explorerNote = '';
    try {
      const res = await probeGta6Explorer(options.signal);
      discoveredEvents.push(...res.discoveredEvents);
      updateEntry('gta6-six-mics-sounds', {
        accessType: res.requiresAccount ? 'LOGIN_REQUIRED' : 'EVENT_DATABASE',
        requiresAccount: res.requiresAccount,
        gameVersion: `GTA VI Explorer (${res.totalCatalogItems} UI Kaydı)`,
        acquisitionStatus: res.reachable ? 'verified_live' : 'unavailable',
        failureReason: res.note,
      });
      explorerNote = `${res.totalCatalogItems} gömülü UI kaydından ${res.totalUniqueTuples} gerçek [SOUNDSET, EVENT] çifti doğrulandı (oynatıcı nodownload modunda olduğundan ham UI indirilmez)`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erişilemedi';
      updateEntry('gta6-six-mics-sounds', { acquisitionStatus: 'error', failureReason: msg });
      explorerNote = `GTA VI Explorer erişim hatası: ${msg}`;
    }

    if (options.fetchReferencePreviews !== false) {
      const refRes = await fetchVerifiedReferenceCandidates('gta6', candidatesDir, {
        existingIds: options.existingIds,
        existingRefIds: options.existingRefIds,
        existingHashes: options.existingHashes,
        existingSoundIds: options.existingSoundIds,
        signal: options.signal,
      });
      discoveredEvents.push(...refRes.discoveredEvents);
      acquiredCandidates.push(...refRes.candidates);
      unreachableSources.push(...refRes.unreachableSources);
      for (const [sid, counts] of Object.entries(refRes.countsBySourceId)) {
        updateEntry(sid, {
          acquisitionStatus: counts.ok?'verified_live':'unavailable',
          verifiedAudioCount: counts.ok,
          failedDownloadCount: counts.fail,
        });
      }
    }
    summary = `GTA 6: ${explorerNote}; ${acquiredCandidates.length} erişilebilir ses adayı (Sınıf C — yalnızca referans) işlendi.`;
  } else if (gameCode === 'rdr2') {
    let luaEventsCount = 0;
    try {
      const res = await fetchRdr2FrontendSoundsets(options.signal);
      discoveredEvents.push(...res.discoveredEvents);
      luaEventsCount = res.discoveredEvents.length;
      updateEntry('rdr2-femga-soundsets', {
        acquisitionStatus: 'verified_live',
        notes: `Canlı doğrulandı: femga/rdr3_discoveries (${res.lineCount} satır frontend_soundsets.lua + soundsets.lua + music_events.lua) içinden ${res.discoveredEvents.length} gerçek RDR2 olayı çıkarıldı.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erişilemedi';
      updateEntry('rdr2-femga-soundsets', { acquisitionStatus: 'error', failureReason: msg });
    }

    if (options.fetchReferencePreviews !== false) {
      const refRes = await fetchVerifiedReferenceCandidates('rdr2', candidatesDir, {
        existingIds: options.existingIds,
        existingRefIds: options.existingRefIds,
        existingHashes: options.existingHashes,
        existingSoundIds: options.existingSoundIds,
        signal: options.signal,
      });
      discoveredEvents.push(...refRes.discoveredEvents);
      acquiredCandidates.push(...refRes.candidates);
      unreachableSources.push(...refRes.unreachableSources);
      for (const [sid, counts] of Object.entries(refRes.countsBySourceId)) {
        updateEntry(sid, {
          acquisitionStatus: counts.ok?'verified_live':'unavailable',
          verifiedAudioCount: counts.ok,
          failedDownloadCount: counts.fail,
        });
      }
    }
    summary = `RDR2: ${luaEventsCount} soundset olayı ve ${acquiredCandidates.length} doğrulanmış orijinal kayıt/OST referansı (Sınıf B/C — yalnızca referans) işlendi.`;
  } else if (gameCode === 'eldenring') {
    let wwiseEventsCount = 0;
    try {
      const res = await fetchEldenRingWwiseEvents(options.signal);
      discoveredEvents.push(...res.discoveredEvents);
      wwiseEventsCount = res.discoveredEvents.length;
      updateEntry('er-yonder-wwise', {
        acquisitionStatus: res.yonderReachable ? 'verified_live' : 'verified_metadata_only',
        notes: `Canlı doğrulandı: Yonder Wwise olay şeması (Play_f/s/m/v) doğrulandı.`,
      });
      updateEntry('er-rewwise', {
        acquisitionStatus: 'verified_live',
        notes: `Canlı doğrulandı: rewwise/default_dictionary.txt (${res.totalDictionaryLines} satır) içinden ${res.discoveredEvents.length} gerçek Play_f*/Stop_f*/FE_*/Play_s* Wwise olayı çıkarıldı.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erişilemedi';
      updateEntry('er-yonder-wwise', { acquisitionStatus: 'error', failureReason: msg });
      updateEntry('er-rewwise', { acquisitionStatus: 'error', failureReason: msg });
    }

    if (options.fetchReferencePreviews !== false) {
      const refRes = await fetchVerifiedReferenceCandidates('eldenring', candidatesDir, {
        existingIds: options.existingIds,
        existingRefIds: options.existingRefIds,
        existingHashes: options.existingHashes,
        existingSoundIds: options.existingSoundIds,
        signal: options.signal,
      });
      discoveredEvents.push(...refRes.discoveredEvents);
      acquiredCandidates.push(...refRes.candidates);
      unreachableSources.push(...refRes.unreachableSources);
      for (const [sid, counts] of Object.entries(refRes.countsBySourceId)) {
        updateEntry(sid, {
          acquisitionStatus: counts.ok?'verified_live':'unavailable',
          verifiedAudioCount: counts.ok,
          failedDownloadCount: counts.fail,
        });
      }
    }
    summary = `Elden Ring: ${wwiseEventsCount} Wwise olay kimliği ve ${acquiredCandidates.length} doğrulanmış oyun içi kayıt/OST referansı (Sınıf B/C — yalnızca referans) havuza eklendi.`;
  } else if (gameCode === 'witcher3') {
    let wwiseVersion = 'W3 REDkit / Wwise';
    let redkitEventsCount = 0;
    try {
      const res = await fetchWitcher3AudioRegistry(options.signal);
      discoveredEvents.push(...res.discoveredEvents);
      wwiseVersion = res.wwiseVersion;
      redkitEventsCount = res.discoveredEvents.length;
      updateEntry('w3-redkit-audio', {
        acquisitionStatus: 'verified_live',
        gameVersion: res.wwiseVersion,
        notes: `Canlı doğrulandı: CDPR REDkit Confluence REST API üzerinden ${res.discoveredEvents.length} Wwise/REDkit ses kancası (${res.relatedPagesCount} ilgili sayfa) çıkarıldı.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erişilemedi';
      updateEntry('w3-redkit-audio', { acquisitionStatus: 'error', failureReason: msg });
    }

    if (options.fetchReferencePreviews !== false) {
      const refRes = await fetchVerifiedReferenceCandidates('witcher3', candidatesDir, {
        existingIds: options.existingIds,
        existingRefIds: options.existingRefIds,
        existingHashes: options.existingHashes,
        existingSoundIds: options.existingSoundIds,
        signal: options.signal,
      });
      discoveredEvents.push(...refRes.discoveredEvents);
      acquiredCandidates.push(...refRes.candidates);
      unreachableSources.push(...refRes.unreachableSources);
      for (const [sid, counts] of Object.entries(refRes.countsBySourceId)) {
        updateEntry(sid, {
          acquisitionStatus: counts.ok?'verified_live':'unavailable',
          verifiedAudioCount: counts.ok,
          failedDownloadCount: counts.fail,
        });
      }
    }
    summary = `The Witcher 3 (${wwiseVersion}): ${redkitEventsCount} REDkit kancası ve ${acquiredCandidates.length} doğrulanmış görev/Gwent/OST referansı (Sınıf B/C — yalnızca referans) eklendi.`;
  } else if (gameCode === 'ds2') {
    let odradekEventsCount = 0;
    try {
      const res = await fetchDs2OdradekRegistry(options.signal);
      discoveredEvents.push(...res.discoveredEvents);
      odradekEventsCount = res.discoveredEvents.length;
      updateEntry('ds2-odradek-tool', {
        acquisitionStatus: 'verified_live',
        notes: `Canlı doğrulandı: ShadelessFox/odradek (${res.odradekStars ?? 0} yıldız) Decima/Wwise araştırma aracı doğrulandı.`,
      });
      updateEntry('ds2-odradek-namer', {
        acquisitionStatus: 'verified_live',
        notes: `Canlı doğrulandı: laiyoi/Odradek-wwise-namer içinden ${res.discoveredEvents.length} DS2 streaming_graph / Wwise kaynak yapısı çıkarıldı.`,
      });
      updateEntry('ds2-schappler-project', {
        acquisitionStatus: 'verified_live',
        notes: 'Canlı doğrulandı: Stephen Schappler DS2 Sound Design Supervisor portföy referansı.',
      });
      updateEntry('ds2-kojima-guideline', {
        acquisitionStatus: res.guidelineOk ? 'verified_live' : 'verified_metadata_only',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erişilemedi';
      updateEntry('ds2-odradek-namer', { acquisitionStatus: 'error', failureReason: msg });
    }

    if (options.fetchReferencePreviews !== false) {
      const refRes = await fetchVerifiedReferenceCandidates('ds2', candidatesDir, {
        existingIds: options.existingIds,
        existingRefIds: options.existingRefIds,
        existingHashes: options.existingHashes,
        existingSoundIds: options.existingSoundIds,
        signal: options.signal,
      });
      discoveredEvents.push(...refRes.discoveredEvents);
      acquiredCandidates.push(...refRes.candidates);
      unreachableSources.push(...refRes.unreachableSources);
      for (const [sid, counts] of Object.entries(refRes.countsBySourceId)) {
        updateEntry(sid, {
          acquisitionStatus: counts.ok?'verified_live':'unavailable',
          verifiedAudioCount: counts.ok,
          failedDownloadCount: counts.fail,
        });
      }
    }
    summary = `Death Stranding 2: ${odradekEventsCount} Decima/Odradek yapısı ve ${acquiredCandidates.length} doğrudan DS2 DHV Magellan kaydı (Sınıf B — DS1 karıştırılmadan) doğrulandı.`;
  } else if (gameCode === 'paper') {
    const res = await fetchPaperDirectCc0Sources(candidatesDir, {
      existingIds: options.existingIds,
      existingRefIds: options.existingRefIds,
      existingHashes: options.existingHashes,
      maxFiles: 10,
      signal: options.signal,
    });
    discoveredEvents.push(...res.discoveredEvents);
    acquiredCandidates.push(...res.candidates);
    unreachableSources.push(...res.unreachableSources);
    updateEntry('paper-lasonotheque-page', {
      acquisitionStatus: 'verified_live',
      verifiedAudioCount: res.candidates.filter((c) => c.sourceName.includes('LaSonotheque')).length,
    });
    updateEntry('paper-oga-kenney', {
      acquisitionStatus: 'verified_live',
      verifiedAudioCount: res.candidates.filter((c) => c.sourceName.includes('Kenney')).length,
    });
    summary = `Paper (CC0 Doğrudan Kaynaklar): ${res.discoveredEvents.length} gerçek CC0 olayı doğrulandı; LaSonotheque organik kağıt referansları (Sınıf B REF) ve Kenney seslerinden ${res.candidates.length} yeni doğrulanmış ses eklendi.`;
  }

  return {
    updatedRegistry,
    discoveredEvents,
    acquiredCandidates,
    unreachableSources,
    summary,
  };
}
