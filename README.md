# 🎯 Bingo Multiplayer — Node.js + Socket.io

A real-time Bingo game for 2–6 players (or solo) with full server-side state management.

---

## 📁 Project Structure

```
bingo-game/
├── server.js          ← Node.js server (Express + Socket.io)
├── package.json       ← Dependencies
├── public/
│   └── index.html     ← Complete frontend (single file)
└── README.md
```

---

## 🚀 Quick Start (Local)

```bash
# 1. Install dependencies
npm install

# 2. Start the server
npm start

# 3. Open in browser
# http://localhost:3000
```

For development with auto-restart:
```bash
npm run dev
```

---

## 🌐 How to Deploy on Netlify (as a Node server)

Netlify doesn't run Node servers directly — use one of these instead:

---

### Option A: Render.com (Free tier, easiest Node hosting)

1. Push your project to GitHub
2. Go to [render.com](https://render.com) → New → Web Service
3. Connect your GitHub repo
4. Set:
   - **Build Command:** `npm install`
   - **Start Command:** `node server.js`
5. Deploy → get a live URL like `https://bingo-game.onrender.com`

---

### Option B: Railway.app (Free tier)

1. Go to [railway.app](https://railway.app)
2. New Project → Deploy from GitHub repo
3. Railway auto-detects Node.js and runs `npm start`
4. Done — live in 2 minutes

---

### Option C: Heroku

```bash
# Install Heroku CLI, then:
heroku login
heroku create my-bingo-game
git push heroku main
heroku open
```

---

### Option D: VPS (DigitalOcean / AWS / Linode)

```bash
# On your server:
git clone <your-repo>
cd bingo-game
npm install

# Run with PM2 (keeps it alive)
npm install -g pm2
pm2 start server.js --name bingo
pm2 save
pm2 startup
```

Then set up Nginx as a reverse proxy:
```nginx
server {
    listen 80;
    server_name yourdomain.com;
    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}
```

---

## 🎮 How to Play

1. Enter your name, pick the **board size** (5×5 to 8×8, or custom 3–10) and **lines to win** (default 5, up to 2×size+2)
2. Click **Create Room** → share the invite link, QR code or 6-character code
3. Friends open the link or scan the QR (or enter the code and click **Join Room**), up to 6 players
4. Host clicks **Start Game**; everyone arranges numbers **1–N²** on their secret N×N card (or uses Auto Fill)
5. Players take turns calling numbers on the **Draw Board** — each call is marked on every card
6. First to complete the chosen number of lines (rows, columns or diagonals) wins
7. The scoreboard counts wins across rematches while players stay in the room

---

## 🔌 Server Architecture

- All game state lives on the server — no cheating possible
- Rooms are cleaned up after 2 hours of inactivity
- Bingo is validated server-side before declaring a winner
- If a player disconnects, the opponent is notified and the room is cleaned up

### Socket Events (Client → Server)
| Event | Payload | Description |
|-------|---------|-------------|
| `create_room` | `{ solo, name, size, winLines }` | Create a new room, get a code |
| `join_room` | `{ code, name }` | Join an existing room |
| `set_name` | `{ name }` | Rename yourself while in the waiting room |
| `submit_card` | `{ card }` | Submit your N×N number arrangement |
| `call_number` | `{ num }` | Call a number (1–N²) on the draw board |

### Socket Events (Server → Client)
| Event | Payload | Description |
|-------|---------|-------------|
| `room_created` | `{ code }` | Room created with this code |
| `room_joined` | `{ code }` | Successfully joined room |
| `both_connected` | `{ code, hostId, guestId }` | Both players in room, go to setup |
| `card_accepted` | — | Card validated and stored |
| `opponent_ready` | — | Opponent submitted their card |
| `game_start` | `{ myCard, oppCard, called, myId }` | Game begins |
| `number_called` | `{ num, called[] }` | A number was called |
| `game_over` | `{ winnerId, myCard, oppCard, called[] }` | Game ended, cards revealed |
| `opponent_disconnected` | — | Other player left |
| `error` | `{ msg }` | Something went wrong |

---

## ⚙️ Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Port the server listens on |
