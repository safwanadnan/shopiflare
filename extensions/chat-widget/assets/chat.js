(() => {
  const root = document.getElementById("chatflow");
  if (!root || root.dataset.ready) return;
  root.dataset.ready = "1";

  const cfg = root.dataset;
  const OPEN_POLL_MS = 3000;
  const IDLE_POLL_MS = 20000; // still poll while closed so the unread badge works
  const KEY = "chatflow:conversation";
  const ICONS = {
    chat: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6A.5.5 0 0 1 5 19.2V16a2.5 2.5 0 0 1-1-2Z"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.2-2.5 3.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="17.2" r="1.1" fill="var(--cf-accent)"/>',
    headset: '<path d="M4 13v-1a8 8 0 0 1 16 0v1" fill="none" stroke="currentColor" stroke-width="2"/><rect x="3" y="12" width="5" height="7" rx="2"/><rect x="16" y="12" width="5" height="7" rx="2"/>',
    message: '<path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h13A2.5 2.5 0 0 1 21 6.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 15.5Z"/><path d="m4 7 8 5.5L20 7" fill="none" stroke="var(--cf-accent)" stroke-width="1.6"/>',
  };
  const CLOSE = '<path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
  const svg = (inner, cls = "") => `<svg class="${cls}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${inner}</svg>`;
  // ChatFlow mark from brand-kit/logo/chatflow-mark-white.svg, drawn in the launcher's icon color.
  const MARK = '<svg class="cf-icon-open" viewBox="0 0 744 737" fill="currentColor" aria-hidden="true"><path transform="translate(-228 -231)" d="M548.5 231.0L834.5 231.0A18 18 0 0 1 847.3 261.7L544.3 564.7A18 18 0 0 1 531.5 570.0L245.5 570.0A18 18 0 0 1 232.7 539.3L535.7 236.3A18 18 0 0 1 548.5 231.0ZM443.3 937.5C479.4 648.3 650.9 469.6 942.3 441.3A28 28 0 0 1 972.0 468.8L972.0 612.9A28 28 0 0 1 947.2 641.3C776.3 667.5 665.4 763.8 647.9 941.3A28 28 0 0 1 619.2 968.0L470.6 968.0A28 28 0 0 1 443.3 937.5Z"/></svg>';

  let conversation = localStorage.getItem(KEY);
  if (!conversation) {
    conversation = crypto.randomUUID();
    localStorage.setItem(KEY, conversation);
  }

  root.innerHTML = `
    <section class="cf-panel" role="dialog" aria-modal="false" hidden>
      <header class="cf-header">
        <img class="cf-avatar" alt="" hidden>
        <div class="cf-heading"><p class="cf-title"></p><p class="cf-subtitle"></p></div>
        <button type="button" class="cf-close" aria-label="Close chat">${svg(CLOSE)}</button>
      </header>
      <div class="cf-log" role="log" aria-live="polite"></div>
      <form class="cf-form">
        <textarea class="cf-input" name="body" rows="1" maxlength="2000" required></textarea>
        <button type="submit" class="cf-send" disabled></button>
      </form>
      <div class="cf-footer"></div>
    </section>
    <button type="button" class="cf-launcher" aria-expanded="false">
      ${ICONS[cfg.launcherIcon] ? svg(ICONS[cfg.launcherIcon], "cf-icon-open") : MARK}${svg(CLOSE, "cf-icon-close")}
      <span class="cf-launcher-label"></span>
      <span class="cf-unread" hidden></span>
    </button>`;

  const $ = (sel) => root.querySelector(sel);
  const panel = $(".cf-panel");
  const log = $(".cf-log");
  const form = $(".cf-form");
  const input = $(".cf-input");
  const send = $(".cf-send");
  const launcher = $(".cf-launcher");
  const unread = $(".cf-unread");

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
  let after = 0;
  let unreadCount = 0;
  let timer = 0;
  let greeted = false;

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

  function greet() {
    if (greeted || !cfg.greeting) return;
    greeted = true;
    log.prepend(add("agent", cfg.greeting));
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

  async function poll() {
    try {
      const res = await fetch(`${cfg.endpoint}?conversation=${conversation}&after=${after}`);
      if (!res.ok) return;
      const { messages } = await res.json();
      const first = after === 0;
      let replies = 0;
      for (const m of messages) {
        // own messages are already shown optimistically: claim that element instead of adding a copy
        const mine =
          m.sender === "visitor" &&
          (log.querySelector(`[data-id="${m.id}"]`) ||
            [...log.querySelectorAll(".cf-visitor:not([data-id])")].find((x) => x.firstChild.textContent === m.body));
        if (mine) mine.dataset.id = m.id;
        else add(m.sender, m.body, m.createdAt);
        if (m.sender === "agent") replies++;
        after = m.id;
      }
      if (!first && replies) {
        if (panel.hidden) setUnread(unreadCount + replies);
        ding();
      }
    } catch {}
  }

  function schedule() {
    clearTimeout(timer);
    const hasHistory = after > 0;
    if (panel.hidden && !hasHistory) return; // no conversation yet, nothing to wait for
    timer = setTimeout(async () => {
      if (!document.hidden) await poll();
      schedule();
    }, panel.hidden ? IDLE_POLL_MS : OPEN_POLL_MS);
  }

  function toggle(open) {
    panel.hidden = !open;
    root.classList.toggle("cf-open", open);
    launcher.setAttribute("aria-expanded", String(open));
    if (open) {
      greet();
      setUnread(0);
      void poll();
      input.focus();
    } else {
      launcher.focus();
    }
    schedule();
  }

  launcher.addEventListener("click", () => toggle(panel.hidden));
  $(".cf-close").addEventListener("click", () => toggle(false));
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
      el.querySelector(".cf-meta").textContent = "Message not sent. Check your connection and try again.";
      return;
    }
    const { message } = await res.json();
    el.dataset.id = message.id;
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
