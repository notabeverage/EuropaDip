import express from 'express';
import http from 'http';
import path from 'path';
import { WebSocket, WebSocketServer } from 'ws';
import {
  adjustPowerSupplyForTest,
  authenticateRoomJoin,
  clearAllBuildOrdersForSession,
  clearAllOrdersForSession,
  clearAllRetreatOrdersForSession,
  clearBuildOrderForSession,
  clearOrderForSession,
  clearRetreatOrderForSession,
  createRoom,
  getRoomViewForSession,
  getSessionByToken,
  gmDemoRandomizeAndLockForSession,
  gmTakeoverPowerForSession,
  gmTogglePauseForSession,
  initRoomStore,
  invokeAdjudicatorHook,
  resolveBuildsForSession,
  setRoomPhaseForSession,
  stageBuildOrderForSession,
  stageOrderForSession,
  stageRetreatOrderForSession,
  startDeadlineScheduler,
  submitOrdersForSession,
  toggleDrawVoteForSession,
  type SessionInfo,
} from './src/server/gameStore.ts';

const PORT = 3000;

interface AuthedSocket {
  ws: WebSocket;
  session: SessionInfo;
}

const roomSockets = new Map<string, Set<AuthedSocket>>();

function broadcastRoomUpdate(roomCode: string): void {
  const clients = roomSockets.get(roomCode);
  if (!clients) return;

  for (const client of clients) {
    if (client.ws.readyState !== WebSocket.OPEN) continue;
    const filteredView = getRoomViewForSession(client.session);
    if (!filteredView) continue;
    client.ws.send(
      JSON.stringify({
        type: 'state:update',
        payload: filteredView,
      })
    );
  }
}

function extractBearerToken(req: express.Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice('Bearer '.length).trim();
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  // Create a new Europa Diplomacy room with 7 unique power passcodes + 1 Game Master passcode
  app.post('/api/rooms', (req, res) => {
    const roomName = typeof req.body?.roomName === 'string' ? req.body.roomName : undefined;
    const ordersDeadlineHours =
      typeof req.body?.ordersDeadlineHours === 'number' ? req.body.ordersDeadlineHours : undefined;
    const retreatBuildDeadlineHours =
      typeof req.body?.retreatBuildDeadlineHours === 'number'
        ? req.body.retreatBuildDeadlineHours
        : undefined;
    const credentials = createRoom(roomName, ordersDeadlineHours, retreatBuildDeadlineHours);
    res.status(201).json(credentials);
  });

  // Authenticate into a room using Room Code + Power Passcode or Game Master Passcode
  app.post('/api/rooms/join', (req, res) => {
    const roomCode = typeof req.body?.roomCode === 'string' ? req.body.roomCode : '';
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';

    if (!roomCode.trim() || !passcode.trim()) {
      res.status(400).json({ error: 'Room code and passcode are required.' });
      return;
    }

    const auth = authenticateRoomJoin(roomCode, passcode);
    if (!auth) {
      res.status(401).json({ error: 'Invalid room code or passcode.' });
      return;
    }

    res.json({
      token: auth.session.token,
      view: auth.view,
    });
  });

  // Fetch Fog-of-War filtered state for the authenticated session
  app.get('/api/rooms/:code/state', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const view = getRoomViewForSession(session);
    if (!view) {
      res.status(404).json({ error: 'Operation room not found.' });
      return;
    }
    res.json(view);
  });

  // Stage a validated order for one friendly unit
  app.put('/api/rooms/:code/orders', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const order = req.body?.order;
    if (!order || typeof order.unitId !== 'string' || typeof order.type !== 'string') {
      res.status(400).json({ error: 'Invalid order payload.' });
      return;
    }

    const result = stageOrderForSession(session, order);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Clear a staged order for one friendly unit
  app.delete('/api/rooms/:code/orders/:unitId', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const result = clearOrderForSession(session, req.params.unitId);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Clear all staged orders for the authenticated power
  app.delete('/api/rooms/:code/orders', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const result = clearAllOrdersForSession(session);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Stage a validated Retreat / Disband order for one dislodged unit
  app.put('/api/rooms/:code/retreats', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const retreatOrder = req.body?.retreatOrder;
    if (
      !retreatOrder ||
      typeof retreatOrder.unitId !== 'string' ||
      typeof retreatOrder.action !== 'string'
    ) {
      res.status(400).json({ error: 'Invalid retreat order payload.' });
      return;
    }

    const result = stageRetreatOrderForSession(session, retreatOrder);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Clear a staged Retreat order for one dislodged unit
  app.delete('/api/rooms/:code/retreats/:unitId', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const result = clearRetreatOrderForSession(session, req.params.unitId);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Clear all staged Retreat orders for the authenticated power
  app.delete('/api/rooms/:code/retreats', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const result = clearAllRetreatOrdersForSession(session);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Clear all staged build orders for the authenticated power
  app.delete('/api/rooms/:code/builds', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const result = clearAllBuildOrdersForSession(session);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Lock/Submit orders for the current turn (triggers automatic adjudication when all active powers lock)
  app.post('/api/rooms/:code/submit', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const result = submitOrdersForSession(session);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Game Master: Force-adjudicate current phase immediately
  app.post('/api/rooms/:code/adjudicate', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const hook = invokeAdjudicatorHook(session);
    if (!hook.ok) {
      res.status(403).json({ error: hook.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(hook.result);
  });

  // Game Master: Set & lock random valid orders for all active powers in current phase & adjudicate
  app.post('/api/rooms/:code/gm/demo-random', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const result = gmDemoRandomizeAndLockForSession(session);
    if (!result.ok) {
      res.status(403).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json({ view: result.view, resolutionLog: result.resolutionLog });
  });

  // Game Master: Restore a power out of Civil Disorder (player takeover)
  app.post('/api/rooms/:code/gm/takeover', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const powerId = typeof req.body?.powerId === 'string' ? req.body.powerId : '';
    const result = gmTakeoverPowerForSession(session, powerId);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Surviving Power: Toggle unanimous Draw Vote
  app.post('/api/rooms/:code/draw-vote', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const result = toggleDrawVoteForSession(session);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Game Master: Pause or resume match timer & adjudication
  app.post('/api/rooms/:code/gm/pause', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const paused = typeof req.body?.paused === 'boolean' ? req.body.paused : undefined;
    const result = gmTogglePauseForSession(session, paused);
    if (!result.ok) {
      res.status(403).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Stage a Build / Disband / Waive selection for a slot during the Build phase
  app.put('/api/rooms/:code/builds', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const slotKey = typeof req.body?.slotKey === 'string' ? req.body.slotKey : '';
    const buildOrder = req.body?.buildOrder;
    if (!slotKey || !buildOrder || typeof buildOrder.action !== 'string') {
      res.status(400).json({ error: 'Invalid build order payload.' });
      return;
    }

    const result = stageBuildOrderForSession(session, slotKey, buildOrder);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Clear a staged Build / Disband / Waive slot
  app.delete('/api/rooms/:code/builds/:slotKey', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const result = clearBuildOrderForSession(session, req.params.slotKey);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Game Master: Switch phase between Orders, Retreat, and Build
  app.post('/api/rooms/:code/phase', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const rawPhase = req.body?.phase;
    const phase = rawPhase === 'Build' ? 'Build' : rawPhase === 'Retreat' ? 'Retreat' : 'Orders';
    const result = setRoomPhaseForSession(session, phase);
    if (!result.ok) {
      res.status(403).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Game Master: Adjust supply count (+1/-1 SC) for testing Build / Disband adjustments
  app.post('/api/rooms/:code/test-adjustment', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const powerId = typeof req.body?.powerId === 'string' ? req.body.powerId : '';
    const delta = req.body?.delta === -1 ? -1 : 1;
    const result = adjustPowerSupplyForTest(session, powerId, delta);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  // Game Master: Commit staged Build / Disband orders to units and advance to Spring Orders
  app.post('/api/rooms/:code/resolve-builds', (req, res) => {
    const token = extractBearerToken(req);
    const session = getSessionByToken(token);
    if (!session || session.roomCode !== req.params.code.toUpperCase()) {
      res.status(401).json({ error: 'Unauthorized session for this operation.' });
      return;
    }

    const result = resolveBuildsForSession(session);
    if (!result.ok) {
      res.status(403).json({ error: result.error });
      return;
    }

    broadcastRoomUpdate(session.roomCode);
    res.json(result.view);
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = request.url || '';
    if (urlPath.startsWith('/ws')) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (ws) => {
    let registeredEntry: AuthedSocket | null = null;

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; token?: string };
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          const session = getSessionByToken(msg.token);
          if (!session) {
            ws.send(JSON.stringify({ type: 'error', error: 'Invalid session token.' }));
            return;
          }

          if (registeredEntry) {
            roomSockets.get(registeredEntry.session.roomCode)?.delete(registeredEntry);
          }

          registeredEntry = { ws, session };
          const set = roomSockets.get(session.roomCode) ?? new Set<AuthedSocket>();
          set.add(registeredEntry);
          roomSockets.set(session.roomCode, set);

          const view = getRoomViewForSession(session);
          if (view) {
            ws.send(JSON.stringify({ type: 'state:update', payload: view }));
          }
        }
      } catch {
        // Ignore malformed websocket frames
      }
    });

    ws.on('close', () => {
      if (registeredEntry) {
        roomSockets.get(registeredEntry.session.roomCode)?.delete(registeredEntry);
      }
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  await initRoomStore();
  startDeadlineScheduler(broadcastRoomUpdate);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Europa Sub-Crustal Command server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
