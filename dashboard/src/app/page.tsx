'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  FolderGit2,
  Globe,
  KeyRound,
  Laptop,
  LogOut,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  XCircle,
  Zap,
} from 'lucide-react';

type Tab = 'pc' | 'ai' | 'terminal' | 'tokens' | 'guide';

interface TokenUsageData {
  month: string;
  monthlyTokens: number;
  monthlyCalls: number;
  todayTokens: number;
  activeDays: number;
  daily: Array<{ day: string; label: string; tokens: number; calls: number }>;
}

interface DeviceItem {
  id: string;
  deviceName: string;
  os: string;
  accessMode: 'full_pc' | 'workspace';
  status: string;
  online: boolean;
}

interface KeyItem {
  id: string;
  label: string;
  deviceId: string;
  createdAt: string;
  revokedAt: string | null;
}

interface LiveEvent {
  id: string;
  deviceId: string;
  type:
    | 'tool_started'
    | 'tool_completed'
    | 'tool_failed'
    | 'tool_approval_required'
    | 'device_online'
    | 'device_offline';
  timestamp: string;
  toolName?: string;
  clientLabel?: string;
  args?: Record<string, unknown>;
  durationMs?: number;
  outputPreview?: unknown;
  error?: string;
  approvalId?: string;
  reason?: string;
}

interface PendingApprovalItem {
  id: string;
  deviceId: string;
  toolName: string;
  clientLabel: string;
  args: Record<string, unknown>;
  reason: string;
  createdAt: string;
}

export default function DevBridgeDashboard() {
  const [serverUrl, setServerUrl] = useState<string>(process.env.NEXT_PUBLIC_SERVER_URL ?? 'http://127.0.0.1:4000');

  const [token, setToken] = useState<string>('');
  const [userEmail, setUserEmail] = useState<string>('');
  const [authMode, setAuthMode] = useState<'login' | 'register'>('register');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authError, setAuthError] = useState('');

  const [tab, setTab] = useState<Tab>('pc');
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [keys, setKeys] = useState<KeyItem[]>([]);
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const [streamOk, setStreamOk] = useState(false);

  const [deviceName, setDeviceName] = useState('My-Windows-PC');
  const [pairResult, setPairResult] = useState<{ powershellCommand: string; directNodeCommand: string } | null>(null);
  const [keyLabel, setKeyLabel] = useState('ChatGPT');
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [createdKey, setCreatedKey] = useState<{ label: string; key: string; mcpUrl: string; bearerEndpoint: string } | null>(
    null
  );

  const [tunnel, setTunnel] = useState<{ running: boolean; publicUrl: string | null; error?: string }>({
    running: false,
    publicUrl: null,
  });
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [termFilter, setTermFilter] = useState<'all' | 'done' | 'error'>('all');
  const [tokenUsage, setTokenUsage] = useState<TokenUsageData | null>(null);
  const [safetyGuard, setSafetyGuard] = useState(true);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApprovalItem[]>([]);
  const [demoStep, setDemoStep] = useState(0);
  const terminalEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (token) return;
    const id = setInterval(() => {
      setDemoStep((s) => (s + 1) % 4);
    }, 2400);
    return () => clearInterval(id);
  }, [token]);

  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_SERVER_URL && window.location.port !== '3000') {
      setServerUrl(window.location.origin);
    }
    const saved = window.localStorage.getItem('devbridge_jwt');
    const savedEmail = window.localStorage.getItem('devbridge_email');
    if (saved) setToken(saved);
    if (savedEmail) setUserEmail(savedEmail);
  }, []);

  const refreshData = useCallback(
    async (jwt: string) => {
      if (!jwt) return;
      const headers = { Authorization: `Bearer ${jwt}` };
      const [dRes, kRes, tRes, permRes, uRes, sgRes] = await Promise.all([
        fetch(`${serverUrl}/api/devices`, { headers }),
        fetch(`${serverUrl}/api/keys`, { headers }),
        fetch(`${serverUrl}/api/tunnel/status`),
        fetch(`${serverUrl}/api/devices/permanent-command`, { headers }),
        fetch(`${serverUrl}/api/usage/tokens`, { headers }),
        fetch(`${serverUrl}/api/safety-guard`, { headers }),
      ]);
      if (dRes.status === 401) {
        window.localStorage.removeItem('devbridge_jwt');
        setToken('');
        return;
      }
      if (dRes.ok) {
        const dJson = (await dRes.json()) as { devices: DeviceItem[] };
        setDevices(dJson.devices);
        if (!selectedDeviceId && dJson.devices[0]) {
          setSelectedDeviceId(dJson.devices[0].id);
        }
      }
      if (kRes.ok) {
        const kJson = (await kRes.json()) as { keys: KeyItem[] };
        setKeys(kJson.keys);
      }
      if (tRes.ok) {
        setTunnel(await tRes.json());
      }
      if (permRes.ok) {
        const pJson = await permRes.json();
        setPairResult({
          powershellCommand: pJson.powershellCommand,
          directNodeCommand: pJson.directNodeCommand,
        });
      }
      if (uRes.ok) {
        setTokenUsage((await uRes.json()) as TokenUsageData);
      }
      if (sgRes.ok) {
        const sgJson = (await sgRes.json()) as { enabled: boolean; pending: PendingApprovalItem[] };
        setSafetyGuard(sgJson.enabled);
        setPendingApprovals(sgJson.pending ?? []);
      }
    },
    [serverUrl, selectedDeviceId]
  );

  useEffect(() => {
    if (!token) return;
    void refreshData(token);

    const es = new EventSource(`${serverUrl}/api/events/stream?token=${encodeURIComponent(token)}`);
    es.onopen = () => setStreamOk(true);
    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as { kind: string; events?: LiveEvent[]; event?: LiveEvent };
        if (parsed.kind === 'snapshot' && parsed.events) {
          setEvents(parsed.events);
        } else if (parsed.kind === 'event' && parsed.event) {
          setEvents((prev) => [parsed.event!, ...prev].slice(0, 100));
          if (parsed.event.type === 'tool_approval_required' && parsed.event.approvalId) {
            setPendingApprovals((prev) => {
              if (prev.some((p) => p.id === parsed.event!.approvalId)) return prev;
              return [
                {
                  id: parsed.event!.approvalId!,
                  deviceId: parsed.event!.deviceId,
                  toolName: parsed.event!.toolName ?? 'unknown',
                  clientLabel: parsed.event!.clientLabel ?? 'AI Client',
                  args: parsed.event!.args ?? {},
                  reason: parsed.event!.reason ?? 'Potentially destructive action',
                  createdAt: parsed.event!.timestamp,
                },
                ...prev,
              ];
            });
          }
          if (
            parsed.event.type === 'device_online' ||
            parsed.event.type === 'device_offline' ||
            parsed.event.type === 'tool_completed' ||
            parsed.event.type === 'tool_failed'
          ) {
            void refreshData(token);
          }
        }
      } catch {
        // ignore
      }
    };
    es.onerror = () => setStreamOk(false);
    return () => es.close();
  }, [token, serverUrl, refreshData]);

  useEffect(() => {
    terminalEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [events]);

  async function handleAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
    const res = await fetch(`${serverUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: emailInput, password: passwordInput }),
    });
    const data = await res.json();
    if (!res.ok) {
      setAuthError(data.error ?? 'Authentication failed');
      return;
    }
    window.localStorage.setItem('devbridge_jwt', data.token);
    window.localStorage.setItem('devbridge_email', data.user.email);
    setUserEmail(data.user.email);
    setToken(data.token);
  }

  function handleLogout() {
    window.localStorage.removeItem('devbridge_jwt');
    window.localStorage.removeItem('devbridge_email');
    setToken('');
    setDevices([]);
    setKeys([]);
    setEvents([]);
  }

  async function handlePairDevice() {
    const res = await fetch(`${serverUrl}/api/devices/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ deviceName, accessMode: 'full_pc' }),
    });
    const data = await res.json();
    if (res.ok) {
      setPairResult({ powershellCommand: data.powershellCommand, directNodeCommand: data.directNodeCommand });
      setSelectedDeviceId(data.device.id);
      await refreshData(token);
    }
  }

  async function handleSetAccessMode(deviceId: string, accessMode: 'full_pc' | 'workspace') {
    await fetch(`${serverUrl}/api/devices/${deviceId}/access-mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ accessMode }),
    });
    await refreshData(token);
  }

  async function handleRevokeDevice(deviceId: string) {
    await fetch(`${serverUrl}/api/devices/${deviceId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    await refreshData(token);
  }

  async function handleCreateKey() {
    const res = await fetch(`${serverUrl}/api/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ label: keyLabel, deviceId: selectedDeviceId || devices[0]?.id }),
    });
    const data = await res.json();
    if (res.ok) {
      setCreatedKey(data);
      await refreshData(token);
    }
  }

  async function handleRevokeKey(id: string) {
    await fetch(`${serverUrl}/api/keys/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (createdKey && keys.find((k) => k.id === id)) setCreatedKey(null);
    await refreshData(token);
  }

  async function handleToggleTunnel() {
    setTunnelBusy(true);
    try {
      const endpoint = tunnel.running ? '/api/tunnel/stop' : '/api/tunnel/start';
      const res = await fetch(`${serverUrl}${endpoint}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      setTunnel(await res.json());
    } finally {
      setTunnelBusy(false);
    }
  }

  async function handleToggleSafetyGuard() {
    const next = !safetyGuard;
    const res = await fetch(`${serverUrl}/api/safety-guard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ enabled: next }),
    });
    if (res.ok) setSafetyGuard(next);
  }

  async function handleApprovalDecision(id: string, decision: 'approve' | 'reject') {
    await fetch(`${serverUrl}/api/approvals/${id}/${decision}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    setPendingApprovals((prev) => prev.filter((p) => p.id !== id));
  }

  async function copy(id: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  }

  if (!token) {
    return (
      <div className="min-h-screen text-slate-100">
        {/* Top Navigation */}
        <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#050711]/85 backdrop-blur-xl">
          <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
            <div className="flex items-center gap-3">
              <DevBridgeLogo />
              <div>
                <span className="text-base font-bold tracking-tight text-white">DevBridge MCP</span>
                <span className="ml-2 hidden sm:inline-flex items-center rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-300">
                  DESKTOP COMMANDER REMOTE
                </span>
              </div>
            </div>
            <nav className="hidden md:flex items-center gap-6 text-xs font-medium text-slate-400">
              <a href="#what-it-does" className="hover:text-white transition">What It Does</a>
              <a href="#how-it-works" className="hover:text-white transition">How It Works</a>
              <a href="#auth-card" className="hover:text-white transition">Login Guide</a>
            </nav>
            <div className="flex items-center gap-2.5">
              <a
                href="#auth-card"
                onClick={() => setAuthMode('login')}
                className="rounded-xl border border-slate-700/80 bg-[#0b101d] px-4 py-2 text-xs font-semibold text-slate-200 hover:border-slate-500 hover:text-white transition"
              >
                Sign In
              </a>
              <a
                href="#auth-card"
                onClick={() => setAuthMode('register')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-400 to-blue-600 px-4 py-2 text-xs font-bold text-slate-950 shadow-lg shadow-cyan-500/20 hover:brightness-110 transition"
              >
                Get Started <ArrowRight className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        </header>

        {/* Hero + Auth Section */}
        <section className="mx-auto max-w-7xl px-6 py-12 lg:py-16 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-7 space-y-6 animate-fade-up">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1 text-xs font-semibold text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-ping" />
              Zero-Bloat Cloud Relay • Your Files Never Leave Your PC
            </div>

            <h1 className="text-4xl sm:text-5xl font-extrabold tracking-tight leading-[1.12] text-white">
              Control Your Entire PC From{' '}
              <span className="bg-gradient-to-r from-cyan-300 via-blue-400 to-indigo-400 bg-clip-text text-transparent">
                Any AI Chatbot
              </span>
            </h1>

            <p className="text-base text-slate-300 leading-relaxed max-w-2xl">
              DevBridge MCP is a <strong className="text-white">Universal Model Context Protocol (MCP) Server</strong> — connect it to{' '}
              <strong className="text-cyan-300">any MCP-compatible AI</strong>. Paste one permanent PowerShell command on your PC, plug the MCP URL into your favorite chatbot, and automate files, folders, and terminals live.
            </p>

            {/* Universal Compatibility Strip */}
            <div className="flex flex-wrap items-center gap-2">
              {['ChatGPT', 'Claude', 'Cursor', 'Windsurf', 'Cline / VS Code', 'Custom AI Agents'].map((client) => (
                <span
                  key={client}
                  className="rounded-full border border-slate-700/80 bg-[#0b1120] px-3 py-1 text-[11px] font-semibold text-slate-200 hover:border-cyan-500/40 hover:text-cyan-200 transition"
                >
                  {client}
                </span>
              ))}
            </div>

            {/* Animated Interactive Live Demo Terminal */}
            <div className="animate-float-slow rounded-2xl border border-cyan-500/30 bg-[#060a14]/95 p-4 font-mono text-xs space-y-2.5 shadow-[0_20px_60px_rgba(6,182,212,0.12)] max-w-2xl">
              <div className="flex items-center justify-between border-b border-slate-800/80 pb-2 text-[11px]">
                <div className="flex items-center gap-2 text-slate-400">
                  <span className="h-2.5 w-2.5 rounded-full bg-rose-500" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                  <span className="ml-1">Live Execution Preview</span>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  AUTO DEMO
                </span>
              </div>

              <div className={`rounded-lg px-2.5 py-1.5 transition-all duration-300 ${demoStep === 0 ? 'bg-cyan-500/15 text-cyan-200 border border-cyan-500/30' : 'text-slate-400'}`}>
                <span className="text-indigo-400">[1] ChatGPT Prompt →</span> &quot;Create folder Demo on Desktop &amp; write app.ts&quot;
              </div>
              <div className={`rounded-lg px-2.5 py-1.5 transition-all duration-300 ${demoStep === 1 ? 'bg-indigo-500/15 text-indigo-200 border border-indigo-500/30' : 'text-slate-400'}`}>
                <span className="text-cyan-400">[2] DevBridge Relay →</span> Routing <code className="text-white">create_folder</code> &amp; <code className="text-white">write_file</code> via WSS
              </div>
              <div className={`rounded-lg px-2.5 py-1.5 transition-all duration-300 ${demoStep === 2 ? 'bg-emerald-500/15 text-emerald-200 border border-emerald-500/30' : 'text-slate-400'}`}>
                <span className="text-emerald-400">[3] PowerShell Agent →</span> ✓ Executed locally in <strong className="text-white">11ms</strong> on <code className="text-cyan-300">LAPTOP-DEV</code>
              </div>
              <div className={`rounded-lg px-2.5 py-1.5 transition-all duration-300 ${demoStep === 3 ? 'bg-amber-500/15 text-amber-200 border border-amber-500/30' : 'text-slate-400'}`}>
                <span className="text-amber-400">[4] Live Terminal →</span> Streamed output + monthly token usage updated ✓
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-emerald-400" /> 21+ Developer Tools</span>
              <span className="inline-flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-cyan-400" /> 1 Permanent Command per Email</span>
              <span className="inline-flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-indigo-400" /> Live SSE Execution Terminal</span>
            </div>
          </div>

          {/* Auth Card */}
          <div id="auth-card" className="lg:col-span-5">
            <div className="rounded-2xl border border-slate-700/70 bg-[#0b101d]/95 backdrop-blur-xl p-7 space-y-5 shadow-[0_24px_80px_rgba(6,182,212,0.16)]">
              <div>
                <h2 className="text-lg font-bold text-white">
                  {authMode === 'register' ? 'Create Your Developer Account' : 'Sign In to DevBridge'}
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Enter any email &amp; password (min 6 chars). You immediately get a permanent PowerShell command tied to your email.
                </p>
              </div>

              <form onSubmit={handleAuth} className="space-y-4">
                <div className="flex gap-1.5 rounded-xl bg-[#050812] p-1 border border-slate-800 text-xs">
                  <button
                    type="button"
                    onClick={() => setAuthMode('register')}
                    className={`flex-1 rounded-lg py-2 font-semibold transition ${
                      authMode === 'register'
                        ? 'bg-gradient-to-r from-cyan-500 to-blue-600 text-white shadow-md shadow-cyan-500/20'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Create Account
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthMode('login')}
                    className={`flex-1 rounded-lg py-2 font-semibold transition ${
                      authMode === 'login'
                        ? 'bg-gradient-to-r from-cyan-500 to-blue-600 text-white shadow-md shadow-cyan-500/20'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Sign In
                  </button>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Developer Email</label>
                  <input
                    type="email"
                    required
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder="developer@example.com"
                    className="w-full rounded-xl border border-slate-700/80 bg-[#050812] px-3.5 py-2.5 text-sm text-white outline-none transition focus:border-cyan-400 focus:ring-2 focus:ring-cyan-500/20"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Password</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Minimum 6 characters"
                    className="w-full rounded-xl border border-slate-700/80 bg-[#050812] px-3.5 py-2.5 text-sm text-white outline-none transition focus:border-cyan-400 focus:ring-2 focus:ring-cyan-500/20"
                  />
                </div>

                {authError && (
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                    {authError}
                  </div>
                )}

                <button
                  type="submit"
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-400 to-cyan-400 py-3 text-sm font-bold text-slate-950 shadow-lg shadow-emerald-500/20 hover:brightness-110 transition"
                >
                  {authMode === 'register' ? 'Register & Open Dashboard' : 'Sign In & Open Dashboard'}
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>

              <div className="rounded-xl border border-slate-800/80 bg-[#070b14] p-3 text-[11px] text-slate-400 space-y-1">
                <div className="font-semibold text-slate-300">How Login &amp; Storage Works:</div>
                <p>Only your email hash, device ID, and MCP key hash (&lt; 2 KB) are stored. Zero source code or personal files are ever uploaded to the database.</p>
              </div>
            </div>
          </div>
        </section>

        {/* What It Does */}
        <section id="what-it-does" className="mx-auto max-w-7xl px-6 py-10 space-y-6">
          <div className="text-center max-w-2xl mx-auto space-y-2">
            <h2 className="text-2xl font-bold text-white">What DevBridge MCP Does</h2>
            <p className="text-sm text-slate-400">
              Built like Desktop Commander Remote — connect any cloud AI directly to your local Windows filesystem, repos, and terminal.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <div className="rounded-2xl border border-slate-800 bg-[#0b101d]/90 p-6 space-y-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-cyan-300">
                <FolderGit2 className="h-5 w-5" />
              </div>
              <h3 className="text-base font-bold text-white">Full File &amp; Repo Control</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                AI can create folders, read/write/edit files, search across repositories, inspect directory trees, and manage files on your Desktop or any drive.
              </p>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-[#0b101d]/90 p-6 space-y-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                <Activity className="h-5 w-5" />
              </div>
              <h3 className="text-base font-bold text-white">Live Interactive Terminal</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Run builds, dev servers, Python/Node scripts, and see every command execute live inside both your Windows PowerShell window and the Dashboard Live Terminal.
              </p>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-[#0b101d]/90 p-6 space-y-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <h3 className="text-base font-bold text-white">Full PC or Sandboxed Scope</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Switch any paired PC between <strong>Full PC</strong> and <strong>Workspace</strong> mode in one click, or revoke keys/devices anytime from the dashboard.
              </p>
            </div>
          </div>
        </section>

        {/* How It Works + Synchronized Animated Architecture Pipeline */}
        <section id="how-it-works" className="mx-auto max-w-7xl px-6 py-10 pb-16 space-y-8">
          <div className="text-center max-w-2xl mx-auto space-y-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-0.5 text-[11px] font-bold text-cyan-300">
              LIVE REQUEST LIFECYCLE
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold text-white">How DevBridge MCP Works</h2>
            <p className="text-sm text-slate-400">
              Watch how a single prompt in ChatGPT, Claude, or Cursor executes directly on your Windows PowerShell terminal in milliseconds.
            </p>
          </div>

          {/* Interactive Synchronized 3-Node Pipeline */}
          <div className="rounded-2xl border border-slate-800/90 bg-[#070c19]/95 p-6 md:p-8 shadow-2xl space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-5 items-center gap-4">
              {/* Node 1: AI Chatbot */}
              <div
                onClick={() => setDemoStep(0)}
                className={`cursor-pointer rounded-2xl border p-4 text-center space-y-1.5 transition duration-500 ${
                  demoStep === 0
                    ? 'border-indigo-400 bg-indigo-500/20 shadow-[0_0_32px_rgba(129,140,248,0.28)] scale-[1.03]'
                    : 'border-indigo-500/30 bg-[#0c1326] hover:-translate-y-1'
                }`}
              >
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-300">
                  <Globe className={`h-5 w-5 ${demoStep === 0 ? 'animate-bounce' : ''}`} />
                </div>
                <div className="text-xs font-bold text-white">1. Any AI Chatbot</div>
                <div className="text-[11px] text-slate-300">ChatGPT / Claude / Cursor</div>
                <div className="text-[10px] font-mono text-indigo-300">POST /mcp/c/:key</div>
              </div>

              {/* Animated Bidirectional Beam 1 */}
              <div className="hidden md:flex flex-col items-center justify-center gap-2">
                <span className="font-mono text-[10px] text-cyan-300/90">HTTPS MCP →</span>
                <div className="relative h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                  <div className="animate-flow-packet absolute top-1/2 -translate-y-1/2 h-2.5 w-4 rounded-full bg-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.95)]" />
                </div>
                <div className="relative h-1 w-full rounded-full bg-slate-800/80 overflow-hidden">
                  <div className="animate-flow-return absolute top-1/2 -translate-y-1/2 h-2 w-3 rounded-full bg-indigo-400 shadow-[0_0_10px_rgba(129,140,248,0.9)]" />
                </div>
                <span className="font-mono text-[10px] text-indigo-300/80">← JSON Result</span>
              </div>

              {/* Node 2: DevBridge Relay */}
              <div
                onClick={() => setDemoStep(1)}
                className={`cursor-pointer rounded-2xl border p-4 text-center space-y-1.5 transition duration-500 ${
                  demoStep === 1 || demoStep === 3
                    ? 'border-cyan-400 bg-cyan-500/20 shadow-[0_0_36px_rgba(34,211,238,0.28)] scale-[1.03]'
                    : 'border-cyan-500/35 bg-gradient-to-b from-[#0d192e] to-[#091120] hover:-translate-y-1'
                }`}
              >
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/20 text-cyan-300">
                  <Cpu className="h-5 w-5 animate-pulse" />
                </div>
                <div className="text-xs font-bold text-cyan-200">2. DevBridge Relay</div>
                <div className="text-[11px] text-slate-300">Safety Guard + Token Meter</div>
                <div className="text-[10px] font-mono text-cyan-300">Supabase + SSE Logs</div>
              </div>

              {/* Animated Bidirectional Beam 2 */}
              <div className="hidden md:flex flex-col items-center justify-center gap-2">
                <span className="font-mono text-[10px] text-emerald-300/90">WSS Tunnel →</span>
                <div className="relative h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                  <div className="animate-flow-packet-delay absolute top-1/2 -translate-y-1/2 h-2.5 w-4 rounded-full bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.95)]" />
                </div>
                <div className="relative h-1 w-full rounded-full bg-slate-800/80 overflow-hidden">
                  <div className="animate-flow-return absolute top-1/2 -translate-y-1/2 h-2 w-3 rounded-full bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.9)]" />
                </div>
                <span className="font-mono text-[10px] text-cyan-300/80">← Local Output</span>
              </div>

              {/* Node 3: Windows PC */}
              <div
                onClick={() => setDemoStep(2)}
                className={`cursor-pointer rounded-2xl border p-4 text-center space-y-1.5 transition duration-500 ${
                  demoStep === 2
                    ? 'border-emerald-400 bg-emerald-500/20 shadow-[0_0_32px_rgba(52,211,153,0.28)] scale-[1.03]'
                    : 'border-emerald-500/35 bg-[#091716] hover:-translate-y-1'
                }`}
              >
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
                  <Laptop className={`h-5 w-5 ${demoStep === 2 ? 'animate-pulse' : ''}`} />
                </div>
                <div className="text-xs font-bold text-white">3. Your Windows PC</div>
                <div className="text-[11px] text-emerald-300">PowerShell Agent</div>
                <div className="text-[10px] font-mono text-emerald-300/80">Executes Locally (11ms)</div>
              </div>
            </div>

            {/* Interactive Step Indicator Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-800/80">
              {[
                { idx: 0, title: '01 • AI Sends Prompt', desc: 'ChatGPT calls create_folder / run_command' },
                { idx: 1, title: '02 • Auth & Safety Check', desc: 'Verifies key & checks Safety Guard' },
                { idx: 2, title: '03 • PowerShell Executes', desc: 'Agent runs command on your local PC' },
                { idx: 3, title: '04 • Live Stream + Tokens', desc: 'Updates Live Terminal & monthly tokens' },
              ].map((s) => (
                <button
                  key={s.idx}
                  type="button"
                  onClick={() => setDemoStep(s.idx)}
                  className={`text-left rounded-xl border p-3 transition ${
                    demoStep === s.idx
                      ? 'border-cyan-400/60 bg-cyan-500/10 text-white'
                      : 'border-slate-800 bg-[#050812] text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <div className={`text-[11px] font-bold ${demoStep === s.idx ? 'text-cyan-300' : 'text-slate-300'}`}>{s.title}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5">{s.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <div className="rounded-2xl border border-cyan-500/25 bg-[#0a111f] p-6 space-y-2 hover:-translate-y-1 hover:border-cyan-400/50 transition duration-300">
              <span className="inline-flex rounded-full bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-bold text-cyan-300">STEP 1</span>
              <h3 className="text-sm font-bold text-white flex items-center gap-2"><Zap className="h-4 w-4 text-cyan-400" /> Login &amp; Copy Command</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Sign in with your email above. Open <strong>1. Connect PC</strong> and copy your permanent 1-line PowerShell command. Paste it in Windows PowerShell.
              </p>
            </div>
            <div className="rounded-2xl border border-indigo-500/25 bg-[#0a111f] p-6 space-y-2 hover:-translate-y-1 hover:border-indigo-400/50 transition duration-300">
              <span className="inline-flex rounded-full bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-bold text-indigo-300">STEP 2</span>
              <h3 className="text-sm font-bold text-white flex items-center gap-2"><Globe className="h-4 w-4 text-indigo-400" /> Paste URL in ChatGPT</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Go to <strong>2. Connect AI</strong>, create an MCP key, and paste the generated URL into ChatGPT (Developer Mode → Create as a plugin, No authentication).
              </p>
            </div>
            <div className="rounded-2xl border border-emerald-500/25 bg-[#0a111f] p-6 space-y-2 hover:-translate-y-1 hover:border-emerald-400/50 transition duration-300">
              <span className="inline-flex rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">STEP 3</span>
              <h3 className="text-sm font-bold text-white flex items-center gap-2"><Terminal className="h-4 w-4 text-emerald-400" /> Watch Live Terminal</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Prompt ChatGPT to create folders, edit files, or run commands — watch every tool call, args, output, and token usage live in the dashboard.
              </p>
            </div>
          </div>
        </section>

        <footer className="border-t border-slate-800/80 bg-[#050711]/90 py-6 text-center text-xs text-slate-400">
          <div className="mx-auto max-w-7xl px-6 flex flex-wrap items-center justify-between gap-3">
            <span>DevBridge MCP — Universal Remote AI Workstation</span>
            <span className="font-semibold text-cyan-300">Developed by Vrutik Patel • © 2026</span>
          </div>
        </footer>
      </div>
    );
  }

  const onlineDevices = devices.filter((d) => d.online);
  const filteredEvents = events.filter((e) => {
    if (termFilter === 'done') return e.type === 'tool_completed' || e.type === 'device_online';
    if (termFilter === 'error') return e.type === 'tool_failed' || e.type === 'device_offline';
    return true;
  });

  return (
    <div className="flex min-h-screen text-slate-100">
      <aside className="w-64 shrink-0 border-r border-slate-800/80 bg-[#080c18]/90 backdrop-blur-xl p-5 flex flex-col justify-between">
        <div>
          <div className="mb-8 flex items-center gap-3 px-1">
            <DevBridgeLogo />
            <div>
              <div className="text-sm font-bold tracking-tight text-white">DevBridge MCP</div>
              <div className="text-[11px] text-cyan-300/80 truncate max-w-[155px]">{userEmail}</div>
            </div>
          </div>

          <nav className="space-y-1.5">
            <NavBtn active={tab === 'pc'} onClick={() => setTab('pc')} icon={Laptop} label="1. Connect PC" dot={onlineDevices.length > 0 ? 'green' : 'red'} />
            <NavBtn active={tab === 'ai'} onClick={() => setTab('ai')} icon={KeyRound} label="2. Connect AI" />
            <NavBtn active={tab === 'terminal'} onClick={() => setTab('terminal')} icon={Terminal} label="3. Live Terminal" dot={streamOk ? 'green' : 'red'} />
            <NavBtn active={tab === 'tokens'} onClick={() => setTab('tokens')} icon={BarChart3} label="4. Token Usage" />
            <NavBtn active={tab === 'guide'} onClick={() => setTab('guide')} icon={BookOpen} label="Setup Guide (A-Z)" />
          </nav>
        </div>

        <div className="space-y-3">
          <div className="rounded-xl border border-slate-800/90 bg-gradient-to-b from-[#0e1425] to-[#090d18] p-3.5 text-xs space-y-2.5 shadow-inner">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">PCs Online</span>
              <span className={`inline-flex items-center gap-1.5 font-semibold ${onlineDevices.length > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${onlineDevices.length > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-rose-500'}`} />
                {onlineDevices.length} / {devices.length}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">HTTPS Tunnel</span>
              <span className={`font-semibold ${tunnel.running ? 'text-cyan-400' : 'text-slate-400'}`}>
                {tunnel.running ? 'Active' : 'Local'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Month Tokens</span>
              <span className="font-semibold text-indigo-300">
                {(tokenUsage?.monthlyTokens ?? 0).toLocaleString()}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Event Stream</span>
              <span className={`font-semibold ${streamOk ? 'text-emerald-400' : 'text-amber-400'}`}>
                {streamOk ? 'Connected' : 'Reconnecting'}
              </span>
            </div>
            <div className="flex items-center justify-between pt-1 border-t border-slate-800/80">
              <span className="text-slate-400">Safety Guard</span>
              <button
                onClick={() => void handleToggleSafetyGuard()}
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold transition ${
                  safetyGuard
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                }`}
              >
                {safetyGuard ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
          <button
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-800 bg-[#0b101d] py-2.5 text-xs font-medium text-slate-400 hover:border-slate-700 hover:text-white transition"
          >
            <LogOut className="h-3.5 w-3.5" /> Sign Out
          </button>
          <div className="text-center text-[10px] text-slate-500 pt-0.5">
            Developed by <span className="text-cyan-300 font-semibold">Vrutik Patel</span>
          </div>
        </div>
      </aside>

      <main className={`flex-1 p-6 md:p-8 ${tab === 'terminal' ? 'max-w-none' : 'max-w-6xl'}`}>
        {pendingApprovals.length > 0 && (
          <div className="mb-6 space-y-3">
            {pendingApprovals.map((apr) => (
              <div
                key={apr.id}
                className="rounded-2xl border border-amber-500/50 bg-gradient-to-r from-amber-500/15 via-rose-500/10 to-[#0b101d] p-4 shadow-lg flex flex-wrap items-center justify-between gap-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
                    <ShieldCheck className="h-4 w-4" />
                    SAFETY GUARD APPROVAL REQUIRED • {apr.toolName}
                  </div>
                  <div className="text-xs text-slate-200">{apr.reason}</div>
                  <code className="block font-mono text-[11px] text-amber-100/90 break-all">
                    {JSON.stringify(apr.args)}
                  </code>
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    onClick={() => void handleApprovalDecision(apr.id, 'reject')}
                    className="rounded-xl border border-rose-500/50 bg-rose-500/15 px-4 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/25 transition"
                  >
                    Reject
                  </button>
                  <button
                    onClick={() => void handleApprovalDecision(apr.id, 'approve')}
                    className="rounded-xl bg-gradient-to-r from-emerald-400 to-cyan-400 px-4 py-2 text-xs font-bold text-slate-950 hover:brightness-110 transition"
                  >
                    Approve &amp; Run
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {/* TAB 1: CONNECT PC (POWERSHELL) */}
        {tab === 'pc' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-300 mb-2">
                  PERMANENT PER-EMAIL AGENT
                </span>
                <h1 className="text-2xl font-bold tracking-tight text-white">1. Your Permanent PowerShell Command</h1>
                <p className="text-sm text-slate-400 mt-1">
                  Same command every time for <strong className="text-cyan-300">{userEmail}</strong> — paste into Windows PowerShell whenever you want to start your agent.
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-cyan-500/30 bg-gradient-to-br from-[#0d1526]/95 via-[#0b101d]/95 to-[#09121b]/95 p-6 space-y-4 shadow-[0_12px_40px_rgba(6,182,212,0.08)]">
              {pairResult && (
                <div className="space-y-3">
                  <CopyBox
                    label="Permanent 1-Line PowerShell Command (Reuse every time!):"
                    value={pairResult.powershellCommand}
                    copied={copiedId === 'ps'}
                    onCopy={() => void copy('ps', pairResult.powershellCommand)}
                  />
                </div>
              )}

              <details className="pt-2 text-xs text-slate-400">
                <summary className="cursor-pointer hover:text-cyan-300 transition">+ Pair an additional / extra computer</summary>
                <div className="mt-3 flex flex-col sm:flex-row gap-3">
                  <input
                    value={deviceName}
                    onChange={(e) => setDeviceName(e.target.value)}
                    placeholder="Extra PC Name"
                    className="flex-1 rounded-xl border border-slate-700 bg-[#050812] px-3.5 py-2 text-sm text-white outline-none focus:border-cyan-400"
                  />
                  <button
                    onClick={() => void handlePairDevice()}
                    className="rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 px-4 py-2 text-xs font-semibold text-white hover:brightness-110 transition"
                  >
                    Create Extra Device Command
                  </button>
                </div>
              </details>
            </div>

            <div className="rounded-2xl border border-slate-800/90 bg-[#0b101d]/90 backdrop-blur-xl p-6 space-y-3">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Your Registered PCs ({devices.length})
              </h2>
              {devices.length === 0 ? (
                <p className="text-xs text-slate-500">No PCs paired yet.</p>
              ) : (
                devices.map((d) => (
                  <div key={d.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/80 bg-[#070b14] p-4 text-xs hover:border-slate-700 transition">
                    <div className="flex items-center gap-3">
                      <div className={`flex h-9 w-9 items-center justify-center rounded-lg border ${d.online ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400' : 'border-slate-800 bg-slate-900 text-slate-500'}`}>
                        <Laptop className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="font-semibold text-white">{d.deviceName}</div>
                        <div className="text-slate-400 font-mono text-[11px]">{d.id} • {d.os}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <button
                        onClick={() => void handleSetAccessMode(d.id, d.accessMode === 'full_pc' ? 'workspace' : 'full_pc')}
                        className="rounded-lg border border-slate-700 bg-[#0d1424] px-2.5 py-1 text-slate-200 hover:border-cyan-500/40 transition"
                      >
                        Scope: <span className="text-cyan-300 font-semibold">{d.accessMode === 'full_pc' ? 'Full PC' : 'Workspace'}</span>
                      </button>
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-semibold ${
                          d.online
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                        }`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${d.online ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'}`} />
                        {d.online ? 'Online' : 'Offline'}
                      </span>
                      {d.status !== 'revoked' && (
                        <button
                          onClick={() => void handleRevokeDevice(d.id)}
                          className="rounded-lg border border-rose-500/35 px-2.5 py-1 text-rose-300 hover:bg-rose-500/10 transition"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB 2: CONNECT AI */}
        {tab === 'ai' && (
          <div className="space-y-6">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-300 mb-2">
                REMOTE MCP ENDPOINT
              </span>
              <h1 className="text-2xl font-bold tracking-tight text-white">2. Connect ChatGPT, Claude, or Cursor</h1>
              <p className="text-sm text-slate-400 mt-1">
                Create an MCP connection key for your paired PC and paste it into any AI client.
              </p>
            </div>

            <div className={`rounded-2xl border p-5 flex flex-wrap items-center justify-between gap-3 transition ${tunnel.running ? 'border-emerald-500/35 bg-gradient-to-r from-emerald-500/10 to-cyan-500/5' : 'border-slate-800 bg-[#0b101d]/90'}`}>
              <div>
                <div className={`text-sm font-bold flex items-center gap-2 ${tunnel.running ? 'text-emerald-300' : 'text-white'}`}>
                  <span className={`h-2 w-2 rounded-full ${tunnel.running ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                  {tunnel.running ? 'Cloudflare HTTPS Tunnel Active' : 'Localhost Mode (Enable Tunnel for ChatGPT)'}
                </div>
                <div className="text-xs text-slate-400 font-mono mt-0.5">
                  {tunnel.publicUrl ?? tunnel.error ?? 'When hosted online on your domain, no tunnel is needed.'}
                </div>
              </div>
              <button
                onClick={() => void handleToggleTunnel()}
                disabled={tunnelBusy}
                className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
                  tunnel.running
                    ? 'border border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
                    : 'bg-gradient-to-r from-cyan-500 to-blue-600 text-white shadow-lg shadow-cyan-500/20 hover:brightness-110'
                }`}
              >
                {tunnelBusy ? 'Starting...' : tunnel.running ? 'Stop Tunnel' : 'Start Cloudflare Tunnel'}
              </button>
            </div>

            <div className="rounded-2xl border border-slate-800/90 bg-[#0b101d]/90 backdrop-blur-xl p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  value={keyLabel}
                  onChange={(e) => setKeyLabel(e.target.value)}
                  placeholder="Label (e.g. ChatGPT)"
                  className="rounded-xl border border-slate-700 bg-[#050812] px-3.5 py-2.5 text-sm text-white outline-none focus:border-cyan-400"
                />
                <select
                  value={selectedDeviceId}
                  onChange={(e) => setSelectedDeviceId(e.target.value)}
                  className="rounded-xl border border-slate-700 bg-[#050812] px-3.5 py-2.5 text-sm text-white outline-none focus:border-cyan-400"
                >
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.deviceName} ({d.online ? 'Online' : 'Offline'})
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => void handleCreateKey()}
                  disabled={devices.length === 0}
                  className="rounded-xl bg-gradient-to-r from-emerald-400 to-cyan-400 px-4 py-2.5 text-sm font-bold text-slate-950 hover:brightness-110 disabled:opacity-50 transition"
                >
                  Create MCP Key
                </button>
              </div>

              {createdKey && (
                <div className="space-y-3 pt-2">
                  <CopyBox
                    label="ChatGPT / Remote MCP URL (Authentication: No authentication)"
                    value={tunnel.publicUrl ? `${tunnel.publicUrl}/mcp/c/${createdKey.key}` : createdKey.mcpUrl}
                    copied={copiedId === 'mcpUrl'}
                    onCopy={() => void copy('mcpUrl', tunnel.publicUrl ? `${tunnel.publicUrl}/mcp/c/${createdKey.key}` : createdKey.mcpUrl)}
                  />
                  <CopyBox
                    label="Raw Key (for Bearer Header)"
                    value={createdKey.key}
                    copied={copiedId === 'rawKey'}
                    onCopy={() => void copy('rawKey', createdKey.key)}
                  />
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-800/90 bg-[#0b101d]/90 p-6 space-y-2.5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">MCP Keys ({keys.length})</h2>
              {keys.map((k) => {
                const active = !k.revokedAt;
                return (
                  <div key={k.id} className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#070b14] px-4 py-3 text-xs">
                    <div>
                      <span className="font-semibold text-white">{k.label}</span>
                      <span className="ml-2 text-slate-500 font-mono">{k.deviceId}</span>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <span className={`rounded-full px-2.5 py-0.5 font-semibold ${active ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'}`}>
                        {active ? 'Active' : 'Revoked'}
                      </span>
                      {active && (
                        <button onClick={() => void handleRevokeKey(k.id)} className="rounded-lg border border-rose-500/35 px-2.5 py-1 text-rose-300 hover:bg-rose-500/10 transition">
                          Revoke
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 3: LIVE TERMINAL (FULL-SIZE PRO CONSOLE) */}
        {tab === 'terminal' && (
          <div className="flex flex-col h-[calc(100vh-4rem)] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-white">3. Live AI Terminal</h1>
                <p className="text-xs text-slate-400 mt-0.5">Full-screen real-time execution stream from ChatGPT, Claude, and Cursor</p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="hidden sm:flex items-center gap-3 rounded-xl border border-slate-800 bg-[#080c18] px-3.5 py-1.5 text-[11px]">
                  <span className="text-slate-400">Total <strong className="text-white ml-1">{events.length}</strong></span>
                  <span className="text-slate-700">|</span>
                  <span className="text-emerald-400">Done <strong>{events.filter((e) => e.type === 'tool_completed').length}</strong></span>
                  <span className="text-slate-700">|</span>
                  <span className="text-rose-400">Errors <strong>{events.filter((e) => e.type === 'tool_failed').length}</strong></span>
                </div>
                <div className="flex rounded-xl border border-slate-800 bg-[#080c18] p-1 text-xs">
                  {(['all', 'done', 'error'] as const).map((f) => (
                    <button
                      key={f}
                      onClick={() => setTermFilter(f)}
                      className={`rounded-lg px-3 py-1 font-semibold capitalize transition ${
                        termFilter === f
                          ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30'
                          : 'text-slate-400 hover:text-white border border-transparent'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => setEvents([])}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-[#0b101d] px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-white transition"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Clear
                </button>
              </div>
            </div>

            <div className="flex-1 flex flex-col min-h-[600px] overflow-hidden rounded-2xl border border-slate-700/70 bg-[#04060e] shadow-[0_24px_70px_rgba(0,0,0,0.75)]">
              {/* macOS / Warp-style Terminal Window Chrome */}
              <div className="flex items-center justify-between border-b border-slate-800/90 bg-[#0a0f1c] px-5 py-3">
                <div className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full bg-rose-500/90" />
                  <span className="h-3 w-3 rounded-full bg-amber-400/90" />
                  <span className="h-3 w-3 rounded-full bg-emerald-400/90" />
                  <span className="ml-3 font-mono text-xs text-slate-300">
                    devbridge-mcp — live-agent-stream
                  </span>
                  <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-400">
                    {filteredEvents.length} events
                  </span>
                </div>
                <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 font-mono text-[10px] font-bold ${streamOk ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${streamOk ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                  {streamOk ? 'LIVE STREAM' : 'CONNECTING'}
                </span>
              </div>

              <div className="flex-1 overflow-y-auto p-5 font-mono text-xs space-y-3.5">
                {filteredEvents.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 text-slate-500">
                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-800 bg-[#080d1a]">
                      <Terminal className="h-7 w-7 text-cyan-400/60" />
                    </div>
                    <div className="text-sm font-medium text-slate-300">Waiting for ChatGPT / AI tool calls...</div>
                    <div className="text-[11px] text-slate-500">Ask ChatGPT to create a folder, read a file, or run a terminal command.</div>
                  </div>
                ) : (
                  [...filteredEvents].reverse().map((e) => {
                    const isErr = e.type === 'tool_failed' || e.type === 'device_offline';
                    const isOk = e.type === 'tool_completed' || e.type === 'device_online';
                    return (
                      <div
                        key={e.id}
                        className={`rounded-xl border-l-4 border bg-[#090e1a] p-4 space-y-2.5 transition ${
                          isErr
                            ? 'border-slate-800 border-l-rose-500'
                            : isOk
                              ? 'border-slate-800 border-l-emerald-400'
                              : 'border-slate-800 border-l-cyan-400'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <span className="text-slate-500">{new Date(e.timestamp).toLocaleTimeString()}</span>
                            <span className="rounded-md bg-cyan-500/15 border border-cyan-500/25 px-2.5 py-0.5 text-cyan-300 font-bold">
                              $ {e.toolName ?? e.type}
                            </span>
                            <span className="text-indigo-300/90">{e.clientLabel ?? e.deviceId}</span>
                          </div>
                          <EventPill type={e.type} ms={e.durationMs} />
                        </div>
                        {e.args && Object.keys(e.args).length > 0 && (
                          <div className="rounded-lg border border-slate-800/80 bg-[#050811] px-3.5 py-2.5 text-slate-300 overflow-x-auto">
                            <span className="text-cyan-400 mr-2">args:</span>
                            {JSON.stringify(e.args)}
                          </div>
                        )}
                        {e.outputPreview !== undefined && (
                          <pre className="rounded-lg border border-emerald-500/15 bg-[#040910] px-3.5 py-2.5 text-emerald-300 overflow-x-auto max-h-64">
                            {JSON.stringify(e.outputPreview, null, 2)}
                          </pre>
                        )}
                        {e.error && (
                          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-rose-300">
                            {e.error}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                <div ref={terminalEndRef} />
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: TOKEN USAGE (PER ACCOUNT MONTHLY GRAPH) */}
        {tab === 'tokens' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-300 mb-2">
                  PER-ACCOUNT USAGE • {userEmail}
                </span>
                <h1 className="text-2xl font-bold tracking-tight text-white">4. Monthly Token Usage</h1>
                <p className="text-sm text-slate-400 mt-1">
                  Estimated MCP payload tokens &amp; AI tool calls tracked separately for your account ({tokenUsage?.month ?? new Date().toISOString().slice(0, 7)}).
                </p>
              </div>
              <button
                onClick={() => void refreshData(token)}
                className="rounded-xl border border-slate-700 bg-[#0b101d] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-cyan-500/40 transition"
              >
                Refresh Usage
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="rounded-2xl border border-cyan-500/25 bg-[#0b101d]/90 p-5 space-y-1">
                <div className="text-xs text-slate-400">This Month Tokens</div>
                <div className="text-3xl font-bold text-cyan-300">{(tokenUsage?.monthlyTokens ?? 0).toLocaleString()}</div>
                <div className="text-[11px] text-slate-500">Across {tokenUsage?.activeDays ?? 0} active days</div>
              </div>
              <div className="rounded-2xl border border-emerald-500/25 bg-[#0b101d]/90 p-5 space-y-1">
                <div className="text-xs text-slate-400">Today&apos;s Tokens</div>
                <div className="text-3xl font-bold text-emerald-300">{(tokenUsage?.todayTokens ?? 0).toLocaleString()}</div>
                <div className="text-[11px] text-slate-500">Updated live after each tool call</div>
              </div>
              <div className="rounded-2xl border border-indigo-500/25 bg-[#0b101d]/90 p-5 space-y-1">
                <div className="text-xs text-slate-400">Monthly AI Tool Calls</div>
                <div className="text-3xl font-bold text-indigo-300">{(tokenUsage?.monthlyCalls ?? 0).toLocaleString()}</div>
                <div className="text-[11px] text-slate-500">ChatGPT / Claude / Cursor executions</div>
              </div>
            </div>

            {/* Clean Daily Bar Chart */}
            <div className="rounded-2xl border border-slate-800/90 bg-[#0b101d]/90 p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  Daily Token Graph ({tokenUsage?.month ?? ''})
                </h2>
                <span className="text-[11px] text-slate-500">Hover any bar for exact tokens &amp; calls</span>
              </div>
              {(() => {
                const days = tokenUsage?.daily ?? [];
                const maxTokens = Math.max(1, ...days.map((d) => d.tokens));
                return (
                  <div className="h-56 flex items-end gap-1.5 pt-6 border-b border-slate-800 pb-2 overflow-x-auto">
                    {days.map((d) => {
                      const pct = d.tokens === 0 ? 4 : Math.max(8, Math.round((d.tokens / maxTokens) * 100));
                      return (
                        <div key={d.day} className="group relative flex-1 min-w-[14px] h-full flex flex-col justify-end items-center">
                          <div className="pointer-events-none absolute -top-6 hidden group-hover:block whitespace-nowrap rounded-md border border-slate-700 bg-[#050812] px-2 py-1 text-[10px] text-cyan-200 shadow-lg z-10">
                            {d.day}: {d.tokens.toLocaleString()} tok ({d.calls} calls)
                          </div>
                          <div
                            style={{ height: `${pct}%` }}
                            className={`w-full rounded-t-md transition-all ${
                              d.tokens > 0
                                ? 'bg-gradient-to-t from-cyan-500 to-emerald-400 group-hover:brightness-125'
                                : 'bg-slate-800/60'
                            }`}
                          />
                          <span className="mt-1.5 text-[9px] font-mono text-slate-500">{Number(d.label) % 5 === 0 || Number(d.label) === 1 ? d.label : ''}</span>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {/* TAB 5: COMPLETE SETUP GUIDE (ONLINE + LOCALHOST + HOW IT WORKS) */}
        {tab === 'guide' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300 mb-2">
                  COMPLETE A-TO-Z DOCUMENTATION
                </span>
                <h1 className="text-2xl font-bold tracking-tight text-white">Setup Guide — Online &amp; Localhost</h1>
                <p className="text-sm text-slate-400 mt-1">
                  Learn how DevBridge MCP works under the hood and follow the step-by-step setup for both Online (Render) and Localhost (Cloudflare Tunnel).
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setTab('pc')}
                  className="rounded-xl border border-cyan-500/35 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 transition"
                >
                  1. Connect PC →
                </button>
                <button
                  onClick={() => setTab('ai')}
                  className="rounded-xl border border-indigo-500/35 bg-indigo-500/10 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/20 transition"
                >
                  2. Connect AI →
                </button>
              </div>
            </div>

            {/* Architecture Overview Card */}
            <div className="rounded-2xl border border-cyan-500/25 bg-gradient-to-br from-[#0b1326] via-[#090e1c] to-[#081219] p-5 space-y-3">
              <div className="text-xs font-bold uppercase tracking-wider text-cyan-300">How DevBridge MCP Works (Architecture)</div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="rounded-xl border border-indigo-500/30 bg-[#070b15] p-3.5 space-y-1">
                  <div className="font-bold text-indigo-300">1. AI Client (ChatGPT / Claude / Cursor)</div>
                  <p className="text-slate-400 leading-relaxed">
                    You send a prompt (e.g. <em>&quot;Create folder Demo on Desktop&quot;</em>). The AI client sends a JSON-RPC tool request to your MCP URL (<code className="text-cyan-300">/mcp/c/&lt;key&gt;</code>).
                  </p>
                </div>
                <div className="rounded-xl border border-cyan-500/30 bg-[#070b15] p-3.5 space-y-1">
                  <div className="font-bold text-cyan-300">2. DevBridge Relay Server</div>
                  <p className="text-slate-400 leading-relaxed">
                    The server verifies your MCP key, checks the <strong>Safety Guard</strong>, records token usage in Postgres, and forwards the request over WebSocket (<code className="text-emerald-300">/ws/agent</code>) to your PC.
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-500/30 bg-[#070b15] p-3.5 space-y-1">
                  <div className="font-bold text-emerald-300">3. Windows PowerShell Agent</div>
                  <p className="text-slate-400 leading-relaxed">
                    The PowerShell agent running on your PC executes the command locally and streams the output back to the AI and <strong>3. Live Terminal</strong>. Your files never leave your PC.
                  </p>
                </div>
              </div>
            </div>

            {/* Online vs Localhost Comparison */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-2xl border border-emerald-500/30 bg-[#0a131c] p-5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-emerald-300">Option A: Online Mode (Recommended)</span>
                  <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">NO TUNNEL NEEDED</span>
                </div>
                <ul className="space-y-1.5 text-xs text-slate-300 list-disc list-inside">
                  <li>Your Dashboard URL is permanent (e.g. <code className="text-cyan-300">https://devbridge-mcp.onrender.com</code>).</li>
                  <li>Your MCP URL in <strong>2. Connect AI</strong> never changes across restarts.</li>
                  <li>No Cloudflare Tunnel is required for ChatGPT or any cloud AI.</li>
                  <li>Accounts, keys, and monthly token usage persist in Supabase PostgreSQL.</li>
                </ul>
              </div>

              <div className="rounded-2xl border border-amber-500/30 bg-[#0d111c] p-5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-amber-300">Option B: Localhost Mode</span>
                  <span className="rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-0.5 text-[10px] font-bold text-amber-300">CLOUDFLARE TUNNEL</span>
                </div>
                <ul className="space-y-1.5 text-xs text-slate-300 list-disc list-inside">
                  <li>Runs locally on <code className="text-cyan-300">http://127.0.0.1:4000</code>.</li>
                  <li><strong>Cursor / Local MCP clients</strong> can connect directly to <code className="text-cyan-300">http://127.0.0.1:4000/mcp/c/...</code>.</li>
                  <li><strong>ChatGPT Web</strong> requires a public HTTPS URL, so click <strong>2. Connect AI → Start Cloudflare Tunnel</strong>.</li>
                  <li>Each tunnel restart generates a new <code className="text-amber-300">trycloudflare.com</code> URL — update it in ChatGPT if restarted.</li>
                </ul>
              </div>
            </div>

            {/* Step-by-Step Guide (1 to 5) */}
            <div className="grid grid-cols-1 gap-4">
              <div className="rounded-2xl border border-slate-800 bg-[#0b101d]/90 p-5 space-y-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-cyan-500/20 text-xs font-bold text-cyan-300">1</span>
                  <h2 className="text-sm font-bold text-white">Start Your Permanent PowerShell Agent</h2>
                </div>
                <div className="text-xs text-slate-300 leading-relaxed pl-8 space-y-1.5">
                  <p>Open <strong>1. Connect PC</strong> — your email&apos;s <strong>Permanent 1-Line PowerShell Command</strong> is shown automatically. Copy it and run it in <strong>Windows PowerShell</strong>.</p>
                  <code className="block rounded-lg border border-slate-800 bg-[#050812] p-2.5 font-mono text-[11px] text-cyan-300">
                    irm &quot;{serverUrl}/connect.ps1?token=&lt;your-permanent-token&gt;&quot; | iex
                  </code>
                  <p className="text-slate-400">Keep the PowerShell window open once you see <strong className="text-emerald-400">● ONLINE</strong>. After stopping with <code className="text-cyan-300">Ctrl+C</code>, reuse the exact same command next time.</p>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0b101d]/90 p-5 space-y-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-500/20 text-xs font-bold text-indigo-300">2</span>
                  <h2 className="text-sm font-bold text-white">Create an MCP Key (Online vs Localhost)</h2>
                </div>
                <div className="text-xs text-slate-300 leading-relaxed pl-8 space-y-1">
                  <div>Open <strong>2. Connect AI</strong> → enter a label (e.g. <code>ChatGPT</code>) → select your PC and click <strong>Create MCP Key</strong>.</div>
                  <div>• <strong>Online (Render / Domain):</strong> Copy <code className="text-cyan-300">https://.../mcp/c/&lt;key&gt;</code> directly (no tunnel needed).</div>
                  <div>• <strong>Localhost (for ChatGPT):</strong> Click <strong>Start Cloudflare Tunnel</strong> first, then copy the generated <code className="text-emerald-300">https://...trycloudflare.com/mcp/c/&lt;key&gt;</code> URL.</div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0b101d]/90 p-5 space-y-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500/20 text-xs font-bold text-emerald-300">3</span>
                  <h2 className="text-sm font-bold text-white">Connect Any AI Chatbot (Universal MCP)</h2>
                </div>
                <div className="text-xs text-slate-300 leading-relaxed pl-8 space-y-2">
                  <div><strong>ChatGPT:</strong> <span className="text-slate-400">Settings → Apps &amp; Connectors → Developer mode ON → Create as a plugin</span> → paste Server URL → set Authentication to <strong className="text-emerald-400">No authentication</strong>.</div>
                  <div><strong>Claude / Cursor / Windsurf / Cline:</strong> Paste <code className="text-cyan-300">/mcp/c/&lt;key&gt;</code> as a Streamable HTTP MCP URL, or connect to <code className="text-cyan-300">/mcp</code> with header <code className="text-indigo-300">Authorization: Bearer &lt;raw-key&gt;</code>.</div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0b101d]/90 p-5 space-y-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-amber-500/20 text-xs font-bold text-amber-300">4</span>
                  <h2 className="text-sm font-bold text-white">Safety Guard (1-Click Approve / Reject) &amp; Scope</h2>
                </div>
                <div className="text-xs text-slate-300 leading-relaxed pl-8 space-y-1">
                  <div>• Whenever an AI attempts <code className="text-amber-300">delete_file</code>, <code className="text-amber-300">stop_process</code>, or destructive shell commands (<code className="text-amber-300">rm</code>, <code className="text-amber-300">del</code>, <code className="text-amber-300">taskkill</code>), an <strong>Approve &amp; Run / Reject</strong> alert appears at the top of the Dashboard.</div>
                  <div>• Toggle <strong>Safety Guard (ON/OFF)</strong> anytime from the sidebar, and switch between <strong>Full PC</strong> and <strong>Workspace</strong> access scope in <strong>1. Connect PC</strong>.</div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0b101d]/90 p-5 space-y-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-purple-500/20 text-xs font-bold text-purple-300">5</span>
                  <h2 className="text-sm font-bold text-white">Monitor Live Terminal &amp; Monthly Token Usage</h2>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed pl-8">
                  Prompt ChatGPT: <em className="text-cyan-200">&quot;Create a folder Demo on my Desktop and write hello.txt inside it.&quot;</em>
                  <br />• <strong>3. Live Terminal</strong> streams every tool call, arguments, output, and latency (ms) in real time.
                  <br />• <strong>4. Token Usage</strong> updates your per-account daily and monthly token graph automatically.
                </p>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

function DevBridgeLogo() {
  return (
    <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-400/35 bg-gradient-to-br from-[#0d162b] to-[#040711] shadow-[0_0_20px_rgba(34,211,238,0.22)]">
      <svg viewBox="0 0 64 64" className="h-7 w-7" fill="none" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="dbNeon" x1="10" y1="44" x2="54" y2="20" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#22d3ee" />
            <stop offset="50%" stopColor="#34d399" />
            <stop offset="100%" stopColor="#818cf8" />
          </linearGradient>
        </defs>
        <path d="M12 42 C20 14, 44 14, 52 42" stroke="url(#dbNeon)" strokeWidth="4.5" strokeLinecap="round" />
        <path d="M23 36 L29 42 L23 48" stroke="#22d3ee" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        <line x1="33" y1="48" x2="42" y2="48" stroke="#34d399" strokeWidth="3.2" strokeLinecap="round" />
        <circle cx="12" cy="42" r="4.2" fill="#22d3ee" />
        <circle cx="52" cy="42" r="4.2" fill="#818cf8" />
        <circle cx="32" cy="20" r="3.4" fill="#34d399" />
      </svg>
    </div>
  );
}

function NavBtn({
  active,
  onClick,
  icon: Icon,
  label,
  dot,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  dot?: 'green' | 'red';
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-sm transition ${
        active
          ? 'bg-gradient-to-r from-cyan-500/20 to-blue-600/15 text-white border border-cyan-500/40 font-semibold shadow-sm shadow-cyan-500/10'
          : 'text-slate-400 hover:bg-slate-800/45 hover:text-slate-200 border border-transparent'
      }`}
    >
      <span className="flex items-center gap-2.5">
        <Icon className={`h-4 w-4 ${active ? 'text-cyan-400' : 'text-slate-500'}`} />
        <span>{label}</span>
      </span>
      {dot && <span className={`h-2 w-2 rounded-full ${dot === 'green' ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-rose-500'}`} />}
    </button>
  );
}

function CopyBox({ label, value, copied, onCopy }: { label: string; value: string; copied: boolean; onCopy: () => void }) {
  return (
    <div className="rounded-xl border border-slate-700/70 bg-[#050812] p-3.5 space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-slate-300">{label}</span>
        <button
          onClick={onCopy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-1 text-cyan-200 hover:bg-cyan-500/20 transition font-semibold"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied!' : 'Copy'}
        </button>
      </div>
      <code className="block font-mono text-[11px] text-cyan-300 break-all select-all">{value}</code>
    </div>
  );
}

function EventPill({ type, ms }: { type: LiveEvent['type']; ms?: number }) {
  if (type === 'tool_completed' || type === 'device_online') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
        <CheckCircle2 className="h-3 w-3" /> {type === 'device_online' ? 'Online' : `Done${ms ? ` • ${ms}ms` : ''}`}
      </span>
    );
  }
  if (type === 'tool_started') {
    return <span className="rounded-full bg-cyan-500/15 border border-cyan-500/35 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-300">Running...</span>;
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 border border-rose-500/35 px-2.5 py-0.5 text-[11px] font-semibold text-rose-300">
      <XCircle className="h-3 w-3" /> {type === 'device_offline' ? 'Offline' : 'Failed'}
    </span>
  );
}
