// Online play: browsers connect directly to each other (WebRTC via PeerJS).
// The free PeerJS server only helps peers find each other by room code; the game itself runs browser to browser.
// The host is in charge: it runs the engine and sends the full state to every guest after each action.
// Guests only send actions. All dice are public, so there is nothing to hide.

import Peer, { type DataConnection } from 'peerjs';
import type { Action, GameState } from './game/types';

/** Raise this when messages or rules change, so old and new versions don't play together. */
export const PROTOCOL = 1;
const PREFIX = 'windrunners-';
/** No look-alike characters (0/O, 1/I/L). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PING_MS = 2000;
/** This long without any message and the connection counts as lost. */
const TIMEOUT_MS = 10000;

export interface SeatInfo {
  name: string;
  kind: 'host' | 'guest' | 'bot';
  online: boolean;
}

export type ToHost =
  /** key: a random id kept in the guest's browser, so a guest who reconnects gets the same seat back. */
  | { t: 'hello'; name: string; key: string; protocol: number }
  | { t: 'action'; action: Action }
  | { t: 'ping' };

export type ToGuest =
  | { t: 'lobby'; seats: SeatInfo[]; you: number }
  | { t: 'state'; state: GameState; seats: SeatInfo[]; you: number }
  | { t: 'error'; msg: string }
  /** The host won't let this guest in (full, started, wrong version). */
  | { t: 'refused'; msg: string }
  | { t: 'ping' };

export interface Link<Out> {
  id: string;
  send(m: Out): void;
  close(): void;
}

export function makeCode(): string {
  return Array.from({ length: 4 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');
}

/** Heartbeat and close handling for one connection. */
function wrap<In extends { t: string }, Out extends { t: string }>(
  conn: DataConnection,
  onMessage: (m: In) => void,
  onClose: () => void,
): Link<Out> {
  let closed = false;
  let lastHeard = Date.now();
  const timer = window.setInterval(() => {
    if (Date.now() - lastHeard > TIMEOUT_MS) return close();
    if (conn.open) conn.send({ t: 'ping' });
  }, PING_MS);
  const onUnload = () => conn.close();
  window.addEventListener('pagehide', onUnload);
  const stop = () => {
    closed = true;
    clearInterval(timer);
    window.removeEventListener('pagehide', onUnload);
  };
  const close = () => {
    if (closed) return;
    stop();
    conn.close();
    onClose();
  };
  conn.on('data', (d) => {
    lastHeard = Date.now();
    if ((d as In).t !== 'ping') onMessage(d as In);
  });
  conn.on('close', close);
  conn.on('error', close);
  return {
    id: conn.connectionId,
    send: (m) => {
      if (conn.open) conn.send(m);
    },
    close: () => {
      if (closed) return;
      stop();
      conn.close();
    },
  };
}

export interface HostEvents {
  onReady(): void;
  onMessage(link: Link<ToGuest>, m: ToHost): void;
  onLeave(link: Link<ToGuest>): void;
  onError(msg: string, retry: boolean): void;
}

/** Opens a room. Returns a function that closes it. */
export function hostRoom(code: string, ev: HostEvents): () => void {
  const peer = new Peer(PREFIX + code);
  let ready = false;
  peer.on('open', () => {
    ready = true;
    ev.onReady();
  });
  peer.on('connection', (conn) => {
    conn.on('open', () => {
      const link: Link<ToGuest> = wrap<ToHost, ToGuest>(conn, (m) => ev.onMessage(link, m), () => ev.onLeave(link));
    });
  });
  peer.on('disconnected', () => {
    // Lost the lookup server; existing games keep running, but new guests need it.
    if (!peer.destroyed) peer.reconnect();
  });
  peer.on('error', (err) => {
    if (ready && err.type !== 'unavailable-id') return;
    if (err.type === 'unavailable-id') ev.onError('That room code is already in use.', true);
    else ev.onError('No connection to the server to create a room.', false);
  });
  return () => peer.destroy();
}

export interface GuestEvents {
  onJoined(link: Link<ToHost>): void;
  onMessage(m: ToGuest): void;
  onLeave(): void;
  onError(msg: string): void;
}

/** Connects to a host's room. Returns a function that cancels or leaves. */
export function joinRoom(code: string, ev: GuestEvents): () => void {
  const peer = new Peer();
  let joined = false;
  peer.on('open', () => {
    const conn = peer.connect(PREFIX + code.toUpperCase(), { reliable: true });
    conn.on('open', () => {
      joined = true;
      ev.onJoined(wrap<ToGuest, ToHost>(conn, ev.onMessage, () => {
        peer.destroy();
        ev.onLeave();
      }));
    });
  });
  peer.on('error', (err) => {
    if (joined) return;
    ev.onError(err.type === 'peer-unavailable' ? `No room found with code ${code.toUpperCase()}.` : 'Could not connect.');
    peer.destroy();
  });
  return () => peer.destroy();
}
