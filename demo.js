(() => {
  const realFetch = window.fetch.bind(window);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const file = async (path, type) => {
    const response = await realFetch(path);
    if (!response.ok) return json({ detail: "Not available in the demo" }, 404);
    if (type === "json") return json(await response.json());
    return new Response(await response.text(), { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  };
  const routes = [
    [/^\/api\/session$/, () => json({ username: "demo", csrf_token: "demo" })],
    [/^\/api\/login$/, () => json({ username: "demo", csrf_token: "demo" })],
    [/^\/api\/logout$/, () => json({ ok: true })],
    [/^\/api\/engagements$/, () => file("data/engagements.json", "json")],
    [/^\/api\/engagements\/([0-9a-f-]{36})\/events$/, (m) => file(`data/events/${m[1]}.json`, "json")],
    [/^\/api\/tool-runs\/([0-9a-f-]{36})\/output$/, (m) => file(`data/tool-runs/${m[1]}.json`, "json")],
    [/^\/api\/artifacts\/([0-9a-f-]{36})\/raw$/, (m) => file(`data/artifacts/${m[1]}.txt`, "text")],
    [/^\/api\/runs\/current$/, () => file("data/runs_current.json", "json")],
    [/^\/api\/assessments$/, () => json({ detail: "Demo mode. This public copy replays a recorded lab run and cannot scan. The full RedMind Recon runs only inside an authorized, isolated lab, by design." }, 403)],
    [/^\/api\/runs\/[0-9a-f-]{36}\/stop$/, () => json({ detail: "Demo mode. Nothing is running." }, 409)],
  ];
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const path = url.startsWith("/") ? url.split("?")[0] : null;
    if (path) {
      for (const [pattern, handler] of routes) {
        const match = path.match(pattern);
        if (match) return Promise.resolve(handler(match, init));
      }
      if (path.startsWith("/api/")) return Promise.resolve(json({ detail: "Not available in the demo" }, 404));
    }
    return realFetch(input, init);
  };
  window.EventSource = class {
    constructor() { this.readyState = 2; }
    addEventListener() {}
    close() {}
  };
})();
