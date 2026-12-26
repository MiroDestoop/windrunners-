import './style.css';
import { BOT_LEVELS, chooseAction, crashChance, type BotLevel } from './game/ai';
import { BAZAAR, DICE, FACE_ICON, FACE_TEXT, faceOf } from './game/dice';
import {
  applyAction, crashSave, createGame, currentPlayer, diceCount, drawable, gemsLeft, hullNow, hullPrice, rerollsLeft,
  stormLoad, tally, toGo, whyCant,
} from './game/engine';
import { DRAW_CLIMB, HIGH_HULL_PENALTY, MAX_HULL, MAX_PLAYERS, MIN_PLAYERS } from './game/rules';
import { BOARD_H, BOARD_W, FORK, TRACK, edges, node, onHigh } from './game/track';
import type { Action, Die, DieType, GameState } from './game/types';
import { PROTOCOL, hostRoom, joinRoom, makeCode, type Link, type SeatInfo, type ToGuest, type ToHost } from './online';
import { sfx, soundOn, toggleSound } from './sound';

// ---------- app state ----------

type Screen = 'menu' | 'setup' | 'lobby' | 'game';
type Mode = 'local' | 'host' | 'guest';

interface Seat {
  name: string;
  kind: 'human' | 'bot' | 'remote';
  level: BotLevel;
  /** Online guests: their browser's key, so they get their seat back after a reconnect. */
  key?: string;
  link?: Link<ToGuest> | null;
  /** A guest's seat that a bot took over; the guest gets it back on return. */
  wasRemote?: boolean;
}

let screen: Screen = 'menu';
let mode: Mode = 'local';
/** Seats on this device (local) or in the host's room. */
let seats: Seat[] = [];
/** What a guest knows about the seats. */
let guestSeats: SeatInfo[] = [];
/** My seat online. */
let me = 0;
let game: GameState | null = null;
let roomCode = '';
let closeRoom: (() => void) | null = null;
let hostLink: Link<ToHost> | null = null;
let cancelJoin: (() => void) | null = null;
let leaving = false;
let status = '';
let rerollMode = false;
let botTimer = 0;
let reconnectTimer = 0;
let leaveArmed = 0;

const app = document.getElementById('app')!;
const toastEl = document.getElementById('toast')!;

const NAME_KEY = 'windrunners-name';
const LEVEL_KEY = 'windrunners-level';
const SEAT_KEY = 'windrunners-key';
const JOINED_KEY = 'windrunners-joined';

function myName(): string {
  return localStorage.getItem(NAME_KEY) || 'Pilot';
}

/** Per tab (sessionStorage), so two tabs in one browser are two different guests, and a reload keeps the seat. */
function seatKey(): string {
  let k = sessionStorage.getItem(SEAT_KEY);
  if (!k) {
    k = Math.random().toString(36).slice(2, 10);
    sessionStorage.setItem(SEAT_KEY, k);
  }
  return k;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

let toastTimer = 0;
function toast(msg: string) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2600);
}

// ---------- scaling: the table is designed at 1600×900 ----------

function fit() {
  const s = Math.min(window.innerWidth / 1600, window.innerHeight / 900);
  document.documentElement.style.setProperty('--scale', String(s));
}
window.addEventListener('resize', fit);
fit();

// ---------- who may act ----------

function seatInfos(): SeatInfo[] {
  return seats.map((s, i) => ({
    name: s.name,
    kind: i === 0 && mode === 'host' ? 'host' : s.kind === 'remote' ? 'guest' : s.kind === 'bot' ? 'bot' : 'host',
    online: s.kind !== 'remote' || !!s.link,
  }));
}

function infos(): SeatInfo[] {
  return mode === 'guest' ? guestSeats : seatInfos();
}

function isBotSeat(i: number): boolean {
  return mode === 'guest' ? guestSeats[i]?.kind === 'bot' : seats[i]?.kind === 'bot';
}

/** Can the person at this screen act for the current player? */
function canAct(): boolean {
  if (!game || game.phase === 'done') return false;
  if (mode === 'local') return seats[game.current]?.kind === 'human';
  return game.current === me && !isBotSeat(me);
}

// ---------- applying actions ----------

function dispatch(a: Action) {
  if (!game) return;
  if (mode === 'guest') {
    const why = whyCant(game, a);
    if (why) return fail(why);
    hostLink?.send({ t: 'action', action: a });
    return;
  }
  const r = applyAction(game, a);
  if (!r.ok) return fail(r.error);
  setGame(r.state);
}

function fail(msg: string) {
  sfx.error();
  toast(msg);
}

function setGame(s: GameState) {
  const prev = game;
  game = s;
  if (prev && prev.current !== s.current) rerollMode = false;
  playSounds(prev, s);
  render();
  if (mode === 'host') broadcast();
  scheduleBot();
}

function playSounds(prev: GameState | null, s: GameState) {
  if (!prev) return;
  if (s.phase === 'done' && prev.phase !== 'done') return sfx.win();
  if (s.phase === 'crash' && prev.phase !== 'crash') return sfx.crash();
  if (s.lastMove && s.lastMove.seq !== prev.lastMove?.seq) sfx.move();
  const spent = BAZAAR.some((t) => s.supply[t] < prev.supply[t]) || currentPlayer(s).hull > currentPlayer(prev).hull;
  if (spent) sfx.buy();
  const all = [...s.turn.pool, ...s.turn.kept];
  const old = new Map([...prev.turn.pool, ...prev.turn.kept].map((d) => [d.uid, d.rolls]));
  const rolled = all.filter((d) => old.get(d.uid) !== d.rolls);
  if (rolled.length > 0) sfx.roll(rolled.length);
  const storms = (g: GameState) => tally(g.turn.kept).storms;
  if (prev.current === s.current && storms(s) > storms(prev)) sfx.storm();
  else if (s.turn.kept.length > prev.turn.kept.length && rolled.length === 0) sfx.keep();
  if (prev.current !== s.current && canAct()) sfx.turn();
}

function scheduleBot() {
  clearTimeout(botTimer);
  if (!game || game.phase === 'done' || mode === 'guest' || screen !== 'game') return;
  const seat = seats[game.current];
  if (!seat || seat.kind !== 'bot') return;
  const moved = game.lastMove && game.lastMove.seq === game.seq ? game.lastMove.path.length * STEP_MS : 0;
  botTimer = window.setTimeout(() => {
    if (!game || seats[game.current]?.kind !== 'bot') return;
    const a = chooseAction(game, seats[game.current].level);
    const r = applyAction(game, a);
    if (!r.ok) {
      console.error('Bot chose an illegal action', a, r.error);
      return;
    }
    setGame(r.state);
  }, 650 + moved);
}

// ---------- starting and leaving ----------

function startGame() {
  if (seats.length < MIN_PLAYERS) return toast(`You need at least ${MIN_PLAYERS} players.`);
  const seed = Math.floor(Math.random() * 2 ** 31);
  game = null;
  screen = 'game';
  rerollMode = false;
  app.innerHTML = '';
  setGame(createGame(seats.map((s) => s.name), seed));
}

function leave() {
  clearTimeout(botTimer);
  clearTimeout(reconnectTimer);
  leaving = true;
  closeRoom?.();
  closeRoom = null;
  hostLink?.close();
  hostLink = null;
  cancelJoin?.();
  cancelJoin = null;
  for (const s of seats) s.link?.close();
  sessionStorage.removeItem(JOINED_KEY);
  game = null;
  status = '';
  screen = 'menu';
  mode = 'local';
  history.replaceState(null, '', location.pathname);
  render();
  leaving = false;
}

// ---------- hosting ----------

function broadcast() {
  const info = seatInfos();
  seats.forEach((s, i) => {
    if (!s.link) return;
    s.link.send(game ? { t: 'state', state: game, seats: info, you: i } : { t: 'lobby', seats: info, you: i });
  });
}

function createRoom() {
  mode = 'host';
  seats = [{ name: myName(), kind: 'human', level: 'normal' }];
  game = null;
  roomCode = makeCode();
  status = 'Opening a room…';
  screen = 'lobby';
  render();
  closeRoom = hostRoom(roomCode, {
    onReady() {
      status = '';
      render();
    },
    onError(msg, retry) {
      closeRoom?.();
      if (retry) return createRoom();
      status = msg;
      render();
    },
    onMessage(link, m) {
      if (m.t === 'hello') return welcome(link, m);
      if (m.t === 'action') {
        const i = seats.findIndex((s) => s.link?.id === link.id);
        if (!game || i < 0) return;
        if (game.current !== i || seats[i].kind !== 'remote') return link.send({ t: 'error', msg: 'It is not your turn.' });
        const r = applyAction(game, m.action);
        if (!r.ok) return link.send({ t: 'error', msg: r.error });
        setGame(r.state);
      }
    },
    onLeave(link) {
      const i = seats.findIndex((s) => s.link?.id === link.id);
      if (i < 0) return;
      if (!game) {
        toast(`${seats[i].name} left.`);
        seats.splice(i, 1);
      } else {
        seats[i].link = null;
        toast(`${seats[i].name} lost the connection.`);
      }
      render();
      broadcast();
    },
  });
}

function welcome(link: Link<ToGuest>, m: Extract<ToHost, { t: 'hello' }>) {
  if (m.protocol !== PROTOCOL) {
    link.send({ t: 'refused', msg: 'The host runs a different version of the game. Reload the page and try again.' });
    return setTimeout(() => link.close(), 300);
  }
  const back = seats.find((s) => s.key === m.key);
  if (back) {
    back.link?.close();
    back.link = link;
    if (back.wasRemote) {
      back.kind = 'remote';
      back.wasRemote = false;
    }
    toast(`${back.name} is back.`);
  } else if (game) {
    link.send({ t: 'refused', msg: 'That race has already started.' });
    return setTimeout(() => link.close(), 300);
  } else if (seats.length >= MAX_PLAYERS) {
    link.send({ t: 'refused', msg: 'That room is full.' });
    return setTimeout(() => link.close(), 300);
  } else {
    seats.push({ name: m.name.slice(0, 16) || 'Guest', kind: 'remote', level: 'normal', key: m.key, link });
    sfx.turn();
  }
  render();
  broadcast();
}

// ---------- joining ----------

function join(code: string) {
  code = code.trim().toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(code)) return toast('A room code has 4 letters or digits.');
  mode = 'guest';
  roomCode = code;
  status = `Connecting to room ${code}…`;
  if (screen === 'menu') screen = 'lobby';
  render();
  cancelJoin = joinRoom(code, {
    onJoined(link) {
      hostLink = link;
      status = '';
      sessionStorage.setItem(JOINED_KEY, code);
      link.send({ t: 'hello', name: myName(), key: seatKey(), protocol: PROTOCOL });
      render();
    },
    onMessage(m) {
      switch (m.t) {
        case 'lobby':
          guestSeats = m.seats;
          me = m.you;
          game = null;
          screen = 'lobby';
          render();
          break;
        case 'state': {
          guestSeats = m.seats;
          me = m.you;
          if (screen !== 'game') {
            screen = 'game';
            game = null;
            app.innerHTML = '';
          }
          setGame(m.state);
          break;
        }
        case 'error':
          fail(m.msg);
          break;
        case 'refused':
          leave();
          toast(m.msg);
          break;
      }
    },
    onLeave() {
      hostLink = null;
      if (leaving) return;
      reconnect(code);
    },
    onError(msg) {
      if (hostLink || leaving) return;
      if (sessionStorage.getItem(JOINED_KEY) === code) return reconnect(code, msg);
      status = msg;
      render();
    },
  });
}

function reconnect(code: string, why = 'Connection lost.') {
  cancelJoin?.();
  status = `${why} Reconnecting…`;
  render();
  clearTimeout(reconnectTimer);
  reconnectTimer = window.setTimeout(() => {
    if (mode === 'guest' && !hostLink && !leaving) join(code);
  }, 3000);
}

// ---------- rendering ----------

function render() {
  document.body.dataset.screen = screen;
  if (screen === 'game' && game) return renderGame();
  if (screen === 'setup') app.innerHTML = renderSetup();
  else if (screen === 'lobby') app.innerHTML = renderLobby();
  else app.innerHTML = renderMenu();
}

function title(): string {
  return `<div class="title"><span class="logo">🎈</span><h1>Windrunners</h1><p>A dice-building balloon race</p></div>`;
}

function renderMenu(): string {
  const code = new URLSearchParams(location.search).get('room') ?? '';
  return `<div class="screen menu">
    ${title()}
    <div class="panel">
      <label>Your name <input id="name" maxlength="16" value="${esc(myName())}"></label>
      <button class="big" data-click="setup">🎲 Play on this device</button>
      <button class="big" data-click="host">🌐 Create online room</button>
      <div class="join"><input id="code" maxlength="4" placeholder="CODE" value="${esc(code)}"><button class="big ${code ? 'hot' : ''}" data-click="join">Join room</button></div>
      ${status ? `<p class="status">${esc(status)}</p>` : ''}
    </div>
    ${rulesHtml()}
  </div>`;
}

function rulesHtml(): string {
  return `<details class="panel rules" ${localStorage.getItem('windrunners-seen') ? '' : 'open'}>
    <summary>How to play</summary>
    <ul>
      <li>Race your balloon from <b>Start</b> to the <b>🏁 finish</b>. Your basket holds wind dice.</li>
      <li>Your turn: draw 4 dice and roll them. ⚡ <b>Storms</b> and 🛡️ shields lock in your gondola at once.</li>
      <li><b>Keep</b> the dice you like (click them). Then <b>Land</b>, or <b>Climb</b>: keep at least one die, draw ${DRAW_CLIMB} more and reroll the rest.</li>
      <li>When storms fill your hull, you <b>crash</b>: save half of your 🍃 or half of your 💎, and get a patch (+1 hull next turn).</li>
      <li>When you land, move 1 space per 🍃 and spend 💎 at the <b>Bazaar</b> on better dice or a stronger hull.</li>
      <li>🌀 Air currents carry you further, 💎 clouds give gems. The <b>jet stream</b> is shorter, but thin air lowers your hull by ${HIGH_HULL_PENALTY}.</li>
      <li>The first across the line starts the final round. Furthest past the finish wins (then fewest dice).</li>
    </ul>
  </details>`;
}

function seatRow(s: Seat, i: number, editable: boolean): string {
  const kind = s.kind === 'bot' ? '🤖' : s.kind === 'remote' ? (s.link ? '🌐' : '⚠️') : '🙂';
  const name = editable && s.kind !== 'remote'
    ? `<input data-seat-name="${i}" maxlength="16" value="${esc(s.name)}">`
    : `<span class="seat-name">${esc(s.name)}</span>`;
  const level = s.kind === 'bot'
    ? `<select data-seat-level="${i}">${BOT_LEVELS.map((l) => `<option value="${l.id}" ${l.id === s.level ? 'selected' : ''}>${l.name}</option>`).join('')}</select>`
    : '';
  const remove = editable && i > 0 ? `<button class="small" data-click="remove:${i}" title="Remove">✕</button>` : '';
  return `<li><span class="dot" style="background:${PLAYER_DOT[i]}"></span>${kind} ${name} ${level} ${remove}</li>`;
}

const PLAYER_DOT = ['#e4572e', '#2e86de', '#2bb673', '#a259d9', '#f2a541'];

function renderSetup(): string {
  return `<div class="screen setup">
    ${title()}
    <div class="panel">
      <h2>Players on this device</h2>
      <ul class="seats">${seats.map((s, i) => seatRow(s, i, true)).join('')}</ul>
      <div class="row">
        <button data-click="addHuman" ${seats.length >= MAX_PLAYERS ? 'disabled' : ''}>+ Person</button>
        <button data-click="addBot" ${seats.length >= MAX_PLAYERS ? 'disabled' : ''}>+ Computer</button>
      </div>
      <div class="row">
        <button data-click="menu">Back</button>
        <button class="big hot" data-click="start" ${seats.length < MIN_PLAYERS ? 'disabled' : ''}>Start the race</button>
      </div>
    </div>
  </div>`;
}

function renderLobby(): string {
  if (mode === 'guest') {
    return `<div class="screen lobby">
      ${title()}
      <div class="panel">
        <h2>Room ${esc(roomCode)}</h2>
        ${status ? `<p class="status">${esc(status)}</p>` : '<p>Waiting for the host to start the race…</p>'}
        <ul class="seats">${guestSeats.map((s, i) => `<li><span class="dot" style="background:${PLAYER_DOT[i]}"></span>${s.kind === 'bot' ? '🤖' : '🌐'} ${esc(s.name)}${i === me ? ' <em>(you)</em>' : ''}${s.kind === 'host' ? ' <em>host</em>' : ''}</li>`).join('')}</ul>
        <div class="row"><button data-click="leave">Leave</button></div>
      </div>
    </div>`;
  }
  const link = `${location.origin}${location.pathname}?room=${roomCode}`;
  return `<div class="screen lobby">
    ${title()}
    <div class="panel">
      <h2>Room code</h2>
      <div class="code">${esc(roomCode)}</div>
      ${status ? `<p class="status">${esc(status)}</p>` : `<p>Friends join with this code, or with the link: <button class="small" data-click="copy">📋 Copy link</button></p><p class="link">${esc(link)}</p>`}
      <ul class="seats">${seats.map((s, i) => seatRow(s, i, true)).join('')}</ul>
      <div class="row">
        <button data-click="addBot" ${seats.length >= MAX_PLAYERS ? 'disabled' : ''}>+ Computer</button>
      </div>
      <div class="row">
        <button data-click="leave">Close room</button>
        <button class="big hot" data-click="start" ${seats.length < MIN_PLAYERS ? 'disabled' : ''}>Start the race</button>
      </div>
    </div>
  </div>`;
}

// ---------- the game table ----------

const STEP_MS = 170;
/** Where each balloon is drawn now (node id), for animating moves. */
let shownNode: number[] = [];
let animatedSeq = -1;
let animating = false;
const seenRolls = new Map<string, number>();
let riskCache: { seq: number; value: number } | null = null;

function renderGame() {
  const s = game!;
  if (!document.getElementById('table')) {
    app.innerHTML = `<div id="table">
      <div id="board">${boardSvg(s)}</div>
      <div id="tray"></div>
      <div id="side">
        <div id="top-buttons">
          <button class="small" data-click="sound" id="sound-btn"></button>
          <button class="small" data-click="leaveGame" id="leave-btn">☰ Leave</button>
        </div>
        <div id="players"></div>
        <div id="bazaar"></div>
        <div id="log"></div>
      </div>
      <div id="banner"></div>
      <div id="over"></div>
    </div>`;
    shownNode = s.players.map((p) => p.node);
    animatedSeq = s.lastMove?.seq ?? -1;
    animating = false;
    seenRolls.clear();
    for (const d of [...s.turn.pool, ...s.turn.kept]) seenRolls.set(d.uid, d.rolls - 1);
  }
  set('tray', trayHtml(s));
  set('players', playersHtml(s));
  set('bazaar', bazaarHtml(s));
  set('log', s.log.slice(-14).map((l) => `<div>${esc(l)}</div>`).join(''));
  set('banner', status ? `<div class="status-banner">${esc(status)} <button class="small" data-click="leave">Leave</button></div>` : '');
  set('over', s.phase === 'done' ? overHtml(s) : '');
  document.getElementById('sound-btn')!.textContent = soundOn() ? '🔊' : '🔇';
  document.getElementById('leave-btn')!.textContent = leaveArmed ? 'Really leave?' : '☰ Leave';
  updateBalloons(s);
}

function set(id: string, html: string) {
  const el = document.getElementById(id);
  if (el && el.innerHTML !== html) el.innerHTML = html;
}

function boardSvg(s: GameState): string {
  const lines = edges().map(([a, b]) => {
    const A = node(a), B = node(b);
    const high = onHigh(a) || onHigh(b);
    return `<line x1="${A.x}" y1="${A.y}" x2="${B.x}" y2="${B.y}" class="${high ? 'edge high' : 'edge'}"/>`;
  }).join('');
  const nodes = [...TRACK.values()].map((n) => {
    const icon = n.kind === 'current' ? '🌀' : n.kind === 'gem' ? '💎' : n.kind === 'finish' ? '🏁' : '';
    const tip = n.kind === 'current' ? 'Air current: end your move here to fly further'
      : n.kind === 'gem' ? 'Gem cloud: end your move here for 2 gems'
      : n.kind === 'finish' ? 'Finish' : n.kind === 'start' ? 'Start' : onHigh(n.id) ? 'Jet stream (thin air: −1 hull)' : '';
    const r = n.kind === 'finish' || n.kind === 'start' ? 22 : 15;
    return `<g class="node k-${n.kind} ${onHigh(n.id) ? 'hi' : ''}"><title>${tip}</title>
      <circle cx="${n.x}" cy="${n.y}" r="${r}"/>
      ${icon ? `<text x="${n.x}" y="${n.y + 6}" class="ic">${icon}</text>` : n.kind === 'start' ? `<text x="${n.x}" y="${n.y + 5}" class="lbl">START</text>` : ''}
    </g>`;
  }).join('');
  const clouds = [[200, 300, 1.2], [520, 250, 0.8], [860, 330, 1], [330, 200, 0.6], [1060, 520, 0.7], [140, 40, 0.8]]
    .map(([x, y, k]) => `<g class="cloud" transform="translate(${x} ${y}) scale(${k})"><ellipse cx="0" cy="0" rx="60" ry="22"/><ellipse cx="-30" cy="-12" rx="30" ry="20"/><ellipse cx="22" cy="-18" rx="34" ry="24"/></g>`).join('');
  const fork = node(FORK);
  const balloons = s.players.map((p) => `<g class="balloon" id="balloon-${p.id}">
      <line x1="-6" y1="10" x2="-4" y2="22" class="rope"/><line x1="6" y1="10" x2="4" y2="22" class="rope"/>
      <ellipse cx="0" cy="-4" rx="14" ry="16" fill="${p.color}" class="env"/>
      <path d="M-14 -4 Q0 -2 14 -4" class="band"/>
      <rect x="-6" y="22" width="12" height="8" rx="2" class="basket"/>
      <text x="0" y="1" class="initial">${esc(p.name.slice(0, 1).toUpperCase())}</text>
    </g>`).join('');
  return `<svg viewBox="0 0 ${BOARD_W} ${BOARD_H}" width="${BOARD_W}" height="${BOARD_H}">
    <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5aa9e6"/><stop offset="1" stop-color="#bfe3ff"/></linearGradient></defs>
    <rect width="${BOARD_W}" height="${BOARD_H}" rx="18" fill="url(#sky)"/>
    ${clouds}
    <text x="${fork.x + 90}" y="300" class="jet-label">jet stream</text>
    ${lines}${nodes}
    <g id="balloons">${balloons}</g>
  </svg>`;
}

function balloonXY(s: GameState, id: number, at: number): [number, number] {
  const n = node(at);
  const here = s.players.filter((p) => shownNode[p.id] === at);
  const k = Math.max(0, here.findIndex((p) => p.id === id));
  const dx = (k - (here.length - 1) / 2) * 22;
  return [n.x + dx, n.y - 34 - (k % 2) * 6];
}

function placeBalloons(s: GameState) {
  for (const p of s.players) {
    const el = document.getElementById(`balloon-${p.id}`);
    if (!el) continue;
    const [x, y] = balloonXY(s, p.id, shownNode[p.id]);
    el.style.transform = `translate(${x}px, ${y}px)`;
    el.classList.toggle('active', p.id === s.current && s.phase !== 'done');
  }
}

function updateBalloons(s: GameState) {
  const mv = s.lastMove;
  if (mv && mv.seq !== animatedSeq && !animating) {
    animatedSeq = mv.seq;
    animating = true;
    shownNode[mv.player] = mv.from;
    let i = 0;
    const step = () => {
      shownNode[mv.player] = mv.path[i];
      placeBalloons(game ?? s);
      if (++i < mv.path.length) window.setTimeout(step, STEP_MS);
      else {
        animating = false;
        if (game) {
          shownNode = game.players.map((p) => p.node);
          placeBalloons(game);
        }
      }
    };
    placeBalloons(s);
    window.setTimeout(step, 60);
    return;
  }
  if (!animating) shownNode = s.players.map((p) => p.node);
  placeBalloons(s);
}

function faceHtml(type: DieType, face: number): string {
  const f = faceOf(type, face);
  const n = f.n > 1 ? `<b>${f.n}</b>` : '';
  return `<span class="face-ic">${FACE_ICON[f.kind]}</span>${n}`;
}

function dieHtml(d: Die, click: string | null, extra = ''): string {
  const f = faceOf(d.type, d.face);
  const seen = seenRolls.get(d.uid);
  const rolled = seen !== undefined && seen !== d.rolls;
  seenRolls.set(d.uid, d.rolls);
  const cls = `die t-${d.type} f-${f.kind} ${rolled ? 'rolling' : ''} ${d.fresh ? 'fresh' : ''} ${d.locked ? 'locked' : ''} ${click ? 'clickable' : ''} ${extra}`;
  const tip = `${DICE[d.type].name}: ${FACE_TEXT[f.kind]}${f.n > 1 ? ` ×${f.n}` : ''}`;
  return `<button class="${cls}" ${click ? `data-click="${click}"` : 'disabled'} title="${esc(tip)}" style="--c:${DICE[d.type].color}">${faceHtml(d.type, d.face)}</button>`;
}

function hullMeter(s: GameState, hint = ''): string {
  const p = currentPlayer(s);
  const hull = hullNow(s);
  const load = stormLoad(s);
  const slots = Array.from({ length: Math.max(hull, load) }, (_, i) => `<span class="slot ${i < load ? 'full' : ''}">${i < load ? '⚡' : ''}</span>`).join('');
  const notes: string[] = [];
  if (s.turn.hullBonus) notes.push('+1 patch');
  if (onHigh(p.node)) notes.push(`−${HIGH_HULL_PENALTY} thin air`);
  const sh = tally(s.turn.kept).shields;
  if (sh) notes.push(`🛡️ ${sh} cancelled`);
  return `<div class="hull" title="Fill every slot with storms and you crash">
    <span class="hull-label">Hull ${hull}</span>${slots}${notes.length ? `<span class="hull-notes">${notes.join(' · ')}</span>` : ''}<span class="hint">${hint}</span>
  </div>`;
}

function trayHtml(s: GameState): string {
  const p = currentPlayer(s);
  const mine = canAct();
  const t = s.turn;
  const v = tally(t.kept);
  const who = mode === 'local' && seats.filter((x) => x.kind === 'human').length > 1 ? `${esc(p.name)}, your turn` : mine ? 'Your turn' : `${esc(p.name)}'s turn`;
  const head = `<div class="tray-head"><span class="dot" style="background:${p.color}"></span><b>${who}</b><span class="round">Round ${s.round}${s.finalRound ? ' · final round!' : ''}</span>
    <span class="basket" title="Dice in your basket / used this round">🧺 ${p.bag.length} · ♻️ ${p.discard.length}</span></div>`;
  if (s.phase === 'done') return head;

  const canClick = mine && s.phase === 'roll';
  const pool = t.pool.map((d) => dieHtml(d, canClick ? (rerollMode ? `reroll:${d.uid}` : `keep:${d.uid}`) : null, rerollMode && canClick ? 'target' : '')).join('');
  const kept = t.kept.map((d) => {
    const storm = faceOf(d.type, d.face).kind === 'storm';
    let click: string | null = null;
    if (canClick && rerollMode && storm) click = `reroll:${d.uid}`;
    else if (canClick && !rerollMode && d.fresh && !d.locked) click = `unkeep:${d.uid}`;
    return dieHtml(d, click, click && rerollMode ? 'target' : '');
  }).join('');
  const sums = `<span class="sum">🍃 ${v.gust}</span><span class="sum">💎 ${v.gem}</span>${rerollsLeft(s) > 0 ? `<span class="sum">🏮 ${rerollsLeft(s)}</span>` : ''}`;

  let controls = '';
  let hint = '';
  if (s.phase === 'roll') {
    const why = whyCant(s, { type: 'climb' });
    const needKeep = t.pool.length > 0 && !t.kept.some((d) => d.fresh);
    let risk = '';
    if (!why || needKeep) {
      if (!riskCache || riskCache.seq !== s.seq) riskCache = { seq: s.seq, value: crashChance(s, Math.random, 600) };
      const r = Math.round(riskCache.value * 100);
      risk = `<span class="risk ${r >= 40 ? 'hi' : r >= 20 ? 'mid' : ''}" title="Chance that climbing makes you crash, from the dice in your basket">crash risk ~${r}%</span>`;
    }
    const draws = Math.min(DRAW_CLIMB, drawable(p));
    const rerolls = t.pool.length - (needKeep ? 1 : 0);
    const route = p.node <= FORK
      ? `<div class="route" title="The jet stream saves 6 spaces, but thin air lowers your hull by ${HIGH_HULL_PENALTY}">At the fork:
          <button class="small ${p.route === 'low' ? 'on' : ''}" ${mine ? 'data-click="route:low"' : 'disabled'}>Low road</button>
          <button class="small ${p.route === 'high' ? 'on' : ''}" ${mine ? 'data-click="route:high"' : 'disabled'}>Jet stream</button></div>`
      : '';
    controls = mine ? `<div class="controls">
        <button class="act climb" data-click="climb" ${why ? `disabled title="${esc(why)}"` : ''}>⬆ Climb <small>+${draws} dice, reroll ${Math.max(0, rerolls)}</small></button>
        ${risk}
        <button class="act land" data-click="land">⬇ Land <small>move ${v.gust}, ${v.gem} 💎</small></button>
        ${rerollsLeft(s) > 0 ? `<button class="act lantern ${rerollMode ? 'on' : ''}" data-click="rerollMode">🏮 ${rerollMode ? 'Pick a die…' : 'Lantern reroll'}</button>` : ''}
        ${route}
      </div>`
      : `<div class="controls">${risk}${route}</div>`;
    hint = !mine ? waitText(p.name)
      : rerollMode ? 'Click a die in your roll, or a storm in your gondola, to reroll it.'
      : needKeep ? 'Click dice to keep them. Keep at least one to climb.'
      : 'Climb for more dice, or land to move and shop.';
  } else if (s.phase === 'crash') {
    const save = crashSave(t.kept);
    controls = `<div class="crash-box"><b>💥 Crash!</b> Save half of one:
      ${mine ? `<button class="act" data-click="crash:move">🍃 Move ${save.gust}</button><button class="act" data-click="crash:buy">💎 Keep ${save.gem} gems</button>` : ''}
      <small>You get a hull patch: +1 hull next turn.</small></div>`;
    hint = mine ? '' : waitText(p.name);
  } else if (s.phase === 'shop') {
    controls = `<div class="controls"><span class="gems">💎 ${gemsLeft(s)} to spend</span>
      ${mine ? `<button class="act land" data-click="end">End turn ➜</button>` : ''}</div>`;
    hint = mine ? 'Buy dice at the Bazaar on the right. New dice go to your discard pile.' : waitText(p.name);
  }
  return `${head}${hullMeter(s, hint)}
    <div class="zone"><div class="zone-label">Gondola ${sums}</div><div class="dice">${kept || '<span class="empty">empty</span>'}</div></div>
    <div class="zone"><div class="zone-label">Roll</div><div class="dice">${pool || '<span class="empty">—</span>'}</div></div>
    ${controls}`;
}

function waitText(name: string): string {
  if (!game) return '';
  if (isBotSeat(game.current)) return `🤖 ${esc(name)} is thinking…`;
  const info = infos()[game.current];
  if (info && !info.online) return `⚠️ ${esc(name)} lost the connection. Waiting…`;
  return `Waiting for ${esc(name)}…`;
}

function playersHtml(s: GameState): string {
  const info = infos();
  return s.players.map((p, i) => {
    const pos = p.finished ? `🏁 +${p.over}` : `${toGo(p)} to go`;
    const tags = [
      info[i]?.kind === 'bot' ? '🤖' : '',
      mode !== 'local' && i === me ? '<em>you</em>' : '',
      info[i] && !info[i].online ? '⚠️ offline' : '',
    ].filter(Boolean).join(' ');
    const takeover = mode === 'host' && seats[i]?.kind === 'remote' && !seats[i].link
      ? `<button class="small" data-click="takeover:${i}">🤖 Let a bot fly</button>` : '';
    return `<div class="player ${i === s.current && s.phase !== 'done' ? 'current' : ''}">
      <span class="dot" style="background:${p.color}"></span>
      <span class="pname">${esc(p.name)} ${tags}</span>
      <span class="pstat">${pos}</span>
      <span class="pstat" title="Hull">🛡 ${p.hull}${p.patch ? '+1' : ''}</span>
      <span class="pstat" title="Dice">🎲 ${diceCount(p) + (i === s.current ? s.turn.pool.length + s.turn.kept.length : 0)}</span>
      ${takeover}
    </div>`;
  }).join('');
}

function bazaarHtml(s: GameState): string {
  const mine = canAct() && s.phase === 'shop';
  const p = currentPlayer(s);
  const cards = BAZAAR.map((t) => {
    const def = DICE[t];
    const why = whyCant(s, { type: 'buy', die: t });
    const faces = def.auto ? `<span class="mini" style="--c:${def.color}">${faceHtml(t, 0)}</span> always`
      : def.faces.map((_, i) => `<span class="mini" style="--c:${def.color}">${faceHtml(t, i)}</span>`).join('');
    return `<div class="shop ${mine && !why ? 'can' : ''}" title="${esc(def.text)}">
      <div class="shop-top"><span class="shop-name">${def.name}</span><span class="left">${s.supply[t]} left</span></div>
      <div class="faces">${faces}</div>
      <button class="buy" ${mine && !why ? `data-click="buy:${t}"` : 'disabled'} title="${esc(why ?? def.text)}">💎 ${def.price}</button>
    </div>`;
  }).join('');
  const hw = whyCant(s, { type: 'buyHull' });
  const hull = `<div class="shop ${mine && !hw ? 'can' : ''}" title="+1 hull for the rest of the race (max ${MAX_HULL})">
    <div class="shop-top"><span class="shop-name">Hull upgrade</span><span class="left">${p.hull}/${MAX_HULL}</span></div>
    <div class="faces"><span class="hull-up">🛡️ +1 hull, for good</span></div>
    <button class="buy" ${mine && !hw ? 'data-click="hull"' : 'disabled'} title="${esc(hw ?? '+1 hull')}">💎 ${hullPrice(p)}</button>
  </div>`;
  return `<h3>Bazaar ${s.phase === 'shop' ? `<span class="gems">💎 ${gemsLeft(s)}</span>` : ''}</h3><div class="shops">${cards}${hull}</div>`;
}

function overHtml(s: GameState): string {
  const medals = ['🥇', '🥈', '🥉', '4.', '5.'];
  const rows = s.ranking!.map((id, k) => {
    const p = s.players[id];
    return `<li>${medals[k]} <span class="dot" style="background:${p.color}"></span> ${esc(p.name)} <span>${p.finished ? `🏁 +${p.over}` : `${toGo(p)} to go`} · ${diceCount(p)} dice</span></li>`;
  }).join('');
  const again = mode !== 'guest' ? '<button class="big hot" data-click="again">Race again</button>' : '<p>The host can start a new race.</p>';
  return `<div class="over-box"><h2>🏆 ${esc(s.players[s.ranking![0]].name)} wins!</h2><ol>${rows}</ol>
    <div class="row">${again}<button class="big" data-click="leave">Menu</button></div></div>`;
}

// ---------- input ----------

document.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-click]');
  if (!el || (el as HTMLButtonElement).disabled) return;
  const [cmd, arg] = (el.dataset.click ?? '').split(':');
  switch (cmd) {
    case 'setup':
      saveName();
      mode = 'local';
      seats = [
        { name: myName(), kind: 'human', level: 'normal' },
        { name: botName(1), kind: 'bot', level: (localStorage.getItem(LEVEL_KEY) as BotLevel) || 'normal' },
      ];
      screen = 'setup';
      render();
      break;
    case 'host':
      saveName();
      createRoom();
      break;
    case 'join':
      saveName();
      join((document.getElementById('code') as HTMLInputElement).value);
      break;
    case 'menu':
    case 'leave':
      leave();
      break;
    case 'addHuman':
      seats.push({ name: `Player ${seats.length + 1}`, kind: 'human', level: 'normal' });
      render();
      break;
    case 'addBot':
      seats.push({ name: botName(seats.length), kind: 'bot', level: (localStorage.getItem(LEVEL_KEY) as BotLevel) || 'normal' });
      render();
      if (mode === 'host') broadcast();
      break;
    case 'remove': {
      const s = seats[Number(arg)];
      s?.link?.send({ t: 'refused', msg: 'The host removed you from the room.' });
      seats.splice(Number(arg), 1);
      render();
      if (mode === 'host') broadcast();
      break;
    }
    case 'start':
      localStorage.setItem('windrunners-seen', '1');
      startGame();
      break;
    case 'again':
      startGame();
      break;
    case 'copy':
      void navigator.clipboard?.writeText(`${location.origin}${location.pathname}?room=${roomCode}`).then(() => toast('Link copied.'));
      break;
    case 'sound':
      toggleSound();
      render();
      break;
    case 'leaveGame':
      if (leaveArmed) {
        clearTimeout(leaveArmed);
        leaveArmed = 0;
        leave();
      } else {
        leaveArmed = window.setTimeout(() => {
          leaveArmed = 0;
          render();
        }, 3000);
        render();
      }
      break;
    case 'takeover': {
      const s = seats[Number(arg)];
      if (s) {
        s.kind = 'bot';
        s.wasRemote = true;
        render();
        broadcast();
        scheduleBot();
      }
      break;
    }
    case 'keep':
      dispatch({ type: 'keep', uid: arg });
      break;
    case 'unkeep':
      dispatch({ type: 'unkeep', uid: arg });
      break;
    case 'reroll':
      rerollMode = false;
      dispatch({ type: 'reroll', uid: arg });
      break;
    case 'rerollMode':
      rerollMode = !rerollMode;
      render();
      break;
    case 'climb':
      rerollMode = false;
      dispatch({ type: 'climb' });
      break;
    case 'land':
      rerollMode = false;
      dispatch({ type: 'land' });
      break;
    case 'route':
      dispatch({ type: 'route', route: arg === 'high' ? 'high' : 'low' });
      break;
    case 'crash':
      dispatch({ type: 'crashTake', take: arg === 'buy' ? 'buy' : 'move' });
      break;
    case 'buy':
      dispatch({ type: 'buy', die: arg as DieType });
      break;
    case 'hull':
      dispatch({ type: 'buyHull' });
      break;
    case 'end':
      dispatch({ type: 'endTurn' });
      break;
  }
});

document.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  if (el.dataset.seatName !== undefined) {
    const s = seats[Number(el.dataset.seatName)];
    if (s) s.name = el.value.trim().slice(0, 16) || s.name;
    if (Number(el.dataset.seatName) === 0) localStorage.setItem(NAME_KEY, s.name);
    if (mode === 'host') broadcast();
  }
  if (el.dataset.seatLevel !== undefined) {
    const s = seats[Number(el.dataset.seatLevel)];
    if (s) s.level = el.value as BotLevel;
    localStorage.setItem(LEVEL_KEY, el.value);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.target as HTMLElement).id === 'code') {
    saveName();
    join((e.target as HTMLInputElement).value);
  }
});

function saveName() {
  const el = document.getElementById('name') as HTMLInputElement | null;
  if (el && el.value.trim()) localStorage.setItem(NAME_KEY, el.value.trim().slice(0, 16));
}

const BOT_NAMES = ['Zephyr', 'Nimbus', 'Cirrus', 'Gale', 'Sirocco', 'Mistral'];
function botName(i: number): string {
  const used = new Set(seats.map((s) => s.name));
  return BOT_NAMES.find((n) => !used.has(n)) ?? `Bot ${i}`;
}

// ---------- boot ----------

const room = new URLSearchParams(location.search).get('room');
if (room && sessionStorage.getItem(JOINED_KEY) === room.toUpperCase()) join(room);
else render();
