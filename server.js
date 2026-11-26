const WebSocket = require("ws");
const http = require("http");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 3000);
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Top-Down Grand Prix multiplayer server is running.");
});
const wss = new WebSocket.Server({ server });

const rooms = new Map();
const clients = new Map();

function makeId() {
  return crypto.randomBytes(8).toString("hex");
}
function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  } while (rooms.has(code));
  return code;
}
function send(ws, type, data = {}) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, ...data }));
}
function roomSnapshot(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    maxPlayers: room.maxPlayers,
    status: room.status,
    players: room.players.map(p => ({ id: p.id, name: p.name, ready: p.ready }))
  };
}
function broadcastRoom(room) {
  const payload = { type: "room_update", room: roomSnapshot(room) };
  for (const player of room.players) {
    if (player.ws.readyState === WebSocket.OPEN) player.ws.send(JSON.stringify(payload));
  }
}
function removePlayer(ws) {
  const client = clients.get(ws);
  if (!client) return;
  clients.delete(ws);
  const room = rooms.get(client.roomCode);
  if (!room) return;
  room.players = room.players.filter(p => p.ws !== ws);
  if (room.players.length === 0) {
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === client.playerId) {
    room.hostId = room.players[0].id;
    send(room.players[0].ws, "host_changed", { message: "O anfitrião saiu. Você agora é o anfitrião." });
  }
  if (room.status === "racing" && room.players.length < 2) room.status = "waiting";
  broadcastRoom(room);
}
function fail(ws, message) {
  send(ws, "error", { message });
}

wss.on("connection", ws => {
  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); }
    catch { return fail(ws, "Mensagem inválida."); }

    if (msg.type === "create_room") {
      if (clients.has(ws)) return fail(ws, "Você já está em uma sala.");
      const name = String(msg.name || "Jogador").trim().slice(0, 18) || "Jogador";
      const maxPlayers = Number(msg.maxPlayers);
      if (![2, 3, 4, 5, 6, 7, 8].includes(maxPlayers)) return fail(ws, "Escolha um limite entre 2 e 8 jogadores.");
      const code = makeRoomCode();
      const playerId = makeId();
      const room = { code, hostId: playerId, maxPlayers, status: "waiting", players: [] };
      room.players.push({ id: playerId, name, ready: true, ws });
      rooms.set(code, room);
      clients.set(ws, { roomCode: code, playerId });
      send(ws, "room_created", { room: roomSnapshot(room), playerId });
      broadcastRoom(room);
      return;
    }

    if (msg.type === "join_room") {
      if (clients.has(ws)) return fail(ws, "Você já está em uma sala.");
      const code = String(msg.code || "").trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) return fail(ws, "Sala não encontrada. Confira o código.");
      if (room.status !== "waiting") return fail(ws, "Essa corrida já começou.");
      if (room.players.length >= room.maxPlayers) return fail(ws, "Essa sala está cheia.");
      const playerId = makeId();
      const name = String(msg.name || "Jogador").trim().slice(0, 18) || "Jogador";
      room.players.push({ id: playerId, name, ready: true, ws });
      clients.set(ws, { roomCode: code, playerId });
      send(ws, "room_joined", { room: roomSnapshot(room), playerId });
      broadcastRoom(room);
      return;
    }

    const client = clients.get(ws);
    if (!client) return fail(ws, "Entre ou crie uma sala primeiro.");
    const room = rooms.get(client.roomCode);
    if (!room) return fail(ws, "A sala não existe mais.");

    if (msg.type === "start_race") {
      if (client.playerId !== room.hostId) return fail(ws, "Somente o anfitrião pode iniciar a corrida.");
      if (room.players.length < 2) return fail(ws, "É necessário pelo menos 2 jogadores.");
      if (room.status !== "waiting") return fail(ws, "A corrida já foi iniciada.");
      room.status = "racing";
      broadcastRoom(room);
      for (const player of room.players) send(player.ws, "race_start", { roomCode: room.code });
      return;
    }

    if (msg.type === "leave_room") {
      removePlayer(ws);
      send(ws, "left_room");
      return;
    }

    if (msg.type === "race_state") {
      if (room.status !== "racing") return;
      // Relay de estado: o servidor apenas encaminha os dados dos jogadores.
      const state = {
        type: "opponent_state",
        playerId: client.playerId,
        state: msg.state
      };
      for (const player of room.players) {
        if (player.id !== client.playerId && player.ws.readyState === WebSocket.OPEN) {
          player.ws.send(JSON.stringify(state));
        }
      }
    }
  });

  ws.on("close", () => removePlayer(ws));
  ws.on("error", () => removePlayer(ws));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor multiplayer ativo na porta ${PORT}`);
  console.log(`Teste local: http://localhost:${PORT}`);
});
