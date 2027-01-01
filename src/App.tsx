import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Download,
  FolderCheck,
  FolderPlus,
  Grid,
  HelpCircle,
  History,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import { GAME_THEMES, GAME_THEME_MAP } from './shared/themes';
import { CORE_SOUND_EVENTS } from './shared/taxonomy';
import { evaluateBackupStatus } from './shared/rules';
import { evaluateMatrixCandidateFit, inferMatchingEventsForCandidate } from './shared/soundDictionary';
import type {
  AppServerState,
  BackupSizeEstimate,
  CandidateAudio,
  CatalogScanState,
  CurationScope,
  GameCode,
  JobProgress,
  PortableChoicesExport,
  PortableThemeChoices,
  SoundEventId,
} from './shared/types';
import {
  clearThemeFromIdb,
  countRecoverableChoicesForWorkspace,
  extractPortableChoicesFromState,
  loadPortableChoicesFromIdb,
  loadWorkspaceSnapshotFromIdb,
  readThemeBlobsForRehydration,
  savePortableChoicesToIdb,
  saveWorkspaceSnapshotToIdb,
  syncThemeAudioBlobsToIdb,
} from './client/indexedDbStore';
import {
  countTotalChoicesInExport,
  formatAutoBackupLabel,
  isFileSystemAccessSupported,
  loadBackupDirHandle,
  pickAutoBackupDirectory,
  readLastAutoBackupTimestamp,
  saveLastAutoBackupTimestamp,
  triggerSelectionsJsonDownload,
  writeAutoBackupToDirectory,
  type LocalDirHandleLike,
} from './client/localAutoBackup';
import { AdvancedDrawer, type AdvancedDrawerTab } from './components/AdvancedDrawer';
import { AutoSuggestModal } from './components/AutoSuggestModal';
import { BulkUploadModal } from './components/BulkUploadModal';
import { CatalogFlowPanel } from './components/CatalogFlowPanel';
import { CoverageMatrixDrawer } from './components/CoverageMatrixDrawer';
import { FlowComplianceModal } from './components/FlowComplianceModal';
import { RestoreBackupModal } from './components/RestoreBackupModal';
import { SoundtrackSliceModal } from './components/SoundtrackSliceModal';

function computeThemeCoreSummary(
  ws: AppServerState['themes'][GameCode] | undefined,
  gameCode: GameCode
): { selectedCoreEvents: number; hasCandidatesCount: number; emptyCoreCount: number } {
  if (!ws) {
    return { selectedCoreEvents: 0, hasCandidatesCount: 0, emptyCoreCount: 35 };
  }
  const selectedEventsSet = new Set<SoundEventId>();
  for (const f of ws.finals) {
    selectedEventsSet.add((f.eventId ?? f.category) as SoundEventId);
  }
  const eventCandMap = new Map<SoundEventId, number>();
  for (const ev of CORE_SOUND_EVENTS) {
    eventCandMap.set(ev.id, 0);
  }
  for (const cand of ws.candidates) {
    if (cand.status === 'error') continue;
    const matched =
      cand.matchedEventIds && cand.matchedEventIds.length > 0
        ? cand.matchedEventIds
        : inferMatchingEventsForCandidate({
            title: cand.sourceTitle,
            tags: cand.matchedKeywords,
            durationSec: cand.dsp?.durationSec || cand.estimatedDurationSec,
            gameCode,
            explicitEventHint: cand.targetEventHint,
            originType: cand.originType,
          }).matchedEvents;
    const eventSet = new Set<SoundEventId>(matched);
    if (cand.targetEventHint && cand.targetEventHint !== 'auto') {
      eventSet.add(cand.targetEventHint);
    }
    for (const evId of eventSet) {
      if (!eventCandMap.has(evId)) continue;
      if (evaluateMatrixCandidateFit(cand, evId).fits) {
        eventCandMap.set(evId, (eventCandMap.get(evId) ?? 0) + 1);
      }
    }
  }

  let selectedCoreEvents = 0;
  let hasCandidatesCount = 0;
  let emptyCoreCount = 0;
  for (const ev of CORE_SOUND_EVENTS) {
    if (selectedEventsSet.has(ev.id)) selectedCoreEvents++;
    const directCount = eventCandMap.get(ev.id) ?? 0;
    const aliasCount = ev.fallbackAliasOf ? eventCandMap.get(ev.fallbackAliasOf) ?? 0 : 0;
    if (directCount > 0 || aliasCount > 0) {
      hasCandidatesCount++;
    } else {
      emptyCoreCount++;
    }
  }

  return { selectedCoreEvents, hasCandidatesCount, emptyCoreCount };
}

export default function App() {
  const [serverState, setServerState] = useState<AppServerState | null>(null);
  const [selectedGame, setSelectedGame] = useState<GameCode>('cyberpunk');
  const [selectedEventId, setSelectedEventId] = useState<SoundEventId>('start');
  const [backupEstimate, setBackupEstimate] = useState<BackupSizeEstimate | null>(null);
  const [backupClockMs, setBackupClockMs] = useState(() => Date.now());

  // Drawers & Modals
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedTab, setAdvancedTab] = useState<AdvancedDrawerTab>('playground');
  const [autoPlayFamilyPreview, setAutoPlayFamilyPreview] = useState(false);
  const [autoSuggestOpen, setAutoSuggestOpen] = useState(false);
  const [complianceOpen, setComplianceOpen] = useState(false);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(() => {
    try {
      return window.localStorage.getItem('flow_curator_onboarding_dismissed_v1') === '1';
    } catch {
      return false;
    }
  });
  const [uploadModalState, setUploadModalState] = useState<{
    open: boolean;
    eventId?: SoundEventId;
  }>({ open: false });
  const [sliceTarget, setSliceTarget] = useState<{
    candidate: CandidateAudio;
    eventId?: SoundEventId;
    slot?: 'auto' | 1 | 2 | 3;
    startSec?: number;
    endSec?: number;
  } | null>(null);

  const [isVerifyingRegistry, setIsVerifyingRegistry] = useState(false);
  const [idbChoicesByTheme, setIdbChoicesByTheme] = useState<
    Partial<Record<GameCode, PortableThemeChoices>>
  >({});
  const [idbChoicesCountTotal, setIdbChoicesCountTotal] = useState(0);
  const [hasIdbSnapshot, setHasIdbSnapshot] = useState(false);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [autoBackupDirHandle, setAutoBackupDirHandle] = useState<LocalDirHandleLike | null>(null);
  const [lastAutoBackupAt, setLastAutoBackupAt] = useState<string | null>(() =>
    readLastAutoBackupTimestamp()
  );
  const [reapplyingIdbChoices, setReapplyingIdbChoices] = useState(false);
  const [dismissedRecoveryGames, setDismissedRecoveryGames] = useState<Record<string, boolean>>({});
  const [bannerNotice, setBannerNotice] = useState<{
    tone: 'info' | 'error' | 'success';
    text: string;
    detail?: string;
  } | null>(null);

  // Singleton HTML5 Audio Player
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pendingSeekListenerRef = useRef<(() => void) | null>(null);
  const [activeAudioId, setActiveAudioId] = useState<string | null>(null);
  const [progressRatio, setProgressRatio] = useState(0);
  const rehydratedCheckedRef = useRef(false);
  const restorePromptShownRef = useRef(false);
  const fsAccessSupported = useMemo(() => isFileSystemAccessSupported(), []);

  const persistSnapshotAndChoices = useCallback(async (nextState: AppServerState) => {
    await saveWorkspaceSnapshotToIdb(nextState);
    const extracted = extractPortableChoicesFromState(nextState);
    await savePortableChoicesToIdb(extracted, {
      preserveWhenEmpty: true,
    });
    const loaded = await loadPortableChoicesFromIdb();
    setIdbChoicesByTheme(loaded.themes);
    setIdbChoicesCountTotal(countTotalChoicesInExport(loaded));
  }, []);

  const fetchBackupEstimate = useCallback(async () => {
    try {
      const res = await fetch('/api/backup/estimate');
      if (res.ok) {
        setBackupEstimate((await res.json()) as BackupSizeEstimate);
      }
    } catch {
      // Ignore
    }
  }, []);

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch('/api/state');
      if (!res.ok) return null;
      const data = await res.json();
      if (data.state) {
        const next = data.state as AppServerState;
        setServerState(next);
        void persistSnapshotAndChoices(next);
        void fetchBackupEstimate();
        return next;
      }
    } catch {
      const cached = await loadWorkspaceSnapshotFromIdb();
      if (cached) setServerState(cached);
    }
    return null;
  }, [fetchBackupEstimate, persistSnapshotAndChoices]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const savedDir = await loadBackupDirHandle();
      if (savedDir && active) {
        setAutoBackupDirHandle(savedDir);
      }
      const cachedChoices = await loadPortableChoicesFromIdb();
      const totalSavedChoices = countTotalChoicesInExport(cachedChoices);
      if (active) {
        setIdbChoicesByTheme(cachedChoices.themes);
        setIdbChoicesCountTotal(totalSavedChoices);
      }
      const cached = await loadWorkspaceSnapshotFromIdb();
      const snapshotHasData = Boolean(
        cached &&
          GAME_THEMES.some((t) => {
            const ws = cached.themes[t.code];
            return ws && (ws.candidates.length > 0 || ws.finals.length > 0);
          })
      );
      if (active) {
        setHasIdbSnapshot(snapshotHasData);
      }
      if (cached && active) {
        setServerState((prev) => prev ?? cached);
      }
      const live = await fetchState();
      if (!live) return;
      const liveCompletelyEmpty = GAME_THEMES.every((t) => {
        const lt = live.themes[t.code];
        return !lt || (lt.candidates.length === 0 && lt.finals.length === 0);
      });
      if (
        active &&
        !restorePromptShownRef.current &&
        liveCompletelyEmpty &&
        (totalSavedChoices > 0 || snapshotHasData)
      ) {
        restorePromptShownRef.current = true;
        setRestoreModalOpen(true);
      }
      if (rehydratedCheckedRef.current || !cached) return;
      rehydratedCheckedRef.current = true;

      for (const theme of GAME_THEMES) {
        const liveTheme = live.themes[theme.code];
        const cachedTheme = cached.themes[theme.code];
        const liveEmpty = liveTheme.candidates.length === 0 && liveTheme.finals.length === 0;
        const cachedHasData =
          cachedTheme && (cachedTheme.candidates.length > 0 || cachedTheme.finals.length > 0);

        if (liveEmpty && cachedHasData) {
          const files = await readThemeBlobsForRehydration(theme.code, {
            candidates: cachedTheme.candidates
              .filter((c) => !c.isMetadataOnly)
              .map((c) => c.storedFilename),
            mastered: cachedTheme.finals.map((f) => f.outputFilename),
          });
          if (files.length > 0) {
            await fetch('/api/sync/rehydrate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                gameCode: theme.code,
                themeSnapshot: cachedTheme,
                files,
              }),
            }).catch(() => {});
          }
        }
      }
      if (active) {
        await fetchState();
      }
    })();

    const evtSource = new EventSource('/api/events');
    evtSource.addEventListener('state', (event) => {
      try {
        const nextState = JSON.parse((event as MessageEvent).data) as AppServerState;
        setServerState(nextState);
        void persistSnapshotAndChoices(nextState);
        void fetchBackupEstimate();
      } catch {
        // Ignore
      }
    });
    evtSource.addEventListener('job', (event) => {
      try {
        const job = JSON.parse((event as MessageEvent).data) as JobProgress;
        setServerState((prev) => (prev ? { ...prev, activeJob: job } : prev));
      } catch {
        // Ignore
      }
    });
    evtSource.addEventListener('scan_progress', (event) => {
      try {
        const scan = JSON.parse((event as MessageEvent).data) as CatalogScanState;
        setServerState((prev) => {
          if (!prev) return prev;
          const targetTheme = prev.themes[scan.gameCode];
          if (!targetTheme) return prev;
          return {
            ...prev,
            themes: {
              ...prev.themes,
              [scan.gameCode]: {
                ...targetTheme,
                catalogScan: scan,
              },
            },
          };
        });
      } catch {
        // Ignore
      }
    });

    return () => {
      active = false;
      evtSource.close();
    };
  }, [fetchBackupEstimate, fetchState, persistSnapshotAndChoices]);

  useEffect(() => {
    const timer = window.setInterval(() => setBackupClockMs(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  const activeWorkspace = serverState?.themes[selectedGame] ?? {
    gameCode: selectedGame,
    selectedScope: 'PREMIUM' as CurationScope,
    candidates: [],
    discoveredEvents: [],
    referenceReel: null,
    pass1Reels: [],
    pass2Reel: null,
    stressReel: null,
    finals: [],
    unreachableSources: [],
  };

  const activeScope: CurationScope = activeWorkspace.selectedScope ?? 'PREMIUM';

  useEffect(() => {
    if (activeWorkspace.candidates.length > 0 || activeWorkspace.finals.length > 0) {
      void syncThemeAudioBlobsToIdb(activeWorkspace);
    }
  }, [
    activeWorkspace.gameCode,
    activeWorkspace.candidates.length,
    activeWorkspace.finals.length,
    activeWorkspace.lastMasteredAt,
  ]);

  useEffect(() => {
    const audio = new Audio();
    audioRef.current = audio;

    const onTimeUpdate = () => {
      if (audio.duration && Number.isFinite(audio.duration)) {
        setProgressRatio(audio.currentTime / audio.duration);
      }
    };
    const onEnded = () => {
      setActiveAudioId(null);
      setProgressRatio(0);
    };
    const onError = () => {
      setActiveAudioId(null);
      setProgressRatio(0);
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);
    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
  }, []);

  const handleTogglePlay = useCallback(
    (id: string, audioUrl: string) => {
      const audio = audioRef.current;
      if (!audio) return;

      if (activeAudioId === id) {
        audio.pause();
        setActiveAudioId(null);
        setProgressRatio(0);
        return;
      }

      audio.pause();
      audio.src = audioUrl;
      audio.currentTime = 0;
      setActiveAudioId(id);
      setProgressRatio(0);
      void audio.play().catch(() => {
        setActiveAudioId(null);
      });
    },
    [activeAudioId]
  );

  const handleSeek = useCallback((id: string, audioUrl: string, ratio: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    if (pendingSeekListenerRef.current) {
      audio.removeEventListener('loadedmetadata', pendingSeekListenerRef.current);
      pendingSeekListenerRef.current = null;
    }
    const clampedRatio = Math.max(0, Math.min(1, ratio));
    const targetHref = new URL(audioUrl, window.location.origin).href;
    if (audio.src !== targetHref) {
      audio.src = audioUrl;
    }
    setActiveAudioId(id);
    const applySeek = () => {
      pendingSeekListenerRef.current = null;
      if (audio.duration && Number.isFinite(audio.duration)) {
        audio.currentTime = clampedRatio * audio.duration;
        setProgressRatio(clampedRatio);
      }
      void audio.play().catch(() => {});
    };
    if (audio.readyState >= 1) {
      applySeek();
    } else {
      pendingSeekListenerRef.current = applySeek;
      audio.addEventListener('loadedmetadata', applySeek, { once: true });
    }
  }, []);

  const handleScopeChange = async (nextScope: CurationScope) => {
    try {
      const res = await fetch(`/api/workspace/${selectedGame}/scope`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: nextScope }),
      });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error || 'Kapsam değiştirilemedi.');
      }
      await fetchState();
    } catch (err) {
      setBannerNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Kapsam güncellenemedi.',
      });
    }
  };

  const handleVerifyRegistry = async () => {
    setBannerNotice(null);
    setIsVerifyingRegistry(true);
    try {
      const res = await fetch(`/api/registry/verify/${selectedGame}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kaynak defteri doğrulanamadı.');
      await fetchState();
      setBannerNotice({
        tone: 'success',
        text: data.summary || 'Kaynak defteri doğrulandı.',
      });
    } catch (err) {
      setBannerNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Kaynak doğrulama hatası.',
      });
    } finally {
      setIsVerifyingRegistry(false);
    }
  };

  const handleToggleCandidateReference = async (candidateId: string, nextValue: boolean) => {
    try {
      const res = await fetch(
        `/api/candidates/${selectedGame}/${encodeURIComponent(candidateId)}/reference`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ isReference: nextValue }),
        }
      );
      if (!res.ok) throw new Error('Referans güncellenemedi.');
      await fetchState();
    } catch (err) {
      setBannerNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Referans güncellenemedi.',
      });
    }
  };

  const handlePromoteCandidate = async (candidateId: string, promoted: boolean) => {
    try {
      const res = await fetch(
        `/api/candidates/${selectedGame}/${encodeURIComponent(candidateId)}/promote`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ promoted }),
        }
      );
      if (!res.ok) throw new Error('Terfi güncellenemedi.');
      await fetchState();
    } catch (err) {
      setBannerNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Terfi güncellenemedi.',
      });
    }
  };

  const handleClearTheme = async () => {
    await fetch(`/api/workspace/${selectedGame}`, { method: 'DELETE' });
    await clearThemeFromIdb(selectedGame);
    const refreshed = await loadPortableChoicesFromIdb();
    setIdbChoicesByTheme(refreshed.themes);
    setBannerNotice({
      tone: 'info',
      text: `${GAME_THEME_MAP[selectedGame].name} çalışma alanı temizlendi.`,
    });
    await fetchState();
  };

  const handleReapplyIdbChoices = async () => {
    const saved = idbChoicesByTheme[selectedGame];
    if (!saved) return;
    setReapplyingIdbChoices(true);
    try {
      const res = await fetch(`/api/choices/${encodeURIComponent(selectedGame)}/reapply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ choices: saved }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Seçimler geri yüklenemedi.');
      await fetchState();
      const skippedCount = Array.isArray(data.skippedSlots) ? data.skippedSlots.length : 0;
      setBannerNotice({
        tone: 'success',
        text: `IndexedDB seçimleri geri uygulandı (${data.appliedSlots ?? 0} slot, ${
          data.matchedFavorites ?? 0
        } favori).`,
        detail:
          skippedCount > 0
            ? `${skippedCount} eski kayıt yeni tarama sonuçlarında eşleşmedi.`
            : undefined,
      });
    } catch (err) {
      setBannerNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Seçim geri yükleme başarısız.',
      });
    } finally {
      setReapplyingIdbChoices(false);
    }
  };

  const activeThemeSpec = GAME_THEME_MAP[selectedGame];

  const hasAnyWorkspaceData = useMemo(() => {
    if (!serverState) return false;
    return GAME_THEMES.some((t) => {
      const ws = serverState.themes[t.code];
      return ws && (ws.candidates.length > 0 || ws.finals.length > 0);
    });
  }, [serverState]);

  const backupStatus = useMemo(
    () =>
      evaluateBackupStatus({
        lastBackupExportedAt: serverState?.lastBackupExportedAt,
        lastStateMutationAt: serverState?.lastStateMutationAt,
        hasWorkspaceData: hasAnyWorkspaceData,
        nowMs: backupClockMs,
      }),
    [serverState?.lastBackupExportedAt, serverState?.lastStateMutationAt, hasAnyWorkspaceData, backupClockMs]
  );

  // Debounced browser-side auto-backup whenever selections/finals change
  const autoBackupFingerprint = useMemo(() => {
    if (!serverState) return '';
    return JSON.stringify(
      GAME_THEMES.map((t) => {
        const ws = serverState.themes[t.code];
        return [
          t.code,
          ws?.finals.length ?? 0,
          ws?.finals.map((f) => `${f.eventId}:${f.slotIndex}:${f.candidateId}:${f.trimStartSec}:${f.trimEndSec}`),
          ws?.candidates.filter((c) => c.isFavorite || c.isRejected).map((c) => `${c.id}:${c.isFavorite ? 'F' : ''}${c.isRejected ? 'R' : ''}`),
          ws?.classGainOffsetsDb ?? {},
        ];
      })
    );
  }, [serverState]);

  useEffect(() => {
    if (!serverState || !hasAnyWorkspaceData) return;
    const timer = window.setTimeout(() => {
      void (async () => {
        const exported = extractPortableChoicesFromState(serverState);
        if (countTotalChoicesInExport(exported) === 0) return;
        if (autoBackupDirHandle) {
          const res = await writeAutoBackupToDirectory(autoBackupDirHandle, exported);
          if (res.ok && res.savedAt) {
            setLastAutoBackupAt(res.savedAt);
          }
        } else {
          const nowIso = new Date().toISOString();
          saveLastAutoBackupTimestamp(nowIso);
          setLastAutoBackupAt(nowIso);
        }
      })();
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [autoBackupFingerprint, autoBackupDirHandle, hasAnyWorkspaceData, serverState]);

  const handlePickAutoBackupFolder = async () => {
    try {
      const handle = await pickAutoBackupDirectory();
      if (!handle) return;
      setAutoBackupDirHandle(handle);
      if (serverState && hasAnyWorkspaceData) {
        const res = await writeAutoBackupToDirectory(
          handle,
          extractPortableChoicesFromState(serverState)
        );
        if (res.ok && res.savedAt) {
          setLastAutoBackupAt(res.savedAt);
          setBannerNotice({
            tone: 'success',
            text: `Otomatik yerel yedek klasörü bağlandı: ${handle.name}`,
          });
        }
      }
    } catch {
      // User cancelled picker
    }
  };

  const handleRestoreFromChoicesJson = async (parsed: PortableChoicesExport) => {
    setReapplyingIdbChoices(true);
    try {
      await savePortableChoicesToIdb(parsed, { preserveWhenEmpty: false });
      const loaded = await loadPortableChoicesFromIdb();
      setIdbChoicesByTheme(loaded.themes);
      setIdbChoicesCountTotal(countTotalChoicesInExport(loaded));
      let appliedTotal = 0;
      for (const t of GAME_THEMES) {
        const tc = loaded.themes[t.code];
        if (!tc || tc.slotSelections.length === 0) continue;
        const res = await fetch(`/api/choices/${t.code}/reapply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ choices: tc }),
        });
        if (res.ok) {
          const data = await res.json();
          appliedTotal += data.appliedSlots ?? 0;
        }
      }
      await fetchState();
      setRestoreModalOpen(false);
      setBannerNotice({
        tone: 'success',
        text: `Seçim JSON yedeği yüklendi (${appliedTotal} slot uygulandı).`,
        detail: 'Önce aday taraması yapılmamış temalar için tarama sonrası kayıtlar yeniden eşleşir.',
      });
    } finally {
      setReapplyingIdbChoices(false);
    }
  };

  const handleRestoreFromZipFile = async (file: File) => {
    setReapplyingIdbChoices(true);
    try {
      const form = new FormData();
      form.append('backup', file);
      const res = await fetch('/api/backup/restore', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'ZIP yedek geri yüklenemedi.');
      await fetchState();
      setRestoreModalOpen(false);
      setBannerNotice({
        tone: 'success',
        text: 'Tam yedek ZIP başarıyla geri yüklendi.',
      });
    } finally {
      setReapplyingIdbChoices(false);
    }
  };

  const handleRestoreFromIdbModal = async () => {
    setReapplyingIdbChoices(true);
    try {
      const cached = await loadWorkspaceSnapshotFromIdb();
      if (cached) {
        for (const t of GAME_THEMES) {
          const ct = cached.themes[t.code];
          if (!ct || (ct.candidates.length === 0 && ct.finals.length === 0)) continue;
          const files = await readThemeBlobsForRehydration(t.code, {
            candidates: ct.candidates.filter((c) => !c.isMetadataOnly).map((c) => c.storedFilename),
            mastered: ct.finals.map((f) => f.outputFilename),
          });
          await fetch('/api/sync/rehydrate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gameCode: t.code, themeSnapshot: ct, files }),
          }).catch(() => {});
        }
      }
      await fetchState();
      setRestoreModalOpen(false);
      setBannerNotice({
        tone: 'success',
        text: 'IndexedDB v2 yedeği geri yüklendi.',
      });
    } finally {
      setReapplyingIdbChoices(false);
    }
  };

  const autoBackupLabel = formatAutoBackupLabel(lastAutoBackupAt, autoBackupDirHandle?.name);

  const themeCoverageSummaries = useMemo(() => {
    const out = {} as Record<
      GameCode,
      { selectedCoreEvents: number; hasCandidatesCount: number; emptyCoreCount: number }
    >;
    for (const t of GAME_THEMES) {
      out[t.code] = computeThemeCoreSummary(serverState?.themes[t.code], t.code);
    }
    return out;
  }, [serverState?.themes]);

  const totalFinalsAcrossThemes = useMemo(() => {
    if (!serverState) return 0;
    return GAME_THEMES.reduce((acc, t) => acc + (serverState.themes[t.code]?.finals.length ?? 0), 0);
  }, [serverState]);

  const activeCoverage = themeCoverageSummaries[selectedGame];
  const savedIdbChoices = idbChoicesByTheme[selectedGame];
  const recoverableIdbCount =
    activeWorkspace.finals.length === 0 &&
    activeWorkspace.candidates.length > 0 &&
    !dismissedRecoveryGames[selectedGame]
      ? countRecoverableChoicesForWorkspace(activeWorkspace, savedIdbChoices)
      : 0;
  const anyModalOpen =
    matrixOpen ||
    advancedOpen ||
    autoSuggestOpen ||
    complianceOpen ||
    shortcutsModalOpen ||
    uploadModalState.open ||
    Boolean(sliceTarget);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsModalOpen((prev) => !prev);
      } else if (e.key === 'Escape' && shortcutsModalOpen) {
        e.preventDefault();
        setShortcutsModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcutsModalOpen]);

  const dismissOnboarding = () => {
    setOnboardingDismissed(true);
    try {
      window.localStorage.setItem('flow_curator_onboarding_dismissed_v1', '1');
    } catch {
      // Ignore storage errors
    }
  };

  const backupSizeLabel = backupEstimate
    ? `${(backupEstimate.totalEstimatedZipBytes / (1024 * 1024)).toFixed(1)} MB`
    : '—';

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#0B0D11] text-[#E8ECF2] flex flex-col">
      {/* Top Studio Header Bar */}
      <header className="sticky top-0 z-30 border-b border-[#212633] bg-[#0B0D11]/95 backdrop-blur-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-4">
            <span className="font-display text-base font-semibold tracking-tight text-[#F1F5F9] whitespace-nowrap">
              Flow Curator
            </span>
            <span className="hidden text-xs text-[#7B869B] md:inline">
              Bul, dinle, seç, Flow 3.1.0 indir
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Auto-backup status indicator + local folder connect / download fallback */}
            <div className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#242B3A] bg-[#12151C] px-2.5 text-[11px] text-[#9AA4B8] whitespace-nowrap">
              <span className={lastAutoBackupAt ? 'text-[#86EFAC]' : 'text-[#9AA4B8]'}>
                {autoBackupLabel}
              </span>
              {fsAccessSupported ? (
                <button
                  type="button"
                  onClick={() => void handlePickAutoBackupFolder()}
                  title="Seçimler değiştikçe yerel klasöre otomatik JSON yedek yaz"
                  className="inline-flex items-center gap-1 rounded border border-[#2B3140] bg-[#161A23] px-1.5 py-0.5 text-[10px] text-[#CBD5E1] hover:border-[#D99B38]"
                >
                  {autoBackupDirHandle ? (
                    <FolderCheck className="h-3 w-3 text-[#86EFAC]" />
                  ) : (
                    <FolderPlus className="h-3 w-3 text-[#D99B38]" />
                  )}
                  {autoBackupDirHandle ? 'Klasör' : 'Klasör Bağla'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    serverState &&
                    triggerSelectionsJsonDownload(extractPortableChoicesFromState(serverState))
                  }
                  className="inline-flex items-center gap-1 rounded border border-[#B47D27] bg-[#241B0E] px-1.5 py-0.5 text-[10px] font-semibold text-[#FCD34D] hover:bg-[#2F2312]"
                >
                  <Download className="h-3 w-3" />
                  Yedek indir
                </button>
              )}
            </div>

            {/* Last Backup & Size Estimate (cache excluded) */}
            <a
              href="/api/backup/export"
              title="Tam Yedek İndir (.zip — seçilen/kırpılan sesler + kullanıcı yüklemeleri + state; aday ses önbelleği hariç)"
              className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors whitespace-nowrap ${
                backupStatus.needsBackup || (!autoBackupDirHandle && hasAnyWorkspaceData)
                  ? 'border-[#B47D27] bg-[#241B0E] text-[#F1C97A] hover:bg-[#2F2312]'
                  : 'border-[#242B3A] bg-[#12151C] text-[#9AA4B8] hover:border-[#D99B38] hover:text-[#F1F5F9]'
              }`}
            >
              <Archive className="h-3.5 w-3.5 shrink-0" />
              {backupStatus.needsBackup && (
                <span className="font-semibold text-[#FCD34D]">Yedek Gerekli ·</span>
              )}
              <span className="hidden sm:inline">{backupStatus.lastBackupLabel}</span>
              <span className="font-mono-tabular text-[11px] text-[#7B869B]">
                ({backupSizeLabel})
              </span>
            </a>

            <button
              type="button"
              onClick={() => setMatrixOpen(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38] whitespace-nowrap"
            >
              <Grid className="h-3.5 w-3.5 text-[#D99B38]" />
              Matris (44×7)
            </button>

            <button
              type="button"
              onClick={() => setUploadModalState({ open: true, eventId: selectedEventId })}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38] whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              Toplu Yükle
            </button>

            <button
              type="button"
              onClick={() => {
                setAdvancedTab('playground');
                setAdvancedOpen(true);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38] whitespace-nowrap"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Gelişmiş
            </button>

            <button
              type="button"
              onClick={() => setShortcutsModalOpen(true)}
              aria-label="Klavye kısayolları"
              title="Klavye kısayolları (?)"
              className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-[#2B3140] bg-[#161A23] text-xs font-medium text-[#CBD5E1] hover:border-[#D99B38]"
            >
              <HelpCircle className="h-4 w-4" />
            </button>

            {/* Primary Flow Compliance + Single/Multi-Theme ZIP Export CTA */}
            <button
              type="button"
              disabled={totalFinalsAcrossThemes === 0}
              onClick={() => setComplianceOpen(true)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-md px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                totalFinalsAcrossThemes > 0
                  ? 'bg-[#D99B38] text-[#0B0D11] hover:bg-[#E5AE4F]'
                  : 'cursor-not-allowed border border-[#242A38] bg-[#131720] text-[#6B768B] font-medium'
              }`}
            >
              <Download className="h-3.5 w-3.5" />
              {activeWorkspace.finals.length > 0
                ? `Seçilenleri hazırla ve ZIP indir (${activeWorkspace.finals.length})`
                : totalFinalsAcrossThemes > 0
                ? `Seçilenleri hazırla ve ZIP indir (${totalFinalsAcrossThemes} toplam)`
                : 'Seçilenleri hazırla ve ZIP indir'}
            </button>
          </div>
        </div>

        {/* 7 Theme Tabs + Coverage Summary Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1A1F2B] bg-[#0E1117] px-4 py-2 sm:px-6">
          <nav
            aria-label="7 Oyun Teması"
            className="flex w-full min-w-0 items-center gap-1.5 overflow-x-auto sm:w-auto sm:flex-1"
          >
            {GAME_THEMES.map((theme) => {
              const cov = themeCoverageSummaries[theme.code];
              const isSelected = selectedGame === theme.code;
              const candLen = serverState?.themes[theme.code]?.candidates.length ?? 0;

              return (
                <button
                  key={theme.code}
                  type="button"
                  onClick={() => {
                    setSelectedGame(theme.code);
                    setBannerNotice(null);
                  }}
                  className={`inline-flex h-8 shrink-0 items-center gap-2 rounded-md border px-2.5 text-xs transition-colors ${
                    isSelected
                      ? 'border-[#D99B38] bg-[#1A1711] font-semibold text-[#F1F5F9]'
                      : 'border-[#212633] bg-[#12151C] text-[#9AA4B8] hover:border-[#323A4E] hover:text-[#E8ECF2]'
                  }`}
                >
                  <span>{theme.name}</span>
                  <span
                    className={`font-mono-tabular text-[11px] ${
                      cov.selectedCoreEvents > 0
                        ? 'text-[#4ADE80]'
                        : candLen > 0
                        ? 'text-[#D99B38]'
                        : 'text-[#6B768B]'
                    }`}
                  >
                    {cov.selectedCoreEvents}/35
                  </span>
                </button>
              );
            })}
          </nav>

          {/* Required Coverage Summary Label */}
          <div className="font-mono-tabular shrink-0 text-xs text-[#CBD5E1]">
            <span className="font-semibold text-[#D99B38]">{activeThemeSpec.name}:</span> seçilen{' '}
            <span className="text-[#4ADE80]">{activeCoverage.selectedCoreEvents}/35</span>, aday var{' '}
            <span className="text-[#F1F5F9]">{activeCoverage.hasCandidatesCount}</span>, boş{' '}
            <span className="text-[#8D97AB]">{activeCoverage.emptyCoreCount}</span>
          </div>
        </div>
      </header>

      {/* Main Single-Page Catalog Studio Content */}
      <main id="workspace" className="min-w-0 flex-1 px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-[1440px] space-y-4">
          {!onboardingDismissed && (
            <section
              aria-label="Hızlı Başlangıç Rehberi"
              className="rounded-lg border border-[#273145] bg-[#111622] px-4 py-3 text-xs"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <div className="font-semibold text-[#F1C97A]">1. Bul &amp; Dinle</div>
                    <p className="mt-0.5 text-[#9AA4B8]">
                      &ldquo;Tara (Metadata-Önce)&rdquo; ile kaynakları getirin; dalga formundan tek
                      tıkla önizleyin.
                    </p>
                  </div>
                  <div>
                    <div className="font-semibold text-[#F1C97A]">2. Seç &amp; Kesit Al</div>
                    <p className="mt-0.5 text-[#9AA4B8]">
                      Kısa sesleri atayın; uzun OST&apos;leri Parça Seçici ile kırpın ve
                      Simülatörde ses dengesini ayarlayın.
                    </p>
                  </div>
                  <div>
                    <div className="font-semibold text-[#F1C97A]">3. Flow Kontrolü &amp; İndir</div>
                    <p className="mt-0.5 text-[#9AA4B8]">
                      &ldquo;Seçilenleri hazırla ve ZIP indir&rdquo; ile Ajv/WAV denetiminden geçip
                      Flow 3.1.0 paketini alın.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={dismissOnboarding}
                  aria-label="Başlangıç rehberini kapat"
                  className="shrink-0 rounded px-2 py-1 text-[11px] text-[#9AA4B8] hover:bg-[#1B2233] hover:text-[#F1F5F9]"
                >
                  Gizle
                </button>
              </div>
            </section>
          )}

          {bannerNotice && (
            <div
              role="status"
              className={`flex items-start justify-between gap-3 rounded-md border px-4 py-2.5 text-xs ${
                bannerNotice.tone === 'error'
                  ? 'border-[#5F2227] bg-[#1C1013] text-[#FCA5A5]'
                  : bannerNotice.tone === 'success'
                  ? 'border-[#1E4730] bg-[#0F1B14] text-[#86EFAC]'
                  : 'border-[#2B3140] bg-[#12151C] text-[#CBD5E1]'
              }`}
            >
              <div>
                <div className="font-medium">{bannerNotice.text}</div>
                {bannerNotice.detail && (
                  <div className="mt-0.5 text-[11px] opacity-85">{bannerNotice.detail}</div>
                )}
              </div>
              <button
                type="button"
                aria-label="Bildirimi kapat"
                onClick={() => setBannerNotice(null)}
                className="shrink-0 opacity-75 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {recoverableIdbCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#5B4523] bg-[#1A160E] px-4 py-2.5 text-xs">
              <div className="flex items-center gap-2 text-[#F1C97A]">
                <History className="h-4 w-4 shrink-0 text-[#D99B38]" />
                <span>
                  Tarayıcı IndexedDB kaydında {activeThemeSpec.name} için eşleşen{' '}
                  <strong className="font-mono-tabular">{recoverableIdbCount}</strong> seçim/tercih
                  bulundu. Yeniden tarama sonrasında kırpma aralıklarıyla geri yükleyebilirsiniz.
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={reapplyingIdbChoices}
                  onClick={() => void handleReapplyIdbChoices()}
                  className="inline-flex h-8 items-center gap-1.5 rounded bg-[#D99B38] px-3 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F] disabled:opacity-50"
                >
                  {reapplyingIdbChoices ? 'Geri Yükleniyor...' : 'Kayıtlı Seçimleri Geri Yükle'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDismissedRecoveryGames((prev) => ({ ...prev, [selectedGame]: true }))
                  }
                  aria-label="Kurtarma önerisini gizle"
                  className="text-[#9AA4B8] hover:text-[#F1F5F9]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          <CatalogFlowPanel
            gameCode={selectedGame}
            scope={activeScope}
            selectedEventId={selectedEventId}
            onSelectEventId={setSelectedEventId}
            onScopeChange={(s) => void handleScopeChange(s)}
            candidates={activeWorkspace.candidates}
            unreachableSources={activeWorkspace.unreachableSources}
            finals={activeWorkspace.finals}
            catalogScan={activeWorkspace.catalogScan}
            gameOnlyMode={activeWorkspace.gameOnlyMode}
            autoCuratorReport={activeWorkspace.autoCuratorReport}
            modalOpen={anyModalOpen}
            activeAudioId={activeAudioId}
            progressRatio={progressRatio}
            onTogglePlay={handleTogglePlay}
            onSeek={handleSeek}
            onOpenSliceModal={(candidate, eventId, slot, startSec, endSec) =>
              setSliceTarget({
                candidate,
                eventId: eventId ?? selectedEventId,
                slot,
                startSec,
                endSec,
              })
            }
            onOpenManualUpload={(eventId) =>
              setUploadModalState({ open: true, eventId: eventId ?? selectedEventId })
            }
            onOpenAutoSuggest={() => setAutoSuggestOpen(true)}
            onOpenSimulator={() => {
              setAutoPlayFamilyPreview(false);
              setAdvancedTab('simulator');
              setAdvancedOpen(true);
            }}
            onOpenFamilyPreview={() => {
              setAdvancedTab('simulator');
              setAutoPlayFamilyPreview(true);
              setAdvancedOpen(true);
            }}
            onStateMutated={fetchState}
            onNotify={setBannerNotice}
          />
        </div>
      </main>

      {/* 44x7 Coverage Matrix Drawer */}
      <CoverageMatrixDrawer
        open={matrixOpen}
        activeGame={selectedGame}
        onClose={() => setMatrixOpen(false)}
        onJumpToCell={(gc, evId) => {
          setSelectedGame(gc);
          setSelectedEventId(evId);
        }}
      />

      {/* Auto-Suggest Preview & Confirm Modal */}
      <AutoSuggestModal
        open={autoSuggestOpen}
        gameCode={selectedGame}
        scope={activeScope}
        candidates={activeWorkspace.candidates}
        onClose={() => setAutoSuggestOpen(false)}
        onApplied={(summaryText) => {
          void fetchState();
          setBannerNotice({ tone: 'success', text: summaryText });
        }}
        onOpenSliceForCandidate={(cand, evId) =>
          setSliceTarget({ candidate: cand, eventId: evId, slot: 'auto' })
        }
      />

      {/* Advanced Drawer (Playground, Source Registry, Simulator, Inspector/Backup/Cache) */}
      <AdvancedDrawer
        open={advancedOpen}
        initialTab={advancedTab}
        gameCode={selectedGame}
        workspace={activeWorkspace}
        scope={activeScope}
        registry={serverState?.sourceRegistry ?? []}
        discoveredEvents={activeWorkspace.discoveredEvents ?? []}
        backupStatus={backupStatus}
        backupEstimate={backupEstimate}
        activeAudioId={activeAudioId}
        progressRatio={progressRatio}
        onClose={() => setAdvancedOpen(false)}
        onRefreshState={async () => {
          await fetchState();
        }}
        onNotify={setBannerNotice}
        onTogglePlay={handleTogglePlay}
        onSeek={handleSeek}
        onVerifyRegistry={handleVerifyRegistry}
        isVerifyingRegistry={isVerifyingRegistry}
        onToggleReference={handleToggleCandidateReference}
        onPromoteCandidate={handlePromoteCandidate}
        onClearTheme={handleClearTheme}
        autoPlayFamilyPreview={autoPlayFamilyPreview}
        onFamilyPreviewConsumed={() => setAutoPlayFamilyPreview(false)}
      />

      {/* Bulk Drag-Drop Local Audio / Folder / ZIP / URL Modal */}
      <BulkUploadModal
        open={uploadModalState.open}
        gameCode={selectedGame}
        scope={activeScope}
        defaultEventId={uploadModalState.eventId ?? selectedEventId}
        onClose={() => setUploadModalState({ open: false })}
        onCompleted={(summaryText, detailText) => {
          void fetchState();
          setBannerNotice({
            tone: 'success',
            text: summaryText,
            detail: detailText,
          });
        }}
      />

      {/* Soundtrack Slice Selector Modal */}
      <SoundtrackSliceModal
        open={Boolean(sliceTarget)}
        gameCode={selectedGame}
        candidate={sliceTarget?.candidate ?? null}
        finals={activeWorkspace.finals}
        defaultEventId={sliceTarget?.eventId}
        defaultSlot={sliceTarget?.slot}
        defaultStartSec={sliceTarget?.startSec}
        defaultEndSec={sliceTarget?.endSec}
        onClose={() => setSliceTarget(null)}
        onAssigned={(summaryText) => {
          void fetchState();
          setBannerNotice({
            tone: 'success',
            text: summaryText,
          });
        }}
      />

      {/* Pre-ZIP Flow 3.1.0 Compliance & Multi-Theme Export Modal */}
      <FlowComplianceModal
        open={complianceOpen}
        activeGame={selectedGame}
        activeScope={activeScope}
        themesState={serverState?.themes}
        onClose={() => setComplianceOpen(false)}
      />

      <RestoreBackupModal
        open={restoreModalOpen}
        idbChoicesCount={idbChoicesCountTotal}
        hasIdbSnapshot={hasIdbSnapshot}
        busy={reapplyingIdbChoices}
        onClose={() => setRestoreModalOpen(false)}
        onRestoreFromIdb={handleRestoreFromIdbModal}
        onRestoreFromChoicesJson={handleRestoreFromChoicesJson}
        onRestoreFromZip={handleRestoreFromZipFile}
      />

      {/* Keyboard Shortcut Help Overlay (?) */}
      {shortcutsModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="shortcuts-help-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-[#2A3142] bg-[#12151C] p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[#212633] pb-3">
              <h2 id="shortcuts-help-title" className="text-sm font-semibold text-[#F1F5F9]">
                Klavye Kısayolları
              </h2>
              <button
                type="button"
                onClick={() => setShortcutsModalOpen(false)}
                aria-label="Kısayol yardımını kapat"
                className="flex h-8 w-8 items-center justify-center rounded text-[#8D97AB] hover:bg-[#1C212E] hover:text-[#F1F5F9]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <dl className="grid grid-cols-[110px_1fr] gap-y-2.5 gap-x-3 text-xs">
              <dt className="font-mono-tabular font-semibold text-[#D99B38]">↑ / ↓</dt>
              <dd className="text-[#CBD5E1]">Aday listesinde yukarı / aşağı odaklan</dd>
              <dt className="font-mono-tabular font-semibold text-[#D99B38]">← / →</dt>
              <dd className="text-[#CBD5E1]">Sol olay ağacında önceki / sonraki olaya geç</dd>
              <dt className="font-mono-tabular font-semibold text-[#D99B38]">Space</dt>
              <dd className="text-[#CBD5E1]">Odaklı adayı oynat / duraklat</dd>
              <dt className="font-mono-tabular font-semibold text-[#D99B38]">Enter</dt>
              <dd className="text-[#CBD5E1]">Odaklı adayı seçili slota ata ve sonraki boş olaya geç</dd>
              <dt className="font-mono-tabular font-semibold text-[#D99B38]">F</dt>
              <dd className="text-[#CBD5E1]">Odaklı adayı Favori olarak işaretle / kaldır</dd>
              <dt className="font-mono-tabular font-semibold text-[#D99B38]">X</dt>
              <dd className="text-[#CBD5E1]">Odaklı adayı Reddet / geri al (gizlenmez)</dd>
              <dt className="font-mono-tabular font-semibold text-[#D99B38]">?</dt>
              <dd className="text-[#CBD5E1]">Bu kısayol yardım penceresini aç / kapat</dd>
              <dt className="font-mono-tabular font-semibold text-[#D99B38]">Esc</dt>
              <dd className="text-[#CBD5E1]">Açık yardım penceresini kapat</dd>
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}
