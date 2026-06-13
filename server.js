const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
app.use(express.static(path.join(__dirname, 'public')));

// ─── Constants ────────────────────────────────────────────────────
const MAP       = 4000;
const TICK_RATE = 20;          // server ticks per second
const ASTEROID_N = 65;
const BULLET_SPEED = 14;
const BULLET_TTL   = 55;       // ticks before bullet disappears
const BASE_HEAL    = 8;        // HP/sec when near base
const BASE_R       = 160;      // base interaction radius
const MINE_R       = 48;       // auto-mine radius
const SHIP_R       = 16;       // collision radius
const RESPAWN_MS   = 4000;

// ─── New: Base & Zone ─────────────────────────────────────────────
const BASE_MAX_HP     = 4000;
const BASE_HIT_R      = 88;     // 기지 히트박스 반경
const BASE_DMG_RATIO  = 0.4;    // 총알이 기지에 주는 데미지 비율
const ZONE_R          = 160;    // 중앙 구역 반경
const ZONE_X          = MAP / 2;
const ZONE_Y          = MAP / 2;
const ZONE_SPEED      = 0.018;  // 점령 속도 (초당, 플레이어 1명당)
const ZONE_HEAL_HP    = 20;     // 점령 시 기지 회복 HP/초
const RESET_DELAY_MS  = 10000;  // 승리 후 리셋 대기시간

const BASES = [
  { x: 380,        y: MAP / 2 },   // Team 0 — Blue
  { x: MAP - 380,  y: MAP / 2 },   // Team 1 — Red
];

// Upgrade costs per level (0→1, 1→2, ..., 4→5)
const UPGRADE_COSTS = [60, 140, 280, 560, 1100];

function calcStats(upg) {
  return {
    speed:    3.0 + upg.speed    * 0.65,
    damage:   12  + upg.damage   * 7,
    fireRate: Math.max(150, 450 - upg.fireRate * 65),  // ms between shots
    maxHp:    100 + upg.maxHp    * 30,
  };
}

// ─── Room factory ────────────────────────────────────────────────
const rooms = {};

function makeRoom(id) {
  return {
    id,
    players:   {},
    bullets:   [],
    asteroids: Array.from({ length: ASTEROID_N }, (_, i) => makeAsteroid(i)),
    bulletSeq: 0,
    loop:      null,
    // ── New ──
    baseHp:    [BASE_MAX_HP, BASE_MAX_HP],
    zone:      { progress: 0 },   // -1 = team1 점령, +1 = team0 점령
    gameOver:  false,
  };
}

function resetRoom(room) {
  room.baseHp   = [BASE_MAX_HP, BASE_MAX_HP];
  room.zone     = { progress: 0 };
  room.gameOver = false;
  room.bullets  = [];
  for (const a of room.asteroids) Object.assign(a, makeAsteroid(a.id));
  for (const p of Object.values(room.players)) {
    const b = BASES[p.team];
    p.x = b.x + (Math.random() - 0.5) * 110;
    p.y = b.y + (Math.random() - 0.5) * 110;
    const st = calcStats(p.upgrades);
    p.hp = st.maxHp; p.maxHp = st.maxHp;
    p.alive = true;
    p.crystals = Math.floor(p.crystals * 0.3);
    p.score = 0; p.kills = 0;
    p.upgrades = { speed: 0, damage: 0, fireRate: 0, maxHp: 0 };
  }
  io.to(room.id).emit('reset', {});
}

function makeAsteroid(id) {
  const sizes = [16, 28, 44];
  const size  = sizes[Math.floor(Math.random() * sizes.length)];
  let x, y;
  // Keep asteroids away from bases
  do {
    x = 150 + Math.random() * (MAP - 300);
    y = 150 + Math.random() * (MAP - 300);
  } while (
    Math.hypot(x - BASES[0].x, y - BASES[0].y) < 320 ||
    Math.hypot(x - BASES[1].x, y - BASES[1].y) < 320
  );
  return {
    id, x, y, size,
    hp: size * 3, maxHp: size * 3,
    yield: Math.ceil(size / 14),
    alive: true,
    respawnAt: 0,
  };
}

function makePlayer(sid, name, team) {
  const b = BASES[team];
  return {
    id:    sid,
    name:  (name || 'PILOT').slice(0, 14).toUpperCase(),
    team,
    x: b.x + (Math.random() - 0.5) * 120,
    y: b.y + (Math.random() - 0.5) * 120,
    angle: team === 0 ? 0 : Math.PI,
    hp: 100, maxHp: 100,
    crystals: 0,
    score:    0,
    kills:    0,
    alive:    true,
    respawnAt: 0,
    lastShot:  0,
    upgrades: { speed: 0, damage: 0, fireRate: 0, maxHp: 0 },
    input: { up: false, down: false, left: false, right: false, angle: 0, fire: false },
  };
}

// ─── Game loop ───────────────────────────────────────────────────
function startRoom(room) {
  room.loop = setInterval(() => tick(room), 1000 / TICK_RATE);
}

function tick(room) {
  if (room.gameOver) return;
  const now = Date.now();
  const ps  = Object.values(room.players);

  // ── Players ──
  for (const p of ps) {
    // Respawn
    if (!p.alive) {
      if (now >= p.respawnAt) {
        const b = BASES[p.team];
        p.x = b.x + (Math.random() - 0.5) * 110;
        p.y = b.y + (Math.random() - 0.5) * 110;
        const st = calcStats(p.upgrades);
        p.hp    = st.maxHp;
        p.maxHp = st.maxHp;
        p.alive = true;
      }
      continue;
    }

    const st  = calcStats(p.upgrades);
    const inp = p.input;

    // Movement
    let dx = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    let dy = (inp.down  ? 1 : 0) - (inp.up   ? 1 : 0);
    const len = Math.hypot(dx, dy);
    if (len > 0) { dx /= len; dy /= len; }

    p.x     = Math.max(20, Math.min(MAP - 20, p.x + dx * st.speed));
    p.y     = Math.max(20, Math.min(MAP - 20, p.y + dy * st.speed));
    p.angle = inp.angle;
    p.maxHp = st.maxHp;
    p.hp    = Math.min(p.hp, p.maxHp);

    // Heal at own base
    const base = BASES[p.team];
    if (Math.hypot(p.x - base.x, p.y - base.y) < BASE_R) {
      p.hp = Math.min(p.maxHp, p.hp + BASE_HEAL / TICK_RATE);
    }

    // Auto-mine nearby asteroids
    for (const a of room.asteroids) {
      if (!a.alive) continue;
      if (Math.hypot(p.x - a.x, p.y - a.y) < MINE_R + a.size) {
        a.hp -= 2;
        if (a.hp <= 0) {
          a.alive     = false;
          a.respawnAt = now + 9000;
          p.crystals += a.yield;
          p.score    += a.yield;
        }
      }
    }

    // Shooting
    if (inp.fire && now - p.lastShot >= st.fireRate) {
      p.lastShot = now;
      room.bullets.push({
        id:   room.bulletSeq++,
        x:    p.x + Math.cos(inp.angle) * 24,
        y:    p.y + Math.sin(inp.angle) * 24,
        vx:   Math.cos(inp.angle) * BULLET_SPEED,
        vy:   Math.sin(inp.angle) * BULLET_SPEED,
        owner: p.id,
        team:  p.team,
        dmg:   st.damage,
        ttl:   BULLET_TTL,
      });
    }
  }

  // ── Bullets ──
  const liveBullets = [];
  for (const b of room.bullets) {
    b.x  += b.vx;
    b.y  += b.vy;
    b.ttl--;
    if (b.ttl <= 0 || b.x < 0 || b.x > MAP || b.y < 0 || b.y > MAP) continue;

    let hit = false;

    // 플레이어 명중 체크
    for (const p of ps) {
      if (!p.alive || p.id === b.owner || p.team === b.team) continue;
      if (Math.hypot(p.x - b.x, p.y - b.y) < SHIP_R) {
        p.hp -= b.dmg;
        hit = true;
        if (p.hp <= 0) {
          p.alive     = false;
          p.respawnAt = now + RESPAWN_MS;
          const drop   = Math.floor(p.crystals * 0.4);
          p.crystals  -= drop;
          const killer = room.players[b.owner];
          if (killer) {
            killer.crystals += drop;
            killer.score    += 100;
            killer.kills    += 1;
          }
          io.to(p.id).emit('died', { by: killer?.name || '???' });
        }
        break;
      }
    }

    // 적 기지 명중 체크
    if (!hit) {
      const enemyTeam = b.team === 0 ? 1 : 0;
      const eBase = BASES[enemyTeam];
      if (Math.hypot(b.x - eBase.x, b.y - eBase.y) < BASE_HIT_R) {
        hit = true;
        room.baseHp[enemyTeam] = Math.max(0,
          room.baseHp[enemyTeam] - b.dmg * BASE_DMG_RATIO
        );
        // 승리 조건 체크
        if (room.baseHp[enemyTeam] <= 0 && !room.gameOver) {
          room.gameOver = true;
          io.to(room.id).emit('gameover', { winner: b.team });
          setTimeout(() => resetRoom(room), RESET_DELAY_MS);
        }
      }
    }

    if (!hit) liveBullets.push(b);
  }
  room.bullets = liveBullets;

  // ── Asteroid respawn ──
  for (const a of room.asteroids) {
    if (!a.alive && now >= a.respawnAt) {
      Object.assign(a, makeAsteroid(a.id));
    }
  }

  // ── Zone capture ──
  const inZone = [0, 0];
  for (const p of ps) {
    if (!p.alive) continue;
    if (Math.hypot(p.x - ZONE_X, p.y - ZONE_Y) < ZONE_R) inZone[p.team]++;
  }
  const diff = inZone[0] - inZone[1];
  if (diff !== 0) {
    room.zone.progress = Math.max(-1, Math.min(1,
      room.zone.progress + diff * ZONE_SPEED / TICK_RATE
    ));
  }
  // Zone heal: 완전 점령 시 해당 팀 기지 회복
  if (room.zone.progress >= 1) {
    room.baseHp[0] = Math.min(BASE_MAX_HP, room.baseHp[0] + ZONE_HEAL_HP / TICK_RATE);
  } else if (room.zone.progress <= -1) {
    room.baseHp[1] = Math.min(BASE_MAX_HP, room.baseHp[1] + ZONE_HEAL_HP / TICK_RATE);
  }

  // ── Broadcast ──
  io.to(room.id).emit('gs', {
    players: ps.map(p => ({
      id: p.id, name: p.name, team: p.team,
      x: p.x, y: p.y, angle: p.angle,
      hp: p.hp, maxHp: p.maxHp,
      crystals: p.crystals, score: p.score, kills: p.kills,
      alive: p.alive,
      upgrades: p.upgrades,
    })),
    bullets: room.bullets.map(b => ({
      id: b.id, x: b.x, y: b.y, team: b.team,
    })),
    asteroids: room.asteroids
      .filter(a => a.alive)
      .map(a => ({ id: a.id, x: a.x, y: a.y, size: a.size, hp: a.hp, maxHp: a.maxHp })),
    baseHp:  room.baseHp,
    baseMax: BASE_MAX_HP,
    zone:    room.zone,
  });
}

// ─── Socket.io ───────────────────────────────────────────────────
io.on('connection', socket => {
  let room   = null;
  let player = null;

  socket.on('join', ({ roomId, name }) => {
    const rid = (roomId || 'lobby')
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 12) || 'lobby';

    if (!rooms[rid]) {
      rooms[rid] = makeRoom(rid);
      startRoom(rooms[rid]);
    }
    room = rooms[rid];

    const counts = [0, 0];
    for (const p of Object.values(room.players)) counts[p.team]++;
    const team = counts[0] <= counts[1] ? 0 : 1;

    player = makePlayer(socket.id, name, team);
    room.players[socket.id] = player;
    socket.join(rid);

    socket.emit('init', {
      id:    socket.id,
      team,
      map:   MAP,
      bases: BASES,
      costs: UPGRADE_COSTS,
    });
  });

  socket.on('input', inp => {
    if (player?.alive) player.input = inp;
  });

  socket.on('upgrade', stat => {
    if (!player) return;
    const validStats = ['speed', 'damage', 'fireRate', 'maxHp'];
    if (!validStats.includes(stat)) return;
    const lvl  = player.upgrades[stat];
    if (lvl >= 5) return;
    const cost = UPGRADE_COSTS[lvl];
    if (player.crystals < cost) return;

    player.crystals -= cost;
    player.upgrades[stat] = lvl + 1;

    if (stat === 'maxHp') {
      player.hp = Math.min(player.hp + 30, calcStats(player.upgrades).maxHp);
    }

    socket.emit('upg', {
      upgrades: player.upgrades,
      crystals: player.crystals,
    });
  });

  socket.on('disconnect', () => {
    if (!room || !player) return;
    delete room.players[player.id];
    if (Object.keys(room.players).length === 0) {
      clearInterval(room.loop);
      delete rooms[room.id];
    }
  });
});

// ─── Start ───────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () =>
  console.log(`🚀 STARSHIP.IO running → http://localhost:${PORT}`)
);
