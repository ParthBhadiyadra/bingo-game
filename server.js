const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
// Frontend is served from the same origin, so no CORS config is needed.
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
// QR library for invite links, generated in the browser so no outside service sees room codes
app.get('/vendor/qrcode.js', (req, res) => {
  res.sendFile(require.resolve('qrcode-generator'));
});
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── Constants / state ─────────────────────────────────────────────
// Players are identified server-side by a client-generated persistent id (pid), so a
// refresh / network drop resumes the same seat. pids are secret: clients only ever see
// public seat numbers (1..MAX_PLAYERS).
const rooms = new Map();        // code -> room
const playerRoom = new Map();   // pid  -> code
const DEFAULT_SIZE = 5;
const MIN_SIZE = 3;
const MAX_SIZE = 10;
const DEFAULT_WIN_LINES = 5;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 6;
const NAME_MAX = 16;
const CODE_LEN = 6;
const IDLE_TTL = 2 * 60 * 60 * 1000;  // purge rooms idle this long
const RECONNECT_GRACE = 60 * 1000;    // seat held this long after disconnect

function genCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from({ length: CODE_LEN }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}

// A size x size card has size rows, size columns and 2 diagonals
const maxLines = size => size * 2 + 2;
const intInRange = (v, min, max, fallback) => (Number.isInteger(v) && v >= min && v <= max ? v : fallback);
const cleanName = v => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim() : '');

// Empty name falls back to "Player N"; duplicates get the seat number so players stay distinguishable
function uniqueName(room, pid, seat, wanted) {
  const base = cleanName(wanted) || `Player ${seat}`;
  const taken = new Set(room.players.filter(p => p.pid !== pid).map(p => p.name.toLowerCase()));
  let name = base;
  for (let i = seat; taken.has(name.toLowerCase()); i++) name = `${base.slice(0, NAME_MAX - 3)} ${i}`;
  return name;
}

function countLines(card, calledSet) {
  if (!card) return 0;
  if (card.flat().some(n => n === 0)) return 0;
  const m = card.map(row => row.map(n => calledSet.has(n)));
  let count = 0;
  const size = card.length;
  for (let r = 0; r < size; r++) if (m[r].every(Boolean)) count++;
  for (let c = 0; c < size; c++) if (m.every(row => row[c])) count++;
  if (m.every((row, i) => row[i])) count++;
  if (m.every((row, i) => row[size - 1 - i])) count++;
  return count;
}

function validateCard(card, size) {
  if (!Array.isArray(card) || card.length !== size) return false;
  if (card.some(row => !Array.isArray(row) || row.length !== size)) return false;
  const nums = card.flat();
  if (nums.some(n => !Number.isInteger(n) || n < 1 || n > size * size)) return false;
  if (new Set(nums).size !== size * size) return false;
  return true;
}

function getRoom(pid) {
  const code = playerRoom.get(pid);
  const room = code && rooms.get(code);
  return room ? { code, room } : null;
}

const pids = room => room.players.map(p => p.pid);
const seatOf = (room, pid) => room.players.find(p => p.pid === pid)?.seat;
const labelOf = (room, pid) => room.players.find(p => p.pid === pid)?.name;

function sendTo(room, pid, event, data) {
  const sid = room.sockets[pid];
  if (sid) io.to(sid).emit(event, data);
}
function broadcast(room, event, data) {
  for (const pid of pids(room)) sendTo(room, pid, event, data);
}
function touch(room) { room.lastActivity = Date.now(); }

// Turn order = seat/join order. Advance to the next online player (offline players are skipped).
function advanceTurn(room) {
  const list = room.players;
  if (!list.length) { room.turnPid = null; return; }
  const cur = list.findIndex(p => p.pid === room.turnPid);
  for (let i = 1; i <= list.length; i++) {
    const cand = list[(cur + i + list.length) % list.length];
    if (room.sockets[cand.pid]) { room.turnPid = cand.pid; return; }
  }
  // nobody online: leave the turn where it is
}

function resetRoomForNewGame(room) {
  room.cards = {};
  room.ready = {};
  room.called = new Set();
  room.phase = 'setup';
  room.winners = [];
  room.playAgain = {};
}

// Per-player snapshot — the single source the client renders from after any phase change
function snapshot(room, pid) {
  const phase = room.phase;
  const inGame = phase === 'playing' || phase === 'gameover';
  const lines = p => countLines(room.cards[p], room.called);
  const snap = {
    inRoom: true, code: room.code, phase, solo: room.solo, size: room.size, winLines: room.winLines,
    mySeat: seatOf(room, pid), isHost: room.hostId === pid,
    minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS, games: room.games,
    iSubmitted: !!room.ready[pid],
    players: room.players.map(p => ({
      seat: p.seat, label: p.name, isHost: room.hostId === p.pid,
      wins: p.wins || 0, online: !!room.sockets[p.pid], ready: !!room.ready[p.pid], wantsRematch: !!room.playAgain[p.pid]
    })),
    called: [...room.called],
    turnSeat: phase === 'playing' ? seatOf(room, room.turnPid) : null
  };
  if (inGame) {
    snap.myCard = room.cards[pid];
    snap.myLines = lines(pid);
    // Opponents: card numbers only where already called (layout stays secret until game over)
    snap.opps = room.players.filter(p => p.pid !== pid).map(p => ({
      seat: p.seat, label: p.name, lines: lines(p.pid),
      grid: room.cards[p.pid].map(row => row.map(n => (room.called.has(n) ? n : -1)))
    }));
  }
  if (phase === 'gameover') {
    snap.winnerSeats = room.winners.map(w => seatOf(room, w)).filter(Boolean);
    snap.results = room.players.map(p => ({
      seat: p.seat, label: p.name, card: room.cards[p.pid], lines: lines(p.pid)
    }));
  }
  return snap;
}

function pushState(room) {
  for (const pid of pids(room)) sendTo(room, pid, 'resume', snapshot(room, pid));
}

function startGameIfAllReady(room) {
  if (room.phase !== 'setup' || room.players.length === 0) return;
  if (!room.players.every(p => room.ready[p.pid])) return;
  room.phase = 'playing';
  room.turnPid = room.players[0].pid;
  console.log(`[Game] Started in room ${room.code} (${room.players.length} players)`);
}

// Delete a room, notifying everyone still in it.
function closeRoom(code, event = null) {
  const room = rooms.get(code);
  if (!room) return;
  for (const t of Object.values(room.timers)) clearTimeout(t);
  for (const pid of pids(room)) {
    if (event) sendTo(room, pid, event);
    playerRoom.delete(pid);
    const sid = room.sockets[pid];
    if (sid) io.sockets.sockets.get(sid)?.leave(code);
  }
  rooms.delete(code);
  console.log(`[Room] Deleted ${code}`);
}

// Remove one player (leave / grace expiry); the room carries on if enough players remain.
function removePlayer(room, pid) {
  const label = labelOf(room, pid);
  clearTimeout(room.timers[pid]);
  delete room.timers[pid];
  const sid = room.sockets[pid];
  if (sid) io.sockets.sockets.get(sid)?.leave(room.code);
  playerRoom.delete(pid);
  const idx = room.players.findIndex(p => p.pid === pid);
  room.players = room.players.filter(p => p.pid !== pid);
  if (room.turnPid === pid && room.players.length) {
    room.turnPid = room.players[idx % room.players.length].pid; // next player takes the turn
  }
  delete room.cards[pid]; delete room.ready[pid]; delete room.playAgain[pid]; delete room.sockets[pid];

  if (room.players.length === 0) return closeRoom(room.code);
  if (room.hostId === pid) room.hostId = room.players[0].pid;

  // A multiplayer game can't continue with one player left
  if (!room.solo && room.players.length < MIN_PLAYERS && room.phase !== 'waiting') {
    return closeRoom(room.code, room.phase === 'gameover' ? 'opponent_left_after_game' : 'opponent_disconnected');
  }

  broadcast(room, 'player_left', { label });
  if (room.phase === 'setup') startGameIfAllReady(room);
  if (room.phase === 'gameover' && room.players.every(p => room.playAgain[p.pid])) resetRoomForNewGame(room);
  pushState(room);
}

function leaveCurrentRoom(pid) {
  const found = getRoom(pid);
  if (found) removePlayer(found.room, pid);
}

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActivity > IDLE_TTL) closeRoom(code, 'opponent_disconnected');
  }
}, 30 * 60 * 1000);

// ── Socket Events ─────────────────────────────────────────────────
io.on('connection', socket => {
  const rawPid = socket.handshake.auth && socket.handshake.auth.pid;
  const pid = (typeof rawPid === 'string' && /^[\w-]{8,64}$/.test(rawPid)) ? rawPid : socket.id;
  console.log(`[+] Connected: ${socket.id} (pid ${pid.slice(0, 6)})`);

  // Resume an existing seat, if any
  const existing = getRoom(pid);
  if (existing) {
    const { code, room } = existing;
    // Another tab/socket holding this seat gets kicked
    const oldSid = room.sockets[pid];
    if (oldSid && oldSid !== socket.id) {
      const old = io.sockets.sockets.get(oldSid);
      if (old) { old.emit('replaced'); old.disconnect(true); }
    }
    room.sockets[pid] = socket.id;
    clearTimeout(room.timers[pid]);
    delete room.timers[pid];
    socket.join(code);
    touch(room);
    socket.emit('resume', snapshot(room, pid));
    for (const o of pids(room)) if (o !== pid) sendTo(room, o, 'opponent_back', { label: labelOf(room, pid) });
  } else {
    socket.emit('resume', { inRoom: false });
  }

  // ── CREATE ROOM (solo or multiplayer) ────────────────────────
  socket.on('create_room', ({ solo, name, size, winLines } = {}) => {
    leaveCurrentRoom(pid);
    const code = genCode();
    const boardSize = intInRange(size, MIN_SIZE, MAX_SIZE, DEFAULT_SIZE);
    const room = {
      code, solo: !!solo, hostId: pid,
      size: boardSize, winLines: intInRange(winLines, 1, maxLines(boardSize), DEFAULT_WIN_LINES),
      players: [{ pid, seat: 1, name: cleanName(name) || 'Player 1' }],
      sockets: { [pid]: socket.id }, timers: {},
      cards: {}, ready: {}, called: new Set(), playAgain: {}, turnPid: null,
      phase: solo ? 'setup' : 'waiting', winners: [], games: 0,
      createdAt: Date.now(), lastActivity: Date.now()
    };
    rooms.set(code, room);
    playerRoom.set(pid, code);
    socket.join(code);
    pushState(room);
    console.log(`[Room] Created: ${code}${solo ? ' (solo)' : ''}`);
  });

  // ── JOIN ROOM ────────────────────────────────────────────────
  socket.on('join_room', ({ code, name } = {}) => {
    const upperCode = (typeof code === 'string' ? code : '').toUpperCase().trim();
    const room = rooms.get(upperCode);
    if (!room || room.solo) return socket.emit('error', { msg: 'Room not found. Check the code and try again.' });
    if (room.players.some(p => p.pid === pid)) return socket.emit('error', { msg: 'You are already in this room.' });
    if (room.phase !== 'waiting') return socket.emit('error', { msg: 'This game is already in progress.' });
    if (room.players.length >= MAX_PLAYERS) return socket.emit('error', { msg: `Room is full (${MAX_PLAYERS} players max).` });

    leaveCurrentRoom(pid); // drop any previous room this player was in

    const used = new Set(room.players.map(p => p.seat));
    let seat = 1; while (used.has(seat)) seat++;
    room.players.push({ pid, seat, name: uniqueName(room, pid, seat, name) });
    room.sockets[pid] = socket.id;
    playerRoom.set(pid, upperCode);
    touch(room);
    socket.join(upperCode);
    pushState(room);
    console.log(`[Room] ${pid.slice(0, 6)} joined ${upperCode} as seat ${seat}`);
  });

  // ── RENAME (only before the game starts) ─────────────────────
  socket.on('set_name', ({ name } = {}) => {
    const found = getRoom(pid);
    if (!found || found.room.phase !== 'waiting') return;
    const me = found.room.players.find(p => p.pid === pid);
    me.name = uniqueName(found.room, pid, me.seat, name);
    touch(found.room);
    pushState(found.room);
  });

  // ── LEAVE ROOM ───────────────────────────────────────────────
  socket.on('leave_room', () => leaveCurrentRoom(pid));

  // ── START GAME (host) ────────────────────────────────────────
  socket.on('start_game', () => {
    const found = getRoom(pid);
    if (!found) return socket.emit('error', { msg: 'You are not in a room.' });
    const { room } = found;
    if (room.hostId !== pid) return socket.emit('error', { msg: 'Only the host can start the game.' });
    if (room.phase !== 'waiting') return;
    if (room.players.length < MIN_PLAYERS) {
      return socket.emit('error', { msg: `Need at least ${MIN_PLAYERS} players to start.` });
    }
    room.phase = 'setup';
    touch(room);
    pushState(room);
  });

  // ── SUBMIT CARD ──────────────────────────────────────────────
  socket.on('submit_card', ({ card } = {}) => {
    const found = getRoom(pid);
    if (!found) return socket.emit('error', { msg: 'You are not in a room.' });
    const { room } = found;
    if (room.phase !== 'setup') return socket.emit('error', { msg: 'Cannot submit card now.' });
    if (room.ready[pid]) return socket.emit('error', { msg: 'Card already submitted.' });
    if (!validateCard(card, room.size)) return socket.emit('error', { msg: `Invalid card. Use numbers 1–${room.size ** 2}, each once.` });
    touch(room);

    room.cards[pid] = card;
    room.ready[pid] = true;
    startGameIfAllReady(room);
    pushState(room);
  });

  // ── CALL NUMBER ──────────────────────────────────────────────
  socket.on('call_number', ({ num } = {}) => {
    const found = getRoom(pid);
    if (!found) return;
    const { room } = found;
    if (room.phase !== 'playing') return socket.emit('error', { msg: 'Game is not in progress.' });
    if (room.turnPid !== pid) return socket.emit('error', { msg: "It's not your turn." });
    if (!Number.isInteger(num) || num < 1 || num > room.size ** 2) return socket.emit('error', { msg: 'Invalid number.' });
    if (room.called.has(num)) return socket.emit('error', { msg: 'Number already called.' });
    touch(room);

    room.called.add(num);
    const winners = room.players.filter(p => countLines(room.cards[p.pid], room.called) >= room.winLines);
    if (!winners.length) advanceTurn(room);

    // Lightweight update for everyone (also shows the call itself)
    for (const p of room.players) {
      sendTo(room, p.pid, 'number_called', {
        num, called: [...room.called],
        turnSeat: winners.length ? null : seatOf(room, room.turnPid),
        myLines: countLines(room.cards[p.pid], room.called),
        opps: room.players.filter(o => o.pid !== p.pid).map(o => ({
          seat: o.seat, lines: countLines(room.cards[o.pid], room.called),
          grid: room.cards[o.pid].map(row => row.map(n => (room.called.has(n) ? n : -1)))
        }))
      });
    }

    if (winners.length) {
      room.phase = 'gameover';
      room.winners = winners.map(w => w.pid);   // several winners = tie on the same number
      // Scoreboard lives on the seat, so it carries over rematches and ends when the player leaves
      room.games++;
      for (const w of winners) w.wins = (w.wins || 0) + 1;
      pushState(room);
      console.log(`[Game] Room ${room.code} — winners: ${winners.map(w => w.seat).join(',')}`);
    }
  });

  // ── PLAY AGAIN ───────────────────────────────────────────────
  socket.on('play_again', () => {
    const found = getRoom(pid);
    if (!found) return socket.emit('error', { msg: 'You are not in a room.' });
    const { room } = found;
    if (room.phase !== 'gameover') return;
    touch(room);

    room.playAgain[pid] = true;
    if (room.players.every(p => room.playAgain[p.pid])) {
      resetRoomForNewGame(room);
      console.log(`[Room] Rematch started in ${room.code}`);
    }
    pushState(room);
  });

  // ── DISCONNECT ───────────────────────────────────────────────
  socket.on('disconnect', () => {
    console.log(`[-] Disconnected: ${socket.id}`);
    const found = getRoom(pid);
    if (!found) return;
    const { room } = found;
    if (room.sockets[pid] !== socket.id) return; // seat already taken over by a newer socket

    delete room.sockets[pid];
    for (const o of pids(room)) {
      if (o !== pid) sendTo(room, o, 'opponent_offline', { label: labelOf(room, pid), graceMs: RECONNECT_GRACE });
    }
    // Don't stall the game on an offline player's turn
    if (room.phase === 'playing' && room.turnPid === pid) { advanceTurn(room); pushState(room); }
    // Hold the seat; if they don't return in time, drop them from the room
    room.timers[pid] = setTimeout(() => removePlayer(room, pid), RECONNECT_GRACE);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n✦ Bingo server → http://localhost:${PORT}  (${MIN_SIZE}-${MAX_SIZE} board, ${MIN_PLAYERS}-${MAX_PLAYERS} players or solo)\n`);
});
