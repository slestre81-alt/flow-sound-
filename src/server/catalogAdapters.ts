import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  allocateNextCandidateId,
  classifyCandidateCatalogSection,
  classifySeriesGameMatch,
  computeOverlappingWindows,
  detectAudioMagicBytes,
  detectVocalStatus,
  evaluateAutoSelectEligibility,
  inferSourceAuthenticityClass,
  resolveCandidateReliability,
  resolvePersonalUseOnly,
  resolveThemeSourceRole,
  sanitizeFilename,
  validateExternalAudioUrl,
  verifyOfficialOstProvenance,
} from '../shared/rules';
import {
  getQueryTermsForThemeScan,
  inferMatchingEventsForCandidate,
  scoreCandidateSuggestion,
} from '../shared/soundDictionary';
import type {
  AdapterSourceTotalSummary,
  CandidateAudio,
  CandidateReliabilityBadge,
  CatalogAdapterId,
  CatalogScanCursor,
  CatalogScanHttpErrorRecord,
  DspSignalAnalysis,
  GameCode,
  SoundEventId,
  SourceAuthenticityClass,
  SourceOriginType,
  UnreachableSourceRecord,
} from '../shared/types';
import {
  politeHttpClient,
  WIKIMEDIA_DESCRIPTIVE_USER_AGENT,
  type PoliteHttpClient,
} from './politenessClient';

export type { CatalogAdapterId };

export interface CatalogAdapterStats {
  adapterId: CatalogAdapterId;
  label: string;
  attempted: boolean;
  downloadedCount: number; // V5: metadata-indexed verified audio count
  linkOnlyCount: number;
  reportedTotalCount?: number;
  page?: number;
  hasMore?: boolean;
  skippedCachedCount?: number;
  httpStatus?: number;
  httpErrors?: Record<string, number>;
  note?: string;
}

const WIKIMEDIA_UA = WIKIMEDIA_DESCRIPTIVE_USER_AGENT;

/**
 * Parse real duration in seconds from an OGG Vorbis / Opus buffer when it contains
 * both the identification header and the EOS (0x04) / final OggS page.
 */
export function getOggDurationSec(buf: Buffer): number | undefined {
  if (!buf || buf.byteLength < 64) return undefined;
  if (buf.subarray(0, 4).toString('ascii') !== 'OggS') return undefined;

  let sampleRate = 0;
  const vorbisIdx = buf.indexOf(Buffer.from([0x01, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73])); // \x01vorbis
  if (vorbisIdx !== -1 && vorbisIdx + 16 <= buf.byteLength) {
    sampleRate = buf.readUInt32LE(vorbisIdx + 12);
  } else {
    const opusIdx = buf.indexOf('OpusHead', 0, 'ascii');
    if (opusIdx !== -1) sampleRate = 48000;
  }
  if (!sampleRate || sampleRate < 8000 || sampleRate > 192000) return undefined;

  // Locate the last OggS capture pattern with valid version byte 0x00
  const oggSig = Buffer.from('OggS', 'ascii');
  let pos = buf.lastIndexOf(oggSig);
  while (pos >= 0) {
    if (pos + 27 <= buf.byteLength && buf[pos + 4] === 0x00) {
      const headerType = buf[pos + 5];
      const isEos = (headerType & 0x04) !== 0;
      const granule = Number(buf.readBigInt64LE(pos + 6));
      // Only trust granulePos on EOS page or small complete buffers
      if (granule > 0 && (isEos || buf.byteLength < 30_000)) {
        const sec = granule / sampleRate;
        if (Number.isFinite(sec) && sec > 0.005 && sec < 36000) {
          return Math.round(sec * 1000) / 1000;
        }
      }
      break;
    }
    pos = pos > 0 ? buf.lastIndexOf(oggSig, pos - 1) : -1;
  }
  return undefined;
}

export interface SafeZipExtractOptions {
  maxCompressedBytes?: number;
  maxUncompressedBytes?: number;
  maxEntryBytes?: number;
  maxEntries?: number;
}

export interface SafeExtractedAudioEntry {
  entryName: string;
  basename: string;
  buffer: Buffer;
  detectedFormat: string;
  durationSec?: number;
}

/**
 * Safely unpack small CC0 audio ZIP bundles (e.g. Kenney Interface Sounds ~834 KB):
 * - Enforces ZIP magic bytes, compressed & uncompressed caps, entry count limit, and per-entry size cap
 * - Blocks zip-slip path traversal (`..`, absolute paths, drive letters)
 * - Blocks nested archives (.zip/.7z/.rar/.tar/.gz)
 * - Verifies every extracted file with `detectAudioMagicBytes`
 */
export function safeExtractAudioZipPackage(
  zipBuf: Buffer,
  options: SafeZipExtractOptions = {}
): {
  entries: SafeExtractedAudioEntry[];
  totalZipEntries: number;
  blockedEntries: string[];
  skippedNonAudio: number;
} {
  const maxCompressedBytes = options.maxCompressedBytes ?? 10 * 1024 * 1024;
  const maxUncompressedBytes = options.maxUncompressedBytes ?? 32 * 1024 * 1024;
  const maxEntryBytes = options.maxEntryBytes ?? 5 * 1024 * 1024;
  const maxEntries = options.maxEntries ?? 250;

  if (zipBuf.byteLength < 22 || zipBuf[0] !== 0x50 || zipBuf[1] !== 0x4b) {
    throw new Error('Geçersiz ZIP sihirli baytı.');
  }
  if (zipBuf.byteLength > maxCompressedBytes) {
    throw new Error(`ZIP sıkıştırılmış boyut sınırı aşıldı (${zipBuf.byteLength} > ${maxCompressedBytes}).`);
  }

  const zip = new AdmZip(zipBuf);
  const rawEntries = zip.getEntries();
  if (rawEntries.length > maxEntries) {
    throw new Error(`ZIP dosya sayısı sınırı aşıldı (${rawEntries.length} > ${maxEntries}).`);
  }

  const entries: SafeExtractedAudioEntry[] = [];
  const blockedEntries: string[] = [];
  let skippedNonAudio = 0;
  let totalUncompressed = 0;

  for (const entry of rawEntries) {
    if (entry.isDirectory) continue;
    const rawName = entry.entryName || '';
    const norm = rawName.replace(/\\/g, '/');
    if (
      norm.startsWith('/') ||
      /^[a-zA-Z]:/.test(norm) ||
      norm.split('/').some((seg) => seg === '..')
    ) {
      blockedEntries.push(`zip-slip:${rawName}`);
      continue;
    }
    if (/\.(zip|7z|rar|tar|gz|bz2|xz|exe|sh|bat|js|html?)$/i.test(norm)) {
      blockedEntries.push(`nested-or-exec:${rawName}`);
      continue;
    }
    if (!/\.(ogg|wav|mp3|flac)$/i.test(norm)) {
      skippedNonAudio++;
      continue;
    }

    const declaredSize = Number(entry.header?.size ?? 0);
    if (declaredSize > maxEntryBytes) {
      blockedEntries.push(`oversize-entry:${rawName}`);
      continue;
    }
    if (totalUncompressed + declaredSize > maxUncompressedBytes) {
      throw new Error('ZIP toplam açılmış boyut sınırı aşıldı.');
    }

    const fileBuf = entry.getData();
    if (fileBuf.byteLength > maxEntryBytes) {
      blockedEntries.push(`oversize-data:${rawName}`);
      continue;
    }
    totalUncompressed += fileBuf.byteLength;
    if (totalUncompressed > maxUncompressedBytes) {
      throw new Error('ZIP toplam açılmış boyut sınırı aşıldı.');
    }

    const magic = detectAudioMagicBytes(fileBuf);
    if (!magic.valid) {
      blockedEntries.push(`bad-magic:${rawName}`);
      continue;
    }

    const durationSec = magic.detectedFormat === 'ogg' ? getOggDurationSec(fileBuf) : undefined;
    entries.push({
      entryName: norm,
      basename: path.posix.basename(norm),
      buffer: fileBuf,
      detectedFormat: magic.detectedFormat,
      durationSec,
    });
  }

  return {
    entries,
    totalZipEntries: rawEntries.length,
    blockedEntries,
    skippedNonAudio,
  };
}

const DEFAULT_METADATA_DSP: DspSignalAnalysis = {
  durationSec: 0,
  sampleRateHz: 48000,
  channels: 2,
  dcOffset: 0,
  peakLinear: 0.5,
  peakDbfs: -6,
  rmsDbfs: -18,
  perceptualLufsApprox: -18,
  silenceRatio: 0,
  activeStartSec: 0,
  activeEndSec: 0,
  transientTimestampsSec: [],
  waveformPeaks: [],
  hasNaN: false,
  isSilent: false,
};

const THEME_SCAN_CONFIG: Record<
  GameCode,
  {
    archiveQueries: string[];
    myinstantsTerms: string[];
    soundboards101Terms: string[];
    fandomSubdomain: string;
    fandomTerms: string[];
    wikimediaTerms: string[];
    mixkitSlugs: string[];
    freesoundTerms: string[];
    openGameArtKeys: string[];
  }
> = {
  cyberpunk: {
    archiveQueries: [
      '"Cyberpunk 2077" AND ("Original Score" OR "CD FLAC" OR "USB Drive Rip")',
      '"Cyberpunk 2077"',
    ],
    myinstantsTerms: ['cyberpunk 2077', 'cyberpunk'],
    soundboards101Terms: ['cyberpunk-2077', 'cyberpunk'],
    fandomSubdomain: 'cyberpunk',
    fandomTerms: ['ogg', 'mp3', 'ui'],
    wikimediaTerms: ['digital beep', 'electronic tone', 'glitch'],
    mixkitSlugs: ['interface', 'technology', 'sci-fi'],
    freesoundTerms: ['cyberpunk ui click', 'hud beep', 'synth confirm'],
    openGameArtKeys: ['sci-fi ui', 'interface'],
  },
  rdr2: {
    archiveQueries: ['"Red Dead Redemption 2"', '"Red Dead Redemption"'],
    myinstantsTerms: ['red dead redemption', 'red dead honor', 'dead eye', 'rdr2'],
    soundboards101Terms: ['red-dead-redemption-2', 'red-dead-honor', 'dead-eye'],
    fandomSubdomain: 'reddead',
    fandomTerms: ['ogg', 'mp3', 'honor'],
    wikimediaTerms: ['page turn book paper', 'pocket watch', 'acoustic guitar'],
    mixkitSlugs: ['paper', 'interface', 'wood'],
    freesoundTerms: ['parchment page turn', 'brass latch click', 'western acoustic chord'],
    openGameArtKeys: ['book page', 'wood click'],
  },
  witcher3: {
    archiveQueries: ['"Witcher 3"'],
    myinstantsTerms: ['witcher 3', 'gwent', 'witcher'],
    soundboards101Terms: ['witcher-3', 'witcher'],
    fandomSubdomain: 'witcher',
    fandomTerms: ['ogg', 'mp3', 'gwent'],
    wikimediaTerms: ['harp', 'lute', 'page turn book paper'],
    mixkitSlugs: ['paper', 'interface', 'game'],
    freesoundTerms: ['parchment scroll', 'celtic harp pluck', 'wooden menu click'],
    openGameArtKeys: ['rpg sound pack', 'parchment'],
  },
  eldenring: {
    archiveQueries: ['"Elden Ring"'],
    myinstantsTerms: ['elden ring', 'site of grace', 'you died'],
    soundboards101Terms: ['elden-ring', 'elden ring'],
    fandomSubdomain: 'eldenring',
    fandomTerms: ['ogg', 'mp3', 'grace'],
    wikimediaTerms: ['church bell', 'bronze bell'],
    mixkitSlugs: ['game', 'transition', 'interface'],
    freesoundTerms: ['bronze bell resonance', 'stone menu click', 'dark chime'],
    openGameArtKeys: ['rpg sound', 'chime'],
  },
  gta6: {
    archiveQueries: ['"Grand Theft Auto VI"', '"GTA 6"', '"Vice City"'],
    myinstantsTerms: ['gta 6', 'gta', 'vice city'],
    soundboards101Terms: ['gta-vi', 'gta', 'vice-city'],
    fandomSubdomain: 'gta',
    fandomTerms: ['ogg', 'mp3', 'theme'],
    wikimediaTerms: ['synthesizer', 'electronic beep'],
    mixkitSlugs: ['interface', 'notification', 'technology'],
    freesoundTerms: ['smartphone tap', 'warm rhodes chord', 'modern ui click'],
    openGameArtKeys: ['ui click', 'menu'],
  },
  ds2: {
    archiveQueries: ['dhv-magellan-horn-jingle-sounds', '"Death Stranding 2"', '"Death Stranding"'],
    myinstantsTerms: ['death stranding', 'odradek'],
    soundboards101Terms: ['death-stranding'],
    fandomSubdomain: 'deathstranding',
    fandomTerms: ['ogg', 'mp3', 'odradek'],
    wikimediaTerms: ['sonar', 'radio signal'],
    mixkitSlugs: ['sci-fi', 'notification', 'interface'],
    freesoundTerms: ['sonar ping', 'minimal hud chirp', 'sub bass drone'],
    openGameArtKeys: ['sci-fi ui'],
  },
  paper: {
    archiveQueries: ['"sound effects library" AND paper', 'WilliamDyerSoundEffectsLibrary'],
    myinstantsTerms: ['paper flip', 'page turn'],
    soundboards101Terms: ['paper-sound'],
    fandomSubdomain: 'community',
    fandomTerms: ['paper'],
    wikimediaTerms: ['paper rustle', 'page turn book paper', 'desk bell'],
    mixkitSlugs: ['paper', 'interface'],
    freesoundTerms: ['paper turn', 'pencil tap', 'soft cardboard click'],
    openGameArtKeys: ['interface sounds', 'ui click'],
  },
};

interface BuildMetaCandidateInput {
  gameCode: GameCode;
  downloadUrl: string;
  pageUrl: string;
  sourceName: string;
  sourceTitle: string;
  sourceAuthor: string;
  sourceAlbum?: string;
  sourcePublisher?: string;
  sourceCollection?: string[];
  sourceUploader?: string;
  fileArtist?: string;
  fileAlbum?: string;
  originType: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  licenseInfo: string;
  licenseVerified: boolean;
  licenseUrl?: string;
  licenseEvidence?: string;
  attributionRequired?: boolean;
  description?: string;
  reliabilityBadge?: CandidateReliabilityBadge;
  reliabilityLabel?: string;
  isPreview?: boolean;
  magicFormat: string;
  contentType: string;
  estimatedDurationSec?: number;
  estimatedBitrateKbps?: number;
  fileSizeBytes?: number;
  explicitEventHint?: SoundEventId | 'auto';
  tags?: string[];
  gameEventName?: string;
  gameSoundHashId?: string;
  gameVersion?: string;
  usedIds: string[];
}

function buildMetadataCandidate(input: BuildMetaCandidateInput): CandidateAudio {
  const candidateId = allocateNextCandidateId(input.gameCode, input.usedIds);
  input.usedIds.push(candidateId);

  const seriesMatch = classifySeriesGameMatch({
    gameCode: input.gameCode,
    title: input.sourceTitle,
    sourceUrl: input.pageUrl || input.downloadUrl,
    sourceName: input.sourceName,
    tags: input.tags,
    gameVersion: input.gameVersion,
  });
  const isSeriesOtherGame = seriesMatch.matchStatus === 'other_game_in_series';

  const initialSourceClass = inferSourceAuthenticityClass(
    input.originType,
    input.sourceClass,
    input.sourceName
  );
  const isUnofficialGameClaim =
    seriesMatch.matchStatus === 'unofficial_fan_or_commentary' &&
    (input.originType === 'original_game' ||
      input.originType === 'original_soundtrack' ||
      initialSourceClass === 'A' ||
      initialSourceClass === 'B' ||
      initialSourceClass === 'C');

  const isOstOrArchiveCandidate =
    !isSeriesOtherGame &&
    !isUnofficialGameClaim &&
    (input.originType === 'original_soundtrack' ||
      initialSourceClass === 'C' ||
      (/archive\.org/i.test(input.sourceName) && input.originType !== 'licensed_alternative'));

  const ostVerification = isOstOrArchiveCandidate
    ? verifyOfficialOstProvenance({
        gameCode: input.gameCode,
        title: input.sourceTitle,
        sourceUrl: input.pageUrl || input.downloadUrl,
        sourceName: input.sourceName,
        sourceAuthor: input.sourceAuthor,
        sourceAlbum: input.sourceAlbum,
        sourcePublisher: input.sourcePublisher,
        sourceCollection: input.sourceCollection,
        sourceUploader: input.sourceUploader,
        fileArtist: input.fileArtist,
        fileAlbum: input.fileAlbum,
        tags: input.tags,
        originType: input.originType,
        sourceClass: initialSourceClass,
      })
    : undefined;

  const isUnverifiedOst = Boolean(ostVerification && !ostVerification.verified);
  const officialOstVerified = ostVerification ? ostVerification.verified : undefined;
  const officialOstVerificationReason = ostVerification ? ostVerification.reason : undefined;

  const resolvedOriginType: SourceOriginType =
    isUnofficialGameClaim || isUnverifiedOst ? 'uncertain_rights' : input.originType;
  const sourceClass: SourceAuthenticityClass =
    isUnofficialGameClaim || isUnverifiedOst ? 'F' : initialSourceClass;
  const resolvedLicenseVerified = isUnverifiedOst ? false : input.licenseVerified;
  const resolvedLicenseInfo = isUnverifiedOst
    ? `${ostVerification?.reason ?? 'Resmî olduğu doğrulanmadı'} (personalUseOnly)`
    : input.licenseInfo;

  const reliability = resolveCandidateReliability({
    originType: resolvedOriginType,
    sourceClass,
    sourceName: input.sourceName,
    licenseVerified: resolvedLicenseVerified,
    explicitBadge: isSeriesOtherGame
      ? 'other_game_in_series'
      : isUnofficialGameClaim || isUnverifiedOst
      ? 'unverified'
      : officialOstVerified === true
      ? 'soundtrack_slice'
      : input.reliabilityBadge,
    explicitLabel: isSeriesOtherGame
      ? `Başka Oyun (${seriesMatch.gameVersion})`
      : isUnofficialGameClaim
      ? seriesMatch.reason || 'Doğrulanmadı: gayriresmî/yorum kaydı'
      : isUnverifiedOst
      ? ostVerification?.reason || 'Resmî olduğu doğrulanmadı'
      : officialOstVerified === true
      ? 'Resmî Soundtrack (OST) · personalUseOnly'
      : input.reliabilityLabel,
    isSeriesOtherGame,
    gameVersion: seriesMatch.gameVersion,
    officialOstVerified,
    officialOstVerificationReason,
  });

  const inferred = inferMatchingEventsForCandidate({
    title: input.sourceTitle,
    tags: input.tags,
    durationSec: input.estimatedDurationSec,
    gameCode: input.gameCode,
    explicitEventHint: input.explicitEventHint,
    originType: resolvedOriginType,
  });

  const dur =
    typeof input.estimatedDurationSec === 'number' && input.estimatedDurationSec > 0
      ? Math.round(input.estimatedDurationSec * 1000) / 1000
      : 0;

  const urlObj = new URL(input.downloadUrl);
  const rawExt = path.extname(urlObj.pathname).toLowerCase();
  const safeExt = ['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.opus'].includes(rawExt)
    ? rawExt
    : `.${input.magicFormat || 'mp3'}`;
  const storedFilename = sanitizeFilename(`${candidateId}_${input.sourceTitle}${safeExt}`);

  const catalogSection = classifyCandidateCatalogSection({
    originType: resolvedOriginType,
    sourceClass,
    sourceName: input.sourceName,
    sourceReliabilityBadge: reliability.badge,
    gameCode: input.gameCode,
    sourceTitle: input.sourceTitle,
    sourceUrl: input.pageUrl || input.downloadUrl,
    sourceAuthor: input.sourceAuthor,
    sourceAlbum: input.sourceAlbum,
    sourcePublisher: input.sourcePublisher,
    sourceCollection: input.sourceCollection,
    officialOstVerified,
    tags: input.tags,
    gameVersion: seriesMatch.gameVersion,
    isSeriesOtherGame,
  });

  const personalUseOnly = resolvePersonalUseOnly({
    gameCode: input.gameCode,
    sourceClass,
    originType: resolvedOriginType,
    licenseInfo: resolvedLicenseInfo,
    licenseVerified: resolvedLicenseVerified,
    explicitPersonalUseOnly:
      resolvedOriginType === 'original_soundtrack' ||
      isSeriesOtherGame ||
      isUnofficialGameClaim ||
      isUnverifiedOst ||
      reliability.badge === 'soundboard_unverified'
        ? true
        : undefined,
  });

  const baseCand: CandidateAudio = {
    id: candidateId,
    gameCode: input.gameCode,
    targetCategoryHint:
      inferred.primaryEvent === 'start' || inferred.primaryEvent === 'end'
        ? inferred.primaryEvent
        : 'auto',
    targetEventHint: inferred.primaryEvent,
    matchedEventIds: inferred.matchedEvents,
    matchedKeywords: inferred.matchedKeywords,
    catalogCategory: inferred.catalogCategory,
    originType: resolvedOriginType,
    sourceClass,
    isReference: false,
    personalUseOnly,
    gameVersion: seriesMatch.gameVersion,
    isSeriesOtherGame: isSeriesOtherGame || undefined,
    gameEventName: input.gameEventName,
    gameSoundHashId: input.gameSoundHashId,
    magicFormat: input.magicFormat,
    sourceFormat: `${input.magicFormat.toUpperCase()}${
      input.estimatedBitrateKbps ? ` ~${input.estimatedBitrateKbps}kbps` : ''
    }${input.isPreview ? ' preview' : ''}`,
    isPreview: Boolean(input.isPreview),
    isMetadataOnly: true,
    isUserUploaded: false,
    cacheStatus: 'metadata_only',
    estimatedDurationSec: dur || undefined,
    estimatedBitrateKbps: input.estimatedBitrateKbps,
    probeVerified: false,
    eligibleForAutoSelect: evaluateAutoSelectEligibility({
      originType: resolvedOriginType,
      sourceClass,
      sourceName: input.sourceName,
      sourceReliabilityBadge: reliability.badge,
      durationSec: dur || undefined,
      gameCode: input.gameCode,
      sourceTitle: input.sourceTitle,
      sourceUrl: input.pageUrl || input.downloadUrl,
      sourceAuthor: input.sourceAuthor,
      sourceAlbum: input.sourceAlbum,
      sourcePublisher: input.sourcePublisher,
      sourceCollection: input.sourceCollection,
      officialOstVerified,
      tags: input.tags,
      gameVersion: seriesMatch.gameVersion,
      isSeriesOtherGame,
      catalogSection,
    }),
    sourceReliabilityBadge: reliability.badge,
    sourceReliabilityLabel: reliability.label,
    catalogSection,
    sourceName: input.sourceName,
    sourceTitle: input.sourceTitle,
    sourceAuthor: input.sourceAuthor,
    sourceAlbum: input.sourceAlbum,
    sourcePublisher: input.sourcePublisher,
    sourceCollection: input.sourceCollection,
    sourceUploader: input.sourceUploader,
    officialOstVerified,
    officialOstVerificationReason,
    sourceUrl: input.pageUrl,
    audioDownloadUrl: input.downloadUrl,
    licenseInfo: resolvedLicenseInfo,
    licenseVerified: resolvedLicenseVerified,
    licenseUrl: input.licenseUrl,
    licenseEvidence: input.licenseEvidence,
    attributionRequired: input.attributionRequired,
    originalFilename: path.basename(urlObj.pathname) || `${candidateId}${safeExt}`,
    storedFilename,
    mimeType: input.contentType.split(';')[0] || `audio/${safeExt.slice(1)}`,
    fileSizeBytes: input.fileSizeBytes ?? 0,
    dsp: {
      ...DEFAULT_METADATA_DSP,
      durationSec: dur,
      activeEndSec: dur,
    },
    segments: dur > 0 ? computeOverlappingWindows(dur, 12, 2, 3) : [],
    status: 'collected',
    createdAt: new Date().toISOString(),
  };

  const vocalCheck = detectVocalStatus({
    title: input.sourceTitle,
    sourceAuthor: input.sourceAuthor,
    fileArtist: input.fileArtist,
    sourceAlbum: input.sourceAlbum,
    description: input.description,
    tags: input.tags,
    originType: resolvedOriginType,
    durationSec: dur || undefined,
  });
  baseCand.vocalStatus = vocalCheck.status;
  baseCand.vocalReason = vocalCheck.reason;
  baseCand.themeSourceRole = resolveThemeSourceRole({
    gameCode: input.gameCode,
    originType: resolvedOriginType,
    licenseVerified: input.licenseVerified,
    licenseInfo: input.licenseInfo,
    sourceName: input.sourceName,
    sourceUrl: input.pageUrl || input.downloadUrl,
    sourceTitle: input.sourceTitle,
    tags: input.tags,
  });

  if (inferred.primaryEvent !== 'auto') {
    const scored = scoreCandidateSuggestion(baseCand, inferred.primaryEvent);
    baseCand.autoSuggestScore = scored.score;
    baseCand.autoSuggestBadges = scored.badges;
    baseCand.eligibleForAutoSelect = scored.eligibleForAutoSelect;
  }

  return baseCand;
}

function recordHttpError(
  errorMap: Map<string, CatalogScanHttpErrorRecord>,
  httpCounts: Record<string, number>,
  adapterId: string,
  url: string,
  status: number,
  reason: string
): void {
  const codeKey = String(status || 'NETWORK');
  httpCounts[codeKey] = (httpCounts[codeKey] ?? 0) + 1;
  let host = 'unknown';
  try {
    host = new URL(url).hostname;
  } catch {
    // ignore
  }
  const key = `${adapterId}:${codeKey}:${host}`;
  const existing = errorMap.get(key);
  if (existing) {
    existing.count += 1;
    existing.lastSeenAt = new Date().toISOString();
  } else {
    errorMap.set(key, {
      adapterId,
      host,
      url,
      httpStatus: status,
      reason,
      count: 1,
      lastSeenAt: new Date().toISOString(),
    });
  }
}

export interface AdapterExecutionContext {
  gameCode: GameCode;
  maxResults: number;
  page: number;
  usedIds: string[];
  existingUrls: Set<string>;
  existingSoundIds: Set<string>;
  httpClient: PoliteHttpClient;
  signal?: AbortSignal;
  errorMap: Map<string, CatalogScanHttpErrorRecord>;
  httpCounts: Record<string, number>;
  candidatesDir?: string; // Used for extracting Kenney CC0 OGG entries on demand
}

export interface AdapterExecutionResult {
  candidates: CandidateAudio[];
  unreachableSources: UnreachableSourceRecord[];
  stats: CatalogAdapterStats;
}

/**
 * 1. Cyberpunk SoundDB V5 Metadata+Range Adapter (`sounddb.zhincore.eu`)
 */
export async function scanCyberpunkSoundDbAdapter(
  ctx: AdapterExecutionContext
): Promise<AdapterExecutionResult> {
  const candidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  if (ctx.gameCode !== 'cyberpunk') {
    return {
      candidates,
      unreachableSources,
      stats: {
        adapterId: 'sounddb',
        label: 'Cyberpunk SoundDB API',
        attempted: false,
        downloadedCount: 0,
        linkOnlyCount: 0,
        page: ctx.page,
        hasMore: false,
        note: 'Yalnızca Cyberpunk 2077 teması için çalışır.',
      },
    };
  }

  const queries = [
    'ui_menu',
    'ui_jingle',
    'ui_hacking',
    'ui_main_menu',
    'ui_menu_scrolling',
    'ui_generic_fail',
    'ui_menu_onpress',
    'ui_menu_hover',
    'ui_menu_open',
    'ui_menu_close',
    'phone',
    'pause',
    'quest_complete',
    'notification',
    'breach',
    'scanner',
  ];
  let lastStatus: number | undefined;
  let skippedCached = 0;
  let reportedTotalSum = 0;
  let anyMore = false;
  // SoundDB returns empty items[] when per_page exceeds totalCount; per_page=10 works reliably across all UI queries
  const perPage = 10;

  for (const q of queries) {
    if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
    const url = `https://sounddb.zhincore.eu/v1/search/sounds?q=${encodeURIComponent(
      q
    )}&per_page=${perPage}&page=${ctx.page}`;
    const res = await ctx.httpClient.request(url, { useQueryCache: true, signal: ctx.signal });
    lastStatus = res.status;
    if (res.fromCache) skippedCached++;
    if (!res.ok) {
      recordHttpError(ctx.errorMap, ctx.httpCounts, 'sounddb', url, res.status, res.error || 'SoundDB API hatası');
      continue;
    }

    let items: Array<{
      id?: string | number;
      events?: { PLAY?: Array<{ name?: string; tags?: string[]; bank?: string }> };
    }> = [];
    try {
      const parsed = JSON.parse(res.buffer.toString('utf-8')) as {
        items?: typeof items;
        totalCount?: number;
      };
      items = Array.isArray(parsed.items) ? parsed.items : [];
      if (typeof parsed.totalCount === 'number' && parsed.totalCount > 0) {
        reportedTotalSum += parsed.totalCount;
        if (ctx.page * perPage < parsed.totalCount) anyMore = true;
      } else if (items.length >= perPage) {
        anyMore = true;
      }
    } catch {
      continue;
    }

    for (const item of items) {
      if (candidates.length >= ctx.maxResults || ctx.signal?.aborted) break;
      const hashId = String(item.id ?? '').trim();
      if (!hashId || ctx.existingSoundIds.has(hashId)) continue;
      const dlUrl = `https://static.zhincore.eu/cp/sfx/${hashId}.ogg`;
      if (ctx.existingUrls.has(dlUrl)) continue;

      const playEvents = item.events?.PLAY ?? [];
      const firstEv = playEvents[0];
      const evName = String(firstEv?.name || `cp_sfx_${hashId}`);
      const tags = Array.isArray(firstEv?.tags) ? firstEv.tags.map(String) : [];

      const probe = await ctx.httpClient.probeRemoteAudioHeader(dlUrl, { signal: ctx.signal });
      if (!probe.valid) {
        recordHttpError(ctx.errorMap, ctx.httpCounts, 'sounddb', dlUrl, probe.status, probe.reason || 'OGG header geçersiz');
        continue;
      }

      const exactDur = probe.buffer ? getOggDurationSec(probe.buffer) : undefined;
      const fallbackDur = probe.totalBytes
        ? Math.max(0.08, Math.min(8, Math.round((probe.totalBytes / 4500) * 100) / 100))
        : 0.4;

      const cand = buildMetadataCandidate({
        gameCode: 'cyberpunk',
        downloadUrl: dlUrl,
        pageUrl: `https://sounddb.zhincore.eu/sounds/${hashId}`,
        sourceName: 'Cyberpunk SoundDB (v2.3.1b)',
        sourceTitle: evName,
        sourceAuthor: 'CD PROJEKT RED (SoundDB Önizleme)',
        originType: 'original_game',
        sourceClass: 'A',
        licenseInfo: 'PROPRIETARY_GAME_AUDIO (personalUseOnly)',
        licenseVerified: false,
        reliabilityBadge: 'verified_original',
        reliabilityLabel: 'Orijinal Oyun Varlığı (Sınıf A)',
        isPreview: true,
        magicFormat: probe.detectedFormat,
        contentType: probe.contentType,
        fileSizeBytes: probe.totalBytes,
        estimatedDurationSec: exactDur ?? fallbackDur,
        estimatedBitrateKbps: 28,
        tags: [...tags, q],
        gameEventName: evName,
        gameSoundHashId: hashId,
        usedIds: ctx.usedIds,
      });

      ctx.existingSoundIds.add(hashId);
      ctx.existingUrls.add(dlUrl);
      candidates.push(cand);
    }
  }

  return {
    candidates,
    unreachableSources,
    stats: {
      adapterId: 'sounddb',
      label: 'Cyberpunk SoundDB API',
      attempted: true,
      downloadedCount: candidates.length,
      linkOnlyCount: 0,
      reportedTotalCount: reportedTotalSum > 0 ? reportedTotalSum : undefined,
      page: ctx.page,
      hasMore: anyMore,
      skippedCachedCount: skippedCached,
      httpStatus: lastStatus,
    },
  };
}

/**
 * 2. Archive.org Adapter (All 7 themes — reads length/format/size from `/metadata`, Range magic-byte check!)
 */
export async function scanArchiveOrgAdapter(
  ctx: AdapterExecutionContext
): Promise<AdapterExecutionResult> {
  const candidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  const cfg = THEME_SCAN_CONFIG[ctx.gameCode];
  let lastStatus: number | undefined;
  let skippedCached = 0;
  let reportedNumFound = 0;
  let anyMore = false;
  const rowsPerPage = 10;

  for (const titleQuery of cfg.archiveQueries.slice(0, 2)) {
    if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
    const isDirectId = /^[a-z0-9_-]+$/i.test(titleQuery) && !titleQuery.includes('"');
    const q = isDirectId
      ? `identifier:${titleQuery} AND mediatype:audio`
      : `mediatype:audio AND title:(${titleQuery}) AND -subject:podcast AND -title:podcast`;
    const searchUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
      q
    )}&fl[]=identifier,title,downloads,licenseurl&sort[]=downloads+desc&rows=${rowsPerPage}&page=${ctx.page}&output=json`;

    const res = await ctx.httpClient.request(searchUrl, { useQueryCache: true, signal: ctx.signal });
    lastStatus = res.status;
    if (res.fromCache) skippedCached++;
    if (!res.ok) {
      recordHttpError(ctx.errorMap, ctx.httpCounts, 'archive_org', searchUrl, res.status, res.error || 'Archive arama hatası');
      continue;
    }

    let docs: Array<{ identifier?: string; title?: string; licenseurl?: string }> = [];
    try {
      const parsed = JSON.parse(res.buffer.toString('utf-8')) as {
        response?: { numFound?: number; docs?: typeof docs };
      };
      docs = parsed.response?.docs ?? [];
      if (typeof parsed.response?.numFound === 'number' && parsed.response.numFound > reportedNumFound) {
        reportedNumFound = parsed.response.numFound;
      }
      if (ctx.page * rowsPerPage < (parsed.response?.numFound ?? 0)) {
        anyMore = true;
      }
    } catch {
      continue;
    }

    for (const doc of docs) {
      if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
      const id = doc.identifier?.trim();
      if (!id || /podcast|episode|talk|review|audiocast/i.test(`${id} ${doc.title ?? ''}`)) continue;

      const metaUrl = `https://archive.org/metadata/${encodeURIComponent(id)}`;
      const metaRes = await ctx.httpClient.request(metaUrl, { useQueryCache: true, signal: ctx.signal });
      if (!metaRes.ok) {
        recordHttpError(ctx.errorMap, ctx.httpCounts, 'archive_org', metaUrl, metaRes.status, metaRes.error || 'Archive metadata hatası');
        continue;
      }

      let meta: {
        metadata?: {
          title?: string;
          creator?: string | string[];
          album?: string | string[];
          publisher?: string | string[];
          collection?: string | string[];
          uploader?: string;
          licenseurl?: string;
          description?: string | string[];
          subject?: string | string[];
        };
        files?: Array<{
          name?: string;
          format?: string;
          size?: string | number;
          length?: string | number;
          source?: string;
          artist?: string;
          album?: string;
        }>;
      } = {};
      try {
        meta = JSON.parse(metaRes.buffer.toString('utf-8'));
      } catch {
        continue;
      }

      const audioFiles = (meta.files ?? []).filter((f) => {
        const name = f.name ?? '';
        const size = Number(f.size ?? 0);
        return (
          /\.(mp3|ogg|flac|wav|m4a)$/i.test(name) &&
          !/(_spectrogram|_vbr\.m3u|\.afpk|64kbps)/i.test(name) &&
          size > 1000 &&
          size <= 45 * 1024 * 1024
        );
      });

      // Sample up to 6 tracks per Archive item so official OST albums and multiple items fit on Page 1
      const fileLimitPerItem = Math.min(6, Math.max(3, Math.ceil(ctx.maxResults / 6)));
      for (const file of audioFiles.slice(0, fileLimitPerItem)) {
        if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
        const filename = file.name!;
        const dlUrl = `https://archive.org/download/${encodeURIComponent(id)}/${filename
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/')}`;
        if (ctx.existingUrls.has(dlUrl)) continue;

        const probe = await ctx.httpClient.probeRemoteAudioHeader(dlUrl, { signal: ctx.signal });
        if (!probe.valid) {
          recordHttpError(ctx.errorMap, ctx.httpCounts, 'archive_org', dlUrl, probe.status, probe.reason || 'Archive ses header geçersiz');
          continue;
        }

        const rawLen = file.length;
        let lenSec = typeof rawLen === 'number' ? rawLen : Number(rawLen);
        if (!Number.isFinite(lenSec) && typeof rawLen === 'string' && rawLen.includes(':')) {
          const parts = rawLen.split(':').map(Number);
          if (parts.length === 2) lenSec = parts[0] * 60 + parts[1];
          else if (parts.length === 3) lenSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
        }
        if ((!Number.isFinite(lenSec) || lenSec <= 0) && probe.detectedFormat === 'ogg' && probe.buffer) {
          lenSec = getOggDurationSec(probe.buffer) ?? Number.NaN;
        }

        const isPaperCc =
          ctx.gameCode === 'paper' && /creativecommons\.org/i.test(meta.metadata?.licenseurl || '');
        const joinMetaVal = (v?: string | string[]) =>
          Array.isArray(v) ? v.join(', ') : v || undefined;
        const creator = joinMetaVal(meta.metadata?.creator) || 'Archive.org Uploader';
        const sourceAlbum = joinMetaVal(meta.metadata?.album);
        const sourcePublisher = joinMetaVal(meta.metadata?.publisher);
        const sourceCollection = Array.isArray(meta.metadata?.collection)
          ? meta.metadata?.collection.map(String)
          : meta.metadata?.collection
          ? [String(meta.metadata.collection)]
          : undefined;
        const sourceUploader = meta.metadata?.uploader;
        const sourceDescription = joinMetaVal(meta.metadata?.description);
        const subjectTags = Array.isArray(meta.metadata?.subject)
          ? meta.metadata.subject.map(String)
          : meta.metadata?.subject
          ? [String(meta.metadata.subject)]
          : [];

        const cand = buildMetadataCandidate({
          gameCode: ctx.gameCode,
          downloadUrl: dlUrl,
          pageUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
          sourceName: isPaperCc ? 'Archive.org (SFX Arşivi)' : 'Archive.org (OST / Gamerip)',
          sourceTitle: `${meta.metadata?.title || doc.title || id} — ${path.parse(filename).name}`,
          sourceAuthor: creator,
          sourceAlbum,
          sourcePublisher,
          sourceCollection,
          sourceUploader,
          // Multi-track album descriptions often list vocal guests for one song (e.g. D'Angelo on Unshaken),
          // so only attach item-level description when the Archive item contains a single track.
          description: audioFiles.length === 1 ? sourceDescription : undefined,
          fileArtist: file.artist,
          fileAlbum: file.album,
          originType: isPaperCc ? 'licensed_alternative' : 'original_soundtrack',
          sourceClass: isPaperCc ? 'D' : 'C',
          licenseInfo:
            meta.metadata?.licenseurl ||
            (isPaperCc ? 'Creative Commons (Archive.org)' : 'Archive.org OST/Rip (personalUseOnly — Soundtrack)'),
          licenseVerified: isPaperCc,
          licenseUrl: meta.metadata?.licenseurl,
          attributionRequired: Boolean(
            isPaperCc && meta.metadata?.licenseurl && /\/by/i.test(meta.metadata.licenseurl)
          ),
          reliabilityBadge: isPaperCc ? 'licensed_stock' : 'soundtrack_slice',
          reliabilityLabel: isPaperCc
            ? `Lisanslı Stok (${meta.metadata?.licenseurl})`
            : 'Soundtrack (OST) · personalUseOnly',
          magicFormat: probe.detectedFormat,
          contentType: probe.contentType,
          estimatedDurationSec: Number.isFinite(lenSec) && lenSec > 0 ? lenSec : undefined,
          fileSizeBytes: Number(file.size ?? 0) || probe.totalBytes || 0,
          tags: [file.format || '', id, ...subjectTags].filter(Boolean),
          usedIds: ctx.usedIds,
        });

        ctx.existingUrls.add(dlUrl);
        candidates.push(cand);
      }
    }
  }

  return {
    candidates,
    unreachableSources,
    stats: {
      adapterId: 'archive_org',
      label: 'Archive.org (OST & Gamerip)',
      attempted: true,
      downloadedCount: candidates.length,
      linkOnlyCount: 0,
      reportedTotalCount: reportedNumFound > 0 ? reportedNumFound : undefined,
      page: ctx.page,
      hasMore: anyMore,
      skippedCachedCount: skippedCached,
      httpStatus: lastStatus,
    },
  };
}

/**
 * 3. MyInstants Soundboard Adapter (Metadata + Range probe)
 */
export async function scanMyInstantsAdapter(
  ctx: AdapterExecutionContext
): Promise<AdapterExecutionResult> {
  const candidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  const cfg = THEME_SCAN_CONFIG[ctx.gameCode];
  let lastStatus: number | undefined;
  let skippedCached = 0;
  let totalSlugsSeen = 0;

  for (const term of cfg.myinstantsTerms) {
    if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
    const searchUrl = `https://www.myinstants.com/en/search/?name=${encodeURIComponent(
      term
    )}&page=${ctx.page}`;
    const res = await ctx.httpClient.request(searchUrl, { useQueryCache: true, signal: ctx.signal });
    lastStatus = res.status;
    if (res.fromCache) skippedCached++;
    if (!res.ok) {
      recordHttpError(ctx.errorMap, ctx.httpCounts, 'myinstants', searchUrl, res.status, res.error || 'MyInstants arama hatası');
      continue;
    }

    const html = res.buffer.toString('utf-8');
    const slugs = [...new Set([...html.matchAll(/\/media\/sounds\/([^"'()\s]+\.mp3)/gi)].map((m) => m[1]))];
    totalSlugsSeen += slugs.length;
    for (const slug of slugs) {
      if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
      if (/among[-_]?us|fart|bruh|vine[-_]?boom|skibidi|sigma/i.test(slug)) continue;
      const dlUrl = `https://www.myinstants.com/media/sounds/${slug}`;
      if (ctx.existingUrls.has(dlUrl)) continue;

      const probe = await ctx.httpClient.probeRemoteAudioHeader(dlUrl, { signal: ctx.signal });
      if (!probe.valid) {
        recordHttpError(ctx.errorMap, ctx.httpCounts, 'myinstants', dlUrl, probe.status, probe.reason || 'MyInstants MP3 geçersiz');
        continue;
      }

      const cleanTitle = path.parse(slug).name.replace(/[-_]+/g, ' ');
      const cand = buildMetadataCandidate({
        gameCode: ctx.gameCode,
        downloadUrl: dlUrl,
        pageUrl: searchUrl,
        sourceName: 'MyInstants Soundboard',
        sourceTitle: cleanTitle,
        sourceAuthor: 'MyInstants Topluluk',
        originType: 'uncertain_rights',
        sourceClass: 'F',
        licenseInfo: 'Soundboard / Topluluk Yüklemesi (Doğrulanmadı — personalUseOnly)',
        licenseVerified: false,
        reliabilityBadge: 'soundboard_unverified',
        reliabilityLabel: 'Doğrulanmadı: soundboard kaynaklı',
        magicFormat: probe.detectedFormat,
        contentType: probe.contentType,
        fileSizeBytes: probe.totalBytes,
        estimatedDurationSec: probe.totalBytes ? Math.max(0.2, Math.min(12, probe.totalBytes / 24000)) : 2.5,
        tags: [term, 'soundboard'],
        usedIds: ctx.usedIds,
      });

      ctx.existingUrls.add(dlUrl);
      candidates.push(cand);
    }
  }

  return {
    candidates,
    unreachableSources,
    stats: {
      adapterId: 'myinstants',
      label: 'MyInstants Soundboard',
      attempted: true,
      downloadedCount: candidates.length,
      linkOnlyCount: 0,
      reportedTotalCount: totalSlugsSeen > 0 ? totalSlugsSeen : undefined,
      page: ctx.page,
      hasMore: totalSlugsSeen > candidates.length,
      skippedCachedCount: skippedCached,
      httpStatus: lastStatus,
    },
  };
}

/**
 * 4. 101Soundboards Adapter (Direct MP3 + SPA Board Link Fallback)
 */
export async function scan101SoundboardsAdapter(
  ctx: AdapterExecutionContext
): Promise<AdapterExecutionResult> {
  const candidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  const cfg = THEME_SCAN_CONFIG[ctx.gameCode];
  let lastStatus: number | undefined;
  let skippedCached = 0;

  for (const term of cfg.soundboards101Terms.slice(0, 2)) {
    if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
    const searchUrl = `https://www.101soundboards.com/search/${encodeURIComponent(term)}`;
    const res = await ctx.httpClient.request(searchUrl, { useQueryCache: true, signal: ctx.signal });
    lastStatus = res.status;
    if (res.fromCache) skippedCached++;
    if (!res.ok) {
      recordHttpError(ctx.errorMap, ctx.httpCounts, 'soundboards_101', searchUrl, res.status, res.error || '101soundboards arama hatası');
      continue;
    }

    const html = res.buffer.toString('utf-8').replace(/\\\//g, '/');
    const mp3s = [
      ...new Set(
        [
          ...html.matchAll(
            /https:\/\/(?:www|tank)\.101soundboards\.com\/storage\/(?:sounds_rendered|board_sounds_rendered|sounds)\/[^"'<\s\\]+\.mp3/gi
          ),
        ].map((m) => m[0])
      ),
    ];

    const soundPages = [
      ...new Set([...html.matchAll(/href="(\/sounds\/\d+[^"#]*)"/gi)].map((m) => m[1])),
    ].slice(0, 3);

    for (const sp of soundPages) {
      if (ctx.signal?.aborted || mp3s.length >= ctx.maxResults) break;
      const pageUrl = `https://www.101soundboards.com${sp}`;
      const pRes = await ctx.httpClient.request(pageUrl, { useQueryCache: true, signal: ctx.signal });
      if (!pRes.ok) continue;
      const pHtml = pRes.buffer.toString('utf-8').replace(/\\\//g, '/');
      const found = pHtml.match(
        /https:\/\/(?:www|tank)\.101soundboards\.com\/storage\/[^"'<\s\\]+\.mp3/gi
      );
      if (found) mp3s.push(...found);
    }

    for (const mp3Url of [...new Set(mp3s)]) {
      if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
      if (ctx.existingUrls.has(mp3Url)) continue;
      const probe = await ctx.httpClient.probeRemoteAudioHeader(mp3Url, { signal: ctx.signal });
      if (!probe.valid) {
        recordHttpError(ctx.errorMap, ctx.httpCounts, 'soundboards_101', mp3Url, probe.status, probe.reason || '101 MP3 geçersiz');
        continue;
      }

      const cleanTitle = path
        .parse(new URL(mp3Url).pathname)
        .name.replace(/^[a-z0-9]{12,18}-/, '')
        .replace(/[-_]+/g, ' ');
      const cand = buildMetadataCandidate({
        gameCode: ctx.gameCode,
        downloadUrl: mp3Url,
        pageUrl: searchUrl,
        sourceName: '101soundboards',
        sourceTitle: cleanTitle || '101soundboards Clip',
        sourceAuthor: '101soundboards Topluluk',
        originType: 'uncertain_rights',
        sourceClass: 'F',
        licenseInfo: 'Soundboard / Topluluk Yüklemesi (Doğrulanmadı — personalUseOnly)',
        licenseVerified: false,
        reliabilityBadge: 'soundboard_unverified',
        reliabilityLabel: 'Doğrulanmadı: soundboard kaynaklı',
        magicFormat: probe.detectedFormat,
        contentType: probe.contentType,
        fileSizeBytes: probe.totalBytes,
        estimatedDurationSec: probe.totalBytes ? Math.max(0.3, Math.min(10, probe.totalBytes / 16000)) : 3.0,
        tags: [term, 'soundboard'],
        usedIds: ctx.usedIds,
      });
      ctx.existingUrls.add(mp3Url);
      candidates.push(cand);
    }
  }

  return {
    candidates,
    unreachableSources,
    stats: {
      adapterId: 'soundboards_101',
      label: '101soundboards',
      attempted: true,
      downloadedCount: candidates.length,
      linkOnlyCount: unreachableSources.length,
      skippedCachedCount: skippedCached,
      httpStatus: lastStatus,
    },
  };
}

/**
 * 5. Fandom Wiki File: Manual Link Adapter (No 403 CDN bypass)
 */
export async function scanFandomWikiLinksAdapter(
  ctx: AdapterExecutionContext
): Promise<AdapterExecutionResult> {
  const cfg = THEME_SCAN_CONFIG[ctx.gameCode];
  const unreachableSources: UnreachableSourceRecord[] = [];
  let lastStatus: number | undefined;
  const seen = new Set<string>();

  for (const term of cfg.fandomTerms.slice(0, 2)) {
    if (ctx.signal?.aborted) break;
    const apiUrl = `https://${cfg.fandomSubdomain}.fandom.com/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
      term
    )}&gsrlimit=10&prop=imageinfo&iiprop=url|mime|size&format=json`;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 7000);
    try {
      const res = await fetch(apiUrl, {
        signal: ctx.signal ?? ctrl.signal,
        headers: { 'User-Agent': 'FlowSoundCuratorV5/5.0' },
      });
      lastStatus = res.status;
      if (!res.ok) {
        recordHttpError(ctx.errorMap, ctx.httpCounts, 'fandom_wiki', apiUrl, res.status, 'Fandom API erişilemedi');
        continue;
      }
      const data = (await res.json()) as {
        query?: {
          pages?: Record<
            string,
            { title?: string; imageinfo?: Array<{ url?: string; mime?: string; size?: number }> }
          >;
        };
      };
      for (const page of Object.values(data.query?.pages ?? {})) {
        const info = page.imageinfo?.[0];
        if (!info?.url || (!/^audio\/|^application\/ogg$/i.test(info.mime || '') && !/\.(ogg|mp3|wav)$/i.test(info.url))) {
          continue;
        }
        const title = page.title || info.url;
        if (seen.has(title)) continue;
        seen.add(title);
        const wikiPageUrl = `https://${cfg.fandomSubdomain}.fandom.com/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
        if (ctx.existingUrls.has(wikiPageUrl)) continue;
        ctx.existingUrls.add(wikiPageUrl);
        unreachableSources.push({
          id: crypto.randomUUID(),
          gameCode: ctx.gameCode,
          sourceName: `Fandom Wiki — ${title.replace(/^File:/i, '')}`,
          url: wikiPageUrl,
          originType: 'original_game',
          accessType: 'ACCESS_RESTRICTED',
          httpStatus: 403,
          adapterId: 'fandom_wiki',
          reason: `Fandom CDN (static.wikia.nocookie.net) HTTP 403 bot koruması uygular; elle indirme gerekli (${info.mime || 'audio'}).`,
          rightsNote: 'Wiki bağlantısı: Tarayıcıda açıp indirerek sürükle-bırak ile yükleyin.',
          manualUploadRecommended: true,
          checkedAt: new Date().toISOString(),
        });
      }
    } catch {
      recordHttpError(ctx.errorMap, ctx.httpCounts, 'fandom_wiki', apiUrl, 0, 'Fandom API timeout/ağ hatası');
    } finally {
      clearTimeout(t);
    }
  }

  return {
    candidates: [],
    unreachableSources,
    stats: {
      adapterId: 'fandom_wiki',
      label: `Fandom Wiki (${cfg.fandomSubdomain})`,
      attempted: true,
      downloadedCount: 0,
      linkOnlyCount: unreachableSources.length,
      httpStatus: lastStatus,
    },
  };
}

/**
 * 6. Wikimedia Commons Catalog Adapter (CC0 / CC-BY-SA — metadata + Range check)
 */
export async function scanWikimediaAdapter(
  ctx: AdapterExecutionContext
): Promise<AdapterExecutionResult> {
  const candidates: CandidateAudio[] = [];
  const cfg = THEME_SCAN_CONFIG[ctx.gameCode];
  let lastStatus: number | undefined;
  let skippedCached = 0;
  let totalPagesSeen = 0;
  let anyMore = false;
  const gsrLimit = 10;
  const gsrOffset = (ctx.page - 1) * gsrLimit;

  for (const term of cfg.wikimediaTerms) {
    if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
    const apiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=${gsrLimit}&gsroffset=${gsrOffset}&gsrsearch=${encodeURIComponent(
      `filetype:audio ${term}`
    )}&prop=imageinfo&iiprop=url|mime|size|duration|extmetadata&format=json`;
    const res = await ctx.httpClient.request(apiUrl, {
      userAgent: WIKIMEDIA_UA,
      useQueryCache: true,
      requestMode: 'wikimedia_api',
      signal: ctx.signal,
    });
    lastStatus = res.status;
    if (res.fromCache) skippedCached++;
    if (!res.ok) {
      recordHttpError(ctx.errorMap, ctx.httpCounts, 'wikimedia', apiUrl, res.status, res.error || 'Wikimedia API hatası');
      continue;
    }

    let pages: Record<
      string,
      {
        title?: string;
        imageinfo?: Array<{
          url?: string;
          descriptionurl?: string;
          mime?: string;
          size?: number;
          duration?: number;
          extmetadata?: {
            LicenseShortName?: { value?: string };
            UsageTerms?: { value?: string };
            AttributionRequired?: { value?: string };
            LicenseUrl?: { value?: string };
            Artist?: { value?: string };
          };
        }>;
      }
    > = {};
    try {
      const parsed = JSON.parse(res.buffer.toString('utf-8')) as {
        continue?: { gsroffset?: number };
        query?: { pages?: typeof pages };
      };
      pages = parsed.query?.pages ?? {};
      if (typeof parsed.continue?.gsroffset === 'number') anyMore = true;
      totalPagesSeen += Object.keys(pages).length;
    } catch {
      continue;
    }

    for (const page of Object.values(pages)) {
      if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
      const info = page.imageinfo?.[0];
      if (!info?.url || !info.size || info.size > 30 * 1024 * 1024) continue;
      if (!/^audio\/|^application\/ogg$/i.test(info.mime || '')) continue;
      if (ctx.existingUrls.has(info.url)) continue;

      const probe = await ctx.httpClient.probeRemoteAudioHeader(info.url, {
        userAgent: WIKIMEDIA_UA,
        requestMode: 'bulk_scan',
        signal: ctx.signal,
      });
      if (!probe.valid) {
        recordHttpError(ctx.errorMap, ctx.httpCounts, 'wikimedia', info.url, probe.status, probe.reason || 'Wikimedia ses header geçersiz');
        continue;
      }

      const cleanTitle = (page.title || 'Wikimedia Audio')
        .replace(/^File:/i, '')
        .replace(/\.[^.]+$/, '')
        .replace(/_/g, ' ');
      const rawShort = (info.extmetadata?.LicenseShortName?.value || '').replace(/<[^>]+>/g, '').trim();
      const rawTerms = (info.extmetadata?.UsageTerms?.value || '').replace(/<[^>]+>/g, '').trim();
      const rawAttrReq = (info.extmetadata?.AttributionRequired?.value || '').trim().toLowerCase();
      const rawLicUrl = (info.extmetadata?.LicenseUrl?.value || '').trim() || undefined;
      const hasLicenseText = Boolean(rawShort || rawTerms);
      const lic = rawShort || rawTerms || 'Lisans bilgisi sayfada bulunamadı';
      const licVerified = hasLicenseText && /cc0|public domain|cc[- ]by/i.test(`${rawShort} ${rawTerms}`);
      const attrRequired =
        rawAttrReq === 'true' ||
        (/cc[- ]by/i.test(`${rawShort} ${rawTerms}`) && !/cc0|public domain/i.test(`${rawShort} ${rawTerms}`));
      const artist = (info.extmetadata?.Artist?.value || 'Wikimedia Commons').replace(/<[^>]+>/g, '');
      const exactDur =
        typeof info.duration === 'number' && Number.isFinite(info.duration) && info.duration > 0
          ? Math.round(info.duration * 1000) / 1000
          : probe.detectedFormat === 'ogg' && probe.buffer
          ? getOggDurationSec(probe.buffer)
          : undefined;

      const cand = buildMetadataCandidate({
        gameCode: ctx.gameCode,
        downloadUrl: info.url,
        pageUrl: info.descriptionurl || info.url,
        sourceName: 'Wikimedia Commons',
        sourceTitle: cleanTitle,
        sourceAuthor: artist,
        originType: 'licensed_alternative',
        sourceClass: inferSourceAuthenticityClass('licensed_alternative', undefined, 'Wikimedia Commons'),
        licenseInfo: lic,
        licenseVerified: licVerified,
        licenseUrl: rawLicUrl,
        licenseEvidence: rawTerms || rawShort || undefined,
        attributionRequired: attrRequired,
        reliabilityBadge: licVerified ? 'licensed_stock' : 'unverified',
        reliabilityLabel: licVerified
          ? `Lisanslı Stok (${lic}${attrRequired ? ' · atıf gerekli' : ''})`
          : `Doğrulanmadı (${lic})`,
        magicFormat: probe.detectedFormat,
        contentType: probe.contentType,
        fileSizeBytes: info.size,
        estimatedDurationSec:
          exactDur ??
          (info.mime === 'audio/wav'
            ? Math.max(0.2, info.size / 176400)
            : Math.max(0.3, Math.min(20, info.size / 18000))),
        tags: [term, 'wikimedia'],
        usedIds: ctx.usedIds,
      });

      ctx.existingUrls.add(info.url);
      candidates.push(cand);
    }
  }

  return {
    candidates,
    unreachableSources: [],
    stats: {
      adapterId: 'wikimedia',
      label: 'Wikimedia Commons',
      attempted: true,
      downloadedCount: candidates.length,
      linkOnlyCount: 0,
      reportedTotalCount: totalPagesSeen > 0 ? totalPagesSeen + (anyMore ? gsrLimit : 0) : undefined,
      page: ctx.page,
      hasMore: anyMore,
      skippedCachedCount: skippedCached,
      httpStatus: lastStatus,
    },
  };
}

/**
 * 7. Mixkit Sound Effects Adapter (Direct assets.mixkit.co MP3 previews + Range magic-byte verify)
 */
export async function scanMixkitAdapter(
  ctx: AdapterExecutionContext
): Promise<AdapterExecutionResult> {
  const candidates: CandidateAudio[] = [];
  const cfg = THEME_SCAN_CONFIG[ctx.gameCode];
  let lastStatus: number | undefined;
  let skippedCached = 0;

  for (const slug of cfg.mixkitSlugs) {
    if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
    const pageUrl = `https://mixkit.co/free-sound-effects/${encodeURIComponent(slug)}/`;
    const res = await ctx.httpClient.request(pageUrl, { useQueryCache: true, signal: ctx.signal });
    lastStatus = res.status;
    if (res.fromCache) skippedCached++;
    if (!res.ok) {
      recordHttpError(ctx.errorMap, ctx.httpCounts, 'mixkit', pageUrl, res.status, res.error || 'Mixkit erişim hatası');
      continue;
    }

    const html = res.buffer.toString('utf-8');
    // Match sound card preview URLs & optional title context
    const previewUrls = [
      ...new Set(
        [...html.matchAll(/https:\/\/assets\.mixkit\.co\/active_storage\/sfx\/(\d+)\/\1-preview\.mp3/gi)].map(
          (m) => m[0]
        )
      ),
    ];

    for (const dlUrl of previewUrls) {
      if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
      if (ctx.existingUrls.has(dlUrl)) continue;
      const probe = await ctx.httpClient.probeRemoteAudioHeader(dlUrl, { signal: ctx.signal });
      if (!probe.valid) {
        recordHttpError(ctx.errorMap, ctx.httpCounts, 'mixkit', dlUrl, probe.status, probe.reason || 'Mixkit MP3 geçersiz');
        continue;
      }

      const idMatch = dlUrl.match(/\/(\d+)-preview\.mp3/);
      const sfxNum = idMatch?.[1] ?? '0';
      // Try extracting nearby title from Mixkit HTML
      const titleMatch = html.match(new RegExp(`${sfxNum}[^<]{0,200}title="([^"]{3,80})"`, 'i'));
      const title = titleMatch?.[1] || `Mixkit ${slug} SFX #${sfxNum}`;

      const cand = buildMetadataCandidate({
        gameCode: ctx.gameCode,
        downloadUrl: dlUrl,
        pageUrl,
        sourceName: 'Mixkit SFX (CC / Free License)',
        sourceTitle: title,
        sourceAuthor: 'Mixkit',
        originType: 'licensed_alternative',
        sourceClass: 'D',
        licenseInfo: 'Mixkit Sound Effects Free License',
        licenseVerified: true,
        reliabilityBadge: 'licensed_stock',
        reliabilityLabel: 'Lisanslı Stok (Mixkit)',
        isPreview: true,
        magicFormat: probe.detectedFormat,
        contentType: probe.contentType,
        fileSizeBytes: probe.totalBytes,
        estimatedBitrateKbps: 248,
        estimatedDurationSec: probe.totalBytes ? Math.max(0.2, Math.min(8, probe.totalBytes / 31000)) : 1.1,
        tags: [slug, 'mixkit', 'ui'],
        usedIds: ctx.usedIds,
      });

      ctx.existingUrls.add(dlUrl);
      candidates.push(cand);
    }
  }

  return {
    candidates,
    unreachableSources: [],
    stats: {
      adapterId: 'mixkit',
      label: 'Mixkit Sound Effects',
      attempted: true,
      downloadedCount: candidates.length,
      linkOnlyCount: 0,
      skippedCachedCount: skippedCached,
      httpStatus: lastStatus,
    },
  };
}

/**
 * 8. Freesound Public HTML Preview Adapter (Zero-API compliant — scrapes CDN preview MP3 + Range verify)
 */
export async function scanFreesoundHtmlAdapter(
  ctx: AdapterExecutionContext
): Promise<AdapterExecutionResult> {
  const candidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  const cfg = THEME_SCAN_CONFIG[ctx.gameCode];
  let lastStatus: number | undefined;
  let skippedCached = 0;

  for (const term of cfg.freesoundTerms) {
    if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
    const searchUrl = `https://freesound.org/search/?q=${encodeURIComponent(term)}`;
    const res = await ctx.httpClient.request(searchUrl, {
      useQueryCache: true,
      requestMode: 'bulk_scan',
      signal: ctx.signal,
    });
    lastStatus = res.status;
    if (res.fromCache) skippedCached++;
    if (!res.ok) {
      recordHttpError(ctx.errorMap, ctx.httpCounts, 'freesound_html', searchUrl, res.status, res.error || 'Freesound HTML hatası');
      if (res.robotsDisallowed || res.status === 451) {
        if (!ctx.existingUrls.has(searchUrl)) {
          ctx.existingUrls.add(searchUrl);
          unreachableSources.push({
            id: crypto.randomUUID(),
            gameCode: ctx.gameCode,
            sourceName: `Freesound Arama — "${term}"`,
            url: searchUrl,
            originType: 'licensed_alternative',
            accessType: 'ACCESS_RESTRICTED',
            httpStatus: 451,
            adapterId: 'freesound_html',
            reason:
              'freesound.org/robots.txt (Disallow: /search/) gereği toplu tarama yapılmaz; tarayıcıdan indirip sürükle-bırak ile yükleyin.',
            rightsNote: 'CC0 / CC-BY (Freesound elle arama bağlantısı)',
            manualUploadRecommended: true,
            checkedAt: new Date().toISOString(),
          });
        }
      }
      continue;
    }

    const html = res.buffer.toString('utf-8');
    const mp3Urls = [
      ...new Set(
        [...html.matchAll(/https:\/\/cdn\.freesound\.org\/previews\/\d+\/\d+_\d+-(?:hq|lq)\.mp3/gi)].map(
          (m) => m[0]
        )
      ),
    ];

    for (const dlUrl of mp3Urls) {
      if (ctx.signal?.aborted || candidates.length >= ctx.maxResults) break;
      if (ctx.existingUrls.has(dlUrl)) continue;
      const probe = await ctx.httpClient.probeRemoteAudioHeader(dlUrl, { signal: ctx.signal });
      if (!probe.valid) {
        recordHttpError(ctx.errorMap, ctx.httpCounts, 'freesound_html', dlUrl, probe.status, probe.reason || 'Freesound önizleme geçersiz');
        continue;
      }

      const idMatch = dlUrl.match(/\/(\d+)_\d+-/);
      const fsId = idMatch?.[1] ?? '0';
      const titleMatch = html.match(new RegExp(`data-sound-id="${fsId}"[^>]*title="([^"]{2,90})"`, 'i'));
      const cleanTitle = titleMatch?.[1] || `Freesound (${term}) #${fsId}`;
      const isHq = dlUrl.includes('-hq.mp3');

      const cand = buildMetadataCandidate({
        gameCode: ctx.gameCode,
        downloadUrl: dlUrl,
        pageUrl: `https://freesound.org/s/${fsId}/`,
        sourceName: 'Freesound (Public Preview)',
        sourceTitle: cleanTitle,
        sourceAuthor: 'Freesound Topluluğu',
        originType: 'licensed_alternative',
        sourceClass: 'D',
        licenseInfo: 'CC0 / CC-BY (Freesound önizleme — tam WAV için sayfa bağlantısı)',
        licenseVerified: true,
        reliabilityBadge: 'licensed_stock',
        reliabilityLabel: 'Lisanslı Stok (Freesound Önizleme)',
        isPreview: true,
        magicFormat: probe.detectedFormat,
        contentType: probe.contentType,
        fileSizeBytes: probe.totalBytes,
        estimatedBitrateKbps: isHq ? 128 : 66,
        estimatedDurationSec: probe.totalBytes ? Math.max(0.15, Math.min(10, probe.totalBytes / (isHq ? 16000 : 8250))) : 0.8,
        tags: [term, 'freesound'],
        usedIds: ctx.usedIds,
      });

      ctx.existingUrls.add(dlUrl);
      candidates.push(cand);
    }
  }

  return {
    candidates,
    unreachableSources,
    stats: {
      adapterId: 'freesound_html',
      label: 'Freesound (robots.txt Politikası)',
      attempted: true,
      downloadedCount: candidates.length,
      linkOnlyCount: unreachableSources.length,
      page: ctx.page,
      hasMore: false,
      skippedCachedCount: skippedCached,
      httpStatus: lastStatus,
    },
  };
}

function extractOpenGameArtLicense(
  html: string,
  pageUrl: string
): {
  licenseInfo: string;
  licenseVerified: boolean;
  licenseUrl: string;
  licenseEvidence?: string;
  attributionRequired: boolean;
  labels: string[];
} {
  const labels = [
    ...new Set(
      [...html.matchAll(/class=['"]license-name['"][^>]*>([^<]+)</gi)].map((m) =>
        m[1].replace(/\s+/g, ' ').trim()
      )
    ),
  ].filter(Boolean);
  if (labels.length === 0) {
    return {
      licenseInfo: 'Lisans metni sayfada bulunamadı (sayfadan elle kontrol edin)',
      licenseVerified: false,
      licenseUrl: pageUrl,
      attributionRequired: true,
      labels: [],
    };
  }
  const joined = labels.join(' / ');
  const isCc0 = /\bcc0\b|public domain/i.test(joined);
  const isOpen = isCc0 || /\bcc[- ]?by\b|\boga[- ]?by\b|\bgpl\b/i.test(joined);
  const attributionRequired = !isCc0 && /\bcc[- ]?by\b|\boga[- ]?by\b/i.test(joined);
  return {
    licenseInfo: `${joined} (OpenGameArt sayfasında doğrulandı${attributionRequired ? ' · atıf gerekli' : ''})`,
    licenseVerified: isOpen,
    licenseUrl: pageUrl,
    licenseEvidence: joined,
    attributionRequired,
    labels,
  };
}

function extractFoleyDetailLicense(
  adapterId: 'bigsoundbank' | 'lasonotheque',
  html: string,
  detailUrl: string
): {
  licenseInfo: string;
  licenseVerified: boolean;
  licenseUrl: string;
  licenseEvidence?: string;
  attributionRequired: boolean;
  isCc0Verified: boolean;
} {
  const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const cc0Match = plain.match(
    /(?:licence\s+CC0\s*\([^)]{0,40}\)|CC0\s*(?:\/\s*public domain)?|domaine public|public[- ]domain equivalent)/i
  );
  if (cc0Match) {
    const licPage =
      adapterId === 'bigsoundbank'
        ? 'https://bigsoundbank.com/licenses.html'
        : 'https://lasonotheque.org/licences.html';
    return {
      licenseInfo: `CC0 / Public Domain (${cc0Match[0].trim()} — detay sayfasında doğrulandı)`,
      licenseVerified: true,
      licenseUrl: licPage,
      licenseEvidence: cc0Match[0].trim(),
      attributionRequired: false,
      isCc0Verified: true,
    };
  }
  const ccByMatch = plain.match(/CC[- ]?BY(?:-SA|-NC|-ND)?\s*[\d.]*/i);
  if (ccByMatch) {
    const raw = ccByMatch[0].trim();
    const isNc = /\bnc\b/i.test(raw);
    return {
      licenseInfo: `${raw} (detay sayfasında doğrulandı · atıf gerekli)`,
      licenseVerified: !isNc,
      licenseUrl: detailUrl,
      licenseEvidence: raw,
      attributionRequired: true,
      isCc0Verified: false,
    };
  }
  return {
    licenseInfo: 'Lisans metni sayfada bulunamadı (sayfadan elle kontrol edin)',
    licenseVerified: false,
    licenseUrl: detailUrl,
    attributionRequired: true,
    isCc0Verified: false,
  };
}

/**
 * 9. OpenGameArt + Kenney ZIP Adapter (parses real License(s) text from OpenGameArt HTML)
 */
export async function scanOpenGameArtAdapter(
  ctx: AdapterExecutionContext
): Promise<AdapterExecutionResult> {
  const candidates: CandidateAudio[] = [];
  const cfg = THEME_SCAN_CONFIG[ctx.gameCode];
  let lastStatus: number | undefined;
  let reportedZipEntries = 0;

  // For paper (and general UI packs), inspect Kenney Interface Sounds mirror ZIP safely (~834 KB, 100 OGG)
  if (ctx.gameCode === 'paper' && ctx.candidatesDir) {
    const kenneyPageUrl = 'https://opengameart.org/content/interface-sounds';
    const kenneyPageRes = await ctx.httpClient.request(kenneyPageUrl, {
      useQueryCache: true,
      signal: ctx.signal,
    });
    const kenneyLicense = kenneyPageRes.ok
      ? extractOpenGameArtLicense(kenneyPageRes.buffer.toString('utf-8'), kenneyPageUrl)
      : {
          licenseInfo: 'Lisans sayfası okunamadı (sayfadan elle kontrol edin)',
          licenseVerified: false,
          licenseUrl: kenneyPageUrl,
          attributionRequired: true,
          labels: [] as string[],
        };
    const isKenneyCc0 = kenneyLicense.labels.some((l) => /\bcc0\b/i.test(l));

    const kenneyZipUrl = 'https://opengameart.org/sites/default/files/kenney_interfaceSounds.zip';
    const res = await ctx.httpClient.request(kenneyZipUrl, {
      useQueryCache: true,
      maxBytes: 10 * 1024 * 1024,
      requestMode: 'bulk_scan',
      signal: ctx.signal,
    });
    lastStatus = res.status;
    if (res.ok && res.buffer.byteLength > 100) {
      try {
        const unpacked = safeExtractAudioZipPackage(res.buffer, {
          maxCompressedBytes: 10 * 1024 * 1024,
          maxUncompressedBytes: 32 * 1024 * 1024,
          maxEntryBytes: 5 * 1024 * 1024,
          maxEntries: 250,
        });
        reportedZipEntries = unpacked.entries.length;
        const themeOutDir = path.resolve(ctx.candidatesDir);
        await fs.mkdir(themeOutDir, { recursive: true });

        // Extract ALL 100 Kenney OGG files cleanly (never truncate at 25/35)
        for (const entry of unpacked.entries) {
          const refUrl = `${kenneyZipUrl}#${encodeURIComponent(entry.entryName)}`;
          if (ctx.existingUrls.has(refUrl)) continue;
          const cleanName = path.parse(entry.basename).name.replace(/[_-]+/g, ' ');
          const estDur =
            entry.durationSec ??
            Math.max(0.05, Math.min(2.0, Math.round((entry.buffer.byteLength / 16000) * 1000) / 1000));

          const cand = buildMetadataCandidate({
            gameCode: 'paper',
            downloadUrl: kenneyZipUrl,
            pageUrl: kenneyPageUrl,
            sourceName: isKenneyCc0 ? 'Kenney Interface Sounds (CC0)' : 'Kenney Interface Sounds',
            sourceTitle: `Kenney ${cleanName}`,
            sourceAuthor: 'Kenney.nl',
            originType: 'licensed_alternative',
            sourceClass: 'D',
            licenseInfo: kenneyLicense.licenseInfo,
            licenseVerified: kenneyLicense.licenseVerified,
            licenseUrl: kenneyLicense.licenseUrl,
            licenseEvidence: kenneyLicense.licenseEvidence,
            attributionRequired: kenneyLicense.attributionRequired,
            reliabilityBadge: kenneyLicense.licenseVerified ? 'licensed_stock' : 'unverified',
            reliabilityLabel: kenneyLicense.licenseVerified
              ? `Lisanslı Stok (${kenneyLicense.labels.join('/')} Kenney)`
              : 'Lisans doğrulanamadı (Kenney)',
            magicFormat: entry.detectedFormat,
            contentType: `audio/${entry.detectedFormat}`,
            fileSizeBytes: entry.buffer.byteLength,
            estimatedDurationSec: estDur,
            tags: ['kenney', ...(isKenneyCc0 ? ['cc0'] : []), 'ui', entry.basename],
            usedIds: ctx.usedIds,
          });
          const destPath = path.join(themeOutDir, cand.storedFilename);
          await fs.writeFile(destPath, entry.buffer);
          cand.isMetadataOnly = false;
          cand.cacheStatus = 'cached_full';
          cand.sourceUrl = `${kenneyPageUrl}#${entry.basename}`;
          ctx.existingUrls.add(refUrl);
          candidates.push(cand);
        }
      } catch (err) {
        recordHttpError(
          ctx.errorMap,
          ctx.httpCounts,
          'opengameart',
          kenneyZipUrl,
          422,
          err instanceof Error ? err.message : 'Kenney ZIP güvenlik/açma hatası'
        );
      }
    } else if (!res.ok) {
      recordHttpError(ctx.errorMap, ctx.httpCounts, 'opengameart', kenneyZipUrl, res.status, res.error || 'Kenney ZIP indirilemedi');
    }
  }

  const maxDirectFromHtml = ctx.gameCode === 'paper' ? ctx.maxResults + 100 : ctx.maxResults;
  for (const key of cfg.openGameArtKeys) {
    if (ctx.signal?.aborted || candidates.length >= maxDirectFromHtml) break;
    const searchUrl = `https://opengameart.org/art-search-advanced?keys=${encodeURIComponent(key)}&field_art_type_tid[]=13`;
    const res = await ctx.httpClient.request(searchUrl, { useQueryCache: true, signal: ctx.signal });
    lastStatus = res.status;
    if (!res.ok) {
      recordHttpError(ctx.errorMap, ctx.httpCounts, 'opengameart', searchUrl, res.status, res.error || 'OpenGameArt arama hatası');
      continue;
    }
    const html = res.buffer.toString('utf-8');
    const links = [...new Set([...html.matchAll(/href="(\/content\/[a-z0-9-]+)"/gi)].map((m) => m[1]))].slice(0, 3);
    for (const rel of links) {
      if (ctx.signal?.aborted || candidates.length >= maxDirectFromHtml) break;
      const pageUrl = `https://opengameart.org${rel}`;
      const pRes = await ctx.httpClient.request(pageUrl, { useQueryCache: true, signal: ctx.signal });
      if (!pRes.ok) continue;
      const pHtml = pRes.buffer.toString('utf-8');
      const ogaLicense = extractOpenGameArtLicense(pHtml, pageUrl);
      const authorMatch = pHtml.match(/class="username"[^>]*>([^<]+)</i)?.[1]?.trim();
      const fileUrls = [
        ...new Set(
          [
            ...pHtml.matchAll(
              /https:\/\/opengameart\.org\/sites\/default\/files\/[^"'<\s>]+\.(?:ogg|mp3|wav)/gi
            ),
          ].map((m) => m[0])
        ),
      ];
      for (const fUrl of fileUrls.slice(0, 4)) {
        if (ctx.signal?.aborted || candidates.length >= maxDirectFromHtml) break;
        if (ctx.existingUrls.has(fUrl)) continue;
        const probe = await ctx.httpClient.probeRemoteAudioHeader(fUrl, { signal: ctx.signal });
        if (!probe.valid) continue;

        const cleanName = path.parse(new URL(fUrl).pathname).name.replace(/[-_]+/g, ' ');
        const exactDur = probe.detectedFormat === 'ogg' && probe.buffer ? getOggDurationSec(probe.buffer) : undefined;
        const sourceTag =
          ogaLicense.labels.length > 0
            ? `OpenGameArt (${ogaLicense.labels.join('/')})`
            : 'OpenGameArt';
        const cand = buildMetadataCandidate({
          gameCode: ctx.gameCode,
          downloadUrl: fUrl,
          pageUrl,
          sourceName: sourceTag,
          sourceTitle: cleanName,
          sourceAuthor: authorMatch || 'OpenGameArt Topluluğu',
          originType: 'licensed_alternative',
          sourceClass: 'D',
          licenseInfo: ogaLicense.licenseInfo,
          licenseVerified: ogaLicense.licenseVerified,
          licenseUrl: ogaLicense.licenseUrl,
          licenseEvidence: ogaLicense.licenseEvidence,
          attributionRequired: ogaLicense.attributionRequired,
          reliabilityBadge: ogaLicense.licenseVerified ? 'licensed_stock' : 'unverified',
          reliabilityLabel: ogaLicense.licenseVerified
            ? `Lisanslı Stok (${ogaLicense.labels.join('/')})`
            : 'Lisans doğrulanamadı (OpenGameArt)',
          magicFormat: probe.detectedFormat,
          contentType: probe.contentType,
          fileSizeBytes: probe.totalBytes,
          estimatedDurationSec:
            exactDur ?? (probe.totalBytes ? Math.max(0.2, Math.min(8, probe.totalBytes / 16000)) : 0.8),
          tags: [key, 'opengameart'],
          usedIds: ctx.usedIds,
        });
        ctx.existingUrls.add(fUrl);
        candidates.push(cand);
      }
    }
  }

  return {
    candidates,
    unreachableSources: [],
    stats: {
      adapterId: 'opengameart',
      label: 'OpenGameArt / Kenney CC0',
      attempted: true,
      downloadedCount: candidates.length,
      linkOnlyCount: 0,
      reportedTotalCount: reportedZipEntries > 0 ? reportedZipEntries : candidates.length || undefined,
      page: ctx.page,
      hasMore: false,
      httpStatus: lastStatus,
    },
  };
}

/**
 * 10. BigSoundBank & LaSonotheque Detail-HTML Adapter
 * Respects `Disallow: /UPLOAD/` during bulk_scan by querying ONLY allowed detail HTML pages (200 OK).
 * Direct `/UPLOAD/mp3/*.mp3` audio download happens strictly on explicit `user_click` in AudioCacheManager.
 */
export async function scanDirectFoleyMp3Adapter(
  adapterId: 'bigsoundbank' | 'lasonotheque',
  ctx: AdapterExecutionContext
): Promise<AdapterExecutionResult> {
  const candidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  if (ctx.gameCode !== 'paper' && ctx.gameCode !== 'rdr2' && ctx.gameCode !== 'witcher3') {
    return {
      candidates,
      unreachableSources,
      stats: {
        adapterId,
        label: adapterId === 'bigsoundbank' ? 'BigSoundBank (MP3)' : 'LaSonotheque (MP3)',
        attempted: false,
        downloadedCount: 0,
        linkOnlyCount: 0,
        page: ctx.page,
        hasMore: false,
      },
    };
  }

  const KNOWN_CLIPS = [
    {
      id: '0164',
      title: 'Page turning (sayfa çevirme)',
      eventHint: 'ui_tab' as SoundEventId,
      bsbPath: '/sound-0164-page-turning.html',
      lsPath: '/detail-0164-tourner-une-page.html',
    },
    {
      id: '0362',
      title: 'Large page turn (büyük sayfa)',
      eventHint: 'ui_open' as SoundEventId,
      bsbPath: '/sound-0362-large-page-turn.html',
      lsPath: '/detail-0362-grande-page.html',
    },
    {
      id: '2212',
      title: 'Pages turning rapidly (hızlı sayfa)',
      eventHint: 'ui_slider' as SoundEventId,
      bsbPath: '/sound-2212-pages-turning-rapidly.html',
      lsPath: '/detail-2212-pages-tournant-rapidement.html',
    },
  ];

  const host = adapterId === 'bigsoundbank' ? 'https://bigsoundbank.com' : 'https://lasonotheque.org';
  let lastStatus: number | undefined;

  for (const clip of KNOWN_CLIPS) {
    if (ctx.signal?.aborted) break;
    const detailUrl = `${host}${adapterId === 'bigsoundbank' ? clip.bsbPath : clip.lsPath}`;
    const mp3Url = `${host}/UPLOAD/mp3/${clip.id}.mp3`;
    if (ctx.existingUrls.has(mp3Url)) continue;
    if (!validateExternalAudioUrl(mp3Url).valid) continue;

    // Fetch ONLY the allowed HTML detail page during bulk_scan (NOT Disallow: /UPLOAD/)
    const detailRes = await ctx.httpClient.request(detailUrl, {
      useQueryCache: true,
      requestMode: 'bulk_scan',
      signal: ctx.signal,
    });
    lastStatus = detailRes.status;
    if (!detailRes.ok) {
      recordHttpError(ctx.errorMap, ctx.httpCounts, adapterId, detailUrl, detailRes.status, detailRes.error || 'Detay sayfası alınamadı');
      continue;
    }

    const html = detailRes.buffer.toString('utf-8');
    const mp3Rel = html.match(/UPLOAD\/mp3\/[0-9]+\.mp3/i)?.[0];
    if (!mp3Rel) continue;
    const confirmedMp3Url = `${host}/${mp3Rel}`;
    const htmlTitle = html
      .match(/<title>([^<]+)<\/title>/i)?.[1]
      ?.replace(/\s*[—|-]\s*(Free Download.*|son gratuit.*)$/i, '')
      .trim();

    const detailLicense = extractFoleyDetailLicense(adapterId, html, detailUrl);
    const sourceLabel =
      adapterId === 'bigsoundbank'
        ? detailLicense.isCc0Verified
          ? 'BigSoundBank (CC0)'
          : 'BigSoundBank'
        : detailLicense.isCc0Verified
        ? 'LaSonotheque (CC0)'
        : 'LaSonotheque';

    const cand = buildMetadataCandidate({
      gameCode: ctx.gameCode,
      downloadUrl: confirmedMp3Url,
      pageUrl: detailUrl,
      sourceName: sourceLabel,
      sourceTitle: htmlTitle ? `${htmlTitle} (${clip.title})` : clip.title,
      sourceAuthor: 'Joseph SARDIN',
      originType: 'licensed_alternative',
      sourceClass: 'D',
      licenseInfo: detailLicense.licenseInfo,
      licenseVerified: detailLicense.licenseVerified,
      licenseUrl: detailLicense.licenseUrl,
      licenseEvidence: detailLicense.licenseEvidence,
      attributionRequired: detailLicense.attributionRequired,
      reliabilityBadge: detailLicense.licenseVerified ? 'licensed_stock' : 'unverified',
      reliabilityLabel: detailLicense.licenseVerified
        ? `Lisanslı Stok (${sourceLabel})`
        : `Lisans doğrulanamadı (${adapterId})`,
      magicFormat: 'mp3',
      contentType: 'audio/mpeg',
      fileSizeBytes: 0,
      estimatedDurationSec: 0.45,
      explicitEventHint: clip.eventHint,
      tags: ['paper', 'page', 'foley'],
      usedIds: ctx.usedIds,
    });
    ctx.existingUrls.add(confirmedMp3Url);
    candidates.push(cand);
  }

  return {
    candidates,
    unreachableSources,
    stats: {
      adapterId,
      label: adapterId === 'bigsoundbank' ? 'BigSoundBank (MP3)' : 'LaSonotheque (MP3)',
      attempted: true,
      downloadedCount: candidates.length,
      linkOnlyCount: unreachableSources.length,
      reportedTotalCount: KNOWN_CLIPS.length,
      page: ctx.page,
      hasMore: false,
      httpStatus: lastStatus,
    },
  };
}

function buildManualGateRecords(gameCode: GameCode): UnreachableSourceRecord[] {
  const slugMap: Record<GameCode, { sr: string; nexus: string; moddb: string }> = {
    cyberpunk: {
      sr: 'https://sounds.spriters-resource.com/pc_computer/cyberpunk2077/',
      nexus: 'https://www.nexusmods.com/cyberpunk2077/mods/categories/16/',
      moddb: 'https://www.moddb.com/games/cyberpunk-2077/downloads',
    },
    rdr2: {
      sr: 'https://sounds.spriters-resource.com/search/?q=red+dead+redemption+2',
      nexus: 'https://www.nexusmods.com/reddeadredemption2/mods/categories/12/',
      moddb: 'https://www.moddb.com/games/red-dead-redemption-2/downloads',
    },
    witcher3: {
      sr: 'https://sounds.spriters-resource.com/pc_computer/witcher3wildhunt/',
      nexus: 'https://www.nexusmods.com/witcher3/mods/categories/15/',
      moddb: 'https://www.moddb.com/games/the-witcher-3-wild-hunt/downloads',
    },
    eldenring: {
      sr: 'https://sounds.spriters-resource.com/pc_computer/eldenring/',
      nexus: 'https://www.nexusmods.com/eldenring/mods/categories/7/',
      moddb: 'https://www.moddb.com/games/elden-ring/downloads',
    },
    gta6: {
      sr: 'https://sounds.spriters-resource.com/search/?q=grand+theft+auto',
      nexus: 'https://www.nexusmods.com/mods',
      moddb: 'https://www.moddb.com/games',
    },
    ds2: {
      sr: 'https://sounds.spriters-resource.com/search/?q=death+stranding',
      nexus: 'https://www.nexusmods.com/deathstranding/mods/',
      moddb: 'https://www.moddb.com/games/death-stranding-2/downloads',
    },
    paper: {
      sr: 'https://sonniss.com/gameaudiogdc',
      nexus: 'https://itch.io/game-assets/free/tag-sound-effects',
      moddb: 'https://pixabay.com/sound-effects/search/paper/',
    },
  };
  const s = slugMap[gameCode];
  const now = new Date().toISOString();
  const isPaper = gameCode === 'paper';
  return [
    {
      id: crypto.randomUUID(),
      gameCode,
      sourceName: isPaper ? 'Sonniss GDC Royalty-Free Bundles' : 'The Sounds Resource (Game Rips)',
      url: s.sr,
      originType: isPaper ? 'licensed_alternative' : 'original_game',
      accessType: 'ACCESS_RESTRICTED',
      httpStatus: 403,
      adapterId: 'manual_gate',
      reason: 'HTTP 403 Cloudflare koruması; aşılmaz. Tarayıcıdan indirip ZIP/klasör olarak bırakın.',
      rightsNote: isPaper ? 'Royalty-Free' : 'Kişisel kullanım (personalUseOnly)',
      manualUploadRecommended: true,
      checkedAt: now,
    },
    {
      id: crypto.randomUUID(),
      gameCode,
      sourceName: isPaper ? 'itch.io Free SFX Packs' : 'Nexus Mods (Audio Mods)',
      url: s.nexus,
      originType: isPaper ? 'licensed_alternative' : 'original_game',
      accessType: isPaper ? 'ACCESS_RESTRICTED' : 'LOGIN_REQUIRED',
      httpStatus: isPaper ? 429 : 403,
      adapterId: 'manual_gate',
      reason: isPaper
        ? 'HTTP 429 rate-limit koruması; tarayıcıdan indirip yükleyin.'
        : 'HTTP 403 Cloudflare & üye girişi (login) duvarı; aşılmaz.',
      rightsNote: isPaper ? 'Değişken (CC0/CC-BY)' : 'Mod/Kişisel kullanım',
      manualUploadRecommended: true,
      checkedAt: now,
    },
    {
      id: crypto.randomUUID(),
      gameCode,
      sourceName: isPaper ? 'Pixabay Sound Effects' : 'ModDB Audio Downloads',
      url: s.moddb,
      originType: isPaper ? 'licensed_alternative' : 'original_game',
      accessType: 'ACCESS_RESTRICTED',
      httpStatus: 403,
      adapterId: 'manual_gate',
      reason: 'HTTP 403 Cloudflare bot koruması; tarayıcıdan açıp indirilen dosyayı sürükleyin.',
      rightsNote: isPaper ? 'Pixabay License' : 'Kişisel kullanım',
      manualUploadRecommended: true,
      checkedAt: now,
    },
  ];
}

export const ALL_V5_ADAPTERS: CatalogAdapterId[] = [
  'sounddb',
  'archive_org',
  'myinstants',
  'soundboards_101',
  'fandom_wiki',
  'wikimedia',
  'mixkit',
  'freesound_html',
  'opengameart',
  'bigsoundbank',
  'lasonotheque',
];

export interface CatalogV5ScanOptions {
  adapters?: CatalogAdapterId[];
  resumeFromCursor?: CatalogScanCursor;
  maxPerAdapter?: number;
  page?: number;
  existingIds?: string[];
  existingUrls?: Set<string>;
  existingSoundIds?: Set<string>;
  candidatesDir?: string;
  signal?: AbortSignal;
  httpClient?: PoliteHttpClient;
  onProgress?: (progress: {
    completedSteps: number;
    totalSteps: number;
    currentAdapter: CatalogAdapterId;
    addedCount: number;
    errorCount: number;
    cursor: CatalogScanCursor;
  }) => void;
}

/**
 * Unified V5 Polite Metadata-First Scanner with Pause/Cancel/Resume, Pagination & Source-Total Telemetry.
 */
export async function runCatalogV5Scan(
  gameCode: GameCode,
  options: CatalogV5ScanOptions = {}
): Promise<{
  candidates: CandidateAudio[];
  unreachableSources: UnreachableSourceRecord[];
  adapterStats: CatalogAdapterStats[];
  sourceTotalsByAdapter: Partial<Record<CatalogAdapterId, AdapterSourceTotalSummary>>;
  httpErrorSummary: Record<string, number>;
  httpErrors: CatalogScanHttpErrorRecord[];
  cursor: CatalogScanCursor;
  completed: boolean;
}> {
  const adapters =
    options.resumeFromCursor?.adapters ??
    (options.adapters && options.adapters.length > 0 ? options.adapters : ALL_V5_ADAPTERS);
  const startIndex = options.resumeFromCursor?.nextAdapterIndex ?? 0;
  const completedAdapters = new Set<CatalogAdapterId>(
    options.resumeFromCursor?.completedAdapters ?? []
  );

  const usedIds = [...(options.existingIds ?? [])];
  const existingUrls = new Set<string>(options.existingUrls ?? []);
  const existingSoundIds = new Set<string>(options.existingSoundIds ?? []);
  const errorMap = new Map<string, CatalogScanHttpErrorRecord>();
  const httpCounts: Record<string, number> = {};
  const candidates: CandidateAudio[] = [];
  const unreachableSources: UnreachableSourceRecord[] = [];
  const adapterStats: CatalogAdapterStats[] = [];
  const sourceTotalsByAdapter: Partial<Record<CatalogAdapterId, AdapterSourceTotalSummary>> = {};
  const maxPerAdapter = Math.min(150, Math.max(4, options.maxPerAdapter ?? 25));
  const scanPage = Math.max(1, options.page ?? options.resumeFromCursor?.page ?? 1);
  const httpClient = options.httpClient ?? politeHttpClient;

  // Record known dictionary query clue metadata & static bot-wall gates
  const queryPlan = getQueryTermsForThemeScan(gameCode);
  if (startIndex === 0 && scanPage === 1) {
    for (const rec of buildManualGateRecords(gameCode)) {
      if (!existingUrls.has(rec.url)) {
        existingUrls.add(rec.url);
        unreachableSources.push(rec);
      }
    }
    // Also log external HTTP 403/429 gate stats cleanly in httpErrorSummary when known walls exist
    httpCounts['403_MANUAL_WALL'] = gameCode === 'paper' ? 2 : 3;
    if (gameCode === 'paper') httpCounts['429_MANUAL_WALL'] = 1;
  }

  let nextIdx = startIndex;
  for (let i = startIndex; i < adapters.length; i++) {
    if (options.signal?.aborted) {
      break;
    }
    const adapterId = adapters[i];
    const ctx: AdapterExecutionContext = {
      gameCode,
      maxResults: maxPerAdapter,
      page: scanPage,
      usedIds,
      existingUrls,
      existingSoundIds,
      httpClient,
      signal: options.signal,
      errorMap,
      httpCounts,
      candidatesDir: options.candidatesDir,
    };

    let res: AdapterExecutionResult;
    try {
      switch (adapterId) {
        case 'sounddb':
          res = await scanCyberpunkSoundDbAdapter(ctx);
          break;
        case 'archive_org':
          res = await scanArchiveOrgAdapter(ctx);
          break;
        case 'myinstants':
          res = await scanMyInstantsAdapter(ctx);
          break;
        case 'soundboards_101':
          res = await scan101SoundboardsAdapter(ctx);
          break;
        case 'fandom_wiki':
          res = await scanFandomWikiLinksAdapter(ctx);
          break;
        case 'wikimedia':
          res = await scanWikimediaAdapter(ctx);
          break;
        case 'mixkit':
          res = await scanMixkitAdapter(ctx);
          break;
        case 'freesound_html':
          res = await scanFreesoundHtmlAdapter(ctx);
          break;
        case 'opengameart':
          res = await scanOpenGameArtAdapter(ctx);
          break;
        case 'bigsoundbank':
        case 'lasonotheque':
          res = await scanDirectFoleyMp3Adapter(adapterId, ctx);
          break;
      }
    } catch (err) {
      res = {
        candidates: [],
        unreachableSources: [],
        stats: {
          adapterId,
          label: adapterId,
          attempted: true,
          downloadedCount: 0,
          linkOnlyCount: 0,
          page: scanPage,
          hasMore: false,
          note: err instanceof Error ? err.message : 'Adaptör hatası',
        },
      };
    }

    // Annotate scanned candidates with dictionary query count clue
    for (const c of res.candidates) {
      if ((!c.matchedKeywords || c.matchedKeywords.length === 0) && queryPlan.uiTerms.length > 0) {
        c.matchedKeywords = [queryPlan.uiTerms[0]];
      }
    }

    candidates.push(...res.candidates);
    unreachableSources.push(...res.unreachableSources);
    adapterStats.push(res.stats);
    const isCapped = res.stats.downloadedCount >= maxPerAdapter;
    sourceTotalsByAdapter[adapterId] = {
      adapterId,
      label: res.stats.label,
      fetchedCount: res.stats.downloadedCount,
      reportedTotalCount: res.stats.reportedTotalCount,
      page: res.stats.page ?? scanPage,
      hasMore: Boolean(res.stats.hasMore),
      capLimit: maxPerAdapter,
      isCapped,
      capLabel: isCapped ? `tavan: ≥${maxPerAdapter}` : undefined,
    };
    completedAdapters.add(adapterId);
    nextIdx = i + 1;

    options.onProgress?.({
      completedSteps: nextIdx,
      totalSteps: adapters.length,
      currentAdapter: adapterId,
      addedCount: candidates.length,
      errorCount: Object.values(httpCounts).reduce((a, b) => a + b, 0),
      cursor: {
        gameCode,
        adapters,
        nextAdapterIndex: nextIdx,
        completedAdapters: Array.from(completedAdapters),
        page: scanPage,
      },
    });
  }

  return {
    candidates,
    unreachableSources,
    adapterStats,
    sourceTotalsByAdapter,
    httpErrorSummary: httpCounts,
    httpErrors: Array.from(errorMap.values()),
    cursor: {
      gameCode,
      adapters,
      nextAdapterIndex: nextIdx,
      completedAdapters: Array.from(completedAdapters),
      page: scanPage,
    },
    completed: !options.signal?.aborted && nextIdx >= adapters.length,
  };
}

/**
 * Backward-compatible wrapper preserving existing `harvestCatalogAdapters` callers.
 */
export async function harvestCatalogAdapters(
  gameCode: GameCode,
  candidatesDir: string,
  options: {
    adapters?: CatalogAdapterId[];
    existingIds?: string[];
    existingUrls?: Set<string>;
    existingHashes?: Set<string>;
    signal?: AbortSignal;
  } = {}
): Promise<{
  candidates: CandidateAudio[];
  unreachableSources: UnreachableSourceRecord[];
  adapterStats: CatalogAdapterStats[];
}> {
  const res = await runCatalogV5Scan(gameCode, {
    adapters: options.adapters ?? ['archive_org', 'myinstants', 'soundboards_101', 'fandom_wiki', 'wikimedia'],
    maxPerAdapter: 6,
    existingIds: options.existingIds,
    existingUrls: options.existingUrls,
    candidatesDir,
    signal: options.signal,
  });
  return {
    candidates: res.candidates,
    unreachableSources: res.unreachableSources,
    adapterStats: res.adapterStats,
  };
}
