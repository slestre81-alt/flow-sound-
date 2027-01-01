import { SOUND_EVENTS, SOUND_EVENT_MAP } from './taxonomy';
import {
  classifyCandidateCatalogSection,
  evaluatePaperOrganicKeywords,
  isKenneyDigitalPack,
  shouldPreferFullJingleForEvent,
} from './rules';
import type {
  CandidateAudio,
  DspSignalAnalysis,
  GameCode,
  SoundEventId,
  SourceOriginType,
} from './types';

export interface SoundDictionaryEntry {
  eventId: SoundEventId;
  catalogCategory: 'sfx_ui' | 'ost_motif' | 'ambience';
  targetThreshold: number;
  baseKeywords: string[];
  fallbackEvents: SoundEventId[];
  themeKeywords: Record<GameCode, string[]>;
}

const SIGNATURE_EVENTS = new Set<SoundEventId>([
  'start',
  'end',
  'theme_switch',
  'deepfocus_enter',
  'app_welcome',
  'achievement',
  'level_up',
]);

export function getEventTargetThreshold(eventId: SoundEventId): number {
  if (SIGNATURE_EVENTS.has(eventId)) return 8;
  return 5;
}

const THEME_MODIFIERS: Record<GameCode, Record<'micro' | 'panel' | 'focus' | 'error' | 'notify' | 'ambience', string[]>> = {
  cyberpunk: {
    micro: ['ui_menu_onpress', 'ui_menu_hover', 'hud click', 'cyberdeck tick', 'kiroshi'],
    panel: ['ui_menu_open', 'ui_menu_close', 'shard', 'holocall', 'cyberware'],
    focus: ['ui_jingle_quest', 'quest complete', 'rebel path', 'scanner', 'cyberpunk ost'],
    error: ['ui_generic_fail', 'hacking fail', 'breach', 'denied'],
    notify: ['holocall', 'message', 'shard', 'phone call'],
    ambience: ['night city', 'netrunner', 'analog synth pad'],
  },
  rdr2: {
    micro: ['frontend click', 'brass tick', 'satchel snap', 'ledger tap'],
    panel: ['journal open', 'catalogue page', 'satchel', 'map fold'],
    focus: ['honor', 'dead eye', 'unshaken', 'outlaws', 'mission passed'],
    error: ['low honor', 'locked', 'empty chamber'],
    notify: ['honor chime', 'telegram', 'bounty'],
    ambience: ['campfire', 'western wind', 'saloon', 'acoustic guitar'],
  },
  witcher3: {
    micro: ['gui click', 'wood tap', 'coin tick', 'gwent card'],
    panel: ['journal', 'bestiary', 'map unroll', 'parchment'],
    focus: ['quest accept', 'quest completed', 'meditation', 'kaer morhen', 'lute'],
    error: ['quest failed', 'low stamina', 'sword clang'],
    notify: ['notice board', 'witcher sense', 'medallion'],
    ambience: ['tavern lute', 'skellige wind', 'campfire', 'celtic harp'],
  },
  eldenring: {
    micro: ['menu click', 'stone tap', 'ring turn', 'item pick'],
    panel: ['site of grace', 'inventory', 'map open', 'flask equip'],
    focus: ['site of grace', 'enemy felled', 'legend felled', 'roundtable hold', 'elden ring ost'],
    error: ['you died', 'no fp', 'guard break'],
    notify: ['summon sign', 'message', 'rune bell'],
    ambience: ['leyndell', 'cathedral bell', 'bronze resonance'],
  },
  gta6: {
    micro: ['phone tap', 'glass click', 'ui tick'],
    panel: ['app open', 'menu swipe', 'wallet'],
    focus: ['vice city', 'mission passed', 'rhodes chord', 'synthwave swell'],
    error: ['wasted', 'busted', 'declined'],
    notify: ['gta 6 ringtone', 'text ping', 'notification'],
    ambience: ['miami dusk', 'electric piano', 'warm synth pad'],
  },
  ds2: {
    micro: ['cufflink click', 'odradek tick', 'ui chirp'],
    panel: ['terminal open', 'cargo menu', 'map scan'],
    focus: ['odradek', 'magellan', 'bb theme', 'order complete', 'death stranding ost'],
    error: ['bt alert', 'voidout', 'timefall warning'],
    notify: ['like notification', 'chiral ping', 'codec'],
    ambience: ['chiral drone', 'sonar ping', 'sub bass chime'],
  },
  paper: {
    micro: ['paper click', 'page tap', 'pencil tick', 'cardboard tap'],
    panel: ['page turn', 'book open', 'book close', 'notebook flip'],
    focus: ['paper fold', 'book close', 'library bell', 'woodblock'],
    error: ['paper tear', 'eraser scrub', 'soft thud'],
    notify: ['desk bell', 'paper rustle', 'post-it peel'],
    ambience: ['library quiet', 'parchment rustle', 'writing quill'],
  },
};

export const SIGNATURE_OST_EVENTS = new Set<SoundEventId>([
  'start',
  'end',
  'theme_switch',
  'app_welcome',
  'deepfocus_enter',
  'cycle_complete',
  'achievement',
  'level_up',
]);

const BASE_EVENT_KEYWORDS: Record<SoundEventId, { cat: 'sfx_ui' | 'ost_motif' | 'ambience'; base: string[]; fallback: SoundEventId[] }> = {
  ui_click: { cat: 'sfx_ui', base: ['click', 'tap', 'button', 'tick', 'press', 'pluck'], fallback: ['ui_select', 'ui_tab'] },
  ui_select: { cat: 'sfx_ui', base: ['select', 'confirm', 'confirmation', 'accept', 'ok', 'choice'], fallback: ['ui_click', 'ui_check'] },
  ui_hover: { cat: 'sfx_ui', base: ['hover', 'mouseover', 'soft tick', 'brush', 'scratch', 'glitch'], fallback: ['ui_click', 'ui_slider'] },
  ui_open: { cat: 'sfx_ui', base: ['open', 'menu open', 'panel', 'popup', 'unfold', 'maximize'], fallback: ['ui_dropdown', 'ui_tab'] },
  ui_close: { cat: 'sfx_ui', base: ['close', 'back', 'cancel', 'dismiss', 'fold', 'minimize'], fallback: ['ui_open', 'ui_click'] },
  ui_tab: { cat: 'sfx_ui', base: ['tab', 'page', 'switch', 'scroll', 'swipe'], fallback: ['ui_click', 'ui_slider'] },
  ui_toggle_on: { cat: 'sfx_ui', base: ['toggle', 'toggle on', 'switch', 'enable', 'activate'], fallback: ['ui_select', 'ui_click'] },
  ui_toggle_off: { cat: 'sfx_ui', base: ['toggle', 'toggle off', 'switch', 'disable', 'deactivate'], fallback: ['ui_close', 'ui_click'] },
  ui_slider: { cat: 'sfx_ui', base: ['slider', 'tick', 'step', 'notch', 'dial', 'scroll', 'drop'], fallback: ['ui_hover', 'ui_click'] },
  ui_dropdown: { cat: 'sfx_ui', base: ['dropdown', 'list open', 'menu', 'drawer', 'maximize'], fallback: ['ui_open', 'ui_tab'] },
  ui_check: { cat: 'sfx_ui', base: ['check', 'checkbox', 'confirmation', 'stamp', 'mark', 'done'], fallback: ['ui_select', 'ui_save'] },
  ui_save: { cat: 'sfx_ui', base: ['save', 'bookmark', 'record', 'equip', 'commit'], fallback: ['ui_select', 'ui_check'] },
  ui_reset: { cat: 'sfx_ui', base: ['reset', 'clear', 'restore', 'undo', 'back'], fallback: ['ui_close', 'ui_toggle_off'] },
  start: { cat: 'ost_motif', base: ['start', 'begin', 'quest start', 'theme', 'intro', 'swell'], fallback: ['resume', 'level_up'] },
  end: { cat: 'ost_motif', base: ['complete', 'end', 'victory', 'resolve', 'outro', 'reprise'], fallback: ['cycle_complete', 'achievement'] },
  pause: { cat: 'sfx_ui', base: ['pause', 'halt', 'suspend', 'rest', 'scroll'], fallback: ['break_start', 'ui_close'] },
  resume: { cat: 'sfx_ui', base: ['resume', 'continue', 'unpause', 'return'], fallback: ['start', 'break_end'] },
  cancel: { cat: 'sfx_ui', base: ['cancel', 'abort', 'back', 'stop', 'minimize'], fallback: ['ui_close', 'error'] },
  break_start: { cat: 'ambience', base: ['break', 'rest', 'campfire', 'calm chime', 'exhale'], fallback: ['pause', 'long_break'] },
  break_end: { cat: 'sfx_ui', base: ['wake', 'ready', 'bell', 'morning chime', 'resume', 'glass'], fallback: ['resume', 'notification'] },
  breath_start: { cat: 'ambience', base: ['breath', 'inhale', 'wind chime', 'soft pad', 'calm'], fallback: ['break_start', 'deepfocus_enter'] },
  hyperfocus_alert: { cat: 'sfx_ui', base: ['alert', 'pulse', 'ping', 'reminder', 'nudge', 'question'], fallback: ['notification', 'last_10s_warning'] },
  mindpark_add: { cat: 'sfx_ui', base: ['note', 'jot', 'park', 'scribble', 'capture', 'drop', 'pluck'], fallback: ['ui_save', 'task_add'] },
  return_focus: { cat: 'sfx_ui', base: ['return', 'refocus', 'compass', 'anchor'], fallback: ['resume', 'break_end'] },
  stuck_mode: { cat: 'ambience', base: ['stuck', 'spark', 'hint', 'lantern', 'chime', 'question'], fallback: ['break_start', 'notification'] },
  theme_switch: { cat: 'ost_motif', base: ['theme', 'switch', 'portal', 'world', 'signature'], fallback: ['start', 'deepfocus_enter'] },
  app_welcome: { cat: 'ost_motif', base: ['welcome', 'title', 'main menu', 'boot', 'intro'], fallback: ['start', 'theme_switch'] },
  deepfocus_enter: { cat: 'ambience', base: ['deep focus', 'ambience', 'immerse', 'drone', 'room tone'], fallback: ['breath_start', 'theme_switch'] },
  deepfocus_exit: { cat: 'ambience', base: ['exit focus', 'surface', 'fade out', 'open room'], fallback: ['break_start', 'ui_close'] },
  fullscreen: { cat: 'sfx_ui', base: ['fullscreen', 'expand', 'whoosh', 'zoom', 'maximize'], fallback: ['ui_open', 'deepfocus_enter'] },
  media_import: { cat: 'sfx_ui', base: ['import', 'upload', 'drop', 'load'], fallback: ['ui_save', 'notification'] },
  backup_success: { cat: 'sfx_ui', base: ['backup', 'saved', 'vault', 'archive lock', 'confirmation'], fallback: ['ui_save', 'ui_check'] },
  error: { cat: 'sfx_ui', base: ['error', 'fail', 'denied', 'locked', 'you died', 'low honor'], fallback: ['cancel', 'hyperfocus_alert'] },
  notification: { cat: 'sfx_ui', base: ['notification', 'ping', 'chime', 'message', 'alert', 'bong', 'question', 'glass'], fallback: ['hyperfocus_alert', 'break_end'] },
  library_open: { cat: 'sfx_ui', base: ['library', 'archive', 'book open', 'drawer', 'maximize'], fallback: ['ui_open', 'ui_tab'] },
  last_10s_warning: { cat: 'sfx_ui', base: ['warning', 'countdown', 'watch tick', 'final chime', 'bong'], fallback: ['notification', 'hyperfocus_alert'] },
  long_break: { cat: 'ambience', base: ['long break', 'camp', 'tavern', 'rest'], fallback: ['break_start', 'pause'] },
  cycle_complete: { cat: 'ost_motif', base: ['cycle complete', 'chapter', 'round done', 'cadence'], fallback: ['end', 'achievement'] },
  task_add: { cat: 'sfx_ui', base: ['task add', 'new quest', 'note add', 'quill', 'drop'], fallback: ['mindpark_add', 'ui_select'] },
  task_complete: { cat: 'sfx_ui', base: ['task complete', 'quest done', 'check', 'stamp', 'confirmation'], fallback: ['ui_check', 'end'] },
  task_delete: { cat: 'sfx_ui', base: ['delete', 'discard', 'paper crumple', 'erase', 'back'], fallback: ['ui_close', 'cancel'] },
  achievement: { cat: 'ost_motif', base: ['achievement', 'trophy', 'legend', 'fanfare'], fallback: ['end', 'level_up'] },
  level_up: { cat: 'ost_motif', base: ['level up', 'rank up', 'honor high', 'ascend'], fallback: ['start', 'achievement'] },
  streak: { cat: 'sfx_ui', base: ['streak', 'combo', 'chain', 'glow'], fallback: ['notification', 'task_complete'] },
};

function getModifierGroup(eventId: SoundEventId): keyof typeof THEME_MODIFIERS.cyberpunk {
  const spec = SOUND_EVENT_MAP[eventId];
  if (eventId === 'error' || eventId === 'cancel') return 'error';
  if (eventId === 'notification' || eventId === 'hyperfocus_alert' || eventId === 'last_10s_warning' || eventId === 'streak') {
    return 'notify';
  }
  if (eventId === 'deepfocus_enter' || eventId === 'deepfocus_exit' || eventId === 'breath_start' || eventId === 'break_start' || eventId === 'long_break') {
    return 'ambience';
  }
  if (spec.importance === 'micro') return 'micro';
  if (spec.importance === 'interaction') return 'panel';
  return 'focus';
}

export const SOUND_DICTIONARY: Record<SoundEventId, SoundDictionaryEntry> = Object.fromEntries(
  SOUND_EVENTS.map((ev) => {
    const baseCfg = BASE_EVENT_KEYWORDS[ev.id];
    const modGroup = getModifierGroup(ev.id);
    const themeKeywords = {} as Record<GameCode, string[]>;
    for (const gc of ['cyberpunk', 'rdr2', 'witcher3', 'eldenring', 'gta6', 'ds2', 'paper'] as GameCode[]) {
      themeKeywords[gc] = [...new Set([...THEME_MODIFIERS[gc][modGroup], ...baseCfg.base.slice(0, 3)])];
    }
    return [
      ev.id,
      {
        eventId: ev.id,
        catalogCategory: baseCfg.cat,
        targetThreshold: getEventTargetThreshold(ev.id),
        baseKeywords: baseCfg.base,
        fallbackEvents: baseCfg.fallback,
        themeKeywords,
      },
    ];
  })
) as Record<SoundEventId, SoundDictionaryEntry>;

export function getQueryTermsForThemeScan(gameCode: GameCode): {
  uiTerms: string[];
  ostTerms: string[];
  ambienceTerms: string[];
} {
  const m = THEME_MODIFIERS[gameCode];
  return {
    uiTerms: [...new Set([...m.micro, ...m.panel, ...m.error, ...m.notify])],
    ostTerms: [...new Set([...m.focus])],
    ambienceTerms: [...new Set([...m.ambience])],
  };
}

/**
 * Deterministic multi-event matcher so every harvested or uploaded candidate populates
 * ALL relevant cells of the 44x7 matrix instead of collapsing only into 'auto'.
 */
export function inferMatchingEventsForCandidate(input: {
  title: string;
  tags?: string[];
  durationSec?: number;
  gameCode: GameCode;
  explicitEventHint?: SoundEventId | 'auto';
  originType?: string;
}): {
  primaryEvent: SoundEventId | 'auto';
  matchedEvents: SoundEventId[];
  matchedKeywords: string[];
  catalogCategory: 'sfx_ui' | 'ost_motif' | 'ambience';
} {
  const text = `${input.title} ${(input.tags ?? []).join(' ')}`.toLowerCase().replace(/[_-]+/g, ' ');
  const dur = typeof input.durationSec === 'number' && input.durationSec > 0 ? input.durationSec : undefined;
  const matchedKeywords = new Set<string>();
  const scored: Array<{ eventId: SoundEventId; points: number }> = [];

  if (input.explicitEventHint && input.explicitEventHint !== 'auto' && input.explicitEventHint in SOUND_EVENT_MAP) {
    scored.push({ eventId: input.explicitEventHint, points: 25 });
  }

  const isLongFile = dur !== undefined && dur > 15;

  for (const ev of SOUND_EVENTS) {
    // Rule 2a (Aşama 1b): Long files (>15s, OST/archive) can ONLY map to signature/ambience events, NEVER micro/interaction/functional!
    if (isLongFile && !SIGNATURE_OST_EVENTS.has(ev.id)) {
      continue;
    }

    const dict = SOUND_DICTIONARY[ev.id];
    let pts = 0;

    // 1. Direct base & theme keyword hits
    for (const kw of [...dict.baseKeywords, ...dict.themeKeywords[input.gameCode]]) {
      const cleanKw = kw.toLowerCase().replace(/[_-]+/g, ' ');
      if (cleanKw.length >= 3 && text.includes(cleanKw)) {
        pts += cleanKw.includes(' ') ? 8 : 5;
        matchedKeywords.add(kw);
      }
    }

    // 2. Soundtrack / long tracks naturally suit signature/ambience events with slice selector
    if (input.originType === 'original_soundtrack' || isLongFile) {
      if (SIGNATURE_OST_EVENTS.has(ev.id)) {
        pts += 4;
      }
    }

    // 3. Duration window bonus / gentle relevance
    if (dur !== undefined) {
      if (dur <= 0.45 && ev.importance === 'micro') {
        pts += pts > 0 ? 4 : 2;
      } else if (dur > 0.05 && dur <= 1.2 && ev.importance === 'interaction') {
        pts += pts > 0 ? 3 : 1;
      } else if (dur >= 0.4 && dur <= 8.0 && (ev.importance === 'signature' || ev.importance === 'functional')) {
        pts += pts > 0 ? 3 : 1;
      }
    }

    if (pts >= 5) {
      scored.push({ eventId: ev.id, points: pts });
    }
  }

  // Fallback mapping when duration is clear even without explicit keyword hit
  if (scored.length === 0 && dur !== undefined) {
    if (dur <= 0.16) {
      scored.push({ eventId: 'ui_click', points: 4 }, { eventId: 'ui_hover', points: 3 }, { eventId: 'ui_slider', points: 3 });
    } else if (dur <= 0.9) {
      scored.push({ eventId: 'ui_select', points: 4 }, { eventId: 'ui_open', points: 3 }, { eventId: 'ui_close', points: 3 });
    } else if (dur <= 3.5) {
      scored.push({ eventId: 'notification', points: 4 }, { eventId: 'pause', points: 3 }, { eventId: 'break_end', points: 3 });
    } else if (dur <= 15) {
      scored.push({ eventId: 'start', points: 4 }, { eventId: 'end', points: 4 }, { eventId: 'theme_switch', points: 3 });
    } else {
      scored.push(
        { eventId: 'start', points: 4 },
        { eventId: 'end', points: 4 },
        { eventId: 'theme_switch', points: 3 },
        { eventId: 'deepfocus_enter', points: 3 }
      );
    }
  }

  scored.sort((a, b) => b.points - a.points);
  const uniqueEvents: SoundEventId[] = [];
  for (const s of scored) {
    if (!uniqueEvents.includes(s.eventId)) uniqueEvents.push(s.eventId);
    if (uniqueEvents.length >= 6) break;
  }

  const primaryEvent: SoundEventId | 'auto' =
    uniqueEvents.length > 0 ? uniqueEvents[0] : input.explicitEventHint ?? 'auto';
  const catalogCategory: 'sfx_ui' | 'ost_motif' | 'ambience' =
    input.originType === 'original_soundtrack' || (dur !== undefined && dur >= 20)
      ? 'ost_motif'
      : primaryEvent !== 'auto'
      ? SOUND_DICTIONARY[primaryEvent].catalogCategory
      : 'sfx_ui';

  return {
    primaryEvent,
    matchedEvents: uniqueEvents,
    matchedKeywords: Array.from(matchedKeywords),
    catalogCategory,
  };
}

/**
 * Rule 2a (Aşama 1b Süre Uyumu):
 * Checks whether a candidate fits an event's acceptance window:
 * - Long files (>15s, OST/archive) count ONLY for SIGNATURE_OST_EVENTS with `needsSlice = true`
 *   ("parça seçimi gerekli"); NEVER counted in micro/interaction/functional events!
 * - Short/medium files MUST fit the event's acceptance duration window (no 12s track in 0.1s ui_click!).
 */
export function evaluateMatrixCandidateFit(
  cand: {
    dsp?: Pick<DspSignalAnalysis, 'durationSec'>;
    estimatedDurationSec?: number;
    originType: SourceOriginType;
  },
  eventId: SoundEventId
): {
  fits: boolean;
  needsSlice: boolean;
  durationSec?: number;
} {
  const rawDur =
    cand.dsp?.durationSec && cand.dsp.durationSec > 0
      ? cand.dsp.durationSec
      : cand.estimatedDurationSec;
  const dur =
    typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0 ? rawDur : undefined;
  const spec = SOUND_EVENT_MAP[eventId];

  if (dur === undefined) {
    // Unknown remote duration without range probe -> only allow on non-long assumption without fabricating bestDurationSec
    return { fits: true, needsSlice: false, durationSec: undefined };
  }

  if (dur > 15) {
    if (SIGNATURE_OST_EVENTS.has(eventId)) {
      return { fits: true, needsSlice: true, durationSec: dur };
    }
    return { fits: false, needsSlice: false, durationSec: dur };
  }

  let minWindow = spec.hardMinSec;
  const maxWindow = Math.min(15, spec.hardMaxSec);
  if (spec.importance === 'micro') {
    minWindow = 0.01;
  } else if (spec.importance === 'interaction') {
    minWindow = Math.min(0.05, spec.hardMinSec);
  } else if (spec.importance === 'functional') {
    minWindow = Math.min(0.25, spec.hardMinSec);
  } else if (spec.importance === 'signature') {
    minWindow = Math.min(1.0, spec.hardMinSec);
  }

  const fits = dur >= minWindow && dur <= maxWindow;
  return { fits, needsSlice: false, durationSec: dur };
}

export interface SemanticEventMismatchResult {
  hasMismatch: boolean;
  matchedGroups: Array<'arcade' | 'araç' | 'silah' | 'radyo'>;
  matchedTerms: string[];
  warningBadge?: string;
}

const SEMANTIC_NEGATIVE_GROUPS: Array<{
  group: 'arcade' | 'araç' | 'silah' | 'radyo';
  terms: string[];
}> = [
  {
    group: 'arcade',
    terms: ['arcade', 'minigame', 'mini game', 'run and gun'],
  },
  {
    group: 'araç',
    terms: ['car', 'vehicle', 'auto drive', 'autodrive', 'car call', 'engine', 'driving'],
  },
  {
    group: 'silah',
    terms: [
      'weapon',
      'gun',
      'weapon equip',
      'gunshot',
      'ammo',
      'grenade',
      'rifle',
      'pistol',
      'shotgun',
    ],
  },
  {
    group: 'radyo',
    terms: ['radio'],
  },
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Evaluates event-level semantic negative keywords (e.g. arcade/minigame, car/vehicle, weapon/gun, radio
 * appearing on UI, pause/resume, break, or focus events).
 * NEVER hides or blocks manual selection — only emits a warning badge and excludes from auto-select.
 */
export function evaluateSemanticEventMismatch(
  cand: {
    sourceTitle?: string;
    gameEventName?: string;
    matchedKeywords?: string[];
  },
  eventId: SoundEventId
): SemanticEventMismatchResult {
  const normalizedText = `${cand.sourceTitle ?? ''} ${cand.gameEventName ?? ''} ${(
    cand.matchedKeywords ?? []
  ).join(' ')}`
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalizedText || !(eventId in SOUND_EVENT_MAP)) {
    return { hasMismatch: false, matchedGroups: [], matchedTerms: [] };
  }

  const matchedGroups: Array<'arcade' | 'araç' | 'silah' | 'radyo'> = [];
  const matchedTerms: string[] = [];

  for (const { group, terms } of SEMANTIC_NEGATIVE_GROUPS) {
    let groupMatched = false;
    for (const term of terms) {
      const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(term)}([^a-z0-9]|$)`, 'i');
      if (re.test(normalizedText)) {
        matchedTerms.push(term);
        groupMatched = true;
      }
    }
    if (groupMatched) {
      matchedGroups.push(group);
    }
  }

  if (matchedGroups.length === 0) {
    return { hasMismatch: false, matchedGroups: [], matchedTerms: [] };
  }

  return {
    hasMismatch: true,
    matchedGroups,
    matchedTerms,
    warningBadge: `Olayla ilgisiz olabilir: ${matchedGroups.join('/')}`,
  };
}

const NEGATIVE_OUTCOME_RE =
  /(^|[^a-z0-9])(failed|fail|failure|error|death|dead|damage|flatlined|malfunction|game over|gameover|defeat|killed|kill|lose|lost)([^a-z0-9]|$)/i;

const PROMO_PREORDER_RE =
  /(^|[^a-z0-9])(pre order|preorder|playstation theme|ps4 theme|ps5 theme|promo|trailer|teaser|advert)([^a-z0-9]|$)/i;

const POSITIVE_END_RE =
  /(^|[^a-z0-9])(success|complete|completed|level up|reward|perk|victory|won|clear|done|finish|achievement)([^a-z0-9]|$)/i;

export function evaluateNegativeOutcomeMismatch(
  text: string,
  eventId: SoundEventId
): { isNegative: boolean; warningBadge?: string } {
  if (eventId !== 'start' && eventId !== 'end' && eventId !== 'theme_switch') {
    return { isNegative: false };
  }
  const normalized = text.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized || !NEGATIVE_OUTCOME_RE.test(normalized)) {
    return { isNegative: false };
  }
  return { isNegative: true, warningBadge: 'olumsuz/başarısızlık anlamı' };
}

export function evaluatePromoTrackMismatch(
  text: string,
  eventId: SoundEventId
): { isPromo: boolean; warningBadge?: string } {
  if (eventId !== 'start') {
    return { isPromo: false };
  }
  const normalized = text.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized || !PROMO_PREORDER_RE.test(normalized)) {
    return { isPromo: false };
  }
  return { isPromo: true, warningBadge: 'tanıtım/ön sipariş parçası' };
}

export const SOURCE_CLASS_RANK: Record<string, number> = {
  A: 0,
  B: 1,
  C: 2,
  D: 3,
  E: 4,
  F: 5,
};

/**
 * Shared recommendation & UI comparator:
 * 1) Duration acceptance window fit (`durationFits`: true first)
 * 2) Source authenticity class (`A > B > C > D > E > F`)
 * 3) Quality / semantic suggestion score (descending)
 */
export function compareCandidatesForEvent(
  a: { durationFits: boolean; sourceClass?: string; score: number },
  b: { durationFits: boolean; sourceClass?: string; score: number }
): number {
  if (a.durationFits !== b.durationFits) {
    return a.durationFits ? -1 : 1;
  }
  const rankA = SOURCE_CLASS_RANK[a.sourceClass ?? 'F'] ?? 5;
  const rankB = SOURCE_CLASS_RANK[b.sourceClass ?? 'F'] ?? 5;
  if (rankA !== rankB) {
    return rankA - rankB;
  }
  return b.score - a.score;
}

/**
 * Rule 2 & 5 (ÖNERİ KURALI — Aşama 1b + Anlamsal Olay Önerisi):
 * - Computes suggestion score (duration fit, format quality, event keyword match, semantic alignment) + badges.
 * - NEVER hides or blocks ANY candidate!
 * - `eligibleForAutoSelect` is TRUE ONLY for Oyunun Kendi Sesleri (`game_own` / A, B, C)
 *   whose duration is <= 15s, fits the target event acceptance window, and has NO semantic mismatch.
 * - Long OST files (>15s) remain in "parça seçimi gerekli" (NEVER auto-assigned as ready slots!).
 */
export function scoreCandidateSuggestion(
  cand: Pick<
    CandidateAudio,
    | 'originType'
    | 'sourceClass'
    | 'catalogSection'
    | 'sourceFormat'
    | 'magicFormat'
    | 'isPreview'
    | 'estimatedDurationSec'
    | 'estimatedBitrateKbps'
    | 'dsp'
    | 'sourceTitle'
    | 'targetEventHint'
    | 'matchedEventIds'
    | 'matchedKeywords'
  > &
    Partial<
      Pick<
        CandidateAudio,
        | 'gameCode'
        | 'sourceName'
        | 'sourceUrl'
        | 'sourceAuthor'
        | 'sourceAlbum'
        | 'sourcePublisher'
        | 'sourceCollection'
        | 'officialOstVerified'
        | 'gameEventName'
        | 'sourceReliabilityBadge'
        | 'gameVersion'
        | 'isSeriesOtherGame'
        | 'licenseVerified'
        | 'licenseInfo'
        | 'vocalStatus'
        | 'vocalReason'
      >
    >,
  eventId: SoundEventId
): {
  score: number;
  eligibleForAutoSelect: boolean;
  needsSlice: boolean;
  durationFits: boolean;
  semanticWarning?: string;
  badges: string[];
} {
  const spec = SOUND_EVENT_MAP[eventId];
  const badges: string[] = [];
  const fit = evaluateMatrixCandidateFit(cand, eventId);
  const dur = fit.durationSec;

  const seriesVerifiedSection = cand.gameCode
    ? classifyCandidateCatalogSection({
        originType: cand.originType,
        sourceClass: cand.sourceClass,
        sourceName: cand.sourceName,
        sourceReliabilityBadge: cand.sourceReliabilityBadge,
        gameCode: cand.gameCode,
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
      })
    : undefined;

  const resolvedSection =
    cand.isSeriesOtherGame || cand.catalogSection === 'franchise_other_game'
      ? 'franchise_other_game'
      : seriesVerifiedSection === 'franchise_other_game' ||
        seriesVerifiedSection === 'community_soundboard'
      ? seriesVerifiedSection
      : cand.catalogSection ??
        seriesVerifiedSection ??
        classifyCandidateCatalogSection({
          originType: cand.originType,
          sourceClass: cand.sourceClass,
          sourceName: cand.sourceName,
          sourceReliabilityBadge: cand.sourceReliabilityBadge,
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

  const isGameOwn =
    resolvedSection === 'game_own' &&
    !cand.isSeriesOtherGame &&
    cand.officialOstVerified !== false;

  const isKenneyDigital =
    cand.gameCode === 'paper' &&
    isKenneyDigitalPack({
      sourceName: cand.sourceName,
      sourceUrl: cand.sourceUrl,
      sourceTitle: cand.sourceTitle,
    });
  const paperKw =
    cand.gameCode === 'paper' && !isKenneyDigital
      ? evaluatePaperOrganicKeywords(cand.sourceTitle, cand.matchedKeywords)
      : undefined;
  const isPaperVerifiedLicense =
    cand.gameCode === 'paper' &&
    cand.licenseVerified !== false &&
    (!cand.licenseInfo ||
      (/\bcc0\b|creative commons 0|public domain|cc[- ]by|oga[- ]by|attribution/i.test(cand.licenseInfo) &&
        !/non[\s-]*commercial|\bnc\b|personal[\s_-]*use|bulunamadı|doğrulanamadı/i.test(cand.licenseInfo)));
  const isPaperPrimaryOrganic =
    cand.gameCode === 'paper' &&
    resolvedSection === 'similar_stock' &&
    cand.originType === 'licensed_alternative' &&
    isPaperVerifiedLicense &&
    !isKenneyDigital &&
    !paperKw?.hasNegative &&
    (paperKw?.positiveHits.length ?? 0) > 0;
  const isPaperDigitalFallback =
    cand.gameCode === 'paper' &&
    resolvedSection === 'similar_stock' &&
    cand.originType === 'licensed_alternative' &&
    isPaperVerifiedLicense &&
    isKenneyDigital;

  const isStartOrEnd = eventId === 'start' || eventId === 'end';
  const isVocalBlocked =
    isStartOrEnd &&
    (cand.vocalStatus === 'vocal' || cand.vocalStatus === 'possible_vocal');

  const semanticText = `${cand.sourceTitle ?? ''} ${cand.gameEventName ?? ''} ${(
    cand.matchedKeywords ?? []
  ).join(' ')}`;
  const semanticMismatch = evaluateSemanticEventMismatch(cand, eventId);
  const negativeOutcome = evaluateNegativeOutcomeMismatch(semanticText, eventId);
  const promoTrack = evaluatePromoTrackMismatch(semanticText, eventId);
  const isPositiveEnd =
    eventId === 'end' &&
    !negativeOutcome.isNegative &&
    POSITIVE_END_RE.test(semanticText.toLowerCase().replace(/[_-]+/g, ' '));

  // 1. Keyword / event match (0-40 pts)
  let kwScore = 10;
  if (cand.targetEventHint === eventId) {
    kwScore = 40;
    badges.push(`Doğrudan Olay Eşleşmesi (${eventId})`);
  } else if (cand.matchedEventIds?.includes(eventId)) {
    kwScore = 30;
    badges.push(`Olay İpucu (${eventId})`);
  } else if ((cand.matchedKeywords?.length ?? 0) > 0) {
    kwScore = 22;
  }

  // Paper organic keyword bonus / negative penalty (Kenney digital pack NEVER gets organic bonus!)
  if (isKenneyDigital) {
    badges.push('Dijital arayüz sesi, organik değil');
    badges.push('dijital yedek');
  } else if (paperKw && paperKw.positiveHits.length > 0) {
    kwScore += paperKw.bonusPoints;
    badges.push(`Organik Paper (+${paperKw.bonusPoints}: ${paperKw.positiveHits.slice(0, 3).join(', ')})`);
  }
  let paperNegativeWarning: string | undefined;
  if (paperKw && paperKw.hasNegative) {
    paperNegativeWarning = `Paper için uygun olmayabilir: ${paperKw.negativeHits.join('/')}`;
    badges.push(paperNegativeWarning);
  }

  // 2. Duration fit (0-35 pts; >15s tracks require Soundtrack Slice Selector)
  let durScore = 15;
  if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
    const fullPref = shouldPreferFullJingleForEvent({
      eventId,
      durationSec: dur,
      tailCutDetected: false,
    });
    if (dur > 15) {
      durScore = 22;
      badges.push(`Parça seçimi gerekli (${Math.round(dur)}s)`);
    } else if (dur >= spec.minPreferredSec && dur <= spec.maxPreferredSec) {
      durScore = 35;
      badges.push(`Süre İdeal (${dur.toFixed(2)}s)`);
    } else if (fit.fits) {
      durScore = 26;
      badges.push(
        fullPref.badgeLabel
          ? `${fullPref.badgeLabel} (${dur.toFixed(2)}s)`
          : `Süre Uygun (${dur.toFixed(2)}s)`
      );
    } else {
      durScore = 10;
      badges.push(`Süre Hedef Dışı (${dur.toFixed(2)}s)`);
    }
  } else {
    badges.push('Süre On-Demand Doğrulanacak');
  }

  // 3. Format & audio quality (0-25 pts)
  let qualScore = 14;
  const fmt = `${cand.magicFormat ?? ''} ${cand.sourceFormat ?? ''}`.toLowerCase();
  if (/flac|wav|aiff/.test(fmt)) {
    qualScore = 25;
    badges.push('Kayıpsız Kalite (FLAC/WAV)');
  } else if ((cand.estimatedBitrateKbps ?? 0) >= 160 || (/mp3/.test(fmt) && !cand.isPreview)) {
    qualScore = 21;
    badges.push('Yüksek Kalite MP3');
  } else if (/ogg|opus/.test(fmt) && !cand.isPreview) {
    qualScore = 19;
  } else if (cand.isPreview) {
    qualScore = 12;
    badges.push('Düşük/Önizleme Akışı');
  }

  if (semanticMismatch.warningBadge) {
    badges.push(semanticMismatch.warningBadge);
  }
  if (negativeOutcome.warningBadge) {
    badges.push(negativeOutcome.warningBadge);
  }
  if (promoTrack.warningBadge) {
    badges.push(promoTrack.warningBadge);
  }
  if (isPositiveEnd) {
    kwScore += 12;
    badges.push('Başarı/Tamamlanma (+12)');
  }

  // Vocal metadata badge for music/OST/long tracks
  const isMusicOrLong =
    cand.originType === 'original_soundtrack' ||
    cand.sourceClass === 'C' ||
    (typeof dur === 'number' && dur > 12);
  if (cand.vocalStatus === 'vocal') {
    badges.push('Vokalli (elle seçilebilir)');
  } else if (cand.vocalStatus === 'possible_vocal') {
    badges.push('Vokal olabilir — dinleyerek kontrol et');
  } else if (cand.vocalStatus === 'instrumental' && isMusicOrLong) {
    badges.push('Enstrümantal');
  } else if (isMusicOrLong && (!cand.vocalStatus || cand.vocalStatus === 'unknown')) {
    badges.push('vokal durumu bilinmiyor, dinleyerek kontrol et');
  }

  const anySemanticWarning =
    semanticMismatch.warningBadge ??
    negativeOutcome.warningBadge ??
    promoTrack.warningBadge ??
    paperNegativeWarning;

  const eligibleForAutoSelect =
    (isGameOwn || isPaperPrimaryOrganic || isPaperDigitalFallback) &&
    fit.fits &&
    !fit.needsSlice &&
    (dur === undefined || dur <= 15) &&
    !semanticMismatch.hasMismatch &&
    !negativeOutcome.isNegative &&
    !promoTrack.isPromo &&
    !paperKw?.hasNegative &&
    !isVocalBlocked;

  if (!isGameOwn && !isPaperPrimaryOrganic && !isPaperDigitalFallback) {
    badges.push(
      resolvedSection === 'franchise_other_game'
        ? 'Aynı Serinin Başka Oyunu · Otomatik Seçilmez'
        : cand.officialOstVerified === false
        ? 'C-: ticari OST kaydı (yayıncı doğrulanmadı)'
        : paperKw?.hasNegative
        ? 'Paper Negatif Kelime · Otomatik Seçilmez'
        : resolvedSection === 'community_soundboard'
        ? 'Otomatik Seçilmez: Soundboard / Topluluk'
        : cand.gameCode === 'paper' && !isPaperVerifiedLicense
        ? 'Lisans Doğrulanamadı · Otomatik Seçilmez'
        : 'Otomatik Seçilmez: Stok Ses'
    );
  } else if (isVocalBlocked) {
    badges.push('Vokal İçerebilir · Otomatik Önerilmez (elle seçilebilir)');
  } else if (negativeOutcome.isNegative) {
    badges.push('olumsuz/başarısızlık anlamı · Otomatik Önerilmez (elle seçilebilir)');
  } else if (promoTrack.isPromo) {
    badges.push('tanıtım/ön sipariş parçası · Otomatik Önerilmez (elle seçilebilir)');
  } else if (semanticMismatch.hasMismatch) {
    badges.push('Anlamsal Uyumsuzluk · Otomatik Seçilmez');
  } else if (paperKw?.hasNegative) {
    badges.push('Paper Negatif Kelime · Otomatik Seçilmez');
  } else if (fit.needsSlice || (typeof dur === 'number' && dur > 15)) {
    badges.push('Parça seçimi gerekli · Otomatik Atanmaz');
  } else if (!fit.fits) {
    badges.push('Süre Penceresi Dışı · Otomatik Atanmaz');
  } else if (isPaperPrimaryOrganic) {
    badges.push('Organik Referans / Birincil Tema Kaynağı (Paper)');
  } else if (isPaperDigitalFallback) {
    badges.push('Dijital arayüz sesi, organik değil (dijital yedek)');
  } else {
    badges.push('Oyunun Kendi Sesi (Otomatik Önerilebilir)');
  }

  const rawScore =
    kwScore +
    durScore +
    qualScore -
    (isKenneyDigital ? 18 : 0) -
    (semanticMismatch.hasMismatch ? 35 : 0) -
    (negativeOutcome.isNegative ? 45 : 0) -
    (promoTrack.isPromo ? 40 : 0) -
    (paperKw?.hasNegative ? 40 : 0);
  const score = Math.max(5, Math.min(100, Math.round(rawScore)));
  return {
    score,
    eligibleForAutoSelect,
    needsSlice: fit.needsSlice,
    durationFits: fit.fits,
    semanticWarning: anySemanticWarning,
    badges,
  };
}

const FILENAME_PATTERN_RULES: Array<{ pattern: RegExp; eventId: SoundEventId }> = [
  { pattern: /(^|[\s/_-])(menu|panel|window|modal|popup|drawer|satchel|journal)[\s/_-]?(open|show|enter|expand)($|[\s/_-])/i, eventId: 'ui_open' },
  { pattern: /(^|[\s/_-])(menu|panel|window|modal|popup|drawer|satchel|journal)[\s/_-]?(close|hide|exit|dismiss)($|[\s/_-])/i, eventId: 'ui_close' },
  { pattern: /(^|[\s/_-])(nav|cursor|focus)[\s/_-]?(up|down|left|right|move|over|hover)($|[\s/_-])/i, eventId: 'ui_hover' },
  { pattern: /(^|[\s/_-])(hover|mouseover|rollover|highlight)($|[\s/_-])/i, eventId: 'ui_hover' },
  { pattern: /(^|[\s/_-])(tab[\s/_-]?(change|switch|next|prev|select)|page[\s/_-]?(turn|flip|next|prev))($|[\s/_-])/i, eventId: 'ui_tab' },
  { pattern: /(^|[\s/_-])(toggle|switch)[\s/_-]?on($|[\s/_-])|(^|[\s/_-])enable($|[\s/_-])/i, eventId: 'ui_toggle_on' },
  { pattern: /(^|[\s/_-])(toggle|switch)[\s/_-]?off($|[\s/_-])|(^|[\s/_-])disable($|[\s/_-])/i, eventId: 'ui_toggle_off' },
  { pattern: /(^|[\s/_-])(check[\s/_-]?box|checkmark|check[\s/_-]?on)($|[\s/_-])/i, eventId: 'ui_check' },
  { pattern: /(^|[\s/_-])(dropdown|combo[\s/_-]?open|list[\s/_-]?open)($|[\s/_-])/i, eventId: 'ui_dropdown' },
  { pattern: /(^|[\s/_-])(slider|dial|scrub|scroll[\s/_-]?tick|notch)($|[\s/_-])/i, eventId: 'ui_slider' },
  { pattern: /(^|[\s/_-])(accept|confirm|okay|ok[\s/_-]?press|submit|commit[\s/_-]?select)($|[\s/_-])/i, eventId: 'ui_select' },
  { pattern: /(^|[\s/_-])(save|bookmark|equip)($|[\s/_-])/i, eventId: 'ui_save' },
  { pattern: /(^|[\s/_-])(reset|undo|restore)($|[\s/_-])/i, eventId: 'ui_reset' },
  { pattern: /(^|[\s/_-])(back|menu[\s/_-]?back)($|[\s/_-])/i, eventId: 'ui_close' },
  { pattern: /(^|[\s/_-])(mission|quest|focus|session|timer|round)[\s/_-]?(start|begin|accept)($|[\s/_-])/i, eventId: 'start' },
  { pattern: /(^|[\s/_-])(mission|quest|focus|session|timer|round)[\s/_-]?(complete|passed|end|finish|done|victory)($|[\s/_-])/i, eventId: 'end' },
  { pattern: /(^|[\s/_-])(cycle|chapter|pomodoro)[\s/_-]?(complete|done|finish)($|[\s/_-])/i, eventId: 'cycle_complete' },
  { pattern: /(^|[\s/_-])(achievement|trophy|legend[\s/_-]?felled)($|[\s/_-])/i, eventId: 'achievement' },
  { pattern: /(^|[\s/_-])(level[\s/_-]?up|rank[\s/_-]?up|honor[\s/_-]?up)($|[\s/_-])/i, eventId: 'level_up' },
  { pattern: /(^|[\s/_-])(streak|combo)($|[\s/_-])/i, eventId: 'streak' },
  { pattern: /(^|[\s/_-])(grace|site[\s/_-]?of[\s/_-]?grace|theme[\s/_-]?switch|portal)($|[\s/_-])/i, eventId: 'theme_switch' },
  { pattern: /(^|[\s/_-])(app[\s/_-]?welcome|title[\s/_-]?screen|startup|boot[\s/_-]?jingle)($|[\s/_-])/i, eventId: 'app_welcome' },
  { pattern: /(^|[\s/_-])(deep[\s/_-]?focus[\s/_-]?exit|surface[\s/_-]?ambience)($|[\s/_-])/i, eventId: 'deepfocus_exit' },
  { pattern: /(^|[\s/_-])(deep[\s/_-]?focus|immerse)($|[\s/_-])/i, eventId: 'deepfocus_enter' },
  { pattern: /(^|[\s/_-])(long[\s/_-]?break)($|[\s/_-])/i, eventId: 'long_break' },
  { pattern: /(^|[\s/_-])(break[\s/_-]?end|rest[\s/_-]?end|wake[\s/_-]?chime)($|[\s/_-])/i, eventId: 'break_end' },
  { pattern: /(^|[\s/_-])(break[\s/_-]?start|rest[\s/_-]?start|campfire)($|[\s/_-])/i, eventId: 'break_start' },
  { pattern: /(^|[\s/_-])(breath[\s/_-]?start|inhale)($|[\s/_-])/i, eventId: 'breath_start' },
  { pattern: /(^|[\s/_-])(hyperfocus|overtime[\s/_-]?alert)($|[\s/_-])/i, eventId: 'hyperfocus_alert' },
  { pattern: /(^|[\s/_-])(last[\s/_-]?10s|countdown[\s/_-]?10)($|[\s/_-])/i, eventId: 'last_10s_warning' },
  { pattern: /(^|[\s/_-])(error|fail|denied|locked|you[\s/_-]?died|wasted)($|[\s/_-])/i, eventId: 'error' },
  { pattern: /(^|[\s/_-])(abort|cancel)($|[\s/_-])/i, eventId: 'cancel' },
  { pattern: /(^|[\s/_-])(notif|notification|toast|telegram|holocall|codec|chiral[\s/_-]?ping)($|[\s/_-])/i, eventId: 'notification' },
  { pattern: /(^|[\s/_-])(task[\s/_-]?complete|task[\s/_-]?done)($|[\s/_-])/i, eventId: 'task_complete' },
  { pattern: /(^|[\s/_-])(task[\s/_-]?delete|delete[\s/_-]?task|crumple)($|[\s/_-])/i, eventId: 'task_delete' },
  { pattern: /(^|[\s/_-])(task[\s/_-]?add|new[\s/_-]?task)($|[\s/_-])/i, eventId: 'task_add' },
  { pattern: /(^|[\s/_-])(mindpark|quick[\s/_-]?note|jot)($|[\s/_-])/i, eventId: 'mindpark_add' },
  { pattern: /(^|[\s/_-])(pause|suspend)($|[\s/_-])/i, eventId: 'pause' },
  { pattern: /(^|[\s/_-])(resume|unpause)($|[\s/_-])/i, eventId: 'resume' },
  { pattern: /(^|[\s/_-])(fullscreen|maximize)($|[\s/_-])/i, eventId: 'fullscreen' },
  { pattern: /(^|[\s/_-])(library[\s/_-]?open|archive[\s/_-]?open|bestiary)($|[\s/_-])/i, eventId: 'library_open' },
  { pattern: /(^|[\s/_-])(media[\s/_-]?import|file[\s/_-]?import)($|[\s/_-])/i, eventId: 'media_import' },
  { pattern: /(^|[\s/_-])(backup[\s/_-]?success|vault[\s/_-]?save)($|[\s/_-])/i, eventId: 'backup_success' },
  { pattern: /(^|[\s/_-])(return[\s/_-]?focus|refocus)($|[\s/_-])/i, eventId: 'return_focus' },
  { pattern: /(^|[\s/_-])(stuck[\s/_-]?mode)($|[\s/_-])/i, eventId: 'stuck_mode' },
  { pattern: /(^|[\s/_-])(click|tap|press|onpress|button)($|[\s/_-])/i, eventId: 'ui_click' },
];

export function guessEventFromFilename(
  filenameOrPath: string,
  gameCode: GameCode
): SoundEventId | 'auto' {
  const clean = filenameOrPath
    .replace(/\\/g, '/')
    .replace(/\.[^/.]+$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();

  // 1. Direct event ID mention in filename/path (longest IDs first so ui_toggle_off beats ui_toggle_on/click)
  const orderedByLen = [...SOUND_EVENTS].sort((a, b) => b.id.length - a.id.length);
  for (const ev of orderedByLen) {
    const idRe = new RegExp(`(^|[^a-z0-9])${ev.id.replace(/_/g, '[_-]?')}([^a-z0-9]|$)`, 'i');
    if (idRe.test(clean)) {
      return ev.id;
    }
  }

  // 2. Folder/filename UI semantic rules (normalized tokens without trailing numbers)
  const normalizedForRules = clean.replace(/[/_-]+/g, ' ').replace(/\b\d+\b/g, ' ').replace(/\s+/g, ' ').trim();
  for (const rule of FILENAME_PATTERN_RULES) {
    if (rule.pattern.test(normalizedForRules) || rule.pattern.test(clean)) {
      return rule.eventId;
    }
  }

  const inferred = inferMatchingEventsForCandidate({
    title: normalizedForRules || clean,
    gameCode,
  });
  return inferred.primaryEvent;
}

