import { ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { authHeaders } from '../lib/api';
import { hub } from '../lib/phone';

/** What /v1/stark/growth answers: who Stark is and how he is coming along. */
export type GrowthInfo = {
  greeting: string;
  creator: string;
  learning: { on: boolean; about_you: number; topics: number; lessons: number; today: number; today_topics: string[] };
  voice: { on: boolean; speaking: boolean; seconds: number; needed: number; progress: number };
  backup: string | null;
};

export function useGrowth() {
  const [info, setInfo] = useState<GrowthInfo | null>(null);
  const load = useCallback(
    () =>
      fetch(hub() + '/v1/stark/growth', { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((g) => g && setInfo(g))
        .catch(() => undefined),
    [],
  );
  useEffect(() => {
    void load();
    const id = window.setInterval(load, 60_000);
    return () => clearInterval(id);
  }, [load]);
  return [info, load] as const;
}

export type Brain = { role: 'talk' | 'code' | 'think'; model: string; for: string; ready: boolean };
const ROLE = { talk: 'Talker', code: 'Coder', think: 'Thinker' };

export function useBrains(): Brain[] {
  const [brains, setBrains] = useState<Brain[]>([]);
  useEffect(() => {
    const load = () =>
      void fetch(hub() + '/v1/stark/brains', { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((g) => g && setBrains(g.brains))
        .catch(() => undefined);
    load();
    const id = window.setInterval(load, 60_000);
    return () => clearInterval(id);
  }, []);
  return brains;
}

/** The open-source models he thinks with, and which one answered last. */
export function BrainsPanel({ brains, last, folded, onFold }: { brains: Brain[]; last?: string; folded: boolean; onFold: () => void }) {
  if (!brains.length) return null;
  const now = brains.find((b) => b.model === last);
  return (
    <aside className={`stk-panel stk-brains ${folded ? 'stk-folded' : ''}`} aria-label="Stark's brains">
      <button className="stk-fold" onClick={onFold} aria-expanded={!folded}>
        <h2>Brains</h2>
        <span className="stk-sum">{now ? `${ROLE[now.role]} answered last` : `${brains.filter((b) => b.ready).length} ready`}</span>
        <ChevronDown className="stk-chev" size={16} aria-hidden />
      </button>
      <div className="stk-body" inert={folded}>
        <ul>
          {brains.map((b) => (
            <li key={b.role} className={b === now ? 'on' : b.ready ? '' : 'off'}>
              <b>{ROLE[b.role]}</b>
              <span>{b.ready ? b.for : 'not downloaded yet'}</span>
              <small>{b.model}</small>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

/** Things to tap when you don't know what to say. The last ones only start the sentence. */
export const QUICK: Array<{ label: string; ask?: string; start?: string }> = [
  { label: 'Plan my day', ask: 'Plan my day' },
  { label: 'Read my screen', ask: 'What is on my screen?' },
  { label: 'What did you learn today?', ask: 'What did you learn today?' },
  { label: 'Think hard about…', start: 'Think hard about ' },
  { label: 'Write code…', start: 'Write a python script that ' },
];

/** "Good evening, Badal". */
export function hello(name: string, hour = new Date().getHours()): string {
  const part = hour < 5 ? 'night' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
  return part === 'night' ? `Still up, ${name}?` : `Good ${part}, ${name}`;
}

/** Where learning the owner's voice stands, in a few words. */
export function voiceWord(v: GrowthInfo['voice']): string {
  if (!v.on) return 'His own';
  return v.speaking ? `Yours, ${v.progress}% learned` : `Listening, ${Math.min(v.seconds, v.needed)} of ${v.needed} s`;
}

export function GrowthPanel({ info, folded, onFold }: { info: GrowthInfo | null; folded: boolean; onFold: () => void }) {
  if (!info) return null;
  const { learning: l, voice } = info;
  return (
    <aside className={`stk-panel stk-grow ${folded ? 'stk-folded' : ''}`} aria-label="What Stark has learned">
      <button className="stk-fold" onClick={onFold} aria-expanded={!folded}>
        <h2>Growing</h2>
        <span className="stk-sum">{l.on ? `${l.today} new today` : 'Learning is off'}</span>
        <ChevronDown className="stk-chev" size={16} aria-hidden />
      </button>
      <div className="stk-body" inert={folded}>
        <div>
          <ul className="stk-tally">
            <li><b>{l.topics}</b>topics read</li>
            <li><b>{l.lessons}</b>tasks learned</li>
            <li><b>{l.about_you}</b>about you</li>
          </ul>
          {l.today_topics.length > 0 && <p className="stk-hint">Read today: {l.today_topics.join(', ')}</p>}
          <dl>
            <dt>Voice</dt>
            <dd>{voiceWord(voice)}</dd>
            <dt>Backup</dt>
            <dd>{info.backup ?? 'none yet'}</dd>
          </dl>
        </div>
      </div>
    </aside>
  );
}

const send = async (path: string, method: string, body?: unknown): Promise<string> => {
  const r = await fetch(hub() + path, {
    method,
    headers: authHeaders(body ? { 'Content-Type': 'application/json' } : {}),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const got = await r.json().catch(() => ({}));
  return r.ok ? (got.said ?? `From now on he starts with: ${got.greeting}`) : (got.detail ?? 'That didn’t work.');
};

/** Settings only the owner gets to change: the greeting, and speaking in the owner's voice. */
export function OwnerSettings({ info, locked, onChange }: { info: GrowthInfo | null; locked: boolean; onChange: () => void }) {
  const [text, setText] = useState('');
  const [said, setSaid] = useState({ greeting: '', voice: '' });
  if (!info) return null;
  const run = (what: 'greeting' | 'voice', job: Promise<string>) =>
    void job
      .catch(() => 'Stark isn’t answering.')
      .then((s) => {
        setSaid((old) => ({ ...old, [what]: s }));
        onChange();
      });
  return (
    <>
      <fieldset>
        <legend>Greeting</legend>
        <p className="stk-hint">When he starts, he says “{info.greeting}”.</p>
        {locked ? (
          <form onSubmit={(e) => (e.preventDefault(), run('greeting', send('/v1/stark/greeting', 'POST', { text })))}>
            <label>
              New greeting
              <input value={text} maxLength={80} onChange={(e) => setText(e.target.value)} placeholder={info.greeting} />
            </label>
            <button className="stk-reset" disabled={!text.trim()}>Change greeting</button>
          </form>
        ) : (
          <p className="stk-hint">Only the owner can change it: turn on Owner lock first.</p>
        )}
        <p className="stk-hint" role="status">{said.greeting}</p>
      </fieldset>
      <fieldset>
        <legend>Speak like me</legend>
        <label className="stk-check">
          <input type="checkbox" checked={info.voice.on} onChange={(e) => run('voice', send('/v1/stark/voice/mine', 'POST', { on: e.target.checked }))} />
          Learn my voice and speak with it
        </label>
        <p className="stk-hint">
          Now: {voiceWord(info.voice)}. While you talk he keeps clear samples of your voice only, on this PC only.
        </p>
        <button className="stk-reset" disabled={!info.voice.seconds} onClick={() => run('voice', send('/v1/stark/voice/mine', 'DELETE'))}>
          Delete my voice samples
        </button>
        <p className="stk-hint" role="status">{said.voice}</p>
      </fieldset>
    </>
  );
}

type Linked = { gmail: boolean; workflows: string[]; skills: { name: string; about: string }[] };

/** Settings: connect Gmail and outside workflows. What is typed here goes only to the
 *  server on this PC, which never sends an address or a password back. */
export function Connections() {
  const [linked, setLinked] = useState<Linked | null>(null);
  const [mail, setMail] = useState({ address: '', password: '' });
  const [flow, setFlow] = useState({ name: '', url: '' });
  const [said, setSaid] = useState('');
  const load = () =>
    fetch(hub() + '/v1/stark/connections', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setLinked(d))
      .catch(() => undefined);
  useEffect(() => void load(), []);
  if (!linked) return null;
  const run = async (path: string, method: string, body: unknown, done: string) => {
    setSaid('One moment…');
    try {
      const r = await fetch(`${hub()}/v1/stark/connections/${path}`, {
        method,
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return setSaid(typeof d.detail === 'string' ? d.detail : 'That didn’t work.');
      setSaid(done);
      setMail({ address: '', password: '' });
      setFlow({ name: '', url: '' });
      await load();
    } catch {
      setSaid('Stark isn’t answering.');
    }
  };
  return (
    <fieldset>
      <legend>Connections</legend>
      {linked.gmail ? (
        <p className="stk-hint">
          Gmail is connected. Mail is sent only after your yes.{' '}
          <button type="button" className="stk-reset" onClick={() => void run('gmail', 'DELETE', null, 'Gmail is disconnected.')}>Disconnect</button>
        </p>
      ) : (
        <form onSubmit={(e) => (e.preventDefault(), void run('gmail', 'POST', mail, 'Gmail is connected.'))}>
          <label>
            Gmail address
            <input type="email" autoComplete="off" value={mail.address} onChange={(e) => setMail({ ...mail, address: e.target.value })} />
          </label>
          <label>
            App password (16 letters)
            <input type="password" autoComplete="off" value={mail.password} onChange={(e) => setMail({ ...mail, password: e.target.value })} />
          </label>
          <p className="stk-hint">Make one at myaccount.google.com/apppasswords (needs 2-step verification). Your normal password won’t work.</p>
          <button className="stk-reset" disabled={!mail.address || !mail.password}>Connect Gmail</button>
        </form>
      )}
      <form onSubmit={(e) => (e.preventDefault(), void run('workflow', 'POST', flow, `Connected. Say “run ${flow.name}”.`))}>
        <label>
          Workflow name
          <input value={flow.name} maxLength={40} onChange={(e) => setFlow({ ...flow, name: e.target.value })} placeholder="new order alert" />
        </label>
        <label>
          Webhook address
          <input type="password" autoComplete="off" value={flow.url} onChange={(e) => setFlow({ ...flow, url: e.target.value })} placeholder="https://…" />
        </label>
        <p className="stk-hint">From n8n, Make or Zapier (their “webhook” trigger).</p>
        <button className="stk-reset" disabled={!flow.name.trim() || !flow.url.trim()}>Add workflow</button>
      </form>
      {linked.workflows.map((w) => (
        <p key={w} className="stk-hint">
          {w}{' '}
          <button type="button" className="stk-reset" aria-label={`Remove ${w}`} onClick={() => void run(`workflow?name=${encodeURIComponent(w)}`, 'DELETE', null, `${w} is removed.`)}>Remove</button>
        </p>
      ))}
      <p className="stk-hint" role="status">{said}</p>
    </fieldset>
  );
}

/** Settings: the guides Stark can follow. Picking one starts a request with it. */
export function Skills({ onUse }: { onUse: (name: string) => void }) {
  const [skills, setSkills] = useState<Linked['skills'] | null>(null);
  useEffect(() => {
    fetch(hub() + '/v1/stark/connections', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setSkills(d?.skills ?? []))
      .catch(() => setSkills([]));
  }, []);
  if (!skills) return <p className="stk-hint">Loading…</p>;
  return (
    <>
      <p className="stk-hint">Teach him a new one by saying “learn how I…” and then the steps.</p>
      <ul className="stk-skills">
        {skills.map((s) => (
          <li key={s.name}>
            <button type="button" onClick={() => onUse(s.name)}>
              <b>{s.name.replace(/-/g, ' ')}</b>
              <span>{s.about}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
