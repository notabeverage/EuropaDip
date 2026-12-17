import { useState, type FormEvent } from 'react';
import { BookOpen, Copy, Check, Shield, KeyRound, Plus, ArrowRight } from 'lucide-react';
import type { RoomCredentialsPayload, TheatreViewState } from '../shared/types.ts';

interface LobbyScreenProps {
  createdCredentials: RoomCredentialsPayload | null;
  onCredentialsCreated: (creds: RoomCredentialsPayload) => void;
  onAuthenticated: (token: string, view: TheatreViewState, passcode?: string) => void;
  onOpenMapGuide: () => void;
}

export function LobbyScreen({
  createdCredentials,
  onCredentialsCreated,
  onAuthenticated,
  onOpenMapGuide,
}: LobbyScreenProps) {
  const [mode, setMode] = useState<'join' | 'create'>('join');
  const [roomCode, setRoomCode] = useState(createdCredentials?.roomCode ?? '');
  const [passcode, setPasscode] = useState('');
  const [newRoomName, setNewRoomName] = useState('Operation Europa');
  const [ordersDeadlineDays, setOrdersDeadlineDays] = useState(3);
  const [retreatBuildDeadlineDays, setRetreatBuildDeadlineDays] = useState(3);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  async function joinWithCredentials(code: string, secret: string) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/rooms/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode: code, passcode: secret }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Unable to authenticate into operation.');
        return;
      }
      onAuthenticated(data.token, data.view, secret.trim());
    } catch {
      setError('Network error while connecting to command server.');
    } finally {
      setLoading(false);
    }
  }

  async function handleJoinSubmit(e: FormEvent) {
    e.preventDefault();
    await joinWithCredentials(roomCode, passcode);
  }

  async function handleCreateRoom(e?: FormEvent) {
    if (e) e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomName: newRoomName,
          ordersDeadlineHours: Math.max(1, Math.round(ordersDeadlineDays * 24)),
          retreatBuildDeadlineHours: Math.max(1, Math.round(retreatBuildDeadlineDays * 24)),
        }),
      });
      const data = (await res.json()) as RoomCredentialsPayload;
      if (!res.ok) {
        setError('Could not create operation room.');
        return;
      }
      onCredentialsCreated(data);
      setRoomCode(data.roomCode);
      setMode('join');
    } catch {
      setError('Network error while creating operation.');
    } finally {
      setLoading(false);
    }
  }

  function copyValue(key: string, value: string) {
    navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1500);
  }

  return (
    <div className="min-h-screen w-full bg-[#070B10] text-slate-200 flex flex-col">
      {/* 3-Zone Top Bar */}
      <header className="h-14 px-6 border-b border-slate-800/80 flex items-center justify-between gap-8 shrink-0">
        <div className="font-display text-lg font-bold tracking-wide text-slate-100 whitespace-nowrap shrink-0">
          Europa Command
        </div>
        <div className="hidden md:flex items-center gap-6 text-xs text-slate-400">
          <span className="whitespace-nowrap shrink-0">Three-Tiered Spherical Theatre</span>
          <span aria-hidden="true">·</span>
          <span className="whitespace-nowrap shrink-0">7 Powers</span>
          <span aria-hidden="true">·</span>
          <span className="whitespace-nowrap shrink-0">Unit-Level Fog of War</span>
        </div>
        <button
          type="button"
          onClick={onOpenMapGuide}
          className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#111924] border border-slate-700/80 rounded-md hover:border-sky-500/60 hover:text-sky-300 transition-colors whitespace-nowrap shrink-0"
        >
          <BookOpen className="w-3.5 h-3.5" />
          Map Authoring Guide
        </button>
      </header>

      <main className="flex-1 overflow-y-auto tactical-scroll flex items-center justify-center p-6">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          {/* Left Column: Auth & Room Controls */}
          <section className="lg:col-span-6 bg-[#0D141E] border border-slate-800/90 rounded-lg p-7 flex flex-col justify-between">
            <div>
              <div className="text-xs text-sky-400 font-medium tracking-wide mb-2">
                Jovian Theatre · Tactical Staging
              </div>
              <h1 className="font-display text-3xl font-bold text-slate-100 leading-tight mb-3 text-balance">
                Sub-Crustal Diplomacy Across Three Concentric Worlds
              </h1>
              <p className="text-sm text-slate-400 leading-relaxed mb-6">
                Join an active operation with your power passcode to inspect surface telemetry and sensor-limited Ice Cave and Ocean depths, or sign in as Game Master for full omniscient oversight.
              </p>

              {/* Segmented Mode Switcher */}
              <div className="inline-flex p-1 bg-[#070B10] border border-slate-800 rounded-md mb-6">
                <button
                  type="button"
                  onClick={() => {
                    setMode('join');
                    setError(null);
                  }}
                  className={`px-4 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'join'
                      ? 'bg-[#172231] text-sky-300 border border-slate-700/60'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Join Operation
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('create');
                    setError(null);
                  }}
                  className={`px-4 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'create'
                      ? 'bg-[#172231] text-sky-300 border border-slate-700/60'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Create Operation
                </button>
              </div>

              {error && (
                <div className="mb-4 px-3.5 py-2.5 text-xs text-red-300 bg-red-950/40 border border-red-800/60 rounded-md">
                  {error}
                </div>
              )}

              {mode === 'join' ? (
                <form onSubmit={handleJoinSubmit} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Room Code
                    </label>
                    <input
                      type="text"
                      value={roomCode}
                      onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                      placeholder="e.g. K7M2P9"
                      className="w-full px-3.5 py-2.5 bg-[#070B10] border border-slate-700/80 rounded-md font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Power or Game Master Passcode
                    </label>
                    <input
                      type="password"
                      value={passcode}
                      onChange={(e) => setPasscode(e.target.value)}
                      placeholder="e.g. JOV-8X2K1 or GM-..."
                      className="w-full px-3.5 py-2.5 bg-[#070B10] border border-slate-700/80 rounded-md font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                      required
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-sm rounded-md transition-colors whitespace-nowrap"
                  >
                    <KeyRound className="w-4 h-4" />
                    {loading ? 'Authenticating...' : 'Enter Command Theatre'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleCreateRoom} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Operation Title
                    </label>
                    <input
                      type="text"
                      value={newRoomName}
                      onChange={(e) => setNewRoomName(e.target.value)}
                      maxLength={48}
                      placeholder="Operation Europa"
                      className="w-full px-3.5 py-2.5 bg-[#070B10] border border-slate-700/80 rounded-md text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Orders Timer (Days)
                      </label>
                      <input
                        type="number"
                        min={0.5}
                        max={30}
                        step={0.5}
                        value={ordersDeadlineDays}
                        onChange={(e) =>
                          setOrdersDeadlineDays(Math.max(0.5, Math.min(30, Number(e.target.value) || 3)))
                        }
                        className="w-full px-3 py-2 bg-[#070B10] border border-slate-700/80 rounded-md font-mono text-sm text-slate-100 focus:outline-none focus:border-sky-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Retreats / Builds (Days)
                      </label>
                      <input
                        type="number"
                        min={0.5}
                        max={30}
                        step={0.5}
                        value={retreatBuildDeadlineDays}
                        onChange={(e) =>
                          setRetreatBuildDeadlineDays(
                            Math.max(0.5, Math.min(30, Number(e.target.value) || 3))
                          )
                        }
                        className="w-full px-3 py-2 bg-[#070B10] border border-slate-700/80 rounded-md font-mono text-sm text-slate-100 focus:outline-none focus:border-sky-500"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-sm rounded-md transition-colors whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4" />
                    {loading ? 'Generating Operation...' : 'Generate Room & 7 Power Passcodes'}
                  </button>
                </form>
              )}
            </div>

            <div className="mt-6 pt-5 border-t border-slate-800/80 flex items-center justify-between gap-4">
              <div className="text-xs text-slate-400">
                Testing solo? Spin up a sandbox operation with instant passcode switching.
              </div>
              <button
                type="button"
                onClick={() => handleCreateRoom()}
                disabled={loading}
                className="px-3.5 py-2 text-xs font-medium bg-[#15202E] hover:bg-[#1C2B3D] text-amber-300 border border-amber-500/30 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                Quick Demo Room
              </button>
            </div>
          </section>

          {/* Right Column: Generated Room Passcode Sheet OR Theatre Briefing */}
          <section className="lg:col-span-6 bg-[#0D141E] border border-slate-800/90 rounded-lg p-7 flex flex-col justify-between">
            {createdCredentials ? (
              <div className="flex flex-col h-full">
                <div className="flex items-center justify-between gap-4 mb-4">
                  <div>
                    <div className="text-xs text-amber-400 font-medium">Operation Provisioned</div>
                    <h2 className="font-display text-xl font-bold text-slate-100">
                      {createdCredentials.roomName}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyValue('room', createdCredentials.roomCode)}
                    className="inline-flex items-center gap-2 px-3 py-1.5 bg-[#070B10] border border-slate-700 rounded-md font-mono text-sm text-sky-300 hover:border-sky-500/60 whitespace-nowrap shrink-0"
                  >
                    <span>{createdCredentials.roomCode}</span>
                    {copiedKey === 'room' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>

                <p className="text-xs text-slate-400 mb-4">
                  Share each passcode privately with its player, or click Enter on any row below to inspect that power&apos;s Fog of War view immediately.
                </p>

                {/* Game Master Credential */}
                <div className="mb-3 p-3 bg-[#070B10] border border-amber-500/30 rounded-md flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                      <Shield className="w-3.5 h-3.5 shrink-0" />
                      <span>Game Master (Full Vision)</span>
                    </div>
                    <div className="font-mono text-xs text-slate-300 mt-0.5 tabular-nums">
                      {createdCredentials.gameMasterPasscode}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => copyValue('gm', createdCredentials.gameMasterPasscode)}
                      className="p-1.5 text-slate-400 hover:text-slate-200 border border-slate-800 rounded"
                      title="Copy GM Passcode"
                    >
                      {copiedKey === 'gm' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        joinWithCredentials(
                          createdCredentials.roomCode,
                          createdCredentials.gameMasterPasscode
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-amber-500/15 text-amber-300 border border-amber-500/40 rounded hover:bg-amber-500/25 whitespace-nowrap"
                    >
                      Enter <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {/* 7 Power Credentials */}
                <div className="space-y-2 overflow-y-auto tactical-scroll pr-1 max-h-72">
                  {createdCredentials.powerPasscodes.map((p) => (
                    <div
                      key={p.powerId}
                      className="px-3 py-2 bg-[#070B10] border border-slate-800/80 rounded-md flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-sm shrink-0"
                          style={{ backgroundColor: p.color }}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-200 truncate">
                            {p.code} · {p.name}
                          </div>
                          <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                            {p.passcode}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => copyValue(p.powerId, p.passcode)}
                          className="p-1.5 text-slate-400 hover:text-slate-200 border border-slate-800 rounded"
                          title={`Copy ${p.code} Passcode`}
                        >
                          {copiedKey === p.powerId ? (
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => joinWithCredentials(createdCredentials.roomCode, p.passcode)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#15202E] text-sky-300 border border-slate-700 rounded hover:border-sky-500/60 whitespace-nowrap"
                        >
                          Enter <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex flex-col justify-between h-full space-y-6">
                <div>
                  <div className="text-xs text-slate-400 font-medium mb-2">
                    Theatre Intelligence Architecture
                  </div>
                  <h2 className="font-display text-xl font-semibold text-slate-100 mb-4">
                    Three Layers · Three Unit Classes · Public Terrain
                  </h2>
                  <div className="space-y-4 text-xs text-slate-300">
                    <div className="p-3.5 bg-[#070B10] border border-slate-800/80 rounded-md">
                      <div className="font-semibold text-sky-300 mb-1">
                        01. Fog of War &amp; Sonar Ping [P]
                      </div>
                      <p className="text-slate-400 leading-relaxed">
                        Surface forces are public; Ice Caves use 1-hop sensors around friendly units and owned Supply Centers; Oceans have zero passive visibility. Ocean Submarines can Ping to reveal post-move results within 1 province plus Ice Caves directly above the pinging unit (spotted units receive a red ! alert).
                      </p>
                    </div>
                    <div className="p-3.5 bg-[#070B10] border border-slate-800/80 rounded-md">
                      <div className="font-semibold text-amber-300 mb-1">
                        02. 4 Starting Units · Bore/Fill [B] · Convoys
                      </div>
                      <p className="text-slate-400 leading-relaxed">
                        Each power opens with 4 units across 60 Supply Centers (31 to win; Build Anywhere): Surface Cruiser &amp; Army, Cave Army, and Flooded-Cavern Submarine. Cruisers may Bore or Fill vertical tunnels into overlapping Caves below.
                      </p>
                    </div>
                    <div className="p-3.5 bg-[#070B10] border border-slate-800/80 rounded-md">
                      <div className="font-semibold text-emerald-300 mb-1">
                        03. Phase Timers &amp; NMR Rules
                      </div>
                      <p className="text-slate-400 leading-relaxed">
                        Configurable timers (3d default) auto-adjudicate unless a power enters 0 orders (NMR → 24h grace; 3 accumulated NMRs pauses). Partial orders default remaining units to Hold with no NMR.
                      </p>
                    </div>
                  </div>
                </div>
                <div className="text-xs text-slate-500">
                  Server-enforced session isolation · Persistent turn archive &amp; deadline engine
                </div>
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
