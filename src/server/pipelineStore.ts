import { targets, screen, slotOf, nearMatch, type Consent } from '../shared/witcherPilot';
import { computeSha256Hex, resolveConfinedPath } from './fileTools';
import { renderEffect } from './themeEffects';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { GAME_THEMES, GAME_THEME_MAP } from '../shared/themes';
import {
  EVENT_IMPORTANCE_MASTERING,
  SOUND_EVENT_MAP,
  SOUND_EVENTS,
  getScopeEvents,
  isValidSoundEventId,
} from '../shared/taxonomy';
import { INITIAL_SOURCE_REGISTRY } from '../shared/sourceRegistry';
import {
  allocateNextCandidateId,
  allocateNextReferenceId,
  clamp,
  classifyCandidateCatalogSection,
  classifySeriesGameMatch,
  computeEffectiveClassBalance,
  computeOverlappingWindows,
  detectAudioMagicBytes,
  evaluateAutoSelectEligibility,
  evaluateDurationWindowStatus,
  evaluateEventDurationFit,
  extractMaxCandidateNumber,
  formatEventFilename,
  formatEventZipRelativePath,
  inferSourceAuthenticityClass,
  isSoundtrackSliceAllowed,
  isUnverifiedPersonalOriginalAllowed,
  resolveCandidateReliability,
  resolvePersonalUseOnly,
  resolveThemeSourceRole,
  sanitizeFilename,
  verifyOfficialOstProvenance,
} from '../shared/rules';
import {
  guessEventFromFilename,
  inferMatchingEventsForCandidate,
  scoreCandidateSuggestion,
} from '../shared/soundDictionary';
import {
  evaluateCandidateForAutoCurator,
  getDefaultGameOnlyMode,
  planThemeAutoCuration,
  rankCandidatesForAutoCurator,
} from '../shared/autoCurator';
import {
  validatePass1NeonJson,
  validatePass2ReviewJson,
  type Pass1CandidateSecurityMeta,
  type Pass1ReferenceMeta,
} from '../shared/neonProtocol';
import type {
  AppServerState,
  AudioCacheStats,
  AuditionReelBatch,
  BackupSizeEstimate,
  CandidateAudio,
  CatalogAdapterId,
  CatalogScanHttpErrorRecord,
  CatalogScanState,
  CoverageMatrixResponse,
  CurationScope,
  DiscoveredGameEvent,
  EventImportanceClass,
  ExternalSourceImportItem,
  FinalSoundAsset,
  GameCode,
  JobProgress,
  NeonImportValidationResult,
  NeonPass1ImportPayload,
  NeonPass2ImportPayload,
  PortableChoicesExport,
  PortableThemeChoices,
  SignatureOstSliceRecommendation,
  SilenceSliceSuggestion,
  SoundCategory,
  SoundEventId,
  SourceAuthenticityClass,
  SourceOriginType,
  SourcePreference,
  SourceRegistryEntry,
  ThemeWorkspaceState,
} from '../shared/types';
import { runFlowComplianceAudit, validateManifestWithAjv } from './flowCompliance';
import { AudioCacheManager } from './audioCache';
import {
  analyzePcmSignal,
  decodeToFloat32Pcm,
  detectSilenceSliceSuggestions,
  formatSourceAudioFormat,
  masterSegmentToWav,
  probeAudioFile,
  renderPreviewSliceWavBuffer,
  TARGET_SAMPLE_RATE,
} from './audioDsp';
import {
  ALL_V5_ADAPTERS,
  harvestCatalogAdapters,
  runCatalogV5Scan,
  type CatalogAdapterStats,
} from './catalogAdapters';
import {
  buildCoverageMatrix,
  computeRecommendedSelectionsForTheme,
  type AutoSuggestPick,
} from './coverageMatrix';
import {
  buildAuditionBundleZip,
  buildInteractionStressReel,
  buildPass1AuditionReels,
  buildPass2FinalAuditionReel,
  buildReferenceAuditionReel,
} from './auditionReel';
import {
  evaluateAntiSlop,
  ingestExternalSourcesFromList,
  isLicenseVerifiedText,
  runAutonomousAudioResearch,
  runMissingEventsTargetedResearch,
} from './researchEngine';
import { runThemePrioritySourceAdapter, verifyBinaryAudioBuffer } from './sourceAdapters';
import { buildAndVerifyZipArchive, buildManifestObject } from './zipPackager';

const DEFAULT_WORKSPACE_ROOT = path.resolve(process.cwd(), 'data', 'workspace');

const ALLOWED_AUDIO_EXTENSIONS = new Set([
  '.wav',
  '.mp3',
  '.ogg',
  '.flac',
  '.m4a',
  '.aif',
  '.aiff',
  '.opus',
]);

type SseListener = (eventName: string, payload: unknown) => void;

function createEmptyThemeState(gameCode: GameCode): ThemeWorkspaceState {
  return {
    gameCode,
    selectedScope: 'PREMIUM',
    highestUsedCandidateNumber: 0,
    candidates: [],
    discoveredEvents: [],
    referenceReel: null,
    pass1Reels: [],
    pass2Reel: null,
    stressReel: null,
    finals: [],
    unreachableSources: [],
  };
}

function createInitialThemes(): Record<GameCode, ThemeWorkspaceState> {
  const map = {} as Record<GameCode, ThemeWorkspaceState>;
  for (const theme of GAME_THEMES) {
    map[theme.code] = createEmptyThemeState(theme.code);
  }
  return map;
}

function mergeSourceRegistry(saved?: SourceRegistryEntry[]): SourceRegistryEntry[] {
  const savedMap = new Map<string, SourceRegistryEntry>();
  if (Array.isArray(saved)) {
    for (const entry of saved) {
      if (entry && typeof entry.sourceId === 'string') {
        savedMap.set(entry.sourceId, entry);
      }
    }
  }
  return INITIAL_SOURCE_REGISTRY.map((base) => {
    const prev = savedMap.get(base.sourceId);
    if (!prev) return { ...base };
    const baseTime = Date.parse(base.verifiedAt || '0') || 0;
    const prevTime = Date.parse(prev.verifiedAt || '0') || 0;
    const preferBase = baseTime > prevTime;
    return {
      ...base,
      verifiedAt: preferBase ? base.verifiedAt : prev.verifiedAt || base.verifiedAt,
      gameVersion: preferBase ? base.gameVersion || prev.gameVersion : prev.gameVersion || base.gameVersion,
      accessType: preferBase ? base.accessType : prev.accessType || base.accessType,
      requiresAccount: preferBase ? base.requiresAccount : prev.requiresAccount ?? base.requiresAccount,
      acquisitionStatus: preferBase ? base.acquisitionStatus : prev.acquisitionStatus || base.acquisitionStatus,
      verifiedAudioCount:
        typeof prev.verifiedAudioCount === 'number'
          ? prev.verifiedAudioCount
          : base.verifiedAudioCount,
      failedDownloadCount:
        typeof prev.failedDownloadCount === 'number'
          ? prev.failedDownloadCount
          : base.failedDownloadCount,
      failureReason: preferBase ? base.failureReason : prev.failureReason ?? base.failureReason,
      notes: preferBase ? base.notes : prev.notes ?? base.notes,
    };
  });
}

export class PipelineStore {
  private readonly workspaceRoot: string;
  private readonly stateFile: string;
  private readonly candidatesRoot: string;
  private readonly reelsRoot: string;
  private readonly masteredRoot: string;
  private readonly quarantineRoot: string;
  private readonly audioCache: AudioCacheManager;
  private themes: Record<GameCode, ThemeWorkspaceState> = createInitialThemes();
  private sourceRegistry: SourceRegistryEntry[] = INITIAL_SOURCE_REGISTRY.map((e) => ({ ...e }));
  private lastBackupExportedAt?: string;
  private lastStateMutationAt?: string;
  private activeJob: JobProgress | null = null;
  private activeAbortController: AbortController | null = null;
  private scanStopMode: 'pause' | 'cancel' | null = null;
  private listeners = new Set<SseListener>();
  private initialized = false;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(workspaceRoot = DEFAULT_WORKSPACE_ROOT, options?: { maxCacheBytes?: number }) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.stateFile = path.join(this.workspaceRoot, 'state.json');
    this.candidatesRoot = path.join(this.workspaceRoot, 'candidates');
    this.reelsRoot = path.join(this.workspaceRoot, 'reels');
    this.masteredRoot = path.join(this.workspaceRoot, 'mastered');
    this.quarantineRoot = path.join(this.workspaceRoot, '_quarantine');
    this.audioCache = new AudioCacheManager(this.workspaceRoot, {
      maxBytes: options?.maxCacheBytes,
    });
  }

  private async scanDiskCandidateFilenames(gameCode: GameCode): Promise<string[]> {
    const dir = resolveConfinedPath(this.candidatesRoot, gameCode);
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      return entries.filter((e) => e.isFile()).map((e) => e.name);
    } catch {
      return [];
    }
  }

  /**
   * Computes and persists the monotonic highest used candidate number for a theme
   * by checking in-memory IDs, stored floor, and disk filename prefixes.
   * Used IDs are NEVER re-issued; gaps (e.g. GT017, GT026) are permanently preserved.
   */
  private async syncHighestUsedCandidateNumber(gameCode: GameCode): Promise<number> {
    const ws = this.themes[gameCode];
    const diskFiles = await this.scanDiskCandidateFilenames(gameCode);
    const prevFloor =
      typeof ws.highestUsedCandidateNumber === 'number' &&
      Number.isFinite(ws.highestUsedCandidateNumber)
        ? Math.floor(ws.highestUsedCandidateNumber)
        : 0;
    const memMax = extractMaxCandidateNumber(
      gameCode,
      ws.candidates.map((c) => c.id)
    );
    const diskMax = extractMaxCandidateNumber(gameCode, diskFiles);
    const highest = Math.max(prevFloor, memMax, diskMax);
    ws.highestUsedCandidateNumber = highest;
    return highest;
  }

  private async getExistingIdsWithFloor(gameCode: GameCode): Promise<{
    existingIds: string[];
    diskFilenames: string[];
    minFloorNumber: number;
  }> {
    const ws = this.themes[gameCode];
    const diskFilenames = await this.scanDiskCandidateFilenames(gameCode);
    const minFloorNumber = await this.syncHighestUsedCandidateNumber(gameCode);
    const prefix = GAME_THEME_MAP[gameCode].idPrefix;
    const existingIds = ws.candidates.map((c) => c.id);
    if (minFloorNumber > 0) {
      const floorId = `${prefix}${String(minFloorNumber).padStart(3, '0')}`;
      if (!existingIds.includes(floorId)) {
        existingIds.push(floorId);
      }
    }
    return { existingIds, diskFilenames, minFloorNumber };
  }

  private async moveFileToQuarantine(srcPath: string, destPath: string): Promise<void> {
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    try {
      await fs.rename(srcPath, destPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EXDEV') {
        await fs.copyFile(srcPath, destPath);
        await fs.unlink(srcPath);
      } else {
        throw err;
      }
    }
  }

  private async quarantineUnregisteredFiles(
    gameCode: GameCode,
    folderKind: 'candidates' | 'mastered' | 'reels',
    activeDir: string,
    registeredFilenames: Set<string>,
    timestampTag: string
  ): Promise<string[]> {
    const quarantined: string[] = [];
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(activeDir, { withFileTypes: true });
    } catch {
      return quarantined;
    }

    const targetDir = path.join(this.quarantineRoot, gameCode, timestampTag, folderKind);
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (registeredFilenames.has(entry.name)) continue;
      const srcPath = resolveConfinedPath(activeDir, entry.name);
      const destPath = resolveConfinedPath(targetDir, entry.name);
      await this.moveFileToQuarantine(srcPath, destPath);
      quarantined.push(path.relative(this.workspaceRoot, destPath).replace(/\\/g, '/'));
    }
    return quarantined;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await fs.mkdir(this.candidatesRoot, { recursive: true });
    await fs.mkdir(this.reelsRoot, { recursive: true });
    await fs.mkdir(this.masteredRoot, { recursive: true });
    try {
      const raw = await fs.readFile(this.stateFile, 'utf-8');
      const parsed = JSON.parse(raw) as {
        sourceRegistry?: SourceRegistryEntry[];
        lastBackupExportedAt?: string;
        lastStateMutationAt?: string;
        themes?: Partial<Record<GameCode, Partial<ThemeWorkspaceState>>>;
      };

      this.sourceRegistry = mergeSourceRegistry(parsed.sourceRegistry);
      if (typeof parsed.lastBackupExportedAt === 'string' && parsed.lastBackupExportedAt.trim()) {
        this.lastBackupExportedAt = parsed.lastBackupExportedAt;
      }
      if (typeof parsed.lastStateMutationAt === 'string' && parsed.lastStateMutationAt.trim()) {
        this.lastStateMutationAt = parsed.lastStateMutationAt;
      }

      if (parsed.themes) {
        for (const theme of GAME_THEMES) {
          const saved = parsed.themes[theme.code];
          if (!saved) continue;

          // Migrate V2 candidates cleanly without ever discarding real audio files
          const usedIds: string[] = [];
          const migratedCandidates: CandidateAudio[] = [];
          if (Array.isArray(saved.candidates)) {
            for (const c of saved.candidates) {
              if (!c || typeof c !== 'object' || !c.storedFilename) continue;
              const filePath = this.getCandidateFilePath(theme.code, c.storedFilename);
              const existsInCandidatesDir = await fs
                .access(filePath)
                .then(() => true)
                .catch(() => false);
              const isRemoteMetadata = Boolean(c.isMetadataOnly || c.audioDownloadUrl);
              if (!existsInCandidatesDir && !isRemoteMetadata) continue;

              const validPrefixRegex = new RegExp(`^${theme.idPrefix}\\d{3,}$`);
              const cid = validPrefixRegex.test(c.id)
                ? c.id
                : allocateNextCandidateId(theme.code, usedIds);
              usedIds.push(cid);

              const validStatus = [
                'collected',
                'in_reel',
                'selected_pass1',
                'rejected_pass1',
                'approved_pass2',
                'rejected_pass2',
                'error',
              ].includes(c.status)
                ? c.status
                : 'collected';

              const isPaperLasono =
                theme.code === 'paper' &&
                typeof c.sourceName === 'string' &&
                /LaSonotheque/i.test(c.sourceName);

              const inferredClass = isPaperLasono
                ? 'B'
                : inferSourceAuthenticityClass(c.originType, c.sourceClass, c.sourceName);
              const promotedForFinal =
                Boolean(c.promotedForFinal) && (inferredClass === 'A' || inferredClass === 'B');
              const seriesMatch = !c.isUserUploaded
                ? classifySeriesGameMatch({
                    gameCode: theme.code,
                    title: c.sourceTitle,
                    sourceUrl: c.sourceUrl || c.audioDownloadUrl,
                    sourceName: c.sourceName,
                    tags: c.matchedKeywords,
                    gameVersion: c.gameVersion,
                  })
                : undefined;
              const isSeriesOtherGame =
                Boolean(c.isSeriesOtherGame) ||
                seriesMatch?.matchStatus === 'other_game_in_series';
              const isUnofficialClaim =
                seriesMatch?.matchStatus === 'unofficial_fan_or_commentary' &&
                (c.originType === 'original_game' ||
                  c.originType === 'original_soundtrack' ||
                  inferredClass === 'A' ||
                  inferredClass === 'B' ||
                  inferredClass === 'C');
              const isOstOrArchive =
                !c.isUserUploaded &&
                !isSeriesOtherGame &&
                !isUnofficialClaim &&
                (c.originType === 'original_soundtrack' ||
                  inferredClass === 'C' ||
                  (typeof c.sourceName === 'string' &&
                    /archive\.org/i.test(c.sourceName) &&
                    c.originType !== 'licensed_alternative')) &&
                (/archive\.org/i.test(c.sourceName || '') ||
                  /archive\.org/i.test(c.sourceUrl || c.audioDownloadUrl || '') ||
                  c.officialOstVerified !== undefined ||
                  /\b(cover|version|remix|piano|cello|tribute|lo[\s-]*fi|orchestral|8[\s-]*bit|chiptune|instrumental|karaoke|fan[\s_-]*made|fanmade|fan[\s_-]*ost|unreleased|unofficial|concept|bootleg)\b/i.test(
                    `${c.sourceTitle ?? ''} ${c.sourceAlbum ?? ''}`.replace(/[_-]+/g, ' ')
                  ));
              const ostVerification = isOstOrArchive
                ? verifyOfficialOstProvenance({
                    gameCode: theme.code,
                    title: c.sourceTitle,
                    sourceUrl: c.sourceUrl || c.audioDownloadUrl,
                    sourceName: c.sourceName,
                    sourceAuthor: c.sourceAuthor,
                    sourceAlbum: c.sourceAlbum,
                    sourcePublisher: c.sourcePublisher,
                    sourceCollection: c.sourceCollection,
                    sourceUploader: c.sourceUploader,
                    tags: c.matchedKeywords,
                    originType: c.originType,
                    sourceClass: inferredClass,
                    officialOstVerified: c.officialOstVerified,
                  })
                : undefined;
              const isUnverifiedOst = Boolean(ostVerification && !ostVerification.verified);
              const officialOstVerified = ostVerification
                ? ostVerification.verified
                : c.officialOstVerified;
              const officialOstVerificationReason = ostVerification
                ? ostVerification.reason
                : c.officialOstVerificationReason;

              const resolvedOriginType =
                isUnofficialClaim || isUnverifiedOst ? 'uncertain_rights' : c.originType;
              const resolvedSourceClass =
                isUnofficialClaim || isUnverifiedOst ? 'F' : inferredClass;
              const resolvedLicenseVerified = isUnverifiedOst ? false : Boolean(c.licenseVerified);
              const resolvedReliability = resolveCandidateReliability({
                originType: resolvedOriginType,
                sourceClass: resolvedSourceClass,
                sourceName: c.sourceName,
                licenseVerified: resolvedLicenseVerified,
                explicitBadge: isSeriesOtherGame
                  ? 'other_game_in_series'
                  : isUnofficialClaim || isUnverifiedOst
                  ? 'unverified'
                  : officialOstVerified === true
                  ? 'soundtrack_slice'
                  : c.sourceReliabilityBadge,
                explicitLabel: isSeriesOtherGame
                  ? `Başka Oyun (${seriesMatch?.gameVersion || c.gameVersion || 'Seri'})`
                  : isUnofficialClaim
                  ? seriesMatch?.reason || c.sourceReliabilityLabel
                  : isUnverifiedOst
                  ? ostVerification?.reason || 'Resmî olduğu doğrulanmadı'
                  : officialOstVerified === true
                  ? 'Resmî Soundtrack (OST) · personalUseOnly'
                  : c.sourceReliabilityLabel,
                isSeriesOtherGame,
                gameVersion: seriesMatch?.gameVersion || c.gameVersion,
                officialOstVerified,
                officialOstVerificationReason,
              });
              const resolvedSection = classifyCandidateCatalogSection({
                originType: resolvedOriginType,
                sourceClass: resolvedSourceClass,
                sourceName: c.sourceName,
                sourceReliabilityBadge: resolvedReliability.badge,
                gameCode: theme.code,
                sourceTitle: c.sourceTitle,
                sourceUrl: c.sourceUrl || c.audioDownloadUrl,
                sourceAuthor: c.sourceAuthor,
                sourceAlbum: c.sourceAlbum,
                sourcePublisher: c.sourcePublisher,
                sourceCollection: c.sourceCollection,
                officialOstVerified,
                tags: c.matchedKeywords,
                gameVersion: seriesMatch?.gameVersion || c.gameVersion,
                isSeriesOtherGame,
              });
              const personalUseOnly = resolvePersonalUseOnly({
                gameCode: theme.code,
                sourceClass: resolvedSourceClass,
                originType: resolvedOriginType,
                licenseInfo: c.licenseInfo,
                licenseVerified: resolvedLicenseVerified,
                explicitPersonalUseOnly:
                  isSeriesOtherGame || isUnofficialClaim || isUnverifiedOst
                    ? true
                    : c.personalUseOnly,
                promotedForFinal,
              });
              const candDuration = c.dsp?.durationSec || c.estimatedDurationSec;

              migratedCandidates.push({
                ...c,
                id: cid,
                status: validStatus,
                originType: resolvedOriginType,
                sourceClass: resolvedSourceClass,
                isReference: isPaperLasono ? true : c.isReference,
                promotedForFinal: promotedForFinal || undefined,
                personalUseOnly,
                gameVersion: seriesMatch?.gameVersion || c.gameVersion,
                isSeriesOtherGame: isSeriesOtherGame || undefined,
                officialOstVerified,
                officialOstVerificationReason,
                sourceReliabilityBadge: resolvedReliability.badge,
                sourceReliabilityLabel: resolvedReliability.label,
                catalogSection: resolvedSection,
                eligibleForAutoSelect: evaluateAutoSelectEligibility({
                  originType: resolvedOriginType,
                  sourceClass: resolvedSourceClass,
                  sourceName: c.sourceName,
                  sourceReliabilityBadge: resolvedReliability.badge,
                  durationSec: candDuration,
                  gameCode: theme.code,
                  sourceTitle: c.sourceTitle,
                  sourceUrl: c.sourceUrl || c.audioDownloadUrl,
                  sourceAuthor: c.sourceAuthor,
                  sourceAlbum: c.sourceAlbum,
                  sourcePublisher: c.sourcePublisher,
                  sourceCollection: c.sourceCollection,
                  officialOstVerified,
                  tags: c.matchedKeywords,
                  gameVersion: seriesMatch?.gameVersion || c.gameVersion,
                  isSeriesOtherGame,
                  catalogSection: resolvedSection,
                }),
                targetEventHint: c.targetEventHint ?? c.targetCategoryHint ?? 'auto',
                licenseVerified: resolvedLicenseVerified,
              });
            }
          }

          if (theme.code === 'paper') {
            const existingRefIds = migratedCandidates
              .filter((c) => c.isReference && c.referenceId)
              .map((c) => c.referenceId!);
            for (const cand of migratedCandidates) {
              if (cand.isReference && !cand.referenceId) {
                const nextRef = allocateNextReferenceId(existingRefIds);
                existingRefIds.push(nextRef);
                cand.referenceId = nextRef;
              }
            }
          }

          // Preserve ALL existing Zero-API finals (e.g. 6/6 Pass-2 Approved Cyberpunk WAVs!) and backfill V3 metadata
          const migratedFinals: FinalSoundAsset[] = [];
          if (Array.isArray(saved.finals)) {
            for (const f of saved.finals) {
              if (!f || typeof f !== 'object' || !f.neonAnalysis || !f.verification) continue;
              const wavPath = this.getMasteredFilePath(theme.code, f.outputFilename);
              const wavExists = await fs
                .access(wavPath)
                .then(() => true)
                .catch(() => false);
              if (!wavExists) continue;

              const eventId: SoundEventId =
                f.eventId && isValidSoundEventId(f.eventId) ? f.eventId : f.category;
              const eventSpec = SOUND_EVENT_MAP[eventId];
              const eventClass = f.eventClass ?? eventSpec.importance;
              const relativeGainDb =
                f.relativeGainDb ?? EVENT_IMPORTANCE_MASTERING[eventClass].relativeGainDb;
              const sourceClass = inferSourceAuthenticityClass(
                f.originType,
                f.sourceClass,
                f.sourceName
              );

              const personalUseOnly = resolvePersonalUseOnly({
                gameCode: theme.code,
                sourceClass,
                originType: f.originType,
                licenseInfo: f.licenseInfo,
                licenseVerified: Boolean(f.licenseVerified),
                explicitPersonalUseOnly: f.personalUseOnly,
                promotedForFinal: f.promotedFromReference,
              });

              migratedFinals.push({
                ...f,
                eventId,
                eventClass,
                relativeGainDb,
                sourceClass,
                personalUseOnly,
                neonAnalysis: {
                  ...f.neonAnalysis,
                  referenceIds: f.neonAnalysis.referenceIds ?? [],
                  referenceMatchStatus:
                    f.neonAnalysis.referenceMatchStatus ??
                    ((f.neonAnalysis.referenceIds?.length ?? 0) > 0
                      ? 'VERIFIED_REFERENCE_MATCHED'
                      : 'UNVERIFIED_IDENTITY'),
                },
              });
            }
          }

          const selectedScope: CurationScope =
            saved.selectedScope === 'ESSENTIAL' ||
            saved.selectedScope === 'PREMIUM' ||
            saved.selectedScope === 'COMPLETE'
              ? saved.selectedScope
              : 'PREMIUM';

          const diskFilesForTheme = await this.scanDiskCandidateFilenames(theme.code);
          const highestUsedCandidateNumber = Math.max(
            typeof saved.highestUsedCandidateNumber === 'number' &&
              Number.isFinite(saved.highestUsedCandidateNumber)
              ? Math.floor(saved.highestUsedCandidateNumber)
              : 0,
            extractMaxCandidateNumber(
              theme.code,
              migratedCandidates.map((c) => c.id)
            ),
            extractMaxCandidateNumber(theme.code, diskFilesForTheme)
          );

          this.themes[theme.code] = {
            gameCode: theme.code,
            selectedScope,
            classGainOffsetsDb: saved.classGainOffsetsDb,
            highestUsedCandidateNumber,
            candidates: migratedCandidates,
            discoveredEvents: Array.isArray(saved.discoveredEvents) ? saved.discoveredEvents : [],
            referenceReel: saved.referenceReel ?? null,
            pass1Reels: Array.isArray(saved.pass1Reels) ? saved.pass1Reels : [],
            pass2Reel: saved.pass2Reel ?? null,
            stressReel: saved.stressReel ?? null,
            finals: migratedFinals,
            unreachableSources: Array.isArray(saved.unreachableSources)
              ? saved.unreachableSources
              : [],
            catalogScan: saved.catalogScan,
            lastImportedPass1Json: saved.lastImportedPass1Json,
            lastImportedPass2Json: saved.lastImportedPass2Json,
            lastResearchAt: saved.lastResearchAt,
            lastMasteredAt: saved.lastMasteredAt,
          };

          if (
            theme.code === 'paper' &&
            migratedCandidates.some((c) => c.isReference) &&
            !this.themes[theme.code].referenceReel
          ) {
            const reelsDir = resolveConfinedPath(this.reelsRoot, 'paper');
            this.themes.paper.referenceReel = await buildReferenceAuditionReel(
              'paper',
              migratedCandidates,
              (cand) => this.getCandidateFilePath('paper', cand.storedFilename),
              reelsDir
            );
          }
        }
      }
    } catch {
      // Fresh workspace
    }
    this.initialized = true;
  }

  private persist(options: { markMutation?: boolean } = {}): Promise<void> {
    if (options.markMutation !== false) {
      this.lastStateMutationAt = new Date().toISOString();
    }
    const run = async () => {
      await fs.mkdir(this.workspaceRoot, { recursive: true });
      const payload = JSON.stringify(
        {
          schemaVersion: '3.0.0',
          lastBackupExportedAt: this.lastBackupExportedAt,
          lastStateMutationAt: this.lastStateMutationAt,
          sourceRegistry: this.sourceRegistry,
          themes: this.themes,
        },
        null,
        2
      );
      const tmpPath = `${this.stateFile}.${process.pid}.${Date.now()}.${Math.random()
        .toString(36)
        .slice(2, 8)}.tmp`;
      await fs.writeFile(tmpPath, payload, 'utf-8');
      try {
        await fs.rename(tmpPath, this.stateFile);
      } catch (err) {
        await fs.unlink(tmpPath).catch(() => {});
        throw err;
      }
    };
    const next = this.persistChain.then(run, run);
    this.persistChain = next.catch(() => {});
    return next;
  }

  subscribe(listener: SseListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(eventName: string, payload: unknown): void {
    for (const listener of this.listeners) {
      try {
        listener(eventName, payload);
      } catch {
        // Ignore broken subscriber stream
      }
    }
  }

  isCyberpunkPilotVerified(): boolean {
    const cp = this.themes.cyberpunk;
    const startCount = cp.finals.filter(
      (f) => (f.eventId ?? f.category) === 'start' && f.verification.passed
    ).length;
    const endCount = cp.finals.filter(
      (f) => (f.eventId ?? f.category) === 'end' && f.verification.passed
    ).length;
    return startCount >= 3 && endCount >= 3;
  }

  getSourceRegistry(): SourceRegistryEntry[] {
    return this.sourceRegistry;
  }

  getState(): AppServerState {
    return {
      mode: 'zero-api-external-neon',
      schemaVersion: '3.0.0',
      cyberpunkPilotVerified: this.isCyberpunkPilotVerified(),
      lastBackupExportedAt: this.lastBackupExportedAt,
      lastStateMutationAt: this.lastStateMutationAt,
      activeJob: this.activeJob,
      sourceRegistry: this.sourceRegistry,
      themes: this.themes,
    };
  }

  getCandidateFilePath(gameCode: GameCode, storedFilename: string): string {
    const dir = resolveConfinedPath(this.candidatesRoot, gameCode);
    return resolveConfinedPath(dir, storedFilename);
  }

  getReelFilePath(gameCode: GameCode, filename: string): string {
    const dir = resolveConfinedPath(this.reelsRoot, gameCode);
    return resolveConfinedPath(dir, filename);
  }

  getMasteredFilePath(gameCode: GameCode, outputFilename: string): string {
    const dir = resolveConfinedPath(this.masteredRoot, gameCode);
    return resolveConfinedPath(dir, outputFilename);
  }

  private updateJob(partial: Partial<JobProgress>): void {
    if (!this.activeJob) return;
    this.activeJob = {
      ...this.activeJob,
      ...partial,
      updatedAt: new Date().toISOString(),
    };
    this.emit('job', this.activeJob);
  }

  cancelActiveJob(jobId?: string): boolean {
    if (!this.activeJob || this.activeJob.status !== 'running') {
      return false;
    }
    if (jobId && this.activeJob.jobId !== jobId) {
      return false;
    }
    this.activeAbortController?.abort();
    this.updateJob({
      status: 'cancelled',
      phase: 'İptal Edildi',
      detail: 'İşlem kullanıcı tarafından güvenle durduruldu.',
    });
    this.emit('state', this.getState());
    return true;
  }

  private mergeDiscoveredEvents(
    existing: DiscoveredGameEvent[],
    incoming: DiscoveredGameEvent[]
  ): DiscoveredGameEvent[] {
    const byKey = new Map<string, DiscoveredGameEvent>();
    for (const ev of existing) byKey.set(ev.eventKey, ev);
    for (const ev of incoming) {
      const prev = byKey.get(ev.eventKey);
      byKey.set(ev.eventKey, {
        ...prev,
        ...ev,
        previewVerified: ev.previewVerified || prev?.previewVerified,
      });
    }
    return Array.from(byKey.values());
  }

  /**
   * Updates the active curation scope (ESSENTIAL / PREMIUM / COMPLETE) and refreshes Pass 1 V3 prompts.
   */
  async setThemeScope(gameCode: GameCode, scope: CurationScope): Promise<ThemeWorkspaceState> {
    await this.init();
    const workspace = this.themes[gameCode];
    workspace.selectedScope = scope;
    if (workspace.candidates.length > 0) {
      await this.rebuildPass1Reels(gameCode);
    } else {
      await this.persist();
      this.emit('state', this.getState());
    }
    return workspace;
  }

  /**
   * Marks or unmarks a candidate as a Verified Reference Audio (`REF001`..),
   * immediately rebuilding `reference_reel.mp3` and Pass 1 Reels.
   */
  async toggleCandidateReference(
    gameCode: GameCode,
    candidateId: string,
    isReference: boolean
  ): Promise<{
    candidate: CandidateAudio;
    referenceReel: AuditionReelBatch | null;
    pass1Reels: AuditionReelBatch[];
  }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const cand = workspace.candidates.find((c) => c.id === candidateId);
    if (!cand) {
      throw new Error(`Aday ses bulunamadı (${candidateId}).`);
    }

    if (isReference) {
      const existingRefs = workspace.candidates
        .filter((c) => c.isReference && c.referenceId)
        .map((c) => c.referenceId!);
      cand.isReference = true;
      cand.referenceId = cand.referenceId || allocateNextReferenceId(existingRefs);
    } else {
      cand.isReference = false;
      cand.referenceId = undefined;
      cand.promotedForFinal = false;
      cand.promotedAt = undefined;
    }

    const pass1Reels = await this.rebuildPass1Reels(gameCode);
    return {
      candidate: cand,
      referenceReel: workspace.referenceReel ?? null,
      pass1Reels,
    };
  }

  /**
   * Explicitly promotes (or demotes) a Class A/B reference candidate for final selection.
   * - Class C (soundtrack / full song, e.g. GT011) is ALWAYS rejected.
   * - Promoted Class A/B references are forced to `personalUseOnly = true`.
   */
  async promoteReferenceCandidate(
    gameCode: GameCode,
    candidateId: string,
    promoted: boolean
  ): Promise<{
    candidate: CandidateAudio;
    pass1Reels: AuditionReelBatch[];
  }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const cand = workspace.candidates.find((c) => c.id === candidateId);
    if (!cand) {
      throw new Error(`Aday ses bulunamadı (${candidateId}).`);
    }

    const resolvedClass = inferSourceAuthenticityClass(
      cand.originType,
      cand.sourceClass,
      cand.sourceName
    );

    if (promoted) {
      if (resolvedClass === 'C' || cand.originType === 'original_soundtrack') {
        throw new Error(
          `Sınıf C (soundtrack / tam şarkı) hiçbir şekilde finale terfi ettirilemez (${candidateId}).`
        );
      }
      if (resolvedClass !== 'A' && resolvedClass !== 'B') {
        throw new Error(
          `Yalnızca Sınıf A veya B orijinal oyun referansları finale terfi ettirilebilir (${candidateId}, mevcut sınıf: ${resolvedClass}).`
        );
      }
      cand.promotedForFinal = true;
      cand.promotedAt = new Date().toISOString();
      cand.personalUseOnly = true;
    } else {
      cand.promotedForFinal = false;
      cand.promotedAt = undefined;
    }

    const pass1Reels = await this.rebuildPass1Reels(gameCode);
    return { candidate: cand, pass1Reels };
  }

  /**
   * Rebuilds Verified Reference Reel (if any references exist) AND Pass 1 Audition Reel MP3(s),
   * manifest JSON(s), and V3 Neon Prompt(s) automatically without ever modifying originals.
   */
  async rebuildPass1Reels(gameCode: GameCode, signal?: AbortSignal): Promise<AuditionReelBatch[]> {
    await this.init();
    const workspace = this.themes[gameCode];
    const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
    await fs.mkdir(reelsDir, { recursive: true });

    const localCandidates = workspace.candidates.filter((c) => !c.isMetadataOnly);

    const referenceReel = await buildReferenceAuditionReel(
      gameCode,
      localCandidates,
      (cand) => this.getCandidateFilePath(gameCode, cand.storedFilename),
      reelsDir,
      signal
    );
    workspace.referenceReel = referenceReel;

    const batches = await buildPass1AuditionReels(
      gameCode,
      localCandidates,
      (cand) => this.getCandidateFilePath(gameCode, cand.storedFilename),
      reelsDir,
      signal,
      {
        scope: workspace.selectedScope ?? 'PREMIUM',
        referenceReel,
      }
    );

    workspace.pass1Reels = batches;
    const includedBaseIds = new Set(
      batches.flatMap((b) => b.entries.map((e) => e.baseCandidateId))
    );
    for (const cand of workspace.candidates) {
      if (includedBaseIds.has(cand.id) && cand.status === 'collected') {
        cand.status = 'in_reel';
      }
    }

    await this.persist();
    this.emit('state', this.getState());
    return batches;
  }

  /**
   * Builds or rebuilds the Interaction Stress Reel (`interaction_stress_reel.mp3`) from mastered finals.
   */
  async buildStressReel(gameCode: GameCode): Promise<AuditionReelBatch | null> {
    await this.init();
    const workspace = this.themes[gameCode];
    if (workspace.finals.length === 0) {
      throw new Error('Stres testi oluşturmak için en az 1 master yapılmış final WAV gereklidir.');
    }
    const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
    workspace.stressReel = await buildInteractionStressReel(
      gameCode,
      workspace.finals,
      (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
      reelsDir
    );
    await this.persist();
    this.emit('state', this.getState());
    return workspace.stressReel;
  }

  /**
   * Runs the dedicated per-game Priority Source Registry adapter (SoundDB, six.mics.dev,
   * femga RDR2 Lua, Yonder Wwise, LaSonotheque/Kenney CC0) and updates registry + verified refs.
   */
  async verifyThemeRegistry(gameCode: GameCode): Promise<{
    summary: string;
    discoveredEventsCount: number;
    acquiredCandidatesCount: number;
    referenceReel: AuditionReelBatch | null;
    pass1Reels: AuditionReelBatch[];
  }> {
    await this.init();
    if (this.activeJob?.status === 'running') {
      throw new Error('Şu anda devam eden başka bir işlem var.');
    }

    const jobId = `job_reg_${crypto.randomBytes(4).toString('hex')}`;
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    const now = new Date().toISOString();

    this.activeJob = {
      jobId,
      type: 'registry_verify',
      gameCode,
      status: 'running',
      phase: 'Öncelikli Kaynak Defteri Doğrulanıyor',
      detail: `${GAME_THEME_MAP[gameCode].name} için doğrulanmış oyun kaynakları ve olay veritabanları sorgulanıyor...`,
      completedSteps: 1,
      totalSteps: 3,
      startedAt: now,
      updatedAt: now,
    };
    this.emit('job', this.activeJob);

    const workspace = this.themes[gameCode];
    const candidatesDir = resolveConfinedPath(this.candidatesRoot, gameCode);

    try {
      const { existingIds } = await this.getExistingIdsWithFloor(gameCode);
      const existingRefIds = workspace.candidates
        .filter((c) => c.referenceId)
        .map((c) => c.referenceId!);
      const existingHashes = new Set(
        workspace.candidates.map((c) => c.sha256).filter((h): h is string => Boolean(h))
      );
      const existingSoundIds = new Set(
        workspace.candidates
          .map((c) => c.gameSoundHashId)
          .filter((h): h is string => Boolean(h))
      );

      const adapterResult = await runThemePrioritySourceAdapter(
        gameCode,
        candidatesDir,
        this.sourceRegistry,
        {
          existingIds,
          existingRefIds,
          existingHashes,
          existingSoundIds,
          fetchReferencePreviews: true,
          signal: abortController.signal,
        }
      );

      this.sourceRegistry = adapterResult.updatedRegistry;
      workspace.discoveredEvents = this.mergeDiscoveredEvents(
        workspace.discoveredEvents ?? [],
        adapterResult.discoveredEvents
      );
      for (const cand of adapterResult.acquiredCandidates) {
        workspace.candidates.push(cand);
      }
      if (adapterResult.unreachableSources.length > 0) {
        workspace.unreachableSources = [
          ...workspace.unreachableSources,
          ...adapterResult.unreachableSources,
        ].slice(-30);
      }
      workspace.lastResearchAt = new Date().toISOString();

      let pass1Reels = workspace.pass1Reels;
      if (workspace.candidates.length > 0) {
        this.updateJob({
          phase: 'Referans & Audition Reel Güncelleniyor',
          detail: 'Doğrulanmış referans ve aday MP3 paketleri yeniden oluşturuluyor...',
          completedSteps: 2,
        });
        pass1Reels = await this.rebuildPass1Reels(gameCode, abortController.signal);
      } else {
        await this.persist();
      }

      this.updateJob({
        status: 'completed',
        phase: 'Kaynak Defteri Doğrulandı',
        detail: adapterResult.summary,
        completedSteps: 3,
      });
      this.emit('state', this.getState());

      return {
        summary: adapterResult.summary,
        discoveredEventsCount: workspace.discoveredEvents.length,
        acquiredCandidatesCount: adapterResult.acquiredCandidates.length,
        referenceReel: workspace.referenceReel ?? null,
        pass1Reels,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kaynak doğrulaması başarısız oldu.';
      this.updateJob({
        status: 'failed',
        phase: 'Kaynak Doğrulama Hatası',
        detail: msg,
        error: msg,
      });
      this.emit('state', this.getState());
      throw err;
    } finally {
      this.activeAbortController = null;
    }
  }

  /**
   * Stage 1: Priority Game Source Registry FIRST + Optional Licensed Alternatives (Strict Source Quality Gate)
   * + Automatic Reference Reel & Pass 1 Audition Reel Build.
   */
  async runResearch(
    gameCode: GameCode,
    sourcePreference: SourcePreference,
    maxPerCategory = 5
  ): Promise<{
    jobId: string;
    discoveredCount: number;
    discoveredEventsCount: number;
    unreachableCount: number;
    pass1Reels: AuditionReelBatch[];
  }> {
    await this.init();
    if (this.activeJob?.status === 'running') {
      throw new Error('Şu anda devam eden başka bir işlem var.');
    }

    const jobId = `job_res_${crypto.randomBytes(4).toString('hex')}`;
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    const now = new Date().toISOString();

    this.activeJob = {
      jobId,
      type: 'research',
      gameCode,
      status: 'running',
      phase: 'Öncelikli Oyun Kaynakları Taranıyor',
      detail: `${GAME_THEME_MAP[gameCode].name} için öncelikli kaynak defteri ve olay veritabanı sorgulanıyor...`,
      completedSteps: 0,
      totalSteps: 14,
      startedAt: now,
      updatedAt: now,
    };
    this.emit('job', this.activeJob);

    const workspace = this.themes[gameCode];
    const candidatesDir = resolveConfinedPath(this.candidatesRoot, gameCode);

    try {
      const { existingIds: phaseAIds } = await this.getExistingIdsWithFloor(gameCode);
      // Phase A: ALWAYS query dedicated Priority Source Registry adapter first!
      const adapterResult = await runThemePrioritySourceAdapter(
        gameCode,
        candidatesDir,
        this.sourceRegistry,
        {
          existingIds: phaseAIds,
          existingRefIds: workspace.candidates
            .filter((c) => c.referenceId)
            .map((c) => c.referenceId!),
          existingHashes: new Set(
            workspace.candidates.map((c) => c.sha256).filter((h): h is string => Boolean(h))
          ),
          existingSoundIds: new Set(
            workspace.candidates
              .map((c) => c.gameSoundHashId)
              .filter((h): h is string => Boolean(h))
          ),
          fetchReferencePreviews: true,
          signal: abortController.signal,
        }
      );

      this.sourceRegistry = adapterResult.updatedRegistry;
      workspace.discoveredEvents = this.mergeDiscoveredEvents(
        workspace.discoveredEvents ?? [],
        adapterResult.discoveredEvents
      );
      for (const cand of adapterResult.acquiredCandidates) {
        workspace.candidates.push(cand);
      }
      await this.syncHighestUsedCandidateNumber(gameCode);

      let newlyAddedCount = adapterResult.acquiredCandidates.length;
      const unreachableCombined = [...adapterResult.unreachableSources];

      // Phase B: Strict Source Quality Gate — ONLY fetch licensed alternatives if preference !== 'original'
      if (sourcePreference !== 'original') {
        const { existingIds } = await this.getExistingIdsWithFloor(gameCode);
        const existingUrls = new Set(workspace.candidates.map((c) => c.sourceUrl));

        const result = await runAutonomousAudioResearch(gameCode, sourcePreference, candidatesDir, {
          maxPerCategory,
          existingIds,
          existingUrls,
          signal: abortController.signal,
          onProgress: (phase, detail, completed, total) => {
            this.updateJob({
              phase,
              detail,
              completedSteps: completed + 2,
              totalSteps: total + 3,
            });
          },
        });

        const existingHashes = new Set(
          workspace.candidates.map((c) => c.sha256).filter((h): h is string => Boolean(h))
        );
        for (const cand of result.candidates) {
          if (cand.sha256 && existingHashes.has(cand.sha256)) continue;
          if (cand.sha256) existingHashes.add(cand.sha256);
          workspace.candidates.push(cand);
          newlyAddedCount++;
        }
        await this.syncHighestUsedCandidateNumber(gameCode);
        unreachableCombined.push(...result.unreachableSources);
      }

      workspace.unreachableSources = unreachableCombined;
      workspace.lastResearchAt = new Date().toISOString();

      let pass1Reels = workspace.pass1Reels;
      if (workspace.candidates.length > 0) {
        this.updateJob({
          phase: 'Referans ve Audition Reel Hazırlanıyor',
          detail: `${workspace.candidates.length} aday ve doğrulanmış referanslar kompakt MP3 paketlerine dönüştürülüyor...`,
        });
        pass1Reels = await this.rebuildPass1Reels(gameCode, abortController.signal);
      } else {
        await this.persist();
      }

      this.updateJob({
        status: 'completed',
        phase: 'Kaynak Araştırması Tamamlandı',
        detail: `${newlyAddedCount} yeni ses eklendi, ${workspace.discoveredEvents.length} gerçek oyun olayı kayıtlı. ${pass1Reels.length} Audition Reel hazır.`,
        completedSteps: this.activeJob.totalSteps,
      });
      this.emit('state', this.getState());

      return {
        jobId,
        discoveredCount: newlyAddedCount,
        discoveredEventsCount: workspace.discoveredEvents.length,
        unreachableCount: unreachableCombined.length,
        pass1Reels,
      };
    } catch (err) {
      if (abortController.signal.aborted) {
        this.updateJob({
          status: 'cancelled',
          phase: 'İptal Edildi',
          detail: 'Kullanıcı isteğiyle durduruldu.',
        });
        this.emit('state', this.getState());
        throw new Error('Araştırma iptal edildi.');
      }

      const msg = err instanceof Error ? err.message : 'Kaynak araştırması başarısız oldu.';
      this.updateJob({
        status: 'failed',
        phase: 'Araştırma Hatası',
        detail: msg,
        error: msg,
      });
      this.emit('state', this.getState());
      throw err;
    } finally {
      this.activeAbortController = null;
    }
  }

  /**
   * Targeted missing-event collection: inspects which events in the theme's active scope
   * are still MISSING, searches for game-authentic candidates specifically for those events,
   * and rebuilds Pass 1 Audition Reels automatically.
   */
  async runMissingEventsResearch(
    gameCode: GameCode,
    maxPerEvent = 1
  ): Promise<{
    jobId: string;
    missingEventIds: SoundEventId[];
    discoveredCount: number;
    unreachableCount: number;
    pass1Reels: AuditionReelBatch[];
  }> {
    await this.init();
    if (this.activeJob?.status === 'running') {
      throw new Error('Şu anda devam eden başka bir işlem var.');
    }

    const workspace = this.themes[gameCode];
    const scope = workspace.selectedScope ?? 'PREMIUM';
    const scopeEvents = getScopeEvents(scope);
    const missingEventIds: SoundEventId[] = scopeEvents
      .filter((ev) => {
        const count = workspace.finals.filter((f) => (f.eventId ?? f.category) === ev.id).length;
        return count < ev.variantCount;
      })
      .map((ev) => ev.id);

    if (missingEventIds.length === 0) {
      return {
        jobId: `job_missing_none_${crypto.randomBytes(3).toString('hex')}`,
        missingEventIds: [],
        discoveredCount: 0,
        unreachableCount: 0,
        pass1Reels: workspace.pass1Reels,
      };
    }

    const jobId = `job_miss_${crypto.randomBytes(4).toString('hex')}`;
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    const now = new Date().toISOString();

    this.activeJob = {
      jobId,
      type: 'research',
      gameCode,
      status: 'running',
      phase: `Eksik ${missingEventIds.length} Olay Hedefli Taranıyor`,
      detail: `${GAME_THEME_MAP[gameCode].name} için eksik olaylar (${missingEventIds
        .slice(0, 6)
        .join(', ')}${missingEventIds.length > 6 ? '...' : ''}) hedefli olarak aranıyor...`,
      completedSteps: 0,
      totalSteps: missingEventIds.length * 2 + 1,
      startedAt: now,
      updatedAt: now,
    };
    this.emit('job', this.activeJob);

    const candidatesDir = resolveConfinedPath(this.candidatesRoot, gameCode);

    try {
      const { existingIds } = await this.getExistingIdsWithFloor(gameCode);
      const existingUrls = new Set(workspace.candidates.map((c) => c.sourceUrl));
      const existingHashes = new Set(
        workspace.candidates.map((c) => c.sha256).filter((h): h is string => Boolean(h))
      );

      const res = await runMissingEventsTargetedResearch(
        gameCode,
        missingEventIds,
        candidatesDir,
        {
          maxPerEvent,
          existingIds,
          existingUrls,
          existingHashes,
          signal: abortController.signal,
          onProgress: (phase, detail, completed, total) => {
            this.updateJob({
              phase,
              detail,
              completedSteps: completed,
              totalSteps: total + 1,
            });
          },
        }
      );

      let newlyAddedCount = 0;
      for (const cand of res.candidates) {
        if (cand.sha256 && existingHashes.has(cand.sha256)) continue;
        if (cand.sha256) existingHashes.add(cand.sha256);
        workspace.candidates.push(cand);
        newlyAddedCount++;
      }
      await this.syncHighestUsedCandidateNumber(gameCode);
      if (res.unreachableSources.length > 0) {
        workspace.unreachableSources = [
          ...workspace.unreachableSources,
          ...res.unreachableSources,
        ].slice(-30);
      }
      workspace.lastResearchAt = new Date().toISOString();

      let pass1Reels = workspace.pass1Reels;
      if (workspace.candidates.length > 0) {
        this.updateJob({
          phase: 'Yeni Hedefli Audition Reel Hazırlanıyor',
          detail: `${newlyAddedCount} yeni eksik-olay adayı analiz paketine ekleniyor...`,
        });
        pass1Reels = await this.rebuildPass1Reels(gameCode, abortController.signal);
      } else {
        await this.persist();
      }

      this.updateJob({
        status: 'completed',
        phase: 'Eksik Olay Taraması Tamamlandı',
        detail: `${missingEventIds.length} eksik olay için ${newlyAddedCount} hedefli aday eklendi · ${pass1Reels.length} Audition Reel hazır.`,
        completedSteps: this.activeJob.totalSteps,
      });
      this.emit('state', this.getState());

      return {
        jobId,
        missingEventIds,
        discoveredCount: newlyAddedCount,
        unreachableCount: res.unreachableSources.length,
        pass1Reels,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Eksik olay taraması başarısız oldu.';
      this.updateJob({
        status: 'failed',
        phase: 'Eksik Olay Tarama Hatası',
        detail: msg,
        error: msg,
      });
      this.emit('state', this.getState());
      throw err;
    } finally {
      this.activeAbortController = null;
    }
  }

  /**
   * Bulk upload of local audio files, folders, or ZIP archives (works 100% offline).
   * Enforces real binary magic-byte + SHA-256 deduplication + PCM validation.
   * Supports Verified Reference marking (`isReference`) and 35-event `eventHint`.
   */
  async ingestUploadedFiles(
    gameCode: GameCode,
    files: Array<{ originalname: string; buffer: Buffer; mimetype: string }>,
    options: {
      originType: SourceOriginType;
      sourceClass?: SourceAuthenticityClass;
      licenseInfo: string;
      categoryHint: SoundCategory | 'auto';
      eventHint?: SoundEventId | 'auto';
      eventHintsByFile?: Record<string, SoundEventId | 'auto'>;
      relativePathsByFile?: Record<string, string>;
      isReference?: boolean;
    }
  ): Promise<{
    ingested: CandidateAudio[];
    rejectedFiles: Array<{ filename: string; reason: string }>;
    pass1Reels: AuditionReelBatch[];
  }> {
    await this.init();
    const candidatesDir = resolveConfinedPath(this.candidatesRoot, gameCode);
    await fs.mkdir(candidatesDir, { recursive: true });

    const extractedItems: Array<{ filename: string; relativePath: string; data: Buffer }> = [];
    const rejectedFiles: Array<{ filename: string; reason: string }> = [];

    for (const file of files) {
      const normalizedOrig = file.originalname.replace(/\\/g, '/');
      const baseName = path.basename(normalizedOrig);
      const customRelPath = options.relativePathsByFile?.[baseName] ?? normalizedOrig;
      const ext = path.extname(baseName).toLowerCase();

      if (ext === '.zip') {
        try {
          const zip = new AdmZip(file.buffer);
          const entries = zip.getEntries();
          let zipAudioCount = 0;
          let zipExtractedBytes = 0;
          const MAX_ZIP_ENTRY_BYTES = 60 * 1024 * 1024;
          const MAX_ZIP_TOTAL_BYTES = 200 * 1024 * 1024;
          for (const entry of entries) {
            if (entry.isDirectory) continue;
            const entryName = entry.entryName.replace(/\\/g, '/');
            if (
              entryName.includes('..') ||
              entryName.startsWith('/') ||
              entryName.startsWith('__MACOSX/') ||
              path.basename(entryName).startsWith('._')
            ) {
              continue;
            }
            const entryExt = path.extname(entryName).toLowerCase();
            if (!ALLOWED_AUDIO_EXTENSIONS.has(entryExt)) {
              rejectedFiles.push({
                filename: entryName,
                reason: `Desteklenmeyen uzantı (${entryExt || 'yok'}).`,
              });
              continue;
            }
            if (zipAudioCount >= 80) {
              rejectedFiles.push({
                filename: entryName,
                reason: 'Tek ZIP içinde en fazla 80 ses dosyası işlenir.',
              });
              continue;
            }
            const declaredSize = entry.header?.size ?? 0;
            if (declaredSize > MAX_ZIP_ENTRY_BYTES || zipExtractedBytes + declaredSize > MAX_ZIP_TOTAL_BYTES) {
              rejectedFiles.push({
                filename: entryName,
                reason: 'ZIP içindeki ses dosyası boyut sınırını (60 MB / toplam 200 MB) aşıyor.',
              });
              continue;
            }
            const data = entry.getData();
            if (data.byteLength > MAX_ZIP_ENTRY_BYTES || zipExtractedBytes + data.byteLength > MAX_ZIP_TOTAL_BYTES) {
              rejectedFiles.push({
                filename: entryName,
                reason: 'ZIP içindeki açılmış dosya boyut sınırını (60 MB / toplam 200 MB) aşıyor.',
              });
              continue;
            }
            zipExtractedBytes += data.byteLength;
            extractedItems.push({
              filename: path.basename(entryName),
              relativePath: entryName,
              data,
            });
            zipAudioCount++;
          }
        } catch {
          rejectedFiles.push({
            filename: baseName,
            reason: 'ZIP arşivi bozuk veya okunamadı.',
          });
        }
      } else if (ALLOWED_AUDIO_EXTENSIONS.has(ext)) {
        extractedItems.push({ filename: baseName, relativePath: customRelPath, data: file.buffer });
      } else {
        rejectedFiles.push({
          filename: baseName,
          reason: `Desteklenmeyen format (${ext || file.mimetype}). WAV, MP3, OGG, FLAC, M4A, AIFF veya ZIP yükleyin.`,
        });
      }
    }

    const workspace = this.themes[gameCode];
    const { existingIds: usedIds, diskFilenames, minFloorNumber } =
      await this.getExistingIdsWithFloor(gameCode);
    const usedRefIds = workspace.candidates
      .filter((c) => c.referenceId)
      .map((c) => c.referenceId!);
    const seenHashes = new Set(
      workspace.candidates.map((c) => c.sha256).filter((h): h is string => Boolean(h))
    );
    const ingested: CandidateAudio[] = [];

    for (const item of extractedItems) {
      const binCheck = verifyBinaryAudioBuffer(item.data);
      if (!binCheck.valid) {
        rejectedFiles.push({
          filename: item.filename,
          reason: binCheck.reason || 'Geçersiz ses ikili başlığı.',
        });
        continue;
      }
      if (seenHashes.has(binCheck.sha256)) {
        rejectedFiles.push({
          filename: item.filename,
          reason: 'Bu dosyanın birebir aynı SHA-256 kopyası çalışma alanında zaten mevcut.',
        });
        continue;
      }

      const candidateId = allocateNextCandidateId(gameCode, usedIds, {
        diskFilenames,
        minFloorNumber,
      });
      const storedFilename = sanitizeFilename(`${candidateId}_${item.filename}`);
      const storedPath = resolveConfinedPath(candidatesDir, storedFilename);

      try {
        await fs.writeFile(storedPath, item.data);
        const probe = await probeAudioFile(storedPath);
        const pcm = await decodeToFloat32Pcm(storedPath, probe.sampleRateHz, probe.channels);
        const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));

        if (dsp.isSilent || dsp.hasNaN) {
          await fs.unlink(storedPath).catch(() => {});
          rejectedFiles.push({
            filename: item.filename,
            reason: 'Ses dosyası tamamen sessiz veya bozuk PCM içeriyor.',
          });
          continue;
        }

        const licenseInfo = options.licenseInfo.trim() || 'Yerel kullanıcı ses dosyası';
        const licenseVerified =
          options.originType !== 'uncertain_rights' &&
          (options.originType === 'user_upload' ||
            isLicenseVerifiedText(licenseInfo));

        const resolvedClass = inferSourceAuthenticityClass(
          options.originType,
          options.sourceClass
        );
        const personalUseOnly = resolvePersonalUseOnly({
          gameCode,
          sourceClass: resolvedClass,
          originType: options.originType,
          licenseInfo,
          licenseVerified,
        });
        const refId = options.isReference ? allocateNextReferenceId(usedRefIds) : undefined;
        if (refId) usedRefIds.push(refId);

        const perFileHint =
          options.eventHintsByFile?.[item.relativePath] ??
          options.eventHintsByFile?.[item.filename];
        const guessedPathEvent = guessEventFromFilename(
          item.relativePath || item.filename,
          gameCode
        );
        const effectiveRawHint =
          perFileHint && perFileHint !== 'auto'
            ? perFileHint
            : options.eventHint && options.eventHint !== 'auto'
            ? options.eventHint
            : guessedPathEvent;
        const eventHint: SoundEventId | 'auto' =
          effectiveRawHint &&
          effectiveRawHint !== 'auto' &&
          isValidSoundEventId(effectiveRawHint)
            ? effectiveRawHint
            : options.categoryHint === 'start' || options.categoryHint === 'end'
            ? options.categoryHint
            : 'auto';

        const sourceName =
          options.originType === 'original_game'
            ? 'Yerel Yükleme (Orijinal Oyun Varlığı)'
            : options.originType === 'original_soundtrack'
            ? 'Yerel Yükleme (Orijinal Soundtrack)'
            : 'Yerel Yükleme';

        const reliability = resolveCandidateReliability({
          originType: options.originType,
          sourceClass: resolvedClass,
          sourceName,
          licenseVerified,
        });
        const catalogSection = classifyCandidateCatalogSection({
          originType: options.originType,
          sourceClass: resolvedClass,
          sourceName,
          sourceReliabilityBadge: reliability.badge,
        });

        const pathTags = item.relativePath
          .split('/')
          .slice(0, -1)
          .filter(Boolean);
        const inferred = inferMatchingEventsForCandidate({
          title: path.parse(item.filename).name,
          tags: pathTags,
          durationSec: dsp.durationSec,
          gameCode,
          explicitEventHint: eventHint,
          originType: options.originType,
        });

        const candidate: CandidateAudio = {
          id: candidateId,
          gameCode,
          targetCategoryHint:
            eventHint === 'end' ? 'end' : eventHint === 'start' ? 'start' : options.categoryHint,
          targetEventHint: eventHint,
          matchedEventIds:
            eventHint !== 'auto'
              ? [eventHint, ...inferred.matchedEvents.filter((e) => e !== eventHint)]
              : inferred.matchedEvents,
          matchedKeywords: inferred.matchedKeywords,
          catalogCategory: inferred.catalogCategory,
          originType: options.originType,
          sourceClass: resolvedClass,
          isReference: Boolean(options.isReference),
          personalUseOnly,
          referenceId: refId,
          sha256: binCheck.sha256,
          magicFormat: binCheck.detectedFormat,
          sourceFormat: formatSourceAudioFormat(probe, false),
          isPreview: false,
          isMetadataOnly: false,
          isUserUploaded: true,
          cacheStatus: 'local_upload',
          probeVerified: true,
          sourceReliabilityBadge: reliability.badge,
          sourceReliabilityLabel: reliability.label,
          catalogSection,
          sourceName,
          sourceTitle: path.parse(item.filename).name,
          sourceAuthor: 'Yerel Arşiv',
          sourceUrl: `local-upload://${encodeURIComponent(item.filename)}`,
          licenseInfo,
          licenseVerified,
          originalFilename: item.filename,
          storedFilename,
          mimeType: `audio/${path.extname(item.filename).slice(1) || 'wav'}`,
          fileSizeBytes: item.data.byteLength,
          dsp,
          segments: computeOverlappingWindows(dsp.durationSec, 12, 2, 3),
          status: 'collected',
          createdAt: new Date().toISOString(),
        };

        const suggestFor = eventHint !== 'auto' ? eventHint : inferred.primaryEvent;
        if (suggestFor !== 'auto') {
          const scored = scoreCandidateSuggestion(candidate, suggestFor);
          candidate.autoSuggestScore = scored.score;
          candidate.autoSuggestBadges = scored.badges;
          candidate.eligibleForAutoSelect = scored.eligibleForAutoSelect;
        }

        seenHashes.add(binCheck.sha256);
        usedIds.push(candidateId);
        workspace.candidates.push(candidate);
        ingested.push(candidate);
      } catch (err) {
        await fs.unlink(storedPath).catch(() => {});
        rejectedFiles.push({
          filename: item.filename,
          reason:
            err instanceof Error ? err.message : 'Ses dosyası doğrulanamadı (bozuk olabilir).',
        });
      }
    }

    await this.syncHighestUsedCandidateNumber(gameCode);

    const pass1Reels =
      workspace.candidates.length > 0 ? await this.rebuildPass1Reels(gameCode) : [];

    return { ingested, rejectedFiles, pass1Reels };
  }

  /**
   * Bulk URL or Playground JSON source-research import.
   */
  async ingestExternalSources(
    gameCode: GameCode,
    items: ExternalSourceImportItem[]
  ): Promise<{
    ingested: CandidateAudio[];
    unreachableCount: number;
    pass1Reels: AuditionReelBatch[];
  }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const candidatesDir = resolveConfinedPath(this.candidatesRoot, gameCode);
    const { existingIds } = await this.getExistingIdsWithFloor(gameCode);
    const existingHashes = new Set(
      workspace.candidates.map((c) => c.sha256).filter((h): h is string => Boolean(h))
    );

    const result = await ingestExternalSourcesFromList(gameCode, items, candidatesDir, {
      existingIds,
    });

    const added: CandidateAudio[] = [];
    for (const cand of result.candidates) {
      if (cand.sha256 && existingHashes.has(cand.sha256)) continue;
      if (cand.sha256) existingHashes.add(cand.sha256);
      workspace.candidates.push(cand);
      added.push(cand);
    }
    await this.syncHighestUsedCandidateNumber(gameCode);
    workspace.unreachableSources.push(...result.unreachableSources);

    const pass1Reels =
      workspace.candidates.length > 0 ? await this.rebuildPass1Reels(gameCode) : [];

    return {
      ingested: added,
      unreachableCount: result.unreachableSources.length,
      pass1Reels,
    };
  }

  /**
   * Stage 3: Strictly validates external Gemini Playground Pass 1 JSON (V3 35-event & V2 start/end),
   * masters every accepted sound directly from its ORIGINAL untouched audio file with 4-tier event-class
   * relative loudness, verifies each output WAV + SHA-256 from disk, and builds Pass 2 & Stress Reels.
   */
  async importPass1AnalysisAndMaster(
    gameCode: GameCode,
    rawJsonText: string
  ): Promise<{
    ok: boolean;
    validation: NeonImportValidationResult<NeonPass1ImportPayload>;
    masteredCount: number;
    skippedIssues: string[];
    finals: FinalSoundAsset[];
    pass2Reel: AuditionReelBatch | null;
    stressReel: AuditionReelBatch | null;
  }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const durationMap = new Map(workspace.candidates.map((c) => [c.id, c.dsp.durationSec]));
    const referenceReelEntryIds = new Set(
      (workspace.referenceReel?.entries ?? []).map((e) => e.candidateId)
    );
    const referenceMetaById = new Map<string, Pass1ReferenceMeta>();
    for (const c of workspace.candidates) {
      if (c.isReference && c.referenceId) {
        referenceMetaById.set(c.referenceId, {
          referenceId: c.referenceId,
          sourceClass: c.sourceClass,
          targetEventHint: c.targetEventHint,
          inReferenceReel: referenceReelEntryIds.has(c.referenceId),
        });
      }
    }
    const validRefIds = new Set(
      Array.from(referenceMetaById.values())
        .filter(
          (m) =>
            m.inReferenceReel &&
            (m.sourceClass === 'A' || m.sourceClass === 'B' || m.sourceClass === 'C')
        )
        .map((m) => m.referenceId)
    );
    const candidateMetaById = new Map<string, Pass1CandidateSecurityMeta>(
      workspace.candidates.map((c) => [
        c.id,
        {
          originType: c.originType,
          sourceClass: c.sourceClass,
          sourceName: c.sourceName,
          isReference: c.isReference,
          promotedForFinal: c.promotedForFinal,
          personalUseOnly: c.personalUseOnly,
          licenseVerified: c.licenseVerified,
        },
      ])
    );

    const validation = validatePass1NeonJson(
      rawJsonText,
      gameCode,
      workspace.pass1Reels,
      durationMap,
      validRefIds,
      candidateMetaById,
      referenceMetaById
    );

    if (!validation.valid || !validation.parsed) {
      return {
        ok: false,
        validation,
        masteredCount: 0,
        skippedIssues: [],
        finals: workspace.finals,
        pass2Reel: workspace.pass2Reel,
        stressReel: workspace.stressReel ?? null,
      };
    }

    const payload = validation.parsed;
    const candidateMap = new Map(workspace.candidates.map((c) => [c.id, c]));
    const masteredDir = resolveConfinedPath(this.masteredRoot, gameCode);
    await fs.mkdir(masteredDir, { recursive: true });

    if (payload.rejectedCandidates) {
      for (const rej of payload.rejectedCandidates) {
        const cand = candidateMap.get(rej.candidateId);
        if (cand) {
          cand.status = 'rejected_pass1';
          cand.rejectionReason = rej.reason;
        }
      }
    }
    if (payload.needsReviewCandidates) {
      for (const nr of payload.needsReviewCandidates) {
        const cand = candidateMap.get(nr.candidateId);
        if (cand) {
          cand.status = 'rejected_pass1';
          cand.rejectionReason = `[NEEDS_REVIEW${nr.eventId ? ` · ${nr.eventId}` : ''}] ${nr.reason}`;
        }
      }
    }

    const theme = GAME_THEME_MAP[gameCode];
    const skippedIssues: string[] = [];

    const explicitlyRejectedIds = new Set<string>([
      ...(payload.rejectedCandidates ?? []).map((r) => r.candidateId),
      ...(payload.needsReviewCandidates ?? []).map((n) => n.candidateId),
    ]);
    const matchingPass1Reel = workspace.pass1Reels.find(
      (r) => r.batchId === payload.batchId
    );
    const isRollingNewBatch =
      /-NEW(?:-\d+)?$/i.test(payload.batchId) ||
      Boolean(matchingPass1Reel?.isUnreviewedOnly);

    // Group incoming selections by eventId, capping at eventSpec.variantCount (3 for start/end, 1 for other 33 events)
    const selectionsByEvent = new Map<SoundEventId, typeof payload.selections>();
    for (const sel of payload.selections) {
      const list = selectionsByEvent.get(sel.eventId) ?? [];
      list.push(sel);
      selectionsByEvent.set(sel.eventId, list);
    }

    const newlyMastered: Array<{ asset: FinalSoundAsset; tempFilePath: string }> = [];

    for (const [eventId, rawList] of selectionsByEvent.entries()) {
      const eventSpec = SOUND_EVENT_MAP[eventId];
      const eventClass = eventSpec.importance;
      const relativeGainDb = EVENT_IMPORTANCE_MASTERING[eventClass].relativeGainDb;
      const cappedSelections = rawList
        .slice()
        .sort((a, b) => b.score - a.score)
        .slice(0, eventSpec.variantCount);

      for (const sel of cappedSelections) {
        const candidate = candidateMap.get(sel.candidateId);
        if (!candidate) {
          skippedIssues.push(`${sel.candidateId}: Orijinal aday dosyası bulunamadı.`);
          continue;
        }

        // Defense-in-depth gate: Class C references, unpromoted references, and unverified licenses MUST NEVER enter mastering,
        // while bounded non-reference Class C soundtrack slices with personalUseOnly: true ARE permitted.
        const candidateResolvedClass = inferSourceAuthenticityClass(
          candidate.originType,
          candidate.sourceClass ?? sel.sourceClass,
          candidate.sourceName
        );
        const isCandidateClassC =
          candidateResolvedClass === 'C' || candidate.originType === 'original_soundtrack';
        if (isCandidateClassC && candidate.isReference) {
          skippedIssues.push(
            `${sel.candidateId}: Sınıf C (soundtrack / tam şarkı) referansı Pass-1 üzerinden kabul edilmez; Soundtrack Parça Seçici ile kesit çıkarın.`
          );
          continue;
        }
        const sliceDur = sel.sourceEndSec - sel.sourceStartSec;
        const canAcceptBoundedSoundtrack =
          isCandidateClassC &&
          !candidate.isReference &&
          isSoundtrackSliceAllowed({
            sourceClass: candidateResolvedClass,
            originType: candidate.originType,
            isReference: candidate.isReference,
            personalUseOnly: candidate.personalUseOnly ?? true,
            sliceDurationSec: sliceDur,
            maxAllowedSec: Math.max(eventSpec.hardMaxSec, eventSpec.maxPreferredSec + 2),
          });
        if (isCandidateClassC && !canAcceptBoundedSoundtrack) {
          skippedIssues.push(
            `${sel.candidateId}: Sınıf C soundtrack kesit süresi (${sliceDur.toFixed(
              2
            )}s) ${eventId} için izin verilen sınırı aşıyor veya personalUseOnly eksik.`
          );
          continue;
        }
        const canAcceptPromoted =
          Boolean(candidate.promotedForFinal) &&
          (candidateResolvedClass === 'A' || candidateResolvedClass === 'B');
        const canAcceptPersonalOriginal = isUnverifiedPersonalOriginalAllowed({
          sourceClass: candidateResolvedClass,
          originType: candidate.originType,
          isReference: candidate.isReference,
          personalUseOnly: candidate.personalUseOnly,
        });
        if (
          (candidate.isReference && !canAcceptPromoted) ||
          (!candidate.licenseVerified &&
            !canAcceptPromoted &&
            !canAcceptPersonalOriginal &&
            !canAcceptBoundedSoundtrack)
        ) {
          skippedIssues.push(
            `${sel.candidateId}: Referans veya lisansı doğrulanmamış aday, açık Sınıf A/B terfi onayı veya referans dışı kişisel orijinal oyun koşulu olmadan master edilemez.`
          );
          continue;
        }
        // Defense-in-depth gate: Class E candidates require verified reference promotion (E -> D) against A/B/C reel refs and must not be anti-slop blocked
        const hasVerifiedReelRefIds =
          (sel.referenceIds?.length ?? 0) > 0 &&
          (sel.referenceIds ?? []).every((rid) => validRefIds.has(rid));
        const isVerifiedEToDPromotion =
          candidateResolvedClass === 'E' &&
          sel.sourceClass === 'D' &&
          sel.referenceMatchStatus === 'VERIFIED_REFERENCE_MATCHED' &&
          hasVerifiedReelRefIds &&
          !evaluateAntiSlop(candidate.sourceTitle, '', gameCode).blocked;
        if (candidateResolvedClass === 'E' && !isVerifiedEToDPromotion) {
          skippedIssues.push(
            `${sel.candidateId}: Sınıf E aday geçerli referans eşleşmesi (VERIFIED_REFERENCE_MATCHED + referenceIds) olmadan veya anti-slop engelliyken master edilemez.`
          );
          continue;
        }

        const originalInputPath = this.getCandidateFilePath(gameCode, candidate.storedFilename);
        const exists = await fs
          .access(originalInputPath)
          .then(() => true)
          .catch(() => false);
        if (!exists) {
          skippedIssues.push(`${sel.candidateId}: Orijinal kaynak dosyası diskte eksik.`);
          continue;
        }

        const tempFilename = `_tmp_${sel.candidateId}_${eventId}_${crypto
          .randomBytes(3)
          .toString('hex')}.wav`;
        const tempPath = this.getMasteredFilePath(gameCode, tempFilename);

        const durationFit = evaluateEventDurationFit(
          eventId,
          sel.sourceStartSec,
          sel.sourceEndSec,
          candidate.dsp.durationSec,
          sel.aestheticReason
        );

        try {
          const mastered = await masterSegmentToWav(originalInputPath, tempPath, {
            proposedStartSec: durationFit.clampedStartSec,
            proposedEndSec: durationFit.clampedEndSec,
            category: sel.category,
            eventId,
            eventClass,
            relativeGainDb,
            preserveChannels: candidate.dsp.channels,
            fadeInMs: sel.suggestedFadeInMs,
            fadeOutMs: sel.suggestedFadeOutMs,
          });

          if (!mastered.verification.passed) {
            await fs.unlink(tempPath).catch(() => {});
            skippedIssues.push(
              `${sel.candidateId} [${eventId}]: WAV doğrulaması geçemedi (${mastered.verification.issues.join(
                ', '
              )}).`
            );
            continue;
          }

          candidate.status = 'selected_pass1';
          candidate.rejectionReason = undefined;
          const cleanTitle = candidate.sourceTitle.replace(/&#x27;/gi, "'");
          candidate.sourceTitle = cleanTitle;

          if (isVerifiedEToDPromotion) {
            candidate.previousSourceClass = candidate.previousSourceClass ?? 'E';
            candidate.sourceClass = 'D';
          }

          const resolvedSourceClass = isVerifiedEToDPromotion
            ? 'D'
            : inferSourceAuthenticityClass(
                candidate.originType,
                sel.sourceClass ?? candidate.sourceClass,
                candidate.sourceName,
                { referenceMatched: (sel.referenceIds?.length ?? 0) > 0 }
              );
          const promotedFromReference = Boolean(candidate.isReference && candidate.promotedForFinal);
          const personalUseOnly = resolvePersonalUseOnly({
            gameCode,
            sourceClass: resolvedSourceClass,
            originType: candidate.originType,
            licenseInfo: candidate.licenseInfo,
            licenseVerified: candidate.licenseVerified,
            explicitPersonalUseOnly: candidate.personalUseOnly,
            promotedForFinal: promotedFromReference,
          });
          const reliability = resolveCandidateReliability({
            originType: candidate.originType,
            sourceClass: resolvedSourceClass,
            sourceName: candidate.sourceName,
            licenseVerified: candidate.licenseVerified,
            explicitBadge: canAcceptBoundedSoundtrack
              ? 'soundtrack_slice'
              : candidate.sourceReliabilityBadge,
            explicitLabel: canAcceptBoundedSoundtrack
              ? 'Soundtrack Kesiti (personalUseOnly)'
              : candidate.sourceReliabilityLabel,
          });
          const refIds = sel.referenceIds ?? [];

          newlyMastered.push({
            tempFilePath: tempPath,
            asset: {
              id: '',
              candidateId: candidate.id,
              gameCode,
              category: sel.category,
              eventId,
              eventClass: mastered.eventClass,
              relativeGainDb: mastered.relativeGainDb,
              slotIndex: 1,
              outputFilename: tempFilename,
              relativeZipPath: '',
              sha256: mastered.sha256,
              sourceName: candidate.sourceName,
              sourceTitle: cleanTitle,
              sourceAuthor: candidate.sourceAuthor,
              sourceUrl: candidate.sourceUrl,
              originType: candidate.originType,
              sourceClass: resolvedSourceClass,
              licenseInfo: candidate.licenseInfo,
              licenseVerified: candidate.licenseVerified,
              personalUseOnly: canAcceptBoundedSoundtrack ? true : personalUseOnly,
              promotedFromReference: promotedFromReference || undefined,
              isSoundtrackSlice: canAcceptBoundedSoundtrack || undefined,
              assetRole: canAcceptBoundedSoundtrack ? 'soundtrack' : 'sound_effect',
              sourceReliabilityBadge: reliability.badge,
              sourceReliabilityLabel: reliability.label,
              sourceFormat: candidate.sourceFormat,
              isPreview: candidate.isPreview,
              originalFile: candidate.originalFilename,
              trimStartSec: mastered.snappedStartSec,
              trimEndSec: mastered.snappedEndSec,
              appliedFadeInMs: mastered.appliedFadeInMs,
              appliedFadeOutMs: mastered.appliedFadeOutMs,
              snappedToTransient: mastered.snappedToTransient,
              tailCutDetected: Boolean(mastered.tailCutDetected || sel.tailCutDetected),
              sourceTooShort: mastered.sourceTooShort,
              qualityTag: mastered.qualityTag,
              reviewStatus: mastered.reviewStatus,
              durationDeviationReason:
                mastered.durationDeviationReason ?? durationFit.deviationReason,
              verification: mastered.verification,
              waveformPeaks: mastered.waveformPeaks,
              neonAnalysis: {
                batchId: payload.batchId,
                score: sel.score,
                confidence: sel.confidence,
                identityScore: sel.identityScore,
                familyCoherenceScore: sel.familyCoherenceScore,
                functionalScore: sel.functionalScore,
                fatigueScore: sel.fatigueScore,
                technicalScore: sel.technicalScore,
                referenceIds: refIds,
                referenceMatchStatus:
                  sel.referenceMatchStatus ??
                  (refIds.length > 0 ? 'VERIFIED_REFERENCE_MATCHED' : 'UNVERIFIED_IDENTITY'),
                referenceMatchWarning: sel.referenceMatchWarning,
                tailCutDetected: sel.tailCutDetected,
                aestheticReason: sel.aestheticReason,
                alternativeCandidates: sel.alternativeCandidates,
                importedAt: new Date().toISOString(),
              },
              masteredAt: new Date().toISOString(),
            },
          });
        } catch (err) {
          await fs.unlink(tempPath).catch(() => {});
          skippedIssues.push(
            `${sel.candidateId} [${eventId}]: Mastering hatası (${
              err instanceof Error ? err.message : 'Bilinmeyen hata'
            }).`
          );
        }
      }
    }

    // Preserve finals already mastered from OTHER batches.
    // For rolling `-NEW` batches (which reuse the same batchId across rounds of new candidates),
    // preserve all prior finals except candidates explicitly rejected or freshly re-mastered in this import.
    const newlyMasteredCandidateIds = new Set(
      newlyMastered.map((n) => n.asset.candidateId)
    );
    const preservedOtherBatchFinals = workspace.finals.filter((f) => {
      if (explicitlyRejectedIds.has(f.candidateId)) return false;
      if (newlyMasteredCandidateIds.has(f.candidateId)) return false;
      if (isRollingNewBatch) return true;
      return f.neonAnalysis.batchId !== payload.batchId;
    });

    // Merge preserved finals from prior batches + newly mastered across ALL 35 events in deterministic order
    const orderedEventIds: SoundEventId[] = [
      'start',
      'end',
      ...SOUND_EVENTS.map((e) => e.id).filter((id) => id !== 'start' && id !== 'end'),
    ];

    const mergedPlan: Array<{
      asset: FinalSoundAsset;
      sourcePath: string;
      targetFilename: string;
    }> = [];
    let finalCounter = 0;

    for (const eventId of orderedEventIds) {
      const eventSpec = SOUND_EVENT_MAP[eventId];
      const byCandidate = new Map<string, { asset: FinalSoundAsset; sourcePath: string }>();

      for (const prev of preservedOtherBatchFinals.filter(
        (f) => (f.eventId ?? f.category) === eventId
      )) {
        const prevKey = prev.isSoundtrackSlice
          ? `${prev.candidateId}::slot${prev.slotIndex}`
          : prev.candidateId;
        const prevPath = this.getMasteredFilePath(gameCode, prev.outputFilename);
        const prevBuf = await fs.readFile(prevPath).catch(() => null);
        const isPrevValidWav =
          prevBuf !== null &&
          detectAudioMagicBytes(prevBuf).detectedFormat === 'wav' &&
          (!prev.sha256 || computeSha256Hex(prevBuf) === prev.sha256);
        if (isPrevValidWav) {
          byCandidate.set(prevKey, { asset: prev, sourcePath: prevPath });
          continue;
        }

        // Self-heal missing or corrupted mastered WAV (e.g. stale proxy HTML) directly from untouched original candidate
        const origCand = candidateMap.get(prev.candidateId);
        if (!origCand) continue;
        const origPath = this.getCandidateFilePath(gameCode, origCand.storedFilename);
        const origExists = await fs
          .access(origPath)
          .then(() => true)
          .catch(() => false);
        if (!origExists) continue;

        const healTempFilename = `_heal_${prev.candidateId}_${eventId}_${crypto
          .randomBytes(3)
          .toString('hex')}.wav`;
        const healTempPath = this.getMasteredFilePath(gameCode, healTempFilename);
        try {
          const remastered = await masterSegmentToWav(origPath, healTempPath, {
            proposedStartSec: prev.trimStartSec,
            proposedEndSec: prev.trimEndSec,
            category: prev.category,
            eventId,
            eventClass: prev.eventClass ?? eventSpec.importance,
            relativeGainDb: prev.relativeGainDb ?? EVENT_IMPORTANCE_MASTERING[eventSpec.importance].relativeGainDb,
            preserveChannels: origCand.dsp.channels,
            fadeInMs: prev.appliedFadeInMs,
            fadeOutMs: prev.appliedFadeOutMs,
          });
          if (remastered.verification.passed) {
            byCandidate.set(prevKey, {
              sourcePath: healTempPath,
              asset: {
                ...prev,
                sha256: remastered.sha256,
                verification: remastered.verification,
                waveformPeaks: remastered.waveformPeaks,
              },
            });
          } else {
            await fs.unlink(healTempPath).catch(() => {});
          }
        } catch {
          await fs.unlink(healTempPath).catch(() => {});
        }
      }

      for (const item of newlyMastered.filter((n) => (n.asset.eventId ?? n.asset.category) === eventId)) {
        byCandidate.set(item.asset.candidateId, {
          asset: item.asset,
          sourcePath: item.tempFilePath,
        });
      }

      if (byCandidate.size === 0) continue;

      const topForEvent = Array.from(byCandidate.values())
        .sort((a, b) => {
          const scoreDiff = b.asset.neonAnalysis.score - a.asset.neonAnalysis.score;
          if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
          const aNeedsReview = a.asset.reviewStatus === 'NEEDS_REVIEW' ? 1 : 0;
          const bNeedsReview = b.asset.reviewStatus === 'NEEDS_REVIEW' ? 1 : 0;
          if (aNeedsReview !== bNeedsReview) return aNeedsReview - bNeedsReview;
          const aPromoted = a.asset.promotedFromReference ? 0 : 1;
          const bPromoted = b.asset.promotedFromReference ? 0 : 1;
          return aPromoted - bPromoted;
        })
        .slice(0, eventSpec.variantCount);

      for (let idx = 0; idx < topForEvent.length; idx++) {
        const slot = (idx + 1) as 1 | 2 | 3;
        finalCounter++;
        const targetFilename = formatEventFilename(gameCode, eventId, slot);
        mergedPlan.push({
          sourcePath: topForEvent[idx].sourcePath,
          targetFilename,
          asset: {
            ...topForEvent[idx].asset,
            id: `${theme.idPrefix}_F${String(finalCounter).padStart(2, '0')}`,
            eventId,
            slotIndex: slot,
            outputFilename: targetFilename,
            relativeZipPath: formatEventZipRelativePath(gameCode, eventId, slot),
          },
        });
      }
    }

    // Two-phase safe rename so slot reordering never clobbers an active WAV
    const stagedFiles: Array<{ stagedPath: string; finalPath: string }> = [];
    for (let i = 0; i < mergedPlan.length; i++) {
      const plan = mergedPlan[i];
      const stagedPath = this.getMasteredFilePath(
        gameCode,
        `_stage_${i}_${crypto.randomBytes(3).toString('hex')}.wav`
      );
      await fs.rename(plan.sourcePath, stagedPath);
      stagedFiles.push({
        stagedPath,
        finalPath: this.getMasteredFilePath(gameCode, plan.targetFilename),
      });
    }
    for (const pair of stagedFiles) {
      await fs.rename(pair.stagedPath, pair.finalPath);
    }

    const finalAssets = mergedPlan.map((p) => p.asset);

    // Ensure any candidate evicted from finals does not stay falsely marked selected_pass1
    const finalCandidateIds = new Set(finalAssets.map((f) => f.candidateId));
    for (const cand of workspace.candidates) {
      if (cand.status === 'selected_pass1' && !finalCandidateIds.has(cand.id)) {
        cand.status = 'in_reel';
      }
    }

    // Clean up any stale or temporary WAV files no longer in finalAssets
    const activeFilenames = new Set(finalAssets.map((f) => f.outputFilename));
    const existingFiles = await fs.readdir(masteredDir).catch(() => [] as string[]);
    for (const file of existingFiles) {
      if (file.endsWith('.wav') && !activeFilenames.has(file)) {
        await fs.unlink(path.join(masteredDir, file)).catch(() => {});
      }
    }

    workspace.finals = finalAssets;
    if (payload.scope) {
      workspace.selectedScope = payload.scope;
    }
    workspace.lastImportedPass1Json = rawJsonText;
    workspace.lastMasteredAt = new Date().toISOString();

    const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
    workspace.pass2Reel = await buildPass2FinalAuditionReel(
      gameCode,
      finalAssets,
      (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
      reelsDir
    );
    workspace.stressReel = await buildInteractionStressReel(
      gameCode,
      finalAssets,
      (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
      reelsDir
    ).catch(() => null);

    // Refresh Pass 1 reels so newly accepted/rejected candidates immediately leave the -NEW batch
    const localOnlyPass1 = workspace.candidates.filter((c) => !c.isMetadataOnly);
    workspace.pass1Reels = await buildPass1AuditionReels(
      gameCode,
      localOnlyPass1,
      (cand) => this.getCandidateFilePath(gameCode, cand.storedFilename),
      reelsDir,
      undefined,
      {
        scope: workspace.selectedScope ?? 'PREMIUM',
        referenceReel: workspace.referenceReel ?? null,
      }
    ).catch(() => workspace.pass1Reels);

    await this.persist();
    this.emit('state', this.getState());

    return {
      ok: true,
      validation,
      masteredCount: finalAssets.length,
      skippedIssues,
      finals: finalAssets,
      pass2Reel: workspace.pass2Reel,
      stressReel: workspace.stressReel,
    };
  }

  /**
   * Pass 2 Aesthetic Review import:
   * Handles approve, revise_trim (re-masters from original), replace_with_alternative, or reject
   * across all 35 SoundEventIds while preserving event-class relative loudness.
   */
  async importPass2ReviewAndRevise(
    gameCode: GameCode,
    rawJsonText: string
  ): Promise<{
    ok: boolean;
    validation: NeonImportValidationResult<NeonPass2ImportPayload>;
    updatedFinals: FinalSoundAsset[];
    pass2Reel: AuditionReelBatch | null;
    summary: string[];
  }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const durationMap = new Map(workspace.candidates.map((c) => [c.id, c.dsp.durationSec]));

    const validation = validatePass2ReviewJson(
      rawJsonText,
      gameCode,
      workspace.pass2Reel,
      workspace.finals,
      durationMap
    );

    if (!validation.valid || !validation.parsed) {
      return {
        ok: false,
        validation,
        updatedFinals: workspace.finals,
        pass2Reel: workspace.pass2Reel,
        summary: [],
      };
    }

    const candidateMap = new Map(workspace.candidates.map((c) => [c.id, c]));
    const reviewMap = new Map(validation.parsed.reviews.map((r) => [r.finalId, r]));
    const summary: string[] = [];
    const survivingFinals: FinalSoundAsset[] = [];

    for (const asset of workspace.finals) {
      const rev = reviewMap.get(asset.id);
      if (!rev) {
        survivingFinals.push(asset);
        continue;
      }

      const eventId: SoundEventId = asset.eventId ?? asset.category;
      const eventSpec = SOUND_EVENT_MAP[eventId];
      const eventClass = asset.eventClass ?? eventSpec.importance;
      const relativeGainDb =
        asset.relativeGainDb ?? EVENT_IMPORTANCE_MASTERING[eventClass].relativeGainDb;
      const reviewedAt = new Date().toISOString();

      const reviewRecord: NonNullable<FinalSoundAsset['pass2Review']> = {
        passed: rev.decision === 'approve' || rev.decision === 'revise_trim',
        decision: rev.decision,
        naturalStart: rev.naturalStart,
        naturalEnd: rev.naturalEnd,
        abruptCutFeel: rev.abruptCutFeel,
        tailCutDetected: rev.tailCutDetected,
        fitsGameAtmosphere: rev.fitsGameAtmosphere,
        fatiguingOnRepeat: rev.fatiguingOnRepeat,
        fitsTargetFunction: rev.fitsTargetFunction,
        reviewReason: rev.reviewReason,
        reviewedAt,
      };

      if (rev.decision === 'approve') {
        const cand = candidateMap.get(asset.candidateId);
        if (cand) cand.status = 'approved_pass2';
        survivingFinals.push({
          ...asset,
          tailCutDetected: Boolean(rev.tailCutDetected || asset.tailCutDetected),
          pass2Review: reviewRecord,
        });
        summary.push(`${asset.outputFilename}: Onaylandı.`);
      } else if (rev.decision === 'reject') {
        const cand = candidateMap.get(asset.candidateId);
        if (cand) {
          cand.status = 'rejected_pass2';
          cand.rejectionReason = rev.reviewReason;
        }
        await fs
          .unlink(this.getMasteredFilePath(gameCode, asset.outputFilename))
          .catch(() => {});
        summary.push(`${asset.outputFilename}: Reddedildi ve final paketten çıkarıldı.`);
      } else if (rev.decision === 'revise_trim') {
        const cand = candidateMap.get(asset.candidateId);
        if (!cand || rev.revisedStartSec === undefined || rev.revisedEndSec === undefined) {
          survivingFinals.push({ ...asset, pass2Review: reviewRecord });
          continue;
        }
        const origPath = this.getCandidateFilePath(gameCode, cand.storedFilename);
        const outPath = this.getMasteredFilePath(gameCode, asset.outputFilename);
        const durationFit = evaluateEventDurationFit(
          eventId,
          rev.revisedStartSec,
          rev.revisedEndSec,
          cand.dsp.durationSec,
          rev.reviewReason
        );
        const mastered = await masterSegmentToWav(origPath, outPath, {
          proposedStartSec: durationFit.clampedStartSec,
          proposedEndSec: durationFit.clampedEndSec,
          category: asset.category,
          eventId,
          eventClass,
          relativeGainDb,
          preserveChannels: cand.dsp.channels,
          fadeInMs: rev.revisedFadeInMs ?? asset.appliedFadeInMs,
          fadeOutMs: rev.revisedFadeOutMs ?? undefined,
        });
        if (mastered.verification.passed) {
          cand.status = 'approved_pass2';
          survivingFinals.push({
            ...asset,
            sha256: mastered.sha256,
            trimStartSec: mastered.snappedStartSec,
            trimEndSec: mastered.snappedEndSec,
            appliedFadeInMs: mastered.appliedFadeInMs,
            appliedFadeOutMs: mastered.appliedFadeOutMs,
            snappedToTransient: mastered.snappedToTransient,
            tailCutDetected: mastered.tailCutDetected,
            sourceTooShort: mastered.sourceTooShort,
            qualityTag: mastered.qualityTag,
            reviewStatus: mastered.reviewStatus,
            durationDeviationReason:
              mastered.durationDeviationReason ?? durationFit.deviationReason,
            verification: mastered.verification,
            waveformPeaks: mastered.waveformPeaks,
            pass2Review: { ...reviewRecord, passed: true },
            masteredAt: reviewedAt,
          });
          summary.push(
            `${asset.outputFilename}: Orijinal kaynaktan (${mastered.snappedStartSec.toFixed(
              2
            )}–${mastered.snappedEndSec.toFixed(2)}s) yeniden master yapıldı.`
          );
        } else {
          await fs.unlink(outPath).catch(() => {});
          summary.push(
            `${asset.outputFilename}: Revizyon sonrası teknik doğrulama başarısız, çıkarıldı.`
          );
        }
      } else if (rev.decision === 'replace_with_alternative' && rev.replacementCandidateId) {
        const oldCand = candidateMap.get(asset.candidateId);
        if (oldCand) {
          oldCand.status = 'rejected_pass2';
          oldCand.rejectionReason = rev.reviewReason;
        }
        const repCand = candidateMap.get(rev.replacementCandidateId);
        if (!repCand) {
          await fs
            .unlink(this.getMasteredFilePath(gameCode, asset.outputFilename))
            .catch(() => {});
          summary.push(`${asset.outputFilename}: Yedek aday bulunamadı, çıkarıldı.`);
          continue;
        }

        const repResolvedClass = inferSourceAuthenticityClass(
          repCand.originType,
          repCand.sourceClass,
          repCand.sourceName
        );
        const repCanPromote =
          Boolean(repCand.promotedForFinal) &&
          (repResolvedClass === 'A' || repResolvedClass === 'B');
        const repAllowedPersonalOriginal = isUnverifiedPersonalOriginalAllowed({
          sourceClass: repResolvedClass,
          originType: repCand.originType,
          isReference: repCand.isReference,
          personalUseOnly: repCand.personalUseOnly,
        });
        if (
          repResolvedClass === 'C' ||
          repCand.originType === 'original_soundtrack' ||
          (repCand.isReference && !repCanPromote) ||
          (!repCand.licenseVerified && !repCanPromote && !repAllowedPersonalOriginal)
        ) {
          summary.push(
            `${asset.outputFilename}: Yedek aday (${repCand.id}) Sınıf C veya onaysız referans/lisans nedeniyle reddedildi.`
          );
          survivingFinals.push(asset);
          continue;
        }

        const origPath = this.getCandidateFilePath(gameCode, repCand.storedFilename);
        const outPath = this.getMasteredFilePath(gameCode, asset.outputFilename);
        const startSec =
          rev.revisedStartSec !== undefined ? rev.revisedStartSec : repCand.dsp.activeStartSec;
        const endSec =
          rev.revisedEndSec !== undefined
            ? rev.revisedEndSec
            : Math.min(repCand.dsp.durationSec, startSec + eventSpec.idealSec);
        const durationFit = evaluateEventDurationFit(
          eventId,
          startSec,
          endSec,
          repCand.dsp.durationSec,
          rev.reviewReason
        );

        const mastered = await masterSegmentToWav(origPath, outPath, {
          proposedStartSec: durationFit.clampedStartSec,
          proposedEndSec: durationFit.clampedEndSec,
          category: asset.category,
          eventId,
          eventClass,
          relativeGainDb,
          preserveChannels: repCand.dsp.channels,
          fadeInMs: rev.revisedFadeInMs ?? 8,
          fadeOutMs: rev.revisedFadeOutMs ?? undefined,
        });

        if (mastered.verification.passed) {
          repCand.status = 'approved_pass2';
          const repPromoted = Boolean(repCand.isReference && repCand.promotedForFinal);
          const repPersonalUseOnly = resolvePersonalUseOnly({
            gameCode,
            sourceClass: repResolvedClass,
            originType: repCand.originType,
            licenseInfo: repCand.licenseInfo,
            licenseVerified: repCand.licenseVerified,
            explicitPersonalUseOnly: repCand.personalUseOnly,
            promotedForFinal: repPromoted,
          });
          survivingFinals.push({
            ...asset,
            candidateId: repCand.id,
            sha256: mastered.sha256,
            sourceName: repCand.sourceName,
            sourceTitle: repCand.sourceTitle,
            sourceAuthor: repCand.sourceAuthor,
            sourceUrl: repCand.sourceUrl,
            originType: repCand.originType,
            sourceClass: repResolvedClass,
            licenseInfo: repCand.licenseInfo,
            licenseVerified: repCand.licenseVerified,
            personalUseOnly: repPersonalUseOnly,
            promotedFromReference: repPromoted || undefined,
            sourceFormat: repCand.sourceFormat,
            isPreview: repCand.isPreview,
            originalFile: repCand.originalFilename,
            trimStartSec: mastered.snappedStartSec,
            trimEndSec: mastered.snappedEndSec,
            appliedFadeInMs: mastered.appliedFadeInMs,
            appliedFadeOutMs: mastered.appliedFadeOutMs,
            snappedToTransient: mastered.snappedToTransient,
            tailCutDetected: mastered.tailCutDetected,
            sourceTooShort: mastered.sourceTooShort,
            qualityTag: mastered.qualityTag,
            reviewStatus: mastered.reviewStatus,
            durationDeviationReason:
              mastered.durationDeviationReason ?? durationFit.deviationReason,
            verification: mastered.verification,
            waveformPeaks: mastered.waveformPeaks,
            pass2Review: { ...reviewRecord, passed: true },
            masteredAt: reviewedAt,
          });
          summary.push(
            `${asset.outputFilename}: Yedek aday ${repCand.id} ile değiştirilip orijinalden master yapıldı.`
          );
        } else {
          await fs.unlink(outPath).catch(() => {});
          summary.push(`${asset.outputFilename}: Yedek aday teknik doğrulamayı geçemedi.`);
        }
      }
    }

    // Re-index slots cleanly across all 35 events
    const orderedEventIds: SoundEventId[] = [
      'start',
      'end',
      ...SOUND_EVENTS.map((e) => e.id).filter((id) => id !== 'start' && id !== 'end'),
    ];
    const reindexedFinals: FinalSoundAsset[] = [];
    const theme = GAME_THEME_MAP[gameCode];
    let fIdx = 0;

    for (const eventId of orderedEventIds) {
      const list = survivingFinals.filter((f) => (f.eventId ?? f.category) === eventId);
      for (let i = 0; i < list.length; i++) {
        const asset = list[i];
        const newSlot = (i + 1) as 1 | 2 | 3;
        const newFilename = formatEventFilename(gameCode, eventId, newSlot);
        if (asset.outputFilename !== newFilename) {
          const oldPath = this.getMasteredFilePath(gameCode, asset.outputFilename);
          const newPath = this.getMasteredFilePath(gameCode, newFilename);
          await fs.rename(oldPath, newPath).catch(() => {});
        }
        fIdx++;
        reindexedFinals.push({
          ...asset,
          id: `${theme.idPrefix}_F${String(fIdx).padStart(2, '0')}`,
          eventId,
          slotIndex: newSlot,
          outputFilename: newFilename,
          relativeZipPath: formatEventZipRelativePath(gameCode, eventId, newSlot),
        });
      }
    }

    workspace.finals = reindexedFinals;
    workspace.lastImportedPass2Json = rawJsonText;
    workspace.lastMasteredAt = new Date().toISOString();

    const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
    workspace.pass2Reel = await buildPass2FinalAuditionReel(
      gameCode,
      reindexedFinals,
      (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
      reelsDir
    );
    workspace.stressReel = await buildInteractionStressReel(
      gameCode,
      reindexedFinals,
      (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
      reelsDir
    ).catch(() => null);

    await this.persist();
    this.emit('state', this.getState());

    return {
      ok: true,
      validation,
      updatedFinals: reindexedFinals,
      pass2Reel: workspace.pass2Reel,
      summary,
    };
  }

  /**
   * Re-masters ALL existing finals of a theme directly from their untouched original candidate files
   * under the natural-decay duration rules (-50 dBFS decay preservation, OST musical phrase resolution,
   * 30-80 ms short fade-out, KAYNAK_KISA / NEEDS_REVIEW reporting, and updated manifest durationSec).
   */
  async remasterThemeWithNaturalDecayRules(gameCode: GameCode): Promise<{
    gameCode: GameCode;
    remasteredCount: number;
    results: Array<{
      outputFilename: string;
      eventId: SoundEventId;
      eventClass: string;
      candidateId: string;
      sourceDurationMs: number;
      oldDurationMs: number;
      newDurationMs: number;
      oldTrim: string;
      newTrim: string;
      appliedFadeOutMs: number;
      tailCutDetected: boolean;
      last50MsDbfs: number;
      qualityTag?: 'KAYNAK_KISA';
      reviewStatus: 'OK' | 'NEEDS_REVIEW';
      changed: boolean;
    }>;
  }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const candidateMap = new Map(workspace.candidates.map((c) => [c.id, c]));
    const updatedFinals: FinalSoundAsset[] = [];
    const results: Array<{
      outputFilename: string;
      eventId: SoundEventId;
      eventClass: string;
      candidateId: string;
      sourceDurationMs: number;
      oldDurationMs: number;
      newDurationMs: number;
      oldTrim: string;
      newTrim: string;
      appliedFadeOutMs: number;
      tailCutDetected: boolean;
      last50MsDbfs: number;
      qualityTag?: 'KAYNAK_KISA';
      reviewStatus: 'OK' | 'NEEDS_REVIEW';
      changed: boolean;
    }> = [];

    for (const asset of workspace.finals) {
      const eventId: SoundEventId = asset.eventId ?? asset.category;
      const eventSpec = SOUND_EVENT_MAP[eventId];
      const eventClass = asset.eventClass ?? eventSpec.importance;
      const balance = computeEffectiveClassBalance(
        eventClass,
        workspace.classGainOffsetsDb?.[eventClass]
      );
      const relativeGainDb = balance.embeddedGainDb;
      const targetPerceptualLufs =
        EVENT_IMPORTANCE_MASTERING[eventClass].targetPerceptualLufs +
        balance.effectiveClassBalanceDb;
      const cand = candidateMap.get(asset.candidateId);

      if(asset.neonAnalysis.batchId==='local-fx'){
        const output=this.getMasteredFilePath(gameCode,asset.outputFilename);
        const tmp=output+'.'+crypto.randomUUID()+'.tmp';
        try {
          const fx=await renderEffect(gameCode,eventSpec,asset.slotIndex,tmp,workspace.classGainOffsetsDb?.[eventClass],asset.fxVariation);
          await fs.rename(tmp,output);
          updatedFinals.push({...fx,isLocked:asset.isLocked});
        }finally{await fs.rm(tmp,{force:true});}
        continue;
      }
      if (!cand) {
        updatedFinals.push(asset);
        continue;
      }

      // Resolve via AudioCacheManager so lazy-cached (_audio_cache/) and remote candidates work without ENOENT
      const resolved = await this.resolveCandidateAudioFile(gameCode, cand.id, 'full');
      const origPath = resolved.filePath;
      const outPath = this.getMasteredFilePath(gameCode, asset.outputFilename);
      const oldDurationMs = Math.round(asset.verification.measuredDurationSec * 1000);
      const oldTrim = `${Math.round(asset.trimStartSec * 1000)}–${Math.round(
        asset.trimEndSec * 1000
      )} ms`;

      const mastered = await masterSegmentToWav(origPath, outPath, {
        proposedStartSec: asset.trimStartSec,
        proposedEndSec: asset.trimEndSec,
        category: asset.category,
        eventId,
        eventClass,
        relativeGainDb,
        targetPerceptualLufs,
        preserveChannels: cand.dsp.channels,
        fadeInMs: asset.appliedFadeInMs,
        fadeOutMs: asset.appliedFadeOutMs,
      });

      if (!mastered.verification.passed) {
        updatedFinals.push(asset);
        continue;
      }

      const newDurationMs = Math.round(mastered.verification.measuredDurationSec * 1000);
      const newTrim = `${Math.round(mastered.snappedStartSec * 1000)}–${Math.round(
        mastered.snappedEndSec * 1000
      )} ms`;

      const hasBalanceMeta =
        balance.effectiveClassBalanceDb !== 0 || balance.requestedClassBalanceDb !== 0;

      updatedFinals.push({
        ...asset,
        relativeGainDb,
        classBalanceDb: hasBalanceMeta ? balance.effectiveClassBalanceDb : undefined,
        effectiveClassBalanceDb: hasBalanceMeta ? balance.effectiveClassBalanceDb : undefined,
        requestedClassBalanceDb:
          balance.requestedClassBalanceDb !== 0 ? balance.requestedClassBalanceDb : undefined,
        sha256: mastered.sha256,
        trimStartSec: mastered.snappedStartSec,
        trimEndSec: mastered.snappedEndSec,
        appliedFadeInMs: mastered.appliedFadeInMs,
        appliedFadeOutMs: mastered.appliedFadeOutMs,
        snappedToTransient: mastered.snappedToTransient,
        tailCutDetected: mastered.tailCutDetected,
        sourceTooShort: mastered.sourceTooShort,
        qualityTag: mastered.qualityTag,
        reviewStatus: mastered.reviewStatus,
        durationDeviationReason: mastered.durationDeviationReason,
        verification: mastered.verification,
        waveformPeaks: mastered.waveformPeaks,
        masteredAt: new Date().toISOString(),
      });

      results.push({
        outputFilename: asset.outputFilename,
        eventId,
        eventClass,
        candidateId: asset.candidateId,
        sourceDurationMs: Math.round(cand.dsp.durationSec * 1000),
        oldDurationMs,
        newDurationMs,
        oldTrim,
        newTrim,
        appliedFadeOutMs: mastered.appliedFadeOutMs,
        tailCutDetected: mastered.tailCutDetected,
        last50MsDbfs: mastered.verification.last50MsDbfs ?? -120,
        qualityTag: mastered.qualityTag,
        reviewStatus: mastered.reviewStatus,
        changed: Math.abs(newDurationMs - oldDurationMs) >= 15 || Boolean(mastered.qualityTag),
      });
    }

    workspace.finals = updatedFinals;
    workspace.lastMasteredAt = new Date().toISOString();

    const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
    workspace.pass2Reel = await buildPass2FinalAuditionReel(
      gameCode,
      updatedFinals,
      (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
      reelsDir
    ).catch(() => workspace.pass2Reel);

    workspace.stressReel = await buildInteractionStressReel(
      gameCode,
      updatedFinals,
      (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
      reelsDir
    ).catch(() => workspace.stressReel ?? null);

    // Refresh Pass 1 reels so prompt files reflect updated natural-decay rules and tailCutDetected schema
    const localOnlyRemaster = workspace.candidates.filter((c) => !c.isMetadataOnly);
    if (localOnlyRemaster.length > 0) {
      workspace.pass1Reels = await buildPass1AuditionReels(
        gameCode,
        localOnlyRemaster,
        (cand) => this.getCandidateFilePath(gameCode, cand.storedFilename),
        reelsDir,
        undefined,
        {
          scope: workspace.selectedScope ?? 'PREMIUM',
          referenceReel: workspace.referenceReel ?? null,
        }
      ).catch(() => workspace.pass1Reels);
    }

    await this.persist();
    this.emit('state', this.getState());

    return {
      gameCode,
      remasteredCount: results.length,
      results,
    };
  }

  async exportAuditionBundleZip(gameCode: GameCode, batchId: string): Promise<Buffer> {
    await this.init();
    const workspace = this.themes[gameCode];
    const batch =
      workspace.pass1Reels.find((b) => b.batchId === batchId) ??
      (workspace.pass2Reel?.batchId === batchId ? workspace.pass2Reel : null) ??
      (workspace.referenceReel?.batchId === batchId ? workspace.referenceReel : null) ??
      (workspace.stressReel?.batchId === batchId ? workspace.stressReel : null);

    if (!batch) {
      throw new Error(`Analiz paketi bulunamadı (${batchId}).`);
    }
    const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
    return buildAuditionBundleZip(batch, reelsDir);
  }

  async exportZip(
    gameCodeOrThemes?: GameCode | GameCode[],
    explicitScope?: CurationScope,
    pilotOnly=false
  ) {
    await this.init();
    const includedThemes: GameCode[] = Array.isArray(gameCodeOrThemes)
      ? gameCodeOrThemes
      : gameCodeOrThemes
      ? [gameCodeOrThemes]
      : GAME_THEMES.map((t) => t.code);

    const allFinals: FinalSoundAsset[] = includedThemes.flatMap(
      (gc) => this.themes[gc]?.finals ?? []
    ).filter(f=>!pilotOnly||(f.gameCode==='witcher3'&&!!f.sha256&&f.pilotReview?.masterSha===f.sha256&&
      f.pilotReview.key==='witcher3_'+(f.eventId??f.category)+'_0'+f.slotIndex));

    if (allFinals.length === 0) {
      throw new Error('ZIP oluşturmak için henüz hazırlanmış final WAV dosyası bulunmuyor.');
    }

    const scope: CurationScope =
      explicitScope ??
      (includedThemes.length === 1
        ? this.themes[includedThemes[0]].selectedScope ?? 'PREMIUM'
        : 'PREMIUM');
    const classGainOffsetsByTheme = Object.fromEntries(
      includedThemes.map((gc) => [gc, this.themes[gc].classGainOffsetsDb])
    ) as Partial<Record<GameCode, Partial<Record<EventImportanceClass, number>>>>;

    const selected=explicitScope?allFinals.filter(f=>getScopeEvents(scope,true).some(ev=>ev.id===(f.eventId??f.category))):allFinals;
    if(!selected.length) throw Error('Bu kapsamda henüz ses yok.');
    const result = await buildAndVerifyZipArchive(
      selected,
      (asset) => this.getMasteredFilePath(asset.gameCode, asset.outputFilename),
      undefined,
      { scope, includedThemes, classGainOffsetsByTheme }
    );
    const ajvCheck = validateManifestWithAjv(result.manifest);
    if (!ajvCheck.valid) {
      result.verification.valid = false;
      for (const err of ajvCheck.errors.slice(0, 6)) {
        result.verification.issues.push(`Ajv manifest şema hatası: ${err}`);
      }
    }
    return result;
  }

  async runFlowComplianceCheck(includedThemes: GameCode[], scope?: CurationScope) {
    await this.init();
    return runFlowComplianceAudit({
      state: this.getState(),
      includedThemes,
      scope,
      resolveMasteredFilePath: (asset) =>
        this.getMasteredFilePath(asset.gameCode, asset.outputFilename),
    });
  }

  async suggestSignatureOstSlices(
    gameCode: GameCode,
    eventId: SoundEventId
  ): Promise<SignatureOstSliceRecommendation[]> {
    await this.init();
    const ws = this.themes[gameCode];
    const spec = SOUND_EVENT_MAP[eventId];
    if (!ws || spec.importance !== 'signature') {
      return [];
    }

    // Collect already used trim intervals on this theme so multiple signature slots get distinct musical phrases
    const usedIntervalsByCand = new Map<string, Array<{ start: number; end: number }>>();
    for (const f of ws.finals) {
      const list = usedIntervalsByCand.get(f.candidateId) ?? [];
      list.push({ start: f.trimStartSec, end: f.trimEndSec });
      usedIntervalsByCand.set(f.candidateId, list);
    }

    const ostCandidates = ws.candidates
      .filter((c) => {
        if (c.isRejected || c.status === 'error') return false;
        if (c.officialOstVerified === false || c.isSeriesOtherGame) return false;
        const sec = classifyCandidateCatalogSection({
          originType: c.originType,
          sourceClass: c.sourceClass,
          sourceName: c.sourceName,
          sourceReliabilityBadge: c.sourceReliabilityBadge,
          gameCode,
          sourceTitle: c.sourceTitle,
          sourceUrl: c.sourceUrl,
          sourceAuthor: c.sourceAuthor,
          sourceAlbum: c.sourceAlbum,
          sourcePublisher: c.sourcePublisher,
          sourceCollection: c.sourceCollection,
          officialOstVerified: c.officialOstVerified,
          tags: c.matchedKeywords,
          gameVersion: c.gameVersion,
          isSeriesOtherGame: c.isSeriesOtherGame,
        });
        if (sec !== 'game_own') return false;
        const isClassC = c.sourceClass === 'C' || c.originType === 'original_soundtrack';
        if (!isClassC) return false;
        const dur = c.dsp.durationSec > 0 ? c.dsp.durationSec : c.estimatedDurationSec ?? 0;
        return dur === 0 || dur >= spec.minPreferredSec;
      })
      .sort((a, b) => {
        const aCached = a.cacheStatus === 'cached_full' || !a.isMetadataOnly ? 1 : 0;
        const bCached = b.cacheStatus === 'cached_full' || !b.isMetadataOnly ? 1 : 0;
        if (aCached !== bCached) return bCached - aCached;
        const sa = scoreCandidateSuggestion(a, eventId).score;
        const sb = scoreCandidateSuggestion(b, eventId).score;
        return sb - sa;
      })
      .slice(0, 4);

    const recs: SignatureOstSliceRecommendation[] = [];
    for (const cand of ostCandidates) {
      try {
        const silData = await this.getCandidateSilenceSuggestions(gameCode, cand.id, eventId);
        const used = usedIntervalsByCand.get(cand.id) ?? [];
        const rankedWindows = silData.suggestions
          .filter((s) => s.durationSec >= spec.minPreferredSec * 0.8 && s.durationSec <= 15)
          .sort((a, b) => {
            const aOverlap = used.some((u) => a.startSec < u.end && a.endSec > u.start) ? 1 : 0;
            const bOverlap = used.some((u) => b.startSec < u.end && b.endSec > u.start) ? 1 : 0;
            if (aOverlap !== bOverlap) return aOverlap - bOverlap;
            const aIdeal = evaluateDurationWindowStatus(a.durationSec, eventId).tier === 'ideal' ? 0 : 1;
            const bIdeal = evaluateDurationWindowStatus(b.durationSec, eventId).tier === 'ideal' ? 0 : 1;
            if (aIdeal !== bIdeal) return aIdeal - bIdeal;
            return Math.abs(a.durationSec - spec.idealSec) - Math.abs(b.durationSec - spec.idealSec);
          });

        const bestWin = rankedWindows[0];
        if (!bestWin) continue;
        // Trim slightly if needed to keep inside ideal/max window when no natural silence cut forced longer
        const clippedEnd =
          bestWin.durationSec > spec.maxPreferredSec && !bestWin.hasNaturalDecay
            ? Number(
                Math.min(
                  silData.durationSec,
                  bestWin.startSec + clamp(spec.idealSec, spec.minPreferredSec, spec.maxPreferredSec)
                ).toFixed(2)
              )
            : bestWin.endSec;
        const sliceDurationSec = Number((clippedEnd - bestWin.startSec).toFixed(2));
        if (sliceDurationSec < 0.2 || sliceDurationSec > 15) continue;

        recs.push({
          candidateId: cand.id,
          candidateTitle: cand.sourceTitle,
          durationSec: silData.durationSec,
          suggestedStartSec: bestWin.startSec,
          suggestedEndSec: clippedEnd,
          sliceDurationSec,
          sourceClass: cand.sourceClass ?? 'C',
          labelTr: `${bestWin.startSec.toFixed(1)}–${clippedEnd.toFixed(1)} s (${sliceDurationSec.toFixed(
            2
          )} s) · ${bestWin.hasNaturalDecay ? 'doğal decay' : 'müzikal cümle'}`,
        });
      } catch {
        // Ignore individual unreachable/slow remote track in batch suggestion
      }
      if (recs.length >= 3) break;
    }

    return recs;
  }

  async exportWorkspaceBackupZip(): Promise<Buffer> {
    await this.init();
    const zip = new AdmZip();
    for (const theme of GAME_THEMES) {
      await this.syncHighestUsedCandidateNumber(theme.code);
    }

    const exportedAt = new Date().toISOString();
    this.lastBackupExportedAt = exportedAt;
    await this.persist({ markMutation: false });
    this.emit('state', this.getState());

    zip.addFile(
      'workspace_state.json',
      Buffer.from(
        JSON.stringify(
          {
            version: 3,
            schemaVersion: '3.0.0',
            lastBackupExportedAt: this.lastBackupExportedAt,
            lastStateMutationAt: this.lastStateMutationAt,
            sourceRegistry: this.sourceRegistry,
            themes: this.themes,
          },
          null,
          2
        ),
        'utf-8'
      )
    );

    for (const theme of GAME_THEMES) {
      const ws = this.themes[theme.code];
      for (const cand of ws.candidates) {
        // Backup Rule 1: include ONLY user-uploaded or unfetchable local candidates, NEVER downloadable remote cache!
        const mustBackupCandidateFile =
          cand.isUserUploaded === true ||
          !cand.audioDownloadUrl ||
          cand.sourceUrl.startsWith('local-upload://');
        if (!mustBackupCandidateFile) continue;
        const p = this.getCandidateFilePath(theme.code, cand.storedFilename);
        const buf = await fs.readFile(p).catch(() => null);
        if (buf) {
          zip.addFile(`candidates/${theme.code}/${cand.storedFilename}`, buf);
        }
      }
      for (const fin of ws.finals) {
        const p = this.getMasteredFilePath(theme.code, fin.outputFilename);
        const buf = await fs.readFile(p).catch(() => null);
        if (buf) {
          zip.addFile(`mastered/${theme.code}/${fin.outputFilename}`, buf);
        }
      }

      // Include generated pack manifest.json if theme has mastered finals
      if (ws.finals.length > 0) {
        const packManifest = buildManifestObject(
          ws.finals,
          ws.selectedScope ?? 'PREMIUM',
          [theme.code],
          { [theme.code]: ws.classGainOffsetsDb }
        );
        zip.addFile(
          `manifests/${theme.code}/manifest.json`,
          Buffer.from(JSON.stringify(packManifest, null, 2), 'utf-8')
        );
      }

      // Include all reels/ files (MP3 reels, audition_manifest*.json, reference_manifest.json, prompts)
      const reelsDir = resolveConfinedPath(this.reelsRoot, theme.code);
      try {
        const reelEntries = await fs.readdir(reelsDir, { withFileTypes: true });
        for (const entry of reelEntries) {
          if (!entry.isFile()) continue;
          const p = resolveConfinedPath(reelsDir, entry.name);
          const buf = await fs.readFile(p).catch(() => null);
          if (buf) {
            zip.addFile(`reels/${theme.code}/${entry.name}`, buf);
          }
        }
      } catch {
        // No reels directory yet for this theme
      }
    }

    return zip.toBuffer();
  }

  private async verifyBatchFilesExist(
    gameCode: GameCode,
    batch: AuditionReelBatch | null | undefined
  ): Promise<AuditionReelBatch | null> {
    if (!batch || !batch.reelFilename) return null;
    const reelPath = this.getReelFilePath(gameCode, path.basename(batch.reelFilename));
    const reelExists = await fs
      .access(reelPath)
      .then(() => true)
      .catch(() => false);
    if (!reelExists) return null;

    let hydrated = { ...batch };
    if (batch.manifestFilename) {
      const manifestPath = this.getReelFilePath(gameCode, path.basename(batch.manifestFilename));
      const rawManifest = await fs.readFile(manifestPath, 'utf-8').catch(() => null);
      if (rawManifest) {
        try {
          const parsed = JSON.parse(rawManifest) as { entries?: AuditionReelBatch['entries'] };
          if (Array.isArray(parsed.entries)) {
            hydrated = { ...hydrated, entries: parsed.entries };
          }
        } catch {
          // Keep state entries if manifest JSON could not be parsed
        }
      }
    }
    if (batch.promptFilename) {
      const promptPath = this.getReelFilePath(gameCode, path.basename(batch.promptFilename));
      const rawPrompt = await fs.readFile(promptPath, 'utf-8').catch(() => null);
      if (rawPrompt) {
        hydrated = { ...hydrated, promptText: rawPrompt };
      }
    }
    return hydrated;
  }

  async restoreWorkspaceBackupZip(zipBuffer: Buffer): Promise<{
    restoredCandidates: number;
    restoredFinals: number;
    restoredReels: number;
    rebuiltReelsThemes: GameCode[];
    quarantinedFiles: string[];
  }> {
    await this.init();
    const zip = new AdmZip(zipBuffer);
    const stateEntry = zip.getEntry('workspace_state.json');
    if (!stateEntry) {
      throw new Error('Geçersiz yedek dosyası: workspace_state.json bulunamadı.');
    }

    const parsed = JSON.parse(stateEntry.getData().toString('utf-8')) as {
      sourceRegistry?: SourceRegistryEntry[];
      themes?: Partial<Record<GameCode, ThemeWorkspaceState>>;
    };
    if (!parsed.themes) {
      throw new Error('Yedek dosyasında tema verisi bulunamadı.');
    }

    if (parsed.sourceRegistry) {
      this.sourceRegistry = mergeSourceRegistry(parsed.sourceRegistry);
    }

    const timestampTag = new Date().toISOString().replace(/[:.]/g, '-');
    const quarantinedFiles: string[] = [];

    // Inspect which reels exist in backup per theme before quarantining/writing
    const backupReelFilesByTheme = new Map<GameCode, Set<string>>();
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      const name = entry.entryName.replace(/\\/g, '/');
      if (name.includes('..') || name.startsWith('/')) continue;
      const parts = name.split('/');
      if (parts.length !== 3) continue;
      const [folder, rawCode, filename] = parts;
      if (folder === 'reels' && rawCode in GAME_THEME_MAP) {
        const gc = rawCode as GameCode;
        const set = backupReelFilesByTheme.get(gc) ?? new Set<string>();
        set.add(path.basename(filename));
        backupReelFilesByTheme.set(gc, set);
      }
    }

    // Preserve previous highestUsedCandidateNumber floors before overwriting state
    const previousHighestByTheme = new Map<GameCode, number>();
    for (const theme of GAME_THEMES) {
      previousHighestByTheme.set(
        theme.code,
        await this.syncHighestUsedCandidateNumber(theme.code)
      );
    }

    // Step 1: Move any unregistered files in target directories to _quarantine (NEVER delete!)
    const registeredCandFilesByTheme = new Map<GameCode, Set<string>>();
    const registeredFinalFilesByTheme = new Map<GameCode, Set<string>>();
    for (const theme of GAME_THEMES) {
      const saved = parsed.themes[theme.code];
      if (!saved) continue;

      const registeredCandFiles = new Set(
        (saved.candidates ?? []).map((c) => path.basename(c.storedFilename))
      );
      const registeredFinalFiles = new Set(
        (saved.finals ?? []).map((f) => path.basename(f.outputFilename))
      );
      registeredCandFilesByTheme.set(theme.code, registeredCandFiles);
      registeredFinalFilesByTheme.set(theme.code, registeredFinalFiles);

      quarantinedFiles.push(
        ...(await this.quarantineUnregisteredFiles(
          theme.code,
          'candidates',
          resolveConfinedPath(this.candidatesRoot, theme.code),
          registeredCandFiles,
          timestampTag
        )),
        ...(await this.quarantineUnregisteredFiles(
          theme.code,
          'mastered',
          resolveConfinedPath(this.masteredRoot, theme.code),
          registeredFinalFiles,
          timestampTag
        ))
      );

      const backupReelsForTheme = backupReelFilesByTheme.get(theme.code) ?? new Set<string>();
      quarantinedFiles.push(
        ...(await this.quarantineUnregisteredFiles(
          theme.code,
          'reels',
          resolveConfinedPath(this.reelsRoot, theme.code),
          backupReelsForTheme,
          timestampTag
        ))
      );
    }

    // Step 2: Extract candidates/, mastered/, and reels/ from backup ZIP
    // Unregistered candidates/ or mastered/ entries inside the ZIP are routed to _quarantine (NEVER into active dir, NEVER deleted!)
    let restoredCandidates = 0;
    let restoredFinals = 0;
    let restoredReels = 0;

    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      const name = entry.entryName.replace(/\\/g, '/');
      if (name.includes('..') || name.startsWith('/')) continue;

      const parts = name.split('/');
      if (parts.length !== 3) continue;
      const [folder, rawCode, filename] = parts;
      if (!(rawCode in GAME_THEME_MAP)) continue;
      const gameCode = rawCode as GameCode;
      const baseName = path.basename(filename);

      if (folder === 'candidates') {
        const isRegistered = registeredCandFilesByTheme.get(gameCode)?.has(baseName) ?? false;
        if (!isRegistered) {
          const qDest = resolveConfinedPath(
            path.join(this.quarantineRoot, gameCode, timestampTag, 'candidates'),
            baseName
          );
          await fs.mkdir(path.dirname(qDest), { recursive: true });
          await fs.writeFile(qDest, entry.getData());
          quarantinedFiles.push(path.relative(this.workspaceRoot, qDest).replace(/\\/g, '/'));
          continue;
        }
        const target = this.getCandidateFilePath(gameCode, baseName);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, entry.getData());
        restoredCandidates++;
      } else if (folder === 'mastered') {
        const isRegistered = registeredFinalFilesByTheme.get(gameCode)?.has(baseName) ?? false;
        if (!isRegistered) {
          const qDest = resolveConfinedPath(
            path.join(this.quarantineRoot, gameCode, timestampTag, 'mastered'),
            baseName
          );
          await fs.mkdir(path.dirname(qDest), { recursive: true });
          await fs.writeFile(qDest, entry.getData());
          quarantinedFiles.push(path.relative(this.workspaceRoot, qDest).replace(/\\/g, '/'));
          continue;
        }
        const target = this.getMasteredFilePath(gameCode, baseName);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, entry.getData());
        restoredFinals++;
      } else if (folder === 'reels') {
        const target = this.getReelFilePath(gameCode, baseName);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, entry.getData());
        restoredReels++;
      }
    }

    // Step 3: Restore theme state; read reels from backup if present, rebuild ONLY if missing
    const rebuiltReelsThemes: GameCode[] = [];
    for (const theme of GAME_THEMES) {
      const saved = parsed.themes[theme.code];
      if (!saved) continue;

      const backupReelsForTheme = backupReelFilesByTheme.get(theme.code);
      const hasBackupReels = Boolean(backupReelsForTheme && backupReelsForTheme.size > 0);

      const hydratedPass1: AuditionReelBatch[] = [];
      if (hasBackupReels && Array.isArray(saved.pass1Reels) && saved.pass1Reels.length > 0) {
        for (const batch of saved.pass1Reels) {
          const verified = await this.verifyBatchFilesExist(theme.code, batch);
          if (verified) hydratedPass1.push(verified);
        }
      }
      const allPass1RestoredFromBackup =
        hasBackupReels &&
        Array.isArray(saved.pass1Reels) &&
        saved.pass1Reels.length > 0 &&
        hydratedPass1.length === saved.pass1Reels.length;

      const hydratedRef = hasBackupReels
        ? await this.verifyBatchFilesExist(theme.code, saved.referenceReel)
        : null;
      const hydratedPass2 = hasBackupReels
        ? await this.verifyBatchFilesExist(theme.code, saved.pass2Reel)
        : null;
      const hydratedStress = hasBackupReels
        ? await this.verifyBatchFilesExist(theme.code, saved.stressReel)
        : null;

      const prevFloor = previousHighestByTheme.get(theme.code) ?? 0;
      const savedFloor =
        typeof saved.highestUsedCandidateNumber === 'number' &&
        Number.isFinite(saved.highestUsedCandidateNumber)
          ? Math.floor(saved.highestUsedCandidateNumber)
          : 0;
      const restoredCandMax = extractMaxCandidateNumber(
        theme.code,
        (saved.candidates ?? []).map((c) => c.id)
      );

      this.themes[theme.code] = {
        ...createEmptyThemeState(theme.code),
        ...saved,
        gameCode: theme.code,
        highestUsedCandidateNumber: Math.max(prevFloor, savedFloor, restoredCandMax),
        pass1Reels: allPass1RestoredFromBackup ? hydratedPass1 : [],
        referenceReel: hydratedRef,
        pass2Reel: hydratedPass2,
        stressReel: hydratedStress,
      };

      const hasLocalCandidateFiles = this.themes[theme.code].candidates.some(
        (c) => !c.isMetadataOnly
      );
      const needsPass1Rebuild =
        hasLocalCandidateFiles && !allPass1RestoredFromBackup;
      const needsPass2Rebuild =
        this.themes[theme.code].finals.length > 0 && !this.themes[theme.code].pass2Reel;

      if (needsPass1Rebuild) {
        rebuiltReelsThemes.push(theme.code);
        await this.rebuildPass1Reels(theme.code).catch(() => {});
      }
      if (needsPass2Rebuild) {
        if (!rebuiltReelsThemes.includes(theme.code)) {
          rebuiltReelsThemes.push(theme.code);
        }
        const reelsDir = resolveConfinedPath(this.reelsRoot, theme.code);
        this.themes[theme.code].pass2Reel = await buildPass2FinalAuditionReel(
          theme.code,
          this.themes[theme.code].finals,
          (asset) => this.getMasteredFilePath(theme.code, asset.outputFilename),
          reelsDir
        ).catch(() => null);
      }

      await this.syncHighestUsedCandidateNumber(theme.code);
    }

    await this.persist();
    this.emit('state', this.getState());
    return {
      restoredCandidates,
      restoredFinals,
      restoredReels,
      rebuiltReelsThemes,
      quarantinedFiles,
    };
  }

  /**
   * Harvest real downloadable candidates + link-only bot-walled references via Catalog Adapters
   * (Archive.org, MyInstants, 101soundboards, Fandom Wiki link-only, Wikimedia Commons).
   */
  async runCatalogHarvest(
    gameCode: GameCode,
    adapters?: CatalogAdapterId[]
  ): Promise<{
    addedCount: number;
    linkOnlyCount: number;
    adapterStats: CatalogAdapterStats[];
    candidates: CandidateAudio[];
    unreachableSources: ThemeWorkspaceState['unreachableSources'];
  }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const candidatesDir = resolveConfinedPath(this.candidatesRoot, gameCode);
    await fs.mkdir(candidatesDir, { recursive: true });

    const existingIds = workspace.candidates.map((c) => c.id);
    const existingUrls = new Set<string>();
    const existingHashes = new Set<string>();
    for (const c of workspace.candidates) {
      if (c.audioDownloadUrl) existingUrls.add(c.audioDownloadUrl);
      if (c.sourceUrl) existingUrls.add(c.sourceUrl);
      if (c.sha256) existingHashes.add(c.sha256);
    }
    for (const u of workspace.unreachableSources ?? []) {
      if (u.url) existingUrls.add(u.url);
    }

    const controller = new AbortController();
    const harvestRes = await harvestCatalogAdapters(gameCode, candidatesDir, {
      adapters,
      existingIds,
      existingUrls,
      existingHashes,
      signal: controller.signal,
    });

    const addedCandidates: CandidateAudio[] = [];
    for (const cand of harvestRes.candidates) {
      if (cand.sha256 && existingHashes.has(cand.sha256)) {
        await fs
          .unlink(this.getCandidateFilePath(gameCode, cand.storedFilename))
          .catch(() => {});
        continue;
      }
      if (cand.sha256) existingHashes.add(cand.sha256);
      workspace.candidates.push(cand);
      addedCandidates.push(cand);
    }

    if (harvestRes.unreachableSources.length > 0) {
      const mergedUnreach = [...(workspace.unreachableSources ?? [])];
      const knownUnreachUrls = new Set(mergedUnreach.map((u) => u.url));
      for (const item of harvestRes.unreachableSources) {
        if (!knownUnreachUrls.has(item.url)) {
          knownUnreachUrls.add(item.url);
          mergedUnreach.push(item);
        }
      }
      workspace.unreachableSources = mergedUnreach.slice(-80);
    }

    if (addedCandidates.length > 0) {
      await this.syncHighestUsedCandidateNumber(gameCode);
      const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
      workspace.pass1Reels = await buildPass1AuditionReels(
        gameCode,
        workspace.candidates,
        (cand) => this.getCandidateFilePath(gameCode, cand.storedFilename),
        reelsDir,
        undefined,
        {
          scope: workspace.selectedScope ?? 'PREMIUM',
          referenceReel: workspace.referenceReel ?? null,
        }
      ).catch(() => workspace.pass1Reels);
    }

    await this.persist();
    this.emit('state', this.getState());

    return {
      addedCount: addedCandidates.length,
      linkOnlyCount: harvestRes.unreachableSources.length,
      adapterStats: harvestRes.adapterStats,
      candidates: addedCandidates,
      unreachableSources: workspace.unreachableSources ?? [],
    };
  }

  /**
   * Lazy on-demand candidate audio resolver (`preview` partial Range for OST, or `full` cache download + verification).
   */
  async resolveCandidateAudioFile(
    gameCode: GameCode,
    candidateId: string,
    mode: 'preview' | 'full' = 'full',
    signal?: AbortSignal
  ): Promise<{
    filePath: string;
    contentType: string;
    scope: 'local_upload' | 'cached_partial' | 'cached_full';
    candidate: CandidateAudio;
  }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const candidate = workspace.candidates.find((c) => c.id === candidateId);
    if (!candidate) {
      throw new Error(`Aday ses bulunamadı (${candidateId}).`);
    }
    const candidatesDir = resolveConfinedPath(this.candidatesRoot, gameCode);
    const prevStatus = candidate.cacheStatus;
    const prevVerified = candidate.probeVerified;
    const resolved = await this.audioCache.resolveCandidateAudioOnDemand({
      candidate,
      candidatesDir,
      mode,
      signal,
    });
    if (candidate.cacheStatus !== prevStatus || candidate.probeVerified !== prevVerified) {
      await this.persist({ markMutation: false });
      this.emit('state', this.getState());
    }
    return {
      ...resolved,
      candidate,
    };
  }

  async getAudioCacheStats(): Promise<AudioCacheStats> {
    await this.init();
    let pinnedUploadBytes = 0;
    let masteredBytes = 0;
    for (const theme of GAME_THEMES) {
      const ws = this.themes[theme.code];
      for (const c of ws.candidates) {
        if (c.isUserUploaded || !c.audioDownloadUrl) {
          const p = this.getCandidateFilePath(theme.code, c.storedFilename);
          const st = await fs.stat(p).catch(() => null);
          if (st) pinnedUploadBytes += st.size;
        }
      }
      for (const f of ws.finals) {
        const p = this.getMasteredFilePath(theme.code, f.outputFilename);
        const st = await fs.stat(p).catch(() => null);
        if (st) masteredBytes += st.size;
      }
    }
    return this.audioCache.getStats(pinnedUploadBytes, masteredBytes);
  }

  async pruneAudioCache(clearAll = false): Promise<{
    evictedCount: number;
    freedBytes: number;
    stats: AudioCacheStats;
  }> {
    await this.init();
    let evictedCount = 0;
    let freedBytes = 0;
    if (clearAll) {
      const before = await this.getAudioCacheStats();
      evictedCount = await this.audioCache.clearCache();
      freedBytes = before.usedBytes;
      for (const theme of GAME_THEMES) {
        for (const c of this.themes[theme.code].candidates) {
          if (!c.isUserUploaded && c.audioDownloadUrl && c.cacheStatus !== 'metadata_only') {
            c.cacheStatus = 'metadata_only';
          }
        }
      }
      await this.persist({ markMutation: false });
      this.emit('state', this.getState());
    } else {
      const res = await this.audioCache.enforceLimit();
      evictedCount = res.evictedCount;
      freedBytes = res.freedBytes;
    }
    return {
      evictedCount,
      freedBytes,
      stats: await this.getAudioCacheStats(),
    };
  }

  async getBackupSizeEstimate(): Promise<BackupSizeEstimate> {
    await this.init();
    const stateJsonBytes = Buffer.byteLength(
      JSON.stringify({
        version: 3,
        schemaVersion: '3.0.0',
        lastBackupExportedAt: this.lastBackupExportedAt,
        lastStateMutationAt: this.lastStateMutationAt,
        sourceRegistry: this.sourceRegistry,
        themes: this.themes,
      }),
      'utf-8'
    );

    let userUploadsBytes = 0;
    let masteredFinalsBytes = 0;
    let reelsBytes = 0;
    let userUploadCount = 0;
    let masteredCount = 0;
    let metadataOnlyCandidateCount = 0;

    for (const theme of GAME_THEMES) {
      const ws = this.themes[theme.code];
      for (const c of ws.candidates) {
        const mustBackup =
          c.isUserUploaded === true ||
          !c.audioDownloadUrl ||
          c.sourceUrl.startsWith('local-upload://');
        if (!mustBackup) {
          metadataOnlyCandidateCount++;
          continue;
        }
        const p = this.getCandidateFilePath(theme.code, c.storedFilename);
        const st = await fs.stat(p).catch(() => null);
        if (st) {
          userUploadsBytes += st.size;
          userUploadCount++;
        }
      }
      for (const f of ws.finals) {
        const p = this.getMasteredFilePath(theme.code, f.outputFilename);
        const st = await fs.stat(p).catch(() => null);
        if (st) {
          masteredFinalsBytes += st.size;
          masteredCount++;
        }
      }
      const reelsDir = resolveConfinedPath(this.reelsRoot, theme.code);
      const reelEntries = await fs.readdir(reelsDir, { withFileTypes: true }).catch(() => []);
      for (const ent of reelEntries) {
        if (!ent.isFile()) continue;
        const st = await fs.stat(path.join(reelsDir, ent.name)).catch(() => null);
        if (st) reelsBytes += st.size;
      }
    }

    const cacheStats = await this.getAudioCacheStats();
    const finalsBytes = masteredFinalsBytes + reelsBytes;
    return {
      stateBytes: stateJsonBytes,
      finalsBytes,
      userUploadsBytes,
      excludedCandidateCacheBytes: cacheStats.usedBytes,
      totalEstimatedZipBytes: stateJsonBytes + finalsBytes + userUploadsBytes,
      finalCount: masteredCount,
      userUploadCount,
      metadataOnlyCandidateCount,
    };
  }

  getCoverageMatrix(): CoverageMatrixResponse {
    return buildCoverageMatrix(this.themes);
  }

  async runCatalogV5ScanJob(
    gameCode: GameCode,
    options: {
      adapters?: CatalogAdapterId[];
      maxPerAdapter?: number;
      page?: number;
      loadMore?: boolean;
      resume?: boolean;
    } = {}
  ): Promise<{
    jobId: string;
    completed: boolean;
    addedCount: number;
    linkOnlyCount: number;
    adapterStats: CatalogAdapterStats[];
    sourceTotalsByAdapter: CatalogScanState['sourceTotalsByAdapter'];
    httpErrorSummary: Record<string, number>;
    httpErrors: CatalogScanHttpErrorRecord[];
    scanState: CatalogScanState;
    matrixSummary: CoverageMatrixResponse['summaries'][GameCode];
  }> {
    await this.init();
    if (this.activeJob?.status === 'running') {
      throw new Error('Şu anda devam eden başka bir işlem var.');
    }

    const workspace = this.themes[gameCode];
    const candidatesDir = resolveConfinedPath(this.candidatesRoot, gameCode);
    await fs.mkdir(candidatesDir, { recursive: true });

    const jobId = `job_cat_${crypto.randomBytes(4).toString('hex')}`;
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    this.scanStopMode = null;

    const resumeCursor = options.resume ? workspace.catalogScan?.cursor : undefined;
    const targetAdapters =
      resumeCursor?.adapters ??
      (options.adapters && options.adapters.length > 0 ? options.adapters : ALL_V5_ADAPTERS);

    const now = new Date().toISOString();
    this.activeJob = {
      jobId,
      type: 'research',
      gameCode,
      status: 'running',
      phase: 'Katalog V5 Kaynak Taraması Başladı',
      detail: `${GAME_THEME_MAP[gameCode].name} için metadata-first tarama yapılıyor...`,
      completedSteps: resumeCursor?.nextAdapterIndex ?? 0,
      totalSteps: targetAdapters.length,
      startedAt: now,
      updatedAt: now,
    };
    this.emit('job', this.activeJob);

    const { existingIds } = await this.getExistingIdsWithFloor(gameCode);
    const existingUrls = new Set<string>();
    const existingSoundIds = new Set<string>();
    for (const c of workspace.candidates) {
      if (c.audioDownloadUrl) existingUrls.add(c.audioDownloadUrl);
      if (c.sourceUrl) existingUrls.add(c.sourceUrl);
      if (c.gameSoundHashId) existingSoundIds.add(c.gameSoundHashId);
    }
    for (const u of workspace.unreachableSources ?? []) {
      if (u.url) existingUrls.add(u.url);
    }

    const targetPage = options.loadMore
      ? Math.max(1, (workspace.catalogScan?.page ?? 1) + 1)
      : Math.max(1, options.page ?? resumeCursor?.page ?? 1);

    const scanState: CatalogScanState = {
      scanId: jobId,
      gameCode,
      status: 'running',
      completedSteps: resumeCursor?.nextAdapterIndex ?? 0,
      totalSteps: targetAdapters.length,
      currentAdapter: targetAdapters[resumeCursor?.nextAdapterIndex ?? 0],
      page: targetPage,
      addedCount: options.resume || options.loadMore ? workspace.catalogScan?.addedCount ?? 0 : 0,
      skippedCachedCount:
        options.resume || options.loadMore ? workspace.catalogScan?.skippedCachedCount ?? 0 : 0,
      linkOnlyCount: options.resume || options.loadMore ? workspace.catalogScan?.linkOnlyCount ?? 0 : 0,
      errorCount: options.resume || options.loadMore ? workspace.catalogScan?.errorCount ?? 0 : 0,
      httpErrorSummary:
        options.resume || options.loadMore ? { ...(workspace.catalogScan?.httpErrorSummary ?? {}) } : {},
      httpErrors:
        options.resume || options.loadMore ? [...(workspace.catalogScan?.httpErrors ?? [])] : [],
      sourceTotalsByAdapter: workspace.catalogScan?.sourceTotalsByAdapter
        ? { ...workspace.catalogScan.sourceTotalsByAdapter }
        : {},
      startedAt:
        (options.resume || options.loadMore) && workspace.catalogScan?.startedAt
          ? workspace.catalogScan.startedAt
          : now,
      updatedAt: now,
      cursor: resumeCursor ?? {
        gameCode,
        adapters: targetAdapters,
        nextAdapterIndex: 0,
        completedAdapters: [],
        page: targetPage,
      },
    };
    workspace.catalogScan = scanState;

    try {
      const scanRes = await runCatalogV5Scan(gameCode, {
        adapters: targetAdapters,
        resumeFromCursor: resumeCursor,
        maxPerAdapter: options.maxPerAdapter ?? 25,
        page: targetPage,
        existingIds,
        existingUrls,
        existingSoundIds,
        candidatesDir,
        signal: abortController.signal,
        onProgress: (prog) => {
          scanState.cursor = prog.cursor;
          scanState.completedSteps = prog.completedSteps;
          scanState.totalSteps = prog.totalSteps;
          scanState.currentAdapter = prog.currentAdapter;
          scanState.updatedAt = new Date().toISOString();
          this.updateJob({
            phase: `Adaptör: ${prog.currentAdapter}`,
            detail: `${prog.completedSteps}/${prog.totalSteps} kaynak tarandı · +${prog.addedCount} yeni aday metadata`,
            completedSteps: prog.completedSteps,
            totalSteps: prog.totalSteps,
          });
          this.emit('scan_progress', { gameCode, ...prog });
        },
      });

      const newlyAdded: CandidateAudio[] = [];
      for (const cand of scanRes.candidates) {
        workspace.candidates.push(cand);
        newlyAdded.push(cand);
      }
      await this.syncHighestUsedCandidateNumber(gameCode);

      if (scanRes.unreachableSources.length > 0) {
        const merged = [...(workspace.unreachableSources ?? [])];
        const knownUrls = new Set(merged.map((u) => u.url));
        for (const u of scanRes.unreachableSources) {
          if (!knownUrls.has(u.url)) {
            knownUrls.add(u.url);
            merged.push(u);
          }
        }
        workspace.unreachableSources = merged.slice(-120);
      }

      const mergedHttpSummary: Record<string, number> = {
        ...(options.resume ? scanState.httpErrorSummary : {}),
      };
      for (const [k, v] of Object.entries(scanRes.httpErrorSummary)) {
        mergedHttpSummary[k] = (mergedHttpSummary[k] ?? 0) + v;
      }

      const paused = abortController.signal.aborted && this.scanStopMode === 'pause';
      const cancelled = abortController.signal.aborted && !paused;
      const finishedAt = new Date().toISOString();

      scanState.status = paused ? 'paused' : cancelled ? 'cancelled' : 'completed';
      scanState.updatedAt = finishedAt;
      scanState.completedSteps = scanRes.cursor.nextAdapterIndex;
      scanState.currentAdapter = undefined;
      scanState.cursor = scanRes.cursor;
      scanState.addedCount += newlyAdded.length;
      scanState.skippedCachedCount += scanRes.adapterStats.reduce((s, a) => s + (a.skippedCachedCount ?? 0), 0);
      scanState.linkOnlyCount += scanRes.unreachableSources.length;
      scanState.errorCount += scanRes.httpErrors.reduce((s, e) => s + e.count, 0);
      scanState.httpErrorSummary = mergedHttpSummary;
      scanState.httpErrors = [...scanState.httpErrors, ...scanRes.httpErrors].slice(-100);
      scanState.sourceTotalsByAdapter = scanRes.sourceTotalsByAdapter;
      workspace.catalogScan = scanState;
      workspace.lastResearchAt = finishedAt;

      this.updateJob({
        status: scanRes.completed ? 'completed' : 'cancelled',
        phase: paused
          ? 'Tarama Duraklatıldı (Devam Edilebilir)'
          : cancelled
          ? 'Tarama İptal Edildi'
          : 'Katalog Taraması Tamamlandı',
        detail: `+${newlyAdded.length} aday metadata eklendi · ${scanRes.unreachableSources.length} elle bağlantı kaydedildi.`,
        completedSteps: scanRes.cursor.nextAdapterIndex,
        totalSteps: targetAdapters.length,
      });

      await this.persist();
      this.emit('state', this.getState());

      const matrix = this.getCoverageMatrix();
      return {
        jobId,
        completed: scanRes.completed,
        addedCount: newlyAdded.length,
        linkOnlyCount: scanRes.unreachableSources.length,
        adapterStats: scanRes.adapterStats,
        sourceTotalsByAdapter: scanRes.sourceTotalsByAdapter,
        httpErrorSummary: mergedHttpSummary,
        httpErrors: scanState.httpErrors,
        scanState,
        matrixSummary: matrix.summaries[gameCode],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Katalog V5 taraması başarısız.';
      scanState.status = 'cancelled';
      scanState.updatedAt = new Date().toISOString();
      workspace.catalogScan = scanState;
      this.updateJob({
        status: 'failed',
        phase: 'Tarama Hatası',
        detail: msg,
        error: msg,
      });
      this.emit('state', this.getState());
      throw err;
    } finally {
      this.activeAbortController = null;
      this.scanStopMode = null;
    }
  }

  pauseCatalogScan(): boolean {
    if (!this.activeJob || this.activeJob.status !== 'running') return false;
    this.scanStopMode = 'pause';
    this.activeAbortController?.abort();
    return true;
  }

  cancelCatalogScan(): boolean {
    if (!this.activeJob || this.activeJob.status !== 'running') return false;
    this.scanStopMode = 'cancel';
    this.activeAbortController?.abort();
    return true;
  }

  async getAutoSuggestPlan(
    gameCode: GameCode,
    options?: { apply?: boolean; scope?: CurationScope; includeOptional?: boolean }
  ): Promise<{
    picks: AutoSuggestPick[];
    needsSliceSuggestions: ReturnType<typeof computeRecommendedSelectionsForTheme>['needsSliceSuggestions'];
    skippedAlreadyFilled: number;
    emptyNoGameOwnEvents: SoundEventId[];
    appliedCount: number;
    skippedReasons: string[];
    finalsCount: number;
  }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const plan = computeRecommendedSelectionsForTheme(
      workspace,
      options?.scope ?? workspace.selectedScope ?? 'PREMIUM',
      Boolean(options?.includeOptional)
    );

    if (!options?.apply) {
      return {
        ...plan,
        appliedCount: 0,
        skippedReasons: [],
        finalsCount: workspace.finals.length,
      };
    }

    let appliedCount = 0;
    const skippedReasons: string[] = [];
    for (const pick of plan.picks) {
      try {
        await this.resolveCandidateAudioFile(gameCode, pick.candidateId, 'full');
        await this.assignCandidateSliceToEvent(gameCode, pick.candidateId, {
          eventId: pick.eventId,
          variantIndex: pick.variantIndex,
          preserveNaturalDecay: true,
        });
        appliedCount++;
      } catch (err) {
        skippedReasons.push(
          `${pick.candidateId} (${pick.eventId}): ${
            err instanceof Error ? err.message : 'Atanamadı'
          }`
        );
      }
    }

    return {
      ...plan,
      appliedCount,
      skippedReasons,
      finalsCount: workspace.finals.length,
    };
  }

  /**
   * Compute automatic silence-split / musical cadence slice suggestions for Soundtrack Slice Selector.
   */
  async getCandidateSilenceSuggestions(
    gameCode: GameCode,
    candidateId: string,
    eventId: SoundEventId = 'start'
  ): Promise<{
    candidateId: string;
    durationSec: number;
    suggestions: SilenceSliceSuggestion[];
    peaks: number[];
  }> {
    const resolved = await this.resolveCandidateAudioFile(gameCode, candidateId, 'full');
    const candidate = resolved.candidate;
    const inputPath = resolved.filePath;

    const outChannels = candidate.dsp.channels >= 2 ? 2 : 1;
    const samples = await decodeToFloat32Pcm(inputPath, TARGET_SAMPLE_RATE, outChannels);
    const suggestions = detectSilenceSliceSuggestions(
      samples,
      TARGET_SAMPLE_RATE,
      outChannels,
      candidate.dsp,
      eventId
    );
    return {
      candidateId: candidate.id,
      durationSec: candidate.dsp.durationSec,
      suggestions,
      peaks: candidate.dsp.waveformPeaks,
    };
  }

  /**
   * Stream a real-time bounded WAV preview slice (in-memory, zero persistence side-effects).
   */
  async renderCandidateSlicePreview(
    gameCode: GameCode,
    candidateId: string,
    startSec: number,
    endSec: number,
    fadeInMs = 8,
    fadeOutMs = 60
  ): Promise<Buffer> {
    const resolved = await this.resolveCandidateAudioFile(gameCode, candidateId, 'full');
    const candidate = resolved.candidate;
    const inputPath = resolved.filePath;

    const total = Math.max(0.1, candidate.dsp.durationSec);
    const safeStart = Math.max(0, Math.min(total - 0.05, Number.isFinite(startSec) ? startSec : 0));
    const safeEnd = Math.max(
      safeStart + 0.05,
      Math.min(total, safeStart + 20, Number.isFinite(endSec) ? endSec : safeStart + 4)
    );

    return renderPreviewSliceWavBuffer(inputPath, {
      startSec: safeStart,
      endSec: safeEnd,
      fadeInMs,
      fadeOutMs,
    });
  }

  /**
   * Assign a candidate (or bounded soundtrack slice from Class C OST) directly to a target event slot,
   * mastering with event-class loudness hierarchy and updating CREDITS/manifest/Pass-2 reel.
   */
  async assignCandidateSliceToEvent(
    gameCode: GameCode,
    candidateId: string,
    params: {
      eventId: SoundEventId;
      variantIndex?: 1 | 2 | 3;
      startSec?: number;
      endSec?: number;
      fadeInMs?: number;
      fadeOutMs?: number;
      preserveNaturalDecay?: boolean;
      pilotKey?:string;
      consent?:Consent;
      skipReels?: boolean;
    }
  ): Promise<{
    asset: FinalSoundAsset;
    finalsCount: number;
    pass2Reel: AuditionReelBatch | null;
  }> {
    const resolved = await this.resolveCandidateAudioFile(gameCode, candidateId, 'full');
    const workspace = this.themes[gameCode];
    const theme = GAME_THEME_MAP[gameCode];
    const candidate = resolved.candidate;
    const inputPath = resolved.filePath;
    if (params.pilotKey && (!candidate.sha256 ||
        computeSha256Hex(await fs.readFile(inputPath)) !== candidate.sha256)) {
      throw new Error('Kaynak dosya değişmiş. Tekrar yükleyip dinle.');
    }

    const eventId = params.eventId;
    const eventSpec = SOUND_EVENT_MAP[eventId];
    const eventClass = eventSpec.importance;
    const balance = computeEffectiveClassBalance(
      eventClass,
      workspace.classGainOffsetsDb?.[eventClass]
    );
    const relativeGainDb = balance.embeddedGainDb;
    const targetPerceptualLufs =
      EVENT_IMPORTANCE_MASTERING[eventClass].targetPerceptualLufs +
      balance.effectiveClassBalanceDb;

    const totalDur = Math.max(0.05, candidate.dsp.durationSec);
    const rawStart = Number.isFinite(params.startSec) ? Math.max(0, Number(params.startSec)) : 0;
    const defaultEnd = Math.min(totalDur, rawStart + eventSpec.maxPreferredSec);
    const rawEnd = Number.isFinite(params.endSec)
      ? Math.min(totalDur, Math.max(rawStart + 0.05, Number(params.endSec)))
      : defaultEnd;

    const resolvedSourceClass = inferSourceAuthenticityClass(
      candidate.originType,
      candidate.sourceClass,
      candidate.sourceName,
      { referenceMatched: Boolean(candidate.isReference) }
    );
    const isSoundtrackSource =
      resolvedSourceClass === 'C' || candidate.originType === 'original_soundtrack';
    const rawSliceDuration = rawEnd - rawStart;

    if (isSoundtrackSource) {
      const maxAllowed = Math.min(15, Math.max(eventSpec.hardMaxSec, eventSpec.maxPreferredSec + 2));
      const allowed = isSoundtrackSliceAllowed({
        sourceClass: 'C',
        originType: 'original_soundtrack',
        isReference: false,
        personalUseOnly: true,
        sliceDurationSec: rawSliceDuration,
        maxAllowedSec: maxAllowed,
      });
      if (!allowed) {
        throw new Error(
          `Soundtrack kesit süresi (${rawSliceDuration.toFixed(
            2
          )} s) ${eventId} olayı için izin verilen azami sınırı (${maxAllowed.toFixed(1)} s) aşıyor.`
        );
      }
    }

    const durationFit = evaluateEventDurationFit(
      eventId,
      rawStart,
      rawEnd,
      totalDur,
      isSoundtrackSource
        ? 'Soundtrack Parça Seçici ile doğal decay korunarak kesit çıkarıldı.'
        : 'Katalog akışından doğrudan olay slotuna atandı.'
    );

    const masteredDir = resolveConfinedPath(this.masteredRoot, gameCode);
    await fs.mkdir(masteredDir, { recursive: true });

    const tempFilename = `_tmp_slice_${candidate.id}_${eventId}_${crypto
      .randomBytes(3)
      .toString('hex')}.wav`;
    const tempPath = this.getMasteredFilePath(gameCode, tempFilename);

    const assetCategory: 'start' | 'end' = eventId === 'end' ? 'end' : 'start';
    const mastered = await masterSegmentToWav(inputPath, tempPath, {
      proposedStartSec: durationFit.clampedStartSec,
      proposedEndSec: durationFit.clampedEndSec,
      category: assetCategory,
      eventId,
      eventClass,
      relativeGainDb,
      targetPerceptualLufs,
      preserveChannels: candidate.dsp.channels,
      preserveWholeClip: Boolean(params.pilotKey),
      fadeInMs: params.fadeInMs,
      fadeOutMs: params.fadeOutMs,
    });

    if (!mastered.verification.passed) {
      await fs.unlink(tempPath).catch(() => {});
      throw new Error(
        `WAV doğrulaması geçemedi: ${mastered.verification.issues.join(', ')}`
      );
    }

    if(params.pilotKey){
      const row=targets.find(t=>t.key===params.pilotKey);
      const duration=mastered.verification.measuredDurationSec;
      const repeated=workspace.finals.some(f=>f.candidateId!==candidateId && f.sha256===mastered.sha256);
      const problem=gameCode!=='witcher3'||!row||row.eventId!==eventId||row.variantIndex!==params.variantIndex
        ? 'Hedef geçersiz.'
        : screen(row,candidate,workspace.finals,workspace.candidates,params.consent)
          || (nearMatch(row,candidate,workspace.finals,workspace.candidates)&&!params.consent?.distinct
            ? 'Benzerlik kontrolü gerekli.' : '');
      if(problem||duration<eventSpec.hardMinSec||duration>eventSpec.hardMaxSec||repeated){
        await fs.unlink(tempPath).catch(()=>{});
        throw new Error(problem || (repeated ? 'Bu ses zaten kullanılıyor.' : 'İşlenen ses hedefin süre sınırları dışında.'));
      }
    }
    const cleanTitle = candidate.sourceTitle.replace(/&#x27;/gi, "'");
    const reliability = resolveCandidateReliability({
      originType: candidate.originType,
      sourceClass: resolvedSourceClass,
      sourceName: candidate.sourceName,
      licenseVerified: candidate.licenseVerified,
      explicitBadge: isSoundtrackSource ? 'soundtrack_slice' : candidate.sourceReliabilityBadge,
      explicitLabel: isSoundtrackSource
        ? 'Soundtrack Kesiti (personalUseOnly)'
        : candidate.sourceReliabilityLabel,
    });

    const personalUseOnly = isSoundtrackSource
      ? true
      : resolvePersonalUseOnly({
          gameCode,
          sourceClass: resolvedSourceClass,
          originType: candidate.originType,
          licenseInfo: candidate.licenseInfo,
          licenseVerified: candidate.licenseVerified,
          explicitPersonalUseOnly: candidate.personalUseOnly,
          promotedForFinal: Boolean(candidate.isReference && candidate.promotedForFinal),
        });

    const existingForTargetEvent = workspace.finals.filter(
      (f) => (f.eventId ?? f.category) === eventId
    );
    const occupiedSlots = new Set(existingForTargetEvent.map((f) => f.slotIndex));
    let firstFreeSlot: number = eventSpec.variantCount;
    for (let s = 1; s <= eventSpec.variantCount; s++) {
      if (!occupiedSlots.has(s as 1 | 2 | 3)) {
        firstFreeSlot = s;
        break;
      }
    }

    const hasExplicitVariant =
      params.variantIndex === 1 || params.variantIndex === 2 || params.variantIndex === 3;
    const desiredSlot = (
      hasExplicitVariant
        ? Math.max(1, Math.min(eventSpec.variantCount, Math.floor(params.variantIndex!)))
        : firstFreeSlot
    ) as 1 | 2 | 3;

    const hasBalanceMeta =
      balance.effectiveClassBalanceDb !== 0 || balance.requestedClassBalanceDb !== 0;
    const newAsset: FinalSoundAsset = {
      id: '',
      candidateId: candidate.id,
      gameCode,
      category: assetCategory,
      eventId,
      eventClass: mastered.eventClass,
      relativeGainDb: mastered.relativeGainDb,
      classBalanceDb: hasBalanceMeta ? balance.effectiveClassBalanceDb : undefined,
      effectiveClassBalanceDb: hasBalanceMeta ? balance.effectiveClassBalanceDb : undefined,
      requestedClassBalanceDb:
        balance.requestedClassBalanceDb !== 0 ? balance.requestedClassBalanceDb : undefined,
      slotIndex: desiredSlot,
      ...(params.pilotKey ? {pilotReview:{key:params.pilotKey,masterSha:mastered.sha256,confirmedAt:new Date().toISOString()}}:{}),
      outputFilename: tempFilename,
      relativeZipPath: '',
      sha256: mastered.sha256,
      sourceName: candidate.sourceName,
      sourceTitle: cleanTitle,
      sourceAuthor: candidate.sourceAuthor,
      sourceUrl: candidate.sourceUrl,
      originType: candidate.originType,
      sourceClass: isSoundtrackSource ? 'C' : resolvedSourceClass,
      licenseInfo: candidate.licenseInfo,
      licenseVerified: candidate.licenseVerified,
      licenseUrl: candidate.licenseUrl,
      attributionRequired: candidate.attributionRequired,
      vocalStatus: candidate.vocalStatus,
      vocalReason: candidate.vocalReason,
      themeSourceRole:
        candidate.themeSourceRole ??
        resolveThemeSourceRole({
          gameCode,
          originType: candidate.originType,
          licenseVerified: candidate.licenseVerified,
          licenseInfo: candidate.licenseInfo,
          sourceName: candidate.sourceName,
          sourceUrl: candidate.sourceUrl,
          sourceTitle: candidate.sourceTitle,
          tags: candidate.matchedKeywords,
        }),
      officialVerified: candidate.officialVerified ?? (isSoundtrackSource ? candidate.officialOstVerified : undefined),
      organicEvidence: candidate.organicEvidence,
      personalUseOnly,
      promotedFromReference: Boolean(candidate.isReference && candidate.promotedForFinal) || undefined,
      isSoundtrackSlice: isSoundtrackSource || undefined,
      assetRole: isSoundtrackSource ? 'soundtrack' : 'sound_effect',
      sourceReliabilityBadge: reliability.badge,
      sourceReliabilityLabel: reliability.label,
      sourceFormat: candidate.sourceFormat,
      isPreview: candidate.isPreview,
      originalFile: candidate.originalFilename,
      trimStartSec: mastered.snappedStartSec,
      trimEndSec: mastered.snappedEndSec,
      appliedFadeInMs: mastered.appliedFadeInMs,
      appliedFadeOutMs: mastered.appliedFadeOutMs,
      snappedToTransient: mastered.snappedToTransient,
      tailCutDetected: Boolean(mastered.tailCutDetected),
      sourceTooShort: mastered.sourceTooShort,
      qualityTag: mastered.qualityTag,
      reviewStatus: mastered.reviewStatus,
      durationDeviationReason: mastered.durationDeviationReason ?? durationFit.deviationReason,
      verification: mastered.verification,
      waveformPeaks: mastered.waveformPeaks,
      neonAnalysis: {
        batchId: `${theme.idPrefix}-CAT`,
        score: isSoundtrackSource ? 90 : 86,
        confidence: 0.9,
        referenceIds: candidate.referenceId ? [candidate.referenceId] : [],
        referenceMatchStatus: candidate.referenceId
          ? 'VERIFIED_REFERENCE_MATCHED'
          : 'UNVERIFIED_IDENTITY',
        tailCutDetected: Boolean(mastered.tailCutDetected),
        aestheticReason: isSoundtrackSource
          ? `Soundtrack Parça Seçici ile ${mastered.snappedStartSec.toFixed(
              2
            )}–${mastered.snappedEndSec.toFixed(
              2
            )} s aralığından çıkarılan OST kesiti (${reliability.label}).`
          : `Katalog akışından ${eventId} olayına atanan aday (${reliability.label}).`,
        alternativeCandidates: [],
        importedAt: new Date().toISOString(),
      },
      masteredAt: new Date().toISOString(),
    };

    if(params.pilotKey){
      return this.savePilotSelection(workspace,newAsset,tempPath,params.pilotKey);
    }
    candidate.sourceTitle = cleanTitle;
    candidate.status = 'selected_pass1';
    candidate.rejectionReason = undefined;

    const orderedEventIds: SoundEventId[] = [
      'start',
      'end',
      ...SOUND_EVENTS.map((e) => e.id).filter((id) => id !== 'start' && id !== 'end'),
    ];

    const mergedPlan: Array<{
      asset: FinalSoundAsset;
      sourcePath: string;
      targetFilename: string;
    }> = [];
    let finalCounter = 0;
    let assignedOutputAsset: FinalSoundAsset | null = null;

    for (const ev of orderedEventIds) {
      const spec = SOUND_EVENT_MAP[ev];
      const existingForEvent = workspace.finals
        .filter((f) => (f.eventId ?? f.category) === ev)
        .sort((a, b) => a.slotIndex - b.slotIndex);

      const slotMap = new Map<number, { asset: FinalSoundAsset; sourcePath: string }>();
      for (const prev of existingForEvent) {
        const prevPath = this.getMasteredFilePath(gameCode, prev.outputFilename);
        const exists = await fs
          .access(prevPath)
          .then(() => true)
          .catch(() => false);
        if (exists) {
          const slotKey = Math.max(1, Math.min(spec.variantCount, prev.slotIndex));
          if (!slotMap.has(slotKey)) {
            slotMap.set(slotKey, { asset: prev, sourcePath: prevPath });
          }
        }
      }

      if (ev === eventId) {
        slotMap.set(desiredSlot, { asset: newAsset, sourcePath: tempPath });
      }

      const orderedSlots = Array.from(slotMap.entries())
        .sort((a, b) => a[0] - b[0])
        .slice(0, spec.variantCount);

      for (const [slotNum, entry] of orderedSlots) {
        const slot = slotNum as 1 | 2 | 3;
        finalCounter++;
        const targetFilename = formatEventFilename(gameCode, ev, slot);
        const finalizedAsset: FinalSoundAsset = {
          ...entry.asset,
          id: `${theme.idPrefix}_F${String(finalCounter).padStart(2, '0')}`,
          eventId: ev,
          slotIndex: slot,
          outputFilename: targetFilename,
          relativeZipPath: formatEventZipRelativePath(gameCode, ev, slot),
        };
        if (entry.sourcePath === tempPath) {
          assignedOutputAsset = finalizedAsset;
        }
        mergedPlan.push({
          sourcePath: entry.sourcePath,
          targetFilename,
          asset: finalizedAsset,
        });
      }
    }

    const stagedFiles: Array<{ stagedPath: string; finalPath: string }> = [];
    for (let i = 0; i < mergedPlan.length; i++) {
      const plan = mergedPlan[i];
      const stagedPath = this.getMasteredFilePath(
        gameCode,
        `_stage_cat_${i}_${crypto.randomBytes(3).toString('hex')}.wav`
      );
      await fs.rename(plan.sourcePath, stagedPath);
      stagedFiles.push({
        stagedPath,
        finalPath: this.getMasteredFilePath(gameCode, plan.targetFilename),
      });
    }
    for (const pair of stagedFiles) {
      await fs.rename(pair.stagedPath, pair.finalPath);
    }

    const finalAssets = mergedPlan.map((p) => p.asset);
    const finalCandidateIds = new Set(finalAssets.map((f) => f.candidateId));
    for (const cand of workspace.candidates) {
      if (cand.status === 'selected_pass1' && !finalCandidateIds.has(cand.id)) {
        cand.status = 'in_reel';
      }
    }
    const activeFilenames = new Set(finalAssets.map((f) => f.outputFilename));
    const existingFiles = await fs.readdir(masteredDir).catch(() => [] as string[]);
    for (const file of existingFiles) {
      if (file.endsWith('.wav') && !activeFilenames.has(file)) {
        await fs.unlink(path.join(masteredDir, file)).catch(() => {});
      }
    }

    workspace.finals = finalAssets;
    workspace.lastMasteredAt = new Date().toISOString();

    if (!params.skipReels) {
      const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
      workspace.pass2Reel = await buildPass2FinalAuditionReel(
        gameCode,
        finalAssets,
        (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
        reelsDir
      ).catch(() => workspace.pass2Reel);
      workspace.stressReel = await buildInteractionStressReel(
        gameCode,
        finalAssets,
        (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
        reelsDir
      ).catch(() => workspace.stressReel);
      const localOnlyCands = workspace.candidates.filter((c) => !c.isMetadataOnly);
      workspace.pass1Reels = await buildPass1AuditionReels(
        gameCode,
        localOnlyCands,
        (cand) => this.getCandidateFilePath(gameCode, cand.storedFilename),
        reelsDir,
        undefined,
        {
          scope: workspace.selectedScope ?? 'PREMIUM',
          referenceReel: workspace.referenceReel ?? null,
        }
      ).catch(() => workspace.pass1Reels);
    }

    await this.persist();
    this.emit('state', this.getState());

    return {
      asset: assignedOutputAsset ?? newAsset,
      finalsCount: finalAssets.length,
      pass2Reel: workspace.pass2Reel,
    };
  }

  // Only the destination master changes. Keep the old source on disk until
  // persistence succeeds so a failed move never discards the prior choice.
  private async savePilotSelection(ws:ThemeWorkspaceState,next:FinalSoundAsset,temp:string,key:string) {
    const target=targets.find(t=>t.key===key)!;
    const previous=ws.finals.find(f=>slotOf(target,f));
    const moved=ws.finals.find(f=>f.candidateId===next.candidateId);
    const name=formatEventFilename('witcher3',next.eventId!,next.slotIndex);
    const destination=this.getMasteredFilePath('witcher3',name);
    const backup=temp+'.bak';
    const asset:FinalSoundAsset={
      ...next,
      outputFilename:name,
      relativeZipPath:formatEventZipRelativePath('witcher3',next.eventId!,next.slotIndex),
    };
    const finals=[...ws.finals.filter(f=>f!==previous&&f!==moved),asset]
      .sort((a,b)=>SOUND_EVENTS.findIndex(e=>e.id===(a.eventId??a.category))-
        SOUND_EVENTS.findIndex(e=>e.id===(b.eventId??b.category))||a.slotIndex-b.slotIndex)
      .map((f,i)=>({...f,id:'W3_F'+String(i+1).padStart(2,'0')}));
    const candidates=ws.candidates.map(c=>{
      if(c.id===asset.candidateId)return {...c,status:'selected_pass1' as const,rejectionReason:undefined};
      if(c.id===previous?.candidateId&&!finals.some(f=>f.candidateId===c.id))
        return {...c,status:'in_reel' as const};
      return c;
    });
    const nextWorkspace={...ws,finals,candidates,lastMasteredAt:asset.masteredAt,pass2Reel:null,stressReel:null};
    let saved=false,installed=false;
    try{
      if(previous){
        await fs.copyFile(destination,backup);
        saved=true;
      }
      await fs.rename(temp,destination);
      installed=true;
      this.themes.witcher3=nextWorkspace;
      await this.persist();
    }catch(e){
      this.themes.witcher3=ws;
      if(installed&&saved) await fs.rename(backup,destination);
      else if(installed) await fs.unlink(destination).catch(()=>{});
      else if(saved)await fs.unlink(backup).catch(()=>{});
      await fs.unlink(temp).catch(()=>{});
      throw e;
    }
    if(saved)await fs.unlink(backup).catch(()=>{});
    for(const old of [previous,moved]){
      if(old&&!finals.some(f=>f.outputFilename===old.outputFilename)){
        await fs.unlink(this.getMasteredFilePath('witcher3',old.outputFilename)).catch(()=>{});
      }
    }
    this.emit('state',this.getState());
    return {asset:finals.find(f=>slotOf(target,f))!,finalsCount:finals.length,pass2Reel:null};
  }

  async setCandidatePreference(
    gameCode: GameCode,
    candidateId: string,
    prefs: { isFavorite?: boolean; isRejected?: boolean }
  ): Promise<{ candidate: CandidateAudio }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const cand = workspace.candidates.find((c) => c.id === candidateId);
    if (!cand) {
      throw new Error(`Aday ses bulunamadı (${candidateId}).`);
    }
    if (typeof prefs.isFavorite === 'boolean') {
      cand.isFavorite = prefs.isFavorite;
      if (prefs.isFavorite) cand.isRejected = false;
    }
    if (typeof prefs.isRejected === 'boolean') {
      cand.isRejected = prefs.isRejected;
      if (prefs.isRejected) {
        cand.isFavorite = false;
      }
    }
    await this.persist();
    this.emit('state', this.getState());
    return { candidate: cand };
  }

  async removeFinalSlot(
    gameCode: GameCode,
    eventId: SoundEventId,
    slotIndex: 1 | 2 | 3
  ): Promise<{ removed: boolean; finalsCount: number }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const target = workspace.finals.find(
      (f) => (f.eventId ?? f.category) === eventId && f.slotIndex === slotIndex
    );
    if (!target) {
      return { removed: false, finalsCount: workspace.finals.length };
    }
    workspace.finals = workspace.finals.filter(
      (f) => !((f.eventId ?? f.category) === eventId && f.slotIndex === slotIndex)
    );
    const wavPath = this.getMasteredFilePath(gameCode, target.outputFilename);
    await fs.unlink(wavPath).catch(() => {});

    const usedCandIds = new Set(workspace.finals.map((f) => f.candidateId));
    for (const c of workspace.candidates) {
      if (c.status === 'selected_pass1' && !usedCandIds.has(c.id)) {
        c.status = 'collected';
      }
    }

    const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
    workspace.pass2Reel =
      workspace.finals.length > 0
        ? await buildPass2FinalAuditionReel(
            gameCode,
            workspace.finals,
            (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
            reelsDir
          ).catch(() => null)
        : null;
    workspace.stressReel =
      workspace.finals.length > 0
        ? await buildInteractionStressReel(
            gameCode,
            workspace.finals,
            (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
            reelsDir
          ).catch(() => null)
        : null;

    await this.persist();
    this.emit('state', this.getState());
    return { removed: true, finalsCount: workspace.finals.length };
  }

  async rehydrateThemeFromClient(
    gameCode: GameCode,
    themeSnapshot: ThemeWorkspaceState,
    files: Array<{ scope: 'candidate' | 'mastered'; filename: string; base64: string }>
  ): Promise<{ quarantinedFiles: string[] }> {
    await this.init();
    const existing = this.themes[gameCode];
    if (existing.candidates.length > 0 || existing.finals.length > 0) {
      return { quarantinedFiles: [] };
    }

    const prevFloor = await this.syncHighestUsedCandidateNumber(gameCode);
    const timestampTag = new Date().toISOString().replace(/[:.]/g, '-');

    const registeredCandFiles = new Set(
      (themeSnapshot.candidates ?? []).map((c) => path.basename(c.storedFilename))
    );
    const registeredFinalFiles = new Set(
      (themeSnapshot.finals ?? []).map((f) => path.basename(f.outputFilename))
    );

    // Move any pre-existing unregistered files on disk to _quarantine (NEVER delete!)
    const quarantinedFiles = [
      ...(await this.quarantineUnregisteredFiles(
        gameCode,
        'candidates',
        resolveConfinedPath(this.candidatesRoot, gameCode),
        registeredCandFiles,
        timestampTag
      )),
      ...(await this.quarantineUnregisteredFiles(
        gameCode,
        'mastered',
        resolveConfinedPath(this.masteredRoot, gameCode),
        registeredFinalFiles,
        timestampTag
      )),
    ];

    for (const f of files) {
      if (
        !f ||
        typeof f !== 'object' ||
        (f.scope !== 'candidate' && f.scope !== 'mastered') ||
        typeof f.filename !== 'string' ||
        !f.filename.trim() ||
        typeof f.base64 !== 'string'
      ) {
        continue;
      }
      const buf = Buffer.from(f.base64, 'base64');
      if (!detectAudioMagicBytes(buf).valid) continue;
      const baseName = path.basename(f.filename);
      const isRegistered =
        f.scope === 'candidate'
          ? registeredCandFiles.has(baseName)
          : registeredFinalFiles.has(baseName);
      if (!isRegistered) {
        const folderKind = f.scope === 'candidate' ? 'candidates' : 'mastered';
        const qDest = resolveConfinedPath(
          path.join(this.quarantineRoot, gameCode, timestampTag, folderKind),
          baseName
        );
        await fs.mkdir(path.dirname(qDest), { recursive: true });
        await fs.writeFile(qDest, buf);
        quarantinedFiles.push(path.relative(this.workspaceRoot, qDest).replace(/\\/g, '/'));
        continue;
      }
      const target =
        f.scope === 'candidate'
          ? this.getCandidateFilePath(gameCode, baseName)
          : this.getMasteredFilePath(gameCode, baseName);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, buf);
    }

    const savedFloor =
      typeof themeSnapshot.highestUsedCandidateNumber === 'number' &&
      Number.isFinite(themeSnapshot.highestUsedCandidateNumber)
        ? Math.floor(themeSnapshot.highestUsedCandidateNumber)
        : 0;
    const snapCandMax = extractMaxCandidateNumber(
      gameCode,
      (themeSnapshot.candidates ?? []).map((c) => c.id)
    );

    this.themes[gameCode] = {
      ...createEmptyThemeState(gameCode),
      ...themeSnapshot,
      gameCode,
      highestUsedCandidateNumber: Math.max(prevFloor, savedFloor, snapCandMax),
      pass1Reels: [],
      pass2Reel: null,
      referenceReel: null,
      stressReel: null,
    };

    if (this.themes[gameCode].candidates.length > 0) {
      await this.rebuildPass1Reels(gameCode).catch(() => {});
    }
    if (this.themes[gameCode].finals.length > 0) {
      const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
      this.themes[gameCode].pass2Reel = await buildPass2FinalAuditionReel(
        gameCode,
        this.themes[gameCode].finals,
        (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
        reelsDir
      ).catch(() => null);
    }

    await this.syncHighestUsedCandidateNumber(gameCode);
    await this.persist();
    this.emit('state', this.getState());
    return { quarantinedFiles };
  }

  async clearThemeWorkspace(gameCode: GameCode): Promise<void> {
    await this.init();
    if (this.activeJob?.status === 'running' && this.activeJob.gameCode === gameCode) {
      this.cancelActiveJob(this.activeJob.jobId);
    }

    // Preserve monotonic highestUsedCandidateNumber so cleared IDs are never re-issued
    const preservedHighest = await this.syncHighestUsedCandidateNumber(gameCode);

    await fs
      .rm(resolveConfinedPath(this.candidatesRoot, gameCode), { recursive: true, force: true })
      .catch(() => {});
    await fs
      .rm(resolveConfinedPath(this.reelsRoot, gameCode), { recursive: true, force: true })
      .catch(() => {});
    await fs
      .rm(resolveConfinedPath(this.masteredRoot, gameCode), { recursive: true, force: true })
      .catch(() => {});

    this.themes[gameCode] = {
      ...createEmptyThemeState(gameCode),
      highestUsedCandidateNumber: preservedHighest,
    };
    await this.persist();
    this.emit('state', this.getState());
  }

  /**
   * Persists ±3 dB per-event-class relative loudness offsets on a theme
   * and optionally re-masters all current finals so embeddedGainDb reflects them cleanly.
   */
  async setClassGainOffsetsAndApply(
    gameCode: GameCode,
    offsets: Partial<Record<EventImportanceClass, number>>,
    applyToMastered = false
  ): Promise<{
    classGainOffsetsDb: Partial<Record<EventImportanceClass, number>>;
    remasteredCount: number;
  }> {
    await this.init();
    const workspace = this.themes[gameCode];
    const nextOffsets: Partial<Record<EventImportanceClass, number>> = {
      ...(workspace.classGainOffsetsDb ?? {}),
    };
    for (const cls of ['micro', 'interaction', 'functional', 'signature'] as EventImportanceClass[]) {
      const raw = offsets[cls];
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        nextOffsets[cls] = Math.round(clamp(raw, -3, 3) * 10) / 10;
      }
    }
    workspace.classGainOffsetsDb = nextOffsets;
    await this.persist();
    this.emit('state', this.getState());

    let remasteredCount = 0;
    if (applyToMastered && workspace.finals.length > 0) {
      const res = await this.remasterThemeWithNaturalDecayRules(gameCode);
      remasteredCount = res.remasteredCount;
    }

    return {
      classGainOffsetsDb: workspace.classGainOffsetsDb,
      remasteredCount,
    };
  }

  exportPortableChoices(gameCode?: GameCode): PortableChoicesExport {
    const targetThemes = gameCode ? [GAME_THEME_MAP[gameCode]] : GAME_THEMES;
    const themes: Partial<Record<GameCode, PortableThemeChoices>> = {};

    for (const t of targetThemes) {
      const ws = this.themes[t.code];
      const candById = new Map(ws.candidates.map((c) => [c.id, c]));
      themes[t.code] = {
        selectedScope: ws.selectedScope,
        classGainOffsetsDb: ws.classGainOffsetsDb,
        favoriteUrls: ws.candidates
          .filter((c) => c.isFavorite && c.sourceUrl)
          .map((c) => c.sourceUrl),
        rejectedUrls: ws.candidates
          .filter((c) => c.isRejected && c.sourceUrl)
          .map((c) => c.sourceUrl),
        slotSelections: ws.finals.map((f) => {
          const cand = candById.get(f.candidateId);
          return {
            eventId: (f.eventId ?? f.category) as SoundEventId,
            slotIndex: f.slotIndex,
            sourceUrl: cand?.sourceUrl || f.sourceUrl,
            candidateId: f.candidateId,
            candidateTitle: cand?.sourceTitle || f.sourceTitle,
            sourceName: cand?.sourceName || f.sourceName,
            trimStartSec: f.trimStartSec,
            trimEndSec: f.trimEndSec,
            appliedFadeInMs: f.appliedFadeInMs,
            appliedFadeOutMs: f.appliedFadeOutMs,
            preserveNaturalDecay: true,
          };
        }),
      };
    }

    return {
      schemaVersion: '1.0.0',
      exportedAt: new Date().toISOString(),
      themes,
    };
  }

  async reapplyPortableChoices(
    gameCode: GameCode,
    choices: PortableThemeChoices
  ): Promise<{
    matchedFavorites: number;
    matchedRejects: number;
    appliedSlots: number;
    skippedSlots: Array<{ eventId: SoundEventId; slotIndex: number; reason: string }>;
  }> {
    await this.init();
    const workspace = this.themes[gameCode];

    const normalizeUrl = (u: string): string =>
      u.trim().replace(/\/+$/, '').toLowerCase();

    const favSet = new Set((choices.favoriteUrls ?? []).map(normalizeUrl));
    const rejSet = new Set((choices.rejectedUrls ?? []).map(normalizeUrl));
    let matchedFavorites = 0;
    let matchedRejects = 0;

    if (choices.selectedScope) {
      workspace.selectedScope = choices.selectedScope;
    }
    if (choices.classGainOffsetsDb) {
      await this.setClassGainOffsetsAndApply(gameCode, choices.classGainOffsetsDb, false);
    }

    const candByNormalizedUrl = new Map<string, CandidateAudio>();
    const candByTitleAndSource = new Map<string, CandidateAudio>();
    const candById = new Map<string, CandidateAudio>();
    for (const c of workspace.candidates) {
      candById.set(c.id, c);
      if (c.sourceUrl) {
        const nu = normalizeUrl(c.sourceUrl);
        candByNormalizedUrl.set(nu, c);
        if (favSet.has(nu)) {
          c.isFavorite = true;
          c.isRejected = false;
          matchedFavorites++;
        } else if (rejSet.has(nu)) {
          c.isRejected = true;
          c.isFavorite = false;
          matchedRejects++;
        }
      }
      candByTitleAndSource.set(
        `${c.sourceTitle.trim().toLowerCase()}||${c.sourceName.trim().toLowerCase()}`,
        c
      );
    }

    await this.persist();
    this.emit('state', this.getState());

    let appliedSlots = 0;
    const skippedSlots: Array<{ eventId: SoundEventId; slotIndex: number; reason: string }> = [];

    for (const sel of choices.slotSelections ?? []) {
      const matchedCand =
        (sel.sourceUrl ? candByNormalizedUrl.get(normalizeUrl(sel.sourceUrl)) : undefined) ??
        (sel.candidateId ? candById.get(sel.candidateId) : undefined) ??
        candByTitleAndSource.get(
          `${(sel.candidateTitle || '').trim().toLowerCase()}||${(
            sel.sourceName || ''
          )
            .trim()
            .toLowerCase()}`
        );

      if (!matchedCand) {
        skippedSlots.push({
          eventId: sel.eventId,
          slotIndex: sel.slotIndex,
          reason: `Eşleşen aday bulunamadı (${sel.candidateTitle || sel.sourceUrl}).`,
        });
        continue;
      }

      try {
        await this.resolveCandidateAudioFile(gameCode, matchedCand.id, 'full');
        await this.assignCandidateSliceToEvent(gameCode, matchedCand.id, {
          eventId: sel.eventId,
          variantIndex: sel.slotIndex,
          startSec: sel.trimStartSec,
          endSec: sel.trimEndSec,
          fadeInMs: sel.appliedFadeInMs,
          fadeOutMs: sel.appliedFadeOutMs,
          preserveNaturalDecay: sel.preserveNaturalDecay ?? true,
        });
        appliedSlots++;
      } catch (err) {
        skippedSlots.push({
          eventId: sel.eventId,
          slotIndex: sel.slotIndex,
          reason: err instanceof Error ? err.message : 'Ses getirilemedi veya atanamadı.',
        });
      }
    }

    return {
      matchedFavorites,
      matchedRejects,
      appliedSlots,
      skippedSlots,
    };
  }

  /**
   * Toggle "Sadece oyun sesi" filter mode per theme (defaults: Cyberpunk/RDR2=true, Paper=false).
   */
  async setThemeGameOnlyMode(gameCode: GameCode, gameOnlyMode: boolean) {
    const workspace = this.themes[gameCode];
    workspace.gameOnlyMode = gameOnlyMode;
    await this.persist();
    this.emit('state', this.getState());
    return { gameCode, gameOnlyMode };
  }

  /**
   * Lock or unlock an assigned final slot so Auto-Curator never overwrites it.
   */
  async toggleFinalSlotLock(
    gameCode: GameCode,
    eventId: SoundEventId,
    slotIndex: 1 | 2 | 3,
    isLocked: boolean
  ) {
    const workspace = this.themes[gameCode];
    const target = workspace.finals.find(
      (f) => (f.eventId ?? f.category) === eventId && f.slotIndex === slotIndex
    );
    if (!target) {
      throw new Error(`${eventId} slot 0${slotIndex} henüz atanmamış.`);
    }
    target.isLocked = isLocked;
    await this.persist();
    this.emit('state', this.getState());
    return { asset: target };
  }

  /**
   * Helper: compute clean transient-anchored bounds for Auto-Curator assignments.
   */
  private async computeAutoTrimBounds(
    gameCode: GameCode,
    candidate: CandidateAudio,
    eventId: SoundEventId
  ): Promise<{ startSec: number; endSec: number; fadeInMs: number; fadeOutMs: number }> {
    const spec = SOUND_EVENT_MAP[eventId];
    const dur = Math.max(0.05, candidate.dsp?.durationSec ?? candidate.estimatedDurationSec ?? 0);
    const isShort = dur > 0 && dur <= 15;
    if (
      (eventId === 'start' || eventId === 'end' || eventId === 'theme_switch') &&
      isShort
    ) {
      return {
        startSec: 0,
        endSec: dur,
        fadeInMs: 12,
        fadeOutMs: 30,
      };
    }

    // Long OST (>15s): pick an energy window with natural lead-in
    if (dur > 15 && spec.importance === 'signature') {
      try {
        const resolved = await this.resolveCandidateAudioFile(gameCode, candidate.id, 'full');
        const sr = candidate.dsp.sampleRateHz || 48000;
        const ch = candidate.dsp.channels >= 2 ? 2 : 1;
        const samples = await decodeToFloat32Pcm(resolved.filePath, sr, ch);
        const totalFrames = Math.floor(samples.length / ch);
        const totalSec = totalFrames / sr;
        const targetDur = Math.min(spec.maxPreferredSec, Math.max(spec.minPreferredSec, 3.0));
        if (eventId === 'end') {
          // Tail phrase ending cleanly
          const endSec = Math.max(targetDur, totalSec - 1.0);
          const startSec = Math.max(0, endSec - targetDur);
          return {
            startSec: Math.round(startSec * 100) / 100,
            endSec: Math.round(endSec * 100) / 100,
            fadeInMs: 25,
            fadeOutMs: 160,
          };
        }
        // Start / theme_switch: find onset after intro silence
        const startSec = Math.max(0, Math.min(totalSec - targetDur, candidate.dsp.activeStartSec ?? 0.5));
        return {
          startSec: Math.round(startSec * 100) / 100,
          endSec: Math.round(Math.min(totalSec, startSec + targetDur) * 100) / 100,
          fadeInMs: 20,
          fadeOutMs: 180,
        };
      } catch {
        // Fallback to bounded head window
        return { startSec: 0, endSec: Math.min(dur, spec.maxPreferredSec), fadeInMs: 20, fadeOutMs: 180 };
      }
    }

    // Micro/interaction/functional: snap cleanly around first loud onset when longer than preferred max
    if (dur > spec.maxPreferredSec * 1.15) {
      const startSec = Math.max(0, (candidate.dsp.activeStartSec ?? 0) - 0.015);
      const endSec = Math.min(dur, startSec + spec.maxPreferredSec);
      return {
        startSec: Math.round(startSec * 1000) / 1000,
        endSec: Math.round(Math.max(startSec + 0.08, endSec) * 1000) / 1000,
        fadeInMs: spec.importance === 'micro' ? 5 : 15,
        fadeOutMs: spec.importance === 'micro' ? 25 : 80,
      };
    }

    return {
      startSec: 0,
      endSec: dur,
      fadeInMs: spec.importance === 'micro' ? 5 : 12,
      fadeOutMs: spec.importance === 'micro' ? 20 : 60,
    };
  }

  /**
   * Auto-curates a theme across all 35 core events (39 slots) using local DSP + rules (zero API).
   * Preserves locked slots always; preserves existing user slots when mode === 'fill_empty'.
   */
  async completeEffects(gameCode:GameCode,scope:CurationScope) {
    if (gameCode === 'witcher3') throw new Error('Witcher 3 pilotunda otomatik sentez kapalı.');
    await this.init();
    if(!Object.hasOwn(GAME_THEME_MAP,gameCode))throw Error('Geçersiz tema');
    const ws=this.themes[gameCode];
    const original=ws.finals;
    const revision=JSON.stringify(original);
    const staged:{tmp:string;dest:string;asset:FinalSoundAsset}[]=[];
    const dir=resolveConfinedPath(this.masteredRoot,gameCode);
    await fs.mkdir(dir,{recursive:true});
    const staging=await fs.mkdtemp(path.join(dir,'.effects-'));
    try{
      for(const spec of getScopeEvents(scope,true)){
        for(let index=1;index<=spec.variantCount;index++){
          if(original.some(f=>(f.eventId??f.category)===spec.id&&f.slotIndex===index))continue;
          const tmp=path.join(staging,spec.id+'-'+index+'.wav');
          const asset=await renderEffect(gameCode,spec,index as 1|2|3,tmp,ws.classGainOffsetsDb?.[spec.importance]);
          staged.push({tmp,dest:this.getMasteredFilePath(gameCode,asset.outputFilename),asset});
        }
      }
      if(this.themes[gameCode]!==ws||JSON.stringify(ws.finals)!==revision)throw Error('Seçimler değişti, yeniden dene.');
      for(const file of staged)await fs.rename(file.tmp,file.dest);
      ws.finals=[...original,...staged.map(file=>file.asset)];
      ws.selectedScope=scope;
      ws.autoCuratorReport=undefined;
      if(staged.length)ws.pass2Reel=null;
      await this.persist();
      this.emit('state',this.getState());
      return {generated:staged.length,total:ws.finals.length};
    }finally{await fs.rm(staging,{force:true,recursive:true});}
  }

  async autoCurateTheme(
    gameCode: GameCode,
    options: {
      scope?:CurationScope;
      mode?: 'fill_empty' | 'rebuild_all';
      gameOnlyMode?: boolean;
      skipReels?: boolean;
    } = {}
  ) {
    const workspace = this.themes[gameCode];
    if(gameCode==='witcher3')throw Error('Witcher 3 pilotunda kayıtları dinleyerek seçin.');
    const mode = options.mode ?? 'fill_empty';
    const gameOnlyMode =
      typeof options.gameOnlyMode === 'boolean'
        ? options.gameOnlyMode
        : workspace.gameOnlyMode ?? getDefaultGameOnlyMode(gameCode);
    workspace.gameOnlyMode = gameOnlyMode;

    // Ensure local candidates have spectral metrics computed once (cached in state)
    for (const cand of workspace.candidates) {
      if (cand.status === 'error' || cand.isMetadataOnly) continue;
      if (typeof cand.dsp?.spectralCentroidHz === 'number' && typeof cand.dsp?.highBandRatio === 'number') {
        continue;
      }
      try {
        const resolved = await this.resolveCandidateAudioFile(gameCode, cand.id, 'full');
        const sr = cand.dsp.sampleRateHz || 48000;
        const ch = cand.dsp.channels >= 2 ? 2 : 1;
        const pcm = await decodeToFloat32Pcm(resolved.filePath, sr, ch);
        const analysis = analyzePcmSignal(pcm, sr, ch);
        cand.dsp = {
          ...cand.dsp,
          ...analysis,
          sampleRateHz: sr,
          channels: ch,
          durationSec: Math.max(cand.dsp.durationSec || 0, analysis.durationSec),
        };
      } catch {
        // Keep existing DSP fields if file unavailable
      }
    }

    const plan = planThemeAutoCuration({
      gameCode,
      allowedEvents:options.scope?new Set(getScopeEvents(options.scope,true).map(e=>e.id)):undefined,
      candidates: workspace.candidates.filter(c=>c.gameCode===gameCode&&!c.isMetadataOnly),
      existingFinals: workspace.finals,
      mode,
      gameOnlyMode,
    });

    // Retain each previous WAV until its replacement passes mastering.
    const failures:string[]=[];
    const candById = new Map(workspace.candidates.map((c) => [c.id, c]));
    let appliedCount = 0;

    for (const slot of plan.planned) {
      const cand = candById.get(slot.candidateId);
      if (!cand) continue;
      try {
        const bounds = await this.computeAutoTrimBounds(gameCode, cand, slot.eventId);
        const res = await this.assignCandidateSliceToEvent(gameCode, cand.id, {
          eventId: slot.eventId,
          variantIndex: slot.slotIndex,
          startSec: bounds.startSec,
          endSec: bounds.endSec,
          fadeInMs: bounds.fadeInMs,
          fadeOutMs: bounds.fadeOutMs,
          preserveNaturalDecay: true,
          skipReels: true,
        });
        const target = workspace.finals.find(
          (f) =>
            (f.eventId ?? f.category) === slot.eventId && f.slotIndex === slot.slotIndex
        );
        if (target) {
          target.autoCurated = true;
          target.isLocked = false;
          target.selectionRationale = slot.evaluation.rationale;
          target.scoreBreakdown = slot.evaluation.breakdown;
          target.familyStatus = slot.evaluation.familyStatus;
          target.objectFamily = slot.evaluation.objectFamily;
          target.isStockFallback = slot.evaluation.isStockFallback || undefined;
          target.stockFallbackNote = slot.evaluation.stockFallbackNote;
        } else {
          res.asset.autoCurated = true;
        }
        appliedCount++;
      } catch (err) {
        failures.push(slot.eventId+' '+slot.slotIndex+' · '+(err instanceof Error?err.message:String(err)));
      }
    }

    // Recompute accurate final counts directly from persisted workspace.finals
    const assignedEvents = new Set<SoundEventId>();
    let gameAudioCount = 0;
    let stockCount = 0;
    let outOfFamilyCount = 0;
    let outOfWindowCount = 0;
    const microObjects = new Set<string>();
    for (const f of workspace.finals) {
      const ev = (f.eventId ?? f.category) as SoundEventId;
      assignedEvents.add(ev);
      if (f.originType === 'original_game' || f.originType === 'original_soundtrack' || f.originType === 'user_upload' || f.sourceClass === 'A' || f.sourceClass === 'B' || f.sourceClass === 'C') {
        gameAudioCount++;
      } else {
        stockCount++;
      }
      if (f.familyStatus === 'out_of_family') outOfFamilyCount++;
      if (evaluateDurationWindowStatus(f.verification.measuredDurationSec, ev).tier === 'outside') {
        outOfWindowCount++;
      }
      const imp = SOUND_EVENT_MAP[ev].importance;
      if ((imp === 'micro' || imp === 'interaction') && f.objectFamily) {
        microObjects.add(f.objectFamily);
      }
    }

    const updatedReport = {
      ...plan.report,
      autoFilledCount: appliedCount,
      gameAudioCount,
      stockCount,
      outOfFamilyCount,
      outOfWindowCount,
      microDistinctObjects: Array.from(microObjects),
      microDistinctObjectCount: microObjects.size,
      missingEventIds: SOUND_EVENTS.filter((e) => !e.optional && (!assignedEvents.has(e.id)||workspace.finals.filter(f=>(f.eventId??f.category)===e.id).length<e.variantCount)).map((e) => e.id),
    };
    workspace.autoCuratorReport = updatedReport;

    if (!options.skipReels) {
      const reelsDir = resolveConfinedPath(this.reelsRoot, gameCode);
      workspace.pass2Reel = await buildPass2FinalAuditionReel(
        gameCode,
        workspace.finals,
        (asset) => this.getMasteredFilePath(gameCode, asset.outputFilename),
        reelsDir
      ).catch(() => workspace.pass2Reel);
    }

    await this.persist();
    this.emit('state', this.getState());
    return { report: updatedReport, finalsCount: workspace.finals.length, failures };
  }

  /**
   * Single-click reroll for one event slot: skips the currently assigned candidate (and prior skipped ones),
   * picks the next best valid candidate honoring uniqueness, locks, hard exclusions, and gameOnlyMode.
   */
  async rerollEventSlot(
    gameCode: GameCode,
    eventId: SoundEventId,
    slotIndex: 1 | 2 | 3 = 1
  ) {
    const workspace = this.themes[gameCode];
    if(gameCode==='witcher3')throw Error('Yeni adayı üstteki Witcher 3 panelinden seçin.');
    const current = workspace.finals.find(
      (f) => (f.eventId ?? f.category) === eventId && f.slotIndex === slotIndex
    );
    if (current?.isLocked) {
      throw new Error('Bu slot kilitli (🔒). Yeniden seçmek için önce kilidi açın.');
    }

    const gameOnlyMode = workspace.gameOnlyMode ?? getDefaultGameOnlyMode(gameCode);
    const usedIds = new Set(workspace.finals.map((f) => f.candidateId));
    workspace.excludedCandidatesByEvent = workspace.excludedCandidatesByEvent ?? {};
    const prevSkipped = new Set(workspace.excludedCandidatesByEvent[eventId] ?? []);
    if (current) prevSkipped.add(current.candidateId);

    const ranked = rankCandidatesForAutoCurator(workspace.candidates, eventId, {
      gameOnlyMode,
      excludeCandidateIds: new Set([...usedIds, ...prevSkipped]),
    });
    const next = ranked.find((r) => !r.excluded);
    if(!next && current?.neonAnalysis.batchId==='local-fx'){
      const spec=SOUND_EVENT_MAP[eventId];
      const dest=this.getMasteredFilePath(gameCode,current.outputFilename);
      const tmp=dest+'.'+crypto.randomUUID()+'.tmp';
      try {
        const replacement=await renderEffect(gameCode,spec,slotIndex,tmp,workspace.classGainOffsetsDb?.[spec.importance],(current.fxVariation??0)+1);
        if(current.isLocked||!workspace.finals.includes(current))throw Error('Seçim değişti.');
        await fs.rename(tmp,dest);
        workspace.finals=workspace.finals.map(f=>f===current?replacement:f);
        workspace.pass2Reel=null;
        await this.persist();
        this.emit('state',this.getState());
        return {asset:replacement,evaluation:null};
      } finally {await fs.rm(tmp,{force:true});}
    }
    if (!next) {
      throw new Error(`${eventId} için başka uygun benzersiz aday kalmadı.`);
    }

    const cand = workspace.candidates.find((c) => c.id === next.candidateId)!;
    const bounds = await this.computeAutoTrimBounds(gameCode, cand, eventId);
    const res = await this.assignCandidateSliceToEvent(gameCode, cand.id, {
      eventId,
      variantIndex: slotIndex,
      startSec: bounds.startSec,
      endSec: bounds.endSec,
      fadeInMs: bounds.fadeInMs,
      fadeOutMs: bounds.fadeOutMs,
      preserveNaturalDecay: true,
      skipReels: true,
    });

    const target = workspace.finals.find(
      (f) => (f.eventId ?? f.category) === eventId && f.slotIndex === slotIndex
    );
    if (target) {
      target.autoCurated = true;
      target.selectionRationale = next.rationale;
      target.scoreBreakdown = next.breakdown;
      target.familyStatus = next.familyStatus;
      target.objectFamily = next.objectFamily;
      target.isStockFallback = next.isStockFallback || undefined;
      target.stockFallbackNote = next.stockFallbackNote;
    }

    workspace.excludedCandidatesByEvent[eventId] = Array.from(prevSkipped);
    await this.persist();
    this.emit('state', this.getState());
    return { asset: target ?? res.asset, evaluation: next };
  }
}

export const pipelineStore = new PipelineStore();
