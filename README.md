# 🎯 Bingo Multiplayer — Node.js + Socket.io

A real-time two-player Bingo game with full server-side state management.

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

1. **Player 1** opens the app → clicks **Create Room** → gets a 6-character code
2. **Player 2** opens the same URL → enters the code → clicks **Join Room**
3. Both players arrange numbers **1–25** on their secret 5×5 card (or use Auto Fill)
4. Both click **Ready to Play**
5. Either player can click any number on the **center Draw Board** — it's marked on both cards
6. First to complete **5 in a row** (horizontal, vertical, or diagonal) wins!

---

## 🔌 Server Architecture

- All game state lives on the server — no cheating possible
- Rooms are cleaned up after 2 hours of inactivity
- Bingo is validated server-side before declaring a winner
- If a player disconnects, the opponent is notified and the room is cleaned up

### Socket Events (Client → Server)
| Event | Payload | Description |
|-------|---------|-------------|
| `create_room` | — | Create a new room, get a code |
| `join_room` | `{ code }` | Join an existing room |
| `submit_card` | `{ card }` | Submit your 5×5 number arrangement |
| `call_number` | `{ num }` | Call a number (1–25) on the draw board |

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
