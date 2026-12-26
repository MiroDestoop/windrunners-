# Windrunners

An original dice-building, push-your-luck balloon race for 2–5 players: on one device (hot-seat), against computer players, or online with friends (room code). Inspired by the *genre* of dice-building racers. It is **not** a copy of any existing game: keep names, dice, rules and art original.
TypeScript + Vite, no framework. Code, comments, UI and commits are in **English**.

## Running

```sh
npm install
npm run dev      # http://localhost:5173 (Claude uses --port 5180 so it doesn't clash with fantasy-cards)
npm test         # vitest: rules + bots + a 200-game bot simulation (~10 s)
npm run build    # tsc + vite build to dist/
```

`.github/workflows/deploy.yml` publishes every push to `main` to GitHub Pages: https://mirodestoop.github.io/windrunners-/ (`vite.config.ts` has `base: "./"`). Repository: https://github.com/MiroDestoop/windrunners- (note the trailing dash).

## Rules (current)

- **Dice** (`src/game/dice.ts`): six faces each. 🍃 gust (move), 💎 gem (money), ⚡ storm, blank, 🛡️ shield, 🏮 lantern, 🧭 compass, ⚓ anchor. Every player starts with 8 **Breeze** dice (`START_DICE`): 🍃🍃💎💎⚡⚡.
- **Turn:** draw 4 (`DRAW_START`) from your basket and roll. Storms and shields **lock** in the gondola at once (`lockForced`). Click dice to **keep** them (a die kept this roll can be put back). Then either **Land**, or **Climb**: you must have kept at least one die from this roll, then draw 2 more (`DRAW_CLIMB`) and reroll every unkept die. When the basket is empty, the discard pile is shuffled back.
- **Crash:** when storms minus shields reach your hull (`hullNow`: base 3, `BASE_HULL`; +1 from a patch; −1 on the jet stream), you crash. You choose to keep **half (rounded up)** of your gusts *or* of your gems (`crashSave`), and you get a **Hull Patch**: +1 hull on your next turn.
- **Land:** move 1 space per gust (only gondola dice count; unkept dice are lost). 🌀 Air current at the end: +2 (`CURRENT_BOOST`). 💎 Gem cloud at the end: +2 gems. Then shop at the **Bazaar** (gems don't carry over).
- **Bazaar** (`BAZAAR`): Tailwind 3, Merchant 3, Ballast 4 (shields, no storm), Lantern 4 (kept: reroll one die, even a locked storm), Compass 6 (+1 gust per 3 dice in the gondola), Cloud Anchor 7 (auto-kept: 1 gust + 1 gem). Supply: 3 + number of players each (anchors fewer). **Hull upgrade**: 5, then 7, 9… (max 5). New dice go to the discard pile.
- **Map** (`src/game/track.ts`): spaces 0–40 in a U. At space 12 (`FORK`) you can take the **jet stream** (nodes 100–108) to space 28 (`MERGE`): 10 steps instead of 16, but −1 hull while on it (`HIGH_HULL_PENALTY`). The route is chosen in the tray before landing (`route` action).
- **End:** the first to reach 40 starts the final round (everyone has had the same number of turns when it wraps back to player 0). The winner is furthest past the finish (`over`), then fewest dice.

## Code

| File | Role |
|---|---|
| `src/game/types.ts` | `GameState`, `PlayerState`, `TurnState`, `Die`, `Action` |
| `src/game/rules.ts` | All tuning numbers |
| `src/game/dice.ts` | Die definitions, face icons and texts |
| `src/game/track.ts` | Board nodes with positions, `nextNode`, `distance`, `edges` |
| `src/game/engine.ts` | Pure engine: `createGame(names, seed)`, `applyAction` (works on `structuredClone`, returns `{ok,state}` or `{ok:false,error}`), `whyCant`, helpers (`tally`, `hullNow`, `crashChance` lives in ai.ts). The seeded RNG (mulberry32) is in the state |
| `src/game/ai.ts` | Bots `easy` / `normal` / `bold`: keep every useful face, climb while the sampled crash chance (`crashChance`, sampled from the basket's *contents*, not its order) is below `RISK[level]`, buy by a value table. The UI also shows `crashChance` to players as "crash risk" |
| `src/online.ts` | PeerJS (WebRTC). **Host-authoritative**: the host runs the engine and sends the full state (`state` message) to every guest after every action; guests send only `action`. Guests say `hello` with a per-tab key (sessionStorage) so a reload or reconnect gets the same seat. Heartbeat 2 s, timeout 10 s. Raise `PROTOCOL` when messages or rules change |
| `src/main.ts` | Screens (menu, local setup, lobby, game), rendering (innerHTML per panel, persistent SVG balloons that step along `lastMove.path`), input via `data-click`, bot scheduling (host/local only), host and guest logic, reconnect |
| `src/sound.ts` | Web Audio effects, no files |
| `src/style.css` | Fixed 1600×900 design, scaled to the window (`--scale`) |

- Online: when a guest drops mid-game, the host sees "⚠️ offline" and a button "🤖 Let a bot fly"; the guest gets the seat back on return. If the **host** leaves or reloads, the game is lost (not saved yet).
- Tests: `engine.test.ts` uses `rig()` to put chosen faces in the gondola. `ai.test.ts` plays 200 bot games and logs average rounds, crash rate, wins per level and dice bought: use it after every balance change.

## Balance (simulation, December 2026)

Bots: ~10.8 rounds per game, crash on ~22% of turns; easy < normal < bold (bold wins about half of 3-player games, so the bots could still climb more boldly). Lantern is rarely bought by bots. Tried and rejected: base hull 2 (too harsh to play), white die with one storm (games of ~8 rounds).

## Working agreements

- Check every change with `npx tsc`, `npx vitest run`, `npx vite build`.
- I can't see visuals or hear sound myself: the user plays in the browser.
- Test online play with two tabs (create a room in one, `?room=CODE` in the other); use JavaScript clicks for DOM actions and close the tabs afterwards. No Python on this machine: helper scripts in Node.
- Never stop all Node processes; only your own background task.

## Ideas / next steps

- Host reload: save the game in the host's storage and reopen the room.
- NL/EN language toggle (the user is Dutch-speaking).
- Phone layout, more Bazaar dice, events on spaces, bots that use the jet stream more cleverly.
