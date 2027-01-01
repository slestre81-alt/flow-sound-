import {WitcherPilot} from './WitcherPilot';
import {CompletePack} from './CompletePack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  ExternalLink,
  Heart,
  Info,
  Loader2,
  Lock,
  Music2,
  Pause,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Scissors,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Unlock,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import {
  evaluateCandidateForAutoCurator,
  getDefaultGameOnlyMode,
  isGameAudioCandidate,
  MAX_MICRO_INTERACTION_OBJECTS,
} from '../shared/autoCurator';
import {
  classifyCandidateCatalogSection,
  evaluateDurationWindowStatus,
  findDuplicateFinalAssignments,
  isKenneyDigitalPack,
  isStockOrGuitarStyleCandidate,
  resolveCandidateReliability,
  shouldPreferFullJingleForEvent,
} from '../shared/rules';
import {
  compareCandidatesForEvent,
  evaluateMatrixCandidateFit,
  scoreCandidateSuggestion,
} from '../shared/soundDictionary';
import {
  CORE_SOUND_EVENTS,
  CURATION_SCOPES,
  EVENT_IMPORTANCE_MASTERING,
  SOUND_EVENTS,
  SOUND_EVENT_GROUPS,
  SOUND_EVENT_MAP,
} from '../shared/taxonomy';
import type {
  AutoCuratorCandidateEvaluation,
  AutoCuratorMode,
  AutoCuratorThemeReport,
  CandidateAudio,
  CandidateCatalogSection,
  CatalogScanState,
  CurationScope,
  FinalSoundAsset,
  GameCode,
  SignatureOstSliceRecommendation,
  SoundEventId,
  SoundEventSpec,
  UnreachableSourceRecord,
} from '../shared/types';
import { WaveformPlayer } from './WaveformPlayer';

interface CatalogFlowPanelProps {
  gameCode: GameCode;
  scope: CurationScope;
  selectedEventId: SoundEventId;
  onSelectEventId: (eventId: SoundEventId) => void;
  onScopeChange: (scope: CurationScope) => void;
  candidates: CandidateAudio[];
  unreachableSources: UnreachableSourceRecord[];
  finals: FinalSoundAsset[];
  catalogScan?: CatalogScanState | null;
  gameOnlyMode?: boolean;
  autoCuratorReport?: AutoCuratorThemeReport | null;
  modalOpen: boolean;
  activeAudioId: string | null;
  progressRatio: number;
  onTogglePlay: (id: string, audioUrl: string) => void;
  onSeek: (id: string, audioUrl: string, ratio: number) => void;
  onOpenSliceModal: (
    candidate: CandidateAudio,
    eventId?: SoundEventId,
    slot?: 'auto' | 1 | 2 | 3,
    defaultStartSec?: number,
    defaultEndSec?: number
  ) => void;
  onOpenManualUpload: (eventId?: SoundEventId) => void;
  onOpenAutoSuggest: () => void;
  onOpenSimulator?: () => void;
  onOpenFamilyPreview?: () => void;
  onStateMutated: () => Promise<unknown>;
  onNotify: (notice: { tone: 'info' | 'error' | 'success'; text: string; detail?: string }) => void;
}

type EventQuickFilter = 'all' | 'unassigned' | 'empty' | 'signature' | 'micro';

const SECTION_ORDER: CandidateCatalogSection[] = [
  'game_own',
  'franchise_other_game',
  'community_soundboard',
  'similar_stock',
];

const SECTION_META: Record<
  CandidateCatalogSection,
  { title: string; subtitle: string }
> = {
  game_own: {
    title: '1. Oyunun kendi sesleri',
    subtitle:
      'Bu oyuna ait özgün sesler (Sınıf A/B) ve resmi soundtrack parçaları (Sınıf C — >15 sn ise Parça Seçici ile kesit çıkarılır).',
  },
  franchise_other_game: {
    title: '2. Aynı serinin başka oyunu',
    subtitle:
      'Aynı serinin önceki/diğer oyunlarına ait sesler (ör. DS1, RDR1, GTA V). Elle seçilebilir ancak otomatik öneriye ve Oyunun Kendi Sesleri havuzuna girmez.',
  },
  community_soundboard: {
    title: '3. Topluluk ve soundboard',
    subtitle:
      'Soundboard, hayran/yorum kayıtları ve topluluk yüklemeleri. Seçime açıktır; güvenilirlik ve kişisel kullanım etiketiyle işaretlenir.',
  },
  similar_stock: {
    title: '4. Benzer his veren stok',
    subtitle:
      'Wikimedia Commons, Freesound, Kenney ve Archive CC alternatifleri. Elle tüm olaylara atanabilir.',
  },
};

function candidateFitsSelectedEvent(
  cand: CandidateAudio,
  eventId: SoundEventId,
  finalsForCand: FinalSoundAsset[]
): { matches: boolean; rank: number; needsSlice: boolean } {
  const isAssignedHere = finalsForCand.some((f) => (f.eventId ?? f.category) === eventId);
  const exactHint =
    cand.targetEventHint === eventId ||
    (eventId === 'end' && cand.targetCategoryHint === 'end') ||
    (eventId === 'start' && cand.targetCategoryHint === 'start');
  const inMatchedIds = Array.isArray(cand.matchedEventIds) && cand.matchedEventIds.includes(eventId);
  const fit = evaluateMatrixCandidateFit(cand, eventId);

  if (isAssignedHere) {
    return { matches: true, rank: 0, needsSlice: fit.needsSlice };
  }
  if (exactHint && fit.fits) {
    return { matches: true, rank: 1, needsSlice: fit.needsSlice };
  }
  if (inMatchedIds && fit.fits) {
    return { matches: true, rank: 2, needsSlice: fit.needsSlice };
  }
  const isOst = cand.sourceClass === 'C' || cand.originType === 'original_soundtrack';
  if (isOst && fit.fits && fit.needsSlice) {
    return { matches: true, rank: 3, needsSlice: true };
  }
  return { matches: false, rank: 99, needsSlice: fit.needsSlice };
}

function getCandidatePreviewUrl(cand: CandidateAudio): string {
  const isLocalDirect =
    cand.isUserUploaded === true ||
    (!cand.isMetadataOnly &&
      cand.cacheStatus !== 'cached_full' &&
      cand.cacheStatus !== 'cached_partial' &&
      !cand.audioDownloadUrl &&
      Boolean(cand.storedFilename));
  if (isLocalDirect && cand.storedFilename) {
    return `/api/audio/candidate/${cand.gameCode}/${encodeURIComponent(cand.storedFilename)}`;
  }
  return `/api/catalog/candidate/${cand.gameCode}/${encodeURIComponent(
    cand.id
  )}/audio?mode=preview`;
}

export function CatalogFlowPanel({
  gameCode,
  scope,
  selectedEventId,
  onSelectEventId,
  onScopeChange,
  candidates,
  unreachableSources,
  finals,
  catalogScan,
  gameOnlyMode: gameOnlyModeProp,
  autoCuratorReport,
  modalOpen,
  activeAudioId,
  progressRatio,
  onTogglePlay,
  onSeek,
  onOpenSliceModal,
  onOpenManualUpload,
  onOpenAutoSuggest,
  onOpenSimulator,
  onOpenFamilyPreview,
  onStateMutated,
  onNotify,
}: CatalogFlowPanelProps) {
  const [eventQuickFilter, setEventQuickFilter] = useState<EventQuickFilter>('all');
  const [eventSearch, setEventSearch] = useState('');
  const [candidateSearch, setCandidateSearch] = useState('');
  const [showAllPoolForEvent, setShowAllPoolForEvent] = useState(false);
  const [allCandidatesExpanded, setAllCandidatesExpanded] = useState(false);
  const [sourceClassFilter, setSourceClassFilter] = useState<'all' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F'>('all');
  const [durationFilter, setDurationFilter] = useState<'all' | 'ideal' | 'acceptable' | 'outside'>('all');
  // Optional user filter: ALWAYS defaults to false (nothing hidden by default)
  const [hideStockGuitarStyle, setHideStockGuitarStyle] = useState(false);
  const [manualLinksOpen, setManualLinksOpen] = useState(false);
  const [missingListOpen, setMissingListOpen] = useState(false);

  const [autoCuratorMode, setAutoCuratorMode] = useState<AutoCuratorMode>('fill_empty');
  const [autoCurating, setAutoCurating] = useState(false);
  const [gameOnlyBusy, setGameOnlyBusy] = useState(false);
  const [lockBusySlotKey, setLockBusySlotKey] = useState<string | null>(null);
  const [rerollBusySlotKey, setRerollBusySlotKey] = useState<string | null>(null);

  const [slotByCandidate, setSlotByCandidate] = useState<Record<string, 1 | 2 | 3>>({});
  const [slotAbMode, setSlotAbMode] = useState<Record<string, 'mastered' | 'raw'>>({});
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [focusedCandidateId, setFocusedCandidateId] = useState<string | null>(null);
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [removingSlotKey, setRemovingSlotKey] = useState<string | null>(null);
  const [prefBusyId, setPrefBusyId] = useState<string | null>(null);
  const [scanBusyAction, setScanBusyAction] = useState<'scan' | 'loadMore' | 'pause' | 'resume' | 'cancel' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [ostSliceRecs, setOstSliceRecs] = useState<SignatureOstSliceRecommendation[]>([]);
  const [ostSliceRecLoading, setOstSliceRecLoading] = useState(false);
  const [ostSliceRecOpen, setOstSliceRecOpen] = useState(false);

  const effectiveGameOnlyMode =
    typeof gameOnlyModeProp === 'boolean' ? gameOnlyModeProp : getDefaultGameOnlyMode(gameCode);

  useEffect(() => {
    setSlotByCandidate({});
    setSlotAbMode({});
    setCompareIds([]);
    setFocusedCandidateId(null);
    setActionError(null);
  }, [gameCode]);

  useEffect(() => {
    setOstSliceRecs([]);
    setOstSliceRecOpen(false);
  }, [gameCode, selectedEventId]);

  const candidatesById = useMemo(() => {
    const map = new Map<string, CandidateAudio>();
    for (const c of candidates) {
      map.set(c.id, c);
    }
    return map;
  }, [candidates]);

  const finalsByEvent = useMemo(() => {
    const map = new Map<SoundEventId, FinalSoundAsset[]>();
    for (const f of finals) {
      const ev = (f.eventId ?? f.category) as SoundEventId;
      const list = map.get(ev) ?? [];
      list.push(f);
      map.set(ev, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.slotIndex - b.slotIndex);
    }
    return map;
  }, [finals]);

  const finalsByCandidateId = useMemo(() => {
    const map = new Map<string, FinalSoundAsset[]>();
    for (const f of finals) {
      const list = map.get(f.candidateId) ?? [];
      list.push(f);
      map.set(f.candidateId, list);
    }
    return map;
  }, [finals]);

  const duplicateWarningsBySlotKey = useMemo(
    () => findDuplicateFinalAssignments(finals),
    [finals]
  );

  // Count matching candidates per event (respecting duration window rules)
  const eventCandidateCounts = useMemo(() => {
    const map = new Map<SoundEventId, number>();
    for (const ev of SOUND_EVENTS) {
      let cnt = 0;
      for (const c of candidates) {
        if (c.status === 'error') continue;
        if (hideStockGuitarStyle && isStockOrGuitarStyleCandidate(c)) continue;
        const { matches } = candidateFitsSelectedEvent(
          c,
          ev.id,
          finalsByCandidateId.get(c.id) ?? []
        );
        if (matches) cnt++;
      }
      map.set(ev.id, cnt);
    }
    return map;
  }, [candidates, finalsByCandidateId, hideStockGuitarStyle]);

  const scopeEventsSet = useMemo(() => {
    const cfg = CURATION_SCOPES[scope];
    return new Set<SoundEventId>([...cfg.eventIds, ...cfg.optionalEventIds]);
  }, [scope]);

  // Filter left 44-event list
  const filteredEvents = useMemo(() => {
    const q = eventSearch.trim().toLowerCase();
    return SOUND_EVENTS.filter((ev) => {
      const assignedCount = finalsByEvent.get(ev.id)?.length ?? 0;
      const candCount = eventCandidateCounts.get(ev.id) ?? 0;
      if (eventQuickFilter === 'unassigned' && assignedCount >= ev.variantCount) return false;
      if (eventQuickFilter === 'empty' && candCount > 0) return false;
      if (eventQuickFilter === 'signature' && ev.importance !== 'signature') return false;
      if (eventQuickFilter === 'micro' && ev.importance !== 'micro') return false;
      if (q && !`${ev.id} ${ev.labelTr} ${ev.descriptionTr}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [eventQuickFilter, eventSearch, finalsByEvent, eventCandidateCounts]);

  const eventsByGroup = useMemo(() => {
    const groups = new Map<SoundEventSpec['group'], SoundEventSpec[]>();
    for (const g of SOUND_EVENT_GROUPS) {
      groups.set(g.id, []);
    }
    for (const ev of filteredEvents) {
      groups.get(ev.group)?.push(ev);
    }
    return groups;
  }, [filteredEvents]);

  const selectedEventSpec = SOUND_EVENT_MAP[selectedEventId];
  const assignedFinalsForSelected = finalsByEvent.get(selectedEventId) ?? [];
  const aliasCandidateCount = selectedEventSpec.fallbackAliasOf
    ? eventCandidateCounts.get(selectedEventSpec.fallbackAliasOf) ?? 0
    : 0;
  const aliasFinalCount = selectedEventSpec.fallbackAliasOf
    ? finalsByEvent.get(selectedEventSpec.fallbackAliasOf)?.length ?? 0
    : 0;

  const hasShortOrMissingAssigned =
    assignedFinalsForSelected.length < selectedEventSpec.variantCount ||
    assignedFinalsForSelected.some(
      (f) => f.verification.measuredDurationSec < selectedEventSpec.minPreferredSec
    );
  const hasVerifiedOstCandidate = useMemo(
    () =>
      candidates.some(
        (c) =>
          c.status !== 'error' &&
          !c.isSeriesOtherGame &&
          c.catalogSection !== 'franchise_other_game' &&
          (c.sourceClass === 'C' || c.originType === 'original_soundtrack') &&
          c.officialOstVerified !== false &&
          (c.dsp.durationSec > 15 || (c.estimatedDurationSec ?? 0) > 15)
      ),
    [candidates]
  );
  const showOstSliceShortcut =
    selectedEventSpec.importance === 'signature' &&
    hasShortOrMissingAssigned &&
    hasVerifiedOstCandidate;

  const nextFreeSlotForSelected = useMemo(() => {
    const occupied = new Set(assignedFinalsForSelected.map((f) => f.slotIndex));
    for (let s = 1; s <= selectedEventSpec.variantCount; s++) {
      if (!occupied.has(s as 1 | 2 | 3)) return s as 1 | 2 | 3;
    }
    return 1 as 1 | 2 | 3;
  }, [assignedFinalsForSelected, selectedEventSpec.variantCount]);

  // Resolve Auto-Curator evaluations + top 3 + grouped 4-section list for selected event
  const {
    topThreeCandidates,
    groupedSections,
    flatVisibleCandidates,
    totalPoolCountForEvent,
  } = useMemo(() => {
    const q = candidateSearch.trim().toLowerCase();
    type ScoredItem = {
      cand: CandidateAudio;
      score: number;
      badges: string[];
      needsSlice: boolean;
      durationFits: boolean;
      semanticWarning?: string;
      evaluation: AutoCuratorCandidateEvaluation;
    };
    const buckets: Record<CandidateCatalogSection, ScoredItem[]> = {
      game_own: [],
      franchise_other_game: [],
      community_soundboard: [],
      similar_stock: [],
    };
    const rankedAllForTop: ScoredItem[] = [];

    for (const cand of candidates) {
      if (cand.status === 'error') continue;
      if (hideStockGuitarStyle && isStockOrGuitarStyleCandidate(cand)) continue;
      if (
        q &&
        !`${cand.id} ${cand.sourceTitle} ${cand.sourceName} ${cand.gameVersion ?? ''} ${cand.matchedKeywords?.join(' ') ?? ''}`
          .toLowerCase()
          .includes(q)
      ) {
        continue;
      }

      const evaluation = evaluateCandidateForAutoCurator(cand, selectedEventId, {
        gameOnlyMode: effectiveGameOnlyMode,
      });

      const fitRes = candidateFitsSelectedEvent(
        cand,
        selectedEventId,
        finalsByCandidateId.get(cand.id) ?? []
      );
      const scored = scoreCandidateSuggestion(cand, selectedEventId);
      const item: ScoredItem = {
        cand,
        score: evaluation.breakdown.total,
        badges: Array.from(new Set([...scored.badges, ...evaluation.badges])),
        needsSlice: scored.needsSlice || fitRes.needsSlice,
        durationFits: scored.durationFits,
        semanticWarning: scored.semanticWarning,
        evaluation,
      };
      rankedAllForTop.push(item);

      if (!showAllPoolForEvent && !fitRes.matches) continue;
      if (sourceClassFilter !== 'all' && (cand.sourceClass ?? 'F') !== sourceClassFilter) continue;
      if (durationFilter !== 'all' && evaluation.durationTier !== durationFilter) continue;

      const section: CandidateCatalogSection =
        cand.isSeriesOtherGame || cand.catalogSection === 'franchise_other_game'
          ? 'franchise_other_game'
          : classifyCandidateCatalogSection({
              originType: cand.originType,
              sourceClass: cand.sourceClass,
              sourceName: cand.sourceName,
              sourceReliabilityBadge: cand.sourceReliabilityBadge,
              gameCode,
              sourceTitle: cand.sourceTitle,
              sourceUrl: cand.sourceUrl,
              sourceAuthor: cand.sourceAuthor,
              sourceAlbum: cand.sourceAlbum,
              sourcePublisher: cand.sourcePublisher,
              sourceCollection: cand.sourceCollection,
              officialOstVerified: cand.officialOstVerified,
              tags: cand.matchedKeywords,
              gameVersion: cand.gameVersion,
              isSeriesOtherGame: cand.isSeriesOtherGame,
            });

      buckets[section].push(item);
    }

    const sortByAutoScore = (a: ScoredItem, b: ScoredItem) => {
      if (Boolean(a.cand.isFavorite) !== Boolean(b.cand.isFavorite)) {
        return a.cand.isFavorite ? -1 : 1;
      }
      if (Boolean(a.cand.isRejected) !== Boolean(b.cand.isRejected)) {
        return a.cand.isRejected ? 1 : -1;
      }
      if (a.evaluation.excluded !== b.evaluation.excluded) {
        return a.evaluation.excluded ? 1 : -1;
      }
      if (b.score !== a.score) return b.score - a.score;
      return compareCandidatesForEvent(
        {
          durationFits: a.durationFits,
          sourceClass: a.cand.sourceClass,
          score: a.score,
        },
        {
          durationFits: b.durationFits,
          sourceClass: b.cand.sourceClass,
          score: b.score,
        }
      );
    };

    for (const sec of SECTION_ORDER) {
      buckets[sec].sort(sortByAutoScore);
    }

    // Top 3 prefers eligible candidates sorted by Auto-Curator local score
    const eligibleRanked = rankedAllForTop
      .filter((item) => !item.evaluation.excluded)
      .sort(sortByAutoScore);
    const fallbackRanked = [...rankedAllForTop].sort(sortByAutoScore);
    const topThree = (eligibleRanked.length >= 3 ? eligibleRanked : fallbackRanked).slice(0, 3);
    const flat = SECTION_ORDER.flatMap((sec) => buckets[sec]);
    return {
      topThreeCandidates: topThree,
      groupedSections: buckets,
      flatVisibleCandidates: flat,
      totalPoolCountForEvent: rankedAllForTop.length,
    };
  }, [
    candidates,
    candidateSearch,
    durationFilter,
    effectiveGameOnlyMode,
    finalsByCandidateId,
    gameCode,
    hideStockGuitarStyle,
    selectedEventId,
    showAllPoolForEvent,
    sourceClassFilter,
  ]);

  // Live theme summary strip (prefers report counts when available, derives cleanly from finals)
  const themeSummary = useMemo(() => {
    const coreEventIds = new Set<SoundEventId>(CORE_SOUND_EVENTS.map((e) => e.id));
    const filledCoreEvents = new Set<SoundEventId>();
    const microObjects = new Set<string>();
    let autoFilledCount = 0;
    let gameAudioCount = 0;
    let stockCount = 0;
    let outOfFamilyCount = 0;
    let outOfWindowCount = 0;
    for (const f of finals) {
      const ev = (f.eventId ?? f.category) as SoundEventId;
      if (coreEventIds.has(ev) && finals.filter(other=>(other.eventId??other.category)===ev).length>=SOUND_EVENT_MAP[ev].variantCount) filledCoreEvents.add(ev);
      if (f.autoCurated) autoFilledCount++;
      const cand = candidatesById.get(f.candidateId);
      const isGame = isGameAudioCandidate(cand??f);
      if (isGame) gameAudioCount++;
      else stockCount++;
      if (f.familyStatus === 'out_of_family') outOfFamilyCount++;
      const win = evaluateDurationWindowStatus(f.verification.measuredDurationSec, ev);
      if (win.tier === 'outside') outOfWindowCount++;
      const spec = SOUND_EVENT_MAP[ev];
      if (spec && (spec.importance === 'micro' || spec.importance === 'interaction') && f.objectFamily) {
        microObjects.add(f.objectFamily);
      }
    }
    const missingEvents = CORE_SOUND_EVENTS.filter((e) => !filledCoreEvents.has(e.id)).map((e) => e.id);
    return {
      autoFilledCount: autoCuratorReport?.autoFilledCount ?? autoFilledCount,
      gameAudioCount: autoCuratorReport?.gameAudioCount ?? gameAudioCount,
      stockCount: autoCuratorReport?.stockCount ?? stockCount,
      outOfFamilyCount: autoCuratorReport?.outOfFamilyCount ?? outOfFamilyCount,
      outOfWindowCount: autoCuratorReport?.outOfWindowCount ?? outOfWindowCount,
      microObjectCount: autoCuratorReport?.microDistinctObjectCount ?? microObjects.size,
      missingEvents,
    };
  }, [autoCuratorReport, candidatesById, finals]);

  const compareCandidates = useMemo(
    () =>
      compareIds
        .map((id) => candidates.find((c) => c.id === id))
        .filter((c): c is CandidateAudio => Boolean(c)),
    [candidates, compareIds]
  );

  const isScanning = catalogScan?.status === 'running' && catalogScan.gameCode === gameCode;
  const isPausedScan = catalogScan?.status === 'paused' && catalogScan.gameCode === gameCode;
  const scanStartingOrRunning =
    isScanning ||
    scanBusyAction === 'scan' ||
    scanBusyAction === 'loadMore' ||
    scanBusyAction === 'resume';
  const currentScanPage =
    catalogScan?.gameCode === gameCode && catalogScan.page ? catalogScan.page : 1;

  const adapterTelemetry = useMemo(() => {
    const totals = catalogScan?.gameCode === gameCode ? catalogScan.sourceTotalsByAdapter : undefined;
    if (!totals) return [];
    return Object.values(totals).filter((v): v is NonNullable<typeof v> => Boolean(v));
  }, [catalogScan, gameCode]);

  const jumpToNextEmptyEvent = useCallback(
    (afterEventId: SoundEventId) => {
      const startIdx = SOUND_EVENTS.findIndex((e) => e.id === afterEventId);
      const ordered = [
        ...SOUND_EVENTS.slice(startIdx + 1),
        ...SOUND_EVENTS.slice(0, Math.max(0, startIdx)),
      ];
      const nextEmpty = ordered.find(
        (ev) => (finalsByEvent.get(ev.id)?.length ?? 0) < ev.variantCount
      );
      if (nextEmpty) {
        onSelectEventId(nextEmpty.id);
      }
    },
    [finalsByEvent, onSelectEventId]
  );

  const handleAssignCandidate = useCallback(
    async (cand: CandidateAudio, needsSlice: boolean, advanceIfFilled = false) => {
      const fit = evaluateMatrixCandidateFit(cand, selectedEventId);
      if (needsSlice || fit.needsSlice) {
        const chosenSlot =
          selectedEventSpec.variantCount > 1
            ? slotByCandidate[cand.id] ?? nextFreeSlotForSelected
            : 1;
        onOpenSliceModal(cand, selectedEventId, chosenSlot);
        return;
      }

      const chosenSlot =
        selectedEventSpec.variantCount > 1
          ? slotByCandidate[cand.id] ?? nextFreeSlotForSelected
          : 1;

      setAssigningId(cand.id);
      setActionError(null);
      try {
        const res = await fetch(
          `/api/themes/${encodeURIComponent(gameCode)}/candidates/${encodeURIComponent(
            cand.id
          )}/assign-soundtrack-slice`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              eventId: selectedEventId,
              variantIndex: chosenSlot,
              preserveNaturalDecay: true,
            }),
          }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Aday olaya atanamadı.');
        await onStateMutated();
        onNotify({
          tone: 'success',
          text: `${cand.id} → ${data.asset?.outputFilename ?? `${selectedEventId}_0${chosenSlot}`} olarak atandı.`,
        });
        if (advanceIfFilled) {
          jumpToNextEmptyEvent(selectedEventId);
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Atama hatası.');
      } finally {
        setAssigningId(null);
      }
    },
    [
      gameCode,
      jumpToNextEmptyEvent,
      nextFreeSlotForSelected,
      onNotify,
      onOpenSliceModal,
      onStateMutated,
      selectedEventId,
      selectedEventSpec.variantCount,
      slotByCandidate,
    ]
  );

  const handleTogglePreference = useCallback(
    async (cand: CandidateAudio, patch: { isFavorite?: boolean; isRejected?: boolean }) => {
      setPrefBusyId(cand.id);
      try {
        const res = await fetch(
          `/api/candidates/${encodeURIComponent(gameCode)}/${encodeURIComponent(
            cand.id
          )}/preference`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
          }
        );
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.error || 'Tercih kaydedilemedi.');
        }
        await onStateMutated();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Tercih güncellenemedi.');
      } finally {
        setPrefBusyId(null);
      }
    },
    [gameCode, onStateMutated]
  );

  const handleRemoveSlot = async (eventId: SoundEventId, slotIndex: 1 | 2 | 3) => {
    const key = `${eventId}:${slotIndex}`;
    setRemovingSlotKey(key);
    try {
      const res = await fetch(
        `/api/themes/${encodeURIComponent(gameCode)}/finals/${encodeURIComponent(
          eventId
        )}/${slotIndex}`,
        { method: 'DELETE' }
      );
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || 'Slot temizlenemedi.');
      }
      await onStateMutated();
      onNotify({
        tone: 'info',
        text: `${eventId} Slot 0${slotIndex} temizlendi.`,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Slot silinemedi.');
    } finally {
      setRemovingSlotKey(null);
    }
  };

  const handleAutoCurateTheme = async () => {
    setAutoCurating(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/themes/${encodeURIComponent(gameCode)}/auto-curate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: autoCuratorMode,
          gameOnlyMode: effectiveGameOnlyMode,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Otomatik küratör çalıştırılamadı.');
      await onStateMutated();
      const rep = data.report as AutoCuratorThemeReport | undefined;
      onNotify({
        tone: data.failures?.length?'error':'success',
        text: `${data.failures?.length?data.failures.length+' işleme hatası. ':''}Aday seçimi: ${rep?.autoFilledCount ?? 0} slot dolduruldu, ${rep?.missingEventIds?.length ?? 0} eksik.`,
        detail: data.failures?.[0] || `Oyun sesi: ${rep?.gameAudioCount ?? 0} · Stok / sentez: ${rep?.stockCount ?? 0} · Aile dışı: ${rep?.outOfFamilyCount ?? 0}`,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Otomatik küratör hatası.');
    } finally {
      setAutoCurating(false);
    }
  };

  const handleToggleGameOnlyMode = async (nextVal: boolean) => {
    setGameOnlyBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/themes/${encodeURIComponent(gameCode)}/game-only-mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameOnlyMode: nextVal }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Mod güncellenemedi.');
      await onStateMutated();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Mod değiştirilemedi.');
    } finally {
      setGameOnlyBusy(false);
    }
  };

  const handleToggleSlotLock = async (
    eventId: SoundEventId,
    slotIndex: 1 | 2 | 3,
    nextLocked: boolean
  ) => {
    const key = `${eventId}:${slotIndex}`;
    setLockBusySlotKey(key);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/themes/${encodeURIComponent(gameCode)}/finals/${encodeURIComponent(
          eventId
        )}/${slotIndex}/lock`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ isLocked: nextLocked }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kilit durumu güncellenemedi.');
      await onStateMutated();
      onNotify({
        tone: 'info',
        text: `${eventId} Slot 0${slotIndex} ${nextLocked ? 'kilitlendi' : 'kilidi açıldı'}.`,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Kilit hatası.');
    } finally {
      setLockBusySlotKey(null);
    }
  };

  const handleRerollSlot = async (eventId: SoundEventId, slotIndex: 1 | 2 | 3) => {
    const key = `${eventId}:${slotIndex}`;
    setRerollBusySlotKey(key);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/themes/${encodeURIComponent(gameCode)}/finals/${encodeURIComponent(
          eventId
        )}/${slotIndex}/reroll`,
        { method: 'POST' }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sonraki en iyi aday bulunamadı.');
      await onStateMutated();
      onNotify({
        tone: 'success',
        text: `${eventId} Slot 0${slotIndex} yeniden seçildi (${data.asset?.candidateId ?? ''}).`,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Yeniden seçme hatası.');
    } finally {
      setRerollBusySlotKey(null);
    }
  };

  const handleFetchOstSliceRecommendations = async () => {
    setOstSliceRecLoading(true);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/catalog/${encodeURIComponent(
          gameCode
        )}/signature-slice-recommendations?eventId=${encodeURIComponent(selectedEventId)}`
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Resmî OST kesit önerileri alınamadı.");
      const list = Array.isArray(data.recommendations)
        ? (data.recommendations as SignatureOstSliceRecommendation[])
        : [];
      setOstSliceRecs(list);
      setOstSliceRecOpen(true);
      if (list.length === 0) {
        onNotify({
          tone: 'info',
          text: `${selectedEventId} için doğrulanmış uzun Sınıf C OST kaydı bulunamadı.`,
        });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'OST kesit önerileri yüklenemedi.');
    } finally {
      setOstSliceRecLoading(false);
    }
  };

  const handleScanControl = async (
    action: 'scan' | 'loadMore' | 'pause' | 'resume' | 'cancel'
  ) => {
    setScanBusyAction(action);
    setActionError(null);
    try {
      if (action === 'pause') {
        await fetch('/api/catalog/scan/pause', { method: 'POST' });
        await onStateMutated();
        return;
      }
      if (action === 'cancel') {
        await fetch('/api/catalog/scan/cancel', { method: 'POST' });
        await onStateMutated();
        return;
      }
      const res = await fetch('/api/catalog/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gameCode,
          loadMore: action === 'loadMore',
          resume: action === 'resume',
          page: action === 'loadMore' ? currentScanPage + 1 : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Tarama başlatılamadı.');
      await onStateMutated();
      const added = data?.addedCount ?? data?.scan?.addedCount ?? 0;
      onNotify({
        tone: 'success',
        text:
          action === 'loadMore'
            ? `Sayfa ${currentScanPage + 1} tarandı: ${added} ek aday eklendi.`
            : `Katalog taraması tamamlandı (${added} yeni aday metadata eklendi).`,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Tarama hatası.');
    } finally {
      setScanBusyAction(null);
    }
  };

  // Keyboard shortcuts for fast curation (2d)
  useEffect(() => {
    if (modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (filteredEvents.length === 0) return;
        e.preventDefault();
        const idx = filteredEvents.findIndex((ev) => ev.id === selectedEventId);
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        const nextIdx =
          idx < 0
            ? 0
            : (idx + delta + filteredEvents.length) % filteredEvents.length;
        onSelectEventId(filteredEvents[nextIdx].id);
        return;
      }

      if (flatVisibleCandidates.length === 0) return;
      const focusedIdx = focusedCandidateId
        ? flatVisibleCandidates.findIndex((item) => item.cand.id === focusedCandidateId)
        : -1;
      const activeItem =
        focusedIdx >= 0 ? flatVisibleCandidates[focusedIdx] : flatVisibleCandidates[0];

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx =
          focusedIdx < 0
            ? 0
            : (focusedIdx + delta + flatVisibleCandidates.length) %
              flatVisibleCandidates.length;
        setFocusedCandidateId(flatVisibleCandidates[nextIdx].cand.id);
        return;
      }

      if (!activeItem) return;

      if (e.code === 'Space') {
        // If user already pressed button natively let Space trigger onTogglePlay cleanly without scroll jump
        e.preventDefault();
        onTogglePlay(
          `cat_${activeItem.cand.id}`,
          getCandidatePreviewUrl(activeItem.cand)
        );
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void handleAssignCandidate(activeItem.cand, activeItem.needsSlice, true);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void handleTogglePreference(activeItem.cand, {
          isFavorite: !activeItem.cand.isFavorite,
        });
      } else if (e.key === 'x' || e.key === 'X') {
        e.preventDefault();
        void handleTogglePreference(activeItem.cand, {
          isRejected: !activeItem.cand.isRejected,
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    filteredEvents,
    flatVisibleCandidates,
    focusedCandidateId,
    handleAssignCandidate,
    handleTogglePreference,
    modalOpen,
    onSelectEventId,
    onTogglePlay,
    selectedEventId,
  ]);

  const scanPercent =
    catalogScan && catalogScan.totalSteps > 0
      ? Math.min(100, Math.round((catalogScan.completedSteps / catalogScan.totalSteps) * 100))
      : 0;

  return (
    <div className="space-y-4">
      {gameCode==='witcher3' ? <WitcherPilot pool={candidates} finals={finals} refresh={onStateMutated} disabled={autoCurating||isScanning} preview={getCandidatePreviewUrl} upload={()=>onOpenManualUpload()} select={onSelectEventId}/> :
        <CompletePack key={gameCode} game={gameCode} finals={finals} refresh={onStateMutated} disabled={autoCurating||isScanning}/>}
      {/* Scan Bar & Adapter Telemetry */}
      <div className="rounded-lg border border-[#212633] bg-[#12151C] px-4 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={scanStartingOrRunning || scanBusyAction !== null}
              onClick={() => void handleScanControl('scan')}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#D99B38] px-3.5 text-xs font-semibold text-[#0B0D11] transition-colors hover:bg-[#E5AE4F] disabled:opacity-50"
            >
              {scanStartingOrRunning ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Radar className="h-3.5 w-3.5" />
              )}
              {scanStartingOrRunning ? 'Kaynaklar Taranıyor...' : 'Tara (Metadata-Önce)'}
            </button>

            <button
              type="button"
              disabled={scanStartingOrRunning || scanBusyAction !== null}
              onClick={() => void handleScanControl('loadMore')}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38] disabled:opacity-50"
            >
              {scanBusyAction === 'loadMore' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              Daha Fazla Yükle (S.{currentScanPage + 1})
            </button>

            {scanStartingOrRunning && !isPausedScan && (
              <button
                type="button"
                onClick={() => void handleScanControl('pause')}
                className="inline-flex h-9 items-center gap-1 rounded-md border border-[#5B4523] bg-[#1F1A12] px-3 text-xs font-medium text-[#F1C97A]"
              >
                <Pause className="h-3.5 w-3.5" />
                Duraklat
              </button>
            )}

            {isPausedScan && (
              <button
                type="button"
                onClick={() => void handleScanControl('resume')}
                className="inline-flex h-9 items-center gap-1 rounded-md border border-[#1E4631] bg-[#0F1A14] px-3 text-xs font-medium text-[#86EFAC]"
              >
                <Play className="h-3.5 w-3.5" />
                Devam Et
              </button>
            )}

            {(scanStartingOrRunning || isPausedScan) && (
              <button
                type="button"
                onClick={() => void handleScanControl('cancel')}
                className="inline-flex h-9 items-center gap-1 rounded-md border border-[#3A2327] bg-[#1A1114] px-3 text-xs font-medium text-[#FCA5A5]"
              >
                <Square className="h-3 w-3 fill-current" />
                İptal
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenSimulator && (
              <button
                type="button"
                onClick={onOpenSimulator}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#D99B38]" />
                Simülatör
              </button>
            )}

            <button
              type="button"
              onClick={onOpenAutoSuggest}
              disabled={candidates.length === 0}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#5B4523] bg-[#1F1A12] px-3 text-xs font-medium text-[#F1C97A] hover:bg-[#2A2216] disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Önerilenleri Uygula
            </button>

            <button
              type="button"
              onClick={() => onOpenManualUpload(selectedEventId)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38]"
            >
              <Upload className="h-3.5 w-3.5" />
              Dosya / Klasör Ekle
            </button>
          </div>
        </div>

        {/* Live Scan Progress & Adapter Cap Readout */}
        {(isScanning || isPausedScan || adapterTelemetry.length > 0 || unreachableSources.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1B202C] pt-2 text-[11px] text-[#8D97AB]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {(isScanning || isPausedScan) && catalogScan && (
                <div className="flex items-center gap-2 text-[#D99B38]">
                  <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[#1C212E]">
                    <div
                      className="h-full bg-[#D99B38] transition-all"
                      style={{ width: `${scanPercent}%` }}
                    />
                  </div>
                  <span className="font-mono-tabular">
                    {catalogScan.currentAdapter ?? 'tarama'} · {scanPercent}% (+
                    {catalogScan.addedCount})
                  </span>
                </div>
              )}

              {adapterTelemetry.length > 0 && (
                <div className="font-mono-tabular flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[#9AA4B8]">
                  {adapterTelemetry.map((a) => (
                    <span key={a.adapterId}>
                      {a.label}: {a.fetchedCount}
                      {a.reportedTotalCount ? `/${a.reportedTotalCount}` : ''}
                      {a.capLabel ? (
                        <span className="ml-1 text-[#E0B36B]">({a.capLabel})</span>
                      ) : null}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {unreachableSources.length > 0 && (
              <button
                type="button"
                onClick={() => setManualLinksOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-[#E0B36B] hover:underline"
              >
                {unreachableSources.length} Korumalı / Elle İndirme Bağlantısı
                {manualLinksOpen ? (
                  <ChevronUp className="h-3 w-3" />
                ) : (
                  <ChevronDown className="h-3 w-3" />
                )}
              </button>
            )}
          </div>
        )}

        {manualLinksOpen && unreachableSources.length > 0 && (
          <div className="grid grid-cols-1 gap-2 border-t border-[#1B202C] pt-2 sm:grid-cols-2">
            {unreachableSources.map((u) => (
              <div
                key={u.id}
                className="flex items-start justify-between gap-2 rounded border border-[#242B3A] bg-[#0E1117] px-3 py-2 text-[11px]"
              >
                <div className="min-w-0">
                  <div className="font-medium text-[#E8ECF2] truncate">{u.sourceName}</div>
                  <div className="text-[#8D97AB] line-clamp-2">{u.reason}</div>
                </div>
                {u.url.startsWith('https://') && (
                  <a
                    href={u.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 text-[#D99B38] hover:underline"
                  >
                    Aç
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Auto-Curator Control Bar & Theme Summary Strip */}
      <div className="rounded-lg border border-[#2B3345] bg-[#10141C] px-4 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Otomatik küratör modu"
              value={autoCuratorMode}
              onChange={(e) => setAutoCuratorMode(e.target.value as AutoCuratorMode)}
              className="h-9 rounded-md border border-[#2B3140] bg-[#0B0D11] px-2.5 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
            >
              <option value="fill_empty">Sadece boş olanları doldur</option>
              <option value="rebuild_all">Hepsini yeniden kur</option>
            </select>

            <button
              type="button"
              disabled={gameCode==='witcher3'||autoCurating || candidates.length === 0}
              onClick={() => void handleAutoCurateTheme()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#D99B38] px-3.5 text-xs font-semibold text-[#0B0D11] transition-colors hover:bg-[#E5AE4F] disabled:opacity-50"
            >
              {autoCurating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" />
              )}
              {gameCode==='witcher3'?'Pilot üst panelde etkin':autoCurating ? 'Kuruluyor...' : 'Temayı otomatik kur'}
            </button>

            <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs text-[#E8ECF2]">
              <input
                type="checkbox"
                checked={effectiveGameOnlyMode}
                disabled={gameOnlyBusy}
                onChange={(e) => void handleToggleGameOnlyMode(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#D99B38]"
              />
              Sadece oyun sesi
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenFamilyPreview && (
              <button
                type="button"
                disabled={finals.length === 0}
                onClick={onOpenFamilyPreview}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#5B4523] bg-[#1F1A12] px-3 text-xs font-semibold text-[#F1C97A] hover:bg-[#2A2216] disabled:opacity-45"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Aile önizlemesi
              </button>
            )}
          </div>
        </div>

        {/* Top Theme Summary Strip */}
        <div className="font-mono-tabular flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[#1C2230] pt-2 text-[11px] text-[#9AA4B8]">
          <span>
            Otomatik dolu: <strong className="text-[#F1F5F9]">{themeSummary.autoFilledCount}</strong>
          </span>
          <span>
            oyun sesi: <strong className="text-[#4ADE80]">{themeSummary.gameAudioCount}</strong>
          </span>
          <span>
            stok / sentez: <strong className="text-[#E0B36B]">{themeSummary.stockCount}</strong>
          </span>
          <span>
            aile dışı:{' '}
            <strong className={themeSummary.outOfFamilyCount > 0 ? 'text-[#F59E0B]' : 'text-[#CBD5E1]'}>
              {themeSummary.outOfFamilyCount}
            </strong>
          </span>
          <span>
            pencere dışı:{' '}
            <strong className={themeSummary.outOfWindowCount > 0 ? 'text-[#F59E0B]' : 'text-[#CBD5E1]'}>
              {themeSummary.outOfWindowCount}
            </strong>
          </span>
          <span>
            mikro nesne:{' '}
            <strong
              className={
                themeSummary.microObjectCount > MAX_MICRO_INTERACTION_OBJECTS
                  ? 'text-[#FCA5A5]'
                  : 'text-[#CBD5E1]'
              }
            >
              {themeSummary.microObjectCount}/{MAX_MICRO_INTERACTION_OBJECTS}
            </strong>
          </span>
          <button
            type="button"
            onClick={() => setMissingListOpen((v) => !v)}
            className={`inline-flex items-center gap-1 ${
              themeSummary.missingEvents.length > 0 ? 'text-[#FCD34D] hover:underline' : 'text-[#4ADE80]'
            }`}
          >
            MISSING: <strong>{themeSummary.missingEvents.length}</strong>
            {themeSummary.missingEvents.length > 0 &&
              (missingListOpen ? (
                <ChevronUp className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              ))}
          </button>
        </div>

        {missingListOpen && themeSummary.missingEvents.length > 0 && (
          <div className="font-mono-tabular flex flex-wrap gap-1.5 border-t border-[#1C2230] pt-2 text-[11px] text-[#9AA4B8]">
            {themeSummary.missingEvents.map((evId) => (
              <button
                key={evId}
                type="button"
                onClick={() => onSelectEventId(evId)}
                className="rounded border border-[#2B3140] bg-[#0B0D11] px-2 py-0.5 text-[#CBD5E1] hover:border-[#D99B38]"
              >
                {evId}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Main 2-Column Single-Page Studio */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[310px_minmax(0,1fr)]">
        {/* LEFT COLUMN: 44-Event Tree */}
        <aside
          aria-label="44 Etkileşim Olayı Ağacı"
          className="flex max-h-[calc(100vh-210px)] flex-col rounded-lg border border-[#212633] bg-[#0E1117]"
        >
          {/* Compact Scope Tabs */}
          <div className="border-b border-[#1D2230] p-2.5 space-y-2">
            <div
              role="group"
              aria-label="Kürasyon kapsamı"
              className="grid grid-cols-3 gap-1 rounded border border-[#212633] bg-[#0B0D11] p-0.5 text-[11px]"
            >
              {(
                [
                  ['ESSENTIAL', 'Temel (10)'],
                  ['PREMIUM', 'Pilot (23)'],
                  ['COMPLETE', 'Tam (39+9)'],
                ] as Array<[CurationScope, string]>
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => onScopeChange(val)}
                  className={`rounded py-1 font-medium transition-colors ${
                    scope === val
                      ? 'bg-[#1F2636] text-[#F1F5F9]'
                      : 'text-[#8D97AB] hover:text-[#E8ECF2]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-[#6B768B]" />
              <input
                type="search"
                aria-label="Olay ağacında ara"
                value={eventSearch}
                onChange={(e) => setEventSearch(e.target.value)}
                placeholder="Olay ara (ui_click, start...)"
                className="h-8 w-full rounded border border-[#242B3A] bg-[#0B0D11] pr-2.5 pl-8 text-xs text-[#E8ECF2] placeholder:text-[#6B768B] focus:border-[#D99B38] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-1 text-[11px]">
              {(
                [
                  ['all', 'Tümü'],
                  ['unassigned', 'Seçilmemiş'],
                  ['empty', 'Boş'],
                  ['signature', 'İmza'],
                  ['micro', 'Mikro'],
                ] as Array<[EventQuickFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setEventQuickFilter(key)}
                  className={`rounded border px-2 py-0.5 transition-colors ${
                    eventQuickFilter === key
                      ? 'border-[#D99B38] bg-[#221B11] text-[#F1C97A]'
                      : 'border-[#212633] bg-[#12151C] text-[#8D97AB] hover:text-[#E8ECF2]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Event Tree List Grouped by 4 Categories */}
          <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-3">
            {filteredEvents.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#7B869B]">
                Filtreye uyan olay bulunamadı.
              </p>
            ) : (
              SOUND_EVENT_GROUPS.map((grp) => {
                const list = eventsByGroup.get(grp.id) ?? [];
                if (list.length === 0) return null;
                return (
                  <div key={grp.id} className="space-y-1">
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#7B869B]">
                      {grp.labelTr}
                    </div>
                    {list.map((ev) => {
                      const isActive = ev.id === selectedEventId;
                      const assignedCount = finalsByEvent.get(ev.id)?.length ?? 0;
                      const candCount = eventCandidateCounts.get(ev.id) ?? 0;
                      const aliasCandCount = ev.fallbackAliasOf
                        ? eventCandidateCounts.get(ev.fallbackAliasOf) ?? 0
                        : 0;
                      const isComplete = assignedCount >= ev.variantCount;
                      const inScope = scopeEventsSet.has(ev.id);

                      const dotColor = isComplete
                        ? 'bg-[#4ADE80]'
                        : candCount > 0
                        ? 'bg-[#D99B38]'
                        : aliasCandCount > 0
                        ? 'bg-[#60A5FA]'
                        : 'bg-[#3A4254]';

                      return (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => onSelectEventId(ev.id)}
                          className={`flex w-full items-center justify-between gap-2 rounded border px-2.5 py-2 text-left transition-colors ${
                            isActive
                              ? 'border-[#D99B38] bg-[#191712] text-[#F1F5F9]'
                              : 'border-transparent bg-transparent text-[#B6C0D2] hover:border-[#212633] hover:bg-[#131720]'
                          } ${!inScope ? 'opacity-65' : ''}`}
                        >
                          <div className="flex min-w-0 items-start gap-2">
                            <span
                              aria-hidden="true"
                              className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dotColor}`}
                            />
                            <div className="min-w-0">
                              <div className="font-mono-tabular truncate text-xs font-medium">
                                {ev.id}
                              </div>
                              <div className="truncate text-[11px] text-[#8D97AB]">
                                {ev.labelTr}
                              </div>
                            </div>
                          </div>

                          <div className="shrink-0 text-right font-mono-tabular">
                            <div
                              className={`text-[11px] font-semibold ${
                                isComplete
                                  ? 'text-[#4ADE80]'
                                  : assignedCount > 0
                                  ? 'text-[#F1C97A]'
                                  : 'text-[#6B768B]'
                              }`}
                            >
                              {assignedCount}/{ev.variantCount}
                            </div>
                            <div className="text-[10px] text-[#7B869B]">
                              {candCount > 0
                                ? `${candCount} aday`
                                : aliasCandCount > 0
                                ? `alias`
                                : 'boş'}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* RIGHT COLUMN: Selected Event Details + Slots + 4-Section Candidate Workspace */}
        <section
          aria-label="Seçili Olay Adayları"
          className="min-w-0 space-y-4 rounded-lg border border-[#212633] bg-[#0E1117] p-4 sm:p-5"
        >
          {/* Selected Event Header */}
          <div className="border-b border-[#1D2230] pb-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#9AA4B8]">
                  <span className="font-mono-tabular font-semibold text-[#D99B38]">
                    {selectedEventSpec.id}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {EVENT_IMPORTANCE_MASTERING[selectedEventSpec.importance].labelTr} (
                    {EVENT_IMPORTANCE_MASTERING[selectedEventSpec.importance].relativeGainDb} dB)
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    Hedef {selectedEventSpec.minPreferredSec}–{selectedEventSpec.maxPreferredSec} s
                  </span>
                  {selectedEventSpec.fallbackAliasOf && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular text-[#93C5FD]">
                        Alias: → {selectedEventSpec.fallbackAliasOf}
                      </span>
                    </>
                  )}
                </div>
                <h2 className="mt-1 text-lg font-semibold text-[#F1F5F9]">
                  {selectedEventSpec.labelTr}
                </h2>
                <p className="mt-0.5 text-xs text-[#8D97AB]">{selectedEventSpec.descriptionTr}</p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {showOstSliceShortcut && (
                  <button
                    type="button"
                    disabled={ostSliceRecLoading}
                    onClick={() => void handleFetchOstSliceRecommendations()}
                    className="inline-flex h-8 items-center gap-1.5 rounded border border-[#5B4523] bg-[#1F1A12] px-2.5 text-xs font-medium text-[#F1C97A] hover:bg-[#2A2216] disabled:opacity-50"
                  >
                    {ostSliceRecLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Music2 className="h-3.5 w-3.5" />
                    )}
                    Resmî OST&apos;den kesit öner
                  </button>
                )}

                <div className="font-mono-tabular text-right text-xs">
                  <div className="font-semibold text-[#F1F5F9]">
                    {assignedFinalsForSelected.length}/{selectedEventSpec.variantCount} Slot Dolu
                  </div>
                  <div className="text-[11px] text-[#7B869B]">
                    {flatVisibleCandidates.length} aday gösteriliyor
                  </div>
                </div>
              </div>
            </div>

            {selectedEventSpec.fallbackAliasOf &&
              assignedFinalsForSelected.length === 0 &&
              (aliasCandidateCount > 0 || aliasFinalCount > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#1E3A5F] bg-[#0E1726] px-3 py-2 text-xs text-[#93C5FD]">
                  <div className="flex items-center gap-2 min-w-0">
                    <Info className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Bilgi: bu olayın alias karşılığı dolu (→{' '}
                      <strong className="font-mono-tabular">{selectedEventSpec.fallbackAliasOf}</strong>)
                      — isterseniz doğrudan ses atayabilir veya Flow oynatıcısının alias eşlemesini
                      kullanabilirsiniz.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      selectedEventSpec.fallbackAliasOf &&
                      onSelectEventId(selectedEventSpec.fallbackAliasOf)
                    }
                    className="font-mono-tabular shrink-0 rounded border border-[#2D5080] bg-[#142238] px-2 py-1 text-[11px] text-[#BFDBFE] hover:border-[#60A5FA]"
                  >
                    → {selectedEventSpec.fallbackAliasOf}
                  </button>
                </div>
              )}

            {ostSliceRecOpen && ostSliceRecs.length > 0 && (
              <div className="rounded-md border border-[#5B4523] bg-[#17130C] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#F1C97A]">
                    <Music2 className="h-3.5 w-3.5" />
                    {selectedEventId} için Resmî OST Kesit Önerileri ({ostSliceRecs.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setOstSliceRecOpen(false)}
                    className="text-[11px] text-[#9AA4B8] hover:text-[#F1F5F9]"
                  >
                    Gizle
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {ostSliceRecs.map((rec) => {
                    const cand = candidatesById.get(rec.candidateId);
                    if (!cand) return null;
                    return (
                      <div
                        key={`${rec.candidateId}-${rec.suggestedStartSec}`}
                        className="flex items-center justify-between gap-2 rounded border border-[#322716] bg-[#0E1117] px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[#F1F5F9]">
                            <span className="font-mono-tabular text-[#D99B38]">
                              {rec.candidateId}
                            </span>{' '}
                            · {rec.candidateTitle}
                          </div>
                          <div className="font-mono-tabular text-[11px] text-[#9AA4B8]">
                            {rec.suggestedStartSec.toFixed(1)}s–{rec.suggestedEndSec.toFixed(1)}s (
                            {rec.sliceDurationSec.toFixed(1)}s) · {rec.labelTr}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            onOpenSliceModal(
                              cand,
                              selectedEventId,
                              nextFreeSlotForSelected,
                              rec.suggestedStartSec,
                              rec.suggestedEndSec
                            )
                          }
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-[#D99B38] px-2.5 text-[11px] font-semibold text-[#0B0D11] hover:bg-[#E5AE4F]"
                        >
                          <Scissors className="h-3 w-3" />
                          Kesit Aç
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Assigned Slots Tray for Current Event (Final Ses Önizlemesi: Mastered vs Raw A/B) */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {Array.from({ length: selectedEventSpec.variantCount }, (_, idx) => {
                const slotNum = (idx + 1) as 1 | 2 | 3;
                const asset = assignedFinalsForSelected.find((f) => f.slotIndex === slotNum);
                const slotKey = `${selectedEventSpec.id}:${slotNum}`;
                if (!asset) {
                  return (
                    <div
                      key={slotNum}
                      className="flex items-center justify-between rounded border border-dashed border-[#272D3D] bg-[#0B0D11] px-3 py-2 text-xs text-[#6B768B]"
                    >
                      <span className="font-mono-tabular">Slot 0{slotNum} — Boş</span>
                    </div>
                  );
                }
                const abMode = slotAbMode[slotKey] ?? 'mastered';
                const rawCand = candidatesById.get(asset.candidateId);
                const masteredUrl = `/api/audio/mastered/${asset.gameCode}/${encodeURIComponent(
                  asset.outputFilename
                )}?v=${asset.sha256??0}`;
                const rawUrl = rawCand
                  ? getCandidatePreviewUrl(rawCand)
                  : `/api/catalog/candidate/${asset.gameCode}/${encodeURIComponent(
                      asset.candidateId
                    )}/audio?mode=preview`;
                const activeUrl = abMode === 'mastered' ? masteredUrl : rawUrl;
                const activePeaks =
                  abMode === 'mastered'
                    ? asset.waveformPeaks
                    : rawCand?.dsp.waveformPeaks && rawCand.dsp.waveformPeaks.length > 0
                    ? rawCand.dsp.waveformPeaks
                    : asset.waveformPeaks;
                const activeDur =
                  abMode === 'mastered'
                    ? asset.verification.measuredDurationSec
                    : rawCand?.dsp.durationSec && rawCand.dsp.durationSec > 0
                    ? rawCand.dsp.durationSec
                    : asset.verification.measuredDurationSec;
                const isShortSource =
                  asset.qualityTag === 'KAYNAK_KISA' ||
                  asset.sourceTooShort ||
                  asset.reviewStatus === 'NEEDS_REVIEW';
                const hasTailCut = Boolean(asset.tailCutDetected || asset.verification.tailCutDetected);
                const slotDurWindow = evaluateDurationWindowStatus(
                  asset.verification.measuredDurationSec,
                  selectedEventSpec.id
                );

                return (
                  <div
                    key={slotNum}
                    className="rounded border border-[#234733] bg-[#0F1813] p-2.5 text-xs space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0">
                        <span className="font-mono-tabular font-semibold text-[#4ADE80]">
                          0{slotNum} · {asset.candidateId}
                        </span>
                        <div className="truncate text-[11px] text-[#E8ECF2]" title={asset.sourceTitle}>
                          {asset.sourceTitle}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <div
                          role="group"
                          aria-label={`${asset.outputFilename} önizleme A/B`}
                          className="inline-flex items-center rounded border border-[#213A2C] bg-[#0B0D11] p-0.5 text-[10px]"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setSlotAbMode((prev) => ({ ...prev, [slotKey]: 'mastered' }))
                            }
                            className={`rounded px-1.5 py-0.5 font-medium ${
                              abMode === 'mastered'
                                ? 'bg-[#D99B38] font-semibold text-[#0B0D11]'
                                : 'text-[#8D97AB] hover:text-[#F1F5F9]'
                            }`}
                          >
                            Mastered
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSlotAbMode((prev) => ({ ...prev, [slotKey]: 'raw' }))
                            }
                            className={`rounded px-1.5 py-0.5 font-medium ${
                              abMode === 'raw'
                                ? 'bg-[#1F2636] font-semibold text-[#F1F5F9]'
                                : 'text-[#8D97AB] hover:text-[#F1F5F9]'
                            }`}
                          >
                            Ham
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={lockBusySlotKey === slotKey}
                          onClick={() =>
                            void handleToggleSlotLock(
                              selectedEventSpec.id,
                              slotNum,
                              !asset.isLocked
                            )
                          }
                          title={
                            asset.isLocked
                              ? 'Kilidi aç'
                              : 'Bu olay için bu sesi kilitle'
                          }
                          aria-label={
                            asset.isLocked
                              ? `${selectedEventSpec.id} Slot 0${slotNum} kilidini aç`
                              : `Bu olay için bu sesi kilitle`
                          }
                          aria-pressed={Boolean(asset.isLocked)}
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded transition-colors ${
                            asset.isLocked
                              ? 'bg-[#2B2212] text-[#F1C97A]'
                              : 'text-[#8D97AB] hover:bg-[#1C2230] hover:text-[#F1F5F9]'
                          }`}
                        >
                          {asset.isLocked ? (
                            <Lock className="h-3.5 w-3.5" />
                          ) : (
                            <Unlock className="h-3.5 w-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          disabled={rerollBusySlotKey === slotKey || Boolean(asset.isLocked)}
                          onClick={() => void handleRerollSlot(selectedEventSpec.id, slotNum)}
                          title="Bu olayı yeniden seç (sonraki en iyi)"
                          aria-label="Bu olayı yeniden seç (sonraki en iyi)"
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#8D97AB] hover:bg-[#1C2230] hover:text-[#D99B38] disabled:opacity-35"
                        >
                          {rerollBusySlotKey === slotKey ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          disabled={asset.isLocked||removingSlotKey === slotKey}
                          onClick={() => void handleRemoveSlot(selectedEventSpec.id, slotNum)}
                          title={`Slot 0${slotNum} kaldır`}
                          aria-label={`${selectedEventSpec.id} Slot 0${slotNum} kaldır`}
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#8D97AB] hover:bg-[#1E1418] hover:text-[#FCA5A5]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {asset.selectionRationale && (
                      <div className="text-[10px] leading-snug text-[#CBD5E1]">
                        {asset.selectionRationale}
                        {asset.scoreBreakdown && (
                          <span className="font-mono-tabular ml-1.5 text-[#9AA4B8]">
                            (K:{asset.scoreBreakdown.identityClass} İ:
                            {asset.scoreBreakdown.eventFunction} Ko:{asset.scoreBreakdown.comfort}{' '}
                            A:{asset.scoreBreakdown.familyFit} T:{asset.scoreBreakdown.technical} ={' '}
                            <strong className="text-[#F1F5F9]">
                              {asset.scoreBreakdown.total}
                            </strong>
                            )
                          </span>
                        )}
                      </div>
                    )}

                    <WaveformPlayer
                      id={abMode === 'mastered' ? `slot_${asset.id}` : `slot_${asset.id}_raw`}
                      label={
                        abMode === 'mastered'
                          ? asset.outputFilename
                          : `${asset.sourceTitle} (Ham)`
                      }
                      audioUrl={activeUrl}
                      peaks={activePeaks}
                      durationSec={activeDur}
                      activeAudioId={activeAudioId}
                      progressRatio={progressRatio}
                      onTogglePlay={onTogglePlay}
                      onSeek={onSeek}
                      compact
                    />

                    <div className="font-mono-tabular flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[#9AA4B8]">
                      <span>{asset.verification.measuredDurationSec.toFixed(2)}s</span>
                      <span aria-hidden="true">·</span>
                      <span>Tepe {asset.verification.peakDbfs.toFixed(1)} dBFS</span>
                      <span aria-hidden="true">·</span>
                      <span>LUFS {asset.verification.perceptualLufsApprox.toFixed(1)}</span>
                      {(() => {
                        const slotIsCMinus =
                          asset.sourceClass === 'C' &&
                          (asset.officialVerified === false ||
                            rawCand?.officialVerified === false ||
                            rawCand?.officialOstVerified === false);
                        const slotIsKenney =
                          asset.gameCode === 'paper' &&
                          isKenneyDigitalPack({
                            sourceName: asset.sourceName,
                            sourceUrl: asset.sourceUrl,
                            sourceTitle: asset.sourceTitle,
                          });
                        const slotFullPref = shouldPreferFullJingleForEvent({
                          eventId: selectedEventSpec.id,
                          durationSec: asset.verification.measuredDurationSec,
                          tailCutDetected: hasTailCut,
                        });
                        return (
                          <>
                            {slotIsCMinus && (
                              <span className="font-semibold text-[#F59E0B]">
                                C-: ticari OST kaydı (yayıncı doğrulanmadı)
                              </span>
                            )}
                            {slotIsKenney && (
                              <span className="font-semibold text-[#F59E0B]">
                                dijital yedek
                              </span>
                            )}
                            {slotFullPref.badgeLabel ? (
                              <span className="text-[#E0B36B]">{slotFullPref.badgeLabel}</span>
                            ) : slotDurWindow.tier === 'outside' && slotDurWindow.badgeText ? (
                              <span className="inline-flex items-center gap-0.5 font-semibold text-[#F59E0B]">
                                <AlertTriangle className="h-2.5 w-2.5" />
                                {slotDurWindow.badgeText}
                              </span>
                            ) : slotDurWindow.tier === 'acceptable' && slotDurWindow.badgeText ? (
                              <span className="text-[#E0B36B]">{slotDurWindow.badgeText}</span>
                            ) : null}
                          </>
                        );
                      })()}
                      {isShortSource && (
                        <span className="inline-flex items-center gap-0.5 font-semibold text-[#FCD34D]">
                          <AlertTriangle className="h-2.5 w-2.5" />
                          KAYNAK_KISA
                        </span>
                      )}
                      {hasTailCut && (
                        <span className="inline-flex items-center gap-0.5 font-semibold text-[#FCA5A5]">
                          <AlertTriangle className="h-2.5 w-2.5" />
                          Decay Kesik
                        </span>
                      )}
                      {asset.isLocked && (
                        <span className="font-semibold text-[#F1C97A]">Kilitli</span>
                      )}
                      {asset.familyStatus === 'out_of_family' && (
                        <span className="font-semibold text-[#F59E0B]">aile dışı</span>
                      )}
                      {asset.stockFallbackNote ? (
                        <span className="font-semibold text-[#E0B36B]">
                          {asset.stockFallbackNote}
                        </span>
                      ) : asset.isStockFallback ? (
                        <span className="font-semibold text-[#E0B36B]">stok</span>
                      ) : null}
                      {(() => {
                        const dupWarn = duplicateWarningsBySlotKey.get(
                          `${asset.gameCode}:${asset.eventId ?? asset.category}:${asset.slotIndex}`
                        );
                        if (!dupWarn) return null;
                        return (
                          <span
                            className="inline-flex items-center gap-0.5 font-semibold text-[#FCD34D]"
                            title={dupWarn.messageTr}
                          >
                            <AlertTriangle className="h-2.5 w-2.5 text-[#D99B38]" />
                            {dupWarn.isOpposingPair
                              ? 'aynı ses karşıt olayda'
                              : 'aynı ses başka olayda da kullanılıyor'}
                          </span>
                        );
                      })()}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* A/B Compare Tray (only when user pins 1-2 candidates) */}
          {compareCandidates.length > 0 && (
            <div className="rounded-md border border-[#3E321D] bg-[#15120D] p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#F1C97A]">
                  <Columns2 className="h-3.5 w-3.5" />
                  A/B Karşılaştırma ({compareCandidates.length}/2)
                </span>
                <button
                  type="button"
                  onClick={() => setCompareIds([])}
                  className="text-[11px] text-[#9AA4B8] hover:text-[#F1F5F9]"
                >
                  Temizle
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {compareCandidates.map((cand, idx) => (
                  <div
                    key={cand.id}
                    className="rounded border border-[#2B2418] bg-[#0E1117] p-2.5 text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="truncate">
                        <span className="font-mono-tabular font-semibold text-[#D99B38]">
                          {idx === 0 ? 'A' : 'B'} · {cand.id}
                        </span>{' '}
                        <span className="text-[#F1F5F9]">{cand.sourceTitle}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setCompareIds((prev) => prev.filter((id) => id !== cand.id))
                        }
                        className="text-[#7B869B] hover:text-[#F1F5F9]"
                        aria-label={`${cand.id} karşılaştırmadan çıkar`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <WaveformPlayer
                      id={`ab_${cand.id}`}
                      label={cand.sourceTitle}
                      audioUrl={getCandidatePreviewUrl(cand)}
                      peaks={cand.dsp.waveformPeaks}
                      durationSec={cand.dsp.durationSec || cand.estimatedDurationSec || 0}
                      activeAudioId={activeAudioId}
                      progressRatio={progressRatio}
                      onTogglePlay={onTogglePlay}
                      onSeek={onSeek}
                      compact
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {actionError && (
            <div className="rounded border border-[#5F2227] bg-[#1C1013] p-3 text-xs text-[#FCA5A5]">
              {actionError}
            </div>
          )}

          {/* Top 3 Candidates Default View */}
          {topThreeCandidates.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1D2230] pb-1.5">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <h3 className="text-xs font-semibold text-[#F1F5F9]">
                    En İyi {topThreeCandidates.length} Aday (Otomatik Küratör Sıralaması)
                  </h3>
                  {totalPoolCountForEvent > topThreeCandidates.length && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = !allCandidatesExpanded;
                        setAllCandidatesExpanded(next);
                        if (next) setShowAllPoolForEvent(true);
                      }}
                      className="rounded border border-[#3B455B] bg-[#161B26] px-2 py-0.5 text-[11px] font-medium text-[#F1C97A] transition-colors hover:border-[#D99B38]"
                    >
                      {allCandidatesExpanded
                        ? 'Diğer adayları gizle'
                        : `Diğer ${totalPoolCountForEvent - topThreeCandidates.length} adayı da göster (${totalPoolCountForEvent})`}
                    </button>
                  )}
                </div>
                <span className="font-mono-tabular text-[11px] text-[#8D97AB]">
                  Kimlik 30 · İşlev 25 · Konfor 20 · Aile 15 · Teknik 10
                </span>
              </div>

              <div className="space-y-2">
                {topThreeCandidates.map(({ cand, score, badges, needsSlice, semanticWarning, evaluation }) => {
                  const durSec =
                    cand.dsp.durationSec > 0 ? cand.dsp.durationSec : cand.estimatedDurationSec ?? 0;
                  const chosenSlot = slotByCandidate[cand.id] ?? nextFreeSlotForSelected;
                  const previewUrl = getCandidatePreviewUrl(cand);
                  const assignedHere = (finalsByCandidateId.get(cand.id) ?? []).filter(
                    (f) => (f.eventId ?? f.category) === selectedEventId
                  );
                  return (
                    <article
                      key={`top_${cand.id}`}
                      className={`rounded-md border p-3.5 transition-colors ${
                        assignedHere.length > 0
                          ? 'border-[#234733] bg-[#101713]'
                          : 'border-[#2B3345] bg-[#131720] hover:border-[#D99B38]'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[#9AA4B8]">
                            <span className="font-mono-tabular font-semibold text-[#D99B38]">
                              {cand.id}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{cand.sourceName}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">
                              {durSec > 0 ? `${durSec.toFixed(2)}s` : 'Süre dinlemede'}
                            </span>
                            {evaluation.familyStatus === 'out_of_family' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-[#F59E0B]">aile dışı</span>
                              </>
                            )}
                            {evaluation.sourceKind === 'stock' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-[#E0B36B]">
                                  {evaluation.stockFallbackNote ?? 'stok'}
                                </span>
                              </>
                            )}
                          </div>
                          <h4 className="mt-0.5 text-sm font-semibold text-[#F1F5F9]">
                            {cand.sourceTitle}
                          </h4>
                          <div className="mt-0.5 text-[11px] text-[#CBD5E1]">
                            {evaluation.rationale}
                          </div>
                          <div className="font-mono-tabular mt-0.5 text-[10px] text-[#9AA4B8]">
                            Kimlik {evaluation.breakdown.identityClass}/30 · İşlev{' '}
                            {evaluation.breakdown.eventFunction}/25 · Konfor{' '}
                            {evaluation.breakdown.comfort}/20 · Aile{' '}
                            {evaluation.breakdown.familyFit}/15 · Teknik{' '}
                            {evaluation.breakdown.technical}/10
                          </div>
                          {(evaluation.excluded || semanticWarning || badges.length > 0) && (
                            <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px]">
                              {evaluation.hardExclusions.map((ex) => (
                                <span
                                  key={ex}
                                  className="inline-flex items-center gap-1 font-medium text-[#FCA5A5]"
                                >
                                  <AlertTriangle className="h-3 w-3 shrink-0" />
                                  {ex}
                                </span>
                              ))}
                              {semanticWarning && !evaluation.hardExclusions.includes(semanticWarning) && (
                                <span className="inline-flex items-center gap-1 font-medium text-[#F59E0B]">
                                  <AlertTriangle className="h-3 w-3 shrink-0" />
                                  {semanticWarning}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <div className="font-mono-tabular text-right text-xs">
                            <span className="text-sm font-semibold text-[#F1F5F9]">{score}</span>
                            <span className="text-[10px] text-[#7B869B]">/100</span>
                          </div>
                          <button
                            type="button"
                            disabled={assigningId === cand.id}
                            onClick={() => void handleAssignCandidate(cand, needsSlice, false)}
                            className="inline-flex h-8 items-center gap-1 rounded bg-[#D99B38] px-3 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F] disabled:opacity-50"
                          >
                            {needsSlice ? <Scissors className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
                            {needsSlice ? 'Parça Seç' : `Seç${selectedEventSpec.variantCount > 1 ? ` (0${chosenSlot})` : ''}`}
                          </button>
                        </div>
                      </div>
                      <div className="mt-2">
                        <WaveformPlayer
                          id={`cat_${cand.id}`}
                          label={cand.sourceTitle}
                          audioUrl={previewUrl}
                          peaks={cand.dsp.waveformPeaks}
                          durationSec={durSec}
                          activeAudioId={activeAudioId}
                          progressRatio={progressRatio}
                          onTogglePlay={onTogglePlay}
                          onSeek={onSeek}
                          compact
                        />
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* Collapsed Full Candidate List Toggle */}
          <div className="flex flex-wrap items-center gap-3 border-t border-[#1D2230] pt-3">
            <button
              type="button"
              aria-expanded={allCandidatesExpanded}
              onClick={() => {
                const next = !allCandidatesExpanded;
                setAllCandidatesExpanded(next);
                if (next) setShowAllPoolForEvent(true);
              }}
              className="flex flex-1 min-w-[200px] items-center justify-between rounded-md border border-[#242B3A] bg-[#12151C] px-3.5 py-2.5 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38]"
            >
              <span>
                Tüm adaylar ({totalPoolCountForEvent})
                {!allCandidatesExpanded && totalPoolCountForEvent > topThreeCandidates.length
                  ? ` — görmek için tıklayın`
                  : ''}
              </span>
              {allCandidatesExpanded ? (
                <ChevronUp className="h-4 w-4 text-[#9AA4B8]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#9AA4B8]" />
              )}
            </button>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#B6C0D2] shrink-0">
              <input
                type="checkbox"
                checked={showAllPoolForEvent}
                onChange={(e) => {
                  setShowAllPoolForEvent(e.target.checked);
                  if (e.target.checked) setAllCandidatesExpanded(true);
                }}
                className="h-3.5 w-3.5 accent-[#D99B38]"
              />
              Tüm havuzu göster ({candidates.length})
            </label>
          </div>

          {allCandidatesExpanded && (
            <div className="space-y-4">
              {/* Filter Strip + Keyboard Shortcuts Legend */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[#6B768B]" />
                    <input
                      type="search"
                      aria-label="Adaylarda ara"
                      value={candidateSearch}
                      onChange={(e) => setCandidateSearch(e.target.value)}
                      placeholder="Başlık veya kaynak ara..."
                      className="h-8 w-52 rounded border border-[#242B3A] bg-[#0B0D11] pr-2.5 pl-8 text-xs text-[#E8ECF2] placeholder:text-[#6B768B] focus:border-[#D99B38] focus:outline-none"
                    />
                  </div>

                  <select
                    aria-label="Kaynak sınıfı filtresi"
                    value={sourceClassFilter}
                    onChange={(e) =>
                      setSourceClassFilter(
                        e.target.value as 'all' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F'
                      )
                    }
                    className="h-8 rounded border border-[#242B3A] bg-[#0B0D11] px-2 text-xs text-[#E8ECF2]"
                  >
                    <option value="all">Tüm sınıflar</option>
                    <option value="A">Sınıf A</option>
                    <option value="B">Sınıf B</option>
                    <option value="C">Sınıf C / C-</option>
                    <option value="D">Sınıf D</option>
                    <option value="E">Sınıf E</option>
                    <option value="F">Sınıf F</option>
                  </select>

                  <select
                    aria-label="Süre penceresi filtresi"
                    value={durationFilter}
                    onChange={(e) =>
                      setDurationFilter(
                        e.target.value as 'all' | 'ideal' | 'acceptable' | 'outside'
                      )
                    }
                    className="h-8 rounded border border-[#242B3A] bg-[#0B0D11] px-2 text-xs text-[#E8ECF2]"
                  >
                    <option value="all">Tüm süreler</option>
                    <option value="ideal">İdeal pencere</option>
                    <option value="acceptable">Kabul</option>
                    <option value="outside">Dışı</option>
                  </select>

                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#B6C0D2]">
                    <input
                      type="checkbox"
                      checked={hideStockGuitarStyle}
                      onChange={(e) => setHideStockGuitarStyle(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#D99B38]"
                    />
                    Tema stok / gitar tarzı sesleri gizle
                  </label>
                </div>

                <div className="font-mono-tabular hidden text-[10px] text-[#6B768B] xl:block">
                  ↑/↓ odak · Space oynat · Enter ata+sonraki · F favori · X reddet · ←/→ olay
                </div>
              </div>

              {actionError && (
                <div className="rounded border border-[#5F2227] bg-[#1C1013] p-3 text-xs text-[#FCA5A5]">
                  {actionError}
                </div>
              )}

              {/* 4-Section Candidate Stream (Never Hides; Sorted Cleanly) */}
              {flatVisibleCandidates.length === 0 ? (
                <div className="rounded-md border border-dashed border-[#272D3D] bg-[#0B0D11] px-5 py-10 text-center space-y-2.5">
                  <p className="text-sm font-medium text-[#CBD5E1]">
                    {candidates.length === 0
                      ? 'Bu temada henüz aday yok.'
                      : `${selectedEventSpec.id} için bu olayda aday bulunamadı: elle yükle / alias kullan`}
                  </p>
                  <p className="text-xs text-[#7B869B]">
                    {candidates.length === 0
                      ? 'Yukarıdan "Tara (Metadata-Önce)" butonuna basın veya yerel dosya/klasör ekleyin.'
                      : 'İsterseniz bu olaya doğrudan dosya yükleyebilir, "Tüm Havuzdan Seç" diyebilir veya varsa alias karşılığına geçebilirsiniz.'}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onOpenManualUpload(selectedEventId)}
                      className="inline-flex h-8 items-center gap-1.5 rounded bg-[#D99B38] px-3 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F]"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Elle Yükle
                    </button>
                    {candidates.length > 0 && !showAllPoolForEvent && (
                      <button
                        type="button"
                        onClick={() => setShowAllPoolForEvent(true)}
                        className="inline-flex h-8 items-center rounded border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38]"
                      >
                        Tüm Havuzdan Seç ({candidates.length} aday)
                      </button>
                    )}
                    {selectedEventSpec.fallbackAliasOf && (
                      <button
                        type="button"
                        onClick={() =>
                          selectedEventSpec.fallbackAliasOf &&
                          onSelectEventId(selectedEventSpec.fallbackAliasOf)
                        }
                        className="font-mono-tabular inline-flex h-8 items-center rounded border border-[#2D5080] bg-[#142238] px-3 text-xs font-medium text-[#BFDBFE] hover:border-[#60A5FA]"
                      >
                        Alias Kullan (→ {selectedEventSpec.fallbackAliasOf})
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-5">
                  {SECTION_ORDER.map((sectionKey) => {
                    const list = groupedSections[sectionKey];
                    if (list.length === 0) return null;
                    const meta = SECTION_META[sectionKey];

                    return (
                      <div key={sectionKey} className="space-y-2.5">
                        <div className="border-b border-[#1D2230] pb-1.5">
                          <div className="flex items-baseline justify-between gap-2">
                            <h3 className="text-xs font-semibold text-[#F1F5F9]">{meta.title}</h3>
                            <span className="font-mono-tabular text-[11px] text-[#8D97AB]">
                              {list.length} aday
                            </span>
                          </div>
                          <p className="text-[11px] text-[#7B869B]">{meta.subtitle}</p>
                        </div>

                        <div className="space-y-2">
                          {list.map(({ cand, score, badges, needsSlice, semanticWarning, evaluation }) => {
                        const reliability = resolveCandidateReliability({
                          originType: cand.originType,
                          sourceClass: cand.sourceClass,
                          sourceName: cand.sourceName,
                          licenseVerified: cand.licenseVerified,
                          explicitBadge: cand.sourceReliabilityBadge,
                          explicitLabel: cand.sourceReliabilityLabel,
                          gameVersion: cand.gameVersion,
                          isSeriesOtherGame: cand.isSeriesOtherGame,
                          officialOstVerified: cand.officialOstVerified,
                          officialOstVerificationReason: cand.officialOstVerificationReason,
                        });
                        const durSec =
                          cand.dsp.durationSec > 0
                            ? cand.dsp.durationSec
                            : cand.estimatedDurationSec ?? 0;
                        const isCMinus =
                          cand.sourceClass === 'C' &&
                          (cand.officialVerified === false || cand.officialOstVerified === false);
                        const isPaperDigitalFallback =
                          cand.gameCode === 'paper' &&
                          isKenneyDigitalPack({
                            sourceName: cand.sourceName,
                            sourceUrl: cand.sourceUrl,
                            sourceTitle: cand.sourceTitle,
                          });
                        const allAssignedForCand = finalsByCandidateId.get(cand.id) ?? [];
                        const assignedSlotsHere = allAssignedForCand.filter(
                          (f) => (f.eventId ?? f.category) === selectedEventId
                        );
                        const fullJingleBadge =
                          badges.find((b) => b.includes('doğal atak/decay korunur')) ??
                          shouldPreferFullJingleForEvent({
                            eventId: selectedEventId,
                            durationSec: durSec,
                            tailCutDetected:
                              assignedSlotsHere.length > 0
                                ? Boolean(
                                    assignedSlotsHere[0].tailCutDetected ||
                                      assignedSlotsHere[0].verification.tailCutDetected
                                  )
                                : undefined,
                          }).badgeLabel;
                        const assignedOtherEvents = allAssignedForCand.filter(
                          (f) => (f.eventId ?? f.category) !== selectedEventId
                        );
                        const isMusicOrLongCand =
                          cand.originType === 'original_soundtrack' ||
                          cand.sourceClass === 'C' ||
                          durSec > 12;
                        const isFocused = focusedCandidateId === cand.id;
                        const inCompare = compareIds.includes(cand.id);
                        const chosenSlot = slotByCandidate[cand.id] ?? nextFreeSlotForSelected;
                        const previewUrl = getCandidatePreviewUrl(cand);
                        const candDurWindow = evaluateDurationWindowStatus(durSec, selectedEventId);

                        return (
                          <article
                            key={cand.id}
                            onClick={() => setFocusedCandidateId(cand.id)}
                            className={`rounded-md border p-3.5 transition-colors ${
                              isFocused
                                ? 'border-[#D99B38] bg-[#141513]'
                                : cand.isRejected
                                ? 'border-[#212530] bg-[#0B0D11] opacity-55'
                                : assignedSlotsHere.length > 0
                                ? 'border-[#234733] bg-[#101713]'
                                : 'border-[#212633] bg-[#12151C] hover:border-[#323A4E]'
                            }`}
                          >
                            {/* Single-Baseline Metadata Row (Zero Pill Clutter) */}
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[#8D97AB]">
                                  <span className="font-mono-tabular font-semibold text-[#D99B38]">
                                    {cand.id}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono-tabular">
                                    Sınıf {isCMinus ? 'C-' : cand.sourceClass ?? 'F'}
                                  </span>
                                  {cand.themeSourceRole === 'primary_organic' && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span
                                        className="text-[#86EFAC]"
                                        title={cand.organicEvidence ?? 'Doğrulanmış organik kayıt'}
                                      >
                                        Organik Referans / Birincil Tema Kaynağı
                                      </span>
                                    </>
                                  )}
                                  {isPaperDigitalFallback && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-[#F59E0B]">
                                        Dijital arayüz sesi, organik değil · dijital yedek
                                      </span>
                                    </>
                                  )}
                                  <span aria-hidden="true">·</span>
                                  <span>{cand.sourceName}</span>
                                  {cand.gameVersion && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-[#E0B36B]">{cand.gameVersion}</span>
                                    </>
                                  )}
                                  <span aria-hidden="true">·</span>
                                  <span
                                    className={
                                      isCMinus || !cand.licenseVerified
                                        ? 'text-[#F59E0B]'
                                        : 'text-[#A7B2C6]'
                                    }
                                    title={cand.licenseUrl ? `${cand.licenseInfo} · ${cand.licenseUrl}` : cand.licenseInfo}
                                  >
                                    {isCMinus
                                      ? 'C-: ticari OST kaydı (yayıncı doğrulanmadı)'
                                      : reliability.label}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono-tabular">
                                    {durSec > 0 ? `${durSec.toFixed(1)}s` : 'Süre dinlemede'} ·{' '}
                                    {(cand.sourceFormat ?? cand.magicFormat ?? 'ses').toUpperCase()}
                                  </span>
                                  {cand.isPreview && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-[#9AA4B8]">Önizleme</span>
                                    </>
                                  )}
                                </div>

                                <div className="mt-1 flex flex-wrap items-center gap-2">
                                  <h4 className="text-sm font-semibold text-[#F1F5F9]">
                                    {cand.sourceTitle}
                                  </h4>
                                  {cand.isFavorite && (
                                    <span className="text-[11px] font-medium text-[#D99B38]">
                                      Favori
                                    </span>
                                  )}
                                  {cand.isRejected && (
                                    <span className="text-[11px] font-medium text-[#FCA5A5]">
                                      Reddedildi
                                    </span>
                                  )}
                                  {needsSlice ? (
                                    <span className="text-[11px] font-medium text-[#E0B36B]">
                                      Parça seçimi gerekli
                                    </span>
                                  ) : fullJingleBadge ? (
                                    <span className="text-[11px] font-medium text-[#E0B36B]">
                                      {fullJingleBadge}
                                    </span>
                                  ) : candDurWindow.tier === 'outside' && candDurWindow.badgeText ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#F59E0B]">
                                      <AlertTriangle className="h-3 w-3 shrink-0" />
                                      {candDurWindow.badgeText}
                                    </span>
                                  ) : candDurWindow.tier === 'acceptable' && candDurWindow.badgeText ? (
                                    <span className="text-[11px] font-medium text-[#E0B36B]">
                                      {candDurWindow.badgeText}
                                    </span>
                                  ) : candDurWindow.tier === 'ideal' ? (
                                    <span className="text-[11px] font-medium text-[#4ADE80]">
                                      İdeal pencere
                                    </span>
                                  ) : null}
                                  {cand.vocalStatus === 'vocal' && (
                                    <span
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#F59E0B]"
                                      title={cand.vocalReason}
                                    >
                                      <AlertTriangle className="h-3 w-3 shrink-0" />
                                      Vokalli
                                    </span>
                                  )}
                                  {cand.vocalStatus === 'possible_vocal' && (
                                    <span
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#F59E0B]"
                                      title={cand.vocalReason}
                                    >
                                      <AlertTriangle className="h-3 w-3 shrink-0" />
                                      Vokal olabilir
                                    </span>
                                  )}
                                  {cand.vocalStatus === 'instrumental' && isMusicOrLongCand && (
                                    <span className="text-[11px] font-medium text-[#4ADE80]">
                                      Enstrümantal
                                    </span>
                                  )}
                                  {isMusicOrLongCand &&
                                    (!cand.vocalStatus || cand.vocalStatus === 'unknown') && (
                                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#E0B36B]">
                                        <AlertTriangle className="h-3 w-3 shrink-0" />
                                        vokal durumu bilinmiyor, dinleyerek kontrol et
                                      </span>
                                    )}
                                  {evaluation.familyStatus === 'out_of_family' && (
                                    <span className="text-[11px] font-medium text-[#F59E0B]">
                                      aile dışı
                                    </span>
                                  )}
                                  {evaluation.sourceKind === 'stock' && (
                                    <span className="text-[11px] font-medium text-[#E0B36B]">
                                      {evaluation.stockFallbackNote ?? 'stok'}
                                    </span>
                                  )}
                                  {evaluation.hardExclusions.map((ex) => (
                                    <span
                                      key={ex}
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#FCA5A5]"
                                    >
                                      <AlertTriangle className="h-3 w-3 shrink-0" />
                                      {ex}
                                    </span>
                                  ))}
                                  {semanticWarning && !evaluation.hardExclusions.includes(semanticWarning) && (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#F59E0B]">
                                      <AlertTriangle className="h-3 w-3 shrink-0" />
                                      {semanticWarning}
                                    </span>
                                  )}
                                  {assignedOtherEvents.length > 0 && (
                                    <span
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#FCD34D]"
                                      title={`Başka olaylarda atanmış: ${assignedOtherEvents
                                        .map((f) => `${f.eventId ?? f.category}_0${f.slotIndex}`)
                                        .join(', ')}`}
                                    >
                                      <AlertTriangle className="h-3 w-3 shrink-0 text-[#D99B38]" />
                                      aynı ses başka olayda da kullanılıyor
                                    </span>
                                  )}
                                  {assignedSlotsHere.length > 0 && (
                                    <span className="font-mono-tabular text-[11px] font-medium text-[#4ADE80]">
                                      Seçili (
                                      {assignedSlotsHere
                                        .map((f) => `0${f.slotIndex}`)
                                        .join(', ')}
                                      )
                                    </span>
                                  )}
                                </div>
                                <div className="font-mono-tabular mt-0.5 text-[10px] text-[#9AA4B8]">
                                  K:{evaluation.breakdown.identityClass}/30 · İ:
                                  {evaluation.breakdown.eventFunction}/25 · Ko:
                                  {evaluation.breakdown.comfort}/20 · A:
                                  {evaluation.breakdown.familyFit}/15 · T:
                                  {evaluation.breakdown.technical}/10 · {evaluation.rationale}
                                </div>
                              </div>

                              <div className="font-mono-tabular shrink-0 text-right text-xs">
                                <span className="font-semibold text-[#F1F5F9]">{score}</span>
                                <span className="text-[10px] text-[#7B869B]">/100</span>
                              </div>
                            </div>

                            {/* Waveform Lazy Audio Preview */}
                            <div className="mt-2.5">
                              <WaveformPlayer
                                id={`cat_${cand.id}`}
                                label={cand.sourceTitle}
                                audioUrl={previewUrl}
                                peaks={cand.dsp.waveformPeaks}
                                durationSec={durSec}
                                activeAudioId={activeAudioId}
                                progressRatio={progressRatio}
                                onTogglePlay={(id, url) => {
                                  setFocusedCandidateId(cand.id);
                                  onTogglePlay(id, url);
                                }}
                                onSeek={onSeek}
                                compact
                              />
                            </div>

                            {/* Action Row */}
                            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#1A1F2B] pt-2.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {selectedEventSpec.variantCount > 1 && (
                                  <div
                                    role="group"
                                    aria-label={`${cand.id} hedef slot seçimi`}
                                    className="inline-flex h-8 items-center rounded border border-[#2B3140] bg-[#0B0D11] p-0.5"
                                  >
                                    {([1, 2, 3] as const).map((s) => (
                                      <button
                                        key={s}
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setSlotByCandidate((prev) => ({
                                            ...prev,
                                            [cand.id]: s,
                                          }));
                                        }}
                                        className={`font-mono-tabular h-6.5 rounded px-1.5 text-[11px] transition-colors ${
                                          chosenSlot === s
                                            ? 'bg-[#D99B38] font-semibold text-[#0B0D11]'
                                            : 'text-[#9AA4B8] hover:text-[#F1F5F9]'
                                        }`}
                                      >
                                        0{s}
                                      </button>
                                    ))}
                                  </div>
                                )}

                                {needsSlice ? (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenSliceModal(cand, selectedEventId, chosenSlot);
                                    }}
                                    className="inline-flex h-8 items-center gap-1.5 rounded bg-[#D99B38] px-3 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F]"
                                  >
                                    <Scissors className="h-3.5 w-3.5" />
                                    Parça Seç ve Ata
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      disabled={assigningId === cand.id}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleAssignCandidate(cand, false, false);
                                      }}
                                      className="inline-flex h-8 items-center gap-1.5 rounded bg-[#D99B38] px-3 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F] disabled:opacity-50"
                                    >
                                      {assigningId === cand.id ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <Check className="h-3.5 w-3.5" />
                                      )}
                                      {selectedEventSpec.variantCount > 1
                                        ? `Seç (0${chosenSlot})`
                                        : 'Seç'}
                                    </button>

                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenSliceModal(cand, selectedEventId, chosenSlot);
                                      }}
                                      className="inline-flex h-8 items-center gap-1 rounded border border-[#2B3140] bg-[#161A23] px-2.5 text-xs text-[#CBD5E1] hover:border-[#D99B38]"
                                    >
                                      <Scissors className="h-3 w-3" />
                                      Kırp
                                    </button>
                                  </>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={prefBusyId === cand.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleTogglePreference(cand, {
                                      isFavorite: !cand.isFavorite,
                                    });
                                  }}
                                  aria-pressed={Boolean(cand.isFavorite)}
                                  className={`inline-flex h-8 items-center gap-1 rounded border px-2.5 text-xs transition-colors ${
                                    cand.isFavorite
                                      ? 'border-[#D99B38] bg-[#221B11] text-[#F1C97A]'
                                      : 'border-[#2B3140] bg-[#161A23] text-[#9AA4B8] hover:text-[#F1F5F9]'
                                  }`}
                                >
                                  <Heart
                                    className={`h-3 w-3 ${cand.isFavorite ? 'fill-current' : ''}`}
                                  />
                                  Favori
                                </button>

                                <button
                                  type="button"
                                  disabled={prefBusyId === cand.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleTogglePreference(cand, {
                                      isRejected: !cand.isRejected,
                                    });
                                  }}
                                  aria-pressed={Boolean(cand.isRejected)}
                                  className={`inline-flex h-8 items-center gap-1 rounded border px-2.5 text-xs transition-colors ${
                                    cand.isRejected
                                      ? 'border-[#5F2227] bg-[#241114] text-[#FCA5A5]'
                                      : 'border-[#2B3140] bg-[#161A23] text-[#9AA4B8] hover:text-[#FCA5A5]'
                                  }`}
                                >
                                  <X className="h-3 w-3" />
                                  Reddet
                                </button>

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setCompareIds((prev) =>
                                      prev.includes(cand.id)
                                        ? prev.filter((id) => id !== cand.id)
                                        : [...prev.slice(-1), cand.id]
                                    );
                                  }}
                                  aria-pressed={inCompare}
                                  className={`inline-flex h-8 items-center gap-1 rounded border px-2.5 text-xs transition-colors ${
                                    inCompare
                                      ? 'border-[#5B4523] bg-[#1F1A12] text-[#F1C97A]'
                                      : 'border-[#2B3140] bg-[#161A23] text-[#9AA4B8] hover:text-[#F1F5F9]'
                                  }`}
                                >
                                  <Columns2 className="h-3 w-3" />
                                  A/B
                                </button>

                                {cand.sourceUrl.startsWith('https://') && (
                                  <a
                                    href={cand.sourceUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="inline-flex h-8 items-center gap-1 px-2 text-xs text-[#8D97AB] hover:text-[#F1F5F9]"
                                  >
                                    Kaynak
                                    <ExternalLink className="h-3 w-3" />
                                  </a>
                                )}
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
