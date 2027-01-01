import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CandidateAudio, FinalSoundAsset, FlowComplianceReport } from '../shared/types';
import { SoundtrackSliceModal } from './SoundtrackSliceModal';
import { FinalSoundCard } from './FinalSoundCard';
import { CatalogFlowPanel } from './CatalogFlowPanel';
import { InteractionSimulator } from './InteractionSimulator';
import { BulkUploadModal } from './BulkUploadModal';
import { FlowComplianceModal } from './FlowComplianceModal';
import { RestoreBackupModal } from './RestoreBackupModal';
import {
  formatAutoBackupLabel,
  isFileSystemAccessSupported,
  isInsideIframe,
  writeAutoBackupToDirectory,
  type LocalDirHandleLike,
} from '../client/localAutoBackup';

function makeCandidate(overrides: Partial<CandidateAudio> = {}): CandidateAudio {
  return {
    id: 'CP_OST_01',
    gameCode: 'cyberpunk',
    targetCategoryHint: 'start',
    targetEventHint: 'start',
    sourceName: 'Archive.org OST',
    sourceTitle: 'V (Cyberpunk 2077 OST)',
    sourceAuthor: 'CDPR',
    sourceUrl: 'https://archive.org/download/cp2077_ost/v_theme.mp3',
    originType: 'original_soundtrack',
    sourceClass: 'C',
    catalogSection: 'game_own',
    licenseInfo: 'Official Soundtrack · Kişisel kullanım',
    licenseVerified: false,
    personalUseOnly: true,
    sourceFormat: 'MP3 320kbps',
    isMetadataOnly: true,
    originalFilename: 'v_theme.mp3',
    storedFilename: 'CP_OST_01_v_theme.mp3',
    mimeType: 'audio/mpeg',
    fileSizeBytes: 1_240_000,
    dsp: {
      durationSec: 42.0,
      sampleRateHz: 48000,
      channels: 2,
      dcOffset: 0,
      peakLinear: 0.85,
      peakDbfs: -1.4,
      rmsDbfs: -14.2,
      perceptualLufsApprox: -15.5,
      silenceRatio: 0.05,
      activeStartSec: 0.1,
      activeEndSec: 39.8,
      transientTimestampsSec: [0.1, 2.0, 6.5],
      waveformPeaks: Array.from({ length: 64 }, (_, i) => (i % 7 === 0 ? 0.85 : 0.45)),
      hasNaN: false,
      isSilent: false,
    },
    segments: [{ index: 1, offsetSec: 0, durationSec: 42.0 }],
    status: 'collected',
    createdAt: '2026-12-17T10:00:00.000Z',
    ...overrides,
  };
}

function makeFinalAsset(overrides: Partial<FinalSoundAsset> = {}): FinalSoundAsset {
  return {
    id: 'F_CP_001',
    gameCode: 'cyberpunk',
    category: 'start',
    eventId: 'ui_open',
    eventClass: 'interaction',
    slotIndex: 1,
    candidateId: 'CP_OST_01',
    outputFilename: 'cyberpunk_ui_open_01.wav',
    relativeZipPath: 'cyberpunk/cyberpunk_ui_open_01.wav',
    sha256: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
    sourceName: 'Cyberpunk Rip',
    sourceTitle: 'Cyberpunk UI Open Short',
    sourceAuthor: 'CDPR',
    sourceUrl: 'https://archive.org/download/cp2077/ui_open.wav',
    originType: 'original_game',
    sourceClass: 'A',
    licenseInfo: 'Game rip · Kişisel kullanım',
    licenseVerified: false,
    personalUseOnly: true,
    originalFile: 'ui_open.wav',
    trimStartSec: 0,
    trimEndSec: 0.14,
    appliedFadeInMs: 8,
    appliedFadeOutMs: 45,
    snappedToTransient: false,
    relativeGainDb: -6,
    qualityTag: 'KAYNAK_KISA',
    sourceTooShort: true,
    tailCutDetected: true,
    reviewStatus: 'NEEDS_REVIEW',
    waveformPeaks: Array.from({ length: 32 }, (_, i) => (i % 4 === 0 ? 0.72 : 0.35)),
    verification: {
      validHeader: true,
      formatAudioFormat: 1,
      sampleRateHz: 48000,
      bitDepth: 16,
      channels: 1,
      dataByteLength: Math.round(48000 * 2 * 0.14),
      measuredDurationSec: 0.14,
      peakLinear: 0.49,
      peakDbfs: -6.2,
      rmsDbfs: -18.4,
      perceptualLufsApprox: -19.2,
      clippedSampleCount: 0,
      hasClipping: false,
      hasNaN: false,
      isEmptyPcm: false,
      tailCutDetected: true,
      last50MsDbfs: -24.8,
      passed: true,
      issues: [],
    },
    neonAnalysis: {
      batchId: 'CP-P1',
      score: 88.5,
      confidence: 0.91,
      aestheticReason: 'Temiz cyberdeck arayüz açılış tınısı.',
      alternativeCandidates: [],
      referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED',
      referenceIds: ['REF_CP_UI_OPEN'],
      importedAt: '2026-12-17T10:05:00.000Z',
    },
    masteredAt: '2026-12-17T10:05:00.000Z',
    ...overrides,
  };
}

describe('Aşama 3 DOM bileşen doğrulamaları', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/slice-suggestions')) {
          return new Response(
            JSON.stringify({
              durationSec: 42.0,
              waveformPeaks: Array.from({ length: 64 }, () => 0.5),
              suggestions: [
                {
                  index: 1,
                  startSec: 2.0,
                  endSec: 6.5,
                  durationSec: 4.5,
                  peakDbfs: -4.2,
                  hasNaturalDecay: true,
                  labelTr: 'Temiz kadans kesiti',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ ok: true, remasteredCount: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
  });

  it('SoundtrackSliceModal: zoom, nudge, çoklu aralık kuyruğu, -50 dBFS decay ve >15 sn engeli', async () => {
    const candidate = makeCandidate();
    render(
      <SoundtrackSliceModal
        open={true}
        gameCode="cyberpunk"
        candidate={candidate}
        finals={[]}
        defaultEventId="start"
        onClose={vi.fn()}
        onAssigned={vi.fn()}
      />
    );

    // -50 dBFS indicator
    expect(screen.getByText(/Doğal decay'i koru \(−50 dBFS kuyruk\)/i)).toBeInTheDocument();

    // Zoom 4x shows Görünüm span
    fireEvent.click(screen.getByRole('button', { name: '4×' }));
    expect(screen.getByText(/Görünüm:/)).toBeInTheDocument();

    // Nudge +0.5s updates endSec input
    const endInput = screen.getByLabelText(/Bitiş \(sn\)/i) as HTMLInputElement;
    const beforeEnd = Number(endInput.value);
    fireEvent.click(screen.getByRole('button', { name: '+0.5s' }));
    expect(Number((screen.getByLabelText(/Bitiş \(sn\)/i) as HTMLInputElement).value)).toBeCloseTo(
      beforeEnd + 0.5,
      1
    );

    // Add to multi-range audition queue
    fireEvent.click(screen.getByRole('button', { name: /Kuyruğa Ekle \(0\/4\)/i }));
    expect(screen.getByText(/Çoklu Aralık Önizleme Kuyruğu \(1\/4\)/i)).toBeInTheDocument();

    // Setting slice >15s activates alert and disables direct event assignment buttons
    fireEvent.change(endInput, { target: { value: '25' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/15 sn/i);
    for (const btn of screen.getAllByRole('button', { name: /start 01/i })) {
      expect(btn).toBeDisabled();
    }
    for (const btn of screen.getAllByRole('button', { name: /end 01/i })) {
      expect(btn).toBeDisabled();
    }

    await waitFor(() => {
      expect(screen.getByText(/Öneri #1/i)).toBeInTheDocument();
    });
  });

  it('FinalSoundCard: Mastered/Ham A/B geçişi, Tepe/Süre/LUFS ve KAYNAK_KISA/Decay uyarıları', () => {
    const asset = makeFinalAsset();
    const candidate = makeCandidate({ id: 'CP_OST_01', sourceTitle: 'Raw Cyber Open' });
    render(
      <FinalSoundCard
        asset={asset}
        candidate={candidate}
        activeAudioId={null}
        progressRatio={0}
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
      />
    );

    expect(screen.getByText(/Efektif Tepe -6\.2 dBFS/i)).toBeInTheDocument();
    expect(screen.getByText(/Süre 0\.14 s/i)).toBeInTheDocument();
    expect(screen.getByText(/LUFS ~-19\.2/i)).toBeInTheDocument();
    expect(screen.getByText(/KAYNAK_KISA: Ölçülen süre/i)).toBeInTheDocument();
    expect(screen.getByText(/Decay Kesilmesi Tespit Edildi/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /cyberpunk_ui_open_01\.wav \(Mastered\) oynat/i })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Ham Kaynak' }));
    expect(
      screen.getByRole('button', { name: /Cyberpunk UI Open Short \(Ham\) oynat/i })
    ).toBeInTheDocument();
  });

  it('CatalogFlowPanel: atanan slot tepsisinde Mastered/Ham A/B, Tepe/LUFS ve Simülatör kısayolu', () => {
    const asset = makeFinalAsset();
    const cand = makeCandidate({ id: 'CP_OST_01', targetEventHint: 'ui_open' });
    const onOpenSimulator = vi.fn();

    render(
      <CatalogFlowPanel
        gameCode="cyberpunk"
        scope="PREMIUM"
        selectedEventId="ui_open"
        onSelectEventId={vi.fn()}
        onScopeChange={vi.fn()}
        candidates={[cand]}
        unreachableSources={[]}
        finals={[asset]}
        modalOpen={false}
        activeAudioId={null}
        progressRatio={0}
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
        onOpenSliceModal={vi.fn()}
        onOpenManualUpload={vi.fn()}
        onOpenAutoSuggest={vi.fn()}
        onOpenSimulator={onOpenSimulator}
        onStateMutated={vi.fn(async () => {})}
        onNotify={vi.fn()}
      />
    );

    const simBtn = screen.getByRole('button', { name: /Simülatör/i });
    fireEvent.click(simBtn);
    expect(onOpenSimulator).toHaveBeenCalledTimes(1);

    expect(screen.getByText(/Tepe -6\.2 dBFS/i)).toBeInTheDocument();
    expect(screen.getByText(/LUFS -19\.2/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mastered' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ham' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Ham' }));
    expect(
      screen.getByRole('button', { name: /Cyberpunk UI Open Short \(Ham\) oynat/i })
    ).toBeInTheDocument();
  });

  it('CatalogFlowPanel: cached aday preview URL yönlendirmesi, anında Tara meşgul durumu ve anlamsal uyarı rozeti', async () => {
    let resolveScan!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveScan = resolve;
          })
      )
    );

    const onTogglePlay = vi.fn();
    const cachedWeaponCand = makeCandidate({
      id: 'CP062',
      originType: 'original_game',
      sourceClass: 'A',
      targetEventHint: 'ui_save',
      matchedEventIds: ['ui_save'],
      sourceTitle: 'ui_menu_item_weapon_equip',
      isMetadataOnly: false,
      cacheStatus: 'cached_full',
      audioDownloadUrl: 'https://static.zhincore.eu/cp/sfx/123.ogg',
      dsp: { ...makeCandidate().dsp, durationSec: 0.32 },
    });

    render(
      <CatalogFlowPanel
        gameCode="cyberpunk"
        scope="PREMIUM"
        selectedEventId="ui_save"
        onSelectEventId={vi.fn()}
        onScopeChange={vi.fn()}
        candidates={[cachedWeaponCand]}
        unreachableSources={[]}
        finals={[]}
        modalOpen={false}
        activeAudioId={null}
        progressRatio={0}
        onTogglePlay={onTogglePlay}
        onSeek={vi.fn()}
        onOpenSliceModal={vi.fn()}
        onOpenManualUpload={vi.fn()}
        onOpenAutoSuggest={vi.fn()}
        onStateMutated={vi.fn(async () => {})}
        onNotify={vi.fn()}
      />
    );

    expect(screen.getByText(/Olayla ilgisiz olabilir: silah/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /ui_menu_item_weapon_equip oynat/i }));
    expect(onTogglePlay).toHaveBeenCalledWith(
      'cat_CP062',
      '/api/catalog/candidate/cyberpunk/CP062/audio?mode=preview'
    );

    fireEvent.click(screen.getByRole('button', { name: /Tara \(Metadata-Önce\)/i }));
    expect(screen.getByRole('button', { name: /Kaynaklar Taranıyor\.\.\./i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Duraklat$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^İptal$/i })).toBeInTheDocument();

    resolveScan(
      new Response(JSON.stringify({ addedCount: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Tara \(Metadata-Önce\)/i })).not.toBeDisabled();
    });
  });

  it('InteractionSimulator: gerçekçi dizi akışı ve ±3 dB sınıf ses dengesi POST isteği', async () => {
    const asset = makeFinalAsset({
      eventId: 'ui_click',
      eventClass: 'micro',
      outputFilename: 'cyberpunk_ui_click_01.wav',
    });
    const onRefreshState = vi.fn(async () => {});

    render(
      <InteractionSimulator
        gameCode="cyberpunk"
        gameName="Cyberpunk 2077"
        scope="PREMIUM"
        finals={[asset]}
        classGainOffsetsDb={{ micro: 0, interaction: 0, functional: 0, signature: 0 }}
        onRefreshState={onRefreshState}
        onNotify={vi.fn()}
      />
    );

    // Realistic sequence button toggles state to Diziyi Durdur (step 0 runs via setTimeout(..., 0))
    const seqBtn = screen.getByRole('button', { name: /Gerçekçi Etkileşim Dizisi Çal/i });
    fireEvent.click(seqBtn);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Diziyi Durdur/i })).toBeInTheDocument();
    });
    // Stop sequence cleanly so pending timers don't fire after unmount
    fireEvent.click(screen.getByRole('button', { name: /Diziyi Durdur/i }));

    // Adjust micro class slider (+2.0 dB) and apply to mastering
    const microSlider = screen.getByLabelText(/Mikro \(Seviye 1\) göreli ses ayarı/i);
    fireEvent.change(microSlider, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /Mastering'e Uygula/i }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/workspace/cyberpunk/class-gain-offsets',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"applyToMastered":true'),
        })
      );
    });
    expect(onRefreshState).toHaveBeenCalled();
  });

  it('BulkUploadModal: klasör yolu olay tahmini, toplu kalıp düzeltme, .wem uyarısı ve vgmstream-cli kılavuzu', () => {
    render(
      <BulkUploadModal
        open={true}
        gameCode="cyberpunk"
        scope="PREMIUM"
        defaultEventId="ui_open"
        onClose={vi.fn()}
        onCompleted={vi.fn()}
      />
    );

    const fileInput = document.getElementById('bulk-file-input') as HTMLInputElement;
    const validWav = new File([new Uint8Array([0x52, 0x49, 0x46, 0x46])], 'menu_open.wav', {
      type: 'audio/wav',
    });
    Object.defineProperty(validWav, 'webkitRelativePath', {
      value: 'UI/Menu/menu_open.wav',
      configurable: true,
    });
    const rawWem = new File([new Uint8Array([0x52, 0x49, 0x46, 0x46])], 'sfx_bank.wem', {
      type: 'application/octet-stream',
    });

    fireEvent.change(fileInput, { target: { files: [validWav, rawWem] } });

    // Raw .wem warning & guessed event from folder path
    expect(screen.getByText(/Ham oyun arşivi uzantısı tespit edildi \(1 dosya atlandı\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Tahmin: ui_open/i)).toBeInTheDocument();

    // Batch pattern reassignment
    const patternInput = screen.getByLabelText(/Klasör veya dosya kalıbı filtresi/i);
    const patternSelect = screen.getByLabelText(/Kalıp eşleşenlere atanacak olay/i);
    fireEvent.change(patternInput, { target: { value: 'Menu/' } });
    fireEvent.change(patternSelect, { target: { value: 'ui_close' } });
    fireEvent.click(screen.getByRole('button', { name: 'Eşleşenlere Uygula' }));

    const rowSelect = screen.getByLabelText('menu_open.wav için hedef olay') as HTMLSelectElement;
    expect(rowSelect.value).toBe('ui_close');

    // vgmstream-cli offline conversion help drawer
    fireEvent.click(screen.getByRole('button', { name: /Dönüştürme Kılavuzu \(vgmstream-cli\)/i }));
    expect(screen.getByLabelText(/Çevrimdışı Oyun Sesi Dönüştürme Kılavuzu/i)).toBeInTheDocument();
    expect(screen.getByText(/Get-ChildItem -Recurse -Include \*\.wem,\*\.awc/i)).toBeInTheDocument();
    expect(screen.getByText(/vgmstream-cli -S 0/i)).toBeInTheDocument();
  });
});

function makeComplianceReport(overrides: Partial<FlowComplianceReport> = {}): FlowComplianceReport {
  return {
    generatedAt: '2026-12-18T10:00:00.000Z',
    includedThemes: ['cyberpunk'],
    scope: 'PREMIUM',
    packId: 'cyberpunk-v310',
    totalFiles: 3,
    targetTotalFiles: 27,
    canDownload: true,
    ajvValid: true,
    ajvErrors: [],
    blockingErrors: [],
    warnings: [
      {
        severity: 'warning',
        code: 'MISSING_CORE_EVENTS',
        gameCode: 'cyberpunk',
        message: 'Cyberpunk 2077: 20 çekirdek olay henüz seçilmedi (MISSING).',
      },
    ],
    missingEventIdsByTheme: { cyberpunk: ['end', 'pause'] },
    personalUseOnlySummary: {
      totalEntries: 3,
      commercialSafeCount: 0,
      personalUseOnlyCount: 3,
      soundtrackCount: 1,
      commercialSafeFiles: [],
      personalUseOnlyFiles: ['cyberpunk/cyberpunk_start_01.wav'],
    },
    creditsSummary: { ready: true, lineCount: 12 },
    specPresent: true,
    perTheme: [
      {
        gameCode: 'cyberpunk',
        themeName: 'Cyberpunk 2077',
        selectedCount: 3,
        missingCoreCount: 20,
        idealCount: 2,
        outOfWindowCount: 1,
        kaynakKisaCount: 0,
        personalUseOnlyCount: 3,
      },
    ],
    ...overrides,
  };
}

describe('Aşama 4 ve 4-0 DOM bileşen doğrulamaları', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
  });

  it('InteractionSimulator: signature kaydırıcısı 0 dB tavanında kilitlenir ve tavan aşımı uyarısı gösterir', () => {
    const asset = makeFinalAsset({
      eventId: 'start',
      eventClass: 'signature',
      outputFilename: 'cyberpunk_start_01.wav',
    });

    render(
      <InteractionSimulator
        gameCode="cyberpunk"
        gameName="Cyberpunk 2077"
        scope="PREMIUM"
        finals={[asset]}
        classGainOffsetsDb={{ micro: 0, interaction: 0, functional: 0, signature: 2 }}
        onRefreshState={vi.fn(async () => {})}
        onNotify={vi.fn()}
      />
    );

    const sigSlider = screen.getByLabelText(/İmza \(Seviye 4\) göreli ses ayarı/i) as HTMLInputElement;
    expect(sigSlider.min).toBe('-3');
    expect(sigSlider.max).toBe('0');
    expect(sigSlider.value).toBe('0');
    expect(
      screen.getByText(/Tavan sınırı \(-3 dBFS\): İstenen \+2\.0 dB yerine 0\.0 dB uygulanır/i)
    ).toBeInTheDocument();
  });

  it('CatalogFlowPanel: hedef dışı süre uyarısı, alias dolu bilgisi ve Resmî OST kesit önerisi kısayolu', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            gameCode: 'cyberpunk',
            eventId: 'start',
            recommendations: [
              {
                candidateId: 'CP_OST_01',
                candidateTitle: 'V (Cyberpunk 2077 OST)',
                durationSec: 42.0,
                suggestedStartSec: 4.5,
                suggestedEndSec: 7.0,
                sliceDurationSec: 2.5,
                sourceClass: 'C',
                labelTr: '4.5–7.0 s (2.50 s) · doğal decay',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    const shortStartCand = makeCandidate({
      id: 'CP_SHORT_01',
      originType: 'original_game',
      sourceClass: 'A',
      catalogSection: 'game_own',
      targetEventHint: 'start',
      matchedEventIds: ['start'],
      sourceTitle: 'Tiny Start Ping',
      isMetadataOnly: false,
      dsp: { ...makeCandidate().dsp, durationSec: 0.45 },
    });
    const verifiedOst = makeCandidate({
      id: 'CP_OST_01',
      sourceClass: 'C',
      catalogSection: 'game_own',
      officialOstVerified: true,
    });
    const onOpenSliceModal = vi.fn();

    const { rerender } = render(
      <CatalogFlowPanel
        gameCode="cyberpunk"
        scope="PREMIUM"
        selectedEventId="start"
        onSelectEventId={vi.fn()}
        onScopeChange={vi.fn()}
        candidates={[shortStartCand, verifiedOst]}
        unreachableSources={[]}
        finals={[]}
        modalOpen={false}
        activeAudioId={null}
        progressRatio={0}
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
        onOpenSliceModal={onOpenSliceModal}
        onOpenManualUpload={vi.fn()}
        onOpenAutoSuggest={vi.fn()}
        onStateMutated={vi.fn(async () => {})}
        onNotify={vi.fn()}
      />
    );

    fireEvent.click(screen.getByLabelText(/Tüm havuzu göster/i));
    expect(screen.getByText(/^hedef süreden kısa$/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Resmî OST'den kesit öner/i }));
    await waitFor(() => {
      expect(screen.getByText(/4\.5s–7\.0s \(2\.5s\)/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Kesit Aç/i }));
    expect(onOpenSliceModal).toHaveBeenCalledWith(verifiedOst, 'start', 1, 4.5, 7.0);

    // Alias-covered info callout when ui_dropdown is empty while ui_open has finals/candidates
    const uiOpenCand = makeCandidate({
      id: 'CP_UI_01',
      originType: 'original_game',
      sourceClass: 'A',
      targetEventHint: 'ui_open',
      matchedEventIds: ['ui_open'],
      sourceTitle: 'Cyberdeck Open',
      dsp: { ...makeCandidate().dsp, durationSec: 0.3 },
    });
    const uiOpenFinal = makeFinalAsset({ eventId: 'ui_open' });

    rerender(
      <CatalogFlowPanel
        gameCode="cyberpunk"
        scope="PREMIUM"
        selectedEventId="ui_dropdown"
        onSelectEventId={vi.fn()}
        onScopeChange={vi.fn()}
        candidates={[uiOpenCand]}
        unreachableSources={[]}
        finals={[uiOpenFinal]}
        modalOpen={false}
        activeAudioId={null}
        progressRatio={0}
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
        onOpenSliceModal={onOpenSliceModal}
        onOpenManualUpload={vi.fn()}
        onOpenAutoSuggest={vi.fn()}
        onStateMutated={vi.fn(async () => {})}
        onNotify={vi.fn()}
      />
    );

    expect(
      screen.getByText(/Bilgi: bu olayın alias karşılığı dolu/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /→ ui_open/i })).toBeInTheDocument();
  });

  it('FlowComplianceModal: sarı uyarılarda indirmeye izin verir, kırmızı hatalarda ZIP butonunu kilitler', async () => {
    let returnBlocking = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify(
            returnBlocking
              ? makeComplianceReport({
                  canDownload: false,
                  ajvValid: false,
                  ajvErrors: ['/entries/0/embeddedGainDb must be <= 0'],
                  blockingErrors: [
                    {
                      severity: 'error',
                      code: 'AJV_SCHEMA_INVALID',
                      message: 'Manifest şema doğrulaması başarısız.',
                    },
                  ],
                })
              : makeComplianceReport()
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    render(
      <FlowComplianceModal
        open={true}
        activeGame="cyberpunk"
        activeScope="PREMIUM"
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('PASS')).toBeInTheDocument();
    });
    expect(screen.getByText(/Uyarılar \(1 — İndirmeyi Engellemez\)/i)).toBeInTheDocument();
    const downloadLink = screen.getByRole('link', { name: /Flow 3\.1\.0 ZIP İndir \(3\)/i });
    expect(downloadLink).toHaveAttribute(
      'href',
      '/api/export/zip?themes=cyberpunk&scope=PREMIUM'
    );

    // Toggle Red Dead Redemption 2 theme checkbox and re-audit with blocking error
    returnBlocking = true;
    fireEvent.click(screen.getByRole('checkbox', { name: /Red Dead Redemption 2/i }));

    await waitFor(() => {
      expect(screen.getByText(/İndirmeyi Engelleyen Hatalar \(1\)/i)).toBeInTheDocument();
    });
    const disabledBtn = screen.getByRole('button', { name: /Flow 3\.1\.0 ZIP İndir/i });
    expect(disabledBtn).toBeDisabled();
  });

  it('RestoreBackupModal, localAutoBackup klasör yazımı ve Red Dead Redemption 2 primary_organic rozeti', async () => {
    const onRestoreIdb = vi.fn().mockResolvedValue(undefined);
    const onRestoreJson = vi.fn().mockResolvedValue(undefined);
    const onRestoreZip = vi.fn().mockResolvedValue(undefined);

    render(
      <RestoreBackupModal
        open={true}
        idbChoicesCount={12}
        hasIdbSnapshot={true}
        busy={false}
        onClose={vi.fn()}
        onRestoreFromIdb={onRestoreIdb}
        onRestoreFromChoicesJson={onRestoreJson}
        onRestoreFromZip={onRestoreZip}
      />
    );

    expect(screen.getByText(/Önceki çalışmayı geri yükle\?/i)).toBeInTheDocument();
    expect(screen.getByText(/12 kayıtlı seçim\/tercih/i)).toBeInTheDocument();
    expect(screen.getByText(/Seçim JSON dosyasından geri yükle/i)).toBeInTheDocument();
    expect(screen.getByText(/Tam yedek ZIP dosyasından geri yükle/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Tarayıcı IndexedDB \(v2\) kaydından geri yükle/i }));
    await waitFor(() => expect(onRestoreIdb).toHaveBeenCalledTimes(1));

    // Mock File System Access API directory handle write
    let writtenText = '';
    const mockDir: LocalDirHandleLike = {
      name: 'FlowBackups',
      queryPermission: async () => 'granted',
      getFileHandle: async () => ({
        createWritable: async () => ({
          write: async (data) => {
            writtenText = String(data);
          },
          close: async () => {},
        }),
      }),
    };
    const writeRes = await writeAutoBackupToDirectory(mockDir, {
      schemaVersion: '1.0.0',
      exportedAt: '2026-12-19T10:00:00.000Z',
      themes: {},
    });
    expect(writeRes.ok).toBe(true);
    expect(writtenText).toContain('"schemaVersion": "1.0.0"');
    expect(formatAutoBackupLabel(writeRes.savedAt, 'FlowBackups')).toMatch(
      /Son otomatik yedek: \d{2}:\d{2} \(FlowBackups\)/
    );

    // Paper themeSourceRole UI badge on FinalSoundCard
    const paperAsset = makeFinalAsset({
      id: 'FP001',
      candidateId: 'PA001',
      gameCode: 'paper',
      category: 'start',
      eventId: 'ui_click',
      eventClass: 'micro',
      slotIndex: 1,
      outputFilename: 'paper_ui_click_01.wav',
      relativeZipPath: 'paper/paper_ui_click_01.wav',
      sourceName: 'Kenney (OpenGameArt)',
      sourceTitle: 'click_001.ogg',
      sourceAuthor: 'Kenney',
      sourceUrl: 'https://opengameart.org/content/interface-sounds',
      originType: 'licensed_alternative',
      sourceClass: 'D',
      themeSourceRole: 'primary_organic',
      licenseInfo: 'CC0',
      licenseVerified: true,
      personalUseOnly: false,
      originalFile: 'click_001.ogg',
      trimStartSec: 0,
      trimEndSec: 0.1,
    });
    render(
      <FinalSoundCard
        asset={paperAsset}
        activeAudioId={null}
        progressRatio={0}
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
      />
    );
    expect(screen.getByText(/Organik Referans \/ Birincil Tema Kaynağı/i)).toBeInTheDocument();
  });

  it('FinalSoundCard C-, Paper dijital yedek ve tam jingle rozetleri ile iframe showDirectoryPicker engelini doğrular', () => {
    // 1) C- unverified commercial OST badge
    const cMinusAsset = makeFinalAsset({
      id: 'FR001',
      candidateId: 'RD001',
      gameCode: 'rdr2',
      category: 'end',
      eventId: 'end',
      eventClass: 'signature',
      slotIndex: 1,
      outputFilename: 'rdr2_end_01.wav',
      relativeZipPath: 'rdr2/rdr2_end_01.wav',
      sourceName: 'Archive.org (the-music-of-red-dead-redemption-2)',
      sourceTitle: '04 Mountain Finale',
      originType: 'original_soundtrack',
      sourceClass: 'C',
      officialVerified: false,
      licenseInfo: 'COMMERCIAL_OST_UNVERIFIED_UPLOADER (personalUseOnly)',
      licenseVerified: false,
      personalUseOnly: true,
      tailCutDetected: false,
      verification: {
        ...makeFinalAsset().verification,
        measuredDurationSec: 5.46,
        tailCutDetected: false,
      },
    });
    render(
      <FinalSoundCard
        asset={cMinusAsset}
        activeAudioId={null}
        progressRatio={0}
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
      />
    );
    expect(
      screen.getByText(/Sınıf C- · ticari OST kaydı \(yayıncı doğrulanmadı\)/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/ideal pencerenin üstünde, doğal atak\/decay korunur/i)
    ).toBeInTheDocument();

    // 2) Paper Kenney digital fallback warning
    const kenneyAsset = makeFinalAsset({
      id: 'FP901',
      candidateId: 'PP901',
      gameCode: 'paper',
      category: 'start',
      eventId: 'ui_click',
      eventClass: 'micro',
      slotIndex: 1,
      outputFilename: 'paper_ui_click_01.wav',
      relativeZipPath: 'paper/paper_ui_click_01.wav',
      sourceName: 'Kenney Interface Sounds (CC0)',
      sourceTitle: 'click_001.ogg',
      sourceUrl: 'https://kenney.nl/assets/interface-sounds',
      originType: 'licensed_alternative',
      sourceClass: 'D',
      licenseInfo: 'CC0 1.0',
      licenseVerified: true,
      personalUseOnly: false,
    });
    render(
      <FinalSoundCard
        asset={kenneyAsset}
        activeAudioId={null}
        progressRatio={0}
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
      />
    );
    expect(
      screen.getByText(/Dijital arayüz sesi, organik değil · dijital yedek/i)
    ).toBeInTheDocument();

    // 3) iframe environment reports unsupported for showDirectoryPicker
    const origTop = window.top;
    Object.defineProperty(window, 'top', {
      configurable: true,
      get: () => ({}),
    });
    (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker = vi.fn();
    try {
      expect(isInsideIframe()).toBe(true);
      expect(isFileSystemAccessSupported()).toBe(false);
    } finally {
      Object.defineProperty(window, 'top', {
        configurable: true,
        get: () => origTop,
      });
      delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    }
  });

  it('Otomatik Küratör: üst 3 aday, daraltılmış Tüm adaylar (N), özet şeridi, kilit/yeniden seç ve Aile önizlemesi', () => {
    const cands = [1, 2, 3, 4].map((n) =>
      makeCandidate({
        id: `CP00${n}`,
        sourceTitle: `ui_menu_click_0${n}`,
        targetEventHint: 'ui_click',
        matchedEventIds: ['ui_click'],
        matchedKeywords: ['ui_menu', 'click'],
        dsp: {
          ...makeCandidate().dsp,
          durationSec: 0.1 + n * 0.02,
        },
      })
    );
    const assigned = makeFinalAsset({
      id: 'FA_LOCK',
      candidateId: 'CP001',
      eventId: 'ui_click',
      eventClass: 'micro',
      outputFilename: 'cyberpunk_ui_click_01.wav',
      isLocked: true,
      autoCurated: true,
      selectionRationale: 'oyun sesi · ideal pencere · tailCut yok · aile: kuru HUD',
      scoreBreakdown: {
        identityClass: 30,
        eventFunction: 24,
        comfort: 18,
        familyFit: 15,
        technical: 10,
        total: 97,
      },
    });

    render(
      <CatalogFlowPanel
        gameCode="cyberpunk"
        scope="PREMIUM"
        selectedEventId="ui_click"
        onSelectEventId={vi.fn()}
        onScopeChange={vi.fn()}
        candidates={cands}
        unreachableSources={[]}
        finals={[assigned]}
        gameOnlyMode={true}
        modalOpen={false}
        activeAudioId={null}
        progressRatio={0}
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
        onOpenSliceModal={vi.fn()}
        onOpenManualUpload={vi.fn()}
        onOpenAutoSuggest={vi.fn()}
        onOpenFamilyPreview={vi.fn()}
        onStateMutated={async () => {}}
        onNotify={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: /Temayı otomatik kur/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Sadece oyun sesi/i)).toBeChecked();
    expect(screen.getByText(/En İyi 3 Aday/i)).toBeInTheDocument();
    const toggleAllBtn = screen.getByRole('button', { name: /Tüm adaylar \(4\)/i });
    expect(toggleAllBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggleAllBtn);
    expect(toggleAllBtn).toHaveAttribute('aria-expanded', 'true');

    // Summary strip + lock + reroll + rationale visible
    expect(screen.getByText(/Otomatik dolu:/i)).toBeInTheDocument();
    expect(screen.getByText(/mikro nesne:/i)).toBeInTheDocument();
    expect(screen.getByText(/Kilitli/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Bu olayı yeniden seç/i })).toBeInTheDocument();
    expect(screen.getAllByText(/oyun sesi · ideal pencere/i).length).toBeGreaterThanOrEqual(1);

    // InteractionSimulator Aile önizlemesi button
    render(
      <InteractionSimulator
        gameCode="cyberpunk"
        gameName="Cyberpunk 2077"
        scope="PREMIUM"
        finals={[assigned]}
      />
    );
    expect(screen.getAllByRole('button', { name: /^Aile önizlemesi$/i }).length).toBe(2);
  });
});




