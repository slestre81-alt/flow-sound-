export type GameCode =
  | 'cyberpunk'
  | 'gta6'
  | 'rdr2'
  | 'witcher3'
  | 'eldenring'
  | 'ds2'
  | 'paper';

export type SoundCategory = 'start' | 'end';

export type ManifestCategory =
  | 'start'
  | 'end'
  | 'micro'
  | 'interaction'
  | 'functional'
  | 'signature'
  | 'extended';

export type SoundEventGroup = 'micro_ui' | 'focus_cognitive' | 'system_atmospheric' | 'extended';

export type EventImportanceClass = 'micro' | 'interaction' | 'functional' | 'signature';

export type CurationScope = 'ESSENTIAL' | 'PREMIUM' | 'COMPLETE';

export type FlowPlaybackProfile = 'CALM' | 'PREMIUM' | 'IMMERSIVE';

export type SoundEventId =
  // Group A — Micro UI (13)
  | 'ui_click'
  | 'ui_select'
  | 'ui_hover'
  | 'ui_open'
  | 'ui_close'
  | 'ui_tab'
  | 'ui_toggle_on'
  | 'ui_toggle_off'
  | 'ui_slider'
  | 'ui_dropdown'
  | 'ui_check'
  | 'ui_save'
  | 'ui_reset'
  // Group B — Focus & Cognitive (12)
  | 'start'
  | 'end'
  | 'pause'
  | 'resume'
  | 'cancel'
  | 'break_start'
  | 'break_end'
  | 'breath_start'
  | 'hyperfocus_alert'
  | 'mindpark_add'
  | 'return_focus'
  | 'stuck_mode'
  // Group C — System & Atmospheric (10)
  | 'theme_switch'
  | 'app_welcome'
  | 'deepfocus_enter'
  | 'deepfocus_exit'
  | 'fullscreen'
  | 'media_import'
  | 'backup_success'
  | 'error'
  | 'notification'
  | 'library_open'
  // Group D — Extended / Optional (9, COMPLETE scope, non-blocking for Core 35)
  | 'last_10s_warning'
  | 'long_break'
  | 'cycle_complete'
  | 'task_add'
  | 'task_complete'
  | 'task_delete'
  | 'achievement'
  | 'level_up'
  | 'streak';

export interface SoundEventSpec {
  id: SoundEventId;
  group: SoundEventGroup;
  labelTr: string;
  descriptionTr: string;
  importance: EventImportanceClass;
  variantCount: 1 | 3;
  minPreferredSec: number;
  maxPreferredSec: number;
  idealSec: number;
  hardMinSec: number;
  hardMaxSec: number;
  cooldownMs: number;
  polyphonyPolicy: 'replace_same' | 'duck_lower' | 'exclusive' | 'throttle';
  defaultDisabledInFlow?: boolean;
  optional?: boolean;
  fallbackAliasOf?: SoundEventId;
  inScopes: readonly CurationScope[];
}

export type SourcePreference = 'original' | 'licensed' | 'both';

export type SourceOriginType =
  | 'original_game'
  | 'original_soundtrack'
  | 'licensed_alternative'
  | 'user_upload'
  | 'uncertain_rights';

/**
 * Six-class authenticity provenance taxonomy (strictly separated from commercial license rights).
 * A: VERIFIED ORIGINAL GAME ASSET
 * B: VERIFIED ORIGINAL GAME RECORDING
 * C: ORIGINAL SOUNDTRACK EXCERPT
 * D: REFERENCE-MATCHED ALTERNATIVE
 * E: GENERIC ATMOSPHERIC SOUND (never auto-selected into finals)
 * F: UNVERIFIED / UNKNOWN
 */
export type SourceAuthenticityClass = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export type SourceAccessType =
  | 'DIRECT_AUDIO'
  | 'PUBLIC_DATA_ENDPOINT'
  | 'DOWNLOADABLE_ARCHIVE'
  | 'AUDIO_PREVIEW'
  | 'EVENT_DATABASE'
  | 'LOCAL_GAME_FILE_TOOL'
  | 'REFERENCE_ONLY'
  | 'LOGIN_REQUIRED'
  | 'ACCESS_RESTRICTED'
  | 'UNAVAILABLE';

export interface SourceRegistryEntry {
  sourceId: string;
  themeId: GameCode | 'format_tools';
  name: string;
  url: string;
  sourceType: string;
  accessType: SourceAccessType;
  priority: number;
  verifiedAt: string;
  gameVersion?: string;
  availableEventCategories: string[];
  downloadable: boolean;
  requiresAccount: boolean;
  requiresApiKey: boolean;
  licenseStatus: string;
  attributionRequirements: string;
  referenceOnly: boolean;
  acquisitionStatus:
    | 'verified_live'
    | 'verified_metadata_only'
    | 'restricted_logged'
    | 'unavailable'
    | 'error';
  verifiedAudioCount: number;
  failedDownloadCount: number;
  failureReason?: string;
  alternativeSources?: string[];
  notes?: string;
}

export type CandidateReliabilityBadge =
  | 'verified_original'
  | 'soundtrack_slice'
  | 'other_game_in_series'
  | 'soundboard_unverified'
  | 'fandom_manual_link'
  | 'licensed_stock'
  | 'unverified';

export type CandidateCatalogSection =
  | 'game_own'
  | 'franchise_other_game'
  | 'community_soundboard'
  | 'similar_stock';

export interface SilenceSliceSuggestion {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  peakDbfs: number;
  hasNaturalDecay: boolean;
  labelTr: string;
}

export interface DiscoveredGameEvent {
  eventKey: string;
  gameCode: GameCode;
  sourceId: string;
  eventName: string;
  soundHashId?: string;
  soundsetOrBank?: string;
  tags: string[];
  mappedEventHint?: SoundEventId;
  previewAudioUrl?: string;
  previewVerified?: boolean;
  gameVersion?: string;
  originNote: 'original_game_event' | 'community_label' | 'documentation_clue';
  discoveredAt: string;
}

export interface GameAudioIdentityProfile {
  gameCode: GameCode;
  gameName: string;
  signatureSummary: string;
  uiSoundCharacter: string;
  instrumentsAndMaterials: string[];
  transientProfile: string;
  timbreAndTexture: string;
  frequencyBalance: string;
  harmonicStructure: string;
  decayAndReverb: string;
  menuInteractionLanguage: string;
  missionAndFocusCharacter: string;
  atmosphericMotifs: string[];
  mustNotConfuseWith: string[];
  bannedGenericSounds: string[];
  referenceKeywords: string[];
}

export interface GameThemeSpec {
  code: GameCode;
  idPrefix: string; // e.g. CP, GT, RD, W3, ER, DS, PP
  name: string;
  isPilot: boolean;
  startIdentity: string;
  endIdentity: string;
  startSearchQueries: string[];
  endSearchQueries: string[];
  officialReferenceUrl?: string;
  officialReferenceNote: string;
  targetStartCount: number;
  targetEndCount: number;
}

export interface DspSignalAnalysis {
  durationSec: number;
  sampleRateHz: number;
  channels: number;
  dcOffset: number;
  peakLinear: number;
  peakDbfs: number;
  rmsDbfs: number;
  perceptualLufsApprox: number;
  silenceRatio: number;
  activeStartSec: number;
  activeEndSec: number;
  transientTimestampsSec: number[];
  waveformPeaks: number[];
  hasNaN: boolean;
  isSilent: boolean;
  clippedSampleCount?: number;
  crestFactorDb?: number;
  spectralCentroidHz?: number;
  highBandRatio?: number;
  speechBandRatio?: number;
  last50MsDbfs?: number;
  tailCutDetected?: boolean;
}

export interface WavVerificationReport {
  validHeader: boolean;
  formatAudioFormat: number;
  sampleRateHz: number;
  bitDepth: number;
  channels: number;
  dataByteLength: number;
  measuredDurationSec: number;
  peakLinear: number;
  peakDbfs: number;
  rmsDbfs: number;
  perceptualLufsApprox: number;
  clippedSampleCount: number;
  hasClipping: boolean;
  hasNaN: boolean;
  isEmptyPcm: boolean;
  last50MsDbfs?: number;
  tailCutDetected?: boolean;
  passed: boolean;
  issues: string[];
}

export interface AudioSegmentWindow {
  index: number;
  offsetSec: number;
  durationSec: number;
}

export type CatalogAdapterId =
  | 'sounddb'
  | 'archive_org'
  | 'myinstants'
  | 'soundboards_101'
  | 'fandom_wiki'
  | 'wikimedia'
  | 'mixkit'
  | 'freesound_html'
  | 'opengameart'
  | 'bigsoundbank'
  | 'lasonotheque';

export type CandidateCacheStatus =
  | 'metadata_only'
  | 'cached_partial'
  | 'cached_full'
  | 'local_upload';

export interface CandidateAudio {
  id: string; // e.g. CP001, CP002
  gameCode: GameCode;
  targetCategoryHint: SoundCategory | 'auto';
  targetEventHint?: SoundEventId | 'auto';
  matchedEventIds?: SoundEventId[];
  matchedKeywords?: string[];
  catalogCategory?: 'sfx_ui' | 'ost_motif' | 'ambience';
  originType: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  previousSourceClass?: SourceAuthenticityClass;
  isReference?: boolean;
  promotedForFinal?: boolean;
  promotedAt?: string;
  personalUseOnly?: boolean;
  referenceId?: string; // e.g. REF001
  gameEventName?: string;
  gameSoundHashId?: string;
  sha256?: string;
  magicFormat?: string;
  sourceFormat?: string;
  isPreview?: boolean;
  isMetadataOnly?: boolean;
  isUserUploaded?: boolean;
  cacheStatus?: CandidateCacheStatus;
  cachedAt?: string;
  lastAccessedAt?: string;
  estimatedDurationSec?: number;
  estimatedBitrateKbps?: number;
  probeVerified?: boolean;
  autoSuggestScore?: number;
  autoSuggestBadges?: string[];
  eligibleForAutoSelect?: boolean;
  sourceReliabilityBadge?: CandidateReliabilityBadge;
  sourceReliabilityLabel?: string;
  catalogSection?: CandidateCatalogSection;
  gameVersion?: string;
  isSeriesOtherGame?: boolean;
  sourceAlbum?: string;
  sourcePublisher?: string;
  sourceCollection?: string[];
  sourceUploader?: string;
  officialOstVerified?: boolean;
  officialOstVerificationReason?: string;
  isFavorite?: boolean;
  isRejected?: boolean;
  sourceName: string;
  sourceTitle: string;
  sourceAuthor: string;
  sourceUrl: string;
  audioDownloadUrl?: string;
  licenseInfo: string;
  licenseVerified: boolean;
  licenseUrl?: string;
  licenseEvidence?: string;
  attributionRequired?: boolean;
  vocalStatus?: 'vocal' | 'possible_vocal' | 'instrumental' | 'unknown';
  vocalReason?: string;
  themeSourceRole?: 'primary_organic';
  officialVerified?: boolean;
  organicEvidence?: string;
  originalFilename: string;
  storedFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  dsp: DspSignalAnalysis;
  segments: AudioSegmentWindow[];
  status:
    | 'collected'
    | 'in_reel'
    | 'selected_pass1'
    | 'rejected_pass1'
    | 'approved_pass2'
    | 'rejected_pass2'
    | 'error';
  rejectionReason?: string;
  durationOutOfWindow?: boolean;
  durationOutOfWindowNote?: string;
  createdAt: string;
}

export interface UnreachableSourceRecord {
  id: string;
  gameCode: GameCode;
  sourceName: string;
  url: string;
  originType: SourceOriginType;
  accessType?: SourceAccessType;
  httpStatus?: number;
  adapterId?: string;
  reason: string;
  rightsNote: string;
  suggestedEventIds?: SoundEventId[];
  manualUploadRecommended?: boolean;
  checkedAt: string;
}

export type CoverageMatrixStatus =
  | 'YETERLİ (oyun sesi)'
  | 'YETERLİ (yalnızca stok/soundboard)'
  | 'YETERSİZ'
  | 'ALİAS İLE DOLU'
  | 'BULUNAMADI';

export interface CoverageSourceBreakdown {
  gameOwn: number;
  otherGame: number;
  soundboard: number;
  stock: number;
  manualLinks: number;
}

export interface AdapterSourceTotalSummary {
  adapterId: CatalogAdapterId;
  label: string;
  fetchedCount: number;
  reportedTotalCount?: number;
  page: number;
  hasMore: boolean;
  capLimit?: number;
  isCapped?: boolean;
  capLabel?: string;
}

export interface CoverageMatrixCell {
  eventId: SoundEventId;
  gameCode: GameCode;
  group: SoundEventGroup;
  importance: EventImportanceClass;
  optional: boolean;
  candidateCount: number;
  needsSliceCount: number;
  targetThreshold: number;
  selectedSlotCount: number;
  requiredSlotCount: 1 | 3;
  status: CoverageMatrixStatus;
  isAliasCovered?: boolean;
  aliasBadgeText?: string;
  aliasTargetEventId?: SoundEventId;
  aliasStatusLabelTr?: string;
  reasonTr?: string;
  sourceBreakdown: CoverageSourceBreakdown;
  bestCandidateId?: string;
  bestCandidateTitle?: string;
  bestDurationSec?: number;
  idealWindowCount?: number;
  bestBadges: string[];
}

export interface CoverageMatrixThemeSummary {
  gameCode: GameCode;
  themeName: string;
  totalEvents: number;
  coreEvents: number;
  coveredCoreCount: number;
  coveredAllCount: number;
  emptyCoreCount: number;
  sufficientCount: number;
  sufficientGameCount: number;
  sufficientStockOnlyCount: number;
  insufficientCount: number;
  aliasCoveredCount: number;
  notFoundCount: number;
  idealWindowEventsCount?: number;
  selectedSlotTotal: number;
  requiredCoreSlots: number;
  sourceTotals: CoverageSourceBreakdown;
  totalCandidates: number;
  gameOwnTotal: number;
  otherGameCount: number;
  ostCount: number;
  uiSfxCount: number;
  soundboardCount: number;
  stockCount: number;
  sourceTotalsByAdapter?: Partial<Record<CatalogAdapterId, AdapterSourceTotalSummary>>;
}

export interface CoverageMatrixResponse {
  generatedAt: string;
  eventCount: number;
  coreEventCount: number;
  themes: GameCode[];
  summaries: Record<GameCode, CoverageMatrixThemeSummary>;
  rows: Array<{
    eventId: SoundEventId;
    labelTr: string;
    group: SoundEventGroup;
    importance: EventImportanceClass;
    optional: boolean;
    targetThreshold: number;
    cells: Record<GameCode, CoverageMatrixCell>;
  }>;
}

export interface CatalogScanHttpErrorRecord {
  adapterId: string;
  host: string;
  url: string;
  httpStatus: number;
  reason: string;
  count: number;
  lastSeenAt: string;
}

export interface CatalogScanCursor {
  gameCode: GameCode;
  adapters: CatalogAdapterId[];
  nextAdapterIndex: number;
  completedAdapters: CatalogAdapterId[];
  page?: number;
}

export interface CatalogScanState {
  scanId: string;
  gameCode: GameCode;
  status: 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';
  page?: number;
  completedSteps: number;
  totalSteps: number;
  currentAdapter?: CatalogAdapterId;
  addedCount: number;
  skippedCachedCount: number;
  linkOnlyCount: number;
  errorCount: number;
  httpErrorSummary: Record<string, number>;
  httpErrors: CatalogScanHttpErrorRecord[];
  sourceTotalsByAdapter?: Partial<Record<CatalogAdapterId, AdapterSourceTotalSummary>>;
  startedAt: string;
  updatedAt: string;
  cursor: CatalogScanCursor;
}

export interface AudioCacheStats {
  maxBytes: number;
  usedBytes: number;
  cachedFileCount: number;
  evictedCount: number;
  pinnedUploadBytes: number;
  masteredBytes: number;
}

export interface BackupSizeEstimate {
  stateBytes: number;
  finalsBytes: number;
  userUploadsBytes: number;
  excludedCandidateCacheBytes: number;
  totalEstimatedZipBytes: number;
  finalCount: number;
  userUploadCount: number;
  metadataOnlyCandidateCount: number;
}

export interface AuditionReelEntry {
  candidateId: string; // e.g. CP001, REF001, or CP001_S2
  baseCandidateId: string;
  segmentIndex: number;
  title: string;
  originType: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  isReference?: boolean;
  promotedForFinal?: boolean;
  personalUseOnly?: boolean;
  sourceFormat?: string;
  isPreview?: boolean;
  gameEventName?: string;
  licenseInfo: string;
  licenseVerified: boolean;
  categoryHint: SoundCategory | 'auto';
  eventHint?: SoundEventId | 'auto';
  reelStartSec: number;
  reelEndSec: number;
  sourceOffsetSec: number;
  sourceSegmentDurationSec: number;
  originalTotalDurationSec: number;
  activeStartSec: number;
  activeEndSec: number;
  peakDbfs: number;
}

export interface AuditionReelBatch {
  batchId: string; // e.g. CP-NEW, CP-B01, CP-REF, CP-P2, CP-STRESS
  pass: 1 | 2 | 'reference' | 'stress';
  gameCode: GameCode;
  scope?: CurationScope;
  isUnreviewedOnly?: boolean;
  reelFilename: string;
  manifestFilename: string;
  promptFilename: string;
  referenceReelFilename?: string;
  referenceManifestFilename?: string;
  referenceEntriesCount?: number;
  silenceGapSec: number;
  totalReelDurationSec: number;
  fileSizeBytes: number;
  entries: AuditionReelEntry[];
  promptText: string;
  createdAt: string;
}

export interface NeonSelectionItem {
  batchId?: string;
  candidateId: string;
  themeId: GameCode;
  category: SoundCategory; // Backward-compatible ('start' | 'end'); for non-start/end events defaults to 'start'
  eventId: SoundEventId; // V3 full 35-event ID
  variantIndex?: 1 | 2 | 3;
  sourceClass?: SourceAuthenticityClass;
  referenceIds?: string[];
  referenceMatchStatus?: 'VERIFIED_REFERENCE_MATCHED' | 'UNVERIFIED_IDENTITY';
  referenceMatchWarning?: string;
  identityScore?: number;
  familyCoherenceScore?: number;
  functionalScore?: number;
  fatigueScore?: number;
  technicalScore?: number;
  decision?: 'ACCEPT' | 'REJECT' | 'NEEDS_REVIEW';
  tailCutDetected?: boolean;
  sourceTooShort?: boolean;
  sourceStartSec: number;
  sourceEndSec: number;
  score: number; // Overall score 0-100
  confidence: number;
  aestheticReason: string;
  suggestedFadeInMs: number;
  suggestedFadeOutMs: number;
  alternativeCandidates: string[];
}

export interface NeonPass1ImportPayload {
  batchId: string;
  themeId: GameCode;
  scope?: CurationScope;
  selections: NeonSelectionItem[];
  rejectedCandidates?: Array<{
    candidateId: string;
    reason: string;
  }>;
  needsReviewCandidates?: Array<{
    candidateId: string;
    eventId?: SoundEventId;
    reason: string;
  }>;
}

export interface NeonPass2ReviewItem {
  finalId: string; // e.g. CP_F01
  outputFilename?: string;
  naturalStart: boolean;
  naturalEnd: boolean;
  abruptCutFeel: boolean;
  tailCutDetected?: boolean;
  fitsGameAtmosphere: boolean;
  fatiguingOnRepeat: boolean;
  fitsTargetFunction: boolean;
  decision: 'approve' | 'revise_trim' | 'replace_with_alternative' | 'reject';
  revisedStartSec?: number;
  revisedEndSec?: number;
  revisedFadeInMs?: number;
  revisedFadeOutMs?: number;
  replacementCandidateId?: string;
  reviewReason: string;
}

export interface NeonPass2ImportPayload {
  batchId: string;
  themeId: GameCode;
  reviews: NeonPass2ReviewItem[];
}

export interface ValidationIssue {
  field: string;
  candidateId?: string;
  message: string;
}

export interface NeonImportValidationResult<T> {
  valid: boolean;
  parsed?: T;
  issues: ValidationIssue[];
  correctionPrompt?: string;
}

export interface FinalSoundAsset {
  pilotReview?: { key:string; masterSha:string; confirmedAt:string };
  fxVariation?:number;
  id: string; // e.g. CP_F01
  candidateId: string; // e.g. CP001
  gameCode: GameCode;
  category: SoundCategory; // Backward-compatible ('start' | 'end')
  eventId?: SoundEventId; // V3 full 35-event ID (defaults to category when migrated)
  eventClass?: EventImportanceClass;
  relativeGainDb?: number;
  classBalanceDb?: number;
  effectiveClassBalanceDb?: number;
  requestedClassBalanceDb?: number;
  slotIndex: 1 | 2 | 3;
  outputFilename: string; // e.g. cyberpunk_start_01.wav or cyberpunk_ui_select_01.wav
  relativeZipPath: string; // e.g. cyberpunk/cyberpunk_start_01.wav
  sha256?: string;
  aliases?: SoundEventId[];
  sourceName: string;
  sourceTitle: string;
  sourceAuthor: string;
  sourceUrl: string;
  originType: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  licenseInfo: string;
  licenseVerified: boolean;
  licenseUrl?: string;
  attributionRequired?: boolean;
  vocalStatus?: 'vocal' | 'possible_vocal' | 'instrumental' | 'unknown';
  vocalReason?: string;
  themeSourceRole?: 'primary_organic';
  officialVerified?: boolean;
  organicEvidence?: string;
  personalUseOnly?: boolean;
  promotedFromReference?: boolean;
  isSoundtrackSlice?: boolean;
  assetRole?: 'sound_effect' | 'soundtrack';
  sourceReliabilityBadge?: CandidateReliabilityBadge;
  sourceReliabilityLabel?: string;
  sourceFormat?: string;
  isPreview?: boolean;
  originalFile: string;
  trimStartSec: number;
  trimEndSec: number;
  appliedFadeInMs: number;
  appliedFadeOutMs: number;
  snappedToTransient: boolean;
  durationDeviationReason?: string;
  sourceTooShort?: boolean;
  qualityTag?: 'KAYNAK_KISA';
  reviewStatus?: 'OK' | 'NEEDS_REVIEW';
  tailCutDetected?: boolean;
  isLocked?: boolean;
  autoCurated?: boolean;
  selectionRationale?: string;
  scoreBreakdown?: AutoCuratorScoreBreakdown;
  familyStatus?: 'in_family' | 'out_of_family';
  objectFamily?: string;
  isStockFallback?: boolean;
  stockFallbackNote?: string;
  verification: WavVerificationReport;
  waveformPeaks: number[];
  neonAnalysis: {
    batchId: string;
    score: number;
    confidence: number;
    aestheticReason: string;
    alternativeCandidates: string[];
    identityScore?: number;
    familyCoherenceScore?: number;
    functionalScore?: number;
    fatigueScore?: number;
    technicalScore?: number;
    tailCutDetected?: boolean;
    referenceIds?: string[];
    referenceMatchStatus?: 'VERIFIED_REFERENCE_MATCHED' | 'UNVERIFIED_IDENTITY';
    referenceMatchWarning?: string;
    importedAt: string;
  };
  pass2Review?: {
    passed: boolean;
    decision: NeonPass2ReviewItem['decision'];
    naturalStart: boolean;
    naturalEnd: boolean;
    abruptCutFeel: boolean;
    tailCutDetected?: boolean;
    fitsGameAtmosphere: boolean;
    fatiguingOnRepeat: boolean;
    fitsTargetFunction: boolean;
    reviewReason: string;
    reviewedAt: string;
  };
  masteredAt: string;
}

export interface ManifestEntry {
  gameCode: GameCode;
  category: ManifestCategory;
  eventId: SoundEventId;
  eventGroup?: SoundEventGroup;
  eventClass: EventImportanceClass;
  variantIndex: number;
  aliases?: SoundEventId[];
  outputFilename: string;
  relativePath: string;
  sha256?: string;
  sourceName: string;
  sourceUrl: string;
  originType: SourceOriginType;
  sourceClass: SourceAuthenticityClass;
  themeSourceRole?: 'primary_organic';
  officialVerified?: boolean;
  licenseInfo: string;
  licenseVerified: boolean;
  personalUseOnly?: boolean;
  isSoundtrackSlice?: boolean;
  assetRole?: 'sound_effect' | 'soundtrack';
  sourceReliabilityBadge?: CandidateReliabilityBadge;
  sourceReliabilityLabel?: string;
  sourceFormat?: string;
  isPreview?: boolean;
  originalFile: string;
  trimStartSec: number;
  trimEndSec: number;
  durationSec: number;
  actualDurationSec: number;
  tailCutDetected: boolean;
  sourceTooShort?: boolean;
  qualityTag?: 'KAYNAK_KISA';
  reviewStatus?: 'OK' | 'NEEDS_REVIEW';
  sampleRateHz: number;
  bitDepth: number;
  channels: number;
  relativePlaybackGainDb: number;
  embeddedGainDb: number;
  classBalanceDb?: number;
  effectiveClassBalanceDb?: number;
  requestedClassBalanceDb?: number;
  eventPriority: 1 | 2 | 3 | 4;
  cooldownMs: number;
  polyphonyPolicy: string;
  coreLockMs?: number;
  loudnessMetrics: {
    peakDbfs: number;
    rmsDbfs: number;
    perceptualLufsApprox: number;
    clippedSampleCount: number;
  };
  externalNeonEvaluation: {
    batchId: string;
    candidateId: string;
    score: number;
    confidence: number;
    identityScore?: number;
    familyCoherenceScore?: number;
    functionalScore?: number;
    fatigueScore?: number;
    technicalScore?: number;
    referenceIds?: string[];
    referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED' | 'UNVERIFIED_IDENTITY';
    referenceMatchWarning?: string;
    aestheticReason: string;
    appliedFadeInMs: number;
    appliedFadeOutMs: number;
    durationDeviationReason?: string;
    pass2Review?: FinalSoundAsset['pass2Review'];
  };
}

export interface ManifestFile {
  schemaVersion: '3.1.0';
  packId: string;
  packVersion: string;
  generatedAt: string;
  engine: string;
  analysisMode: 'external-gemini-playground-neon' | 'local-fx-mixed';
  scope: CurationScope;
  totalFiles: number;
  targetTotalFiles: number;
  missingEventIdsByTheme: Partial<Record<GameCode, SoundEventId[]>>;
  licensingSummary?: {
    totalEntries: number;
    commercialSafeCount: number;
    personalUseOnlyCount: number;
    personalUseOnlyFiles: string[];
  };
  playbackContract: {
    profiles: Record<
      FlowPlaybackProfile,
      {
        allowedClasses: EventImportanceClass[];
        allowedEventIds?: SoundEventId[];
        hoverEnabled: boolean;
        masterVolumeMultiplier: number;
      }
    >;
    preloadOnThemeSwitch: boolean;
    maxPeakCeilingDbfs: number;
    aliasMap?: Partial<Record<SoundEventId, SoundEventId>>;
  };
  entries: ManifestEntry[];
}

export interface JobProgress {
  jobId: string;
  type: 'research' | 'reel' | 'mastering' | 'url_import' | 'registry_verify';
  gameCode: GameCode;
  status: 'running' | 'completed' | 'cancelled' | 'failed';
  phase: string;
  detail: string;
  completedSteps: number;
  totalSteps: number;
  startedAt: string;
  updatedAt: string;
  error?: string;
}

export interface ThemeWorkspaceState {
  gameCode: GameCode;
  selectedScope?: CurationScope;
  highestUsedCandidateNumber?: number;
  classGainOffsetsDb?: Partial<Record<EventImportanceClass, number>>;
  gameOnlyMode?: boolean;
  autoCuratorReport?: AutoCuratorThemeReport;
  excludedCandidatesByEvent?: Partial<Record<SoundEventId, string[]>>;
  candidates: CandidateAudio[];
  discoveredEvents?: DiscoveredGameEvent[];
  referenceReel?: AuditionReelBatch | null;
  pass1Reels: AuditionReelBatch[];
  pass2Reel: AuditionReelBatch | null;
  stressReel?: AuditionReelBatch | null;
  finals: FinalSoundAsset[];
  unreachableSources: UnreachableSourceRecord[];
  catalogScan?: CatalogScanState | null;
  lastImportedPass1Json?: string;
  lastImportedPass2Json?: string;
  lastResearchAt?: string;
  lastMasteredAt?: string;
}

export type AutoCuratorMode = 'fill_empty' | 'rebuild_all';

export interface AutoCuratorScoreBreakdown {
  identityClass: number; // 0..30
  eventFunction: number; // 0..25
  comfort: number; // 0..20
  familyFit: number; // 0..15
  technical: number; // 0..10
  total: number; // 0..100
}

export interface AutoCuratorCandidateEvaluation {
  candidateId: string;
  eventId: SoundEventId;
  breakdown: AutoCuratorScoreBreakdown;
  hardExclusions: string[];
  excluded: boolean;
  familyStatus: 'in_family' | 'out_of_family';
  objectFamily: string;
  sourceKind: 'game_audio' | 'stock';
  durationTier: 'ideal' | 'acceptable' | 'outside' | 'unknown';
  isStockFallback: boolean;
  stockFallbackNote?: string;
  badges: string[];
  rationale: string;
}

export interface OpposingPairMatch {
  eventA: SoundEventId;
  eventB: SoundEventId;
  candidateA?: string;
  candidateB?: string;
  matchType: 'same_object_stem' | 'same_family_spectral' | 'unpaired_missing' | 'mixed';
  objectStem?: string;
  centroidDeltaHz?: number;
}

export interface AutoCuratorThemeReport {
  generatedAt: string;
  mode: AutoCuratorMode;
  gameOnlyMode: boolean;
  totalCoreSlots: number;
  autoFilledCount: number;
  preservedLockedCount: number;
  preservedExistingCount: number;
  gameAudioCount: number;
  stockCount: number;
  outOfFamilyCount: number;
  outOfWindowCount: number;
  missingEventIds: SoundEventId[];
  microDistinctObjects: string[];
  microDistinctObjectCount: number;
  opposingPairs: OpposingPairMatch[];
  hardExcludedCount: number;
}

export interface PortableSlotSelection {
  eventId: SoundEventId;
  slotIndex: 1 | 2 | 3;
  sourceUrl: string;
  candidateId?: string;
  candidateTitle: string;
  sourceName: string;
  trimStartSec: number;
  trimEndSec: number;
  appliedFadeInMs?: number;
  appliedFadeOutMs?: number;
  preserveNaturalDecay?: boolean;
}

export interface PortableThemeChoices {
  selectedScope?: CurationScope;
  classGainOffsetsDb?: Partial<Record<EventImportanceClass, number>>;
  favoriteUrls: string[];
  rejectedUrls: string[];
  slotSelections: PortableSlotSelection[];
}

export interface PortableChoicesExport {
  schemaVersion: '1.0.0';
  exportedAt: string;
  themes: Partial<Record<GameCode, PortableThemeChoices>>;
}

export interface AppServerState {
  mode: 'zero-api-external-neon';
  schemaVersion: '3.0.0';
  cyberpunkPilotVerified: boolean;
  lastBackupExportedAt?: string;
  lastStateMutationAt?: string;
  activeJob: JobProgress | null;
  sourceRegistry: SourceRegistryEntry[];
  themes: Record<GameCode, ThemeWorkspaceState>;
}

export interface ExternalSourceImportItem {
  title: string;
  url: string;
  audioUrl?: string;
  sourceName?: string;
  author?: string;
  licenseInfo?: string;
  originType?: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  categoryHint?: SoundCategory | 'auto';
  eventHint?: SoundEventId | 'auto';
  isReference?: boolean;
  personalUseOnly?: boolean;
  sourceReliabilityBadge?: CandidateReliabilityBadge;
  sourceReliabilityLabel?: string;
  catalogSection?: CandidateCatalogSection;
}

export interface DurationWindowStatus {
  tier: 'ideal' | 'acceptable' | 'outside' | 'needs_slice' | 'unknown';
  direction: 'fit' | 'short' | 'long' | 'needs_slice' | 'unknown';
  labelTr: string;
  badgeText?: string;
  idealMinSec: number;
  idealMaxSec: number;
  acceptMinSec: number;
  acceptMaxSec: number;
}

export interface ComplianceIssueItem {
  severity: 'error' | 'warning';
  code: string;
  gameCode?: GameCode;
  eventId?: SoundEventId;
  relativePath?: string;
  message: string;
}

export interface FlowComplianceReport {
  generatedAt: string;
  includedThemes: GameCode[];
  scope: CurationScope;
  packId: string;
  totalFiles: number;
  targetTotalFiles: number;
  canDownload: boolean;
  ajvValid: boolean;
  ajvErrors: string[];
  blockingErrors: ComplianceIssueItem[];
  warnings: ComplianceIssueItem[];
  missingEventIdsByTheme: Partial<Record<GameCode, SoundEventId[]>>;
  personalUseOnlySummary: {
    totalEntries: number;
    commercialSafeCount: number;
    personalUseOnlyCount: number;
    soundtrackCount: number;
    commercialSafeFiles: string[];
    personalUseOnlyFiles: string[];
  };
  creditsSummary: {
    ready: boolean;
    lineCount: number;
  };
  specPresent: boolean;
  perTheme: Array<{
    gameCode: GameCode;
    themeName: string;
    selectedCount: number;
    missingCoreCount: number;
    idealCount: number;
    outOfWindowCount: number;
    kaynakKisaCount: number;
    personalUseOnlyCount: number;
  }>;
}

export interface SignatureOstSliceRecommendation {
  candidateId: string;
  candidateTitle: string;
  durationSec: number;
  suggestedStartSec: number;
  suggestedEndSec: number;
  sliceDurationSec: number;
  sourceClass: SourceAuthenticityClass;
  labelTr: string;
}

