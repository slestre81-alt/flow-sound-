import {
  evaluateDurationWindowStatus,
  isKenneyDigitalPack,
  shouldPreferFullJingleForEvent,
} from './rules';
import {
  evaluateNegativeOutcomeMismatch,
  evaluatePromoTrackMismatch,
  evaluateSemanticEventMismatch,
} from './soundDictionary';
import { CORE_SOUND_EVENTS, SOUND_EVENT_MAP } from './taxonomy';
import type {
  AutoCuratorCandidateEvaluation,
  AutoCuratorMode,
  AutoCuratorScoreBreakdown,
  AutoCuratorThemeReport,
  CandidateAudio,
  FinalSoundAsset,
  GameCode,
  OpposingPairMatch,
  SoundEventId,
} from './types';

export interface ThemeSoundFamilySpec {
  labelTr: string;
  keywords: string[];
  spectralMinHz: number;
  spectralMaxHz: number;
  defaultGameOnly: boolean;
}

export const THEME_SOUND_FAMILIES: Record<GameCode, ThemeSoundFamilySpec> = {
  paper: {
    labelTr: 'organik masaüstü (kâğıt/kitap/kalem/ahşap/mbira)',
    keywords: [
      'paper', 'page', 'pages', 'book', 'pencil', 'pen', 'wood', 'wooden', 'felt',
      'ceramic', 'cup', 'bell', 'chime', 'chimes', 'piano', 'mbira', 'kalimba',
      'bowl', 'singing bowl', 'tibetan', 'triangle', 'typewriter', 'calculator',
      'stapler', 'punch', 'drawer', 'lamp', 'switch', 'card', 'sheet', 'notebook',
      'desk', 'cork', 'glass', 'kâğıt', 'kağıt', 'kitap', 'kalem', 'ahşap', 'keçe',
      'seramik', 'çan', 'piyano', 'gong',
    ],
    spectralMinHz: 200,
    spectralMaxHz: 5200,
    defaultGameOnly: false,
  },
  cyberpunk: {
    labelTr: 'kuru HUD',
    keywords: [
      'ui_menu', 'ui_main_menu', 'ui_hacking', 'ui_jingle', 'hud', 'cyber', 'synth',
      'perk', 'quest', 'skillcheck', 'press_to_continue', 'cyberpunk', 'outsider',
      'rebel', 'night city', 'netrunner', '01 v', 'value_up', 'map_pin', 'onpress',
      'hover', 'mouse_click', 'enter', 'exit', 'open_tab',
    ],
    spectralMinHz: 200,
    spectralMaxHz: 8500,
    defaultGameOnly: true,
  },
  rdr2: {
    labelTr: 'ahşap / pirinç / deri / kâğıt / OST',
    keywords: [
      'wood', 'wooden', 'brass', 'leather', 'paper', 'page', 'pocket watch', 'watch',
      'clock', 'bell', 'banjo', 'guitar', 'fiddle', 'harmonica', 'cello', 'piano',
      'gang', 'mountain', 'red', 'american', 'venom', 'moonlight', 'outlaw', 'horse',
      'saddle', 'coin', 'latch', 'drawer', 'book', 'cup', 'ahşap', 'pirinç', 'deri',
      'kâğıt', 'cep saati', 'ost', 'soundtrack', 'rdr2',
    ],
    spectralMinHz: 180,
    spectralMaxHz: 4800,
    defaultGameOnly: true,
  },
  witcher3: {
    labelTr: 'ortaçağ ahşap / parşömen / lavta',
    keywords: ['wood', 'parchment', 'paper', 'lute', 'bell', 'sword', 'leather', 'witcher', 'gwent', 'ui_'],
    spectralMinHz: 180,
    spectralMaxHz: 5500,
    defaultGameOnly: true,
  },
  eldenring: {
    labelTr: 'gotik taş / katedral çanı / yaylı',
    keywords: ['stone', 'bell', 'chime', 'grace', 'elden', 'organ', 'strings', 'ui_'],
    spectralMinHz: 180,
    spectralMaxHz: 5200,
    defaultGameOnly: true,
  },
  gta6: {
    labelTr: 'modern neon HUD / sentetik analog',
    keywords: ['hud', 'ui_', 'neon', 'analog', 'synth', 'gta', 'vice'],
    spectralMinHz: 220,
    spectralMaxHz: 7800,
    defaultGameOnly: true,
  },
  ds2: {
    labelTr: 'metalik / kıyı yankısı / dijital sinyal',
    keywords: ['chiral', 'metal', 'sonar', 'ping', 'beep', 'death stranding', 'ds2', 'ui_'],
    spectralMinHz: 240,
    spectralMaxHz: 7600,
    defaultGameOnly: true,
  },
};

export const OPPOSING_PAIR_DEFINITIONS: Array<[SoundEventId, SoundEventId]> = [
  ['ui_open', 'ui_close'],
  ['ui_toggle_on', 'ui_toggle_off'],
  ['pause', 'resume'],
  ['break_start', 'break_end'],
  ['start', 'end'],
];

export const MAX_MICRO_INTERACTION_OBJECTS = 4;

export function getDefaultGameOnlyMode(gameCode: GameCode): boolean {
  return THEME_SOUND_FAMILIES[gameCode]?.defaultGameOnly ?? true;
}

export function isGameAudioCandidate(cand: Pick<CandidateAudio, 'originType' | 'sourceClass'>): boolean {
  if (
    cand.originType === 'original_game' ||
    cand.originType === 'original_soundtrack' ||
    cand.originType === 'user_upload'
  ) {
    return true;
  }
  return cand.sourceClass === 'A' || cand.sourceClass === 'B' || cand.sourceClass === 'C';
}

export function extractObjectFamily(
  cand: Pick<CandidateAudio, 'sourceTitle' | 'sourceName' | 'gameEventName' | 'matchedKeywords' | 'gameCode'>
): { family: string; stem: string } {
  const raw = `${cand.gameEventName ?? ''} ${cand.sourceTitle ?? ''}`.toLowerCase();
  const baseStem = raw
    .replace(/[_-]?(on|off|open|close|opening|closing|start|end|enter|exit|up|down|#?\d+)\b/g, ' ')
    .replace(/\.(ogg|mp3|wav|flac)$/g, '')
    .replace(/[^a-z0-9çğıöşü]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);

  if (cand.gameCode === 'paper') {
    if (/(page|paper|book|torn|ball paper|punch|newspaper)/.test(raw)) return { family: 'paper_book', stem: baseStem || 'paper_book' };
    if (/(calculator|typewriter|pen|pencil)/.test(raw)) return { family: 'desk_key_pen', stem: baseStem || 'desk_key_pen' };
    if (/(wood|wooden|drawer|stapler|door|knock|cup|metal box|lid)/.test(raw)) return { family: 'wood_desk', stem: baseStem || 'wood_desk' };
    if (/(switch|lamp)/.test(raw)) return { family: 'lamp_switch', stem: baseStem || 'lamp_switch' };
    if (/(mbira|kalimba|piano)/.test(raw)) return { family: 'mbira', stem: baseStem || 'mbira' };
    if (/(bell|chime|triangle|bowl|gong)/.test(raw)) return { family: 'bell_bowl', stem: baseStem || 'bell_bowl' };
    if (isKenneyDigitalPack({ sourceName: cand.sourceName, sourceTitle: cand.sourceTitle })) {
      return { family: 'kenney_digital', stem: baseStem || 'kenney_digital' };
    }
    return { family: 'other_paper', stem: baseStem || 'other_paper' };
  }

  if (cand.gameCode === 'cyberpunk') {
    if (/map_pin/.test(raw)) return { family: 'cp_map_pin', stem: 'ui_menu_map_pin' };
    if (/perk_buy/.test(raw)) return { family: 'cp_perk', stem: 'ui_menu_perk_buy' };
    if (/ui_jingle/.test(raw)) return { family: 'cp_jingle', stem: baseStem || 'cp_jingle' };
    if (/ui_(main_)?menu/.test(raw)) return { family: 'cp_hud_menu', stem: 'ui_menu' };
    if (/ui_hacking/.test(raw)) return { family: 'cp_hacking', stem: 'ui_hacking' };
    if (/(01 v|05 outsider|ost|soundtrack)/.test(raw)) return { family: 'cp_ost', stem: baseStem || 'cp_ost' };
    return { family: 'cp_other', stem: baseStem || 'cp_other' };
  }

  if (cand.gameCode === 'rdr2') {
    if (/(drawer|wood|wooden|door|knock|stapler)/.test(raw)) return { family: 'rdr2_wood', stem: baseStem || 'rdr2_wood' };
    if (/(brass|coin|bell|watch|clock|latch)/.test(raw)) return { family: 'rdr2_brass_clock', stem: baseStem || 'rdr2_brass_clock' };
    if (/(leather|saddle|strap)/.test(raw)) return { family: 'rdr2_leather', stem: baseStem || 'rdr2_leather' };
    if (/(paper|page|book|card|ledger)/.test(raw)) return { family: 'rdr2_paper', stem: baseStem || 'rdr2_paper' };
    return { family: 'rdr2_ost', stem: baseStem || 'rdr2_ost' };
  }

  return { family: baseStem.split('_')[0] || 'general', stem: baseStem || 'general' };
}

function getCandidateDurationSec(cand: CandidateAudio): number {
  if (cand.dsp?.durationSec && cand.dsp.durationSec > 0) return cand.dsp.durationSec;
  return cand.estimatedDurationSec ?? 0;
}

function getKeywordOverlapScore(cand: CandidateAudio, eventId: SoundEventId): number {
  const text = `${cand.sourceTitle} ${cand.gameEventName ?? ''} ${(cand.matchedKeywords ?? []).join(' ')}`.toLowerCase();
  let score = 0;
  if (cand.targetEventHint === eventId) score += 6;
  if (Array.isArray(cand.matchedEventIds) && cand.matchedEventIds.includes(eventId)) score += 4;
  const evTokens: Partial<Record<SoundEventId, string[]>> = {
    ui_click: ['click', 'mouse_click', 'key', 'tap', 'tik'],
    ui_select: ['select', 'onpress', 'press', 'confirm', 'key'],
    ui_hover: ['hover', 'over', 'soft', 'tick', 'key'],
    ui_open: ['open', 'opening', 'page', 'turned'],
    ui_close: ['close', 'closing', 'closed', 'back'],
    ui_tab: ['tab', 'open_tab', 'page', 'switch'],
    ui_toggle_on: ['toggle_on', '_on', 'pin_on', 'switch', 'lamp'],
    ui_toggle_off: ['toggle_off', '_off', 'pin_off', 'cap', 'off'],
    ui_slider: ['slider', 'value_up', 'tick', 'scroll', 'typewriter'],
    ui_dropdown: ['dropdown', 'menu', 'space', 'list'],
    ui_check: ['check', 'stapler', 'confirm', 'tick'],
    ui_save: ['save', 'perk_buy_master', 'punch', 'confirm'],
    ui_reset: ['reset', 'undo', 'ball paper', 'clear'],
    pause: ['pause', 'start', 'closed book', 'attributes'],
    resume: ['resume', 'enter', 'pages', 'return'],
    cancel: ['cancel', 'torn', 'back', 'abort'],
    break_start: ['break', 'exit', 'muffled', 'triangle', 'rest'],
    break_end: ['break', 'perk_buy_minor', 'triangle', 'resume', 'bell'],
    start: ['start', 'press_to_continue', 'skillcheck', 'mbira', 'chime', 'gang', '01 v'],
    end: ['end', 'success', 'level_up', 'complete', 'bell', 'bowl', 'finale', 'outsider'],
    theme_switch: ['quest_new', 'switch', 'theme', 'mbira', 'red'],
    app_welcome: ['welcome', 'mbira', 'chime', 'intro'],
    breath_start: ['breath', 'bowl', 'tibetan'],
    hyperfocus_alert: ['bell', 'alert', 'chime', 'remind'],
    mindpark_add: ['pencil', 'note', 'write', 'paper'],
    return_focus: ['chime', 'return', 'focus', 'bell'],
    stuck_mode: ['cup', 'ceramic', 'pause', 'soft'],
    deepfocus_enter: ['drawer', 'opening', 'enter', 'deep'],
    deepfocus_exit: ['drawer', 'closing', 'exit', 'deep'],
    fullscreen: ['lid', 'box', 'expand', 'open'],
    media_import: ['pages', 'import', 'load'],
    backup_success: ['backup', 'mbira', 'success', 'save'],
    error: ['knock', 'error', 'warn', 'thud'],
    notification: ['notification', 'mbira', 'chime', 'bell'],
    library_open: ['library', 'book', 'open'],
  };
  const tokens = evTokens[eventId] ?? [eventId.replace(/_/g, ' ')];
  if (tokens.some((tok) => text.includes(tok))) score += 3;
  return Math.min(11, score);
}

/**
 * Computes the deterministic 0..100 Auto-Curator score breakdown + hard exclusions.
 * Zero API calls — purely local metadata + cached DSP signal metrics.
 */
export function evaluateCandidateForAutoCurator(
  cand: CandidateAudio,
  eventId: SoundEventId,
  options: {
    gameOnlyMode?: boolean;
    preferredObjectFamilies?: Set<string>;
  } = {}
): AutoCuratorCandidateEvaluation {
  const gameCode = cand.gameCode;
  const spec = SOUND_EVENT_MAP[eventId];
  const familySpec = THEME_SOUND_FAMILIES[gameCode] ?? THEME_SOUND_FAMILIES.paper;
  const gameOnlyMode = options.gameOnlyMode ?? getDefaultGameOnlyMode(gameCode);
  const durSec = getCandidateDurationSec(cand);
  const isGame = isGameAudioCandidate(cand);
  const isKenney =
    gameCode === 'paper' &&
    isKenneyDigitalPack({
      sourceName: cand.sourceName,
      sourceUrl: cand.sourceUrl,
      sourceTitle: cand.sourceTitle,
    });
  const sourceKind: 'game_audio' | 'stock' = isGame ? 'game_audio' : 'stock';
  const objInfo = extractObjectFamily(cand);
  const badges: string[] = [];
  const hardExclusions: string[] = [];

  // --- HARD EXCLUSIONS (independent of score; NEVER hidden, excluded from auto-selection) ---
  if (cand.vocalStatus === 'vocal') {
    hardExclusions.push('vokal/konuşma tespit edildi');
  } else if (
    cand.vocalStatus === 'possible_vocal' &&
    typeof cand.dsp?.speechBandRatio === 'number' &&
    cand.dsp.speechBandRatio > 0.72 &&
    spec.importance !== 'signature'
  ) {
    hardExclusions.push('yüksek konuşma bandı ihtimali');
  }
  if ((cand.dsp?.clippedSampleCount ?? 0) > 0 || (durSec > 0 && cand.dsp?.peakDbfs >= -0.1)) {
    hardExclusions.push('clipping tespit edildi');
  }
  const semMismatch = evaluateSemanticEventMismatch(cand, eventId);
  if (semMismatch.hasMismatch) {
    hardExclusions.push(semMismatch.warningBadge ?? 'olayla ilgisiz anahtar kelime');
    badges.push(semMismatch.warningBadge ?? 'olayla ilgisiz');
  }
  const matchText = `${cand.sourceTitle} ${cand.gameEventName ?? ''} ${cand.sourceName} ${(cand.matchedKeywords ?? []).join(' ')}`;
  const negMismatch = evaluateNegativeOutcomeMismatch(matchText, eventId);
  if (negMismatch.isNegative) {
    hardExclusions.push(negMismatch.warningBadge ?? 'olumsuz/başarısızlık anlamı');
    badges.push(negMismatch.warningBadge ?? 'olumsuz sonuç');
  }
  const promoMismatch = evaluatePromoTrackMismatch(
    matchText,
    spec.importance === 'signature' ? 'start' : eventId
  );
  if (promoMismatch.isPromo) {
    hardExclusions.push(promoMismatch.warningBadge ?? 'tanıtım/ön sipariş parçası');
    badges.push(promoMismatch.warningBadge ?? 'tanıtım parçası');
  }
  const isSignatureTailCut =
    spec.importance === 'signature' &&
    durSec > 0 &&
    durSec <= 15 &&
    cand.dsp?.tailCutDetected === true;
  if (isSignatureTailCut) {
    hardExclusions.push('imza sesinin kuyruğu kesik (tailCut)');
    badges.push('tailCut');
  }
  if (cand.isSeriesOtherGame || cand.catalogSection === 'franchise_other_game') {
    hardExclusions.push('aynı serinin başka oyunu (otomatik seçimden hariç)');
    badges.push('başka oyun');
  }
  if (
    spec.importance !== 'signature' &&
    (cand.sourceClass === 'C' || cand.originType === 'original_soundtrack') &&
    durSec > 15
  ) {
    hardExclusions.push('uzun OST yalnızca imza olaylarda kullanılır');
  }
  if (isKenney) {
    hardExclusions.push('dijital arayüz sesi, organik değil');
    badges.push('dijital yedek');
  }
  if (gameOnlyMode && !isGame) {
    hardExclusions.push('yalnızca oyun sesi modu (stok hariç)');
  }
  if (cand.isRejected) {
    hardExclusions.push('kullanıcı tarafından reddedildi');
  }

  // --- 1. Identity / Source Class (0..30) ---
  let identityClass = 10;
  if (cand.sourceClass === 'A') identityClass = 30;
  else if (cand.sourceClass === 'B') identityClass = 27;
  else if (cand.sourceClass === 'C') {
    identityClass = cand.officialVerified === false || cand.officialOstVerified === false ? 20 : 25;
    if (cand.officialVerified === false || cand.officialOstVerified === false) {
      badges.push('C-: yayıncı doğrulanmadı');
    }
  } else if (cand.sourceClass === 'D') {
    if (gameCode === 'paper' && !isKenney && cand.themeSourceRole === 'primary_organic') {
      identityClass = 27;
    } else if (isKenney) {
      identityClass = 15;
      badges.push('dijital yedek');
    } else {
      identityClass = 21;
    }
  } else if (cand.sourceClass === 'E') identityClass = 12;
  else identityClass = 8;
  if (cand.licenseVerified && sourceKind === 'stock') {
    identityClass = Math.min(30, identityClass + 2);
  }

  // --- 2. Event Function (duration + keyword match) (0..25) ---
  const durWin = evaluateDurationWindowStatus(durSec, eventId);
  let durPoints = 6;
  if (durSec <= 0) {
    durPoints = 5;
  } else if (durWin.tier === 'ideal') {
    durPoints = 14;
  } else if (durWin.tier === 'acceptable') {
    durPoints = 10;
  } else if (spec.importance === 'signature' && durSec > 15) {
    // Long OST track sliceable cleanly
    durPoints = 11;
  } else {
    durPoints = 3;
    badges.push(durWin.badgeText ?? 'pencere dışı');
  }
  const fullPref = shouldPreferFullJingleForEvent({
    eventId,
    durationSec: durSec,
    tailCutDetected: cand.dsp?.tailCutDetected,
  });
  if (fullPref.preferFull && durWin.tier !== 'ideal') {
    durPoints = Math.min(14, durPoints + 2);
  }
  const kwPoints = getKeywordOverlapScore(cand, eventId);
  const eventFunction = Math.min(25, durPoints + kwPoints);

  // --- 3. Comfort (harshness / high-band energy, duration, micro brevity) (0..20) ---
  let comfort = 15;
  const highRatio = cand.dsp?.highBandRatio;
  if (typeof highRatio === 'number') {
    if (highRatio > 0.45) comfort -= 6;
    else if (highRatio > 0.25) comfort -= 3;
    else comfort += 3;
  } else {
    comfort += 1;
  }
  if (spec.importance === 'micro' && durSec > 0) {
    if (durSec <= 0.35) comfort += 2;
    else if (durSec > 1.2) comfort -= 4;
  } else if (spec.importance === 'signature' && durSec > 0 && durSec <= 6.5) {
    comfort += 2;
  }
  if (cand.dsp?.tailCutDetected) {
    comfort -= 3;
  }
  comfort = Math.max(0, Math.min(20, comfort));

  // --- 4. Family Fit (keywords + spectral centroid profile) (0..15) ---
  const corpus = `${cand.sourceTitle} ${cand.sourceName} ${cand.gameEventName ?? ''} ${(cand.matchedKeywords ?? []).join(' ')}`.toLowerCase();
  const hasFamilyKeyword =
    !isKenney && familySpec.keywords.some((kw) => corpus.includes(kw));
  const centroid = cand.dsp?.spectralCentroidHz;
  const inSpectralRange =
    typeof centroid === 'number'
      ? centroid >= familySpec.spectralMinHz && centroid <= familySpec.spectralMaxHz
      : false;
  let familyFit = 2;
  let familyStatus: 'in_family' | 'out_of_family' = 'out_of_family';
  if (isKenney) {
    familyFit = 3;
    familyStatus = 'out_of_family';
    badges.push('aile dışı');
  } else if (hasFamilyKeyword && (inSpectralRange || centroid === undefined)) {
    familyFit = 15;
    familyStatus = 'in_family';
  } else if (hasFamilyKeyword) {
    familyFit = 11;
    familyStatus = 'in_family';
  } else if (inSpectralRange && isGame) {
    familyFit = 10;
    familyStatus = 'in_family';
  } else if (inSpectralRange) {
    familyFit = 8;
    familyStatus = 'in_family';
  } else {
    familyFit = 2;
    familyStatus = 'out_of_family';
    badges.push('aile dışı');
  }
  if (
    options.preferredObjectFamilies &&
    options.preferredObjectFamilies.size > 0 &&
    options.preferredObjectFamilies.has(objInfo.family)
  ) {
    familyFit = Math.min(15, familyFit + 2);
  }

  // --- 5. Technical (clipping, silence, crest factor, -50 dBFS tail) (0..10) ---
  let technical = 8;
  if ((cand.dsp?.clippedSampleCount ?? 0) > 0) technical -= 5;
  if ((cand.dsp?.silenceRatio ?? 0) > 0.7) technical -= 3;
  else if ((cand.dsp?.silenceRatio ?? 0) <= 0.35) technical += 1;
  const crest = cand.dsp?.crestFactorDb;
  if (typeof crest === 'number' && crest >= 6 && crest <= 26) technical += 1;
  if (cand.dsp?.tailCutDetected && durSec <= 15) technical -= 2;
  technical = Math.max(0, Math.min(10, technical));

  const breakdown: AutoCuratorScoreBreakdown = {
    identityClass,
    eventFunction,
    comfort,
    familyFit,
    technical,
    total: identityClass + eventFunction + comfort + familyFit + technical,
  };

  if (sourceKind === 'stock') {
    badges.push('stok');
  }
  const isStockFallback = gameCode === 'rdr2' && sourceKind === 'stock' && spec.importance !== 'signature';
  const stockFallbackNote = isStockFallback ? 'stok (RDR2 UI sesi bulunamadı)' : undefined;
  if (stockFallbackNote) {
    badges.push(stockFallbackNote);
  }

  const parts: string[] = [];
  parts.push(isGame ? 'oyun sesi' : stockFallbackNote ?? 'stok');
  parts.push(
    durWin.tier === 'ideal'
      ? 'ideal pencere'
      : durWin.tier === 'acceptable'
      ? 'kabul penceresi'
      : durSec > 15 && spec.importance === 'signature'
      ? 'OST kesiti'
      : 'pencere dışı'
  );
  parts.push(cand.dsp?.tailCutDetected ? 'kuyruk kesik olabilir' : 'tailCut yok');
  parts.push(
    familyStatus === 'in_family' ? `aile: ${familySpec.labelTr.split(' (')[0]}` : 'aile dışı'
  );
  if (cand.vocalStatus === 'unknown' && (cand.sourceClass === 'C' || durSec > 12)) {
    parts.push('vokal: bilinmiyor');
  }

  return {
    candidateId: cand.id,
    eventId,
    breakdown,
    hardExclusions,
    excluded: hardExclusions.length > 0,
    familyStatus,
    objectFamily: objInfo.family,
    sourceKind,
    durationTier:
      durSec <= 0
        ? 'unknown'
        : durWin.tier === 'needs_slice'
        ? 'outside'
        : durWin.tier,
    isStockFallback,
    stockFallbackNote,
    badges: Array.from(new Set(badges)),
    rationale: parts.join(' · '),
  };
}

export function rankCandidatesForAutoCurator(
  candidates: CandidateAudio[],
  eventId: SoundEventId,
  options: {
    gameOnlyMode?: boolean;
    preferredObjectFamilies?: Set<string>;
    excludeCandidateIds?: Set<string>;
  } = {}
): AutoCuratorCandidateEvaluation[] {
  const excludedIds = options.excludeCandidateIds ?? new Set<string>();
  return candidates
    .filter((c) => c.status !== 'error')
    .map((c) => {
      const ev = evaluateCandidateForAutoCurator(c, eventId, options);
      if (excludedIds.has(c.id)) {
        return { ...ev, excluded: true, hardExclusions: [...ev.hardExclusions, 'bu oturumda başka slotta veya atlandı'] };
      }
      return ev;
    })
    .sort((a, b) => {
      if (a.excluded !== b.excluded) return a.excluded ? 1 : -1;
      if (a.breakdown.total !== b.breakdown.total) return b.breakdown.total - a.breakdown.total;
      return a.candidateId.localeCompare(b.candidateId);
    });
}

export interface AutoCuratorPlannedSlot {
  eventId: SoundEventId;
  slotIndex: 1 | 2 | 3;
  candidateId: string;
  evaluation: AutoCuratorCandidateEvaluation;
}

export interface AutoCuratorPlanResult {
  planned: AutoCuratorPlannedSlot[];
  preservedLockedCount: number;
  preservedExistingCount: number;
  opposingPairs: OpposingPairMatch[];
  microDistinctObjects: string[];
  report: AutoCuratorThemeReport;
}

/**
 * Pure planner that selects unique, family-coherent candidates across all 35 core events
 * (39 slots), respecting locked slots, opposing-pair stem matching, micro diversity cap (<= 4),
 * hard exclusions, and `gameOnlyMode`.
 */
export function planThemeAutoCuration(params: {
  gameCode: GameCode;
  candidates: CandidateAudio[];
  existingFinals: FinalSoundAsset[];
  mode: AutoCuratorMode;
  gameOnlyMode?: boolean;
  allowedEvents?:Set<SoundEventId>;
  skipCandidateIdsByEvent?: Partial<Record<SoundEventId, string[]>>;
}): AutoCuratorPlanResult {
  const { gameCode, candidates, existingFinals, mode } = params;
  const gameOnlyMode = params.gameOnlyMode ?? getDefaultGameOnlyMode(gameCode);
  const byId = new Map(candidates.map((c) => [c.id, c]));

  const usedCandidateIds = new Set<string>();
  const keptSlotKeys = new Set<string>();
  const keptByEvent = new Map<SoundEventId, FinalSoundAsset[]>();
  let preservedLockedCount = 0;
  let preservedExistingCount = 0;

  for (const f of existingFinals) {
    const ev = (f.eventId ?? f.category) as SoundEventId;
    const key = `${ev}:${f.slotIndex}`;
    const shouldKeep = f.isLocked === true || mode === 'fill_empty';
    if (shouldKeep) {
      keptSlotKeys.add(key);
      usedCandidateIds.add(f.candidateId);
      const list = keptByEvent.get(ev) ?? [];
      list.push(f);
      keptByEvent.set(ev, list);
      if (f.isLocked) preservedLockedCount++;
      else preservedExistingCount++;
    }
  }

  const planned: AutoCuratorPlannedSlot[] = [];
  const plannedByEvent = new Map<SoundEventId, AutoCuratorPlannedSlot[]>();
  const microObjectFamilies = new Set<string>();
  const hardExcludedIds = new Set<string>();

  const recordPlan = (slot: AutoCuratorPlannedSlot) => {
    planned.push(slot);
    usedCandidateIds.add(slot.candidateId);
    const list = plannedByEvent.get(slot.eventId) ?? [];
    list.push(slot);
    plannedByEvent.set(slot.eventId, list);
    const spec = SOUND_EVENT_MAP[slot.eventId];
    if (spec.importance === 'micro' || spec.importance === 'interaction') {
      microObjectFamilies.add(slot.evaluation.objectFamily);
    }
  };

  // Seed microObjectFamilies from already-kept micro/interaction slots
  for (const f of existingFinals) {
    const ev = (f.eventId ?? f.category) as SoundEventId;
    if (!keptSlotKeys.has(`${ev}:${f.slotIndex}`)) continue;
    const spec = SOUND_EVENT_MAP[ev];
    if (spec.importance === 'micro' || spec.importance === 'interaction') {
      const c = byId.get(f.candidateId);
      microObjectFamilies.add(f.objectFamily ?? (c ? extractObjectFamily(c).family : 'other'));
    }
  }

  const opposingPairs: OpposingPairMatch[] = [];

  // 1) Process opposing pairs first so they share the same object stem (or closest spectral centroid)!
  for (const [evA, evB] of OPPOSING_PAIR_DEFINITIONS) {
    if(params.allowedEvents&&(!params.allowedEvents.has(evA)||!params.allowedEvents.has(evB)))continue;
    const skipA = new Set(params.skipCandidateIdsByEvent?.[evA] ?? []);
    const skipB = new Set(params.skipCandidateIdsByEvent?.[evB] ?? []);
    const needA = !keptSlotKeys.has(`${evA}:1`);
    const needB = !keptSlotKeys.has(`${evB}:1`);

    if (!needA && !needB) {
      const fA = keptByEvent.get(evA)?.[0];
      const fB = keptByEvent.get(evB)?.[0];
      const cA = fA ? byId.get(fA.candidateId) : undefined;
      const cB = fB ? byId.get(fB.candidateId) : undefined;
      const sA = cA ? extractObjectFamily(cA) : undefined;
      const sB = cB ? extractObjectFamily(cB) : undefined;
      const delta =
        typeof cA?.dsp?.spectralCentroidHz === 'number' &&
        typeof cB?.dsp?.spectralCentroidHz === 'number'
          ? Math.abs(cA.dsp.spectralCentroidHz - cB.dsp.spectralCentroidHz)
          : undefined;
      opposingPairs.push({
        eventA: evA,
        eventB: evB,
        candidateA: fA?.candidateId,
        candidateB: fB?.candidateId,
        matchType:
          sA && sB && (sA.stem === sB.stem || sA.family === sB.family)
            ? 'same_object_stem'
            : 'same_family_spectral',
        objectStem: sA?.stem,
        centroidDeltaHz: delta,
      });
      continue;
    }

    const rankA = rankCandidatesForAutoCurator(candidates, evA, {
      gameOnlyMode,
      preferredObjectFamilies: microObjectFamilies,
      excludeCandidateIds: new Set([...usedCandidateIds, ...skipA]),
    }).filter((e) => !e.excluded);
    const rankB = rankCandidatesForAutoCurator(candidates, evB, {
      gameOnlyMode,
      preferredObjectFamilies: microObjectFamilies,
      excludeCandidateIds: new Set([...usedCandidateIds, ...skipB]),
    }).filter((e) => !e.excluded);

    // Track hard exclusions for report
    for (const c of candidates) {
      if (evaluateCandidateForAutoCurator(c, evA, { gameOnlyMode }).hardExclusions.length > 0) {
        hardExcludedIds.add(c.id);
      }
    }

    const fixedA = !needA ? keptByEvent.get(evA)?.[0] : undefined;
    const fixedB = !needB ? keptByEvent.get(evB)?.[0] : undefined;

    let bestA: AutoCuratorCandidateEvaluation | undefined;
    let bestB: AutoCuratorCandidateEvaluation | undefined;
    let bestMatchType: OpposingPairMatch['matchType'] = 'unpaired_missing';
    let bestStem: string | undefined;
    let bestDelta: number | undefined;

    if (needA && needB && rankA.length > 0 && rankB.length > 0) {
      // Pass 1: exact same object stem or object family
      let bestPairScore = -1;
      for (const a of rankA.slice(0, 12)) {
        const ca = byId.get(a.candidateId)!;
        const sa = extractObjectFamily(ca);
        for (const b of rankB.slice(0, 12)) {
          if (a.candidateId === b.candidateId) continue;
          const cb = byId.get(b.candidateId)!;
          const sb = extractObjectFamily(cb);
          if (sa.stem === sb.stem || sa.family === sb.family) {
            const pairScore = a.breakdown.total + b.breakdown.total + (sa.stem === sb.stem ? 12 : 6);
            if (pairScore > bestPairScore) {
              bestPairScore = pairScore;
              bestA = a;
              bestB = b;
              bestMatchType = 'same_object_stem';
              bestStem = sa.stem === sb.stem ? sa.stem : sa.family;
              bestDelta =
                typeof ca.dsp?.spectralCentroidHz === 'number' &&
                typeof cb.dsp?.spectralCentroidHz === 'number'
                  ? Math.abs(ca.dsp.spectralCentroidHz - cb.dsp.spectralCentroidHz)
                  : undefined;
            }
          }
        }
      }
      // Pass 2: closest spectral profile within family
      if (!bestA || !bestB) {
        let bestCombo = -1;
        for (const a of rankA.slice(0, 10)) {
          const ca = byId.get(a.candidateId)!;
          for (const b of rankB.slice(0, 10)) {
            if (a.candidateId === b.candidateId) continue;
            const cb = byId.get(b.candidateId)!;
            const delta =
              typeof ca.dsp?.spectralCentroidHz === 'number' &&
              typeof cb.dsp?.spectralCentroidHz === 'number'
                ? Math.abs(ca.dsp.spectralCentroidHz - cb.dsp.spectralCentroidHz)
                : 1500;
            const specBonus = Math.max(0, 12 - delta / 350);
            const combo = a.breakdown.total + b.breakdown.total + specBonus;
            if (combo > bestCombo) {
              bestCombo = combo;
              bestA = a;
              bestB = b;
              bestMatchType = 'same_family_spectral';
              bestDelta = Math.round(delta);
            }
          }
        }
      }
    } else if (needA && rankA.length > 0) {
      bestA = rankA[0];
      bestMatchType = fixedB ? 'same_family_spectral' : 'unpaired_missing';
    } else if (needB && rankB.length > 0) {
      bestB = rankB[0];
      bestMatchType = fixedA ? 'same_family_spectral' : 'unpaired_missing';
    }

    if (bestA) recordPlan({ eventId: evA, slotIndex: 1, candidateId: bestA.candidateId, evaluation: bestA });
    if (bestB) recordPlan({ eventId: evB, slotIndex: 1, candidateId: bestB.candidateId, evaluation: bestB });

    opposingPairs.push({
      eventA: evA,
      eventB: evB,
      candidateA: bestA?.candidateId ?? fixedA?.candidateId,
      candidateB: bestB?.candidateId ?? fixedB?.candidateId,
      matchType:
        (bestA || fixedA) && (bestB || fixedB) ? bestMatchType : 'unpaired_missing',
      objectStem: bestStem,
      centroidDeltaHz: bestDelta,
    });
  }

  // 2) Fill all remaining core events & signature variant slots (respecting <= 4 micro/interaction object cap)
  for (const ev of CORE_SOUND_EVENTS) {
    if(params.allowedEvents&&!params.allowedEvents.has(ev.id))continue;
    const skipEv = new Set(params.skipCandidateIdsByEvent?.[ev.id] ?? []);
    for (let s = 1; s <= ev.variantCount; s++) {
      const slotIndex = s as 1 | 2 | 3;
      const key = `${ev.id}:${slotIndex}`;
      if (keptSlotKeys.has(key)) continue;
      if (planned.some((p) => p.eventId === ev.id && p.slotIndex === slotIndex)) continue;

      const isMicroOrInteraction = ev.importance === 'micro' || ev.importance === 'interaction';
      const ranked = rankCandidatesForAutoCurator(candidates, ev.id, {
        gameOnlyMode,
        preferredObjectFamilies: isMicroOrInteraction ? microObjectFamilies : undefined,
        excludeCandidateIds: new Set([...usedCandidateIds, ...skipEv]),
      });

      for (const r of ranked) {
        if (r.hardExclusions.some((h) => !h.includes('başka slotta'))) {
          hardExcludedIds.add(r.candidateId);
        }
      }

      const eligible = ranked.filter((r) => !r.excluded);
      if (eligible.length === 0) continue;

      let chosen = eligible[0];
      if (isMicroOrInteraction && microObjectFamilies.size >= MAX_MICRO_INTERACTION_OBJECTS) {
        const withinCap = eligible.find((e) => microObjectFamilies.has(e.objectFamily));
        if (!withinCap) {
          continue;
        }
        chosen = withinCap;
      }

      recordPlan({ eventId: ev.id, slotIndex, candidateId: chosen.candidateId, evaluation: chosen });
    }
  }

  // 3) Compute final summary report across kept + planned slots
  const finalEventsFilled = new Set<SoundEventId>();
  let gameAudioCount = 0;
  let stockCount = 0;
  let outOfFamilyCount = 0;
  let outOfWindowCount = 0;
  const microObjectsFinal = new Set<string>();

  for (const f of existingFinals) {
    const ev = (f.eventId ?? f.category) as SoundEventId;
    if (!keptSlotKeys.has(`${ev}:${f.slotIndex}`)) continue;
    finalEventsFilled.add(ev);
    const c = byId.get(f.candidateId);
    if (isGameAudioCandidate(c ?? f)) gameAudioCount++;
    else stockCount++;
    if (f.familyStatus === 'out_of_family') outOfFamilyCount++;
    const win = evaluateDurationWindowStatus(f.verification.measuredDurationSec, ev);
    if (win.tier === 'outside') outOfWindowCount++;
    const imp = SOUND_EVENT_MAP[ev].importance;
    if (imp === 'micro' || imp === 'interaction') {
      microObjectsFinal.add(f.objectFamily ?? (c ? extractObjectFamily(c).family : 'other'));
    }
  }

  for (const p of planned) {
    finalEventsFilled.add(p.eventId);
    if (p.evaluation.sourceKind === 'game_audio') gameAudioCount++;
    else stockCount++;
    if (p.evaluation.familyStatus === 'out_of_family') outOfFamilyCount++;
    if (p.evaluation.durationTier === 'outside') outOfWindowCount++;
    const imp = SOUND_EVENT_MAP[p.eventId].importance;
    if (imp === 'micro' || imp === 'interaction') {
      microObjectsFinal.add(p.evaluation.objectFamily);
    }
  }

  const missingEventIds = CORE_SOUND_EVENTS.filter((e) => !finalEventsFilled.has(e.id)).map((e) => e.id);
  const totalCoreSlots = CORE_SOUND_EVENTS.reduce((sum, e) => sum + e.variantCount, 0);

  const report: AutoCuratorThemeReport = {
    generatedAt: new Date().toISOString(),
    mode,
    gameOnlyMode,
    totalCoreSlots,
    autoFilledCount: planned.length,
    preservedLockedCount,
    preservedExistingCount,
    gameAudioCount,
    stockCount,
    outOfFamilyCount,
    outOfWindowCount,
    missingEventIds,
    microDistinctObjects: Array.from(microObjectsFinal),
    microDistinctObjectCount: microObjectsFinal.size,
    opposingPairs,
    hardExcludedCount: hardExcludedIds.size,
  };

  return {
    planned,
    preservedLockedCount,
    preservedExistingCount,
    opposingPairs,
    microDistinctObjects: Array.from(microObjectsFinal),
    report,
  };
}
