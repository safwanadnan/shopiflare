(() => {
  const root = document.getElementById("chatflow");
  if (!root || root.dataset.ready) return;
  root.dataset.ready = "1";

  const cfg = root.dataset;
  // Polling is the fallback; while the live socket is up we only check in occasionally.
  const POLL_MS = { open: 3000, closed: 20000, live: 30000 };
  const KEY = "chatflow:conversation";
  const LIST_KEY = "chatflow:conversations";
  const MAX_SAVED = 20;
  // Lucide icons (ISC), per the brand kit: 24px, 1.75px stroke, rounded caps and joins.
  const CLOSE = '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>';
  const HISTORY = '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>';
  const svg = (inner, cls = "") =>
    `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  // ChatFlow mark from brand-kit/logo/chatflow-mark-white.svg, drawn in the launcher's icon color.
  const MARK = '<svg class="cf-icon-open" viewBox="0 0 744 737" fill="currentColor" aria-hidden="true"><path transform="translate(-228 -231)" d="M548.5 231.0L834.5 231.0A18 18 0 0 1 847.3 261.7L544.3 564.7A18 18 0 0 1 531.5 570.0L245.5 570.0A18 18 0 0 1 232.7 539.3L535.7 236.3A18 18 0 0 1 548.5 231.0ZM443.3 937.5C479.4 648.3 650.9 469.6 942.3 441.3A28 28 0 0 1 972.0 468.8L972.0 612.9A28 28 0 0 1 947.2 641.3C776.3 667.5 665.4 763.8 647.9 941.3A28 28 0 0 1 619.2 968.0L470.6 968.0A28 28 0 0 1 443.3 937.5Z"/></svg>';

  // Conversations live on this device only: the random conversation ID is the key to its messages.
  const isId = (v) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
  const loadSaved = () => {
    try {
      const list = JSON.parse(localStorage.getItem(LIST_KEY) || "[]");
      return Array.isArray(list) ? list.filter((c) => isId(c?.id)) : [];
    } catch {
      return [];
    }
  };
  let saved = loadSaved();
  let conversation = localStorage.getItem(KEY);
  if (!isId(conversation)) {
    conversation = crypto.randomUUID();
    localStorage.setItem(KEY, conversation);
  }
  function remember(id, preview, at) {
    saved = [{ id, preview: String(preview).slice(0, 120), at }, ...saved.filter((c) => c.id !== id)].slice(0, MAX_SAVED);
    localStorage.setItem(LIST_KEY, JSON.stringify(saved));
  }

  root.innerHTML = `
    <section class="cf-panel" role="dialog" aria-modal="false" hidden>
      <header class="cf-header">
        <img class="cf-avatar" alt="" hidden>
        <div class="cf-heading"><p class="cf-title"></p><p class="cf-subtitle"></p></div>
        <button type="button" class="cf-close cf-history-toggle" aria-label="Your conversations" aria-pressed="false">${svg(HISTORY)}</button>
        <button type="button" class="cf-close cf-dismiss" aria-label="Close chat">${svg(CLOSE)}</button>
      </header>
      <div class="cf-history" hidden>
        <p class="cf-history-title">Your conversations</p>
        <ul class="cf-history-list"></ul>
        <button type="button" class="cf-send cf-new">Start a new conversation</button>
      </div>
      <div class="cf-log" role="log" aria-live="polite"></div>
      <form class="cf-form">
        <textarea class="cf-input" name="body" rows="1" maxlength="2000" required></textarea>
        <button type="submit" class="cf-send" disabled></button>
      </form>
      <div class="cf-footer"></div>
    </section>
    <button type="button" class="cf-launcher" aria-expanded="false">
      ${cfg.launcherImage ? '<img class="cf-icon-open" alt="">' : MARK}${svg(CLOSE, "cf-icon-close")}
      <span class="cf-launcher-label"></span>
      <span class="cf-unread" hidden></span>
    </button>`;

  const $ = (sel) => root.querySelector(sel);
  const panel = $(".cf-panel");
  const log = $(".cf-log");
  const form = $(".cf-form");
  const input = $(".cf-input");
  const send = $(".cf-form .cf-send");
  const launcher = $(".cf-launcher");
  const unread = $(".cf-unread");
  if (cfg.launcherImage) launcher.querySelector("img").src = cfg.launcherImage;

  // all merchant text goes through textContent / attributes, never innerHTML
  panel.setAttribute("aria-label", cfg.title || "Chat");
  $(".cf-title").textContent = cfg.title;
  $(".cf-subtitle").textContent = cfg.subtitle;
  const footer = $(".cf-footer");
  if (cfg.privacy) {
    const note = document.createElement("p");
    note.className = "cf-note";
    note.textContent = cfg.privacy;
    footer.append(note);
  }
  if (cfg.branding) {
    const powered = document.createElement("a");
    powered.className = "cf-powered";
    powered.href = "https://usechatflow.com/?utm_source=widget";
    powered.target = "_blank";
    powered.rel = "noopener";
    powered.setAttribute("aria-label", "Powered by ChatFlow");
    powered.innerHTML = '<span aria-hidden="true">Powered by</span><span class="cf-wordmark" aria-hidden="true"></span>';
    root.style.setProperty("--cf-wordmark", `url("${cfg.branding}")`);
    footer.append(powered);
  }
  $(".cf-launcher-label").textContent = cfg.launcherLabel;
  launcher.setAttribute("aria-label", cfg.launcherLabel || "Open chat");
  input.placeholder = cfg.placeholder || "";
  input.setAttribute("aria-label", cfg.placeholder || "Message");
  send.textContent = cfg.sendLabel || "Send";
  if (cfg.avatar) {
    $(".cf-avatar").src = cfg.avatar;
    $(".cf-avatar").hidden = false;
  }

  const showTimes = cfg.showTimestamps === "true";
  const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const history = $(".cf-history");
  const historyToggle = $(".cf-history-toggle");
  let after = 0;
  let unreadCount = 0;
  let timer = 0;
  let greeted = false;
  let socket = null;

  function add(sender, body, ts) {
    const el = document.createElement("div");
    el.className = `cf-msg cf-${sender}`;
    const bubble = document.createElement("div");
    bubble.className = "cf-bubble";
    bubble.textContent = body; // message bodies are untrusted
    const meta = document.createElement("div");
    meta.className = "cf-meta";
    if (showTimes && ts) meta.textContent = time(ts);
    el.append(bubble, meta);
    log.append(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }

  // Business hours and away message, saved in ChatFlow's Live chat settings (an app metafield).
  let hours = null;
  try {
    hours = JSON.parse(cfg.hours || "null");
  } catch {}
  function isAway() {
    if (!hours?.hoursEnabled) return false;
    try {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", { timeZone: hours.timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
          .formatToParts(new Date())
          .map((p) => [p.type, p.value]),
      );
      const day = hours.days?.[parts.weekday.toLowerCase().slice(0, 3)];
      const now = `${parts.hour}:${parts.minute}`;
      return !(day?.open && now >= day.start && now < day.end);
    } catch {
      return false; // an unknown timezone shouldn't hide the chat
    }
  }

  function greet() {
    if (greeted) return;
    greeted = true;
    const away = isAway();
    $(".cf-subtitle").textContent = away ? "We're away right now" : cfg.subtitle;
    if (away && hours.awayMessage) log.prepend(add("agent", hours.awayMessage));
    if (cfg.greeting) log.prepend(add("agent", cfg.greeting));
  }

  function setUnread(n) {
    unreadCount = n;
    unread.hidden = n === 0;
    unread.textContent = n > 9 ? "9+" : String(n);
  }

  function ding() {
    if (cfg.sound !== "true") return;
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
    } catch {}
  }

  function receive(messages, first = false) {
    let replies = 0;
    for (const m of messages) {
      if (m.conversation !== conversation || m.id <= after) continue;
      // own messages are already shown optimistically: claim that element instead of adding a copy
      const mine =
        m.sender === "visitor" &&
        (log.querySelector(`[data-id="${m.id}"]`) ||
          [...log.querySelectorAll(".cf-visitor:not([data-id])")].find((x) => x.firstChild.textContent === m.body));
      if (mine) mine.dataset.id = m.id;
      else add(m.sender, m.body, m.createdAt);
      if (m.sender === "agent") replies++;
      after = m.id;
      remember(conversation, m.body, m.createdAt);
    }
    if (!first && replies) {
      if (panel.hidden) setUnread(unreadCount + replies);
      ding();
    }
  }

  // Replies arrive instantly over a socket to our server. The pass comes from the proxied GET, which
  // Shopify signs, and only lets this device hear this conversation. Polling covers any socket failure.
  function connect(pass) {
    if (!pass || !("WebSocket" in window) || (socket && socket.conversation === conversation)) return;
    if (panel.hidden && after === 0) return; // no conversation yet: don't hold a socket for every page view
    socket?.close();
    const ws = new WebSocket(`${pass.url}?token=${encodeURIComponent(pass.token)}`);
    ws.conversation = conversation;
    socket = ws;
    const keepalive = setInterval(() => ws.readyState === 1 && ws.send("ping"), 30000);
    ws.onmessage = (event) => {
      if (event.data === "pong") return;
      try {
        const data = JSON.parse(event.data);
        if (data.type === "message") receive([data.message]);
      } catch {}
    };
    ws.onclose = () => {
      clearInterval(keepalive);
      if (socket === ws) socket = null;
      schedule();
    };
    ws.onopen = schedule;
  }

  async function poll() {
    try {
      const res = await fetch(`${cfg.endpoint}?conversation=${conversation}&after=${after}`);
      if (!res.ok) return;
      const { messages, socket: pass } = await res.json();
      receive(messages, after === 0);
      connect(pass);
    } catch {}
  }

  const live = () => socket?.readyState === 1 && socket.conversation === conversation;
  function schedule() {
    clearTimeout(timer);
    if (panel.hidden && after === 0) return; // no conversation yet, nothing to wait for
    timer = setTimeout(async () => {
      if (!document.hidden) await poll();
      schedule();
    }, live() ? POLL_MS.live : panel.hidden ? POLL_MS.closed : POLL_MS.open);
  }

  function showHistory(show) {
    history.hidden = !show;
    log.hidden = form.hidden = show;
    historyToggle.setAttribute("aria-pressed", String(show));
    if (!show) return;
    const list = $(".cf-history-list");
    list.replaceChildren();
    if (!saved.length) {
      const empty = document.createElement("li");
      empty.className = "cf-history-empty";
      empty.textContent = "No past conversations on this device yet.";
      list.append(empty);
    }
    for (const c of saved) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "cf-history-item";
      if (c.id === conversation) button.setAttribute("aria-current", "true");
      const preview = document.createElement("span");
      preview.className = "cf-history-preview";
      preview.textContent = c.preview; // untrusted text
      const when = document.createElement("span");
      when.className = "cf-history-time";
      when.textContent = c.at ? new Date(c.at).toLocaleDateString([], { month: "short", day: "numeric" }) : "";
      button.append(preview, when);
      button.addEventListener("click", () => openConversation(c.id));
      item.append(button);
      list.append(item);
    }
  }

  function openConversation(id) {
    if (id !== conversation) {
      conversation = id;
      localStorage.setItem(KEY, id);
      socket?.close();
      socket = null;
      after = 0;
      greeted = false;
      log.replaceChildren();
      greet();
      void poll();
    }
    showHistory(false);
    schedule();
  }

  function toggle(open) {
    panel.hidden = !open;
    root.classList.toggle("cf-open", open);
    document.documentElement.classList.toggle("cf-chat-open", open);
    launcher.setAttribute("aria-expanded", String(open));
    if (open) {
      greet();
      setUnread(0);
      void poll();
      // On touch screens, focusing would pop the keyboard over the messages.
      if (!matchMedia("(pointer: coarse)").matches) input.focus();
    } else {
      launcher.focus();
    }
    schedule();
  }

  launcher.addEventListener("click", () => toggle(panel.hidden));
  historyToggle.addEventListener("click", () => showHistory(history.hidden));
  $(".cf-new").addEventListener("click", () => openConversation(crypto.randomUUID()));
  $(".cf-dismiss").addEventListener("click", () => toggle(false));
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) toggle(false);
  });

  input.addEventListener("input", () => {
    send.disabled = !input.value.trim();
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = input.value.trim();
    if (!body) return;
    input.value = "";
    input.dispatchEvent(new Event("input"));
    const el = add("visitor", body, Date.now());
    el.classList.add("cf-pending");

    const data = new FormData();
    data.set("conversation", conversation);
    data.set("body", body);
    const res = await fetch(cfg.endpoint, { method: "POST", body: data }).catch(() => null);
    el.classList.remove("cf-pending");
    if (!res?.ok) {
      el.classList.add("cf-failed");
      el.querySelector(".cf-meta").textContent =
        res?.status === 429
          ? "You're sending messages quickly. Wait a moment and try again."
          : "Message not sent. Check your connection and try again.";
      return;
    }
    const { message } = await res.json();
    el.dataset.id = message.id;
    remember(conversation, body, message.createdAt);
    void poll(); // picks up the socket pass on a brand-new conversation
    schedule();
  });

  // restore an existing conversation quietly so the unread badge can work
  void poll().then(schedule);

  const autoOpen = Number(cfg.autoOpen);
  if (autoOpen > 0 && !localStorage.getItem("chatflow:auto-opened")) {
    setTimeout(() => {
      if (!panel.hidden) return;
      localStorage.setItem("chatflow:auto-opened", "1");
      toggle(true);
    }, autoOpen * 1000);
  }
})();
