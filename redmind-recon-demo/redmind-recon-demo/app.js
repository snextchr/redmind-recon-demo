"use strict";

(() => {
  const STORAGE_KEYS = {
    terminal: "redmind.terminal.settings",
    findingsLayout: "redmind.findings.layout",
  };
  const REPORT_URL_PATTERN = /^\/api\/engagements\/[0-9a-f-]{36}\/report\.pdf$/;
  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const MIN_SCOPE_PREFIX = 24;
  const MAX_TERMINAL_LINES = 6000;
  const STAGES = [
    { id: "authorization", label: "Authorization" },
    { id: "planning", label: "Planning and safety" },
    { id: "discovery", label: "Discovery" },
    { id: "enumeration", label: "Service enumeration" },
    { id: "nse", label: "NSE checks" },
    { id: "references", label: "Reference lookup" },
    { id: "normalization", label: "Evidence normalization" },
    { id: "report", label: "PDF report" },
  ];
  const STATUS_META = {
    COMPLETED: { label: "Completed", icon: "✓", cls: "completed" },
    RUNNING: { label: "Running", icon: "●", cls: "running" },
    FAILED: { label: "Failed", icon: "✕", cls: "failed" },
    PARTIAL: { label: "Partial", icon: "!", cls: "partial" },
    BLOCKED: { label: "Blocked", icon: "⊘", cls: "blocked" },
    STOPPED: { label: "Stopped", icon: "■", cls: "stopped" },
  };
  const TERMINAL_PRESETS = [
    { id: "kali", name: "Kali", background: "#11131a", text: "#d7dae0", frame: "#2fbf71", user: "#4f8ff7", accent: "#ff4a1f" },
    { id: "matrix", name: "Matrix", background: "#020a04", text: "#38ff7a", frame: "#1fbf55", user: "#9dffb8", accent: "#e8ff6a" },
    { id: "dracula", name: "Dracula", background: "#282a36", text: "#f8f8f2", frame: "#50fa7b", user: "#8be9fd", accent: "#ff79c6" },
    { id: "solarized", name: "Solarized", background: "#002b36", text: "#93a1a1", frame: "#859900", user: "#268bd2", accent: "#cb4b16" },
    { id: "amber", name: "Amber", background: "#140d02", text: "#ffb000", frame: "#ffcc4d", user: "#ffd98a", accent: "#ff6a00" },
    { id: "paper", name: "Paper", background: "#f6f5f1", text: "#1f2328", frame: "#1a7f37", user: "#0550ae", accent: "#cf222e" },
  ];
  const TERMINAL_FONTS = [
    { value: "\"DM Mono\", ui-monospace, monospace", label: "DM Mono" },
    { value: "\"JetBrains Mono\", ui-monospace, monospace", label: "JetBrains Mono" },
    { value: "\"Fira Code\", ui-monospace, monospace", label: "Fira Code" },
    { value: "\"Source Code Pro\", ui-monospace, monospace", label: "Source Code Pro" },
    { value: "\"Ubuntu Mono\", ui-monospace, monospace", label: "Ubuntu Mono" },
    { value: "ui-monospace, Menlo, Consolas, monospace", label: "System monospace" },
  ];
  const DEFAULT_TERMINAL_SETTINGS = {
    preset: "kali",
    background: "#11131a",
    text: "#d7dae0",
    frame: "#2fbf71",
    user: "#4f8ff7",
    accent: "#ff4a1f",
    font: TERMINAL_FONTS[0].value,
    size: 14,
    lineHeight: 1.5,
    opacity: 94,
    cursor: "block",
    showReasoning: true,
  };
  const OPERATOR = { user: "kali", host: "kali", workdir: "~/redmind" };

  const state = {
    user: null,
    engagements: [],
    session: null,
    sessionListeners: new Set(),
    eventSource: null,
    cleanup: null,
    terminalSettings: { ...DEFAULT_TERMINAL_SETTINGS },
    firstRender: true,
    routeStarted: false,
  };

  class SafeHtml {
    constructor(value) {
      this.value = value;
    }

    toString() {
      return this.value;
    }
  }

  class AuthError extends Error {}

  function raw(value) {
    return new SafeHtml(String(value));
  }

  function escapeHtml(value) {
    const replacements = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" };
    return String(value).replace(/[&<>"']/g, (character) => replacements[character]);
  }

  function renderValue(value) {
    if (value instanceof SafeHtml) {
      return value.value;
    }
    if (Array.isArray(value)) {
      return value.map(renderValue).join("");
    }
    if (value === null || value === undefined || value === false) {
      return "";
    }
    return escapeHtml(value);
  }

  function html(strings, ...values) {
    let output = strings[0];
    values.forEach((value, index) => {
      output += renderValue(value) + strings[index + 1];
    });
    return new SafeHtml(output);
  }

  function setHtml(element, content) {
    element.innerHTML = content instanceof SafeHtml ? content.value : escapeHtml(content);
    applyPercentVars(element);
  }

  function applyPercentVars(root) {
    root.querySelectorAll("[data-pct]").forEach((element) => {
      const percent = Math.max(0, Math.min(100, Number(element.dataset.pct) || 0));
      element.style.setProperty("--pct", `${percent}%`);
    });
  }

  function readStorage(key) {
    try {
      const value = window.localStorage.getItem(key);
      return value ? JSON.parse(value) : null;
    } catch {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      return;
    }
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function sum(items, pick) {
    return items.reduce((total, item) => total + (Number(pick(item)) || 0), 0);
  }

  function shortId(id) {
    return String(id || "").slice(0, 8);
  }

  function parseDate(value) {
    const date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
  }

  const dateFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const timeFormatter = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  const dayFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

  function formatDateTime(value) {
    const date = parseDate(value);
    if (!date) {
      return "—";
    }
    return `${dateFormatter.format(date)} · ${timeFormatter.format(date)} UTC`;
  }

  function formatDuration(seconds) {
    if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) {
      return "—";
    }
    const total = Math.max(0, Math.round(Number(seconds)));
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    if (minutes === 0) {
      return `${rest}s`;
    }
    return `${minutes}m ${String(rest).padStart(2, "0")}s`;
  }

  function formatTokens(value) {
    return Number.isFinite(Number(value)) ? Number(value).toLocaleString("en-US") : "—";
  }

  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) {
      return "—";
    }
    if (bytes < 1024) {
      return `${bytes} B`;
    }
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  function engagementDurationSeconds(engagement) {
    const started = parseDate(engagement.engagement.created_at);
    const finished = parseDate(engagement.engagement.completed_at);
    if (!started || !finished) {
      return null;
    }
    return (finished.getTime() - started.getTime()) / 1000;
  }

  function parseIpv4(value) {
    const text = String(value || "").trim();
    if (!/^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(text)) {
      return null;
    }
    return text.split(".").reduce((total, octet) => total * 256 + Number(octet), 0);
  }

  function parseScope(value) {
    const text = String(value || "").trim();
    const parts = text.split("/");
    if (parts.length > 2) {
      return null;
    }
    const address = parseIpv4(parts[0]);
    if (address === null) {
      return null;
    }
    const prefixText = parts.length === 2 ? parts[1] : "32";
    if (!/^\d{1,2}$/.test(prefixText)) {
      return null;
    }
    const prefix = Number(prefixText);
    if (prefix > 32) {
      return null;
    }
    const size = 2 ** (32 - prefix);
    const network = Math.floor(address / size) * size;
    return { address, prefix, network, size, text: `${parts[0]}/${prefix}` };
  }

  function scopeContains(scope, address) {
    return address >= scope.network && address < scope.network + scope.size;
  }

  const api = {
    async request(path, options = {}) {
      const headers = { Accept: "application/json", ...(options.headers || {}) };
      if (options.body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      if (options.method && options.method !== "GET" && state.user) {
        headers["X-CSRF-Token"] = state.user.csrf_token;
      }
      const response = await fetch(path, {
        method: options.method || "GET",
        credentials: "same-origin",
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
      if (response.status === 401 && !options.allowUnauthorized) {
        throw new AuthError("Login required");
      }
      const type = response.headers.get("content-type") || "";
      const payload = type.includes("application/json") ? await response.json() : await response.text();
      if (!response.ok) {
        const detail = payload && typeof payload === "object" && payload.detail ? payload.detail : `Request failed (${response.status})`;
        const error = new Error(typeof detail === "string" ? detail : "Request rejected");
        error.status = response.status;
        throw error;
      }
      return payload;
    },

    session() {
      return this.request("/api/session", { allowUnauthorized: true }).catch((error) => {
        if (error.status === 401) {
          return null;
        }
        throw error;
      });
    },

    login(username, password) {
      return this.request("/api/login", { method: "POST", body: { username, password }, allowUnauthorized: true });
    },

    logout() {
      return this.request("/api/logout", { method: "POST", body: {} });
    },

    engagements() {
      return this.request("/api/engagements");
    },

    currentRun() {
      return this.request("/api/runs/current");
    },

    startAssessment(target, scope) {
      return this.request("/api/assessments", {
        method: "POST",
        body: { target, authorized_scope: scope, authorized: true },
      });
    },

    engagementEvents(id) {
      return this.request(`/api/engagements/${encodeURIComponent(id)}/events`);
    },

    toolOutput(toolRunId) {
      return this.request(`/api/tool-runs/${encodeURIComponent(toolRunId)}/output`);
    },

    stopRun(runId) {
      return this.request(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: "POST", body: {} });
    },

    rawArtifact(artifactId) {
      return this.request(`/api/artifacts/${encodeURIComponent(artifactId)}/raw`, { headers: { Accept: "text/plain" } });
    },
  };

  function findEngagement(id) {
    return state.engagements.find((item) => item.engagement.engagement_id === id) || null;
  }

  function statusBadge(status) {
    const meta = STATUS_META[status] || { label: status, icon: "•", cls: "neutral" };
    return html`<span class="badge badge-${meta.cls}"><span class="badge-icon" aria-hidden="true">${meta.icon}</span>${meta.label}</span>`;
  }

  function reportUrl(engagement) {
    const report = engagement && engagement.report;
    if (!report || typeof report.url !== "string" || !REPORT_URL_PATTERN.test(report.url)) {
      return null;
    }
    return "data/reports/" + report.url.split("/")[3] + ".pdf";
  }

  async function refreshEngagements() {
    const payload = await api.engagements();
    state.engagements = Array.isArray(payload.engagements) ? payload.engagements : [];
    return state.engagements;
  }

  function segment(cls, text) {
    return [cls, text];
  }

  function textLine(text, cls = "") {
    return [segment(cls, text)];
  }

  function redmindLine(text, tone) {
    return [segment(tone === "error" ? "t-err" : "t-redmind", "[REDMIND] "), segment(tone === "error" ? "t-err" : "", text)];
  }

  function promptParts() {
    return [
      segment("t-frame", "┌──("),
      segment("t-user", `${OPERATOR.user}㉿${OPERATOR.host}`),
      segment("t-frame", ")-["),
      segment("t-path", OPERATOR.workdir),
      segment("t-frame", "]"),
    ];
  }

  function colorizeOutputLine(line, toolName) {
    if (/^=+$|^-{8,}/.test(line.trim())) {
      return textLine(line, "t-dim");
    }
    if (/^\s*\[\+\]/.test(line)) {
      return textLine(line, "t-ok");
    }
    if (/^\s*\[(E|!|-)\]/.test(line) || /^ERROR/i.test(line)) {
      return textLine(line, "t-err");
    }
    if (/^\s*\[\*\]|^\s*=+\(/.test(line)) {
      return textLine(line, "t-user");
    }
    if (/^PORT\s+STATE/.test(line) || /^\s*Exploit Title/.test(line) || /^\s*Sharename\s+Type/.test(line)) {
      return textLine(line, "t-head");
    }
    const portRow = line.match(/^(\d+\/(?:tcp|udp)\s+)(open|closed|filtered|open\|filtered)(\s.*)?$/);
    if (portRow) {
      return [segment("", portRow[1]), segment(portRow[2] === "open" ? "t-ok" : "t-dim", portRow[2]), segment("", portRow[3] || "")];
    }
    const status = line.match(/^(.*\(Status: )(\d{3})(\).*)$/);
    if (status) {
      const code = Number(status[2]);
      const cls = code < 300 ? "t-ok" : code < 400 ? "t-user" : "t-warn";
      return [segment("", status[1]), segment(cls, status[2]), segment("", status[3])];
    }
    if (/^\|/.test(line)) {
      return textLine(line, "t-nse");
    }
    if (toolName === "searchsploit_lookup" && line.includes(" | ")) {
      const [title, rest] = line.split(" | ");
      return [segment("t-warn", title), segment("", ` | ${rest}`)];
    }
    if (/No Results/.test(line)) {
      return textLine(line, "t-dim");
    }
    return textLine(line);
  }

  function emitSession(event) {
    state.sessionListeners.forEach((listener) => listener(event));
  }

  function sessionSleep(session, ms) {
    return new Promise((resolve) => {
      let remaining = ms / session.speed;
      let last = performance.now();
      const step = () => {
        if (session.cancelled) {
          resolve();
          return;
        }
        const now = performance.now();
        if (!session.paused) {
          remaining -= now - last;
        }
        last = now;
        if (remaining <= 0) {
          resolve();
          return;
        }
        session.timer = window.setTimeout(step, Math.min(60, Math.max(4, remaining)));
      };
      step();
    });
  }

  function addLine(session, parts, options = {}) {
    const line = {
      id: session.nextLineId,
      parts: parts.map((part) => [part[0], part[1], part[2]]),
      reasoning: Boolean(options.reasoning),
    };
    session.nextLineId += 1;
    session.lines.push(line);
    if (session.lines.length > MAX_TERMINAL_LINES) {
      session.lines.shift();
    }
    emitSession({ type: "line-add", session, line });
    return line;
  }

  function markStage(session, stageId) {
    if (!STAGES.some((stage) => stage.id === stageId)) {
      return;
    }
    if (session.stage && session.stage !== stageId) {
      session.completedStages.add(session.stage);
    }
    session.stage = stageId;
    emitSession({ type: "state", session });
  }

  function createSession(options) {
    return {
      id: `${options.mode}:${options.runId || options.engagementId}:${Date.now()}`,
      mode: options.mode,
      runId: options.runId || null,
      engagementId: options.engagementId || null,
      target: options.target || "",
      scope: options.scope || "",
      queue: [],
      closed: options.mode === "replay",
      wake: null,
      lines: [],
      nextLineId: 1,
      status: "running",
      paused: false,
      cancelled: false,
      speed: 1,
      stage: null,
      completedStages: new Set(),
      failedStage: null,
      toolsStarted: 0,
      toolsDone: 0,
      currentTool: null,
      startedAt: Date.now(),
      pausedTotal: 0,
      pausedAt: null,
      finishedAt: null,
      result: null,
      message: "",
      timer: null,
    };
  }

  function enqueueEvent(session, event) {
    session.queue.push(event);
    if (session.wake) {
      const wake = session.wake;
      session.wake = null;
      wake();
    }
  }

  async function playSession(session) {
    while (!session.cancelled && session.status !== "done") {
      if (session.queue.length === 0) {
        if (session.closed) {
          if (session.status !== "done") {
            finishSession(session, { status: session.result || "COMPLETED", message: "" });
          }
          break;
        }
        await new Promise((resolve) => {
          session.wake = resolve;
        });
        continue;
      }
      const event = session.queue.shift();
      await performEvent(session, event);
    }
  }

  function pace(session, ms) {
    return session.mode === "live" ? Math.min(ms, 120) : ms;
  }

  async function performEvent(session, event) {
    switch (event.type) {
      case "stage":
        markStage(session, event.stage);
        break;
      case "engagement":
        session.engagementId = event.engagement_id;
        emitSession({ type: "state", session });
        break;
      case "info":
        addLine(session, redmindLine(String(event.text || ""), event.tone));
        await sessionSleep(session, pace(session, 380));
        break;
      case "progress":
        addLine(session, redmindLine(String(event.text || "")));
        await sessionSleep(session, pace(session, 420));
        break;
      case "tool_start": {
        session.toolsStarted += 1;
        session.currentTool = event.tool_name;
        addLine(session, textLine(""));
        addLine(session, promptParts());
        const line = addLine(session, [segment("t-frame", "└─"), segment("t-dollar", "$ "), segment("t-cmd", "")]);
        emitSession({ type: "state", session });
        await sessionSleep(session, 260);
        for (const character of String(event.command || "")) {
          if (session.cancelled) {
            return;
          }
          line.parts[2][1] += character;
          emitSession({ type: "line-update", session, line });
          await sessionSleep(session, 14 + Math.random() * 26);
        }
        break;
      }
      case "tool_output": {
        if (session.mode === "replay") {
          await sessionSleep(session, clamp(Number(event.duration_seconds || 1) * 60, 500, 2600));
        }
        const text = String(event.rendered || "");
        const lines = text ? text.split("\n") : [];
        const delay = lines.length > 0 ? clamp(900 / lines.length, 2, 30) : 0;
        for (const line of lines) {
          if (session.cancelled) {
            return;
          }
          addLine(session, colorizeOutputLine(line, event.tool_name));
          if (delay >= 4) {
            await sessionSleep(session, delay);
          }
        }
        if (!lines.length && event.error_message) {
          addLine(session, textLine(`[!] ${event.error_message}`, "t-err"));
        } else if (!lines.length) {
          addLine(session, textLine("(no output)", "t-dim"));
        }
        const rawFiles = (event.artifacts || []).filter((artifact) => UUID_PATTERN.test(String(artifact.artifact_id)));
        if (rawFiles.length) {
          const parts = [segment("t-dim", "raw evidence: ")];
          rawFiles.forEach((artifact, index) => {
            if (index > 0) {
              parts.push(segment("t-dim", " · "));
            }
            parts.push(["t-action", `Show raw file (${artifact.stream || artifact.format})`, { artifactId: artifact.artifact_id, format: artifact.format, tool: event.tool_name }]);
          });
          addLine(session, parts);
        }
        session.toolsDone += 1;
        session.currentTool = null;
        emitSession({ type: "state", session });
        break;
      }
      case "a1_note": {
        String(event.text || "")
          .split("\n")
          .filter((line) => line.trim())
          .forEach((line) => addLine(session, textLine(`# A1: ${line}`, "t-note"), { reasoning: true }));
        await sessionSleep(session, pace(session, 300));
        break;
      }
      case "a1_summary": {
        addLine(session, textLine(""));
        String(event.text || "")
          .split("\n")
          .filter((line, index, all) => line.trim() || (index > 0 && all[index - 1].trim()))
          .forEach((line) => addLine(session, textLine(`# A1: ${line}`, "t-note"), { reasoning: true }));
        await sessionSleep(session, pace(session, 300));
        break;
      }
      case "usage":
        session.usage = event;
        addLine(session, redmindLine(`Token usage: input ${formatTokens(event.input_tokens)} · output ${formatTokens(event.output_tokens)} · total ${formatTokens(event.total_tokens)} · ${formatTokens(event.model_calls)} model calls`));
        emitSession({ type: "state", session });
        break;
      case "report": {
        const summary = {
          status: "PDF_GENERATED",
          report_status: event.report_status,
          engagement_id: event.engagement_id,
          pdf_size_bytes: event.pdf_size_bytes,
          pdf_sha256: event.pdf_sha256,
          verified_artifacts: event.verified_artifacts,
          llm_used_for_pdf: event.llm_used_for_pdf,
        };
        Object.keys(summary).forEach((key) => summary[key] === undefined && delete summary[key]);
        addLine(session, textLine(""));
        addLine(session, textLine(JSON.stringify(summary), "t-ok"));
        break;
      }
      case "result":
        finishSession(session, event);
        break;
      default:
        break;
    }
  }

  function finishSession(session, event) {
    session.result = event.status || "FAILED";
    session.message = event.message || "";
    session.finishedAt = Date.now();
    if (session.result === "COMPLETED" || session.result === "PARTIAL") {
      if (session.stage) {
        session.completedStages.add(session.stage);
      }
      session.stage = null;
    } else {
      session.failedStage = session.stage || "authorization";
      if (session.message) {
        addLine(session, redmindLine(`${session.result}: ${session.message}`, "error"));
      }
    }
    session.status = "done";
    updateLiveIndicator();
    emitSession({ type: "state", session });
  }

  function cancelSession() {
    const session = state.session;
    if (!session || session.mode !== "replay") {
      return;
    }
    session.cancelled = true;
    window.clearTimeout(session.timer);
    if (session.wake) {
      session.wake();
    }
    session.status = "done";
    session.result = session.result || "STOPPED";
    emitSession({ type: "state", session });
  }

  function togglePause() {
    const session = state.session;
    if (!session || session.status === "done" || session.mode !== "replay") {
      return;
    }
    session.paused = !session.paused;
    if (session.paused) {
      session.pausedAt = Date.now();
    } else if (session.pausedAt) {
      session.pausedTotal += Date.now() - session.pausedAt;
      session.pausedAt = null;
    }
    emitSession({ type: "state", session });
  }

  function isLiveRunning() {
    return Boolean(state.session && state.session.mode === "live" && state.session.status !== "done");
  }

  function activateSession(session) {
    if (state.session && state.session !== session) {
      const previous = state.session;
      previous.cancelled = true;
      window.clearTimeout(previous.timer);
      if (previous.wake) {
        previous.wake();
      }
    }
    state.session = session;
    updateLiveIndicator();
    emitSession({ type: "reset", session });
    playSession(session);
  }

  async function startReplay(engagement) {
    if (isLiveRunning()) {
      return null;
    }
    const session = createSession({
      mode: "replay",
      engagementId: engagement.engagement.engagement_id,
      target: engagement.engagement.target,
      scope: engagement.engagement.authorized_scope,
    });
    const payload = await api.engagementEvents(engagement.engagement.engagement_id);
    (payload.events || []).forEach((event) => session.queue.push(event));
    activateSession(session);
    return session;
  }

  function attachLiveRun(run) {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    const session = createSession({
      mode: "live",
      runId: run.run_id,
      engagementId: run.engagement_id,
      target: run.target,
      scope: run.authorized_scope,
    });
    session.stoppable = run.stoppable !== false;
    activateSession(session);
    const source = new EventSource(`/api/runs/${encodeURIComponent(run.run_id)}/events`);
    state.eventSource = source;
    source.addEventListener("message", (message) => {
      let event;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      enqueueEvent(session, event);
      if (event.type === "result") {
        source.close();
        if (state.eventSource === source) {
          state.eventSource = null;
        }
        session.closed = true;
        refreshEngagements()
          .then(() => emitSession({ type: "data", session }))
          .catch(handleBackgroundError);
      }
    });
    return session;
  }

  function sessionElapsedSeconds(session) {
    const end = session.finishedAt || (session.paused && session.pausedAt) || Date.now();
    return (end - session.startedAt - session.pausedTotal) / 1000;
  }

  function sessionPercent(session) {
    if (session.result === "COMPLETED" || session.result === "PARTIAL") {
      return 100;
    }
    const done = STAGES.filter((stage) => session.completedStages.has(stage.id)).length;
    return Math.round((done / STAGES.length) * 100);
  }

  function updateLiveIndicator() {
    const badge = document.querySelector(".nav-live");
    if (badge) {
      badge.hidden = !isLiveRunning();
    }
  }

  function handleBackgroundError(error) {
    if (error instanceof AuthError) {
      showLogin();
    }
  }

  function deriveFindings(engagement) {
    const record = engagement.engagement;
    const findings = [];
    const runs = engagement.tool_runs || [];
    const runById = (id) => runs.find((run) => run.tool_run_id === id) || null;
    const firstRun = (toolName, predicate) => runs.find((run) => run.tool_name === toolName && (!predicate || predicate(run))) || null;
    const resolveRun = (evidence, toolName, predicate) => (evidence && runById(evidence.tool_run_id)) || firstRun(toolName, predicate);
    const portService = new Map((engagement.network.open_ports || []).map((port) => [port.port, port.service]));
    const add = (finding) => {
      const run = finding.run || null;
      findings.push({
        id: `${record.engagement_id}:${findings.length}`,
        engagementId: record.engagement_id,
        target: record.target,
        port: finding.port ?? null,
        service: finding.service || (finding.port ? portService.get(finding.port) : null) || null,
        tool: run ? run.tool_name : finding.tool || null,
        toolRunId: run ? run.tool_run_id : null,
        command: run ? run.command : null,
        ...finding,
      });
    };

    (engagement.network.open_ports || []).forEach((port) => {
      const version = [port.product, port.version, port.extra_info].filter(Boolean).join(" ");
      add({
        category: "Exposed services",
        signal: "observed",
        title: `tcp/${port.port} ${port.service || "unknown"}${version ? ` · ${version}` : ""}`,
        detail: version ? `Open port with service detection: ${version}.` : "Open port; the product and version were not identified.",
        port: port.port,
        service: port.service,
        run: resolveRun(port.evidence, "nmap_scan"),
        excerpt: `${port.port}/${port.protocol || "tcp"} ${port.state || "open"} ${port.service || ""} ${version}`.trim(),
      });
    });

    (engagement.web.fingerprints || []).forEach((fingerprint) => {
      const plugins = fingerprint.plugins || {};
      const title = plugins.Title && plugins.Title.string ? plugins.Title.string[0] : "untitled page";
      const versions = Object.entries(plugins)
        .filter(([, values]) => values && Array.isArray(values.version))
        .map(([name, values]) => `${name} ${values.version.join(", ")}`);
      add({
        category: "Web content",
        signal: "observed",
        title: `HTTP fingerprint on tcp/${fingerprint.port}: ${title}`,
        detail: versions.length
          ? `HTTP ${fingerprint.http_status}. Versions disclosed in responses: ${versions.join(" · ")}.`
          : `HTTP ${fingerprint.http_status}. No version strings disclosed.`,
        port: fingerprint.port,
        run: resolveRun(fingerprint.evidence, "whatweb_scan"),
        excerpt: `${fingerprint.url} [${fingerprint.http_status}]`,
      });
    });

    const content = engagement.web.content || [];
    content.forEach((item) => {
      const kind = item.category === "ACCESSIBLE" ? "reachable" : item.category === "REDIRECT" ? "redirects" : "restricted";
      add({
        category: "Web content",
        signal: "observed",
        title: `${item.path} ${kind} (HTTP ${item.status})`,
        detail: `${item.base_url}${item.path} answered ${item.status} with ${item.size} bytes${item.location ? ` and points to ${item.location}` : ""}.`,
        port: item.port,
        run: resolveRun(item.evidence, "gobuster_dir"),
        excerpt: `${item.path} (Status: ${item.status}) [Size: ${item.size}]${item.location ? ` [--> ${item.location}]` : ""}`,
      });
    });

    const smb = engagement.smb || {};
    const enumRun = firstRun("enum4linux_scan");
    if (enumRun) {
      add({
        category: "SMB and RPC",
        signal: smb.null_session_allowed ? "observed" : "gap",
        title: smb.null_session_allowed ? "SMB null session accepted" : "SMB null session refused",
        detail: smb.null_session_allowed
          ? `The server accepts sessions with an empty username and password (domain ${smb.domain_name || "WORKGROUP"}).`
          : "The server refused an anonymous session.",
        port: 445,
        service: "smb",
        run: enumRun,
        excerpt: smb.null_session_allowed ? "Server allows sessions using username '', password ''" : "Server doesn't allow session using username '', password ''",
      });
    }
    if ((smb.users || []).length) {
      add({
        category: "SMB and RPC",
        signal: "observed",
        title: `${smb.users.length} SMB user accounts listed`,
        detail: `Account names returned over the null session: ${smb.users.slice(0, 10).map((user) => user.name).join(", ")}${smb.users.length > 10 ? ", …" : ""}.`,
        port: 445,
        service: "smb",
        run: firstRun("rpcclient_enum", (run) => run.arguments.action === "users") || enumRun,
        excerpt: smb.users.map((user) => `user:[${user.name}] rid:[${user.rid}]`).join("\n"),
      });
    }
    (smb.shares || []).forEach((share) => {
      add({
        category: "SMB and RPC",
        signal: share.mapping === "OK" ? "observed" : "gap",
        title: `Share //${record.target}/${share.name} · mapping ${share.mapping || "N/A"}`,
        detail: `${share.type || "Share"} share. Mapping ${share.mapping || "N/A"}, listing ${share.listing || "N/A"}. Comment: ${share.comment || "none"}.`,
        port: 445,
        service: "smb",
        run: resolveRun(share.evidence, "enum4linux_scan"),
        excerpt: `//${record.target}/${share.name}\tMapping: ${share.mapping} Listing: ${share.listing}`,
      });
    });
    const versions = Array.from(new Set(smb.versions_observed || []));
    if (versions.length) {
      add({
        category: "SMB and RPC",
        signal: "observed",
        title: "SMB server version disclosed",
        detail: `Reported by the server: ${versions.join(" · ")}.`,
        port: 445,
        service: "smb",
        run: firstRun("rpcclient_enum", (run) => run.arguments.action === "server_info") || enumRun,
        excerpt: versions.join("\n"),
      });
    }

    (engagement.nse.script_findings || []).forEach((finding) => {
      const where = finding.port === null || finding.port === undefined ? "host" : `tcp/${finding.port}`;
      const firstLine = String(finding.output || "").split("\n").map((line) => line.trim()).filter(Boolean)[0] || "";
      add({
        category: "NSE results",
        signal: "observed",
        title: `${finding.script} on ${where}${firstLine ? ` · ${firstLine.slice(0, 60)}` : ""}`,
        detail: firstLine ? `First result line: ${firstLine}` : "Script returned output.",
        port: finding.port ?? null,
        run: resolveRun(finding.evidence, "nmap_nse_scan", (run) => (run.nse_scripts || []).includes(finding.script)),
        excerpt: String(finding.output || "").trim(),
      });
    });

    (engagement.exploit_references || []).forEach((reference) => {
      (reference.matches || []).forEach((match) => {
        add({
          category: "Exploit references",
          signal: "candidate",
          title: match.title,
          detail: `Offline match for ${reference.query} (EDB-ID ${match.edb_id}; ${(match.reference_codes || []).join(", ") || "no codes"}). A reference only: it was not tested and does not confirm a vulnerability.`,
          run: resolveRun(reference.evidence, "searchsploit_lookup", (run) => run.arguments.product === reference.product),
          excerpt: `${match.title} | EDB-ID ${match.edb_id}\napplicability: ${match.applicability}\nvalidated_vulnerability: ${match.validated_vulnerability}`,
          codes: (match.reference_codes || []).join(" "),
        });
      });
    });

    (engagement.validation.warnings || []).forEach((warning) => {
      const portMatch = String(warning.message || "").match(/tcp\/(\d+)/);
      add({
        category: "Coverage gaps",
        signal: "gap",
        title: warning.message,
        detail: `Validation warning ${warning.code}. The report lists this step as not run or not covered.`,
        port: portMatch ? Number(portMatch[1]) : null,
        excerpt: `${warning.code}: ${warning.message}`,
      });
    });

    return findings;
  }

  const FINDING_CATEGORIES = ["Exposed services", "Web content", "SMB and RPC", "NSE results", "Exploit references", "Coverage gaps"];
  const SIGNAL_META = {
    observed: { label: "Observed", cls: "signal-observed" },
    candidate: { label: "Unverified candidate", cls: "signal-candidate" },
    gap: { label: "Coverage gap", cls: "signal-gap" },
  };

  function signalTag(signal) {
    const meta = SIGNAL_META[signal] || SIGNAL_META.observed;
    return html`<span class="signal ${meta.cls}">${meta.label}</span>`;
  }

  const tooltip = {
    element: null,
    show(target, title, value) {
      if (!this.element) {
        this.element = document.querySelector(".tooltip");
      }
      setHtml(this.element, html`<strong>${title}</strong><span>${value}</span>`);
      this.element.hidden = false;
      const rect = target.getBoundingClientRect();
      const box = this.element.getBoundingClientRect();
      const left = clamp(rect.left + rect.width / 2 - box.width / 2, 8, window.innerWidth - box.width - 8);
      const top = rect.top - box.height - 8 < 8 ? rect.bottom + 8 : rect.top - box.height - 8;
      this.element.style.left = `${left}px`;
      this.element.style.top = `${top}px`;
    },
    hide() {
      if (this.element) {
        this.element.hidden = true;
      }
    },
  };

  function bindChartHover(root) {
    root.querySelectorAll("[data-tip-title]").forEach((mark) => {
      const chart = mark.closest(".chart");
      const enter = () => {
        chart.classList.add("has-hover");
        mark.classList.add("is-hover");
        tooltip.show(mark, mark.dataset.tipTitle, mark.dataset.tipValue);
      };
      const leave = () => {
        chart.classList.remove("has-hover");
        mark.classList.remove("is-hover");
        tooltip.hide();
      };
      mark.addEventListener("mouseenter", enter);
      mark.addEventListener("mouseleave", leave);
      mark.addEventListener("focus", enter);
      mark.addEventListener("blur", leave);
    });
  }

  function barRows(rows, options = {}) {
    if (!rows.length) {
      return html`<div class="chart"><p class="empty">${options.empty || "No data yet."}</p></div>`;
    }
    const max = Math.max(1, ...rows.map((row) => row.value));
    return html`<div class="chart hbar" role="list">
      ${rows.map((row) => html`<div class="hbar-row" role="listitem" tabindex="0" data-tip-title="${row.label}" data-tip-value="${row.tip || row.value}">
        <span class="hbar-label">${row.icon ? html`<span class="hbar-icon status-${row.cls}" aria-hidden="true">${row.icon}</span>` : ""}${row.label}</span>
        <span class="hbar-track"><span class="hbar-bar chart-bar ${row.cls ? `status-${row.cls}` : ""}" data-pct="${(row.value / max) * 100}"></span></span>
        <span class="hbar-value">${row.value}</span>
      </div>`)}
    </div>`;
  }

  function columnChart(columns) {
    const max = Math.max(1, ...columns.map((column) => column.value));
    const ticks = [max, Number.isInteger(max / 2) ? max / 2 : "", 0];
    return html`<div class="chart columns">
      <div class="columns-axis" aria-hidden="true">${ticks.map((tick) => html`<span>${tick}</span>`)}</div>
      <div class="columns-plot" role="list">
        ${columns.map((column) => html`<div class="column" role="listitem" tabindex="0" data-tip-title="${column.label}" data-tip-value="${column.tip}">
          <span class="column-track"><span class="column-bar chart-bar" data-pct="${(column.value / max) * 100}"></span></span>
          <span class="column-label">${column.short}</span>
        </div>`)}
      </div>
    </div>`;
  }

  function chartTable(headers, rows) {
    return html`<div class="table-wrap chart-table" hidden>
      <table class="table">
        <thead><tr>${headers.map((header, index) => html`<th class="${index > 0 ? "num" : ""}" scope="col">${header}</th>`)}</tr></thead>
        <tbody>${rows.map((row) => html`<tr>${row.map((cell, index) => html`<td class="${index > 0 ? "num" : ""}">${cell}</td>`)}</tr>`)}</tbody>
      </table>
    </div>`;
  }

  function chartCard(title, subtitle, chart, table, wide) {
    return html`<section class="card chart-card ${wide ? "chart-wide" : ""}">
      <div class="card-head">
        <div><h2>${title}</h2><p>${subtitle}</p></div>
        <button class="btn btn-ghost chart-toggle" type="button" aria-pressed="false">Show table</button>
      </div>
      <div class="card-body">${chart}${table}</div>
    </section>`;
  }

  function bindChartToggles(root) {
    root.querySelectorAll(".chart-toggle").forEach((button) => {
      button.addEventListener("click", () => {
        const card = button.closest(".chart-card");
        const table = card.querySelector(".chart-table");
        const chart = card.querySelector(".chart");
        const showTable = button.getAttribute("aria-pressed") !== "true";
        button.setAttribute("aria-pressed", String(showTable));
        button.textContent = showTable ? "Show chart" : "Show table";
        table.hidden = !showTable;
        chart.hidden = showTable;
      });
    });
  }

  function tile(label, value, note) {
    return html`<div class="card tile"><p class="tile-label">${label}</p><p class="tile-value">${value}</p><p class="tile-note">${note}</p></div>`;
  }

  function renderDashboard(view) {
    const engagements = state.engagements;
    const count = (status) => engagements.filter((item) => item.engagement.status === status).length;
    const completed = engagements.filter((item) => item.engagement.status === "COMPLETED");
    const durations = completed.map(engagementDurationSeconds).filter((value) => value !== null);
    const averageDuration = durations.length ? sum(durations, (value) => value) / durations.length : null;
    const openPorts = sum(engagements, (item) => item.network.open_ports.length);
    const toolRuns = sum(engagements, (item) => item.tool_runs.length);
    const artifacts = sum(engagements, (item) => item.validation.artifact_count);
    const references = sum(engagements, (item) => sum(item.exploit_references || [], (reference) => reference.relevant_match_count));
    const reports = engagements.filter((item) => reportUrl(item)).length;
    const metered = engagements.filter((item) => item.usage && item.usage.model_calls > 0);
    const inputTokens = sum(metered, (item) => item.usage.input_tokens);
    const outputTokens = sum(metered, (item) => item.usage.output_tokens);
    const totalTokens = sum(metered, (item) => item.usage.total_tokens);

    const latest = engagements.reduce((max, item) => Math.max(max, parseDate(item.engagement.created_at)?.getTime() || 0), 0);
    const endDay = new Date(latest || Date.now());
    endDay.setUTCHours(0, 0, 0, 0);
    const days = [];
    for (let offset = 13; offset >= 0; offset -= 1) {
      const day = new Date(endDay.getTime() - offset * 86400000);
      const key = day.toISOString().slice(0, 10);
      const value = engagements.filter((item) => String(item.engagement.created_at).slice(0, 10) === key).length;
      days.push({ key, value, label: dayFormatter.format(day), short: String(day.getUTCDate()), tip: `${value} engagement${value === 1 ? "" : "s"}` });
    }

    const statusRows = ["COMPLETED", "PARTIAL", "RUNNING", "STOPPED", "FAILED", "BLOCKED"].map((status) => ({
      label: STATUS_META[status].label,
      icon: STATUS_META[status].icon,
      cls: STATUS_META[status].cls,
      value: count(status),
      tip: `${count(status)} of ${engagements.length} engagements`,
    }));

    const serviceCounts = new Map();
    engagements.forEach((item) => {
      new Set(item.network.open_ports.map((port) => port.service || "unknown")).forEach((name) => serviceCounts.set(name, (serviceCounts.get(name) || 0) + 1));
    });
    const serviceRows = Array.from(serviceCounts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([name, value]) => ({ label: name, value, tip: `open on ${value} engagement${value === 1 ? "" : "s"}` }));

    const toolStats = new Map();
    engagements.forEach((item) => {
      item.tool_runs.forEach((run) => {
        const stat = toolStats.get(run.tool_name) || { runs: 0, success: 0, seconds: 0 };
        stat.runs += 1;
        stat.success += run.status === "SUCCESS" ? 1 : 0;
        stat.seconds += Number(run.duration_seconds) || 0;
        toolStats.set(run.tool_name, stat);
      });
    });
    const toolRows = Array.from(toolStats.entries())
      .sort((a, b) => b[1].runs - a[1].runs)
      .map(([name, stat]) => ({
        label: name,
        value: stat.runs,
        success: stat.success,
        average: stat.seconds / stat.runs,
        tip: `${stat.success}/${stat.runs} succeeded · avg ${formatDuration(stat.seconds / stat.runs)}`,
      }));

    const recent = engagements.slice(0, 8);

    setHtml(view, html`
      <div class="page-head">
        <div>
          <h1>Engagement statistics</h1>
          <p>Every engagement in the evidence store and every run started from this dashboard.</p>
        </div>
        <div class="page-actions">
          <a class="btn btn-primary" href="#/assessment">New assessment</a>
        </div>
      </div>

      <div class="tiles">
        ${tile("Engagements", engagements.length, `${count("COMPLETED")} completed · ${count("PARTIAL")} partial · ${count("RUNNING")} running`)}
        ${tile("Completed", count("COMPLETED"), `${reports} reports ready`)}
        ${tile("Failed, blocked or stopped", count("FAILED") + count("BLOCKED") + count("STOPPED"), `${count("FAILED")} failed · ${count("BLOCKED")} blocked · ${count("STOPPED")} stopped`)}
        ${tile("Average run time", formatDuration(averageDuration), "Completed engagements, start to report")}
        ${tile("Open TCP ports", openPorts, "Across all discovery scans")}
        ${tile("Tool runs", toolRuns, `${toolStats.size} distinct tools`)}
        ${tile("Verified artifacts", artifacts, "SHA-256 checked evidence files")}
        ${tile("Candidate references", references, "Offline matches, none validated")}
        ${tile("Input tokens", formatTokens(inputTokens), "Sent to the model")}
        ${tile("Output tokens", formatTokens(outputTokens), "Generated by the model")}
        ${tile("Total tokens", formatTokens(totalTokens), `${metered.length} engagement${metered.length === 1 ? "" : "s"} measured`)}
        ${tile("Tokens per engagement", metered.length ? formatTokens(Math.round(totalTokens / metered.length)) : "—", "Average total")}
      </div>

      <div class="chart-grid">
        ${chartCard("Engagements per day", `${days[0].label} to ${days[days.length - 1].label}`, columnChart(days), chartTable(["Day", "Engagements"], days.map((day) => [day.label, day.value])), true)}
        ${chartCard("Engagement status", "Current status of every engagement", barRows(statusRows), chartTable(["Status", "Engagements"], statusRows.map((row) => [row.label, row.value])))}
        ${chartCard("Most common services", "Number of engagements where each service was open", barRows(serviceRows, { empty: "No open services recorded yet." }), chartTable(["Service", "Engagements"], serviceRows.map((row) => [row.label, row.value])))}
        ${chartCard("Tool runs by tool", "Runs per tool across all engagements", barRows(toolRows, { empty: "No tool runs recorded yet." }), chartTable(["Tool", "Runs", "Succeeded", "Avg time"], toolRows.map((row) => [row.label, row.value, row.success, formatDuration(row.average)])), true)}
      </div>

      <section class="card">
        <div class="card-head"><div><h2>Recent engagements</h2><p>The eight most recent, newest first</p></div></div>
        <div class="card-body">
          ${recent.length ? html`<div class="table-wrap">
            <table class="table">
              <thead><tr>
                <th scope="col">Target</th>
                <th scope="col">Status</th>
                <th scope="col">Started</th>
                <th scope="col" class="num">Duration</th>
                <th scope="col" class="num">Open ports</th>
                <th scope="col" class="num">Tool runs</th>
                <th scope="col" class="num">Tokens</th>
                <th scope="col">Open</th>
              </tr></thead>
              <tbody>
                ${recent.map((item) => html`<tr>
                  <td><div class="cell-main mono">${item.engagement.target}</div><div class="cell-sub">${shortId(item.engagement.engagement_id)} · ${item.engagement.authorized_scope}</div></td>
                  <td>${statusBadge(item.engagement.status)}</td>
                  <td>${formatDateTime(item.engagement.created_at)}</td>
                  <td class="num">${formatDuration(engagementDurationSeconds(item))}</td>
                  <td class="num">${item.network.open_ports.length}</td>
                  <td class="num">${item.tool_runs.length}</td>
                  <td class="num">${item.usage && item.usage.model_calls ? html`<span title="Input ${formatTokens(item.usage.input_tokens)} · output ${formatTokens(item.usage.output_tokens)}">${formatTokens(item.usage.total_tokens)}</span>` : "—"}</td>
                  <td class="row-links">
                    <a class="text-link" href="#/live?id=${encodeURIComponent(item.engagement.engagement_id)}">Replay</a>
                    ${reportUrl(item) ? html`<a class="text-link" href="#/reports?id=${encodeURIComponent(item.engagement.engagement_id)}">Report</a>` : ""}
                  </td>
                </tr>`)}
              </tbody>
            </table>
          </div>` : html`<p class="empty">No engagements yet. Start one from <a class="text-link" href="#/assessment">Assessment</a>.</p>`}
        </div>
      </section>
    `);
    bindChartHover(view);
    bindChartToggles(view);
  }

  function stepperHtml(session) {
    return html`<ol class="stepper">
      ${STAGES.map((stage) => {
        let cls = "";
        let icon = "";
        if (session && session.failedStage === stage.id) {
          cls = "is-failed";
          icon = "✕";
        } else if (session && session.completedStages.has(stage.id)) {
          cls = "is-done";
          icon = "✓";
        } else if (session && session.stage === stage.id && session.status !== "done") {
          cls = "is-active";
        }
        const stateText = cls === "is-done" ? "done" : cls === "is-active" ? "in progress" : cls === "is-failed" ? "stopped" : "waiting";
        return html`<li class="step ${cls}"><span class="step-dot" aria-hidden="true">${icon}</span><span class="step-label">${stage.label}<span class="visually-hidden"> (${stateText})</span></span></li>`;
      })}
    </ol>`;
  }

  function renderAssessment(view) {
    setHtml(view, html`
      <div class="page-head">
        <div>
          <h1>Assessment</h1>
          <p>Start an authorized reconnaissance and enumeration engagement against one lab host. The step-by-step output streams to Live execution.</p>
        </div>
      </div>
      <div class="assessment-layout">
        <section class="card">
          <div class="card-head"><div><h2>Engagement request</h2><p>Target, scope and your authorization</p></div></div>
          <div class="card-body">
            <form class="assessment-form" novalidate>
              <div class="field">
                <label for="target-input">Target IP address</label>
                <input class="input" id="target-input" name="target" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" maxlength="15" placeholder="192.168.154.101" aria-describedby="target-hint target-error">
                <p class="field-hint" id="target-hint">One IPv4 address.</p>
                <p class="field-error" id="target-error" hidden></p>
              </div>
              <div class="field">
                <label for="scope-input">Authorized scope</label>
                <input class="input" id="scope-input" name="scope" type="text" autocomplete="off" spellcheck="false" maxlength="18" placeholder="192.168.154.101/32" aria-describedby="scope-hint scope-error">
                <p class="field-hint" id="scope-hint">CIDR notation, /${MIN_SCOPE_PREFIX} to /32. The target must sit inside it.</p>
                <p class="field-error" id="scope-error" hidden></p>
              </div>
              <label class="check" for="authorization-input">
                <input id="authorization-input" name="authorized" type="checkbox" aria-describedby="authorization-error">
                <span class="check-text"><strong>I am authorized to test this target</strong>I hold written permission to run reconnaissance and enumeration against the target within the scope above.</span>
              </label>
              <p class="field-error" id="authorization-error" hidden></p>
              <div class="notice notice-error" data-server-error hidden></div>
              <div class="form-actions">
                <button class="btn btn-primary" type="submit" data-start disabled>Start engagement</button>
              </div>
              <ul class="policy-list">
                <li>Recon and enumeration only. Exploitation is never scheduled.</li>
                <li>The server checks the target and scope again, then the workflow's Authorization Gate checks them before any tool runs.</li>
                <li>One engagement runs at a time.</li>
              </ul>
            </form>
          </div>
        </section>
        <section class="card">
          <div class="card-head"><div><h2>Workflow progress</h2><p>Stage-level progress only</p></div></div>
          <div class="card-body" data-progress></div>
        </section>
      </div>
    `);

    const form = view.querySelector("form");
    const targetInput = form.querySelector("#target-input");
    const scopeInput = form.querySelector("#scope-input");
    const authorizationInput = form.querySelector("#authorization-input");
    const startButton = form.querySelector("[data-start]");
    const serverError = form.querySelector("[data-server-error]");
    const progress = view.querySelector("[data-progress]");
    let submitting = false;

    const showError = (input, id, message) => {
      const element = view.querySelector(`#${id}`);
      element.textContent = message || "";
      element.hidden = !message;
      input.setAttribute("aria-invalid", message ? "true" : "false");
    };

    const syncButton = () => {
      startButton.disabled = submitting || !authorizationInput.checked || isLiveRunning();
      startButton.textContent = isLiveRunning() ? "Engagement running" : submitting ? "Starting…" : "Start engagement";
    };

    const validate = () => {
      const target = targetInput.value.trim();
      const scopeText = scopeInput.value.trim();
      const address = parseIpv4(target);
      const scope = parseScope(scopeText);
      let valid = true;
      if (address === null) {
        showError(targetInput, "target-error", "Enter a valid IPv4 address, for example 192.168.154.101.");
        valid = false;
      } else {
        showError(targetInput, "target-error", "");
      }
      if (!scope) {
        showError(scopeInput, "scope-error", "Enter the scope in CIDR notation, for example 192.168.154.101/32.");
        valid = false;
      } else if (scope.prefix < MIN_SCOPE_PREFIX) {
        showError(scopeInput, "scope-error", `Scopes wider than /${MIN_SCOPE_PREFIX} are not accepted.`);
        valid = false;
      } else if (address !== null && !scopeContains(scope, address)) {
        showError(scopeInput, "scope-error", "The target is outside this scope.");
        valid = false;
      } else {
        showError(scopeInput, "scope-error", "");
      }
      if (!authorizationInput.checked) {
        showError(authorizationInput, "authorization-error", "Confirm that you are authorized before starting.");
        valid = false;
      } else {
        showError(authorizationInput, "authorization-error", "");
      }
      return valid ? { target, scopeText: scope.text } : null;
    };

    authorizationInput.addEventListener("change", () => {
      syncButton();
      if (authorizationInput.checked) {
        showError(authorizationInput, "authorization-error", "");
      }
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      serverError.hidden = true;
      if (isLiveRunning() || submitting) {
        return;
      }
      const request = validate();
      if (!request) {
        const invalid = form.querySelector("[aria-invalid='true']");
        if (invalid) {
          invalid.focus();
        }
        return;
      }
      submitting = true;
      syncButton();
      try {
        const result = await api.startAssessment(request.target, request.scopeText);
        attachLiveRun({ run_id: result.run_id, target: request.target, authorized_scope: request.scopeText });
        authorizationInput.checked = false;
      } catch (error) {
        if (error instanceof AuthError) {
          showLogin();
          return;
        }
        serverError.textContent = error.message;
        serverError.hidden = false;
      } finally {
        submitting = false;
        syncButton();
        renderProgress();
      }
    });

    const renderProgress = () => {
      const session = state.session && state.session.mode === "live" ? state.session : null;
      if (!session) {
        setHtml(progress, html`<div class="progress-panel">
          <div class="progress-status"><p class="progress-title">No engagement running</p><span class="progress-percent">0%</span></div>
          <div class="progress-bar"><span class="progress-fill" data-pct="0"></span></div>
          ${stepperHtml(null)}
          <p class="field-hint">Fill in the request and confirm your authorization to start. Each stage lights up as the workflow reaches it.</p>
        </div>`);
        return;
      }
      const currentStage = STAGES.find((stage) => stage.id === session.stage);
      const percent = sessionPercent(session);
      let title = currentStage ? currentStage.label : "Starting";
      if (session.status === "done") {
        title = session.result === "COMPLETED" ? "Engagement complete" : session.result === "PARTIAL" ? "Engagement partially complete" : session.result === "BLOCKED" ? "Engagement blocked" : session.result === "STOPPED" ? "Engagement stopped" : "Engagement failed";
      }
      const engagementId = session.engagementId;
      setHtml(progress, html`<div class="progress-panel">
        <div class="progress-status">
          <p class="progress-title">${title}</p>
          <span class="progress-percent">${percent}%</span>
        </div>
        <p class="progress-meta">${session.target} · ${session.scope}${engagementId ? ` · engagement ${shortId(engagementId)}` : ""}</p>
        <div class="progress-bar" role="progressbar" aria-label="Engagement progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span class="progress-fill" data-pct="${percent}"></span></div>
        ${stepperHtml(session)}
        ${session.status === "done" && (session.result === "COMPLETED" || session.result === "PARTIAL")
          ? html`<div class="notice"><strong>${session.result === "PARTIAL" ? "Partial report ready." : "Report ready."}</strong> The PDF and findings for ${session.target} are available.<div class="notice-actions">
              ${engagementId ? html`<a class="btn btn-secondary btn-small" href="#/reports?id=${encodeURIComponent(engagementId)}">View report</a>
              <a class="btn btn-ghost btn-small" href="#/findings?id=${encodeURIComponent(engagementId)}">View findings</a>` : ""}
            </div></div>`
          : session.status === "done"
            ? html`<div class="notice notice-error"><strong>${session.result === "BLOCKED" ? "Blocked by the workflow." : session.result === "STOPPED" ? "Engagement stopped." : "Engagement failed."}</strong> ${session.message || "The run ended before the report step."}${session.result === "STOPPED" && engagementId ? html`<div class="notice-actions"><a class="btn btn-secondary btn-small" href="#/reports?id=${encodeURIComponent(engagementId)}">View partial report</a><a class="btn btn-ghost btn-small" href="#/findings?id=${encodeURIComponent(engagementId)}">View findings</a></div>` : ""}</div>`
            : html`<div class="notice-actions"><a class="btn btn-secondary btn-small" href="#/live">Open live execution</a></div>`}
      </div>`);
    };

    renderProgress();
    syncButton();
    let snapshot = "";
    const listener = (event) => {
      if (event.session.mode !== "live" || event.type === "line-add" || event.type === "line-update") {
        return;
      }
      const session = event.session;
      const next = `${session.id}|${session.stage}|${session.status}|${session.completedStages.size}|${session.engagementId}|${event.type}`;
      if (next !== snapshot) {
        snapshot = next;
        renderProgress();
        syncButton();
      }
    };
    state.sessionListeners.add(listener);
    return () => state.sessionListeners.delete(listener);
  }

  function loadTerminalSettings() {
    const stored = readStorage(STORAGE_KEYS.terminal);
    const settings = { ...DEFAULT_TERMINAL_SETTINGS };
    if (stored && typeof stored === "object") {
      ["background", "text", "frame", "user", "accent"].forEach((key) => {
        if (typeof stored[key] === "string" && /^#[0-9a-f]{6}$/i.test(stored[key])) {
          settings[key] = stored[key];
        }
      });
      if (TERMINAL_FONTS.some((font) => font.value === stored.font)) {
        settings.font = stored.font;
      }
      if (Number.isFinite(stored.size)) {
        settings.size = clamp(Math.round(stored.size), 11, 22);
      }
      if (Number.isFinite(stored.lineHeight)) {
        settings.lineHeight = clamp(stored.lineHeight, 1.2, 2);
      }
      if (Number.isFinite(stored.opacity)) {
        settings.opacity = clamp(Math.round(stored.opacity), 50, 100);
      }
      if (["block", "underline", "bar"].includes(stored.cursor)) {
        settings.cursor = stored.cursor;
      }
      if (typeof stored.showReasoning === "boolean") {
        settings.showReasoning = stored.showReasoning;
      }
      if (typeof stored.preset === "string") {
        settings.preset = stored.preset;
      }
    }
    return settings;
  }

  function applyTerminalSettings(terminal) {
    const settings = state.terminalSettings;
    terminal.style.setProperty("--term-bg", settings.background);
    terminal.style.setProperty("--term-fg", settings.text);
    terminal.style.setProperty("--term-frame", settings.frame);
    terminal.style.setProperty("--term-user", settings.user);
    terminal.style.setProperty("--term-accent", settings.accent);
    terminal.style.setProperty("--term-dim", `color-mix(in srgb, ${settings.text} 55%, transparent)`);
    terminal.style.setProperty("--term-font", settings.font);
    terminal.style.setProperty("--term-size", `${settings.size}px`);
    terminal.style.setProperty("--term-line", String(settings.lineHeight));
    terminal.style.setProperty("--term-opacity", String(settings.opacity / 100));
    terminal.dataset.cursor = settings.cursor;
    terminal.classList.toggle("hide-reasoning", !settings.showReasoning);
  }

  let modalState = null;

  function closeModal() {
    if (!modalState) {
      return;
    }
    modalState.element.remove();
    document.removeEventListener("keydown", modalState.onKey);
    if (modalState.returnFocus && document.body.contains(modalState.returnFocus)) {
      modalState.returnFocus.focus();
    }
    modalState = null;
  }

  function openModal(title, body, trigger) {
    closeModal();
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    setHtml(overlay, html`<div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-head">
        <h2 id="modal-title" tabindex="-1">${title}</h2>
        <button class="icon-btn" type="button" data-modal-close aria-label="Close">×</button>
      </div>
      <div class="modal-body" data-modal-body>${body}</div>
    </div>`);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-modal-close]")) {
        closeModal();
      }
    });
    const onKey = (event) => {
      if (event.key === "Escape") {
        closeModal();
      }
    };
    document.addEventListener("keydown", onKey);
    document.body.appendChild(overlay);
    modalState = { element: overlay, onKey, returnFocus: trigger };
    overlay.querySelector("#modal-title").focus();
    return overlay.querySelector("[data-modal-body]");
  }

  async function showRawArtifact(artifactId, label, trigger) {
    if (!UUID_PATTERN.test(String(artifactId))) {
      return;
    }
    const body = openModal(`Raw file · ${label}`, html`<p class="field-hint">Loading…</p>`, trigger);
    try {
      const text = await api.rawArtifact(artifactId);
      setHtml(body, html`<p class="field-hint mono">artifact ${artifactId}</p><pre class="code-block raw-block">${text}</pre>`);
    } catch (error) {
      if (error instanceof AuthError) {
        closeModal();
        showLogin();
        return;
      }
      setHtml(body, html`<p class="field-error">${error.message}</p>`);
    }
  }

  function renderLive(view, params) {
    const requestedId = params.get("id");
    const engagements = state.engagements;
    let selectedId = requestedId || (state.session ? state.session.engagementId : engagements[0]?.engagement.engagement_id) || "";

    setHtml(view, html`
      <div class="page-head">
        <div>
          <h1>Live execution</h1>
          <p>The terminal view of each engagement: the command each tool runs, the raw output it returns, and what the scheduler allows next.</p>
        </div>
        <div class="page-actions">
          <button class="btn btn-secondary" type="button" data-appearance aria-haspopup="dialog">Terminal appearance</button>
        </div>
      </div>

      <div class="live-toolbar">
        <div class="field">
          <label for="session-select">Engagement</label>
          <select class="select" id="session-select"></select>
        </div>
        <button class="btn btn-primary" type="button" data-replay>Replay</button>
        <button class="btn btn-secondary" type="button" data-pause>Pause</button>
        <div class="field field-speed" data-speed-field>
          <span class="field-label" id="speed-label">Speed</span>
          <div class="segmented" role="group" aria-labelledby="speed-label">
            ${[1, 2, 4, 8].map((speed) => html`<button type="button" data-speed="${speed}" aria-pressed="false">${speed}×</button>`)}
          </div>
        </div>
        <button class="btn btn-ghost" type="button" data-stop>Stop replay</button>
        <button class="btn btn-danger" type="button" data-stop-live hidden>Stop engagement</button>
      </div>
      <p class="field-hint live-hint" data-live-hint hidden></p>

      <div class="live-stage">
        <div class="term" data-terminal>
          <div class="term-titlebar">
            <span class="term-title">${OPERATOR.user}@${OPERATOR.host}: ${OPERATOR.workdir}</span>
            <span class="term-tabs" aria-hidden="true">File  Actions  Edit  View  Help</span>
            <span class="term-window-buttons" aria-hidden="true"><span></span><span></span><span></span></span>
          </div>
          <div class="term-body" data-term-body role="log" aria-live="off" aria-label="Terminal output" tabindex="0"></div>
          <div class="term-status" data-term-status></div>
        </div>
      </div>
    `);

    const terminal = view.querySelector("[data-terminal]");
    const body = view.querySelector("[data-term-body]");
    const status = view.querySelector("[data-term-status]");
    const select = view.querySelector("#session-select");
    const replayButton = view.querySelector("[data-replay]");
    const pauseButton = view.querySelector("[data-pause]");
    const stopButton = view.querySelector("[data-stop]");
    const stopLiveButton = view.querySelector("[data-stop-live]");
    const speedField = view.querySelector("[data-speed-field]");
    const hint = view.querySelector("[data-live-hint]");
    const speedButtons = view.querySelectorAll("[data-speed]");
    const lineElements = new Map();
    const cursor = document.createElement("span");
    cursor.className = "t-cursor";
    cursor.setAttribute("aria-hidden", "true");
    let stickToBottom = true;

    applyTerminalSettings(terminal);

    const renderOptions = () => {
      const live = state.session && state.session.mode === "live" ? state.session : null;
      const options = [];
      if (live && (!live.engagementId || !findEngagement(live.engagementId))) {
        options.push({ value: `run:${live.runId}`, label: `Live · ${live.target} · ${live.status === "done" ? (live.result || "done").toLowerCase() : "running"}` });
      }
      state.engagements.forEach((item) => {
        const record = item.engagement;
        const isLive = live && live.status !== "done" && live.engagementId === record.engagement_id;
        options.push({
          value: record.engagement_id,
          label: `${isLive ? "Live · " : ""}${record.target} · ${STATUS_META[record.status]?.label || record.status} · ${dateFormatter.format(parseDate(record.created_at) || new Date())}`,
        });
      });
      if (!options.length) {
        options.push({ value: "", label: "No engagements yet" });
      }
      if (!options.some((option) => option.value === selectedId)) {
        selectedId = live && live.status !== "done" ? (live.engagementId && findEngagement(live.engagementId) ? live.engagementId : `run:${live.runId}`) : options[0].value;
      }
      setHtml(select, html`${options.map((option) => html`<option value="${option.value}" ${option.value === selectedId ? raw("selected") : ""}>${option.label}</option>`)}`);
    };

    const buildLineElement = (line) => {
      const element = document.createElement("div");
      element.className = line.reasoning ? "term-line is-reasoning" : "term-line";
      line.parts.forEach(([cls, text, data]) => {
        if (cls === "t-action" && data) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "t-action";
          button.textContent = text;
          button.dataset.artifact = data.artifactId;
          button.dataset.label = `${data.tool || "tool"} · ${data.format || "file"}`;
          element.appendChild(button);
          return;
        }
        const span = document.createElement("span");
        if (cls) {
          span.className = cls;
        }
        span.textContent = text;
        element.appendChild(span);
      });
      return element;
    };

    const placeCursor = () => {
      const last = body.lastElementChild;
      if (last) {
        last.appendChild(cursor);
      } else {
        body.appendChild(cursor);
      }
    };

    const scrollToEnd = () => {
      if (stickToBottom) {
        body.scrollTop = body.scrollHeight;
      }
    };

    const renderWelcome = () => {
      body.textContent = "";
      lineElements.clear();
      const welcome = [
        textLine("REDMIND operator terminal", "t-dim"),
        textLine("Start an engagement from Assessment to watch it live, or pick a finished one and press Replay.", "t-dim"),
        textLine(""),
        promptParts(),
        [segment("t-frame", "└─"), segment("t-dollar", "$ ")],
      ];
      welcome.forEach((parts) => body.appendChild(buildLineElement({ parts, reasoning: false })));
      placeCursor();
    };

    const renderAll = (session) => {
      body.textContent = "";
      lineElements.clear();
      const fragment = document.createDocumentFragment();
      session.lines.forEach((line) => {
        const element = buildLineElement(line);
        lineElements.set(line.id, element);
        fragment.appendChild(element);
      });
      body.appendChild(fragment);
      placeCursor();
      stickToBottom = true;
      scrollToEnd();
    };

    const renderStatus = () => {
      const session = state.session;
      if (!session) {
        setHtml(status, html`<span>Status <b>idle</b></span>`);
        return;
      }
      let stateText = session.paused ? "paused" : session.currentTool ? `running ${session.currentTool}` : "running";
      if (session.status === "done") {
        stateText = (session.result || "done").toLowerCase();
      }
      setHtml(status, html`
        <span>Mode <b>${session.mode === "live" ? "live run" : "replay"}</b></span>
        <span>Engagement <b>${session.engagementId ? shortId(session.engagementId) : "pending"}</b></span>
        <span>Target <b>${session.target}</b></span>
        <span>Tools <b>${session.toolsDone}</b></span>
        <span>Elapsed <b>${formatDuration(sessionElapsedSeconds(session))}</b></span>
        ${session.usage ? html`<span>Tokens <b>${formatTokens(session.usage.total_tokens)}</b></span>` : ""}
        <span>Status <b>${stateText}</b></span>
      `);
    };

    const syncControls = () => {
      renderOptions();
      const session = state.session;
      const live = isLiveRunning();
      const replaying = Boolean(session && session.mode === "replay" && session.status !== "done");
      const selectedIsRun = select.value.startsWith("run:") || !select.value;
      replayButton.disabled = live || selectedIsRun;
      replayButton.textContent = replaying && session.engagementId === select.value ? "Restart" : "Replay";
      pauseButton.hidden = live;
      speedField.hidden = live;
      stopButton.hidden = live;
      pauseButton.disabled = !replaying;
      pauseButton.textContent = replaying && session.paused ? "Resume" : "Pause";
      stopButton.disabled = !replaying;
      stopLiveButton.hidden = !(live && session.stoppable);
      stopLiveButton.disabled = Boolean(live && session.stopping);
      stopLiveButton.textContent = live && session.stopping ? "Stopping…" : "Stop engagement";
      speedButtons.forEach((button) => {
        const speed = Number(button.dataset.speed);
        button.setAttribute("aria-pressed", String(session ? session.speed === speed : speed === 1));
      });
      if (live) {
        hint.hidden = false;
        hint.textContent = session.stoppable
          ? `Live run on ${session.target}. Replay, pause and speed are available when it finishes.`
          : `Live run on ${session.target}, started from the terminal. Stop it there with Ctrl+C.`;
      } else {
        hint.hidden = true;
      }
      renderStatus();
    };

    if (state.session) {
      renderAll(state.session);
    } else {
      renderWelcome();
    }
    syncControls();

    body.addEventListener("scroll", () => {
      stickToBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    });

    body.addEventListener("click", (event) => {
      const button = event.target.closest(".t-action");
      if (button) {
        showRawArtifact(button.dataset.artifact, button.dataset.label, button);
      }
    });

    const beginReplay = async (engagementId) => {
      const engagement = findEngagement(engagementId);
      if (!engagement) {
        return;
      }
      replayButton.disabled = true;
      try {
        await startReplay(engagement);
      } catch (error) {
        handleBackgroundError(error);
        hint.hidden = false;
        hint.textContent = error.message;
      } finally {
        syncControls();
      }
    };

    replayButton.addEventListener("click", () => beginReplay(select.value));
    pauseButton.addEventListener("click", togglePause);
    stopButton.addEventListener("click", () => {
      cancelSession();
      syncControls();
    });
    stopLiveButton.addEventListener("click", () => {
      const session = state.session;
      if (!isLiveRunning() || !session.stoppable || session.stopping) {
        return;
      }
      const body = openModal("Stop this engagement?", html`<p class="detail-text">The running tool is interrupted, the engagement is marked <strong>Stopped</strong> and a partial report is generated from the evidence collected so far. A stopped engagement cannot be resumed; start a new one instead.</p>
        <div class="notice-actions"><button class="btn btn-ghost" type="button" data-modal-close>Keep running</button><button class="btn btn-danger" type="button" data-confirm-stop>Stop engagement</button></div>`, stopLiveButton);
      body.querySelector("[data-confirm-stop]").addEventListener("click", async () => {
        closeModal();
        session.stopping = true;
        syncControls();
        try {
          await api.stopRun(session.runId);
        } catch (error) {
          session.stopping = false;
          handleBackgroundError(error);
          hint.hidden = false;
          hint.textContent = error.message;
          syncControls();
        }
      });
    });
    speedButtons.forEach((button) => {
      button.addEventListener("click", () => {
        if (state.session && state.session.mode === "replay") {
          state.session.speed = Number(button.dataset.speed);
        }
        syncControls();
      });
    });
    select.addEventListener("change", () => {
      selectedId = select.value;
      syncControls();
    });
    view.querySelector("[data-appearance]").addEventListener("click", (event) => openAppearanceDrawer(terminal, event.currentTarget));

    const listener = (event) => {
      if (event.type === "reset") {
        body.textContent = "";
        lineElements.clear();
        selectedId = event.session.engagementId || `run:${event.session.runId}`;
        stickToBottom = true;
        syncControls();
        return;
      }
      if (event.session !== state.session) {
        return;
      }
      if (event.type === "line-add") {
        const element = buildLineElement(event.line);
        lineElements.set(event.line.id, element);
        body.appendChild(element);
        while (body.childElementCount > MAX_TERMINAL_LINES) {
          body.removeChild(body.firstElementChild);
        }
        placeCursor();
        scrollToEnd();
        return;
      }
      if (event.type === "line-update") {
        const element = lineElements.get(event.line.id);
        if (element) {
          const replacement = buildLineElement(event.line);
          element.replaceWith(replacement);
          lineElements.set(event.line.id, replacement);
          placeCursor();
          scrollToEnd();
        }
        return;
      }
      syncControls();
    };
    state.sessionListeners.add(listener);
    const clock = window.setInterval(renderStatus, 1000);

    const alreadyShowing = state.session && state.session.engagementId === requestedId;
    if (requestedId && findEngagement(requestedId) && !isLiveRunning() && !alreadyShowing) {
      beginReplay(requestedId);
    }

    return () => {
      state.sessionListeners.delete(listener);
      window.clearInterval(clock);
      closeAppearanceDrawer();
    };
  }

  let drawerState = null;

  function closeAppearanceDrawer() {
    if (!drawerState) {
      return;
    }
    drawerState.element.remove();
    document.removeEventListener("keydown", drawerState.onKey);
    if (drawerState.returnFocus && document.body.contains(drawerState.returnFocus)) {
      drawerState.returnFocus.focus();
    }
    drawerState = null;
  }

  function openAppearanceDrawer(terminal, trigger) {
    closeAppearanceDrawer();
    const settings = state.terminalSettings;
    const drawer = document.createElement("div");
    drawer.className = "drawer";
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-modal", "false");
    drawer.setAttribute("aria-labelledby", "appearance-title");
    const colorField = (key, label) => html`<label class="color-field"><input type="color" data-color="${key}" value="${settings[key]}"><span>${label}</span></label>`;
    setHtml(drawer, html`
      <div class="drawer-head">
        <h2 id="appearance-title" tabindex="-1">Terminal appearance</h2>
        <button class="icon-btn" type="button" data-close aria-label="Close terminal appearance">×</button>
      </div>
      <div class="drawer-body">
        <div class="field">
          <span class="field-label">Themes</span>
          <div class="presets">
            ${TERMINAL_PRESETS.map((preset) => html`<button class="preset" type="button" data-preset="${preset.id}" aria-pressed="${String(settings.preset === preset.id)}">
              <span class="preset-swatch" aria-hidden="true"><i data-swatch="${preset.background}"></i><i data-swatch="${preset.text}"></i><i data-swatch="${preset.frame}"></i><i data-swatch="${preset.accent}"></i></span>
              <span class="preset-name">${preset.name}</span>
            </button>`)}
          </div>
        </div>
        <div class="field">
          <span class="field-label">Colours</span>
          <div class="color-row">
            ${colorField("background", "Background")}
            ${colorField("text", "Text")}
            ${colorField("frame", "Prompt frame")}
            ${colorField("user", "User and host")}
            ${colorField("accent", "REDMIND lines")}
          </div>
        </div>
        <div class="field">
          <label for="font-select">Font</label>
          <select class="select" id="font-select" data-font>
            ${TERMINAL_FONTS.map((font) => html`<option value="${font.value}" ${font.value === settings.font ? raw("selected") : ""}>${font.label}</option>`)}
          </select>
        </div>
        <div class="field">
          <div class="range-row"><label for="size-range">Font size</label><span class="range-value" data-size-value>${settings.size}px</span></div>
          <input class="range" id="size-range" type="range" min="11" max="22" step="1" value="${settings.size}" data-size>
        </div>
        <div class="field">
          <div class="range-row"><label for="line-range">Line spacing</label><span class="range-value" data-line-value>${settings.lineHeight.toFixed(2)}</span></div>
          <input class="range" id="line-range" type="range" min="1.2" max="2" step="0.05" value="${settings.lineHeight}" data-line>
        </div>
        <div class="field">
          <div class="range-row"><label for="opacity-range">Background opacity</label><span class="range-value" data-opacity-value>${settings.opacity}%</span></div>
          <input class="range" id="opacity-range" type="range" min="50" max="100" step="1" value="${settings.opacity}" data-opacity>
        </div>
        <div class="field">
          <label for="cursor-select">Cursor</label>
          <select class="select" id="cursor-select" data-cursor>
            ${["block", "underline", "bar"].map((value) => html`<option value="${value}" ${value === settings.cursor ? raw("selected") : ""}>${value[0].toUpperCase() + value.slice(1)}</option>`)}
          </select>
        </div>
        <label class="switch" for="reasoning-input"><span>Show A1 response lines</span><input id="reasoning-input" type="checkbox" data-reasoning ${settings.showReasoning ? raw("checked") : ""}></label>
      </div>
      <div class="drawer-foot">
        <button class="btn btn-ghost" type="button" data-reset>Reset to Kali</button>
        <button class="btn btn-primary" type="button" data-done>Done</button>
      </div>
    `);
    drawer.querySelectorAll("[data-swatch]").forEach((swatch) => {
      swatch.style.background = swatch.dataset.swatch;
    });
    document.body.appendChild(drawer);

    const save = () => {
      writeStorage(STORAGE_KEYS.terminal, state.terminalSettings);
      applyTerminalSettings(terminal);
    };

    const syncPresetButtons = () => {
      drawer.querySelectorAll("[data-preset]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.preset === state.terminalSettings.preset));
      });
      drawer.querySelectorAll("[data-color]").forEach((input) => {
        input.value = state.terminalSettings[input.dataset.color];
      });
    };

    drawer.querySelectorAll("[data-preset]").forEach((button) => {
      button.addEventListener("click", () => {
        const preset = TERMINAL_PRESETS.find((item) => item.id === button.dataset.preset);
        Object.assign(state.terminalSettings, {
          preset: preset.id,
          background: preset.background,
          text: preset.text,
          frame: preset.frame,
          user: preset.user,
          accent: preset.accent,
        });
        syncPresetButtons();
        save();
      });
    });

    drawer.querySelectorAll("[data-color]").forEach((input) => {
      input.addEventListener("input", () => {
        if (/^#[0-9a-f]{6}$/i.test(input.value)) {
          state.terminalSettings[input.dataset.color] = input.value;
          state.terminalSettings.preset = "custom";
          syncPresetButtons();
          save();
        }
      });
    });

    drawer.querySelector("[data-font]").addEventListener("change", (event) => {
      if (TERMINAL_FONTS.some((font) => font.value === event.target.value)) {
        state.terminalSettings.font = event.target.value;
        save();
      }
    });

    drawer.querySelector("[data-size]").addEventListener("input", (event) => {
      state.terminalSettings.size = clamp(Number(event.target.value), 11, 22);
      drawer.querySelector("[data-size-value]").textContent = `${state.terminalSettings.size}px`;
      save();
    });

    drawer.querySelector("[data-line]").addEventListener("input", (event) => {
      state.terminalSettings.lineHeight = clamp(Number(event.target.value), 1.2, 2);
      drawer.querySelector("[data-line-value]").textContent = state.terminalSettings.lineHeight.toFixed(2);
      save();
    });

    drawer.querySelector("[data-opacity]").addEventListener("input", (event) => {
      state.terminalSettings.opacity = clamp(Number(event.target.value), 50, 100);
      drawer.querySelector("[data-opacity-value]").textContent = `${state.terminalSettings.opacity}%`;
      save();
    });

    drawer.querySelector("[data-cursor]").addEventListener("change", (event) => {
      if (["block", "underline", "bar"].includes(event.target.value)) {
        state.terminalSettings.cursor = event.target.value;
        save();
      }
    });

    drawer.querySelector("[data-reasoning]").addEventListener("change", (event) => {
      state.terminalSettings.showReasoning = event.target.checked;
      save();
    });

    drawer.querySelector("[data-reset]").addEventListener("click", () => {
      state.terminalSettings = { ...DEFAULT_TERMINAL_SETTINGS };
      save();
      openAppearanceDrawer(terminal, trigger);
    });

    drawer.querySelector("[data-close]").addEventListener("click", closeAppearanceDrawer);
    drawer.querySelector("[data-done]").addEventListener("click", closeAppearanceDrawer);

    const onKey = (event) => {
      if (event.key === "Escape") {
        closeAppearanceDrawer();
      }
    };
    document.addEventListener("keydown", onKey);
    drawerState = { element: drawer, onKey, returnFocus: trigger };
    drawer.querySelector("#appearance-title").focus();
  }

  function highlight(text, query) {
    const value = String(text ?? "");
    if (!query) {
      return html`${value}`;
    }
    const lower = value.toLowerCase();
    const needle = query.toLowerCase();
    const parts = [];
    let index = 0;
    while (index < value.length) {
      const found = lower.indexOf(needle, index);
      if (found === -1) {
        parts.push(html`${value.slice(index)}`);
        break;
      }
      parts.push(html`${value.slice(index, found)}<mark>${value.slice(found, found + needle.length)}</mark>`);
      index = found + needle.length;
    }
    return html`${parts}`;
  }

  function csvCell(value) {
    let text = String(value ?? "");
    if (/^[=+\-@\t\r]/.test(text)) {
      text = `'${text}`;
    }
    return `"${text.replace(/"/g, "\"\"")}"`;
  }

  function downloadCsv(findings) {
    const header = ["engagement_id", "target", "category", "signal", "title", "detail", "port", "service", "tool", "tool_run_id"];
    const rows = findings.map((finding) => [
      finding.engagementId,
      finding.target,
      finding.category,
      SIGNAL_META[finding.signal]?.label || finding.signal,
      finding.title,
      finding.detail,
      finding.port ?? "",
      finding.service ?? "",
      finding.tool ?? "",
      finding.toolRunId ?? "",
    ]);
    const content = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
    const blob = new Blob([`﻿${content}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `redmind-findings-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderFindings(view, params) {
    const engagements = state.engagements.filter((item) => item.tool_runs.length > 0 || (item.validation.warnings || []).length > 0);
    const allFindings = engagements.flatMap(deriveFindings);
    const requested = params.get("id");
    const filters = {
      engagement: requested && engagements.some((item) => item.engagement.engagement_id === requested)
        ? requested
        : engagements.length > 1 ? engagements[0].engagement.engagement_id : "all",
      query: (params.get("q") || "").slice(0, 80),
      categories: new Set(),
      signals: new Set(),
      services: new Set(),
      tools: new Set(),
    };
    const stored = readStorage(STORAGE_KEYS.findingsLayout) || {};
    let groupBy = ["category", "host", "none"].includes(stored.groupBy) ? stored.groupBy : "category";
    let sortBy = ["category", "port", "title", "signal"].includes(stored.sortBy) ? stored.sortBy : "port";
    let selectedId = null;
    const collapsed = new Set();
    const expanded = new Set();
    const GROUP_PAGE = 8;

    setHtml(view, html`<div data-findings-page>
      <div class="page-head">
        <div>
          <h1>Findings</h1>
          <p>Observations recorded from verified tool evidence. Exploit references are offline matches only; none of them is a confirmed vulnerability.</p>
        </div>
        <div class="page-actions">
          <button class="btn btn-secondary" type="button" data-export>Export CSV</button>
        </div>
      </div>
      <div class="finding-summary" data-summary></div>
      <div class="finding-toolbar">
        <div class="search-field">
          <label class="visually-hidden" for="finding-search">Search findings</label>
          <input class="input search-input" id="finding-search" type="search" maxlength="80" placeholder="Search title, port, path, script, CVE, output…" autocomplete="off" value="${filters.query}">
          <kbd class="search-key" aria-hidden="true">/</kbd>
        </div>
        <div class="field compact-field">
          <label for="finding-engagement">Engagement</label>
          <select class="select" id="finding-engagement">
            <option value="all">All engagements</option>
            ${engagements.map((item) => html`<option value="${item.engagement.engagement_id}" ${item.engagement.engagement_id === filters.engagement ? raw("selected") : ""}>${item.engagement.target} · ${shortId(item.engagement.engagement_id)}</option>`)}
          </select>
        </div>
        <div class="field compact-field">
          <label for="finding-group">Group by</label>
          <select class="select" id="finding-group">
            <option value="category" ${groupBy === "category" ? raw("selected") : ""}>Category</option>
            <option value="host" ${groupBy === "host" ? raw("selected") : ""}>Host and port</option>
            <option value="none" ${groupBy === "none" ? raw("selected") : ""}>No grouping</option>
          </select>
        </div>
        <div class="field compact-field">
          <label for="finding-sort">Sort by</label>
          <select class="select" id="finding-sort">
            <option value="port" ${sortBy === "port" ? raw("selected") : ""}>Port</option>
            <option value="title" ${sortBy === "title" ? raw("selected") : ""}>Title</option>
            <option value="signal" ${sortBy === "signal" ? raw("selected") : ""}>Signal</option>
            <option value="category" ${sortBy === "category" ? raw("selected") : ""}>Category</option>
          </select>
        </div>
        <button class="btn btn-ghost filters-toggle" type="button" data-facets-toggle aria-expanded="false" aria-controls="finding-facets">Filters</button>
      </div>
      <div class="active-filters" data-active></div>
      <div class="findings-layout">
        <aside class="card facets" id="finding-facets" aria-label="Filters" data-facets></aside>
        <section class="card findings-results" aria-label="Findings list">
          <div class="results-head"><h2 data-count>Findings</h2><span class="field-hint">↑ ↓ to move · Enter to open</span></div>
          <div class="results-body" data-list></div>
        </section>
        <aside class="card detail-panel finding-detail" aria-live="polite" data-detail></aside>
      </div>
    </div>`);

    const page = view.querySelector("[data-findings-page]");

    const summary = view.querySelector("[data-summary]");
    const searchInput = view.querySelector("#finding-search");
    const engagementSelect = view.querySelector("#finding-engagement");
    const groupSelect = view.querySelector("#finding-group");
    const sortSelect = view.querySelector("#finding-sort");
    const facetsPanel = view.querySelector("[data-facets]");
    const facetsToggle = view.querySelector("[data-facets-toggle]");
    const activeRow = view.querySelector("[data-active]");
    const list = view.querySelector("[data-list]");
    const detail = view.querySelector("[data-detail]");
    const countHeading = view.querySelector("[data-count]");

    const serviceKey = (finding) => (finding.port ? `${finding.port}/${finding.service || "tcp"}` : finding.service || "host");
    const searchable = (finding) => `${finding.title} ${finding.detail} ${finding.target} ${finding.category} ${finding.port ?? ""} ${finding.service ?? ""} ${finding.tool ?? ""} ${finding.codes ?? ""} ${finding.excerpt ?? ""}`.toLowerCase();
    const searchIndex = new Map(allFindings.map((finding) => [finding.id, searchable(finding)]));

    const passes = (finding, except) => {
      if (filters.engagement !== "all" && finding.engagementId !== filters.engagement) {
        return false;
      }
      if (filters.query) {
        const terms = filters.query.toLowerCase().split(/\s+/).filter(Boolean);
        const text = searchIndex.get(finding.id);
        if (!terms.every((term) => text.includes(term))) {
          return false;
        }
      }
      if (except !== "categories" && filters.categories.size && !filters.categories.has(finding.category)) {
        return false;
      }
      if (except !== "signals" && filters.signals.size && !filters.signals.has(finding.signal)) {
        return false;
      }
      if (except !== "services" && filters.services.size && !filters.services.has(serviceKey(finding))) {
        return false;
      }
      if (except !== "tools" && filters.tools.size && !filters.tools.has(finding.tool || "none")) {
        return false;
      }
      return true;
    };

    const signalOrder = { candidate: 0, observed: 1, gap: 2 };
    const sorter = (a, b) => {
      if (sortBy === "title") {
        return a.title.localeCompare(b.title);
      }
      if (sortBy === "signal") {
        return signalOrder[a.signal] - signalOrder[b.signal] || (a.port ?? 1e6) - (b.port ?? 1e6);
      }
      if (sortBy === "category") {
        return FINDING_CATEGORIES.indexOf(a.category) - FINDING_CATEGORIES.indexOf(b.category) || (a.port ?? 1e6) - (b.port ?? 1e6);
      }
      return (a.port ?? 1e6) - (b.port ?? 1e6) || a.title.localeCompare(b.title);
    };

    const facetCounts = (key, pick) => {
      const counts = new Map();
      allFindings.filter((finding) => passes(finding, key)).forEach((finding) => {
        const value = pick(finding);
        counts.set(value, (counts.get(value) || 0) + 1);
      });
      return counts;
    };

    const facetGroup = (title, key, entries) => html`<fieldset class="facet">
      <legend>${title}</legend>
      ${entries.length ? entries.map(([value, label, count]) => html`<label class="facet-option">
        <input type="checkbox" data-facet="${key}" value="${value}" ${filters[key].has(value) ? raw("checked") : ""}>
        <span class="facet-label">${label}</span>
        <span class="facet-count">${count}</span>
      </label>`) : html`<p class="field-hint">None</p>`}
    </fieldset>`;

    const renderFacets = () => {
      const categoryCounts = facetCounts("categories", (finding) => finding.category);
      const signalCounts = facetCounts("signals", (finding) => finding.signal);
      const serviceCounts = facetCounts("services", serviceKey);
      const toolCounts = facetCounts("tools", (finding) => finding.tool || "none");
      const services = Array.from(serviceCounts.entries()).sort((a, b) => {
        const portA = Number.parseInt(a[0], 10);
        const portB = Number.parseInt(b[0], 10);
        return (Number.isNaN(portA) ? 1e6 : portA) - (Number.isNaN(portB) ? 1e6 : portB);
      });
      setHtml(facetsPanel, html`
        <div class="facets-head"><h2>Filters</h2><button class="btn btn-ghost btn-small" type="button" data-clear-all>Clear all</button></div>
        ${facetGroup("Category", "categories", FINDING_CATEGORIES.map((category) => [category, category, categoryCounts.get(category) || 0]))}
        ${facetGroup("Signal", "signals", Object.entries(SIGNAL_META).map(([key, meta]) => [key, meta.label, signalCounts.get(key) || 0]))}
        ${facetGroup("Port and service", "services", services.map(([value, count]) => [value, value, count]))}
        ${facetGroup("Tool", "tools", Array.from(toolCounts.entries()).sort((a, b) => b[1] - a[1]).map(([value, count]) => [value, value === "none" ? "No tool (validation)" : value, count]))}
      `);
    };

    const renderSummary = (visible) => {
      const base = allFindings.filter((finding) => passes(finding, "signals"));
      const countSignal = (signal) => base.filter((finding) => finding.signal === signal).length;
      const hosts = new Set(visible.map((finding) => finding.target)).size;
      setHtml(summary, html`
        <div class="summary-item"><span class="summary-value">${visible.length}</span><span class="summary-label">shown of ${allFindings.length}</span></div>
        <button class="summary-item summary-button" type="button" data-signal-shortcut="observed" aria-pressed="${String(filters.signals.has("observed"))}"><span class="summary-value"><span class="signal signal-observed" aria-hidden="true"></span>${countSignal("observed")}</span><span class="summary-label">Observed</span></button>
        <button class="summary-item summary-button" type="button" data-signal-shortcut="candidate" aria-pressed="${String(filters.signals.has("candidate"))}"><span class="summary-value"><span class="signal signal-candidate" aria-hidden="true"></span>${countSignal("candidate")}</span><span class="summary-label">Unverified candidates</span></button>
        <button class="summary-item summary-button" type="button" data-signal-shortcut="gap" aria-pressed="${String(filters.signals.has("gap"))}"><span class="summary-value"><span class="signal signal-gap" aria-hidden="true"></span>${countSignal("gap")}</span><span class="summary-label">Coverage gaps</span></button>
        <div class="summary-item"><span class="summary-value">${hosts}</span><span class="summary-label">host${hosts === 1 ? "" : "s"}</span></div>
      `);
    };

    const renderActive = () => {
      const chips = [];
      if (filters.query) {
        chips.push({ key: "query", value: "", label: `Search: “${filters.query}”` });
      }
      if (filters.engagement !== "all") {
        const engagement = findEngagement(filters.engagement);
        chips.push({ key: "engagement", value: "", label: `Engagement: ${engagement ? engagement.engagement.target : shortId(filters.engagement)}` });
      }
      [["categories", (value) => value], ["signals", (value) => SIGNAL_META[value]?.label || value], ["services", (value) => value], ["tools", (value) => value]].forEach(([key, label]) => {
        filters[key].forEach((value) => chips.push({ key, value, label: label(value) }));
      });
      activeRow.hidden = chips.length === 0;
      setHtml(activeRow, html`${chips.map((chip) => html`<button class="chip filter-chip" type="button" data-remove="${chip.key}" data-value="${chip.value}" aria-label="Remove filter ${chip.label}">${chip.label} <span aria-hidden="true">×</span></button>`)}
        ${chips.length > 1 ? html`<button class="btn btn-ghost btn-small" type="button" data-clear-all>Clear all</button>` : ""}`);
    };

    const groupsFor = (visible) => {
      if (groupBy === "none") {
        return [{ key: "all", label: "All findings", items: visible }];
      }
      const map = new Map();
      visible.forEach((finding) => {
        let key;
        let label;
        if (groupBy === "category") {
          key = finding.category;
          label = finding.category;
        } else {
          key = `${finding.target}|${finding.port ?? "host"}`;
          label = `${finding.target} · ${finding.port ? `tcp/${finding.port}${finding.service ? ` ${finding.service}` : ""}` : "host level"}`;
        }
        if (!map.has(key)) {
          map.set(key, { key, label, items: [], order: groupBy === "category" ? FINDING_CATEGORIES.indexOf(key) : finding.port ?? 1e6 });
        }
        map.get(key).items.push(finding);
      });
      return Array.from(map.values()).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
    };

    const renderDetail = (finding) => {
      if (!finding) {
        setHtml(detail, html`<div class="card-body"><p class="empty">Select a finding to see its evidence.</p></div>`);
        return;
      }
      const engagement = findEngagement(finding.engagementId);
      setHtml(detail, html`<div class="card-body">
        <div class="detail-top">
          ${signalTag(finding.signal)}
          <button class="icon-btn detail-close" type="button" data-close-detail aria-label="Close finding">×</button>
        </div>
        <h2 class="detail-title">${finding.title}</h2>
        <p class="detail-text">${finding.detail}</p>
        <dl class="detail-list">
          <dt>Category</dt><dd>${finding.category}</dd>
          <dt>Target</dt><dd class="mono">${finding.target}${finding.port ? ` · tcp/${finding.port}` : ""}</dd>
          <dt>Engagement</dt><dd class="mono">${finding.engagementId}</dd>
          ${finding.tool ? html`<dt>Tool</dt><dd class="mono">${finding.tool}</dd>` : ""}
          ${finding.command ? html`<dt>Command</dt><dd class="mono">${finding.command}</dd>` : ""}
          ${finding.toolRunId ? html`<dt>Tool run</dt><dd class="mono">${finding.toolRunId}</dd>` : ""}
        </dl>
        ${finding.excerpt ? html`<p class="detail-subhead">Evidence excerpt</p><pre class="code-block">${finding.excerpt}</pre>` : ""}
        <div class="detail-output" data-output></div>
        <div class="notice-actions">
          ${finding.toolRunId ? html`<button class="btn btn-secondary btn-small" type="button" data-load-output="${finding.toolRunId}">Show full tool output</button>` : ""}
          ${engagement && engagement.tool_runs.length ? html`<a class="btn btn-ghost btn-small" href="#/live?id=${encodeURIComponent(finding.engagementId)}">Replay engagement</a>` : ""}
          ${reportUrl(engagement) ? html`<a class="btn btn-ghost btn-small" href="#/reports?id=${encodeURIComponent(finding.engagementId)}">Open report</a>` : ""}
        </div>
      </div>`);
    };

    let visibleRows = [];

    const renderList = () => {
      const visible = allFindings.filter((finding) => passes(finding)).sort(sorter);
      renderSummary(visible);
      renderFacets();
      renderActive();
      countHeading.textContent = `${visible.length} finding${visible.length === 1 ? "" : "s"}`;
      if (!visible.length) {
        visibleRows = [];
        setHtml(list, html`<div class="empty">
          <p>${allFindings.length ? "No findings match these filters." : "No findings yet. They appear once an engagement has run its tools."}</p>
          ${allFindings.length ? html`<button class="btn btn-secondary btn-small" type="button" data-clear-all>Clear filters</button>` : ""}
        </div>`);
        renderDetail(null);
        return;
      }
      if (selectedId && !visible.some((finding) => finding.id === selectedId)) {
        selectedId = null;
      }
      const groups = groupsFor(visible);
      visibleRows = [];
      setHtml(list, html`${groups.map((group) => {
        const isCollapsed = collapsed.has(group.key);
        const limit = expanded.has(group.key) ? group.items.length : GROUP_PAGE;
        const shown = isCollapsed ? [] : group.items.slice(0, limit);
        shown.forEach((finding) => visibleRows.push(finding.id));
        return html`<section class="finding-group">
          ${groupBy !== "none" ? html`<h3 class="group-head"><button type="button" class="group-toggle" data-group="${group.key}" aria-expanded="${String(!isCollapsed)}">
            <span class="group-caret" aria-hidden="true">▾</span><span class="group-label">${group.label}</span><span class="group-count">${group.items.length}</span>
          </button></h3>` : ""}
          ${shown.length ? html`<ul class="finding-list" role="listbox" aria-label="${group.label}">
            ${shown.map((finding) => html`<li role="option" class="finding-row ${finding.id === selectedId ? "is-selected" : ""}" data-finding="${finding.id}" tabindex="${finding.id === (selectedId || visibleRows[0]) ? "0" : "-1"}" aria-selected="${String(finding.id === selectedId)}">
              <span class="finding-dot ${SIGNAL_META[finding.signal].cls}" aria-hidden="true"></span>
              <span class="finding-main">
                <span class="finding-title">${highlight(finding.title, filters.query)}</span>
                <span class="finding-meta">${finding.target}${filters.engagement === "all" ? ` · ${shortId(finding.engagementId)}` : ""}${finding.port ? ` · tcp/${finding.port}` : ""}${finding.tool ? ` · ${finding.tool}` : ""}${groupBy !== "category" ? ` · ${finding.category}` : ""}</span>
              </span>
              <span class="visually-hidden">${SIGNAL_META[finding.signal].label}</span>
            </li>`)}
          </ul>` : ""}
          ${!isCollapsed && group.items.length > limit ? html`<button class="btn btn-ghost btn-small group-more" type="button" data-more="${group.key}">Show ${group.items.length - limit} more in ${group.label}</button>` : ""}
        </section>`;
      })}`);
      renderDetail(allFindings.find((finding) => finding.id === selectedId));
      detail.classList.toggle("is-open", Boolean(selectedId));
    };

    const persistLayout = () => writeStorage(STORAGE_KEYS.findingsLayout, { groupBy, sortBy });

    const selectFinding = (id, focus) => {
      selectedId = id;
      list.querySelectorAll("[data-finding]").forEach((row) => {
        const active = row.dataset.finding === id;
        row.classList.toggle("is-selected", active);
        row.setAttribute("aria-selected", String(active));
        row.tabIndex = active ? 0 : -1;
        if (active && focus) {
          row.focus();
        }
      });
      renderDetail(allFindings.find((finding) => finding.id === id));
      detail.classList.toggle("is-open", Boolean(id));
    };

    const clearAll = () => {
      filters.query = "";
      filters.engagement = "all";
      ["categories", "signals", "services", "tools"].forEach((key) => filters[key].clear());
      searchInput.value = "";
      engagementSelect.value = "all";
      renderList();
    };

    let searchTimer = null;
    searchInput.addEventListener("input", () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        filters.query = searchInput.value.trim().slice(0, 80);
        expanded.clear();
        renderList();
      }, 120);
    });
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && searchInput.value) {
        searchInput.value = "";
        filters.query = "";
        renderList();
      } else if (event.key === "ArrowDown" && visibleRows.length) {
        event.preventDefault();
        selectFinding(visibleRows[0], true);
      }
    });
    engagementSelect.addEventListener("change", () => {
      filters.engagement = engagementSelect.value;
      renderList();
    });
    groupSelect.addEventListener("change", () => {
      groupBy = groupSelect.value;
      collapsed.clear();
      expanded.clear();
      persistLayout();
      renderList();
    });
    sortSelect.addEventListener("change", () => {
      sortBy = sortSelect.value;
      persistLayout();
      renderList();
    });
    facetsToggle.addEventListener("click", () => {
      const open = !facetsPanel.classList.contains("is-open");
      facetsPanel.classList.toggle("is-open", open);
      facetsToggle.setAttribute("aria-expanded", String(open));
    });
    view.querySelector("[data-export]").addEventListener("click", () => {
      downloadCsv(allFindings.filter((finding) => passes(finding)).sort(sorter));
    });

    page.addEventListener("change", (event) => {
      const box = event.target.closest("[data-facet]");
      if (!box) {
        return;
      }
      const set = filters[box.dataset.facet];
      if (box.checked) {
        set.add(box.value);
      } else {
        set.delete(box.value);
      }
      expanded.clear();
      renderList();
    });

    page.addEventListener("click", (event) => {
      if (event.target.closest("[data-clear-all]")) {
        clearAll();
        return;
      }
      const remove = event.target.closest("[data-remove]");
      if (remove) {
        const key = remove.dataset.remove;
        if (key === "query") {
          filters.query = "";
          searchInput.value = "";
        } else if (key === "engagement") {
          filters.engagement = "all";
          engagementSelect.value = "all";
        } else {
          filters[key].delete(remove.dataset.value);
        }
        renderList();
        return;
      }
      const shortcut = event.target.closest("[data-signal-shortcut]");
      if (shortcut) {
        const value = shortcut.dataset.signalShortcut;
        if (filters.signals.has(value) && filters.signals.size === 1) {
          filters.signals.clear();
        } else {
          filters.signals.clear();
          filters.signals.add(value);
        }
        renderList();
        return;
      }
      const toggle = event.target.closest("[data-group]");
      if (toggle) {
        const key = toggle.dataset.group;
        if (collapsed.has(key)) {
          collapsed.delete(key);
        } else {
          collapsed.add(key);
        }
        renderList();
        return;
      }
      const more = event.target.closest("[data-more]");
      if (more) {
        expanded.add(more.dataset.more);
        renderList();
        return;
      }
      const row = event.target.closest("[data-finding]");
      if (row) {
        selectFinding(row.dataset.finding, false);
        return;
      }
      if (event.target.closest("[data-close-detail]")) {
        selectFinding(null, false);
        return;
      }
      const load = event.target.closest("[data-load-output]");
      if (load) {
        loadToolOutput(load);
      }
    });

    list.addEventListener("keydown", (event) => {
      const row = event.target.closest("[data-finding]");
      if (!row) {
        return;
      }
      const index = visibleRows.indexOf(row.dataset.finding);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const next = visibleRows[clamp(index + (event.key === "ArrowDown" ? 1 : -1), 0, visibleRows.length - 1)];
        selectFinding(next, true);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectFinding(row.dataset.finding, false);
        const title = detail.querySelector(".detail-title");
        if (title) {
          title.setAttribute("tabindex", "-1");
          title.focus();
        }
      }
    });

    const onKey = (event) => {
      if (event.key === "/" && !event.target.closest("input, textarea, select")) {
        event.preventDefault();
        searchInput.focus();
      } else if (event.key === "Escape" && selectedId && !modalState && window.matchMedia("(max-width: 1280px)").matches) {
        selectFinding(null, false);
      }
    };
    document.addEventListener("keydown", onKey);

    const loadToolOutput = async (button) => {
      const output = detail.querySelector("[data-output]");
      button.disabled = true;
      button.textContent = "Loading…";
      try {
        const data = await api.toolOutput(button.dataset.loadOutput);
        setHtml(output, html`<p class="detail-subhead">Full output · ${data.tool_name} · ${data.status}</p>
          <pre class="code-block tool-output">${data.rendered || "(no output)"}</pre>
          <div class="notice-actions">${(data.artifacts || []).map((artifact) => html`<button class="btn btn-ghost btn-small" type="button" data-raw="${artifact.artifact_id}" data-label="${data.tool_name} · ${artifact.stream || artifact.format}">Show raw file (${artifact.stream || artifact.format})</button>`)}</div>`);
        output.querySelectorAll("[data-raw]").forEach((rawButton) => {
          rawButton.addEventListener("click", () => showRawArtifact(rawButton.dataset.raw, rawButton.dataset.label, rawButton));
        });
        button.remove();
      } catch (error) {
        if (error instanceof AuthError) {
          showLogin();
          return;
        }
        button.disabled = false;
        button.textContent = "Show full tool output";
        setHtml(output, html`<p class="field-error">${error.message}</p>`);
      }
    };

    renderList();
    return () => document.removeEventListener("keydown", onKey);
  }

  function renderReports(view, params) {
    const withReports = state.engagements.filter((item) => reportUrl(item));
    let selectedId = params.get("id") && withReports.some((item) => item.engagement.engagement_id === params.get("id"))
      ? params.get("id")
      : withReports[0]?.engagement.engagement_id;

    setHtml(view, html`
      <div class="page-head">
        <div>
          <h1>Reports</h1>
          <p>PDF reports generated by the workflow from verified evidence, served straight from the evidence store.</p>
        </div>
      </div>
      <section class="card">
        <div class="card-body" data-report-list></div>
      </section>
      <section class="card report-viewer" data-viewer></section>
    `);

    const listElement = view.querySelector("[data-report-list]");
    const viewer = view.querySelector("[data-viewer]");

    if (!withReports.length) {
      setHtml(listElement, html`<p class="empty">No reports yet. Completed engagements add their PDF here.</p>`);
      viewer.hidden = true;
      return;
    }

    const renderList = () => {
      setHtml(listElement, html`<div class="table-wrap"><table class="table">
        <thead><tr>
          <th scope="col">Engagement</th>
          <th scope="col">Report</th>
          <th scope="col">Generated</th>
          <th scope="col" class="num">Size</th>
          <th scope="col">SHA-256</th>
          <th scope="col">Actions</th>
        </tr></thead>
        <tbody>
          ${withReports.map((item) => {
            const report = item.report;
            const url = reportUrl(item);
            const isSelected = item.engagement.engagement_id === selectedId;
            return html`<tr class="${isSelected ? "is-selected" : ""}">
              <td><div class="cell-main mono">${item.engagement.target}</div><div class="cell-sub">${shortId(item.engagement.engagement_id)} · ${item.engagement.authorized_scope}</div></td>
              <td><span class="badge ${report.report_status === "PARTIAL" ? "badge-warning" : "badge-completed"}"><span class="badge-icon" aria-hidden="true">${report.report_status === "PARTIAL" ? "!" : "✓"}</span>${String(report.report_status || "READY").replace(/_/g, " ")}</span></td>
              <td>${formatDateTime(report.generated_at)}</td>
              <td class="num">${formatBytes(report.size_bytes)}</td>
              <td><span class="hash" title="${report.sha256}">${String(report.sha256).slice(0, 12)}…</span></td>
              <td class="row-links">
                <button class="btn btn-secondary btn-small" type="button" data-view="${item.engagement.engagement_id}" aria-pressed="${String(isSelected)}">View</button>
                <a class="btn btn-ghost btn-small" href="${url}" download="${report.file_name}">Download</a>
              </td>
            </tr>`;
          })}
        </tbody>
      </table></div>`);
    };

    const renderViewer = () => {
      const item = withReports.find((entry) => entry.engagement.engagement_id === selectedId);
      if (!item) {
        viewer.hidden = true;
        return;
      }
      viewer.hidden = false;
      const report = item.report;
      const url = reportUrl(item);
      setHtml(viewer, html`
        <div class="card-head">
          <div>
            <h2>${item.engagement.target} · ${report.file_name}</h2>
            <p>${formatBytes(report.size_bytes)} · LLM used for PDF: ${report.llm_used_for_pdf ? "yes" : "no"}</p>
          </div>
          <div class="page-actions">
            <a class="btn btn-secondary btn-small" href="${url}" target="_blank" rel="noopener">Open in new tab</a>
            <a class="btn btn-ghost btn-small" href="#/findings?id=${encodeURIComponent(item.engagement.engagement_id)}">Findings</a>
          </div>
        </div>
        <div class="card-body"><p class="hash">SHA-256 ${report.sha256}</p></div>
        <iframe class="report-frame" src="${url}#view=FitH" title="PDF report for ${item.engagement.target}"></iframe>
      `);
    };

    listElement.addEventListener("click", (event) => {
      const button = event.target.closest("[data-view]");
      if (!button) {
        return;
      }
      selectedId = button.dataset.view;
      renderList();
      renderViewer();
      viewer.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    renderList();
    renderViewer();
  }

  function pipelineSvg() {
    const rowOne = [
      { label: "Chat input", sub: "engagement request" },
      { label: "Authorization Gate", sub: "scope · lab record", gate: true },
      { label: "Orchestrator", sub: "recon plan" },
      { label: "Safety check", sub: "before any tool runs" },
      { label: "Review", sub: "approve or stop" },
      { label: "Final Decision Gate", sub: "fail-closed", gate: true },
    ];
    const rowTwo = [
      { label: "A1 Recon agent", sub: "picks approved steps", agent: true },
      { label: "MCP tools", sub: "7 typed tools" },
      { label: "Evidence store", sub: "SQLite · SHA-256" },
      { label: "Post-A1 Normalizer", sub: "verify · quote A1" },
      { label: "PDF Generator", sub: "WeasyPrint · no LLM" },
    ];
    const width = 150;
    const height = 58;
    const gap = 16;
    const xAt = (index) => 8 + index * (width + gap);
    const nodes = [];
    rowOne.forEach((node, index) => nodes.push({ ...node, x: xAt(index), y: 20 }));
    rowTwo.forEach((node, index) => nodes.push({ ...node, x: xAt(5 - index), y: 168 }));
    const path = nodes.map((node, index) => `${index === 0 ? "M" : "L"}${node.x + width / 2} ${node.y + height / 2}`).join(" ");
    const nodeMarkup = nodes.map((node) => html`<g class="pipe-node ${node.gate ? "is-gate" : ""} ${node.agent ? "is-agent" : ""}">
      <rect x="${node.x}" y="${node.y}" width="${width}" height="${height}" rx="6"></rect>
      <text x="${node.x + 12}" y="${node.y + 25}">${node.label}</text>
      <text class="pipe-sub" x="${node.x + 12}" y="${node.y + 43}">${node.sub}</text>
    </g>`);
    const pulses = [0, 2, 4, 6].map((offset) => html`<circle class="pipe-pulse" r="4"><animateMotion dur="8s" begin="-${offset}s" repeatCount="indefinite"><mpath href="#pipe-path"></mpath></animateMotion></circle>`);
    return html`<svg viewBox="0 0 1000 246" role="img" aria-label="Workflow: chat input, authorization gate, orchestrator, safety check, review, final decision gate, A1 recon agent, MCP tools, evidence store, normalizer, PDF generator">
      <path id="pipe-path" class="pipe-line" d="${path}"></path>
      ${pulses}
      ${nodeMarkup}
    </svg>`;
  }

  function renderAbout(view) {
    const tools = [
      { name: "nmap", what: "Top-100 TCP discovery with service and version detection. Always the first step.", records: "open ports · products · versions" },
      { name: "whatweb", what: "Fingerprints each HTTP service before any web enumeration is allowed.", records: "server · frameworks · title" },
      { name: "gobuster", what: "Directory enumeration with a small wordlist and five threads.", records: "paths · status codes · redirects" },
      { name: "enum4linux", what: "Basic SMB enumeration and the null-session check.", records: "users · shares · domain" },
      { name: "rpcclient", what: "RPC listings over the null session: users, shares, groups, server info.", records: "accounts · share paths · banner" },
      { name: "nmap NSE", what: "Approved script profiles per service: smb, ftp, http, ssh, mysql and others.", records: "script output per port" },
      { name: "searchsploit", what: "Offline Exploit-DB lookups for detected versions, capped per engagement.", records: "candidate references only" },
      { name: "scheduler", what: "Backend policy that decides which steps are allowed next. A1 picks only from those.", records: "approved options · coverage" },
    ];
    const toolCount = tools.length - 1;

    setHtml(view, html`
      <div class="about">
        <section class="about-section about-hero">
          <div class="about-wrap" data-enter>
            <p class="eyebrow">REDMIND prototype · lab build</p>
            <h1>Recon and enumeration agent for authorized lab hosts</h1>
            <p class="about-lead">REDMIND takes one approved target, runs read-only discovery and enumeration through ${toolCount} typed tools, and writes a PDF report from the evidence it stored. This dashboard and the redmind command start engagements, stream every tool run as it happens and read results from the evidence store.</p>
            <div class="about-facts">
              <div class="about-fact"><strong>${toolCount}</strong><span>read-only tools, each behind a typed contract</span></div>
              <div class="about-fact"><strong>/32 – /${MIN_SCOPE_PREFIX}</strong><span>scope per engagement, checked by the server and the gate</span></div>
              <div class="about-fact"><strong>0</strong><span>LLM calls in the PDF report step</span></div>
            </div>
            <div class="about-actions">
              <a class="btn btn-primary" href="#/assessment">Start an assessment</a>
              <a class="btn btn-secondary" href="#/reports">Open the reports</a>
            </div>
          </div>
        </section>

        <section class="about-section">
          <div class="about-wrap">
            <p class="eyebrow">Workflow</p>
            <h2>How an engagement moves through the workflow</h2>
            <p class="about-intro">Every request passes two gates before a tool runs. After that the A1 agent works through the steps the scheduler approves, and every tool result lands in the evidence store before the report is built.</p>
            <div class="pipeline">${pipelineSvg()}</div>
            <div class="pipeline-steps">
              <p class="pipeline-step"><b>Authorization</b>The gate checks the target against the scope and registers an engagement ID in the database.</p>
              <p class="pipeline-step"><b>Planning and safety</b>The orchestrator plans the reconnaissance and a safety check must approve it before any tool runs.</p>
              <p class="pipeline-step"><b>A1 recon agent</b>A1 calls MCP tools one step at a time and may only pick options the scheduler approved.</p>
              <p class="pipeline-step"><b>Evidence and report</b>The normalizer verifies each artifact by SHA-256, then WeasyPrint renders the PDF.</p>
            </div>
          </div>
        </section>

        <section class="about-section">
          <div class="about-wrap">
            <p class="eyebrow">Tools</p>
            <h2>Seven tools and the scheduler that orders them</h2>
            <p class="about-intro">Tools run through the MCP server with fixed parameters. The agent cannot pass free-form flags, and nothing outside the scope is accepted.</p>
            <div class="tool-grid">
              ${tools.map((tool) => html`<article class="card tool-card">
                <h3 class="tool-name">${tool.name}</h3>
                <p>${tool.what}</p>
                <p class="tool-records">${tool.records}</p>
              </article>`)}
            </div>
          </div>
        </section>

        <section class="about-section">
          <div class="about-wrap">
            <p class="eyebrow">Evidence</p>
            <h2>What counts as evidence in a report</h2>
            <div class="evidence-type">
              <p class="evidence-statement">The report trusts <em>stored tool output</em>, not the model's summary.</p>
              <ul class="evidence-rules">
                <li><b>Artifacts carry a SHA-256 hash</b>Raw and structured output for every tool run is stored and checked before the report is written.</li>
                <li><b>A1's text is quoted, not trusted</b>The agent's response is kept verbatim in an appendix and labelled as unverified interpretation.</li>
                <li><b>References are candidates</b>A searchsploit match lists what to look at. It is never reported as a confirmed vulnerability.</li>
                <li><b>No LLM writes the PDF</b>The report generator reads the evidence store directly, so every number traces back to an artifact.</li>
              </ul>
            </div>
          </div>
        </section>

        <section class="about-section">
          <div class="about-wrap">
            <p class="eyebrow">Scope of the prototype</p>
            <h2>What this prototype does and does not do</h2>
            <div class="limits">
              <div class="card">
                <h3>Does</h3>
                <ul>
                  <li>Plans and runs reconnaissance and enumeration against one authorized lab host.</li>
                  <li>Follows the backend scheduler's service-aware sequence.</li>
                  <li>Stores every tool result as hashed evidence and shows the raw files here.</li>
                  <li>Generates a PDF report and a findings list from that evidence.</li>
                </ul>
              </div>
              <div class="card">
                <h3>Does not</h3>
                <ul>
                  <li>Exploit, brute-force or change anything on the target.</li>
                  <li>Accept scopes wider than /${MIN_SCOPE_PREFIX} or targets outside the scope.</li>
                  <li>Treat model output or exploit references as proof.</li>
                  <li>Run more than one engagement at a time.</li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        <footer class="about-footer">
          <div class="about-wrap">
            <span>REDMIND 1.0.0 · reconnaissance framework for Kali Linux</span>
            <span>For authorized lab environments only</span>
          </div>
        </footer>
      </div>
    `);
  }

  const ROUTES = {
    dashboard: { title: "Dashboard", render: renderDashboard },
    assessment: { title: "Assessment", render: renderAssessment },
    live: { title: "Live execution", render: renderLive },
    findings: { title: "Findings", render: renderFindings },
    reports: { title: "Reports", render: renderReports },
    about: { title: "About", render: renderAbout },
  };

  function parseRoute() {
    const hash = window.location.hash.replace(/^#\/?/, "");
    const [path, query] = hash.split("?");
    const name = ROUTES[path] ? path : "dashboard";
    return { name, params: new URLSearchParams(query || "") };
  }

  function renderRoute() {
    if (!state.user) {
      return;
    }
    const view = document.getElementById("view");
    const { name, params } = parseRoute();
    if (typeof state.cleanup === "function") {
      state.cleanup();
    }
    state.cleanup = null;
    tooltip.hide();
    closeModal();
    document.querySelectorAll(".nav-link").forEach((link) => {
      if (link.dataset.route === name) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    });
    document.title = `${ROUTES[name].title} · REDMIND`;
    state.cleanup = ROUTES[name].render(view, params) || null;
    closeMenu();
    if (!state.firstRender) {
      window.scrollTo(0, 0);
      view.focus({ preventScroll: true });
    }
    state.firstRender = false;
  }

  async function navigate() {
    if (!state.user) {
      return;
    }
    const { name } = parseRoute();
    if (["dashboard", "findings", "reports", "live"].includes(name)) {
      try {
        await refreshEngagements();
      } catch (error) {
        if (error instanceof AuthError) {
          showLogin();
          return;
        }
      }
    }
    renderRoute();
  }

  function closeMenu() {
    const sidebar = document.getElementById("sidebar");
    const toggle = document.querySelector(".menu-toggle");
    sidebar.classList.remove("is-open");
    toggle.setAttribute("aria-expanded", "false");
    toggle.querySelector(".menu-toggle-label").textContent = "Menu";
  }

  function bindMenu() {
    const sidebar = document.getElementById("sidebar");
    const toggle = document.querySelector(".menu-toggle");
    toggle.addEventListener("click", () => {
      const open = !sidebar.classList.contains("is-open");
      sidebar.classList.toggle("is-open", open);
      toggle.setAttribute("aria-expanded", String(open));
      toggle.querySelector(".menu-toggle-label").textContent = open ? "Close" : "Menu";
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && sidebar.classList.contains("is-open")) {
        closeMenu();
        toggle.focus();
      }
    });
    document.querySelector("[data-logout]").addEventListener("click", async () => {
      try {
        await api.logout();
      } catch {
        return showLogin();
      }
      showLogin();
    });
  }

  function showLogin(message) {
    state.user = null;
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    if (typeof state.cleanup === "function") {
      state.cleanup();
      state.cleanup = null;
    }
    closeModal();
    closeAppearanceDrawer();
    document.body.classList.add("is-locked");
    document.title = "Sign in · REDMIND";
    const view = document.getElementById("view");
    setHtml(view, html`<div class="login">
      <form class="card login-card" novalidate>
        <div class="login-brand">
          <img class="brand-mark" src="logo-mark.png" alt="">
          <span class="brand-name">REDMIND</span>
        </div>
        <h1>Sign in to the dashboard</h1>
        <p class="field-hint">Use the operator account set in the server's .env file.</p>
        <div class="field">
          <label for="login-user">Username</label>
          <input class="input" id="login-user" name="username" type="text" autocomplete="username" maxlength="128" required>
        </div>
        <div class="field">
          <label for="login-password">Password</label>
          <input class="input" id="login-password" name="password" type="password" autocomplete="current-password" maxlength="256" required>
        </div>
        <p class="field-error" data-login-error ${message ? "" : raw("hidden")}>${message || ""}</p>
        <button class="btn btn-primary" type="submit">Sign in</button>
      </form>
    </div>`);
    const form = view.querySelector("form");
    const error = view.querySelector("[data-login-error]");
    const button = form.querySelector("button");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const username = form.username.value.trim();
      const password = form.password.value;
      if (!username || !password) {
        error.textContent = "Enter your username and password.";
        error.hidden = false;
        return;
      }
      button.disabled = true;
      button.textContent = "Signing in…";
      try {
        const session = await api.login(username, password);
        await startApp(session);
      } catch (failure) {
        error.textContent = failure.message || "Sign in failed.";
        error.hidden = false;
        button.disabled = false;
        button.textContent = "Sign in";
        form.password.value = "";
        form.password.focus();
      }
    });
    view.querySelector("#login-user").focus();
  }

  async function startApp(session) {
    state.user = session;
    document.body.classList.remove("is-locked");
    const userLabel = document.querySelector("[data-user]");
    if (userLabel) {
      userLabel.textContent = session.username;
    }
    try {
      await refreshEngagements();
      const current = await api.currentRun();
      if (current.run && current.active && (!state.session || state.session.runId !== current.run.run_id || state.session.status === "done")) {
        attachLiveRun({ ...current.run, stoppable: Boolean(current.stoppable) });
      }
    } catch (error) {
      if (error instanceof AuthError) {
        showLogin();
        return;
      }
      const view = document.getElementById("view");
      setHtml(view, html`<div class="page-error"><h1>The dashboard could not load data</h1><p>${error.message}</p><p>Check that the dashboard server is running and can read the evidence store.</p></div>`);
      return;
    }
    if (!state.routeStarted) {
      window.addEventListener("hashchange", navigate);
      state.routeStarted = true;
    }
    state.firstRender = true;
    renderRoute();
  }

  async function init() {
    bindMenu();
    state.terminalSettings = loadTerminalSettings();
    let session = null;
    try {
      session = await api.session();
    } catch (error) {
      const view = document.getElementById("view");
      setHtml(view, html`<div class="page-error"><h1>The dashboard server is not reachable</h1><p>${error.message}</p></div>`);
      return;
    }
    if (!session) {
      showLogin();
      return;
    }
    await startApp(session);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
