import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CandidateAudio, FinalSoundAsset } from './types';
import { SOUND_EVENTS } from './taxonomy';
import {
  targets,
  matchTerm,
  screen,
  nearMatch,
  ideasOf,
  identify,
  technicalProblem,
  rankOptions,
  shortlist,
  slotToken,
} from './witcherPilot';

const clip = {
  id: 'a',
  sourceTitle: 'New Quest',
  sha256: 'raw',
  isUserUploaded: true,
  originalFilename: 'quest_started.wav',
  gameCode: 'witcher3',
  status: 'collected',
  originType: 'original_game',
  catalogCategory: 'ost_motif',
  dsp: {
    durationSec: 2.2,
    activeStartSec: 0,
    activeEndSec: 2.15,
    peakLinear: 0.81,
    waveformPeaks: [1, 0.4, 0.2, 0.4, 0.3, 0.15, 0.12, 0.05],
  },
} as CandidateAudio;
const a = targets[0];
test('44 events, 48 unique target IDs, no inferred audio approval', () => {
  assert.equal(new Set(targets.map((t) => t.key)).size, 48);
  assert.equal(targets.length, 48);
  for (const spec of SOUND_EVENTS)
    for (let i = 1; i <= spec.variantCount; i++) {
      const row = targets.find((t) => t.key === 'witcher3_' + spec.id + '_0' + i)!;
      assert.equal(row.targetSec, spec.idealSec);
      assert.deepEqual(row.hardSec, [spec.hardMinSec, spec.hardMaxSec]);
      assert.equal(row.candidate, null);
    }
});
test('Quest, Gwent and power draw land in different slots', () => {
  for (const [i, name] of ['new_quest', 'gui_gwint_game_start', 'place_of_power_draw'].entries()) {
    const found = targets.filter((t) =>
      matchTerm(t, { ...clip, originalFilename: name, sourceTitle: name }),
    );
    assert.deepEqual(
      found.map((t) => t.key),
      ['witcher3_start_0' + (i + 1)],
    );
  }
  assert.equal(targets.find((t) => t.eventId === 'breath_start')?.decision, 'REVIEW_ONLY');
});
test('No matches for wrong game, mod, metadata or previously rejected recordings', () => {
  for (const x of [
    { gameCode: 'gta6' as const },
    { isMetadataOnly: true },
    { isRejected: true },
    { sourceTitle: 'New Quest MOD' },
    { sourceTitle: 'The Witcher 2' },
    { sourceTitle: 'OST' },
  ]) {
    assert.equal(matchTerm(a, { ...clip, ...x }), '');
  }
});
test('Silence, hard window and other approved copies block automatic use', () => {
  assert.equal(screen(a, clip, [], []), '');
  for (const patch of [
    { isSilent: true },
    { durationSec: 1.49 },
    { activeEndSec: 0.6 },
    { durationSec: 6.51 },
    { clippedSampleCount: 2 },
  ]) {
    assert.ok(screen(a, { ...clip, dsp: { ...clip.dsp, ...patch } }, [], []));
  }
  const f = {
    candidateId: 'b',
    eventId: 'start',
    gameCode: 'witcher3',
    slotIndex: 2,
    outputFilename: 'test.wav',
  } as FinalSoundAsset;
  assert.ok(screen(a, clip, [f], [{ ...clip, id: 'b' }]));
  assert.ok(screen(a, clip, [{ ...f, slotIndex: 1, isLocked: true }], []));
  assert.equal(nearMatch(a, clip, [f], [{ ...clip, id: 'b', sha256: 'no' }]), f);
});

test('Every search term is exclusive, including radial menu selection', () => {
  for (const item of targets)
    for (const term of item.terms) {
      const file = { ...clip, sourceTitle: '', originalFilename: term.replaceAll(' ', '_') + '.wav' };
      assert.deepEqual(
        targets.filter((t) => matchTerm(t, file)).map((t) => t.key),
        [item.key],
        term,
      );
    }
});
test('All 48 targets have a rule and two separately searchable alternatives', () => {
  const all = new Set<string>();
  for (const t of targets) {
    assert.equal(t.alternatives.length, 2);
    assert.ok(t.listeningRule.length > 28);
    for (const idea of ideasOf(t)) {
      assert.ok(!all.has(idea.title));
      all.add(idea.title);
      for (const term of [idea.title, ...idea.terms]) {
        const candidate = {
          ...clip,
          originalFilename: term + '.wav',
          sourceTitle: '',
          dsp: { ...clip.dsp, durationSec: t.targetSec, activeEndSec: t.targetSec },
        };
        assert.deepEqual(
          targets.filter((x) => matchTerm(x, candidate)).map((x) => x.key),
          [t.key],
          term,
        );
        assert.equal(ideasOf(t)[identify(t, candidate)!.index].title, idea.title, term);
        assert.equal(screen(t, candidate, [], []), '');
        assert.ok(
          technicalProblem(t, {
            ...candidate,
            dsp: { ...candidate.dsp, durationSec: t.hardSec[1] + 1 },
          }),
        );
      }
    }
  }
  assert.equal(all.size, 144);
});

test('Ranking keeps equivalent gates and separates duplicate takes and similar envelopes', () => {
  const make = (name: string, sec: number, id: string, curve: number[]) => ({
    ...clip,
    id,
    sha256: id,
    sourceTitle: '',
    originalFilename: name + '.wav',
    dsp: { ...clip.dsp, durationSec: sec, activeEndSec: sec, waveformPeaks: curve },
  });
  const x = make('track_new_quest', 2.15, 'b', [0, 0, 1, 0, 0, 0, 0, 0]);
  const y = make('contract_journal_entry', 2.55, 'c', [0.1, 0, 0, 0.8, 0, 0.3, 0.8, 0]);
  const z = make(
    'quest_accepted',
    2.75,
    'd',
    clip.dsp.waveformPeaks.map((p) => p * 0.5),
  );
  const broken = { ...y, id: 'bad', sha256: 'bad', dsp: { ...y.dsp, clippedSampleCount: 1 } };
  const options = rankOptions(a, [z, y, x, clip, { ...clip, id: 'renamed' }, broken], []);
  assert.equal(options.length, 5);
  assert.ok(options[4].block);
  assert.deepEqual(
    shortlist(
      a,
      options.map((o) => o.c),
    ).map((c) => c.id),
    ['a', 'b', 'c'],
  );
  assert.equal(shortlist(a, [clip, z, broken]).length, 1);
});
test('Cross-target assignment validates manual fit, stale tokens, locks and relocation', () => {
  const dest = targets.find((t) => t.eventId === 'app_welcome')!;
  const from = {
    gameCode: 'witcher3',
    eventId: 'start',
    slotIndex: 1,
    candidateId: 'a',
    sha256: 'first',
    outputFilename: 'start.wav',
  } as FinalSoundAsset;
  const to = {
    ...from,
    eventId: 'app_welcome',
    candidateId: 'b',
    sha256: 'second',
    outputFilename: 'welcome.wav',
  } as FinalSoundAsset;
  const yes = { manual: true, moveFrom: slotToken(from), replace: slotToken(to) };
  const check = (approval: typeof yes, src = from, dst = to, c = clip) =>
    screen(dest, c, [src, dst], [clip], approval);
  assert.equal(check(yes), '');
  for (const override of [{ manual: false }, { moveFrom: '' }, { replace: 'old' }])
    assert.ok(check({ ...yes, ...override }));
  assert.ok(check(yes, { ...from, isLocked: true }));
  assert.ok(check(yes, from, { ...to, isLocked: true }));
  assert.ok(check(yes, from, { ...to, sha256: 'changed' }));
  assert.ok(check(yes, from, to, { ...clip, originalFilename: 'ambience_loop.wav' }));
  for (const patch of [
    { isRejected: true },
    { vocalStatus: 'vocal' as const },
    { cacheStatus: 'cached_partial' as const },
    { dsp: { ...clip.dsp, isSilent: true } },
    { isReference: true },
    { isPreview: true },
  ]) {
    assert.ok(check(yes, from, to, { ...clip, ...patch }));
  }
  const slider = targets.find((t) => t.eventId === 'ui_slider')!;
  assert.ok(screen(slider, clip, [], [], { manual: true }));
});
