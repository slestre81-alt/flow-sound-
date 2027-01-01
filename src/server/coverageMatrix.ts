import { GAME_THEMES, GAME_THEME_MAP } from '../shared/themes';
import { CURATION_SCOPES, SOUND_EVENTS, SOUND_EVENT_MAP } from '../shared/taxonomy';
import {
  areOpposingEvents,
  classifyCandidateCatalogSection,
  evaluateAutoSelectEligibility,
  evaluateDurationWindowStatus,
} from '../shared/rules';
import {
  SIGNATURE_OST_EVENTS,
  compareCandidatesForEvent,
  evaluateMatrixCandidateFit,
  getEventTargetThreshold,
  inferMatchingEventsForCandidate,
  scoreCandidateSuggestion,
} from '../shared/soundDictionary';
import type {
  CandidateAudio,
  CoverageMatrixCell,
  CoverageMatrixResponse,
  CoverageMatrixThemeSummary,
  CoverageSourceBreakdown,
  CurationScope,
  GameCode,
  SoundEventId,
  ThemeWorkspaceState,
} from '../shared/types';

function candidateMatchesEvent(cand: CandidateAudio, eventId: SoundEventId): boolean {
  if (cand.targetEventHint === eventId) return true;
  if (Array.isArray(cand.matchedEventIds) && cand.matchedEventIds.includes(eventId)) return true;
  if (!cand.targetEventHint || cand.targetEventHint === 'auto') {
    if (eventId === 'start' && cand.targetCategoryHint === 'start') return true;
    if (eventId === 'end' && cand.targetCategoryHint === 'end') return true;
  }
  return false;
}

function buildNotFoundReason(
  gameCode: GameCode,
  eventId: SoundEventId,
  manualLinks: number
): string {
  if (gameCode === 'gta6') {
    return manualLinks > 0
      ? `GTA VI henüz yayınlanmadığından resmi oyun sesi yok (${manualLinks} elle bağlantı mevcut).`
      : 'GTA VI henüz yayınlanmadığından resmi oyun UI/SFX bulunamadı.';
  }
  if (manualLinks > 0) {
    return `Otomatik indirilebilir ses bulunamadı; yalnızca ${manualLinks} adet elle indirme bağlantısı (403/login/robots korumalı kaynak) var.`;
  }
  if (gameCode === 'rdr2' && SOUND_EVENT_MAP[eventId].group === 'micro_ui') {
    return 'RDR2 kamuya açık arşivlerde ham mikro UI SFX bulunamadı (yalnızca olay adları ve OST/Soundboard var).';
  }
  if (gameCode === 'ds2' && SOUND_EVENT_MAP[eventId].group === 'micro_ui') {
    return 'Death Stranding 2 ham UI arşivi kamuya açık kaynaklarda bulunamadı (yerel Decima çıkarımı veya stok gerekli).';
  }
  return 'Taranan açık kaynaklarda bu olayın süre penceresine uyan doğrulanmış ses bulunamadı.';
}

export function buildCoverageMatrix(
  themesState: Record<GameCode, ThemeWorkspaceState>
): CoverageMatrixResponse {
  const themeCodes = GAME_THEMES.map((t) => t.code);
  const summaries = {} as Record<GameCode, CoverageMatrixThemeSummary>;

  // Pre-index each candidate's duration-fitting events strictly via evaluateMatrixCandidateFit
  const themeMatchedMap = new Map<GameCode, Map<SoundEventId, CandidateAudio[]>>();

  for (const gc of themeCodes) {
    const ws = themesState[gc];
    const eventBuckets = new Map<SoundEventId, CandidateAudio[]>();
    for (const ev of SOUND_EVENTS) {
      eventBuckets.set(ev.id, []);
    }

    for (const cand of ws?.candidates ?? []) {
      if (cand.status === 'error') continue;
      let matched = cand.matchedEventIds && cand.matchedEventIds.length > 0 ? cand.matchedEventIds : undefined;
      if (!matched || matched.length === 0) {
        const inferred = inferMatchingEventsForCandidate({
          title: cand.sourceTitle,
          tags: cand.matchedKeywords,
          durationSec: cand.dsp?.durationSec || cand.estimatedDurationSec,
          gameCode: gc,
          explicitEventHint: cand.targetEventHint,
          originType: cand.originType,
        });
        matched = inferred.matchedEvents;
      }

      const candidateEventIds = new Set<SoundEventId>(matched);
      if (cand.targetEventHint && cand.targetEventHint !== 'auto') {
        candidateEventIds.add(cand.targetEventHint);
      }

      for (const evId of candidateEventIds) {
        // Rule 2a: Count candidate ONLY if duration fits this event's acceptance window
        // (>15s OST/archive fits ONLY SIGNATURE_OST_EVENTS as "parça seçimi gerekli")
        const fit = evaluateMatrixCandidateFit(cand, evId);
        if (!fit.fits) continue;
        eventBuckets.get(evId)?.push(cand);
      }
    }

    themeMatchedMap.set(gc, eventBuckets);

    // Compute per-theme source totals (re-verify series match so DS1/RDR1/old GTA never leak into gameOwn)
    const allCands = (ws?.candidates ?? []).filter((c) => c.status !== 'error');
    let gameOwnTotal = 0;
    let otherGameCount = 0;
    let ostCount = 0;
    let uiSfxCount = 0;
    let soundboardCount = 0;
    let stockCount = 0;

    const resolveSection = (c: CandidateAudio) => {
      if (c.isSeriesOtherGame || c.catalogSection === 'franchise_other_game') {
        return 'franchise_other_game' as const;
      }
      return classifyCandidateCatalogSection({
        originType: c.originType,
        sourceClass: c.sourceClass,
        sourceName: c.sourceName,
        sourceReliabilityBadge: c.sourceReliabilityBadge,
        gameCode: gc,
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
    };

    for (const c of allCands) {
      const section = resolveSection(c);
      if (section === 'game_own') {
        gameOwnTotal++;
        if (c.originType === 'original_soundtrack' || c.sourceClass === 'C') {
          ostCount++;
        } else {
          uiSfxCount++;
        }
      } else if (section === 'franchise_other_game') {
        otherGameCount++;
      } else if (section === 'community_soundboard') {
        soundboardCount++;
      } else {
        stockCount++;
      }
    }

    summaries[gc] = {
      gameCode: gc,
      themeName: GAME_THEME_MAP[gc].name,
      totalEvents: SOUND_EVENTS.length,
      coreEvents: 35,
      coveredCoreCount: 0,
      coveredAllCount: 0,
      emptyCoreCount: 0,
      sufficientCount: 0,
      sufficientGameCount: 0,
      sufficientStockOnlyCount: 0,
      insufficientCount: 0,
      aliasCoveredCount: 0,
      notFoundCount: 0,
      idealWindowEventsCount: 0,
      selectedSlotTotal: ws?.finals.length ?? 0,
      requiredCoreSlots: CURATION_SCOPES.COMPLETE.targetFileCountPerTheme,
      sourceTotals: {
        gameOwn: gameOwnTotal,
        otherGame: otherGameCount,
        soundboard: soundboardCount,
        stock: stockCount,
        manualLinks: ws?.unreachableSources.length ?? 0,
      },
      totalCandidates: allCands.length,
      gameOwnTotal,
      otherGameCount,
      ostCount,
      uiSfxCount,
      soundboardCount,
      stockCount,
      sourceTotalsByAdapter: ws?.catalogScan?.sourceTotalsByAdapter,
    };
  }

  const rows: CoverageMatrixResponse['rows'] = SOUND_EVENTS.map((ev) => {
    const threshold = getEventTargetThreshold(ev.id);
    const cells = {} as Record<GameCode, CoverageMatrixCell>;

    for (const gc of themeCodes) {
      const ws = themesState[gc];
      const themeBuckets = themeMatchedMap.get(gc);
      const bucket = themeBuckets?.get(ev.id) ?? [];
      const breakdown: CoverageSourceBreakdown = {
        gameOwn: 0,
        otherGame: 0,
        soundboard: 0,
        stock: 0,
        manualLinks: 0,
      };

      for (const u of ws?.unreachableSources ?? []) {
        if (!u.suggestedEventIds || u.suggestedEventIds.includes(ev.id)) {
          breakdown.manualLinks++;
        }
      }

      let bestCandidate: CandidateAudio | undefined;
      let bestScore = -1;
      let bestReadyDurationSec: number | undefined;
      let bestReadyWeight = -1;
      let bestBadges: string[] = [];
      let needsSliceCount = 0;
      let idealWindowCount = 0;

      for (const cand of bucket) {
        const section =
          cand.isSeriesOtherGame || cand.catalogSection === 'franchise_other_game'
            ? 'franchise_other_game'
            : classifyCandidateCatalogSection({
                originType: cand.originType,
                sourceClass: cand.sourceClass,
                sourceName: cand.sourceName,
                sourceReliabilityBadge: cand.sourceReliabilityBadge,
                gameCode: gc,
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
        if (section === 'game_own') breakdown.gameOwn++;
        else if (section === 'franchise_other_game') breakdown.otherGame++;
        else if (section === 'community_soundboard') breakdown.soundboard++;
        else breakdown.stock++;

        const fit = evaluateMatrixCandidateFit(cand, ev.id);
        if (fit.needsSlice) needsSliceCount++;
        if (fit.durationSec !== undefined && evaluateDurationWindowStatus(fit.durationSec, ev.id).tier === 'ideal') {
          idealWindowCount++;
        }

        const scored = scoreCandidateSuggestion(cand, ev.id);
        const sortWeight =
          scored.score +
          (section === 'game_own' ? 100 : section === 'franchise_other_game' ? 20 : 0) -
          (scored.semanticWarning ? 25 : 0);
        if (sortWeight > bestScore) {
          bestScore = sortWeight;
          bestCandidate = cand;
          bestBadges = [...scored.badges];
        }
        // "En iyi süre" strictly uses fitting ready candidates (<=15s, !needsSlice) with known duration
        if (fit.fits && !fit.needsSlice && fit.durationSec !== undefined && sortWeight > bestReadyWeight) {
          bestReadyWeight = sortWeight;
          bestReadyDurationSec = fit.durationSec;
        }
      }

      if (needsSliceCount > 0 && !bestBadges.some((b) => b.includes('Parça seçimi gerekli'))) {
        bestBadges.unshift(`Parça seçimi gerekli (${needsSliceCount} uzun OST)`);
      }

      const selectedSlotCount = (ws?.finals ?? []).filter(
        (f) => (f.eventId ?? f.category) === ev.id
      ).length;

      const candidateCount = bucket.length;
      const aliasTarget = ev.fallbackAliasOf;
      const aliasBucketCount = aliasTarget ? (themeBuckets?.get(aliasTarget)?.length ?? 0) : 0;

      let status: CoverageMatrixCell['status'];
      let aliasTargetEventId: SoundEventId | undefined;
      let aliasStatusLabelTr: string | undefined;

      const sum = summaries[gc];
      if (candidateCount === 0) {
        if (aliasTarget && aliasBucketCount > 0) {
          status = 'ALİAS İLE DOLU';
          aliasTargetEventId = aliasTarget;
          aliasStatusLabelTr = `ALİAS İLE DOLU (→${aliasTarget})`;
          sum.aliasCoveredCount++;
          sum.coveredAllCount++;
          if (!ev.optional) sum.coveredCoreCount++;
        } else {
          status = 'BULUNAMADI';
          sum.notFoundCount++;
          if (!ev.optional) sum.emptyCoreCount++;
        }
      } else {
        sum.coveredAllCount++;
        if (!ev.optional) sum.coveredCoreCount++;
        if (candidateCount < threshold) {
          status = 'YETERSİZ';
          sum.insufficientCount++;
        } else if (breakdown.gameOwn > 0) {
          status = 'YETERLİ (oyun sesi)';
          sum.sufficientGameCount++;
          sum.sufficientCount++;
        } else {
          status = 'YETERLİ (yalnızca stok/soundboard)';
          sum.sufficientStockOnlyCount++;
          sum.sufficientCount++;
        }
      }

      if (idealWindowCount > 0) {
        sum.idealWindowEventsCount = (sum.idealWindowEventsCount ?? 0) + 1;
      }

      const isAliasCovered = status === 'ALİAS İLE DOLU';
      cells[gc] = {
        eventId: ev.id,
        gameCode: gc,
        group: ev.group,
        importance: ev.importance,
        optional: Boolean(ev.optional),
        candidateCount,
        needsSliceCount,
        idealWindowCount,
        targetThreshold: threshold,
        selectedSlotCount,
        requiredSlotCount: ev.variantCount,
        status,
        aliasTargetEventId,
        aliasStatusLabelTr,
        isAliasCovered,
        aliasBadgeText: isAliasCovered ? 'alias dolu' : undefined,
        reasonTr:
          status === 'BULUNAMADI'
            ? buildNotFoundReason(gc, ev.id, breakdown.manualLinks)
            : aliasStatusLabelTr,
        sourceBreakdown: breakdown,
        bestCandidateId: bestCandidate?.id,
        bestCandidateTitle: bestCandidate?.sourceTitle,
        bestDurationSec:
          typeof bestReadyDurationSec === 'number' && Number.isFinite(bestReadyDurationSec)
            ? Math.round(bestReadyDurationSec * 100) / 100
            : undefined,
        bestBadges,
      };
    }

    return {
      eventId: ev.id,
      labelTr: ev.labelTr,
      group: ev.group,
      importance: ev.importance,
      optional: Boolean(ev.optional),
      targetThreshold: threshold,
      cells,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    eventCount: SOUND_EVENTS.length,
    coreEventCount: 35,
    themes: themeCodes,
    summaries,
    rows,
  };
}

export interface AutoSuggestPick {
  eventId: SoundEventId;
  variantIndex: 1 | 2 | 3;
  candidateId: string;
  candidateTitle: string;
  score: number;
  badges: string[];
  isSoundtrackSlice: boolean;
}

export interface AutoSuggestNeedsSliceItem {
  eventId: SoundEventId;
  candidateId: string;
  candidateTitle: string;
  durationSec: number;
  score: number;
  status: 'parça seçimi gerekli';
  badges: string[];
}

/**
 * Rule 2 & Rule 5 (ÖNERİ KURALI — Aşama 1b):
 * - Selects ready auto-assignments ONLY from short, acceptance-window-fitting `game_own` (A/B/C) candidates (`dur <= 15s`).
 * - Long OST/archive files (`> 15s`) are NEVER auto-assigned as "selected"; they are returned in `needsSliceSuggestions`
 *   with `status: 'parça seçimi gerekli'` so the user opens the Soundtrack Slice Selector!
 * - Soundboard & Stock candidates are NEVER auto-selected.
 */
export function computeRecommendedSelectionsForTheme(
  workspace: ThemeWorkspaceState,
  scope: CurationScope = workspace.selectedScope ?? 'PREMIUM',
  includeOptional = false
): {
  picks: AutoSuggestPick[];
  needsSliceSuggestions: AutoSuggestNeedsSliceItem[];
  skippedAlreadyFilled: number;
  emptyNoGameOwnEvents: SoundEventId[];
} {
  const scopeEventIds = new Set<SoundEventId>(
    includeOptional
      ? [...CURATION_SCOPES[scope].eventIds, ...CURATION_SCOPES[scope].optionalEventIds]
      : CURATION_SCOPES[scope].eventIds
  );

  const picks: AutoSuggestPick[] = [];
  const needsSliceSuggestions: AutoSuggestNeedsSliceItem[] = [];
  const emptyNoGameOwnEvents: SoundEventId[] = [];
  let skippedAlreadyFilled = 0;

  // Global uniqueness across ALL events/slots in the theme (seeded from existing finals)
  const usedCandidateIdsAcrossTheme = new Set<string>(
    workspace.finals.map((f) => f.candidateId)
  );
  const usedCandidateIdsInSliceSuggestions = new Set<string>(
    workspace.finals.map((f) => f.candidateId)
  );
  const eventsByCandidateId = new Map<string, Set<SoundEventId>>();
  for (const f of workspace.finals) {
    const evId: SoundEventId = f.eventId ?? f.category;
    const s = eventsByCandidateId.get(f.candidateId) ?? new Set<SoundEventId>();
    s.add(evId);
    eventsByCandidateId.set(f.candidateId, s);
  }
  const hasOpposingUse = (candId: string, eventId: SoundEventId): boolean => {
    const existing = eventsByCandidateId.get(candId);
    if (!existing) return false;
    for (const otherEv of existing) {
      if (areOpposingEvents(otherEv, eventId)) return true;
    }
    return false;
  };
  const markCandidateUsed = (candId: string, eventId: SoundEventId) => {
    usedCandidateIdsAcrossTheme.add(candId);
    const s = eventsByCandidateId.get(candId) ?? new Set<SoundEventId>();
    s.add(eventId);
    eventsByCandidateId.set(candId, s);
  };

  for (const ev of SOUND_EVENTS) {
    if (!scopeEventIds.has(ev.id)) continue;

    const existingSlots = new Set<number>(
      workspace.finals
        .filter((f) => (f.eventId ?? f.category) === ev.id)
        .map((f) => f.slotIndex)
    );

    const openSlots: Array<1 | 2 | 3> = [];
    for (let s = 1; s <= ev.variantCount; s++) {
      if (existingSlots.has(s)) {
        skippedAlreadyFilled++;
      } else {
        openSlots.push(s as 1 | 2 | 3);
      }
    }
    if (openSlots.length === 0) continue;

    const allGameOwn = workspace.candidates
      .filter((c) => {
        if (
          c.isRejected ||
          c.status === 'error' ||
          c.status === 'rejected_pass1' ||
          c.status === 'rejected_pass2'
        ) {
          return false;
        }
        const resolvedSection =
          c.isSeriesOtherGame || c.catalogSection === 'franchise_other_game'
            ? 'franchise_other_game'
            : classifyCandidateCatalogSection({
                originType: c.originType,
                sourceClass: c.sourceClass,
                sourceName: c.sourceName,
                sourceReliabilityBadge: c.sourceReliabilityBadge,
                gameCode: workspace.gameCode,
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
        const sectionEligible = evaluateAutoSelectEligibility({
          originType: c.originType,
          sourceClass: c.sourceClass,
          sourceName: c.sourceName,
          sourceReliabilityBadge: c.sourceReliabilityBadge,
          gameCode: workspace.gameCode,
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
          catalogSection: resolvedSection,
          licenseVerified: c.licenseVerified,
          licenseInfo: c.licenseInfo,
          vocalStatus: c.vocalStatus,
          eventId: ev.id,
        });
        if (!sectionEligible) return false;
        return candidateMatchesEvent(c, ev.id);
      })
      .map((c) => ({
        candidate: c,
        fit: evaluateMatrixCandidateFit(c, ev.id),
        scored: scoreCandidateSuggestion(c, ev.id),
      }))
      .sort((a, b) =>
        compareCandidatesForEvent(
          {
            durationFits: a.fit.fits,
            sourceClass: a.candidate.sourceClass,
            score: a.scored.score,
          },
          {
            durationFits: b.fit.fits,
            sourceClass: b.candidate.sourceClass,
            score: b.scored.score,
          }
        )
      );

    const isVocalBlockedForEvent = (c: CandidateAudio): boolean =>
      (ev.id === 'start' || ev.id === 'end') &&
      (c.vocalStatus === 'vocal' || c.vocalStatus === 'possible_vocal');

    const readyShortMatches = allGameOwn.filter(
      (m) =>
        m.fit.fits &&
        !m.fit.needsSlice &&
        m.scored.eligibleForAutoSelect &&
        !m.scored.semanticWarning &&
        !isVocalBlockedForEvent(m.candidate) &&
        !usedCandidateIdsAcrossTheme.has(m.candidate.id) &&
        !hasOpposingUse(m.candidate.id, ev.id)
    );

    const sliceNeededMatches = allGameOwn.filter(
      (m) =>
        m.fit.fits &&
        m.fit.needsSlice &&
        SIGNATURE_OST_EVENTS.has(ev.id) &&
        !m.scored.semanticWarning &&
        !isVocalBlockedForEvent(m.candidate) &&
        m.candidate.officialOstVerified !== false &&
        !usedCandidateIdsInSliceSuggestions.has(m.candidate.id) &&
        !hasOpposingUse(m.candidate.id, ev.id)
    );

    if (sliceNeededMatches.length > 0) {
      const bestOst = sliceNeededMatches[0];
      usedCandidateIdsInSliceSuggestions.add(bestOst.candidate.id);
      const s = eventsByCandidateId.get(bestOst.candidate.id) ?? new Set<SoundEventId>();
      s.add(ev.id);
      eventsByCandidateId.set(bestOst.candidate.id, s);
      needsSliceSuggestions.push({
        eventId: ev.id,
        candidateId: bestOst.candidate.id,
        candidateTitle: bestOst.candidate.sourceTitle,
        durationSec: bestOst.fit.durationSec ?? 0,
        score: bestOst.scored.score,
        status: 'parça seçimi gerekli',
        badges: bestOst.scored.badges,
      });
    }

    if (readyShortMatches.length > 0) {
      let assignedForEvent = 0;
      for (const slot of openSlots) {
        const next = readyShortMatches.find(
          (m) =>
            !usedCandidateIdsAcrossTheme.has(m.candidate.id) &&
            !hasOpposingUse(m.candidate.id, ev.id)
        );
        if (!next) break; // NEVER fall back to duplicate candidate reuse!
        markCandidateUsed(next.candidate.id, ev.id);
        assignedForEvent++;
        picks.push({
          eventId: ev.id,
          variantIndex: slot,
          candidateId: next.candidate.id,
          candidateTitle: next.candidate.sourceTitle,
          score: next.scored.score,
          badges: next.scored.badges,
          isSoundtrackSlice:
            next.candidate.originType === 'original_soundtrack' ||
            next.candidate.sourceClass === 'C',
        });
      }
      if (assignedForEvent > 0) {
        continue;
      }
    }

    if (sliceNeededMatches.length > 0) {
      continue;
    }

    emptyNoGameOwnEvents.push(ev.id);
  }

  return {
    picks,
    needsSliceSuggestions,
    skippedAlreadyFilled,
    emptyNoGameOwnEvents,
  };
}
