import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  getStoredDefaultPersona,
  getStoredPetStateBgMode,
  isSaveDataEnabled,
  PET_STATE_BG_MANIFEST_URL,
  setStoredDefaultPersona,
  setStoredPetStateBgMode,
} from '../src/lib/petStateBackground.ts';
import {
  isKoukouDiaryTool,
  parseKoukouDebugStateParam,
  resolveKoukouContinuousState,
} from '../src/lib/petStateMapper.ts';
import {
  createInitialStateBgQueue,
  reduceStateBgOnClipEnded,
  reduceStateBgOnInput,
} from '../src/lib/stateBackgroundQueue.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_ROOT = path.resolve(__dirname, '..');
const KOUKOU_DIR = path.join(UI_ROOT, 'public', 'backgrounds', 'koukou');
const KUKU_MANIFEST_PATH = path.join(UI_ROOT, 'public', 'backgrounds', 'kuku', 'manifest.json');

const koukouManifest = JSON.parse(fs.readFileSync(path.join(KOUKOU_DIR, 'manifest.json'), 'utf8'));
const kukuManifest = JSON.parse(fs.readFileSync(KUKU_MANIFEST_PATH, 'utf8'));

test('koukou manifest schema, ambient flags, loopMode, and webm assets match spec', () => {
  assert.equal(PET_STATE_BG_MANIFEST_URL, '/backgrounds/koukou/manifest.json');
  assert.equal(koukouManifest.persona, 'koukou');
  assert.equal(koukouManifest.displayName, '抠抠');
  assert.equal(koukouManifest.role, 'pet');
  assert.equal(koukouManifest.format, 'webm/vp9');
  assert.equal(koukouManifest.resolution, '960x540');
  assert.equal(koukouManifest.fps, 24);
  assert.equal(koukouManifest.audio, false);

  const expectedStates = [
    ['idle', true, 'loop'],
    ['diary', true, 'loop'],
    ['thinking', true, 'loop'],
    ['sleeping', true, 'loop'],
    ['waiting', false, 'pingpong'],
    ['happy', false, 'loop'],
    ['wake', false, 'loop'],
    ['error', false, 'loop'],
  ];

  for (const [name, ambient, loopMode] of expectedStates) {
    const entry = koukouManifest.states[name];
    assert.ok(entry, `missing state ${name}`);
    assert.equal(entry.ambient, ambient, `ambient mismatch on ${name}`);
    assert.equal(entry.intro, null, `intro must be null on ${name}`);
    assert.equal(entry.loop, `koukou-${name}-loop.webm`, `loop filename mismatch on ${name}`);
    assert.equal(entry.loopMode, loopMode, `loopMode mismatch on ${name}`);
    assert.ok(
      fs.existsSync(path.join(KOUKOU_DIR, entry.loop)),
      `missing webm file ${entry.loop}`
    );
  }

  // Ensure no source mp4 files remain in public/backgrounds/koukou/
  const mp4Files = fs.readdirSync(KOUKOU_DIR).filter((f) => f.endsWith('.mp4'));
  assert.deepEqual(mp4Files, []);
});

test('koukou asset path appears ONLY in src/lib/petStateBackground.ts', () => {
  const srcRoot = path.join(UI_ROOT, 'src');
  const matches = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx|css)$/.test(ent.name)) {
        const text = fs.readFileSync(full, 'utf8');
        if (text.includes('/backgrounds/koukou')) {
          matches.push(path.relative(srcRoot, full).replace(/\\/g, '/'));
        }
      }
    }
  };
  walk(srcRoot);
  assert.deepEqual(matches, ['lib/petStateBackground.ts']);
});

test('resolveKoukouContinuousState maps real UI/WS signals to diary/thinking/waiting/sleeping/idle', () => {
  assert.equal(isKoukouDiaryTool('draft_pet_daily'), true);
  assert.equal(isKoukouDiaryTool('draft_pet_promo'), true);
  assert.equal(isKoukouDiaryTool('record_daily_note'), true);
  assert.equal(isKoukouDiaryTool('exec_shell'), false);

  const base = {
    turnPhase: 'idle',
    isPetTurn: true,
    isSleeping: false,
    activeToolName: null,
    isDraftingInPetView: false,
    hasPendingPetApproval: false,
  };

  assert.equal(resolveKoukouContinuousState(base), 'idle');
  assert.equal(resolveKoukouContinuousState({ ...base, isSleeping: true }), 'sleeping');
  assert.equal(
    resolveKoukouContinuousState({ ...base, hasPendingPetApproval: true }),
    'waiting'
  );
  assert.equal(
    resolveKoukouContinuousState({ ...base, turnPhase: 'thinking' }),
    'thinking'
  );
  assert.equal(
    resolveKoukouContinuousState({ ...base, turnPhase: 'streaming' }),
    'thinking'
  );
  assert.equal(
    resolveKoukouContinuousState({
      ...base,
      turnPhase: 'working',
      activeToolName: 'draft_pet_daily',
    }),
    'diary'
  );
  assert.equal(
    resolveKoukouContinuousState({ ...base, isDraftingInPetView: true }),
    'diary'
  );
  // Non-diary Pet tool has no separate working clip -> thinking
  assert.equal(
    resolveKoukouContinuousState({
      ...base,
      turnPhase: 'working',
      activeToolName: 'list_pet_snippets',
    }),
    'thinking'
  );
  // Ops turn must not hijack Koukou into thinking
  assert.equal(
    resolveKoukouContinuousState({ ...base, isPetTurn: false, turnPhase: 'thinking' }),
    'idle'
  );
  assert.equal(parseKoukouDebugStateParam('?koukou_state=sleeping'), 'sleeping');
  assert.equal(parseKoukouDebugStateParam('?koukou_state=unknown'), null);
});

test('stateBackgroundQueue handles Koukou continuous + one-shot events returning to idle without changing Kuku', () => {
  // Koukou: continuous waiting loops directly
  let q = createInitialStateBgQueue(koukouManifest, {
    turnPhase: 'idle',
    isSleeping: false,
    targetState: 'waiting',
    eventPulse: null,
  });
  assert.equal(q.activeGroup, 'waiting');
  assert.equal(q.current?.file, 'koukou-waiting-loop.webm');
  assert.equal(q.current?.loop, true);

  // Koukou: one-shot happy plays once (loop: false), then clip_ended returns to idle (loop: true)
  q = reduceStateBgOnInput(
    q,
    {
      turnPhase: 'idle',
      isSleeping: false,
      targetState: 'idle',
      eventPulse: { stateName: 'happy', seq: 1 },
    },
    koukouManifest
  );
  assert.equal(q.activeGroup, 'happy');
  assert.equal(q.current?.file, 'koukou-happy-loop.webm');
  assert.equal(q.current?.loop, false);
  assert.equal(q.queue.length, 1);
  assert.equal(q.queue[0]?.stateName, 'idle');

  q = reduceStateBgOnClipEnded(q);
  assert.equal(q.activeGroup, 'idle');
  assert.equal(q.current?.file, 'koukou-idle-loop.webm');
  assert.equal(q.current?.loop, true);

  // Koukou: error one-shot plays once then returns to idle
  q = reduceStateBgOnInput(
    q,
    {
      turnPhase: 'error',
      isSleeping: false,
      targetState: 'idle',
      eventPulse: { stateName: 'error', seq: 2 },
    },
    koukouManifest
  );
  assert.equal(q.activeGroup, 'error');
  assert.equal(q.current?.loop, false);
  q = reduceStateBgOnClipEnded(q);
  assert.equal(q.activeGroup, 'idle');

  // Kuku regression: waiting_approval & error still preserve ambient background (top-bar avatar only)
  let kukuQ = createInitialStateBgQueue(kukuManifest, { turnPhase: 'idle', isSleeping: false });
  assert.equal(kukuQ.activeGroup, 'idle');
  kukuQ = reduceStateBgOnInput(
    kukuQ,
    { turnPhase: 'waiting_approval', isSleeping: false },
    kukuManifest
  );
  assert.equal(kukuQ.activeGroup, 'idle');
  kukuQ = reduceStateBgOnInput(kukuQ, { turnPhase: 'error', isSleeping: false }, kukuManifest);
  assert.equal(kukuQ.activeGroup, 'idle');
});

test('default persona and pet state bg settings persist with Kuku as fallback default', () => {
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(k, String(v));
      },
    },
  };

  assert.equal(getStoredDefaultPersona(), 'main');
  assert.equal(getStoredPetStateBgMode(), 'animated');

  setStoredDefaultPersona('pet');
  setStoredPetStateBgMode('off');
  assert.equal(getStoredDefaultPersona(), 'pet');
  assert.equal(getStoredPetStateBgMode(), 'off');

  assert.equal(isSaveDataEnabled(), false);
  delete globalThis.window;
});
