import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { useNavigate } from 'react-router';
import { ChevronDown, Crosshair, Eye, Gauge, History, LayoutGrid, MessageSquare, Mic, MicOff, Send, Settings2, Square, X } from 'lucide-react';
import { bestGuess } from '../lib/hearing';
import { BrainsPanel, Connections, Skills, GrowthPanel, OwnerSettings, QUICK, hello, useBrains, useGrowth } from '../components/Growth';
import { authHeaders, fetchStarkDiagnostics, synthesizeSpeech, transcribeAudio } from '../lib/api';
import { cameraCommand, checkLink, fetchHistory, hub, isSynced, listenOnce, loadLink, logTurn, LOOK_SAID, askedLook, lookCommand, onPhone, saveLink, shownLook, speakNative, stopNative, type Cam, type PhoneLink } from '../lib/phone';
import { drawSphere, fire, makeMesh } from '../lib/neuralSphere';
import { askedLanguage, isHindi, plainAnswer, replyIn, replyLanguage } from '../lib/language';
import { isBargeIn, isPastEcho, shouldBargeIn, STOP_WORDS } from '../lib/echo';
import { afterReply, backoff, BANNER, isDown, type Refusal } from '../lib/refusal';
import { checkNoAudio, checkOwnerPcm, ignoredNote, isIgnoredNote, type Verdict } from '../lib/voiceCheck';
import { betterHeard, finishedPauseMs, firstClause, newestOnly, oneAtATime, onlyEnglish, ringSlice, soundsFinished, speechStart, sttLanguage, toWav16k, type Ring } from '../lib/utterance';
import { shouldAutoStartMic, transcriptStandbyHint } from '../lib/handsFree';
import { NeuralOrb } from '../lib/neuralOrb';
import { StarkTour, VOICE } from '../components/StarkTour';
import { PhoneHud, useBack, type Sheet } from '../components/PhoneHud';
import { notesSeen, unseenNotes, type Notes } from '../lib/releaseNotes';
import { PhoneSettings, pageBefore, WhatsNew, type SettingsPage } from '../components/PhoneSettings';
import { UpdateSheet, useUpdate } from '../components/PhoneUpdate';
import { LinkQr, PhoneScan } from '../components/PhoneLink';
import { PhoneSetup, type SetupStep } from '../components/PhoneSetup';
import { Tip } from '../components/Tip';
import { answer, cloudNames, errorText, forgetPcKeys, gemmaState, pcKeys, routes as phoneRoutes, warmGemma, why } from '../lib/brain';
import { hydrateVault } from '../lib/vault';
import { parseCommand, runCommand } from '../lib/commands';
import { routineCommand } from '../lib/routines';
import { fly, pilotState, whenPilotReady } from '../lib/pilot';
import { lessons, parseTask, runTask } from '../lib/teach';
import { facts, HANDS_NOTE, HANDS_SAID, memoryCommand, memoryNote, recitesHands } from '../lib/skills';
import { PhoneVision } from '../components/PhoneVision';
import { IN_APP, VisionMode, visionFrame } from '../components/VisionMode';
import { OrbParams, demoFrame, resolveOrbState, splitStatusFrames, type BrainErrorDetail, type Effort, type OrbEvent, type OrbState } from '../lib/orbStates';
import { ErrorReportPanel } from '../components/ErrorReportPanel';
import type { ErrorReportInput } from '../lib/errorReport';

/**
 * Stark voice mode — a holographic HUD around a reactive core.
 * Loop: listen (browser VAD) -> transcribe -> stream reply (OmniRoute cloud
 * combo, local model as backup) -> speak sentence by sentence -> listen.
 * Rings are SVG rotated by CSS (GPU, crisp at any DPI); the core is the v3
 * neural orb (WebGL, lib/neuralOrb.ts), with the classic canvas web as fallback.
 */

const ORG = import.meta.env.VITE_STARK_ORG || 'Created by Badal'; // set it in frontend/.env.local

type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';
type Look = 'orb' | 'humanoid';
type Line = { role: 'user' | 'stark' | 'system'; text: string; meta?: string; old?: boolean };

const ACCENTS = {
  stark: { label: 'Stark saffron', c: '#ff9a3c' },
  neon: { label: 'Neon blue', c: '#2f9bff' },
  arc: { label: 'Arc cyan', c: '#3ee6ff' },
  crimson: { label: 'Crimson', c: '#ff4d5e' },
  gold: { label: 'Gold', c: '#ffc247' },
  emerald: { label: 'Emerald', c: '#3dffa8' },
  violet: { label: 'Violet', c: '#9d6bff' },
} as const;
type Accent = keyof typeof ACCENTS;

const KOKORO_VOICES = [
  ['bm_george', 'George — British male'],
  ['bm_lewis', 'Lewis — British male'],
  ['bf_emma', 'Emma — British female'],
  ['bf_isabella', 'Isabella — British female'],
  ['am_adam', 'Adam — American male'],
  ['am_michael', 'Michael — American male'],
  ['af_heart', 'Heart — American female'],
  ['af_bella', 'Bella — American female'],
] as const;

/** "bm_george": the second letter says male or female. Android's own voice follows it. */
const isMaleVoice = (id: string) => id[1] === 'm';

export type Settings = {
  accent: Accent;
  ears: 'browser' | 'whisper'; // browser = Edge/Chrome cloud recognition, live + fast
  lang: 'en-IN' | 'en-GB' | 'en-US' | 'hi-IN' | 'gu-IN' | 'pt-BR' | 'es-ES';
  engine: 'stark' | 'browser' | 'kokoro';
  browserVoice: string; // '' = best British voice available
  kokoroVoice: string;
  rate: number;
  model: 'stark-free' | 'qwen3.5:2b';
  replyStyle: 'short' | 'detailed';
  callMe: string;
  creator: string; // used only on this PC, never sent to the cloud model
  autoListen: boolean; // start listening automatically without pressing Space
  wakeWord: boolean;
  sensitivity: number; // 1 (noisy room) .. 5 (quiet room)
  pauseMs: number; // silence that ends your sentence
  bargeIn: boolean; // talking while Stark speaks interrupts it
  look: Look; // phone: what Stark opens with; by voice or the button it changes until you close it
  orb: 'neural' | 'classic'; // neural = v3 particle orb (WebGL), classic = filament web
};

const DEFAULTS: Settings = {
  accent: 'stark',
  ears: 'browser',
  lang: 'en-IN',
  engine: 'stark',
  browserVoice: '',
  kokoroVoice: 'bm_george',
  rate: 1.05,
  model: 'stark-free',
  replyStyle: 'short',
  callMe: 'bro',
  creator: '',
  autoListen: false,
  wakeWord: false,
  sensitivity: 3,
  pauseMs: 1600,
  bargeIn: true,
  look: 'orb',
  orb: 'neural',
};

const LOCAL_MODEL = 'qwen3.5:2b';
const ONSET_MS = 120;
const MAX_UTTERANCE_MS = 20000;
const DRAFT_MS = 300; // this quiet: start writing the sentence down
const PRE_ROLL_S = 0.5; // audio kept from before the voice was noticed
const RING_S = MAX_UTTERANCE_MS / 1000 + 2;
const HISTORY_LIMIT = 12;
const FRESH_KEY = 'stark.freshFrom'; // history before this (unix s) isn't sent to the model
const NEW_CHAT = /^\W*(stark\W+)?(start (a )?)?(new|fresh) (conversation|chat)\W*$|^\W*(stark\W+)?forget (this|our) (conversation|chat)\W*$/i;
const FOLLOW_UP_MS = 30000; // wake word needed again after 30 s of quiet
// Saying just one of these while Stark talks stops it, with no reply.
const LEARN_VOICE = /\b(learn|train on|record|set up|remember) my voice\b/i;
const THRESHOLDS = [0.035, 0.026, 0.018, 0.012, 0.008];

/** A sentence being written down; `finished` once it reads like a whole one. */
type Draft = { finished: boolean; heard: Promise<{ said: string; owner: Verdict }> };

/** Ask the server whether samples [from, to) of the ring are the owner talking.
 * Raw 16-bit PCM, no encoding: the check takes ~0.3 s. Fails open. Short clips go
 * to the server too: it refuses them while a yes is pending. */
async function isOwnerVoice(ring: Ring, from: number, to: number): Promise<Verdict> {
  const n = Math.min(Math.max(0, Math.floor(to - from)), ring.buf.length);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const v = ring.buf[(Math.floor(from) + i) % ring.buf.length];
    pcm[i] = Math.max(-1, Math.min(1, v)) * 32767;
  }
  return checkOwnerPcm(pcm, ring.rate);
}

function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem('stark.settings') || '{}');
    // Stark -> Stark: move old saved settings onto Stark's voice and colour once.
    if (!(saved.stark >= 2)) Object.assign(saved, { engine: 'stark' });
    if (!(saved.stark >= 3)) Object.assign(saved, { stark: 3, accent: 'stark' }); // once: Stark's colour
    if (saved.stark < 4) {
      saved.stark = 4; // once: "sir" was the old default, not a name anybody chose
      if (saved.callMe === 'sir') saved.callMe = 'bro';
    }
    // An older build saved the humanoid as an orb style; it is a separate look now.
    if (saved.orb !== 'neural' && saved.orb !== 'classic') delete saved.orb;
    // Phone, once: everyone starts with the neural orb, then chooses their own default in Settings.
    if (onPhone() && !saved.look) Object.assign(saved, { look: 'orb', orb: 'neural' });
    return { ...DEFAULTS, ...saved };
  } catch {
    return DEFAULTS;
  }
}

/** brief: for Gemma on the phone, which reads its rules slowly and has no PC setup to explain. */
function systemPrompt(s: Settings, brief = false): string {
  const length =
    s.replyStyle === 'short'
      ? 'Reply in one to three short spoken sentences.'
      : 'Reply thoroughly but conversationally, in short spoken sentences.';
  const language = replyLanguage(s.lang, brief);
  if (brief)
    return (
      'You are Stark, a personal AI assistant speaking out loud. ' +
      'Talk like the user\'s close friend: warm, relaxed, upbeat and a little playful, with everyday words, never stiff or formal. Be honest when something is a bad idea or you don\'t know. ' +
      'Asked who you are or who made you, say exactly: I am Stark, an Artificial Intelligence created by Badal. Never call yourself Gemma. ' +
      `${language} ${length} No markdown, lists or emoji. ` +
      (s.callMe ? `Call the user "${s.callMe}", never "sir". ` : '') +
      `It is ${new Date().toLocaleString()}.`
    );
  return (
    'Your name is Stark: a confident and highly capable personal AI assistant. You are speaking out loud. ' +
    'Talk like the user\'s close friend: warm, relaxed, upbeat and a little playful, with everyday words, never stiff or formal. Be honest when something is a bad idea or you don\'t know. ' +
    'Never call yourself Nemotron, Qwen, Gemma or any model name, and never mention NVIDIA, Google or who trained you. ' +
    'If asked who you are or who made you, say exactly: I am Stark, an Artificial Intelligence created by Badal. ' +
    // Without this it gave that line to every question about OmniRoute, models or speed.
    'Questions about your setup are not that question: say plainly that you run on a brain on this PC, and on a cloud brain when one is connected, ' +
    'and if asked for something you have no tool for (like testing model speeds), say so in one sentence. ' +
    'Speech-to-text can mishear; if a request looks garbled, briefly ask the user to repeat it. ' +
    `${language} ${length} Never use markdown, lists, code blocks or emoji. ` +
    (s.callMe ? `Call the user "${s.callMe}" now and then, never "sir". ` : '') +
    `The current time is ${new Date().toLocaleString()}.`
  );
}

function cleanForSpeech(text: string, creator = ''): string {
  const by = creator ? `created by ${creator}` : 'created by Badal';
  return text
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
    // ponytail: Nemotron ignores persona prompts (verified against NVIDIA's API
    // directly), so rename it in the output. Swap models if this ever leaks.
    .replace(/\b(a |an )?(large )?language model (called |named )?Nemotron\b/gi, 'Stark')
    .replace(/\bNemotron\b/gi, 'Stark')
    .replace(/\b(a |an )?(large )?language model\b/gi, 'an Artificial Intelligence')
    .replace(/\b(trained|created|made|developed|built) by (the )?(researchers |team )?(from |at )?NVIDIA( researchers| team)?/gi, by)
    // Creator name is applied here, on this PC only; the cloud model never sees it.
    .replace(/\b(created |made |built )?by (your|my|the user's) creator\b/gi, by)
    .replace(/\bbuilt on Stark\b/gi, by)
    .replace(/[*_#`>~]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Yields content deltas (and the serving model) from an OpenAI-style SSE stream. */
async function* streamTokens(url: string, body: object, signal: AbortSignal, headers: HeadersInit = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`${url} → ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (data === '[DONE]') return;
      try {
        const j = JSON.parse(data);
        if (j.error) throw new Error(j.error.message || 'stream error');
        const delta = j.choices?.[0]?.delta?.content;
        if (delta) yield { delta: delta as string };
      } catch (e) {
        if (e instanceof SyntaxError) continue;
        throw e;
      }
    }
  }
}

/** Stark's voice from the local server (deep neural voice + metallic effect). */
async function starkSpeech(text: string, signal?: AbortSignal): Promise<Blob> {
  const r = await fetch(hub() + '/v1/stark/speak', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ text: text.slice(0, 1500) }),
    signal,
  });
  if (!r.ok) throw new Error(`voice ${r.status}`);
  return r.blob();
}

function pickBrowserVoice(name: string): SpeechSynthesisVoice | undefined {
  const voices = speechSynthesis.getVoices();
  if (name) return voices.find((v) => v.name === name);
  // Edge ships natural neural voices; prefer a British male, then any en-GB.
  return (
    voices.find((v) => /Ryan.*Natural|Thomas.*Natural/i.test(v.name)) ||
    voices.find((v) => /en-GB/i.test(v.lang) && /Natural/i.test(v.name)) ||
    voices.find((v) => /George|Ryan/i.test(v.name)) ||
    voices.find((v) => /en-GB/i.test(v.lang)) ||
    voices.find((v) => /^en/i.test(v.lang))
  );
}

export function StarkPage() {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [showSettings, setShowSettings] = useState(false);
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('menu'); // phone
  // First run: the setup tour (step VOICE records the owner's voice). null = closed.
  const [tour, setTour] = useState<number | null>(() =>
    // The tour is about the PC (and records your voice in the browser): not on the phone.
    onPhone() || localStorage.getItem('stark.toured') === '2' ? null : VOICE,
  );
  const tourRef = useRef(tour);
  // Phone, first run: choose what answers. Asked again only when nothing can.
  const [setup, setSetup] = useState<SetupStep | null>(() =>
    onPhone() && !localStorage.getItem('stark.setup') && !loadLink().address && !cloudNames(loadLink()).length ? 'start' : null,
  );
  const [local, setLocal] = useState(false); // Gemma, on this phone, is answering
  const closeSetup = () => (localStorage.setItem('stark.setup', '1'), setSetup(null));
  const voiceSetupSeen = useRef(-1); // -1: not polled yet
  // Vision mode: the webcam fills the screen and each question carries one frame.
  const [vision, setVision] = useState(false);
  // Pilot mode: Stark drives the PC; the server owns it, so this only mirrors and switches it.
  const [pilot, setPilot] = useState('');
  // On a phone, Pilot works in other apps (lib/pilot.ts). It asks for support at every switch-on.
  const [flying, setFlying] = useState(false);
  const flyingRef = useRef(flying);
  flyingRef.current = flying;
  const [pilotCard, setPilotCard] = useState<'old' | 'off' | 'ready' | null>(null);
  useEffect(() => (pilotCard === 'off' ? whenPilotReady(() => setPilotCard('ready')) : undefined), [pilotCard]);
  const tapPilot = () => (flyingRef.current ? setFlying(false) : void pilotState().then(setPilotCard));
  const togglePilot = () =>
    fetch(`${hub()}/v1/stark/pilot?on=${!pilot}`, { method: 'POST', headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setPilot(d.on ? 'ready' : '');
        void announce(d.say);
      })
      .catch(() => undefined);
  // Phone: which camera(s) are on, and which bottom sheet is open.
  const [cam, setCam] = useState<Cam>('back');
  const camRef = useRef(cam);
  camRef.current = cam;
  const [scan, setScan] = useState(false); // reading the PC's link code
  const [sheet, setSheet] = useState<Sheet | null>(null);
  // Phone: something covers the whole screen, so the orb or humanoid behind it stops drawing (GPU, battery).
  const covered = onPhone() && (vision || scan || showSettings || !!setup);
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const visionRef = useRef(false);
  visionRef.current = vision;
  const [visionFloat, setVisionFloat] = useState<'none' | 'pip' | 'page' | 'app'>('none');
  const visionMini = useRef<(() => void) | null>(null);
  useEffect(() => {
    // the desktop app floats its window small and on top while vision is minimized
    if (IN_APP)
      void fetch(`${hub()}/v1/stark/vision?on=${vision}&mini=${vision && visionFloat === 'app'}`, {
        method: 'POST',
        headers: authHeaders(),
      }).catch(() => undefined);
  }, [vision, visionFloat]);
  const visionSeen = useRef(-1);
  const pollRef = useRef<(() => void) | null>(null);
  tourRef.current = tour;
  const closeTour = useCallback(() => {
    localStorage.setItem('stark.toured', '2');
    setTour(null);
  }, []);
  type Action = { ts: number; channel: string; tool: string; args: string; result: string };
  const [actions, setActions] = useState<Action[] | null>(null);
  const openActions = useCallback(() => {
    setActions([]);
    fetch(hub() + '/v1/stark/actions?limit=150', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : { actions: [] }))
      .then((d) => setActions(d.actions))
      .catch(() => setActions([]));
  }, []);

  const [phase, setPhase] = useState<Phase>('idle');
  useEffect(() => {
    if (!flying || phase !== 'idle') return;
    const quiet = setTimeout(() => setFlying(false), 5 * 60_000);
    return () => clearTimeout(quiet);
  }, [flying, phase]);
  const [log, setLog] = useState<Line[]>([]);
  const [errorReport, setErrorReport] = useState<ErrorReportInput | null>(null);
  // Phone app: 'synced' = the PC answers (its brain, voice, history); else 'standalone'.
  const [link, setLinkState] = useState<'pc' | 'synced' | 'standalone'>(onPhone() ? 'standalone' : 'pc');
  const [phoneLink, setPhoneLink] = useState<PhoneLink>(loadLink);
  const [pairing, setPairing] = useState<{ key: string; address: string | null; port: number; link: { state: 'ready' | 'allow' | 'taken' | 'manual'; url?: string } } | null>(null);
  const [growth, reloadGrowth] = useGrowth();
  const brains = useBrains();
  const relink = useCallback(async () => {
    const ok = await checkLink();
    if (onPhone()) setLinkState(ok ? 'synced' : 'standalone');
    // Shared chat: show where you left off (on the PC or the phone), and remember it.
    const past = await fetchHistory();
    setLog((l) => (l.length ? l : past.map((e) => ({ role: e.role, text: e.text, old: true, meta: e.from === 'phone' ? 'phone' : undefined }))));
    const fresh = Number(localStorage.getItem(FRESH_KEY) || 0); // "new conversation"
    if (!historyRef.current.length)
      historyRef.current = past.filter((e) => e.ts > fresh).slice(-10).map((e) => ({ role: e.role === 'stark' ? 'assistant' : 'user', content: e.text }));
  }, []);
  useEffect(() => {
    let dead = false;
    void hydrateVault().then(() => {
      if (dead) return;
      const hydrated = loadLink();
      setPhoneLink(hydrated);
      setSetup((s) => (s === 'start' && (hydrated.address || cloudNames(hydrated).length) ? null : s));
      void relink();
    });
    if (!onPhone())
      return () => {
        dead = true;
      };
    const id = setInterval(() => void checkLink().then((ok) => setLinkState(ok ? 'synced' : 'standalone')), 15000);
    return () => {
      dead = true;
      clearInterval(id);
    };
  }, [relink]);
  const [draft, setDraft] = useState('');
  // Tool menu in the chat bar: opened by its button, or by typing "/" followed by a filter.
  const [tools, setTools] = useState<{ name: string; description: string; group: string; on: boolean }[]>([]);
  const [toolMenu, setToolMenu] = useState(false);
  const toolsOpen = toolMenu || draft.startsWith('/');
  const toolFilter = draft.startsWith('/') ? draft.slice(1).trim().toLowerCase() : '';
  const shownTools = tools.filter((t) => `${t.name} ${t.description}`.toLowerCase().includes(toolFilter));
  const loadTools = useCallback(() => {
    fetch(hub() + '/v1/stark/tools', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : []))
      .then((all: { name: string; description: string; group: string; on: boolean }[]) =>
        setTools(all.map((t) => ({ ...t, group: t.group.replace(/_tools$|_control$/, '').replace(/_/g, ' ') }))),
      )
      .catch(() => setTools([]));
  }, []);
  useEffect(() => {
    if (toolsOpen) loadTools();
  }, [toolsOpen, loadTools]);
  // The box shows what the server has: a refused or failed switch is read back.
  const switchTool = (name: string, on: boolean) => {
    setTools((all) => all.map((t) => (t.name === name ? { ...t, on } : t)));
    fetch(hub() + '/v1/stark/tools', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name, on }),
    })
      .then((r) => {
        if (!r.ok) loadTools();
      })
      .catch(loadTools);
  };
  const pickTool = (name: string) => {
    setDraft(`${name.replace(/_/g, ' ')}: `);
    setToolMenu(false);
    document.getElementById('stk-input')?.focus();
  };
  // Owner lock: when on, only this window can change or restart Stark.
  const [locked, setLocked] = useState(() => !!localStorage.getItem('stark.owner'));
  // Kept on the PC, so it also applies to the desktop voice and Telegram. null: no PC to ask.
  const [adhd, setAdhd] = useState<boolean | null>(null);
  useEffect(() => {
    if (!showSettings) return;
    fetch(hub() + '/v1/stark/accessibility', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setAdhd(d ? !!d.adhd : null))
      .catch(() => setAdhd(null));
  }, [showSettings]);
  const toggleAdhd = (on: boolean) => {
    setAdhd(on);
    fetch(hub() + '/v1/stark/accessibility', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ adhd: on }),
    })
      .then((r) => r.ok || setAdhd(!on))
      .catch(() => setAdhd(!on));
  };
  const toggleOwner = useCallback((on: boolean) => {
    if (on) {
      void fetch(hub() + '/v1/stark/owner', { method: 'POST', headers: authHeaders() })
        .then((r) => r.json())
        .then((d) => {
          if (d.key) localStorage.setItem('stark.owner', d.key);
          setLocked(true);
        })
        .catch(() => undefined);
    } else {
      void fetch(hub() + '/v1/stark/owner', { method: 'DELETE', headers: authHeaders() })
        .then((r) => {
          if (!r.ok) return; // only the owner's window can unlock him
          localStorage.removeItem('stark.owner');
          setLocked(false);
        })
        .catch(() => undefined);
    }
  }, []);
  type Finding = { severity: string; title: string; target: string; detail: string };
  type Bounty = { active: string | null; recent?: boolean; in_scope?: string[]; counts?: Record<string, number>; findings?: Finding[] };
  const [bounty, setBounty] = useState<Bounty>({ active: null });

  // Active bug-bounty session + findings, refreshed often (they grow during recon).
  useEffect(() => {
    const load = () =>
      fetch(hub() + '/v1/stark/bugbounty', { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d && setBounty(d))
        .catch(() => undefined);
    load();
    const id = setInterval(load, 15000);
    return () => clearInterval(id);
  }, []);

  // Live machine + brain stats for the System card; CPU history drives its sparkline.
  type Stats = {
    cpu: number; ram_used: number; ram_total: number; model: string; reply_ms: number; uptime_s: number;
    gpu?: { name: string; util: number; vram_used: number; vram_total: number };
    test?: { state: string; done: number; total: number; section: string; at: number; end?: number; took?: number;
      checks?: { name: string; ok: boolean; section: string }[] } | null;
    activity?: string;
    actions?: { ts: number; tool: string; args: string; result: string }[];
    health?: { score: number; at: number; items: { name: string; score: number; detail: string }[] } | null;
  };
  // Which brain answers (local, cloud or hybrid) and that each dependency is up. Who answers
  // depends on the first part — "local" is this PC, though a vision question still posts its
  // frame to the cloud when a vision key is set — so the mode is worth a permanent chip
  // rather than a log line; the rest is what turns "Stark isn't working" into the one thing
  // that has to be started, pulled or re-keyed.
  type BrainMode = { mode: 'local' | 'cloud' | 'hybrid' | 'none'; provider: string | null; local_model: string | null };
  type Health = BrainMode & {
    ok: boolean;
    omniroute: { status: string; models: number; text: string };
    ollama: { status: string; models: number; text: string };
    mic: { status: string; detail?: string };
  };
  const [brain, setBrain] = useState<Health | null>(null);
  useEffect(() => {
    const load = () =>
      fetch(hub() + '/v1/stark/health', { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: Health | null) => d && setBrain(d))
        .catch(() => undefined);
    load();
    const id = setInterval(load, 15000);
    return () => clearInterval(id);
  }, []);
  const [stats, setStats] = useState<Stats | null>(null);
  const [cpuHist, setCpuHist] = useState<number[]>([]);
  // A gateway error means the server is gone, so the next poll waits longer and the HUD
  // says so once. Self-rescheduling instead of setInterval, because the interval itself is
  // what has to grow: hammering a dead port every 2.5 s is what made the console unreadable.
  const [dead, setDead] = useState<Refusal | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    let run: Refusal | null = null;
    const load = async () => {
      let status = 0;
      try {
        const r = await fetch(hub() + '/v1/stark/stats', { headers: authHeaders() });
        status = r.status;
        const d: Stats | null = r.ok ? await r.json() : null;
        if (alive && d) {
          setStats(d);
          setCpuHist((h) => [...h, d.cpu].slice(-40));
        }
      } catch {
        status = 0; // no socket at all: the built HUD shares the server's origin
      }
      if (!alive) return;
      run = afterReply(run, status);
      setDead(run);
      timer = window.setTimeout(load, 2500 + backoff(run));
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  const [now, setNow] = useState(() => new Date());
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<Phase>('idle');
  const levelRef = useRef(0);
  // What the orb reacts to beyond the phase: effort and tools from the brain's
  // status frames, and one-off beats (performance.now() times).
  const orbRef = useRef({ effort: 'easy' as Effort, tools: 0, wakeAt: -Infinity, doneAt: -Infinity, errorAt: -Infinity });
  const orbBeat = useCallback((beat: 'wakeAt' | 'doneAt' | 'errorAt') => {
    orbRef.current[beat] = performance.now();
  }, []);

  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const phoneEarsRef = useRef(false); // Android: mic on (the phone's own recognizer)
  const resumeRef = useRef<() => void>(() => {});
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const pcmRef = useRef<Ring | null>(null); // the last seconds of mic audio
  const outAnalyserRef = useRef<AnalyserNode | null>(null);
  const pcEarsRef = useRef(false); // this PC's big hearing model is there to correct the browser's
  const earsOnRef = useRef(false); // the local ears are waiting for a sentence
  const draftRef = useRef<Draft | null>(null); // the sentence so far, written down during the pause
  const draftsRef = useRef(oneAtATime()); // a dropped draft still runs to its end on the server
  const vadRef = useRef({ floor: 0.01, aboveSince: 0, belowSince: 0, speech: false, speechStart: 0, speechFrom: 0 });

  const abortRef = useRef<AbortController | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const historyRef = useRef<Array<{ role: string; content: string }>>([]);
  const replyRef = useRef(''); // the reply so far, kept if a new question cuts it off
  const runIdRef = useRef(0);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recogRef = useRef<any>(null);
  const heardRef = useRef<(said: string) => void>(() => {});
  const awakeRef = useRef(0); // follow-ups skip the wake word until this time
  const spokenRef = useRef(''); // reply currently being spoken (echo filter)
  const spokeAtRef = useRef(0); // when Stark last finished speaking
  const saidRef = useRef<{ at: number; text: string }[]>([]); // everything said in the last 20 s
  /** Stark just finished (or was cut off): remember the words, like the desktop app does. */
  const markSpoke = () => {
    spokeAtRef.current = Date.now();
    saidRef.current = [...saidRef.current.filter((x) => Date.now() - x.at < 20000), { at: Date.now(), text: spokenRef.current }];
  };
  const netErrRef = useRef(0); // consecutive "network" errors from the recognizer
  const bargeRef = useRef<() => void>(() => {}); // stop speaking + listen (set below)
  const [awakeUntil, setAwakeUntil] = useState(0);
  const [heardLive, setHeardLive] = useState('');

  const update = (patch: Partial<Settings>) =>
    setSettings((s) => {
      const next = { ...s, ...patch };
      try {
        localStorage.setItem('stark.settings', JSON.stringify(next));
      } catch {
        /* private mode: settings just don't persist */
      }
      return next;
    });

  // Stark's look (orb or humanoid) is saved on the server, so a voice command, this panel and the
  // Settings page agree. It is kept apart from the orb settings: switching must not restart the mic loop.
  const [look, setLookState] = useState<Look>(onPhone() ? settings.look : 'orb');
  // Phone: the humanoid takes a while to load, so the orb stays until it can be seen, and it stays
  // loaded behind the orb after that. The camera view has no look of its own.
  const [headReady, setHeadReady] = useState(false);
  const [orbRun, setOrbRun] = useState(0); // counts new starts after the graphics were lost
  const headKept = useRef(false);
  headKept.current = look === 'humanoid' || (onPhone() && headKept.current);
  const shown = onPhone() ? shownLook(look, headReady, vision) : look;
  const lookRef = useRef<Look>('orb');
  lookRef.current = shown;
  const setLook = (v: Look) => {
    setLookState(v);
    if (onPhone()) return; // the phone's look is its own
    fetch(`${hub()}/v1/stark/sentinel?on=${v === 'humanoid'}`, { method: 'POST', headers: authHeaders() }).catch(() => undefined);
  };

  // The humanoid follows this window's voice, or the desktop app's wake-word voice when this window is idle.
  // It runs from the other local host name, so the browser gives it its own process: its heavy start-up
  // and rendering never stall this window.
  const humanoidRef = useRef<HTMLIFrameElement>(null);
  // Phone: same origin is fine (the sandbox already gives the frame an opaque origin).
  const humanoidOrigin = onPhone() ? '' : `${location.protocol}//${location.hostname === 'localhost' ? '127.0.0.1' : 'localhost'}:${location.port}`;
  useEffect(() => {
    const seen = (e: MessageEvent) => {
      if (typeof e.data?.ready === 'boolean' && e.source && e.source === humanoidRef.current?.contentWindow) setHeadReady(e.data.ready);
    };
    window.addEventListener('message', seen);
    return () => window.removeEventListener('message', seen);
  }, []);
  useEffect(() => {
    if (look !== 'humanoid') return;
    const DESKTOP: Record<string, string> = { hearing: 'listening', follow: 'listening', thinking: 'thinking', speaking: 'speaking' };
    let desktop = 'idle';
    let sent = '';
    const push = (force = false) => {
      const p = phaseRef.current;
      const state = p !== 'idle' ? p : desktop;
      if (state !== sent || force) {
        sent = state;
        humanoidRef.current?.contentWindow?.postMessage({ state }, '*'); // sandboxed: no origin to name; it only carries a state
      }
    };
    const fast = setInterval(push, 150);
    const slow = setInterval(() => {
      fetch(hub() + '/v1/stark/presence', { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { desktop = DESKTOP[d?.state] ?? 'idle'; push(true); })
        .catch(() => undefined);
    }, 700);
    return () => { clearInterval(fast); clearInterval(slow); };
  }, [look, humanoidOrigin]);
  // Which side panels are folded away, remembered between visits.
  const [folded, setFolded] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('stark.folded') || '{"sys":true}'); } catch { return {}; }
  });
  const fold = (k: string) => setFolded((f) => {
    const next = { ...f, [k]: !f[k] };
    try { localStorage.setItem('stark.folded', JSON.stringify(next)); } catch { /* not saved */ }
    return next;
  });

  const go = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);

  const say = useCallback((line: Line) => setLog((l) => [...l.slice(-60), line]), []);

  // ---------------------------------------------------------------- recording
  /** The local ears (Whisper): the loop below watches the mic level for a sentence. */
  const startEars = useCallback(() => {
    if (!streamRef.current) return;
    earsOnRef.current = true;
    draftRef.current = null;
    Object.assign(vadRef.current, { speech: false, aboveSince: 0, belowSince: 0 });
  }, []);

  /** Both kinds of ears off. */
  const stopEars = useCallback(() => {
    recogRef.current?.abort();
    recogRef.current = null;
    earsOnRef.current = false;
    draftRef.current = null;
  }, []);

  /** Write down what was said since the sentence began, and check whose voice it is. */
  const transcribe = useCallback((): Draft | null => {
    const ring = pcmRef.current;
    if (!ring) return null;
    const { speechFrom } = vadRef.current;
    const clip = ringSlice(ring, speechFrom);
    const lang = sttLanguage(settingsRef.current.lang, onlyEnglish());
    const draft: Draft = {
      finished: false,
      // Only the owner's voice gets answered here too (a no-op until a voice is learned).
      heard: Promise.all([
        draftsRef.current.run(() => transcribeAudio(toWav16k(clip, ring.rate), 'utterance.wav', lang)),
        isOwnerVoice(ring, speechFrom, ring.pos),
      ]).then(([{ text }, owner]) => {
        draft.finished = soundsFinished(text || '');
        return { said: (text || '').trim(), owner };
      }),
    };
    draft.heard.catch(() => undefined); // reported by finishUtterance, if it is used at all
    return draft;
  }, []);

  /**
   * True when *heard* is most likely Stark's own voice coming back through
   * the mic: it overlaps the reply being spoken (or just spoken).
   * ponytail: word-overlap heuristic; headphones avoid echo entirely.
   */
  const isEcho = useCallback((heard: string): boolean => {
    const recent = phaseRef.current === 'speaking' || phaseRef.current === 'thinking' || Date.now() - spokeAtRef.current < 1500;
    if (!recent) {
      // Later on, only a clear repeat of what Stark said in the last 20 s is echo.
      return isPastEcho(heard, saidRef.current.filter((x) => Date.now() - x.at < 20000).map((x) => x.text));
    }
    // After Stark stops, a short answer like "send"/"cancel" is the user,
    // even though the draft read-back contains those words.
    if (phaseRef.current === 'listening' && /^\s*(send|yes|yeah|ok|cancel|no|nope|haan|nahi|stop)\b/i.test(heard)) return false;
    const reply: string[] = spokenRef.current.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    const all: string[] = heard.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    // Ignore little words ("the", "to", "it") that match any reply.
    const words = all.filter((w) => w.length > 3);
    if (!words.length) return all.length > 0 && all.every((w) => reply.includes(w));
    if (!reply.length) return false;
    // Loose match: recognizers mishear our own voice ("Draft saved" -> "Draft
    // safe"), so a word counts if a reply word shares its first 4 letters.
    const inReply = (w: string) => reply.some((r) => r === w || (w.length >= 4 && r.startsWith(w.slice(0, 4))));
    return words.filter(inReply).length / words.length >= 0.5;
  }, []);

  /**
   * Cut Stark's own words out of what was heard, keeping the user's. isEcho
   * judges the whole utterance, so when you talk over the tail of a reply the
   * mix ("…I said bug bounty. Could you please repeat the request…") slips
   * through. Any run of 3+ words that also runs in the reply is echo.
   */
  const stripEcho = useCallback((heard: string): string => {
    const recent = phaseRef.current === 'speaking' || phaseRef.current === 'thinking' || Date.now() - spokeAtRef.current < 4000;
    if (!recent) return heard;
    const norm = (w: string) => w.toLowerCase().replace(/[^a-z0-9']/g, '');
    const reply = (spokenRef.current.match(/\S+/g) ?? []).map(norm).filter(Boolean);
    const toks = heard.match(/\S+/g) ?? [];
    const words = toks.map(norm);
    const same = (a: string, b: string) => a === b || (a.length >= 4 && b.startsWith(a.slice(0, 4)));
    const cut = new Array(toks.length).fill(false);
    for (let i = 0; i < toks.length; i++) {
      for (let j = 0; j < reply.length; j++) {
        let k = 0;
        while (i + k < toks.length && j + k < reply.length && same(words[i + k], reply[j + k])) k++;
        if (k >= 3) for (let n = i; n < i + k; n++) cut[n] = true;
      }
    }
    return toks.filter((_, n) => !cut[n]).join(' ');
  }, []);

  /**
   * Always-on browser speech recognition (Edge: Azure, Chrome: Google): one
   * continuous session for as long as the mic is on, also while Stark talks.
   * Words accumulate until you pause for `pauseMs`, so a short breath mid-
   * sentence doesn't cut you off. Returns false when unsupported (→ Whisper).
   */
  // A new language needs a new session; ending this one starts the next (see onend).
  useEffect(() => void recogRef.current?.stop(), [settings.lang]);
  const startRecognition = useCallback((): boolean => {
    if (recogRef.current) return true; // already listening
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) return false;
    const r = new SR();
    r.lang = settingsRef.current.lang;
    r.interimResults = true;
    r.continuous = true;
    r.maxAlternatives = 4; // see bestGuess
    let final = '';
    let interim = '';
    let failed = false;
    let retryMs = 0;
    let timer: number | undefined;
    let uttFrom = -1; // where this sentence starts in the mic ring buffer
    let lastEnd = 0; // where the one before it ended
    let lastAt = 0; // when the last words came
    let early: number | undefined;
    const newest = newestOnly('');
    let again: Promise<string> | null = null; // the same words, heard by this PC
    const hearAgain = (ring: Ring, from: number): Promise<string> => {
      const lang = settingsRef.current.lang.split('-')[0];
      const wav = toWav16k(ringSlice(ring, from), ring.rate);
      // The backup brain may have the graphics card now: the small model hears worse than the browser.
      const heard = newest(() =>
        fetch(hub() + '/v1/speech/health', { headers: authHeaders() })
          .then((r) => r.json())
          .then((h) => (h.gpu ? transcribeAudio(wav, 'utterance.wav', lang).then((t) => t.text || '') : '')),
      );
      return Promise.race([heard, new Promise<string>((r) => setTimeout(() => r(''), 3000))]).catch(() => '');
    };
    const commit = () => {
      timer = undefined;
      window.clearTimeout(early);
      let pc = again;
      again = null;
      const said = stripEcho(`${final} ${interim}`.replace(/\s+/g, ' ').trim());
      final = '';
      interim = '';
      setHeardLive('');
      const ring = pcmRef.current;
      const from = uttFrom;
      uttFrom = -1;
      if (ring) lastEnd = ring.pos;
      if (!said || isEcho(said)) return;
      // Short phrases ("yes", "send", "Stark") are checked too; only stop words
      // skip the check (stopping is harmless). Clips the server can't judge
      // (voice_id.MIN_SECONDS) pass there, except while a yes is pending.
      if (STOP_WORDS.test(said)) return heardRef.current(said);
      // Only the owner's voice gets answered (a no-op until a voice is learned).
      // No mic audio for this sentence still asks the server (#81).
      const check =
        ring && from >= 0
          ? isOwnerVoice(ring, from, ring.pos - ring.rate * Math.max(0, (Date.now() - lastAt) / 1000 - 0.3))
          : checkNoAudio();
      if (!pc && pcEarsRef.current && ring && from >= 0) pc = hearAgain(ring, from);
      void Promise.all([check, pc ?? '']).then(([v, text]) => {
        const best = betterHeard(said, stripEcho(text));
        if (v.owner) heardRef.current(best);
        else setLog((l) => [...l, { role: 'system', text: ignoredNote(best, v) }]);
      });
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r.onresult = (e: any) => {
      const ring = pcmRef.current;
      // Results can arrive seconds after the words: find where you began, but don't reach
      // back into the sentence before or into Stark's own voice.
      if (uttFrom < 0 && ring) {
        const since = phaseRef.current === 'speaking' ? 1 : Math.max(1, (Date.now() - spokeAtRef.current) / 1000);
        uttFrom = speechStart(ring, Math.max(lastEnd, ring.pos - ring.rate * since));
      }
      interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) final += ` ${bestGuess(Array.from(e.results[i]))}`;
        else interim += e.results[i][0].transcript;
      }
      const live = `${final} ${interim}`.replace(/\s+/g, ' ').trim();
      if (isEcho(live)) {
        final = '';
        interim = '';
        uttFrom = -1;
        return;
      }
      netErrRef.current = 0;
      setHeardLive(live);
      // Barge-in: stop words cut it off while thinking or speaking; talking
      // over it only counts while it is actually speaking. During "thinking"
      // a late result of the user's own question must not abort the reply.
      const p = phaseRef.current;
      if (shouldBargeIn(p, live, spokenRef.current, settingsRef.current.bargeIn)) bargeRef.current();
      window.clearTimeout(timer);
      window.clearTimeout(early);
      again = null;
      lastAt = Date.now();
      timer = window.setTimeout(commit, settingsRef.current.pauseMs);
      // Hear it again during the pause: a sentence that reads as finished is answered then.
      if (pcEarsRef.current && ring && uttFrom >= 0 && /^(en|hi)/.test(settingsRef.current.lang)) {
        early = window.setTimeout(() => {
          const mine = hearAgain(ring, uttFrom);
          again = mine;
          void mine.then((text) => {
            if (again !== mine || !soundsFinished(text)) return;
            window.clearTimeout(timer);
            timer = window.setTimeout(commit, Math.max(0, finishedPauseMs(settingsRef.current.pauseMs) - (Date.now() - lastAt)));
          });
        }, DRAFT_MS);
      }
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r.onerror = (e: any) => {
      console.warn('[stark] speech recognition error:', e.error, e.message);
      if (!['no-speech', 'aborted'].includes(e.error)) {
        setLog((l) => [...l, { role: 'system', text: `Speech recognition: ${e.error}${e.message ? ` (${e.message})` : ''}` }]);
      }
      if (e.error === 'network' && ++netErrRef.current < 3) {
        retryMs = 1000; // internet blip: retry the browser recognizer first
        return;
      }
      if (['not-allowed', 'service-not-allowed', 'network', 'language-not-supported'].includes(e.error)) {
        failed = true;
        setLog((l) => [...l, { role: 'system', text: `Browser speech recognition unavailable (${e.error}); using local Whisper.` }]);
        setSettings((s) => ({ ...s, ears: 'whisper' }));
        settingsRef.current = { ...settingsRef.current, ears: 'whisper' };
      }
    };
    r.onend = () => {
      if (recogRef.current === r) recogRef.current = null;
      if (!streamRef.current) {
        window.clearTimeout(timer);
        window.clearTimeout(early);
        again = null;
        setHeardLive('');
        return;
      }
      if (failed) {
        if (phaseRef.current === 'listening') startEars();
        return;
      }
      // Browsers end even "continuous" sessions now and then: restart right
      // away. Words already heard stay pending; the pause timer still fires.
      window.setTimeout(() => startRecognitionRef.current(), retryMs);
      retryMs = 0;
    };
    r.onstart = () => console.info('[stark] speech recognition listening', r.lang);
    try {
      r.start();
    } catch (e) {
      console.warn('[stark] speech recognition failed to start:', e);
      return false;
    }
    recogRef.current = r;
    return true;
  }, [isEcho, stripEcho, startEars]);
  const startRecognitionRef = useRef(startRecognition);
  startRecognitionRef.current = startRecognition;

  /** Back to listening if the mic is live, else standby. */
  const resume = useCallback(() => {
    if (onPhone()) {
      // Android: the phone's recognizer, one sentence at a time, while the mic is on.
      if (!phoneEarsRef.current) return go('idle');
      go('listening');
      void listenOnce(settingsRef.current.lang).then(
        (said) => {
          if (!phoneEarsRef.current || phaseRef.current !== 'listening') return;
          if (!said) return resumeRef.current();
          // The phone's recognizer gives no audio to check: refused while a yes is pending (#81).
          void checkNoAudio().then((v) => {
            if (v.owner) return heardRef.current(said);
            setLog((l) => [...l, { role: 'system', text: ignoredNote(said, v) }]);
            resumeRef.current();
          });
        },
        (e) => {
          phoneEarsRef.current = false;
          go('idle');
          setLog((l) => [...l, { role: 'system', text: `Microphone: ${(e as Error)?.message ?? e}` }]);
        },
      );
      return;
    }
    if (!streamRef.current) return go('idle');
    go('listening');
    if (settingsRef.current.ears === 'whisper' || !startRecognition()) startEars();
  }, [go, startRecognition, startEars]);
  resumeRef.current = resume;

  // ----------------------------------------------------------------- speaking
  const playKokoro = useCallback(async (blob: Blob, runId: number) => {
    const ctx = ctxRef.current ?? new AudioContext();
    ctxRef.current = ctx;
    if (!outAnalyserRef.current) {
      const out = ctx.createAnalyser();
      out.fftSize = 1024;
      out.connect(ctx.destination);
      outAnalyserRef.current = out;
    }
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (runId !== runIdRef.current) return;
    await new Promise<void>((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(outAnalyserRef.current!);
      src.onended = () => resolve();
      sourceRef.current = src;
      src.start();
    });
    sourceRef.current = null;
  }, []);

  const playBrowser = useCallback(
    (text: string, runId: number) =>
      new Promise<void>((resolve) => {
        if (runId !== runIdRef.current) return resolve();
        const s = settingsRef.current;
        // Hindi needs a Hindi voice: an English one mangles it
        const other = isHindi(text) ? 'hi-IN' : /[\u0a80-\u0aff]/.test(text) ? 'gu-IN' : '';
        // Android's WebView has no speechSynthesis: the phone's own voice instead.
        if (onPhone()) return void speakNative(text, other || s.lang, isMaleVoice(s.kokoroVoice), s.rate).catch(() => undefined).then(resolve);
        const u = new SpeechSynthesisUtterance(text);
        const v = other ? speechSynthesis.getVoices().find((x) => x.lang === other) : pickBrowserVoice(s.browserVoice);
        if (v) u.voice = v;
        if (other) u.lang = other;
        u.rate = s.rate;
        u.onend = u.onerror = () => resolve();
        speechSynthesis.speak(u);
      }),
    [],
  );

  const interrupt = useCallback(() => {
    runIdRef.current++;
    orbRef.current.tools = 0;
    orbRef.current.effort = 'easy';
    markSpoke(); // keep filtering echo of the cut-off reply
    abortRef.current?.abort();
    abortRef.current = null;
    // Drop the empty "thinking" reply line if it never got any text (e.g. stopped
    // while thinking): otherwise its "···" placeholder stays in the transcript.
    setLog((l) =>
      l.length && l[l.length - 1].role === 'stark' && !l[l.length - 1].text ? l.slice(0, -1) : l,
    );
    if (onPhone()) stopNative();
    else speechSynthesis.cancel();
    try {
      sourceRef.current?.stop();
    } catch {
      /* already stopped */
    }
    sourceRef.current = null;
  }, []);

  // ------------------------------------------------------------- conversation
  const respond = useCallback(
    async (heard: string, spoken = false) => {
      const text = plainAnswer(heard);
      const lang = askedLanguage(text);
      if (lang) update({ lang });
      const runId = ++runIdRef.current;
      const abort = new AbortController();
      abortRef.current = abort;
      const s = settingsRef.current;
      orbRef.current.effort = 'easy';
      orbRef.current.tools = 0;
      // A new question retires the last error: whatever it was about is over, and a
      // panel that outlives its failure reads as a current one (the X still works).
      setErrorReport(null);
      go('thinking');
      say({ role: 'user', text });
      if (LEARN_VOICE.test(text)) setTour(VOICE);

      const view = onPhone() ? cameraCommand(text, camRef.current) : null;
      if (view) {
        setVision(view !== 'off');
        if (view !== 'on' && view !== 'off') setCam(view);
        abortRef.current = null;
        return resume();
      }
      if (onPhone() && /^\W*(start |open |turn on )?pilot( mode)?( on)?\W*$/i.test(text)) {
        if (!flyingRef.current) tapPilot();
        abortRef.current = null;
        return go('idle');
      }
      // A task you taught comes first: its name may read like a command ("open YouTube and…").
      const known = onPhone() ? await lessons() : [];
      const task = onPhone() ? parseTask(text, known.map((l) => l.name)) : null;
      if (task && (task.do === 'learn' || task.do === 'replay')) {
        const state = await pilotState();
        if (state !== 'ready') {
          setPilotCard(state);
          abortRef.current = null;
          return go('idle');
        }
      }
      const newLook = onPhone() && !task ? lookCommand(text) : null;
      if (newLook) setLook(newLook);
      const routine = onPhone() && !task && !newLook ? await routineCommand(text, () => runId === runIdRef.current) : null;
      const command = onPhone() && !task && !newLook && !routine ? parseCommand(text, isSynced()) : null;
      const did =
        (task && (await runTask(task, known, abort.signal))) ||
        (newLook && LOOK_SAID[newLook]) ||
        routine ||
        (onPhone() && !isSynced() && memoryCommand(text)) ||
        (command && (await runCommand(command)));
      if (runId !== runIdRef.current) return;
      if (did) {
        say({ role: 'stark', text: did });
        go('speaking');
        await playBrowser(did, runId);
        if (runId !== runIdRef.current) return;
        abortRef.current = null;
        return resume();
      }
      if (onPhone() && flyingRef.current) {
        const said = await fly(text, loadLink(), abort.signal);
        if (runId !== runIdRef.current) return;
        say({ role: 'stark', text: said });
        go('speaking');
        await playBrowser(said, runId);
        if (runId !== runIdRef.current) return;
        abortRef.current = null;
        return resume();
      }
      if (NEW_CHAT.test(text)) {
        historyRef.current = [];
        replyRef.current = '';
        localStorage.setItem(FRESH_KEY, String(Date.now() / 1000));
        say({ role: 'stark', text: 'Fresh start.' });
        abortRef.current = null;
        return resume();
      }
      // The last reply was cut off by this question: keep what it said, so the model
      // knows that turn happened (otherwise it redoes old requests).
      const h = historyRef.current;
      if (h.length && h[h.length - 1].role === 'user')
        h.push({ role: 'assistant', content: `${replyRef.current.trimEnd()}…` });
      replyRef.current = '';
      historyRef.current.push({ role: 'user', content: text });
      // A worked example pins the persona harder than the system prompt alone:
      // Nemotron otherwise falls back to "I'm a model trained by NVIDIA".
      const persona = [
        { role: 'user', content: 'Who are you, and are you Nemotron or made by NVIDIA?' },
        { role: 'assistant', content: `I am Stark, ${s.callMe || 'bro'}, an Artificial Intelligence created by Badal.` },
      ];
      // Away from the PC the phone looks things up itself; linked, the PC's brain does.
      const looked = onPhone() && !isSynced() ? (visionRef.current ? '' : HANDS_NOTE) + memoryNote() + (await facts(text, abort.signal)) : '';
      if (runId !== runIdRef.current) return;
      const language = replyIn(text, s.lang);
      const messages = [{ role: 'system', content: systemPrompt(s) + looked + language }, ...persona, ...historyRef.current.slice(-HISTORY_LIMIT)];

      // Sentences are voiced as soon as they complete, in order, so speech
      // starts long before the whole reply has been generated.
      let playing: Promise<void> = Promise.resolve();
      // Phone away from the PC: no PC voice, so Android's own (playBrowser -> native).
      const engine = isSynced() ? s.engine : 'browser';
      const speak = (sentence: string) => {
        const clean = cleanForSpeech(sentence, s.creator);
        if (!/[a-z0-9\u0900-\u097f]/i.test(clean)) return; // Hindi-only sentences are speech too
        const audio =
          engine === 'kokoro'
            ? synthesizeSpeech(clean, { voiceId: s.kokoroVoice, speed: s.rate, signal: abort.signal }).catch(() => null)
            : engine === 'stark'
              ? starkSpeech(clean, abort.signal).catch(() => null)
              : null;
        playing = playing.then(async () => {
          if (runId !== runIdRef.current) return;
          const blob = await audio;
          if (runId !== runIdRef.current) return;
          if (phaseRef.current !== 'speaking') go('speaking');
          if (engine !== 'browser' && blob) await playKokoro(blob, runId);
          else await playBrowser(clean, runId);
        });
      };

      let image = (visionRef.current && visionFrame.grab()) || null; // what the camera sees now
      // A phone's camera takes a moment to start: wait for it rather than answer without looking.
      for (let i = 0; i < 50 && !image && onPhone() && visionRef.current; i++) {
        await new Promise((r) => setTimeout(r, 200));
        if (runId !== runIdRef.current) return;
        image = visionFrame.grab();
      }
      if (!image && onPhone() && visionRef.current) {
        // No permission, or another app holds the camera: say so, or the AI answers without a picture.
        const blind = 'My camera shows me nothing. Allow the camera for Stark in Android’s settings, or close it and open it again.';
        historyRef.current.pop(); // nobody answered this question
        say({ role: 'stark', text: blind });
        go('speaking');
        await playBrowser(blind, runId);
        if (runId !== runIdRef.current) return;
        abortRef.current = null;
        return resume();
      }
      const body = { model: s.model, messages, temperature: 0.6, max_tokens: s.replyStyle === 'short' ? 300 : 900 };
      const routes: Array<[string, object, HeadersInit]> = !isSynced()
        ? [] // the phone's own brains answer below
        : onPhone()
          ? [[`${hub()}/v1/chat/completions`, { ...body, model: LOCAL_MODEL }, authHeaders()]] // /omni is the PC's dev proxy only
          : s.model === LOCAL_MODEL
          ? [['/v1/chat/completions', body, authHeaders()]]
          : [
              // reasoning_effort none: Nemotron otherwise "thinks" silently first
              // (~1.7s vs 0.6s to first word); every combo model accepts it.
              ['/omni/v1/chat/completions', { ...body, model: import.meta.env.VITE_STARK_CLOUD_MODEL || 'stark-free', reasoning_effort: 'none' }, {}],
              // ponytail: local fallback only if the cloud fails before the first token.
              ['/v1/chat/completions', { ...body, model: LOCAL_MODEL }, authHeaders()],
            ];

      const alone = isSynced()
        ? []
        : phoneRoutes(loadLink(), pcKeys(), messages, image, (await gemmaState()).state === 'ready', { temperature: body.temperature, max_tokens: body.max_tokens });
      if (runId !== runIdRef.current) return;
      if (!isSynced() && !alone.length) {
        historyRef.current.pop();
        say({ role: 'system', text: 'I need a brain first: link your PC, add a free AI key, or use Gemma on this phone.' });
        setSetup('start');
        abortRef.current = null;
        return resume();
      }

      let full = '';
      let pending = '';
      say({ role: 'stark', text: '' });
      // Show and voice text as it arrives, one finished sentence at a time.
      let lull: number | undefined;
      const feed = (delta: string) => {
        window.clearTimeout(lull);
        full += delta;
        pending += delta;
        if (onPhone() && recitesHands(full)) full = pending = HANDS_SAID; // before askedLook: the note names both looks
        const to = onPhone() ? askedLook(full) : null; // the AI understood a wish for another look
        if (to) {
          setLook(to);
          full = pending = LOOK_SAID[to];
        }
        const shown = cleanForSpeech(onPhone() ? full.replace(/\[[^\]]*$/, '') : full, s.creator);
        spokenRef.current = shown;
        replyRef.current = cleanForSpeech(full);
        setLog((l) => [...l.slice(0, -1), { role: 'stark', text: shown }]);
        let m: RegExpMatchArray | null;
        while ((m = pending.match(/^([\s\S]*?[.!?…।])(\s+)/))) {
          speak(m[1]);
          pending = pending.slice(m[0].length);
        }
        const clause = pending.length === full.length ? firstClause(pending) : ''; // nothing said yet
        if (clause) {
          speak(clause);
          pending = pending.slice(clause.length);
        }
        // A finished sentence is said now: the AI can keep the line open for seconds after it.
        if (/[^\d\s][.!?…।]["”’)]*$/.test(pending)) {
          lull = window.setTimeout(() => {
            speak(pending);
            pending = '';
          }, 300);
        }
      };
      // The brain adds live data, Gmail, PC control, memory and reminders,
      // streamed so speech starts on the first sentence. If it fails before
      // answering, we fall back to plain streaming chat below.
      if (s.model !== LOCAL_MODEL && isSynced()) {
        try {
          const r = await fetch(hub() + '/v1/stark/reply/stream', {
            method: 'POST',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            // events: status frames (effort, tool use) for the orb, mixed into the text
            body: JSON.stringify({
              conversation_id: 'voice',
              spoken, // heard, not typed: answering a pending action needs a voice match
              messages,
              events: true,
              image: image || undefined,
            }),
            signal: abort.signal,
          });
          // Refused is an answer: nothing else may answer in its place.
          if (r.status === 403) {
            const { detail } = await r.json().catch(() => ({ detail: '' }));
            feed(/owner|lock/i.test(detail) ? detail : 'I can’t take orders from this page. Open me from my own window.');
          } else {
          if (!r.ok || !r.body) throw new Error(`brain ${r.status}`);
          const reader = r.body.getReader();
          const dec = new TextDecoder();
          let partial = '';
          const onEvent = (ev: OrbEvent) => {
            if (runId !== runIdRef.current) return;
            const o = orbRef.current;
            if (ev.type === 'effort') o.effort = ev.level;
            else if (ev.type === 'tool') {
              o.tools = Math.max(0, o.tools + (ev.phase === 'start' ? 1 : -1));
              // Stark is about to drive the PC: shrink the camera to a floating window.
              if (ev.phase === 'start' && visionRef.current && /^(browser_|desktop_|open_app|open_website)/.test(ev.name))
                visionMini.current?.();
            }
            else if (ev.type === 'error') {
              orbBeat('errorAt');
              const detail: BrainErrorDetail | undefined = ev.detail;
              setErrorReport({
                message: detail?.message || 'Sorry, something went wrong there.',
                cause: detail?.cause,
                steps: detail?.steps,
                provider: detail?.provider,
                model: detail?.model || s.model,
                backend: 'stark brain (/v1/stark/reply/stream)',
                error: detail?.error,
              });
              // The wiring goes in the report's Diagnostics section, so a maintainer
              // sees provider/model/URLs without asking for them. Late by a moment:
              // it fills the panel that is already on screen.
              void fetchStarkDiagnostics().then((diagnostics) => {
                if (!diagnostics || runId !== runIdRef.current) return;
                setErrorReport((prev) => (prev ? { ...prev, diagnostics } : prev));
              });
            }
          };
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const { text: chunk, events, rest } = splitStatusFrames(partial + dec.decode(value, { stream: true }));
            partial = rest;
            events.forEach(onEvent);
            if (chunk) feed(chunk);
          }
          }
        } catch {
          if (runId !== runIdRef.current) return;
        } finally {
          orbRef.current.tools = 0;
          pollRef.current?.(); // "vision mode" and similar commands show at once
        }
      }
      for (const [url, req, headers] of full ? [] : routes) {
        try {
          for await (const { delta } of streamTokens(url, req, abort.signal, headers)) feed(delta);
          break;
        } catch (e) {
          if (runId !== runIdRef.current) return;
          if (full) break; // never splice a reply from two models
          // Insert the notice above the (still empty) reply line that deltas fill.
          const note: Line = { role: 'system', text: `Cloud unavailable, using local model (${(e as Error).message}).` };
          setLog((l) => [...l.slice(0, -1), note, l[l.length - 1]]);
        }
      }
      // Phone without the PC: each of its brains in turn, until one answers.
      const reasons: string[] = [];
      for (const route of alone) {
        setLocal(route.name === 'Gemma');
        try {
          // Gemma gets the short rules and no worked example: every word costs it time.
          const asked = route.name === 'Gemma' ? [{ role: 'system', content: systemPrompt(s, true) + looked + language }, ...historyRef.current.slice(-HISTORY_LIMIT)] : messages;
          for await (const delta of answer(route, asked, image, abort.signal)) {
            if (runId !== runIdRef.current) return;
            feed(delta);
          }
          if (full) break;
          reasons.push(`${route.name} had no answer.`);
        } catch (e) {
          if (runId !== runIdRef.current) return;
          if (full) break; // never splice a reply from two models
          reasons.push(why(route.name, e));
        }
      }
      if (image && reasons.length && !loadLink().google) reasons.push('A free Google key helps with photos: Settings, AI and keys.');
      if (alone.length && !full)
        setLog((l) => [...l.slice(0, -1), { role: 'system', text: [...new Set(reasons)].join(' ') }, l[l.length - 1]]);
      if (!full && runId === runIdRef.current) {
        // An empty answer means the server heard Stark's own voice (from this or the
        // desktop app) and dropped it: take the misheard line back out, quietly.
        // (Real failures never come back empty: they say sorry or use the local model.)
        historyRef.current.pop();
        if (!isSynced()) setLog((l) => l.slice(0, -1)); // standalone: keep the note saying why
        else setLog((l) => [...l.slice(0, -2), { role: 'system', text: `Ignored “${text}” (my own voice).` }]);
      }
      window.clearTimeout(lull);
      speak(pending);
      await playing;

      if (runId !== runIdRef.current) return;
      if (full) orbBeat('doneAt');
      orbRef.current.effort = 'easy';
      // History goes back to the cloud, so store it without the creator's name.
      historyRef.current.push({ role: 'assistant', content: cleanForSpeech(full) });
      if (full) void logTurn(text, cleanForSpeech(full, s.creator)); // PC and phone share it
      awakeRef.current = Date.now() + FOLLOW_UP_MS;
      markSpoke();
      setAwakeUntil(awakeRef.current);
      abortRef.current = null;
      resume();
    },
    [go, orbBeat, playBrowser, playKokoro, resume, say],
  );

  /** Speak a server event (fired reminder, morning brief) without asking the model. */
  const announce = useCallback(
    async (text: string) => {
      const runId = ++runIdRef.current;
      const s = settingsRef.current;
      const shown = cleanForSpeech(text, s.creator);
      say({ role: 'stark', text: shown });
      spokenRef.current = shown;
      go('speaking');
      for (const part of shown.match(/[^.!?…।]+[.!?…।]*\s*/g) || [shown]) {
        if (runId !== runIdRef.current) return;
        if (s.engine !== 'browser') {
          const blob = await (s.engine === 'stark'
            ? starkSpeech(part)
            : synthesizeSpeech(part, { voiceId: s.kokoroVoice, speed: s.rate })).catch(() => null);
          if (blob) await playKokoro(blob, runId);
          else await playBrowser(part, runId);
        } else await playBrowser(part, runId);
      }
      markSpoke();
      if (runId === runIdRef.current) resume();
    },
    [go, playBrowser, playKokoro, resume, say],
  );

  // Reminders and the morning brief. While this page is listening it speaks
  // them and the background desktop app keeps its mic off (no double answers).
  useEffect(() => {
    const tick = () => {
      // While the setup records your voice the desktop app must not answer it either.
      const listening = streamRef.current || tourRef.current !== null ? 1 : 0;
      fetch(`${hub()}/v1/stark/events?client=hud&listening=${listening}`, { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!onPhone() && (d?.look === 'humanoid' || d?.look === 'orb')) setLookState(d.look);
          setPilot(d?.pilot_on ? d.pilot_status || 'ready' : '');
          // "learn my voice" said to the desktop app: open the voice setup here
          const at = d?.voice_setup_at ?? 0;
          if (voiceSetupSeen.current >= 0 && at > voiceSetupSeen.current) setTour(VOICE);
          voiceSetupSeen.current = at;
          // "vision mode" / "exit vision mode", said here or to the desktop app
          const va = d?.vision_at ?? 0;
          // (the PC never opens the phone's camera: the phone hears its own commands)
          if (!onPhone() && visionSeen.current >= 0 && va > visionSeen.current) setVision(!!d?.vision_on);
          visionSeen.current = va;
          for (const ev of d?.events ?? []) {
            if (phaseRef.current === 'idle' || phaseRef.current === 'listening') void announce(ev.text);
            else say({ role: 'system', text: ev.text });
          }
        })
        .catch(() => undefined);
    };
    pollRef.current = tick;
    tick(); // at once, so the saved look (orb or humanoid) shows on open
    const id = setInterval(tick, 4000);
    return () => clearInterval(id);
  }, [announce, say]);

  /** Shared by both ears: filter noise, apply the wake word, then answer. */
  const handleHeard = useCallback(
    async (raw: string) => {
      let said = raw.trim();
      console.info('[stark] heard:', JSON.stringify(said));
      // Always listening: speaking over Stark interrupts it (echo of its own
      // voice was already filtered out by the recognizer).
      if (phaseRef.current === 'thinking' || phaseRef.current === 'speaking') {
        if (!settingsRef.current.bargeIn) return;
        // Only you stop it: a stop word, or words that are mostly not its own.
        if (!STOP_WORDS.test(said) && !isBargeIn(said, spokenRef.current)) return;
        interrupt();
      }
      // "stop" / "wait" just silences Stark (already done above); no reply.
      if (STOP_WORDS.test(said)) return resume();
      const ignore = (why: string) => {
        if (said) setLog((l) => [...l, { role: 'system', text: `Ignored “${said}” (${why}).` }]);
        resume();
      };
      // Whisper hallucinates short filler on near-silence; ignore it.
      if (said.length < 2 || /^(thank you\.?|you\.?|bye\.?|\.+)$/i.test(said)) return ignore('sounded like noise');
      if (settingsRef.current.wakeWord) {
        // ponytail: fuzzy list of how speech-to-text tends to mishear "Stark".
        const WAKE = /\b(stark|starks|starck|starke|staark|(?<=\bhey )(?:start|star|spark|dark|stock))\b/i;
        // Only the first question needs the wake word; follow-ups within
        // FOLLOW_UP_MS of Stark finishing a reply are heard directly.
        const awake = Date.now() < awakeRef.current;
        if (!awake && !WAKE.test(said)) return ignore('no “Stark” wake word — turn it off in Settings to talk freely');
        if (!awake) orbBeat('wakeAt');
        said = said.replace(new RegExp(`^.*?${WAKE.source}[,.!?]?\\s*`, 'i'), '') || 'Yes?';
      }
      await respond(said, true);
    },
    [interrupt, orbBeat, respond, resume],
  );
  heardRef.current = (said) => void handleHeard(said);
  bargeRef.current = () => {
    interrupt();
    resume();
  };

  const finishUtterance = useCallback(async () => {
    go('thinking');
    const draft = draftRef.current ?? transcribe();
    stopEars();
    if (!draft) return resume();
    try {
      const { said, owner } = await draft.heard;
      if (phaseRef.current !== 'thinking') return; // stopped meanwhile
      if (said && !owner.owner && !STOP_WORDS.test(said)) {
        say({ role: 'system', text: ignoredNote(said, owner) });
        return resume();
      }
      go('listening'); // nothing to interrupt: this is the question itself
      await handleHeard(said);
    } catch (e) {
      orbBeat('errorAt');
      say({ role: 'system', text: `Didn't catch that: ${(e as Error).message}` });
      resume();
    }
  }, [go, handleHeard, orbBeat, resume, say, stopEars, transcribe]);

  // ---------------------------------------------------------------- session
  const startMic = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const ctx = ctxRef.current ?? new AudioContext();
      ctxRef.current = ctx;
      await ctx.resume().catch(() => undefined); // created suspended in some browsers
      const mic = ctx.createAnalyser();
      mic.fftSize = 1024;
      const src = ctx.createMediaStreamSource(stream);
      src.connect(mic);
      // Keep the last seconds of raw mic audio: the local ears cut the sentence out of
      // it, and the voice check gets exactly what the browser ears heard. ponytail: ScriptProcessor is deprecated but
      // needs no extra worklet file; AudioWorklet if browsers ever drop it.
      const tap = ctx.createScriptProcessor(4096, 1, 1);
      const mute = ctx.createGain();
      mute.gain.value = 0;
      const ring: Ring = {
        buf: new Float32Array(ctx.sampleRate * RING_S),
        pos: 0,
        rate: ctx.sampleRate,
        stop: () => (src.disconnect(), tap.disconnect()),
      };
      tap.onaudioprocess = (e) => {
        const x = e.inputBuffer.getChannelData(0);
        for (let i = 0; i < x.length; i++) ring.buf[(ring.pos + i) % ring.buf.length] = x[i];
        ring.pos += x.length;
      };
      src.connect(tap);
      tap.connect(mute);
      mute.connect(ctx.destination);
      pcmRef.current?.stop();
      pcmRef.current = ring;
      streamRef.current = stream;
      micAnalyserRef.current = mic;
      vadRef.current.floor = 0.01;
      // Say so now rather than on the next 4 s poll: until the server knows, the
      // desktop app's own mic may take this same sentence and answer it twice (#227).
      pollRef.current?.();
      void fetch(hub() + '/v1/stark/warm?ears=true', { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: '{}' }).catch(() => undefined);
      void fetch(hub() + '/v1/speech/health', { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((h) => { pcEarsRef.current = !!h?.gpu; })
        .catch(() => undefined);
      if (phaseRef.current === 'idle') resume();
    } catch (e) {
      orbBeat('errorAt');
      say({ role: 'system', text: `Microphone unavailable: ${(e as Error).message}` });
    }
  }, [orbBeat, resume, say]);

  const stopMic = useCallback(() => {
    stopEars();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    pcmRef.current?.stop();
    pcmRef.current = null;
    micAnalyserRef.current = null;
    if (phaseRef.current === 'listening') go('idle');
  }, [go, stopEars]);

  const shutdown = useCallback(() => {
    interrupt();
    stopMic();
    void ctxRef.current?.close();
    ctxRef.current = null;
    outAnalyserRef.current = null;
    go('idle');
  }, [go, interrupt, stopMic]);

  /** Core / Space: start listening, stop listening, or interrupt a reply. */
  const onCore = useCallback(() => {
    const p = phaseRef.current;
    if (p === 'thinking' || p === 'speaking') {
      interrupt();
      resume();
    } else if (onPhone()) {
      phoneEarsRef.current = !phoneEarsRef.current;
      if (!phoneEarsRef.current) stopNative();
      resume();
    } else if (streamRef.current) stopMic();
    else void startMic();
  }, [interrupt, resume, startMic, stopMic]);

  const ask = (t: string) => {
    interrupt();
    stopEars();
    void respond(t);
  };
  const sendTyped = (e: React.FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t || t.startsWith('/')) return; // "/" only filters the tool menu
    setDraft('');
    setToolMenu(false);
    ask(t);
  };
  const savePhoneLink = (l: PhoneLink) => {
    setPhoneLink(l);
    saveLink(l);
    void relink();
  };
  // Gemma takes a while to load: start that now if it is the one that will answer.
  useEffect(() => {
    if (link !== 'standalone' || setup) return;
    const warm = () => void warmGemma(loadLink());
    warm();
    window.addEventListener('offline', warm);
    return () => window.removeEventListener('offline', warm);
  }, [link, setup]);
  const quiet = phase === 'idle' && !flying && !(pilotCard || vision || sheet || showSettings || scan || setup);
  const [news, setNews] = useState<Notes | null>(null); // once after an update
  const updates = useUpdate(quiet && !news);
  useEffect(() => {
    if (updates.mine) setNews(unseenNotes(updates.mine));
  }, [updates.mine]);
  const showNews = !!news && quiet && !updates.open;
  const closeNews = () => (notesSeen(updates.mine), setNews(null));
  // The two sides stay out of the way until they are asked for.
  const [sides, setSides] = useState<{ log?: boolean; info?: boolean }>(() => {
    try { return JSON.parse(localStorage.getItem('stark.sides') || '{}'); } catch { return {}; }
  });
  const flip = (k: 'log' | 'info') => setSides((s) => {
    const next = { ...s, [k]: !s[k] };
    try { localStorage.setItem('stark.sides', JSON.stringify(next)); } catch { /* not saved */ }
    return next;
  });
  const [tab, setTab] = useState<(typeof TABS)[number]>('Voice');

  const goSettings = (page: SettingsPage | null) => (page ? setSettingsPage(page) : setShowSettings(false));
  useBack(onPhone() && (updates.open || showNews || !!pilotCard || vision || !!sheet || showSettings || scan || !!setup), () =>
    updates.open ? updates.close() : showNews ? closeNews() : pilotCard ? setPilotCard(null) : scan ? setScan(false) : setup === 'start' ? closeSetup() : setup ? setSetup('start') : showSettings ? goSettings(pageBefore(settingsPage)) : sheet ? setSheet(null) : setVision(false),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest('input, textarea, select, .stk-tools, .stk-toolbtn');
      if (e.code === 'Space' && !typing) {
        e.preventDefault();
        onCore();
      } else if (e.key === 'Escape') {
        if (toolsOpen) {
          setToolMenu(false);
          if (draft.startsWith('/')) setDraft('');
        } else if (showSettings) setShowSettings(false);
        else if (actions) setActions(null);
        else if (phaseRef.current !== 'idle' || streamRef.current) {
          interrupt();
          stopMic();
          go('idle');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actions, draft, go, interrupt, onCore, showSettings, stopMic, toolsOpen]);

  useEffect(() => () => shutdown(), [shutdown]);
  // The setup's sentences start with "Stark": don't answer them.
  useEffect(() => {
    if (tour !== null) {
      interrupt();
      stopMic();
    }
  }, [tour, interrupt, stopMic]);

  // Hands-free mode: auto-start listening once per session (and after the tour closes),
  // without overriding an explicit manual mute/stop later in the same session.
  const autoListenAttemptedRef = useRef(false);
  const toggleHandsFree = (next: boolean) => {
    update({ autoListen: next });
    if (!next) {
      autoListenAttemptedRef.current = false;
      if (streamRef.current || phoneEarsRef.current) stopMic();
      return;
    }
    if (
      shouldAutoStartMic({
        autoListen: true,
        tourOpen: tour !== null,
        onPhone: onPhone(),
        alreadyAttempted: false,
        micActive: !!streamRef.current || phoneEarsRef.current,
      })
    ) {
      autoListenAttemptedRef.current = true;
      void startMic();
    }
  };
  useEffect(() => {
    if (!settings.autoListen) {
      autoListenAttemptedRef.current = false;
      return;
    }
    if (
      shouldAutoStartMic({
        autoListen: !!settings.autoListen,
        tourOpen: tour !== null,
        onPhone: onPhone(),
        alreadyAttempted: autoListenAttemptedRef.current,
        micActive: !!streamRef.current || phoneEarsRef.current,
      })
    ) {
      autoListenAttemptedRef.current = true;
      void startMic();
    }
  }, [settings.autoListen, tour, startMic]);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    if (typeof speechSynthesis === 'undefined') return () => clearInterval(id); // Android WebView
    const loadVoices = () => setVoices(speechSynthesis.getVoices());
    loadVoices();
    speechSynthesis.addEventListener('voiceschanged', loadVoices);
    return () => {
      clearInterval(id);
      speechSynthesis.removeEventListener('voiceschanged', loadVoices);
    };
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log, sides.log]);

  // A question is coming: load the brain now, not when it has been asked.
  const typing = !!draft;
  const speaking = !!heardLive;
  useEffect(() => {
    if (onPhone()) return;
    void fetch(hub() + '/v1/stark/warm', { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: '{}' }).catch(() => undefined);
  }, [typing, speaking]);

  // What stands in the middle: this visit's last question and answer, or why the last
  // thing heard was ignored. Earlier talk is in the chat history.
  const visit = log.filter((l) => !l.old && (l.role !== 'system' || isIgnoredNote(l.text)));
  const told = [...visit].reverse().find((l) => l.role !== 'user');
  const wanted = [...visit].reverse().find((l) => l.role === 'user')?.text;

  // ------------------------------------------------------- VAD + spectrum loop
  useEffect(() => {
    const canvas = canvasRef.current!;
    // The v3 neural orb needs WebGL2; without it (or if chosen in Settings) the classic web is drawn.
    const orb = settingsRef.current.orb === 'neural' ? NeuralOrb.create(canvas) : null;
    const g = orb ? null : canvas.getContext('2d');
    const buf = new Float32Array(1024);
    const mesh = orb ? null : makeMesh();
    const orbParams = new OrbParams();
    const orbDemo = new URLSearchParams(window.location.search).has('orbdemo'); // tour of every state
    let orbState: OrbState = 'idle';
    let orbSince = 0;
    let lastT = 0;
    let lastPhase = '';
    let raf = 0;

    const rms = (a: AnalyserNode | null) => {
      if (!a) return 0;
      a.getFloatTimeDomainData(buf);
      let s = 0;
      for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      return Math.sqrt(s / buf.length);
    };

    const frame = (t: number) => {
      cancelAnimationFrame(raf); // the background ticker may call this too
      raf = requestAnimationFrame(frame);
      const p = phaseRef.current;
      const micLevel = rms(micAnalyserRef.current);

      if (p === 'listening' && earsOnRef.current) {
        const v = vadRef.current;
        const thr = Math.max(THRESHOLDS[settingsRef.current.sensitivity - 1] ?? 0.018, v.floor * 3);
        if (!v.speech) v.floor = v.floor * 0.98 + Math.min(micLevel, 0.05) * 0.02;
        if (micLevel > thr) {
          v.belowSince = 0;
          draftRef.current = null; // still talking: that wasn't the end
          if (!v.aboveSince) v.aboveSince = t;
          if (!v.speech && t - v.aboveSince > ONSET_MS) {
            const ring = pcmRef.current;
            v.speech = true;
            v.speechStart = t;
            v.speechFrom = ring ? Math.max(0, ring.pos - ring.rate * PRE_ROLL_S) : 0;
          }
        } else {
          v.aboveSince = 0;
          if (!v.belowSince) v.belowSince = t;
        }
        if (v.speech) {
          // Write it down during the pause, not after it. A sentence that reads as
          // finished is answered right then; "remind me to..." gets the full pause.
          const { pauseMs } = settingsRef.current;
          const quiet = v.belowSince ? t - v.belowSince : 0;
          if (quiet > DRAFT_MS && !draftRef.current && !draftsRef.current.busy()) draftRef.current = transcribe();
          const done = quiet > (draftRef.current?.finished ? finishedPauseMs(pauseMs) : pauseMs);
          if (done || t - v.speechStart > MAX_UTTERANCE_MS) void finishUtterance();
        }
      }

      // Browser voices expose no audio stream, so animate a synthetic level.
      const speakingLevel = outAnalyserRef.current && sourceRef.current
        ? rms(outAnalyserRef.current) * 4
        : 0.35 + 0.25 * Math.sin(t / 90) * Math.sin(t / 233);
      const target = p === 'speaking' ? speakingLevel : p === 'listening' ? micLevel * 6 : 0;
      levelRef.current += (Math.min(target, 1) - levelRef.current) * 0.25;
      const lvl = levelRef.current;

      // A phone short of memory takes the graphics away: start again on a new canvas, or the orb stays frozen.
      if (orb?.contextLost) {
        cancelAnimationFrame(raf);
        return setOrbRun((n) => n + 1);
      }
      // 30 frames a second is plenty on a phone, behind another window, and while thinking:
      // a local model answers on the same graphics chip.
      const calm = onPhone() || p === 'thinking' || !document.hasFocus();
      if (coveredRef.current || (calm && t - lastT < 30)) return;
      const dpr = Math.min(window.devicePixelRatio || 1, onPhone() ? 1.6 : 2);
      const size = canvas.clientWidth;
      if (canvas.width !== Math.round(size * dpr)) {
        canvas.width = canvas.height = Math.round(size * dpr);
      }

      if (orb && lookRef.current !== 'humanoid') {
        const o = orbRef.current;
        const tour = orbDemo ? demoFrame(t / 1000) : null;
        const state = tour?.state ?? resolveOrbState({ phase: p, effort: o.effort, tools: o.tools, wakeAt: o.wakeAt, doneAt: o.doneAt, errorAt: o.errorAt, now: t });
        if (state !== orbState) {
          orbState = state;
          orbSince = t;
        }
        const dt = lastT ? (t - lastT) / 1000 : 0;
        lastT = t;
        orb.render({
          t: t / 1000,
          dt,
          params: orbParams.step(state, dt),
          stateAge: (t - orbSince) / 1000,
          amp: tour ? tour.amp : p === 'speaking' ? lvl : 0,
          listen: tour ? tour.listen : p === 'listening' ? lvl : 0,
          sinceWake: tour ? tour.sinceWake : (t - o.wakeAt) / 1000,
          sinceDone: tour ? tour.sinceDone : (t - o.doneAt) / 1000,
          accent: ACCENTS[settingsRef.current.accent].c,
        });
        return;
      }
      if (!g || !mesh) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, size, size);
      const c = size / 2;
      const col = ACCENTS[settingsRef.current.accent].c;

      // Stark's mind: synapses fire on each change of state, with the voice, and nonstop while thinking
      if (p !== lastPhase) {
        fire(mesh, p === 'thinking' ? 14 : p === 'idle' ? 2 : 8, 6);
        lastPhase = p;
      }
      const rate = p === 'thinking' ? 0.45 : p === 'idle' ? 0.012 : 0.03 + lvl * 0.9;
      if (Math.random() < rate) fire(mesh, 1 + Math.floor(lvl * 3), 4);
      drawSphere(g, mesh, c, size * 0.26, t, lvl, col);
    };
    raf = requestAnimationFrame(frame);
    // Animation frames stop in a background tab, which would stop voice detection
    // too. A worker's timer keeps running there.
    const ticker = new Worker(new URL('../lib/ticker.worker.ts', import.meta.url), { type: 'module' });
    ticker.onmessage = () => {
      if (document.hidden) frame(performance.now());
    };
    return () => {
      ticker.terminate();
      cancelAnimationFrame(raf);
      orb?.dispose();
    };
  }, [finishUtterance, stopEars, transcribe, settings.orb, orbRun]);

  // ------------------------------------------------------------------- view
  const accent = ACCENTS[settings.accent].c;
  const listening = (!!streamRef.current || phoneEarsRef.current) && phase !== 'idle';
  const statusText = {
    idle: 'Standby',
    listening:
      settings.wakeWord && now.getTime() >= awakeUntil
        ? 'Listening for “Stark”'
        : settings.wakeWord
          ? `Listening · follow-up ${Math.max(0, Math.ceil((awakeUntil - now.getTime()) / 1000))}s`
          : 'Listening',
    thinking: 'Processing',
    speaking: 'Speaking',
  }[phase];

  return (
    <div
      className={`stk ${onPhone() ? 'stk-phone' : ''} stk-${phase} stk-look-${shown} ${vision && !onPhone() && visionFloat === 'none' ? 'stk-vision-full' : ''} ${vision && visionFloat === 'app' ? 'stk-vision-mini' : ''}`}
      style={{ '--acc': accent } as React.CSSProperties}
    >
      {vision && onPhone() && <PhoneVision cam={cam} onCam={setCam} onExit={() => setVision(false)} onAsk={ask} />}
      {vision && !onPhone() && (
        <VisionMode
          onExit={() => setVision(false)}
          onFloat={setVisionFloat}
          miniRef={visionMini}
          busy={phase === 'thinking' || phase === 'speaking'}
          onGesture={(g) => {
            if (g === 'stop') interrupt(); // open palm held while Stark talks
            else void respond('What is this?'); // finger held up: ask about what's in view
          }}
        />
      )}
      {headKept.current && (
        <div className="stk-humanoid" style={covered || look !== 'humanoid' ? { display: 'none' } : shown !== look ? { opacity: 0 } : undefined} aria-hidden>
          <iframe ref={humanoidRef} src={`${humanoidOrigin}/sentinel/index.html`} title="Stark humanoid" tabIndex={-1}
            // its own opaque origin: code it loads from the CDN can never call Stark's API
            sandbox="allow-scripts"
            // Android shows a blank white page until it has loaded
            style={{ visibility: 'hidden' }} onLoad={(e) => { e.currentTarget.style.visibility = 'visible'; }} />
        </div>
      )}
      <style>{CSS}</style>
      <div className="stk-grid" aria-hidden />
      <div className="stk-splash" aria-hidden>
        <img src="/pwa-192x192.png" alt="" width={112} height={112} />
        <div className="stk-brand">STARK</div>
        <div className="stk-sub">Created by {growth?.creator ?? 'Badal'}</div>
      </div>

      {onPhone() ? (
        <PhoneHud
          phase={phase}
          linked={link === 'synced'}
          local={local}
          log={log}
          heard={heardLive}
          callMe={settings.callMe}
          look={look}
          vision={vision}
          pilot={flying}
          pilotCard={pilotCard}
          onPilot={tapPilot}
          onPilotCard={(next) => {
            setPilotCard(null);
            if (next === 'start') setFlying(true);
          }}
          draft={draft}
          sheet={sheet}
          onSheet={setSheet}
          waking={look === 'humanoid' && !headReady && !vision}
          update={!!updates.update}
          onLook={() => setLook(look === 'orb' ? 'humanoid' : 'orb')}
          onVision={() => setVision((v) => !v)}
          onSettings={() => (setSettingsPage('menu'), setShowSettings(true))}
          onCore={onCore}
          onDraft={setDraft}
          onAsk={ask}
          orb={<canvas key={`${settings.orb}${orbRun}`} ref={canvasRef} className="stk-canvas" />}
          activity={
            stats?.actions?.length ? (
              <ol className="stk-feed">
                {stats.actions.map((a) => (
                  <li key={a.ts}>
                    <b>{a.tool.replace(/_/g, ' ')}</b>
                    <time>{ago(a.ts)}</time>
                    <span>{a.result.replace(/^UNTRUSTED DATA from ([^:]+):.*/s, '$1')}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="ph-empty">{link === 'synced' ? 'Nothing yet. Ask me to do something on your PC.' : 'Link your PC in Settings to see what Stark does there.'}</p>
            )
          }
          pc={
            stats && link === 'synced' ? (
              <>
                <div className="stk-meters">
                  <Meter label="Processor" pct={stats.cpu} value={`${Math.round(stats.cpu)}%`} spark={cpuHist} />
                  <Meter label="Memory" pct={(100 * stats.ram_used) / stats.ram_total} value={`${stats.ram_used} / ${stats.ram_total} GB`} />
                  {stats.gpu && <Meter label="Graphics" pct={stats.gpu.util} value={`${Math.round(stats.gpu.util)}%`} />}
                </div>
                <dl>
                  <dt>Brain</dt>
                  <dd>{stats.model ? stats.model.split('/').pop() : 'Cloud'}</dd>
                  <dt>Running for</dt>
                  <dd>{uptime(stats.uptime_s)}</dd>
                </dl>
              </>
            ) : (
              <p className="ph-empty">Link your PC in Settings to see how it’s doing.</p>
            )
          }
        />
      ) : (
      <>
      <header className="stk-top">
        <div className="stk-me">
          <img src="/pwa-192x192.png" alt="" width={52} height={52} />
          <div>
          <div className="stk-brand">STARK</div>
          <div className="stk-hi">
            {link === 'pc'
              ? hello(settings.callMe || (growth?.creator ?? 'Badal'), now.getHours())
              : link === 'synced' ? 'Phone, linked to your PC' : 'Phone, on its own'}
          </div>
          <span className="stk-credit">{ORG}</span>
          {/* only when something needs you: a healthy system needs no status line */}
          {brain && (!brain.ok || brain.mode === 'none' || brain.mic.status === 'problem') && (
            <div className="stk-deps" aria-label="Connections" title={healthTitle(brain)}>
              <span className={brain.ok ? 'ok' : 'bad'}>Brain: {brainName(brain)}</span>
              <span className={brain.omniroute.status === 'down' ? 'off' : 'ok'}>OmniRoute: {brain.omniroute.text}</span>
              <span className={brain.mode === 'none' ? 'bad' : 'ok'}>Mode: {modeName(brain.mode)}</span>
              <span className={brain.mic.status === 'problem' ? 'bad' : brain.mic.status === 'unknown' ? 'off' : 'ok'}>Mic: {micName(brain.mic.status)}</span>
            </div>
          )}
          </div>
        </div>
        <div className="stk-top-right">
          {brain && brain.mode !== 'none' && (
            <span
              className={`stk-mode stk-mode-${brain.mode}`}
              title={
                brain.mode === 'local'
                  ? `Local only: answers come from ${brain.local_model ?? 'Ollama'} on this PC right now. A vision question still posts its picture to the cloud when a vision key is set.`
                  : brain.mode === 'cloud'
                    ? `Cloud only: prompts go to ${brain.provider ?? 'your provider'}; there is no local model to fall back on.`
                    : `Hybrid: ${brain.provider ?? 'cloud'} answers first; ${brain.local_model ?? 'the local model'} answers when it is unreachable.`
              }
            >
              {brain.mode === 'local' ? 'Local' : brain.mode === 'cloud' ? 'Cloud' : 'Hybrid'}
            </span>
          )}
          <div className="stk-clock" aria-label="Current time">
            <span>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            <small>{now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}</small>
          </div>
          <Tip text="Our talk so far" side="bottom">
            <button className={`stk-icon ${sides.log ? 'stk-icon-on' : ''}`} onClick={() => flip('log')} aria-label="Chat history" aria-pressed={!!sides.log}>
              <MessageSquare size={18} />
            </button>
          </Tip>
          <Tip text="Details: brains, what Stark learned, what he is doing, this PC" side="bottom">
            <button className={`stk-icon ${sides.info ? 'stk-icon-on' : ''}`} onClick={() => flip('info')} aria-label="Details" aria-pressed={!!sides.info}>
              <Gauge size={18} />
            </button>
          </Tip>
          <Tip text="Activity log: every tool Stark used, newest first, with secrets hidden" side="bottom">
            <button className="stk-icon" onClick={openActions} aria-label="Activity log">
              <History size={18} />
            </button>
          </Tip>
          <Tip text="Settings: look, voice, language, privacy and which AI answers" side="bottom">
            <button className="stk-icon" onClick={() => setShowSettings(true)} aria-label="Settings">
              <Settings2 size={18} />
            </button>
          </Tip>
        </div>
      </header>

      {isDown(dead) && (
        <div className="stk-dead" role="alert">
          <b>{BANNER.title}</b> {BANNER.hint} <code>{BANNER.command}</code>
        </div>
      )}

      <main className={`stk-stage ${told || errorReport ? 'stk-told' : ''}`}>
        {sides.log && (
        <aside className="stk-panel stk-log" aria-label="Chat history">
          <h2>Chat</h2>
          <div className="stk-body">
          <div ref={logRef} className="stk-log-body">
            {!log.some((l) => l.role !== 'system') && <p className="stk-hint">{transcriptStandbyHint(!!settings.autoListen, !!settings.wakeWord)}</p>}
            {log.map((l, i) => (l.role !== 'system' || isIgnoredNote(l.text)) && (
              <p key={i} className={`stk-line stk-${l.role}`}>
                <b>{l.role === 'user' ? 'You' : l.role === 'stark' ? 'Stark' : 'System'}</b>
                {l.text || <span className="stk-dots" aria-label="thinking">···</span>}
              </p>
            ))}
          </div>
          </div>
        </aside>
        )}

        <div className="stk-core-wrap">
          <button className="stk-core" onClick={onCore} aria-label={phase === 'idle' ? 'Start listening' : phase === 'listening' ? 'Stop listening' : 'Interrupt'}>
            {/* the sun wheel: 24 petals, a ring of ticks and an eight-pointed star */}
            <svg viewBox="0 0 400 400" className="stk-rings" aria-hidden>
              <g className="r1"><path d="M200.0,50.0Q182.8,28.9 200.0,14.0Q217.2,28.9 200.0,50.0ZM238.8,55.1Q227.7,30.2 248.1,20.3Q260.9,39.1 238.8,55.1ZM275.0,70.1Q270.7,43.2 293.0,38.9Q300.4,60.4 275.0,70.1ZM306.1,93.9Q308.9,66.8 331.5,68.5Q333.2,91.1 306.1,93.9ZM329.9,125.0Q339.6,99.6 361.1,107.0Q356.8,129.3 329.9,125.0ZM344.9,161.2Q360.9,139.1 379.7,151.9Q369.8,172.3 344.9,161.2ZM350.0,200.0Q371.1,182.8 386.0,200.0Q371.1,217.2 350.0,200.0ZM344.9,238.8Q369.8,227.7 379.7,248.1Q360.9,260.9 344.9,238.8ZM329.9,275.0Q356.8,270.7 361.1,293.0Q339.6,300.4 329.9,275.0ZM306.1,306.1Q333.2,308.9 331.5,331.5Q308.9,333.2 306.1,306.1ZM275.0,329.9Q300.4,339.6 293.0,361.1Q270.7,356.8 275.0,329.9ZM238.8,344.9Q260.9,360.9 248.1,379.7Q227.7,369.8 238.8,344.9ZM200.0,350.0Q217.2,371.1 200.0,386.0Q182.8,371.1 200.0,350.0ZM161.2,344.9Q172.3,369.8 151.9,379.7Q139.1,360.9 161.2,344.9ZM125.0,329.9Q129.3,356.8 107.0,361.1Q99.6,339.6 125.0,329.9ZM93.9,306.1Q91.1,333.2 68.5,331.5Q66.8,308.9 93.9,306.1ZM70.1,275.0Q60.4,300.4 38.9,293.0Q43.2,270.7 70.1,275.0ZM55.1,238.8Q39.1,260.9 20.3,248.1Q30.2,227.7 55.1,238.8ZM50.0,200.0Q28.9,217.2 14.0,200.0Q28.9,182.8 50.0,200.0ZM55.1,161.2Q30.2,172.3 20.3,151.9Q39.1,139.1 55.1,161.2ZM70.1,125.0Q43.2,129.3 38.9,107.0Q60.4,99.6 70.1,125.0ZM93.9,93.9Q66.8,91.1 68.5,68.5Q91.1,66.8 93.9,93.9ZM125.0,70.1Q99.6,60.4 107.0,38.9Q129.3,43.2 125.0,70.1ZM161.2,55.1Q139.1,39.1 151.9,20.3Q172.3,30.2 161.2,55.1Z" strokeWidth="1.2" className="stk-petals" /></g>
              <g className="r2"><circle cx="200" cy="200" r="194" strokeWidth="5" strokeDasharray="1.2 7.27" opacity=".7" /></g>
              <g className="r3"><path d="M200.0,54.0L246.7,87.3L303.2,96.8L312.7,153.3L346.0,200.0L312.7,246.7L303.2,303.2L246.7,312.7L200.0,346.0L153.3,312.7L96.8,303.2L87.3,246.7L54.0,200.0L87.3,153.3L96.8,96.8L153.3,87.3Z" strokeWidth="1.4" opacity=".7" /></g>
              <g className="r4"><path d="M200.0,54.0L246.7,87.3L303.2,96.8L312.7,153.3L346.0,200.0L312.7,246.7L303.2,303.2L246.7,312.7L200.0,346.0L153.3,312.7L96.8,303.2L87.3,246.7L54.0,200.0L87.3,153.3L96.8,96.8L153.3,87.3Z" strokeWidth="1" opacity=".35" transform="rotate(22.5 200 200)" /></g>
              <circle cx="200" cy="200" r="150" strokeWidth="1" opacity=".45" />
              <circle cx="200" cy="200" r="116" strokeWidth="1" opacity=".4" />
              <g className="stk-spin"><circle cx="200" cy="200" r="133" strokeWidth="4" strokeLinecap="round" strokeDasharray="90 746" /></g>
            </svg>
            {/* remounted when the orb style changes: a canvas keeps its first context type */}
            <canvas key={`${settings.orb}${orbRun}`} ref={canvasRef} className="stk-canvas" />
          </button>
          <div className="stk-status" role="status">
            <span className="stk-dot" />
            {statusText}
          </div>
          <div className="stk-mode-pills">
            {!onPhone() && (
              <Tip text="Hands-free mode: start listening automatically without pressing Space.">
                <button
                  className={`stk-vis-pill ${settings.autoListen ? 'stk-on' : ''}`}
                  onClick={() => toggleHandsFree(!settings.autoListen)}
                  aria-pressed={!!settings.autoListen}
                >
                  <Mic size={16} aria-hidden /> {settings.autoListen ? 'Hands-free on' : 'Hands-free'}
                </button>
              </Tip>
            )}
            <Tip text="Vision mode: show Stark anything through your webcam (one frame per question).">
              <button className={`stk-vis-pill ${vision ? 'stk-on' : ''}`} onClick={() => setVision((v) => !v)} aria-pressed={vision}>
                <Eye size={16} aria-hidden /> {vision ? 'Exit vision' : 'Vision mode'}
              </button>
            </Tip>
            {!onPhone() && (
              <Tip text="Pilot mode: tell Stark what to do and it drives your mouse and keyboard. Esc twice stops it.">
                <button
                  className={`stk-vis-pill ${pilot ? 'stk-on' : ''}`}
                  onClick={togglePilot}
                  aria-pressed={!!pilot}
                >
                  <Crosshair size={16} aria-hidden /> {pilot ? `Pilot · ${pilot.slice(0, 28)}` : 'Pilot mode'}
                </button>
              </Tip>
            )}
          </div>
          <p className="stk-live" aria-live="polite">{heardLive && `“${heardLive}”`}</p>
          {errorReport ? (
            <div className="stk-answer"><ErrorReportPanel report={errorReport} onDismiss={() => setErrorReport(null)} /></div>
          ) : told && !heardLive && (
            <div className="stk-answer" aria-live="polite">
              {wanted && <small>{wanted}</small>}
              <p>{told.text || <span className="stk-dots" aria-label="thinking">···</span>}</p>
            </div>
          )}
        </div>

        {sides.info && (
        <div className="stk-right">
        <aside className={`stk-panel stk-sys ${folded.sys ? 'stk-folded' : ''}`} aria-label="System status">
          <button className="stk-fold" onClick={() => fold('sys')} aria-expanded={!folded.sys}>
            <h2>System</h2>
            {folded.sys && stats && (
              <span className="stk-sum stk-sum-meters">
                <Meter mini label="CPU" pct={stats.cpu} />
                <Meter mini label="RAM" pct={(100 * stats.ram_used) / stats.ram_total} />
                {stats.gpu && <Meter mini label="GPU" pct={stats.gpu.util} />}
              </span>
            )}
            <ChevronDown className="stk-chev" size={16} aria-hidden />
          </button>
          <div className="stk-body" inert={folded.sys}>
          <div>
          {stats && (
            <div className="stk-meters">
              <Meter label="CPU" pct={stats.cpu} value={`${Math.round(stats.cpu)}%`} spark={cpuHist} />
              <Meter label="RAM" pct={(100 * stats.ram_used) / stats.ram_total} value={`${stats.ram_used} / ${stats.ram_total} GB`} />
              {stats.gpu && <Meter label="GPU" pct={stats.gpu.util} value={`${Math.round(stats.gpu.util)}%`} />}
              {stats.gpu && <Meter label="VRAM" pct={(100 * stats.gpu.vram_used) / stats.gpu.vram_total} value={`${stats.gpu.vram_used} / ${stats.gpu.vram_total} GB`} />}
            </div>
          )}
          {stats?.health && (
            <div className="stk-health">
              <Ring pct={stats.health.score} label="health" />
              <div className="stk-meters">
                {stats.health.items.map((i) => (
                  <div key={i.name} title={i.detail}><Meter label={i.name} pct={i.score} value={`${i.score}%`} warn="low" /></div>
                ))}
              </div>
            </div>
          )}
          <dl>
            <dt>Mode</dt>
            <dd title={brain ? brain.provider ?? undefined : undefined}>
              {!brain ? 'checking…' : brain.mode === 'local' ? 'Local only' : brain.mode === 'cloud' ? `Cloud · ${brain.provider ?? 'provider'}` : brain.mode === 'hybrid' ? `Hybrid · local ${brain.local_model ?? 'fallback'}` : 'No brain reachable'}
            </dd>
            <dt>Model</dt>
            <dd title={stats?.model}>{stats?.model ? stats.model.split('/').pop() : settings.model === 'stark-free' ? 'Cloud · auto-fallback' : 'Local only'}</dd>
            {stats?.gpu && <><dt>Graphics</dt><dd>{stats.gpu.name}</dd></>}
            <dt>Speed</dt>
            <dd>{!stats ? 'connecting…' : stats.reply_ms ? `${(stats.reply_ms / 1000).toFixed(1)} s to first word` : 'no reply yet'}</dd>
            <dt>Ears</dt>
            <dd>{settings.ears === 'browser' ? `Browser · ${settings.lang}` : 'Whisper · local'}</dd>
            <dt>Voice</dt>
            <dd>{settings.engine === 'stark' ? 'Stark' : settings.engine === 'browser' ? pickBrowserVoice(settings.browserVoice)?.name.replace(/^Microsoft /, '') || 'Browser' : `Kokoro · ${settings.kokoroVoice}`}</dd>
            <dt>Uptime</dt>
            <dd>{stats ? uptime(stats.uptime_s) : 'connecting…'}</dd>
          </dl>
          </div>
          </div>
        </aside>

        <aside className={`stk-panel stk-now ${folded.now ? 'stk-folded' : ''}`} aria-label="What Stark is doing" aria-live="polite">
          <button className="stk-fold" onClick={() => fold('now')} aria-expanded={!folded.now}>
            <h2>Now</h2>
            <span className="stk-sum"><span className={`stk-pulse stk-pulse-${phase}`} />{statusText}</span>
            <ChevronDown className="stk-chev" size={16} aria-hidden />
          </button>
          <div className="stk-body" inert={folded.now}>
          <div>
            {stats?.activity && <p className="stk-activity">{stats.activity}</p>}
            <ol className="stk-feed">
              {(stats?.actions ?? []).map((a) => (
                <li key={a.ts}>
                  <b>{a.tool.replace(/_/g, ' ')}</b>
                  <time>{ago(a.ts)}</time>
                  <span title={a.result}>{a.result.replace(/^UNTRUSTED DATA from ([^:]+):.*/s, '$1')}</span>
                </li>
              ))}
              {!stats?.actions?.length && <li className="stk-hint">Nothing yet. Ask me to do something.</li>}
            </ol>
          </div>
          </div>
        </aside>

        <BrainsPanel brains={brains} last={stats?.model} folded={!!folded.brains} onFold={() => fold('brains')} />
        <GrowthPanel info={growth} folded={!!folded.grow} onFold={() => fold('grow')} />

        {stats?.test && (stats.test.state === 'running' || Date.now() / 1000 - (stats.test.end ?? 0) < 3600) && (
          <aside className={`stk-panel stk-test ${folded.test ? 'stk-folded' : ''}`} aria-label="Self test">
            <button className="stk-fold" onClick={() => fold('test')} aria-expanded={!folded.test}>
              <h2>Self test</h2>
              <span className={`stk-sum stk-test-${stats.test.state}`}>
                {stats.test.state === 'running' ? `${stats.test.done}${stats.test.total ? ` / ${stats.test.total}` : ''} · ${stats.test.section}` : `${stats.test.state} · ${stats.test.done} checks · ${Math.round(stats.test.took ?? 0)} s`}
              </span>
              <ChevronDown className="stk-chev" size={16} aria-hidden />
            </button>
            <div className="stk-body" inert={folded.test}>
            <div>
              <Meter
                warn="none"
                label={stats.test.state === 'running' ? `Running · ${stats.test.section}` : `Done · ${stats.test.state}`}
                pct={stats.test.state === 'running' ? (stats.test.total ? (100 * stats.test.done) / stats.test.total : 50) : 100}
                value={`${stats.test.done}${stats.test.total ? ` / ${stats.test.total}` : ''}`}
              />
              <ul className="stk-checks">
                {(stats.test.checks ?? []).map((c, i) => (
                  <li key={i} className={c.ok ? 'ok' : 'bad'} title={`${c.section}: ${c.name}`}>
                    <span aria-label={c.ok ? 'passed' : 'failed'}>{c.ok ? '✓' : '✗'}</span>{c.name}
                  </li>
                ))}
              </ul>
            </div>
            </div>
          </aside>
        )}

        {bounty.active && bounty.recent && (
          <aside className={`stk-panel stk-bounty ${folded.bounty ? 'stk-folded' : ''}`} aria-label="Bug bounty">
            <button className="stk-fold" onClick={() => fold('bounty')} aria-expanded={!folded.bounty}>
              <h2>Hunt · {bounty.active}</h2>
              {folded.bounty && <span className="stk-sum">{bounty.findings?.length ?? 0} findings</span>}
              <ChevronDown className="stk-chev" size={16} aria-hidden />
            </button>
            <div className="stk-body" inert={folded.bounty}>
            <div>
              <div className="stk-sev-row">
                {(['critical', 'high', 'medium', 'low', 'info'] as const)
                  .filter((sv) => bounty.counts?.[sv])
                  .map((sv) => (
                    <span key={sv} className={`stk-sev stk-sev-${sv}`}>{bounty.counts![sv]} {sv}</span>
                  ))}
                {!bounty.findings?.length && <span className="stk-hint">No findings yet</span>}
              </div>
              <ul className="stk-finds">
                {(bounty.findings ?? []).slice(0, 8).map((f, i) => (
                  <li key={i} className="stk-find">
                    <span className={`stk-sev-dot stk-sev-${f.severity}`} aria-label={f.severity} />
                    <span className="stk-find-title">{f.title}</span>
                    <span className="stk-find-target">{f.target}</span>
                  </li>
                ))}
              </ul>
            </div>
            </div>
          </aside>
        )}
        </div>
        )}
        {/* Fullscreen vision is the only place the captions render, and there the status
            line ("Listening for “Stark”" or "Listening · follow-up 12s") is the only cue
            that voice is on. In the stage's own stack the captions sit above the input bar
            and push the status up instead of covering it (#250). */}
        {vision && !onPhone() && visionFloat === 'none' && (
          <div className="stk-captions" aria-live="polite">
            {[...log]
              .filter((l) => l.role !== 'system')
              .slice(-2)
              .map((l, i) => (
                <p key={i} className={`stk-cap stk-cap-${l.role}`}>
                  {l.text || '···'}
                </p>
              ))}
          </div>
        )}
      </main>

      {!draft && phase !== 'thinking' && phase !== 'speaking' && (
        <div className="stk-quick" role="group" aria-label="Quick actions">
          {QUICK.map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => {
                if (q.ask) return ask(q.ask);
                setDraft(q.start ?? '');
                document.getElementById('stk-input')?.focus();
              }}
            >
              {q.label}
            </button>
          ))}
        </div>
      )}
      <form className="stk-bar" onSubmit={sendTyped}>
        <Tip text={listening ? 'Stop listening' : 'Start listening (Space)'}>
          <button type="button" className={`stk-mic ${listening ? 'on' : ''}`} onClick={onCore} aria-label={listening ? 'Stop listening' : 'Start listening'}>
            {phase === 'speaking' || phase === 'thinking' ? <Square size={18} /> : listening ? <Mic size={20} /> : <MicOff size={20} />}
          </button>
        </Tip>
        <Tip text="Tools menu: everything Stark can use, switched on or off. Type / to filter.">
          <button type="button" className="stk-icon stk-toolbtn" onClick={() => setToolMenu((o) => !o)} aria-label="Tools" aria-expanded={toolsOpen}>
            <LayoutGrid size={18} />
          </button>
        </Tip>
        {toolsOpen && (
          <div className="stk-tools" role="group" aria-label="Tools">
            {shownTools.length === 0 && <p>No matching tool.</p>}
            {[...new Set(shownTools.map((t) => t.group))].map((group) => (
              <section key={group}>
                <h3>{group}</h3>
                {shownTools
                  .filter((t) => t.group === group)
                  .map((t) => (
                    <div key={t.name} className={t.on ? '' : 'off'}>
                      <button type="button" onClick={() => pickTool(t.name)} disabled={!t.on} title={t.description}>
                        <b>{t.name.replace(/_/g, ' ')}</b>
                        <span>{t.description}</span>
                      </button>
                      <input type="checkbox" checked={t.on} onChange={(e) => switchTool(t.name, e.target.checked)} aria-label={`Enable ${t.name}`} />
                    </div>
                  ))}
              </section>
            ))}
          </div>
        )}
        <label className="sr-only" htmlFor="stk-input">Message Stark</label>
        <input id="stk-input" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Ask me anything, or tell me what to do" autoComplete="off" />
        <button type="submit" className="stk-icon" aria-label="Send" disabled={!draft.trim()}>
          <Send size={18} />
        </button>
      </form>
      </>
      )}

      {actions && (
        <div className="stk-scrim" onClick={() => setActions(null)}>
          <aside className="stk-drawer stk-actions" role="dialog" aria-label="Activity log" onClick={(e) => e.stopPropagation()}>
            <div className="stk-drawer-head">
              <h2>Activity</h2>
              <button className="stk-icon" onClick={() => setActions(null)} aria-label="Close activity log">
                <X size={18} />
              </button>
            </div>
            <p className="stk-hint">Every tool Stark used, newest first. Secrets and codes are hidden.</p>
            {actions.length === 0 && <p className="stk-hint">Nothing yet.</p>}
            <ol>
              {actions.map((a, i) => (
                <li key={i}>
                  <div>
                    <b>{a.tool}</b>
                    <time>
                      {new Date(a.ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {a.channel}
                    </time>
                  </div>
                  {a.args !== '{}' && <code>{a.args}</code>}
                  <span>{a.result}</span>
                </li>
              ))}
            </ol>
          </aside>
        </div>
      )}

      {tour !== null && <StarkTour key={tour} start={tour} onClose={closeTour} />}
      {setup && <PhoneSetup step={setup} onStep={setSetup} link={phoneLink} onSave={savePhoneLink} onScan={() => (setVision(false), setScan(true))} onClose={closeSetup} />}
      {scan && (
        <PhoneScan
          onExit={() => setScan(false)}
          onLink={(l) => {
            setScan(false);
            savePhoneLink({ ...phoneLink, ...l, standalone: false });
            if (setup) closeSetup();
          }}
        />
      )}
      {showSettings && onPhone() && (
        <PhoneSettings
          page={settingsPage}
          onPage={goSettings}
          settings={settings}
          update={update}
          onReset={() => (update(DEFAULTS), setLook(DEFAULTS.look))}
          onLook={(l, orb) => (update({ look: l, orb }), setLook(l))}
          accents={ACCENTS}
          pcVoices={KOKORO_VOICES}
          phoneVoices={voices}
          link={phoneLink}
          linked={link === 'synced'}
          onLink={setPhoneLink}
          onSave={savePhoneLink}
          onScan={() => (setVision(false), setScan(true))}
          onForget={() => (forgetPcKeys(), savePhoneLink({ ...phoneLink, address: '', key: '', standalone: true, paid: '' }))}
          adhd={adhd}
          onAdhd={toggleAdhd}
          updates={updates}
        />
      )}
      {showSettings && !onPhone() && (
        <div className="stk-scrim" onClick={() => setShowSettings(false)}>
          <aside className="stk-drawer" role="dialog" aria-label="Stark settings" onClick={(e) => e.stopPropagation()}>
            <div className="stk-drawer-head">
              <h2>Settings</h2>
              <button className="stk-icon" onClick={() => setShowSettings(false)} aria-label="Close settings">
                <X size={18} />
              </button>
            </div>
            <div className="stk-tabs" role="tablist" aria-label="Settings">
              {TABS.map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t}</button>
              ))}
            </div>

            {tab === 'Advanced' && <>
            {adhd !== null && (
              <fieldset>
                <legend>Accessibility</legend>
                <label className="stk-check">
                  <input type="checkbox" checked={adhd} onChange={(e) => toggleAdhd(e.target.checked)} />
                  ADHD mode (short answers, the next step first, one step at a time)
                </label>
              </fieldset>
            )}

            <fieldset>
              <legend>Theme</legend>
              <div className="stk-swatches">
                {(Object.keys(ACCENTS) as Accent[]).map((k) => (
                  <button
                    key={k}
                    className={settings.accent === k ? 'on' : ''}
                    style={{ '--sw': ACCENTS[k].c } as React.CSSProperties}
                    onClick={() => update({ accent: k })}
                    aria-label={ACCENTS[k].label}
                    aria-pressed={settings.accent === k}
                  />
                ))}
              </div>
            </fieldset>

            <label>
              <span>Look</span>
              <Tip text="How Stark looks on screen: the orb, or the full-screen humanoid sentinel.">
                <select value={look} onChange={(e) => setLook(e.target.value as Look)}>
                  <option value="orb">Orb</option>
                  <option value="humanoid">Humanoid (Sentinel hologram, full screen)</option>
                </select>
              </Tip>
            </label>

            <label>
              <span>Core</span>
              <Tip text="The orb renderer. Neural orb is the WebGL particle cloud; Classic web is lighter and needs no WebGL.">
                <select value={settings.orb} onChange={(e) => update({ orb: e.target.value as Settings['orb'] })}>
                  <option value="neural">Neural orb (red dust cloud, reacts to every state)</option>
                  <option value="classic">Classic web (lighter, no WebGL)</option>
                </select>
              </Tip>
            </label>

            <label>
              <span>Brain</span>
              <Tip text="Cloud first asks the free cloud router first and falls back to the local Ollama model. Local only never sends your prompt off this PC (slower).">
                <select value={settings.model} onChange={(e) => update({ model: e.target.value as Settings['model'] })}>
                  <option value="stark-free">Cloud first (fast, free, auto-fallback)</option>
                  <option value="qwen3.5:2b">Local only (private, slower)</option>
                </select>
              </Tip>
            </label>

            </>}
            {tab === 'Voice' && <>
            <label>
              <span>Speech recognition</span>
              <Tip text="How your speech becomes text. Instant uses the browser recognizer (fast, audio goes to Microsoft/Google); with a graphics card, this PC corrects its words. Private runs Whisper only on this PC: no live captions, and you can’t talk over Stark.">
                <select value={settings.ears} onChange={(e) => update({ ears: e.target.value as Settings['ears'] })}>
                  <option value="browser">Instant (browser, live captions; audio goes to Microsoft/Google)</option>
                  <option value="whisper">Private (only this PC, no live captions)</option>
                </select>
              </Tip>
            </label>

            <label>
              <span>Language you speak</span>
              <Tip text="The language you speak to Stark in. Hindi makes Stark reply in Hindi.">
                <select value={settings.lang} onChange={(e) => update({ lang: e.target.value as Settings['lang'] })}>
                  <option value="en-IN">English (India)</option>
                  <option value="en-GB">English (UK)</option>
                  <option value="en-US">English (US)</option>
                  <option value="hi-IN">Hindi (Stark replies in Hindi)</option>
                  <option value="gu-IN">ગુજરાતી · Gujarati (Stark replies in Gujarati)</option>
                  <option value="pt-BR">Português (Brasil)</option>
                </select>
              </Tip>
            </label>

            <label>
              <span>Voice engine</span>
              <Tip text="How Stark sounds. Stark is the deep metallic voice, browser is instant neural voices, Kokoro is local (~3 s per sentence, private).">
                <select value={settings.engine} onChange={(e) => update({ engine: e.target.value as Settings['engine'] })}>
                  <option value="stark">Stark (deep, metallic)</option>
                  <option value="browser">Instant (browser neural voices)</option>
                  <option value="kokoro">Kokoro (local, ~3 s per sentence)</option>
                </select>
              </Tip>
            </label>

            {settings.engine === 'browser' ? (
              <label>
                Voice
                <select value={settings.browserVoice} onChange={(e) => update({ browserVoice: e.target.value })}>
                  <option value="">Auto (best British voice)</option>
                  {voices
                    .filter((v) => /^en/i.test(v.lang))
                    .map((v) => (
                      <option key={v.name} value={v.name}>
                        {v.name.replace(/^Microsoft /, '')} · {v.lang}
                      </option>
                    ))}
                </select>
              </label>
            ) : (
              <label>
                Voice
                <select value={settings.kokoroVoice} onChange={(e) => update({ kokoroVoice: e.target.value })}>
                  {KOKORO_VOICES.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label>
              Speaking speed <output>{settings.rate.toFixed(2)}×</output>
              <input type="range" min="0.7" max="1.5" step="0.05" value={settings.rate} onChange={(e) => update({ rate: Number(e.target.value) })} />
            </label>

            <label>
              <span>Replies</span>
              <Tip text="How long Stark's spoken answers are: short and snappy, or detailed.">
                <select value={settings.replyStyle} onChange={(e) => update({ replyStyle: e.target.value as Settings['replyStyle'] })}>
                  <option value="short">Short and snappy</option>
                  <option value="detailed">Detailed</option>
                </select>
              </Tip>
            </label>

            <label>
              Stark calls you
              <input value={settings.callMe} onChange={(e) => update({ callMe: e.target.value })} placeholder="bro" />
            </label>

            <label>
              Created by (stays on this PC)
              <input value={settings.creator} onChange={(e) => update({ creator: e.target.value })} placeholder="Your name" />
            </label>

            <label>
              Pause before Stark answers <output>{(settings.pauseMs / 1000).toFixed(1)} s</output>
              <input type="range" min="800" max="3000" step="100" value={settings.pauseMs} onChange={(e) => update({ pauseMs: Number(e.target.value) })} />
            </label>

            <label className="stk-check">
              <Tip text="While Stark is speaking, start talking to interrupt it. Works best with headphones.">
                <input type="checkbox" checked={settings.bargeIn} onChange={(e) => update({ bargeIn: e.target.checked })} />
              </Tip>
              <span>Interrupt Stark by talking over it (best with headphones)</span>
            </label>

            <label>
              Mic sensitivity <output>{['Noisy room', 'Low', 'Normal', 'High', 'Quiet room'][settings.sensitivity - 1]}</output>
              <input type="range" min="1" max="5" step="1" value={settings.sensitivity} onChange={(e) => update({ sensitivity: Number(e.target.value) })} />
            </label>

            <label className="stk-check">
              <Tip text="Stark starts listening on its own after each reply, without pressing Space or the mic button.">
                <input type="checkbox" checked={!!settings.autoListen} onChange={(e) => toggleHandsFree(e.target.checked)} />
              </Tip>
              <span>Hands-free (start listening automatically without pressing Space)</span>
            </label>
            <label className="stk-check">
              <Tip text="Only start listening when you say “Stark”. Follow-up questions within 30 seconds don’t need it again.">
                <input type="checkbox" checked={settings.wakeWord} onChange={(e) => update({ wakeWord: e.target.checked })} />
              </Tip>
              <span>Say “Stark” to start (follow-ups within 30 s don’t need it)</span>
            </label>

            <fieldset>
              <legend>Your voice</legend>
              <button className="stk-reset" onClick={() => (setShowSettings(false), setTour(VOICE))}>
                Record my voice
              </button>
              <button
                className="stk-reset"
                onClick={() => {
                  // start fresh: delete the voiceprint, then record a new one
                  void fetch(hub() + '/v1/stark/voice', { method: 'DELETE', headers: authHeaders() })
                    .catch(() => undefined)
                    .then(() => (setShowSettings(false), setTour(VOICE)));
                }}
              >
                Reset my voice and start fresh
              </button>
            </fieldset>
            <OwnerSettings info={growth} locked={locked} onChange={reloadGrowth} />
            </>}
            {tab === 'Advanced' && <fieldset>
              <legend>Owner lock</legend>
              <label className="stk-check">
                <input type="checkbox" checked={locked} onChange={(e) => toggleOwner(e.target.checked)} />
                Lock this Stark to me
              </label>
              <p className="stk-hint">
                On, only this window can change or restart Stark. A copied build has no key, so it
                can’t claim to be yours. Off, Stark runs open for anyone.
              </p>
            </fieldset>}
            {tab === 'Skills' && <Skills onUse={(name) => {
              setShowSettings(false);
              setDraft(`Use the ${name.replace(/-/g, ' ')} skill: `);
              document.getElementById('stk-input')?.focus();
            }} />}
            {tab === 'Connections' && <>
            <Connections />
            <fieldset>
              <legend>Phone</legend>
              <button
                className="stk-reset"
                onClick={() =>
                  void fetch('/v1/stark/phone', { method: 'POST', headers: authHeaders() })
                    .then((r) => r.json())
                    .then(setPairing)
                }
              >
                Pair my phone
              </button>
              {pairing && (
                <p className="stk-hint stk-pair">
                  {pairing.address && <><LinkQr address={pairing.address} pairKey={pairing.key} /><br />On the phone: Stark, Settings, Your PC, Linked to my PC, Scan the QR code. The phone also gets your AI keys (nothing else), so keep this code to yourself.<br /></>}
                  PC address: {pairing.address ?? 'install Tailscale, sign in, then press Pair again'}
                  <br />
                  Pairing key: <code>{pairing.key}</code>
                  {pairing.address && (
                    <>
                      <br />
                      {pairing.link.state === 'ready' && `This PC is ready for your phone (port ${pairing.port}).`}
                      {pairing.link.state === 'allow' && <>Tailscale needs your OK once: <a href={pairing.link.url} target="_blank" rel="noreferrer">open its page</a>, allow it, then press Pair again.</>}
                      {pairing.link.state === 'taken' && 'Another app already uses this PC’s Tailscale address, so Stark left it alone. Your phone can’t connect until that app gives it up.'}
                      {pairing.link.state === 'manual' && <>Once, in a terminal on this PC: <code>tailscale serve --bg {pairing.port}</code></>}
                    </>
                  )}
                </p>
              )}
              <button
                className="stk-reset"
                onClick={() => void fetch('/v1/stark/phone', { method: 'DELETE', headers: authHeaders() }).then(() => setPairing(null))}
              >
                Unpair all phones
              </button>
              <p className="stk-hint">
                Unpairing blocks phones from this PC, but AI keys already copied stay on the phone. If a phone is lost, replace your AI keys.
              </p>
            </fieldset>
            </>}
            {tab === 'Advanced' && <>
            <fieldset>
              <legend>More tools</legend>
              <div className="stk-links">
                {([['/data-sources', 'Your files and data'], ['/agents', 'Agents'], ['/dashboard', 'Usage'], ['/logs', 'Logs'], ['/settings', 'AI providers'], ['/chat', 'Old chat page']] as const).map(([to, name]) => (
                  <button key={to} type="button" className="stk-reset" onClick={() => navigate(to)}>{name}</button>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>Credits</legend>
              <p className="stk-hint">Created by Badal.</p>
              <p className="stk-hint">
                Stark includes open-source work by other people. Their names and licences are in the
                NOTICE file in Stark's folder.
              </p>
            </fieldset>
            <button className="stk-reset" onClick={() => (setShowSettings(false), setTour(0))}>
              Replay the setup tour
            </button>
            <button className="stk-reset" onClick={() => update(DEFAULTS)}>
              Reset to defaults
            </button>
            </>}
          </aside>
        </div>
      )}
      <UpdateSheet s={updates} />
      {showNews && <WhatsNew notes={news} onClose={closeNews} />}
    </div>
  );
}

/** A labelled glowing bar; `spark` draws a history line in it, `mini` is the folded chip. */
/** What the brain is, said the way the user configured it: a model name when the PC
 * answers, the provider when the cloud does, and nothing at all when neither does. */
function brainName(h: { mode: string; provider: string | null; local_model: string | null }): string {
  if (h.mode === 'none') return 'none';
  const local = h.local_model ?? 'local model';
  return h.mode === 'local' ? local : h.mode === 'hybrid' ? `${h.provider ?? 'Cloud'} + ${local}` : (h.provider ?? 'Cloud');
}

/** The chip and the status line share these two words for the mode. */
function modeName(mode: string): string {
  return mode === 'local' ? 'local only' : mode === 'none' ? 'no brain' : mode;
}

function micName(status: string): string {
  return status === 'ok' ? 'ok' : status === 'problem' ? 'problem' : 'not reporting';
}

/** The long version of the status line, for the tooltip: what to do about each part. */
function healthTitle(h: { mode: string; omniroute: { status: string }; ollama: { status: string }; mic: { status: string } }): string {
  const parts = [
    h.mode === 'local'
      ? 'Local only: answers come from this PC right now.'
      : h.mode === 'none'
        ? 'No brain: start Ollama with a model pulled, or add a free AI key.'
        : `Mode: ${modeName(h.mode)}.`,
  ];
  if (h.ollama.status === 'down') parts.push('Ollama is not running: the offline model cannot answer.');
  if (h.ollama.status === 'empty') parts.push('Ollama is running but has no models: run ollama pull.');
  if (h.omniroute.status === 'down') parts.push('OmniRoute is not answering: the cloud cannot answer through it.');
  if (h.mic.status === 'problem') parts.push('The microphone reported a problem: see desktop.log.');
  return parts.join(' ');
}

/** "45s", "12m 5s", "3h 20m" for the Uptime row. */
function uptime(s: number): string {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}

/** "12s ago", "4m ago" for the Now feed. */
function ago(ts: number): string {
  const s = Math.max(0, Date.now() / 1000 - ts);
  return s < 60 ? `${Math.round(s)}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
}

/** A circular score gauge, for the system check's overall health. */
function Ring({ pct, label }: { pct: number; label: string }) {
  const c = 2 * Math.PI * 34;
  return (
    <div className={`stk-ring${pct < 60 ? ' stk-hot' : ''}`} role="img" aria-label={`${Math.round(pct)}% ${label}`}>
      <svg viewBox="0 0 80 80" aria-hidden>
        <circle cx="40" cy="40" r="34" className="bg" />
        <circle cx="40" cy="40" r="34" className="fg" strokeDasharray={`${(c * pct) / 100} ${c}`} />
      </svg>
      <b>{Math.round(pct)}<small>%</small></b><span>{label}</span>
    </div>
  );
}

function Meter({ label, pct, value, spark, mini, warn = 'high' }: { label: string; pct: number; value?: string; spark?: number[]; mini?: boolean; warn?: 'high' | 'low' | 'none' }) {
  const p = Math.max(0, Math.min(100, pct));
  // warn=high: a busy CPU is the worry; warn=low: a low health score is; none: progress
  const hot = (warn === 'high' && p > 85) || (warn === 'low' && p < 30) ? ' stk-hot' : '';
  const v = { '--v': `${p}%` } as React.CSSProperties;
  if (mini) return <span className={`stk-mini${hot}`} title={`${label} ${Math.round(p)}%`}><i>{label}</i><b style={v} /></span>;
  return (
    <div className={`stk-meter${hot}`}>
      <span>{label}</span><b>{value}</b>
      <div className="stk-track" style={v}>
        {spark && spark.length > 1 && (
          <svg viewBox="0 0 39 10" preserveAspectRatio="none" aria-hidden>
            <polyline points={spark.map((x, i) => `${i + 40 - spark.length},${10 - x / 10}`).join(' ')} />
          </svg>
        )}
      </div>
    </div>
  );
}

/** The parts of Settings, in the order of their tabs. */
const TABS = ['Voice', 'Connections', 'Skills', 'Advanced'] as const;

const CSS = `
.stk{--bg:#060716;--night:#1b1650;--panel:rgba(12,12,34,.5);--line:color-mix(in srgb,var(--acc) 28%,transparent);--text:#fdf3e4;--muted:#b3acd0;
  position:fixed;inset:0;display:flex;flex-direction:column;overflow:hidden;color:var(--text);
  background:radial-gradient(ellipse 34% 40% at 50% 44%,color-mix(in srgb,var(--acc) 15%,transparent),transparent),radial-gradient(ellipse 90% 70% at 50% 108%,color-mix(in srgb,var(--acc) 13%,transparent),transparent 70%),radial-gradient(ellipse at 50% 40%,var(--night) 0%,var(--bg) 68%,#03030b 100%);
  font:15px/1.5 "Segoe UI Variable","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.stk *{box-sizing:border-box}
.stk-grid,.stk-grid::after{position:absolute;inset:0;pointer-events:none}
.stk-grid::before,.stk-grid::after{content:"";position:absolute;inset:0;
  background-image:radial-gradient(1.4px 1.4px at 22% 31%,#fff,transparent),radial-gradient(1px 1px at 68% 14%,#ffe2b8,transparent),radial-gradient(1.2px 1.2px at 43% 77%,#fff,transparent),radial-gradient(1px 1px at 88% 58%,#d9d3ff,transparent),radial-gradient(1.6px 1.6px at 9% 84%,#ffe2b8,transparent),radial-gradient(1px 1px at 55% 45%,#fff,transparent);
  background-size:260px 230px;opacity:.38}
.stk-grid::after{background-size:410px 370px;background-position:120px 60px;opacity:.55;animation:stk-twinkle 7s ease-in-out infinite alternate}
@keyframes stk-twinkle{from{opacity:.2}to{opacity:.6}}
.stk-credit{display:block;margin-top:6px;font:11px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.08em;color:var(--muted);text-decoration:none;opacity:.8}
.stk-credit:hover{color:var(--acc);opacity:1}
.stk-deps{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:8px;font:11px/1.5 "Cascadia Mono",Consolas,monospace;color:var(--muted)}
.stk-deps span{white-space:nowrap}
.stk-deps .ok{color:var(--acc)}
.stk-deps .off{color:var(--muted);opacity:.8}
.stk-deps .bad{color:#ff6b5e}
.stk-hint a{color:color-mix(in srgb,var(--acc) 55%,#fff)}
.stk-pair code{user-select:all;word-break:break-all;color:var(--acc)}
.stk-splash{position:fixed;inset:0;z-index:30;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:var(--bg);pointer-events:none;animation:stk-splash 3.4s ease forwards}
.stk-splash{background:radial-gradient(ellipse at 50% 42%,var(--night),var(--bg) 70%)}
.stk-splash img{filter:drop-shadow(0 0 34px color-mix(in srgb,var(--acc) 55%,transparent));animation:stk-arrive .9s cubic-bezier(.2,.8,.2,1) both}
@keyframes stk-arrive{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}
.stk-splash .stk-brand{font-size:22px;margin-left:.42em}
.stk-splash .stk-url{text-transform:none;letter-spacing:.1em}
@keyframes stk-splash{0%,75%{opacity:1}100%{opacity:0;visibility:hidden}}
@media (prefers-reduced-motion:reduce){.stk-splash img{animation:none}}
.stk-top{position:relative;display:flex;justify-content:space-between;align-items:center;padding:18px 24px}
.stk-brand{font:600 20px/1 "Cascadia Mono",Consolas,ui-monospace,monospace;letter-spacing:.42em;color:var(--acc);text-shadow:0 0 14px color-mix(in srgb,var(--acc) 60%,transparent)}
.stk-sub{margin-top:6px;font:12px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.2em;text-transform:uppercase;color:var(--muted)}
.stk-top-right{display:flex;align-items:center;gap:10px}
.stk-clock{display:flex;flex-direction:column;align-items:flex-end;margin-right:8px;font-family:"Cascadia Mono",Consolas,monospace}
.stk-clock span{font-size:22px;letter-spacing:.06em}
.stk-clock small{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.15em}
/* Blue keeps "this PC answers" distinct from the accent red used for actions;
   green is a reachable cloud, amber is both (cloud first, local behind it). */
.stk-mode{--mode:#7aa2ff;padding:6px 10px;border:1px solid color-mix(in srgb,var(--mode) 55%,transparent);
  border-radius:999px;background:color-mix(in srgb,var(--mode) 12%,transparent);color:var(--mode);
  font:600 11px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.18em;text-transform:uppercase;white-space:nowrap}
.stk-mode-hybrid{--mode:#f0b429}
.stk-mode-cloud{--mode:#4ade80}
.stk-icon{display:grid;place-items:center;width:44px;height:44px;border:1px solid var(--line);border-radius:10px;background:transparent;color:var(--text);cursor:pointer;transition:background .2s,border-color .2s}
.stk-icon:hover:not(:disabled){background:color-mix(in srgb,var(--acc) 14%,transparent);border-color:var(--acc)}
.stk-icon:disabled{opacity:.4;cursor:default}
.stk button:focus-visible,.stk input:focus-visible,.stk select:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.stk-stage{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:0 24px}
/* One banner, between the header and the stage, only while the server is refusing: it
   names the fix instead of repeating the failure for every poll. It sits in the flow
   rather than on top of the HUD so it can never cover the transcript or the core; the
   stacking context only matters in a window squashed shorter than the core is tall, where
   the core overflows its stage upwards and the message must still be the thing on top.
   Amber, not red: nothing has been lost yet. */
.stk-dead{position:relative;z-index:5;flex:none;align-self:center;margin:2px 24px 0;max-width:min(680px,calc(100% - 48px));
  padding:9px 14px;border:1px solid color-mix(in srgb,#f0b429 55%,transparent);border-radius:10px;
  background:color-mix(in srgb,#f0b429 14%,#12040a);color:var(--text);font-size:13px;text-align:center}
.stk-dead b{color:#f0b429}
.stk-dead code{margin-left:4px;padding:1px 5px;border-radius:5px;background:rgba(0,0,0,.35);font:12px "Cascadia Mono",Consolas,monospace}
.stk-panel{display:flex;flex-direction:column;min-height:0;padding:14px 16px;border:1px solid var(--line);border-radius:14px;background:linear-gradient(160deg,color-mix(in srgb,var(--acc) 7%,transparent),transparent 45%),var(--panel);backdrop-filter:blur(10px) saturate(1.2);box-shadow:0 10px 40px rgba(0,0,0,.45),inset 0 1px 0 color-mix(in srgb,var(--acc) 18%,transparent);position:relative;transition:padding .3s ease,box-shadow .3s ease}
.stk-panel::before,.stk-panel::after{content:"";position:absolute;width:14px;height:14px;border-color:var(--acc);border-style:solid}
.stk-panel::before{top:-1px;left:-1px;border-width:2px 0 0 2px;border-top-left-radius:14px}
.stk-panel::after{bottom:-1px;right:-1px;border-width:0 2px 2px 0;border-bottom-right-radius:14px}
.stk-panel h2{margin:0 0 12px;font:600 12px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.3em;text-transform:uppercase;color:var(--acc)}
.stk-log{position:absolute;top:8px;left:24px;width:min(340px,27vw);max-height:calc(100% - 16px)}
.stk-right{position:absolute;top:8px;right:24px;bottom:8px;width:min(320px,26vw);display:flex;flex-direction:column;gap:12px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none;padding-bottom:8px;mask-image:linear-gradient(#000 calc(100% - 24px),transparent)}
.stk-right>.stk-panel{flex:none}
.stk-log-body{overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding-right:6px;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.stk-line{flex:none;margin:0;font-size:15px;line-height:1.55}
.stk-line b{display:block;font:600 11px/1.6 "Cascadia Mono",Consolas,monospace;letter-spacing:.2em;text-transform:uppercase;color:var(--muted)}
.stk-stark b{color:var(--acc)}
.stk-system{color:#ffd9a8;font-size:13px}
.stk-hint{margin:0;color:var(--muted);font-size:14px}
.stk-dots{animation:stk-blink 1s steps(2) infinite}
.stk-sys{flex:none}
.stk-sys dd{font-size:12px}
.stk-sys dl{display:grid;grid-template-columns:auto 1fr;gap:5px 12px;margin:12px 0 0;padding-top:10px;border-top:1px solid var(--line);font-size:13px}
.stk-sys dt{color:var(--muted);font:11px/1.7 "Cascadia Mono",Consolas,monospace;letter-spacing:.14em;text-transform:uppercase}
.stk-sys dd{margin:0;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stk-sev-row{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 10px}
.stk-sev{font:600 10px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.08em;text-transform:uppercase;padding:4px 7px;border-radius:6px;border:1px solid currentColor;white-space:nowrap}
.stk-finds{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:7px;max-height:200px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.stk-find{flex:none;display:grid;grid-template-columns:10px 1fr auto;align-items:center;gap:8px;font-size:12px}
.stk-find-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stk-find-target{color:var(--muted);font:11px/1.4 "Cascadia Mono",Consolas,monospace;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stk-sev-dot{width:9px;height:9px;border-radius:50%;background:currentColor;box-shadow:0 0 8px currentColor}
.stk-sev-critical{color:#ff3b3b}
.stk-sev-high{color:#ff6b3d}
.stk-sev-medium{color:#ffb13d}
.stk-sev-low{color:#ffe14d}
.stk-sev-info{color:#8fb9c9}
.stk-core-wrap{display:flex;flex-direction:column;align-items:center;gap:14px}
.stk-core{position:relative;width:min(56vh,46vw,520px);aspect-ratio:1;padding:0;border:0;border-radius:50%;background:none;cursor:pointer}
.stk-rings{position:absolute;inset:0;width:100%;height:100%;fill:none;stroke:var(--acc);overflow:visible;filter:drop-shadow(0 0 6px color-mix(in srgb,var(--acc) 55%,transparent))}
.stk-rings g{transform-origin:200px 200px;will-change:transform}
.stk-canvas{position:absolute;inset:0;width:100%;height:100%}
.stk-humanoid{position:absolute;inset:0;z-index:0;pointer-events:none}
.stk-mode-pills{display:flex;gap:10px;flex-wrap:wrap;justify-content:center}
.stk-vis-pill{display:inline-flex;align-items:center;gap:8px;padding:9px 18px;border-radius:999px;border:1px solid var(--acc);
  background:rgba(0,0,0,.45);color:#fff;font:600 13px/1 inherit;letter-spacing:.08em;text-transform:uppercase;cursor:pointer}
.stk-vis-pill:hover,.stk-vis-pill.stk-on{background:var(--acc);box-shadow:0 0 18px var(--acc)}
.stk-icon-on{color:#fff;background:var(--acc)}
.stk-vision-full{background:transparent}
.stk-vision-full .stk-grid,.stk-vision-full .stk-humanoid{display:none}
.stk-vision-full .stk-stage{pointer-events:none;flex-direction:column;justify-content:flex-end;gap:14px;padding-bottom:14px}
.stk-vision-full .stk-stage>*{pointer-events:auto}
.stk-vision-full .stk-core,.stk-vision-full .stk-panel,.stk-vision-full .stk-right,.stk-vision-full .stk-live,.stk-vision-full .stk-credit,.stk-vision-full .stk-sub{display:none}
.stk-vision-full .stk-stage .stk-core-wrap{align-self:center;margin-bottom:6px}
.stk-vision-full .stk-status{background:rgba(0,0,0,.55);padding:6px 12px;border-radius:999px}
.stk-vision-full .stk-captions{pointer-events:none}
.stk-vision-full .stk-vis-help{bottom:104px}
.stk-vision-mini>:not(.stk-vis){display:none!important}
.stk-captions{z-index:2;width:min(760px,86vw);display:flex;flex-direction:column;gap:6px;align-items:center;
  pointer-events:none;text-align:center}
.stk-cap{margin:0;padding:8px 14px;border-radius:12px;background:rgba(0,0,0,.62);color:#fff;font-size:17px;line-height:1.4;
  max-height:5.6em;overflow:hidden;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical}
.stk-cap-user{font-size:14px;color:rgba(255,255,255,.75)}
.stk-humanoid iframe{width:100%;height:100%;border:0;display:block}
.stk-look-humanoid .stk-grid{display:none}
.stk-look-humanoid .stk-core{display:none}

.stk-look-humanoid .stk-core-wrap{align-self:end;margin-bottom:6px}

.stk-look-humanoid{background:#020103;--panel:rgba(6,2,10,.28)}
.stk-look-humanoid iframe{filter:hue-rotate(28deg)}
.stk-top{z-index:2}
.stk-stage,.stk-bar{z-index:1}
.stk-fold{display:flex;align-items:center;gap:10px;width:100%;min-height:28px;padding:0;border:0;background:none;color:var(--acc);cursor:pointer;font:inherit;text-align:left}
.stk-fold h2{margin:0!important}
.stk-fold h2{flex:none}
.stk-chev{margin-left:auto;flex:none;color:var(--muted);transition:transform .35s cubic-bezier(.2,.8,.2,1)}
.stk-folded .stk-chev{transform:rotate(-90deg)}
.stk-fold:hover .stk-chev{color:var(--acc)}
.stk-sum{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:12px;animation:stk-fade .35s ease}
.stk-sum-meters{display:flex;gap:10px;justify-content:flex-end}
.stk-body{display:grid;grid-template-rows:minmax(0,1fr);flex:1;min-height:0;opacity:1;margin-top:12px;transition:grid-template-rows .4s cubic-bezier(.2,.8,.2,1),opacity .3s ease,margin-top .4s ease}
.stk-body>*{min-height:0;overflow:hidden}
.stk-body>.stk-log-body{overflow-y:auto}
.stk-folded .stk-body{grid-template-rows:minmax(0,0fr);opacity:0;margin-top:0}
.stk-meters{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px}
.stk-meter:has(svg){grid-column:1/-1}
.stk-meter{display:grid;grid-template-columns:1fr auto;gap:5px 10px;align-items:baseline}
.stk-meter span{font:11px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.14em;text-transform:uppercase;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stk-meter b{font:600 12px/1 "Cascadia Mono",Consolas,monospace;color:var(--text);font-variant-numeric:tabular-nums}
.stk-track{grid-column:1/-1;position:relative;height:6px;border-radius:3px;background:color-mix(in srgb,var(--acc) 12%,transparent);overflow:hidden}
.stk-track::before{content:"";position:absolute;inset:0 auto 0 0;width:var(--v);border-radius:3px;background:linear-gradient(90deg,color-mix(in srgb,var(--acc) 55%,transparent),var(--acc));box-shadow:0 0 10px var(--acc);transition:width .8s cubic-bezier(.2,.8,.2,1)}
.stk-meter:has(svg) .stk-track{height:22px;background:color-mix(in srgb,var(--acc) 8%,transparent)}
.stk-meter:has(svg) .stk-track::before{display:none}
.stk-track svg{position:absolute;inset:0;width:100%;height:100%;fill:none;stroke:var(--acc);stroke-width:1.2;vector-effect:non-scaling-stroke;filter:drop-shadow(0 0 3px var(--acc))}
.stk-hot b{color:#ffcf6b}
.stk-health{display:grid;grid-template-columns:64px 1fr;gap:12px;align-items:center;margin:14px 0 0;padding-top:12px;border-top:1px solid var(--line)}
.stk-health .stk-meters{grid-template-columns:1fr;gap:6px}
.stk-health .stk-meter{grid-template-columns:92px 1fr 36px;align-items:center;gap:8px}
.stk-health .stk-meter span{grid-column:1;grid-row:1;letter-spacing:.04em}
.stk-health .stk-meter b{grid-column:3;grid-row:1;text-align:right;font-size:11px}
.stk-health .stk-track{grid-column:2;grid-row:1;height:4px}

.stk-ring{position:relative;width:64px;aspect-ratio:1;display:grid;place-items:center;align-content:center}
.stk-ring svg{position:absolute;inset:0;transform:rotate(-90deg);fill:none;stroke-width:6}
.stk-ring .bg{stroke:color-mix(in srgb,var(--acc) 14%,transparent)}
.stk-ring .fg{stroke:var(--acc);stroke-linecap:round;filter:drop-shadow(0 0 5px var(--acc));transition:stroke-dasharray 1s cubic-bezier(.2,.8,.2,1)}
.stk-ring.stk-hot .fg{stroke:#ffb13d;filter:drop-shadow(0 0 5px #ffb13d)}
.stk-ring b{font:600 17px/1 "Cascadia Mono",Consolas,monospace;color:var(--text)}
.stk-ring small{font-size:11px;color:var(--muted)}
.stk-ring span{font:8px/1.6 "Cascadia Mono",Consolas,monospace;letter-spacing:.2em;text-transform:uppercase;color:var(--muted)}
.stk-checks{list-style:none;margin:12px 0 0;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:5px 10px;max-height:190px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.stk-checks li{display:flex;gap:6px;align-items:center;min-width:0;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;animation:stk-fade .35s ease}
.stk-checks li span{flex:none;width:14px;height:14px;display:grid;place-items:center;border-radius:50%;font-size:9px;color:#06110a;background:#5fe08a;box-shadow:0 0 6px #5fe08a}
.stk-checks li.bad{color:var(--text)}
.stk-checks li.bad span{background:#ff3b3b;color:#fff;box-shadow:0 0 6px #ff3b3b}
.stk-test-passed{color:#5fe08a}
.stk-now .stk-sum{display:flex;align-items:center;gap:7px;color:var(--text)}
.stk-pulse{flex:none;width:7px;height:7px;border-radius:50%;background:var(--muted)}
.stk-pulse-listening,.stk-pulse-thinking,.stk-pulse-speaking{background:var(--acc);box-shadow:0 0 8px var(--acc);animation:stk-blink 1.1s ease-in-out infinite}
@keyframes stk-blink{50%{opacity:.35}}
.stk-activity{margin:0 0 10px;padding:8px 10px;border-left:2px solid var(--acc);background:color-mix(in srgb,var(--acc) 8%,transparent);font-size:12px;line-height:1.5}
.stk-feed{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;max-height:200px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.stk-feed li{flex:none;display:grid;grid-template-columns:1fr auto;gap:2px 8px;padding-left:10px;border-left:1px solid var(--line);animation:stk-fade .35s ease}
.stk-feed li:first-child{border-left-color:var(--acc)}
.stk-feed b{font:600 11px/1.4 "Cascadia Mono",Consolas,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--acc)}
.stk-feed time{font:10px/1.4 "Cascadia Mono",Consolas,monospace;color:var(--muted)}
.stk-feed span{grid-column:1/-1;font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stk-test-failed{color:#ff6b6b}

.stk-hot .stk-track::before{background:linear-gradient(90deg,#ff9a3d,#ffcf6b);box-shadow:0 0 10px #ffb13d}
.stk-mini{display:flex;flex-direction:column;gap:3px;width:42px}
.stk-mini i{font:600 9px/1 "Cascadia Mono",Consolas,monospace;font-style:normal;letter-spacing:.12em;color:var(--muted)}
.stk-mini b{position:relative;height:4px;border-radius:2px;background:color-mix(in srgb,var(--acc) 14%,transparent);overflow:hidden}
.stk-mini b::before{content:"";position:absolute;inset:0 auto 0 0;width:var(--v);background:var(--acc);box-shadow:0 0 6px var(--acc);transition:width .8s ease}
.stk-hot.stk-mini b::before{background:#ffb13d}
@keyframes stk-fade{from{opacity:0;transform:translateY(-2px)}to{opacity:1;transform:none}}
.stk-folded{padding:10px 14px}
.stk-folded:hover{box-shadow:0 10px 40px rgba(0,0,0,.45),0 0 0 1px color-mix(in srgb,var(--acc) 40%,transparent)}
.r1{animation:stk-rot 120s linear infinite}
.r2{animation:stk-rot 40s linear infinite reverse}
.r3{animation:stk-rot 70s linear infinite}
.r4{animation:stk-rot 22s linear infinite reverse}
.r5{animation:stk-rot 30s linear infinite}
.stk-spin{opacity:0;transition:opacity .3s}
.stk-thinking .stk-spin{opacity:1;animation:stk-rot 1.1s linear infinite}
.stk-thinking .r2,.stk-thinking .r4{animation-duration:6s}
.stk-idle .stk-rings{opacity:.34}
.stk-me{display:flex;align-items:center;gap:14px}
.stk-me>img{filter:drop-shadow(0 0 14px color-mix(in srgb,var(--acc) 40%,transparent))}
.stk-hi{margin-top:4px;font:600 17px/1.3 "Segoe UI Variable Display","Segoe UI","Nirmala UI",sans-serif;color:var(--text)}
.stk-right>.stk-brains{order:-2}.stk-right>.stk-grow{order:-1}.stk-right>.stk-sys{order:1}
.stk-brains ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}
.stk-brains li{display:grid;grid-template-columns:8px 1fr auto;column-gap:10px;align-items:baseline;padding:7px 9px;border-radius:9px}
.stk-brains li::before{content:"";width:7px;height:7px;border-radius:50%;background:#5fd38a;align-self:center}
.stk-brains li.off{opacity:.6}.stk-brains li.off::before{background:var(--muted)}
.stk-brains li.on{background:color-mix(in srgb,var(--acc) 16%,transparent)}
.stk-brains li.on::before{background:var(--acc);box-shadow:0 0 8px var(--acc)}
.stk-brains li b{font-size:14px;color:var(--text)}
.stk-brains li small{grid-column:3;grid-row:1;white-space:nowrap;color:var(--muted);font-size:11px}
.stk-brains li span{grid-column:2/4;grid-row:2;color:var(--muted);font-size:12px}
.stk-quick{position:relative;z-index:1;display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin:0 auto 10px;padding:0 16px}
.stk-quick button{min-height:32px;padding:0 13px;border:1px solid var(--line);border-radius:999px;background:var(--panel);color:var(--muted);font:13px/1 inherit;cursor:pointer;transition:color .15s,border-color .15s}
.stk-quick button:hover,.stk-quick button:focus-visible{color:var(--text);border-color:var(--acc)}
@media (max-height:680px){.stk-quick{display:none}}
.stk-petals{fill:color-mix(in srgb,var(--acc) 14%,transparent)}
.stk-listening .stk-petals{fill:color-mix(in srgb,var(--acc) 42%,transparent)}
.stk-tally{list-style:none;display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:0 0 10px;padding:0;color:var(--muted);font-size:12px}
.stk-tally b{display:block;font:600 24px/1.2 "Segoe UI Variable Display","Segoe UI",sans-serif;color:var(--text)}
.stk-grow dl{display:grid;grid-template-columns:auto 1fr;gap:5px 12px;margin:10px 0 0;padding-top:10px;border-top:1px solid var(--line);font-size:12px}
.stk-grow dt{color:var(--muted)}.stk-grow dd{margin:0;text-align:right}
.stk-rings{transition:opacity .4s;opacity:.6}
.stk-status{display:flex;align-items:center;gap:10px;font:600 13px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.35em;text-transform:uppercase;color:var(--acc)}
.stk-answer{width:min(720px,88vw);max-height:26vh;overflow-y:auto;text-align:center;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.stk-answer small{display:block;margin-bottom:8px;color:var(--muted);font-size:14px}
.stk-answer p{margin:0;font-size:clamp(17px,1.5vw,21px);line-height:1.5;white-space:pre-wrap;text-wrap:pretty}
.stk-told .stk-core{width:min(36vh,40vw,380px)}
.stk-told .stk-live:empty{display:none}
.stk-tabs{display:grid;grid-template-columns:repeat(4,auto);gap:4px;padding:4px;border:1px solid var(--line);border-radius:12px;position:sticky;top:0;z-index:1;background:#0d0716}
.stk-tabs button{min-height:40px;padding:0 6px;border:0;border-radius:9px;background:none;color:var(--muted);font:600 13px/1 inherit;cursor:pointer}
.stk-tabs button:hover{color:var(--text)}
.stk-tabs button[aria-selected=true]{background:color-mix(in srgb,var(--acc) 22%,transparent);color:var(--text)}
.stk-links{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.stk-skills{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.stk-skills button{width:100%;padding:10px 12px;text-align:left;border:1px solid var(--line);border-radius:10px;background:transparent;color:var(--text);cursor:pointer;font:inherit}
.stk-skills button:hover{border-color:var(--acc)}
.stk-skills b{display:block;font-size:14px;text-transform:capitalize}
.stk-skills span{color:var(--muted);font-size:12.5px;line-height:1.4}
.stk-live{min-height:1.6em;max-width:min(560px,80vw);margin:0;text-align:center;font-size:17px;color:var(--text);opacity:.9}
.stk-dot{width:8px;height:8px;border-radius:50%;background:var(--acc);box-shadow:0 0 10px var(--acc)}
.stk-listening .stk-dot,.stk-speaking .stk-dot{animation:stk-blink 1.2s ease-in-out infinite}
.stk-bar{position:relative;display:flex;gap:10px;align-items:center;width:min(760px,calc(100% - 32px));margin:0 auto 22px;padding:8px;border:1px solid var(--line);border-radius:16px;background:var(--panel);backdrop-filter:blur(6px)}
.stk-tools{position:absolute;bottom:calc(100% + 8px);left:0;right:0;max-height:min(420px,50vh);overflow-y:auto;padding:10px 14px;border:1px solid var(--line);border-radius:14px;background:#0d0716;z-index:9;text-align:left}
.stk-tools h3{margin:10px 0 4px;font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:var(--acc)}
.stk-tools section>div{display:flex;align-items:center;gap:10px}
.stk-tools section>div>button{flex:1;min-width:0;display:flex;gap:10px;align-items:baseline;padding:6px 4px;border:0;background:transparent;color:var(--text);text-align:left;cursor:pointer}
.stk-tools section>div>button:hover:not(:disabled),.stk-tools section>div>button:focus-visible{background:var(--panel)}
.stk-tools b{flex:none;font-size:13px}
.stk-tools span{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px;color:var(--muted)}
.stk-tools .off{opacity:.45}
.stk-tools input[type=checkbox]{flex:none;width:16px;height:16px}
.stk-bar input{flex:1;min-width:0;height:44px;padding:0 12px;border:0;background:transparent;color:var(--text);font:16px/1 inherit}
.stk-bar input::placeholder{color:var(--muted)}
.stk-bar input:focus-visible{outline:none}
.stk-bar:focus-within{border-color:var(--acc)}
.stk-mic{display:grid;place-items:center;width:48px;height:48px;border-radius:12px;border:1px solid var(--line);background:transparent;color:var(--muted);cursor:pointer;transition:all .2s}
.stk-mic.on{background:var(--acc);color:#001018;border-color:var(--acc);box-shadow:0 0 18px color-mix(in srgb,var(--acc) 60%,transparent)}
.stk-scrim{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;justify-content:flex-end;z-index:10;animation:stk-fade .2s ease-out}
.stk-drawer{width:min(380px,100%);height:100%;overflow-y:auto;display:flex;flex-direction:column;gap:18px;padding:20px 22px;background:#0d0716;border-left:1px solid var(--line);animation:stk-slide .25s ease-out}
.stk-drawer-head{display:flex;justify-content:space-between;align-items:center}
.stk-actions{width:min(520px,100%)}
.stk-actions ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.stk-actions li{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;font-size:13px;line-height:1.45;color:var(--muted);overflow-wrap:anywhere}
.stk-actions li div{display:flex;justify-content:space-between;gap:8px}
.stk-actions b{color:var(--acc);font-weight:600}
.stk-actions time{font-size:12px}
.stk-actions code{font:12px/1.4 "Cascadia Mono",Consolas,monospace;color:var(--text,#cfe)}
.stk-drawer>*,.stk-drawer label>*,.stk-drawer .stk-tip>*{min-width:0;max-width:100%}
.stk-drawer h2{margin:0;font:600 13px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.3em;text-transform:uppercase;color:var(--acc)}
.stk-drawer label,.stk-drawer fieldset{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;border:0;font-size:14px;color:var(--muted)}
.stk-drawer legend{margin-bottom:8px}
.stk-drawer output{float:right;color:var(--text)}
.stk-drawer select,.stk-drawer label>input:is(:not([type]),[type=email],[type=password]){height:44px;padding:0 10px;border:1px solid var(--line);border-radius:10px;background:#170d26;color:var(--text);font-size:15px}
.stk-drawer input[type=range]{accent-color:var(--acc);height:28px}
.stk-check{flex-direction:row!important;align-items:center;gap:12px!important;min-height:44px;color:var(--text)!important}
.stk-check input{width:20px;height:20px;accent-color:var(--acc)}
.stk-swatches{display:flex;gap:12px}
.stk-swatches button{width:44px;height:44px;border-radius:50%;border:2px solid transparent;background:var(--sw);cursor:pointer;box-shadow:0 0 12px color-mix(in srgb,var(--sw) 50%,transparent)}
.stk-swatches button.on{border-color:#fff}
.stk-reset{height:44px;padding:0 14px;border:1px solid var(--line);border-radius:10px;background:transparent;color:var(--muted);cursor:pointer}
.stk-reset:hover{color:var(--text);border-color:var(--acc)}
.stk-tour-scrim{justify-content:center;align-items:center;z-index:20;background:rgba(0,0,0,.6)}
.stk-tour{width:min(560px,calc(100% - 32px));max-height:calc(100% - 48px);overflow-y:auto;gap:12px;padding:24px 28px;font-size:15px;line-height:1.55;color:var(--text)}
.stk-tour h2{margin:0;font:600 15px/1.2 "Cascadia Mono",Consolas,monospace;letter-spacing:.25em;text-transform:uppercase;color:var(--acc)}
.stk-tour p,.stk-tour ul{margin:0;color:var(--muted)}
.stk-tour ul{padding-left:20px;display:flex;flex-direction:column;gap:6px}
.stk-tour b{color:var(--text)}
.stk-tour kbd{padding:1px 6px;border:1px solid var(--line);border-radius:4px;font:12px "Cascadia Mono",Consolas,monospace}
.stk-tour-dots{display:flex;gap:6px}
.stk-tour-dots span{width:24px;height:4px;border-radius:2px;background:var(--line)}
.stk-tour-dots .done{background:color-mix(in srgb,var(--acc) 50%,transparent)}
.stk-tour-dots .on{background:var(--acc)}
.stk-tour-count{color:var(--muted);font-size:12px;letter-spacing:.08em}
.stk-tour-foot{display:flex;gap:10px;margin-top:8px}
.stk-tour-foot span{flex:1}
.stk-tour .stk-reset{padding:0 18px}
.stk-go{border-color:var(--acc)!important;color:var(--text)!important;background:color-mix(in srgb,var(--acc) 18%,transparent)!important}
.stk-go:disabled{opacity:.4;cursor:default}
.stk-skills{margin:0;display:flex;flex-direction:column;gap:8px}
.stk-skills div{display:grid;grid-template-columns:130px 1fr;gap:12px}
.stk-skills dt{color:var(--acc);font:600 12px/1.6 "Cascadia Mono",Consolas,monospace;letter-spacing:.06em;text-transform:uppercase}
.stk-skills dd{margin:0;color:var(--muted);font-size:14px;line-height:1.45}
.stk-skills small{display:block;color:var(--text);font-size:13px}
.stk-voice{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.stk-voice li{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:10px}
.stk-voice li.next{border-color:color-mix(in srgb,var(--acc) 60%,transparent)}
.stk-voice li.rec{border-color:var(--acc);box-shadow:0 0 16px color-mix(in srgb,var(--acc) 35%,transparent)}
.stk-voice li.ok .stk-icon{color:#4ade80}
.stk-tip{position:relative;display:inline-flex}
.stk-tip-bubble{position:absolute;z-index:60;left:50%;bottom:calc(100% + 10px);transform:translateX(-50%) translateY(4px);width:max-content;max-width:260px;padding:8px 12px;border:1px solid var(--acc);border-radius:9px;background:#0a0305;color:var(--text);font:13px/1.4 "Segoe UI Variable","Segoe UI",system-ui,sans-serif;font-weight:400;letter-spacing:0;text-transform:none;text-align:left;white-space:normal;pointer-events:none;opacity:0;visibility:hidden;transition:opacity .15s ease,transform .15s ease,visibility .15s;box-shadow:0 8px 26px rgba(0,0,0,.55)}
.stk-tip:hover>.stk-tip-bubble,.stk-tip:has(:focus-visible)>.stk-tip-bubble{opacity:1;visibility:visible;transform:translateX(-50%) translateY(0)}
.stk-tip-bottom>.stk-tip-bubble{top:calc(100% + 10px);bottom:auto;transform:translateX(-50%) translateY(-4px)}
.stk-tip-bottom:hover>.stk-tip-bubble,.stk-tip-bottom:has(:focus-visible)>.stk-tip-bubble{transform:translateX(-50%) translateY(0)}
.stk-tip-left>.stk-tip-bubble{left:auto;right:calc(100% + 10px);top:50%;bottom:auto;transform:translateX(4px) translateY(-50%)}
.stk-tip-left:hover>.stk-tip-bubble,.stk-tip-left:has(:focus-visible)>.stk-tip-bubble{transform:translateX(0) translateY(-50%)}
.stk-tip-right>.stk-tip-bubble{left:calc(100% + 10px);top:50%;bottom:auto;transform:translateX(-4px) translateY(-50%)}
.stk-tip-right:hover>.stk-tip-bubble,.stk-tip-right:has(:focus-visible)>.stk-tip-bubble{transform:translateX(0) translateY(-50%)}
.stk-drawer label{position:relative}
.stk-drawer .stk-tip{display:flex;flex-direction:column;gap:8px;position:static}
.stk-drawer .stk-check .stk-tip{flex-direction:row;align-items:center;gap:12px}
.stk-drawer .stk-tip-bubble{max-width:240px}
.stk-voice-line{flex:1;min-width:0;color:var(--text)}
.stk-voice-rec{width:100%;color:var(--acc);animation:stk-blink 1s infinite}
.stk-voice-actions{display:flex;gap:10px}
.stk-voice-wait{margin:0;color:var(--muted);font-size:14px;line-height:1.45}
.stk-voice-status{min-height:1.5em;color:var(--text)!important}
/* The error panel is written against the app's theme tokens, which follow the OS
   theme; on the always-dark HUD that is black text on black in light mode. Inside
   .stk it reads the page's own colours instead. */
.stk .stk-error{--color-text:var(--text);--color-text-secondary:var(--muted);--color-bg-tertiary:rgba(0,0,0,.45);--color-border:var(--line)}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
@keyframes stk-rot{to{transform:rotate(360deg)}}
@keyframes stk-blink{50%{opacity:.35}}
@keyframes stk-fade{from{opacity:0}}
@keyframes stk-slide{from{transform:translateX(30px);opacity:0}}
@media (max-width:1023px){
  .stk-stage{flex-direction:column;padding:0 16px;gap:8px}
  .stk-right{display:none}
  .stk-log{position:static;order:2;width:100%;max-height:28vh}
  .stk-core{width:min(70vw,46vh)}
  .stk-clock{display:none}
}
@media (prefers-reduced-motion:reduce){
  .stk-rings g,.stk-dots,.stk-dot{animation:none!important}
  .stk-scrim,.stk-drawer{animation:none}
}
`;
