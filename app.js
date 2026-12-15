// Hockey sign-ups: reads the booking repo's data/ files through the GitHub API and
// saves picks by starting the repo's "Save selections" workflow.
// The access key arrives once in the link (#key=...) and is kept on this device.
(() => {
  const C = window.HOCKEY_CONFIG;
  const API = `https://api.github.com/repos/${C.owner}/${C.repo}`;
  const $ = (id) => document.getElementById(id);
  const PENDING_MS = 4 * 60 * 1000; // trust local picks this long while the save runs

  // ---------- key ----------
  const hashKey = new URLSearchParams(location.hash.slice(1)).get("key");
  if (hashKey) {
    localStorage.setItem("hockeyKey", hashKey);
    history.replaceState(null, "", location.pathname + location.search);
  }
  const KEY = localStorage.getItem("hockeyKey");

  // ---------- GitHub ----------
  async function gh(path, opts = {}) {
    const res = await fetch(`${API}${path}`, {
      ...opts,
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${KEY}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(opts.headers || {}),
      },
    });
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      throw Object.assign(new Error("key"), { auth: true });
    }
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    return res.status === 204 ? null : res;
  }
  const readData = async (name) =>
    (await gh(`/contents/data/${name}?ref=${C.branch}`, { headers: { Accept: "application/vnd.github.raw+json" } })).json();
  const dispatch = (workflow, inputs) =>
    gh(`/actions/workflows/${workflow}/dispatches`, { method: "POST", body: JSON.stringify({ ref: C.branch, inputs }) });

  // ---------- state ----------
  let schedule = { games: [] };
  let wanted = { games: [], weekly: [] };
  let results = {};

  function effectiveWanted() {
    const p = JSON.parse(localStorage.getItem("hockeyPending") || "null");
    if (p && Date.now() - p.at < PENDING_MS && (!wanted.updatedAt || Date.parse(wanted.updatedAt) < p.at)) return p.wanted;
    localStorage.removeItem("hockeyPending");
    return wanted;
  }

  // ---------- dates ----------
  const tz = C.timezone;
  const dayOf = (date) => new Date(`${date}T12:00:00Z`);
  const weekdayNum = (date) => ((dayOf(date).getUTCDay() + 6) % 7) + 1; // Mon=1..Sun=7
  const dayName = (date) => dayOf(date).toLocaleDateString("en-CA", { weekday: "long", timeZone: "UTC" });
  const longDay = (date) => dayOf(date).toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  const shortDay = (date) => dayOf(date).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const time12 = (hhmm) => {
    if (!hhmm) return "";
    const [h, m] = hhmm.split(":").map(Number);
    return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  };
  const when = (iso) =>
    new Date(iso).toLocaleString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const todayISO = () => new Date().toLocaleDateString("en-CA", { timeZone: tz });

  // ---------- rules ----------
  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  const weeklyRuleFor = (w, g) =>
    w.weekly.find((r) => r.weekday === weekdayNum(g.date) && r.start === g.start && norm(r.title) === norm(g.title) && (!r.location || norm(r.location) === norm(g.location)));
  const isPicked = (w, g) => w.games.some((x) => x.key === g.key);

  function statusOf(g, w) {
    const r = results[g.key];
    if (r?.status === "booked") return { cls: "ok", text: "✅ You're registered" };
    const wantedNow = isPicked(w, g) || weeklyRuleFor(w, g);
    if (!wantedNow) return null;
    if (r?.status === "conflict") return { cls: "warn", text: "📅 Already booked into another game at that time" };
    if (r?.status === "full") return { cls: "bad", text: "❌ It filled up before we got in" };
    if (r?.status === "needs-payment") return { cls: "warn", text: "⚠️ Checkout asked for payment. Please book this one yourself." };
    if (r?.status === "not-found") return { cls: "warn", text: "⚠️ This game was removed from the schedule" };
    if (r?.status === "error") {
      return (r.attempts || 0) >= 3
        ? { cls: "warn", text: "⚠️ We couldn't book this one. Please check the rec site." }
        : { cls: "warn", text: "⚠️ First try didn't work, trying again" };
    }
    if (g.opensAt && Date.parse(g.opensAt) > Date.now()) return { cls: "info", text: `⏰ We'll sign you up ${when(g.opensAt)}` };
    return { cls: "info", text: "⏳ Signing you up…" };
  }

  // ---------- render ----------
  function render() {
    const w = effectiveWanted();
    const today = todayISO();
    const games = (schedule.games || []).filter((g) => g.date >= today);

    // Your games
    const mine = games.filter((g) => isPicked(w, g) || weeklyRuleFor(w, g) || results[g.key]?.status === "booked");
    const mineList = $("mine-list");
    mineList.innerHTML = "";
    if (!mine.length) {
      mineList.innerHTML = `<li class="empty">No games picked yet. Choose some below.</li>`;
    }
    for (const g of mine) {
      const s = statusOf(g, w) || { cls: "info", text: "" };
      const li = document.createElement("li");
      li.className = `mine-item ${s.cls}`;
      li.innerHTML = `<div class="mine-when"><strong>${shortDay(g.date)}</strong> · ${time12(g.start)}</div>
        <div class="mine-what">${esc(g.title)}<span class="muted"> · ${esc(g.location)}</span></div>
        <div class="mine-status">${esc(s.text)}</div>`;
      mineList.appendChild(li);
    }
    const ruleNote = w.weekly.length
      ? `<li class="rules">🔁 Every week: ${w.weekly.map((r) => `${dayName(nextDateFor(r.weekday))}s at ${time12(r.start)}`).join(", ")}</li>`
      : "";
    mineList.insertAdjacentHTML("beforeend", ruleNote);

    // All games by day
    const days = $("days");
    days.innerHTML = "";
    if (!games.length) days.innerHTML = `<p class="empty">No hockey games listed yet. Tap "Check for new games", then come back in a few minutes.</p>`;
    const byDay = new Map();
    for (const g of games) (byDay.get(g.date) || byDay.set(g.date, []).get(g.date)).push(g);
    for (const [date, list] of byDay) {
      const sec = document.createElement("section");
      sec.className = "day";
      sec.innerHTML = `<h3>${longDay(date)}</h3>`;
      for (const g of list) sec.appendChild(card(g, w));
      days.appendChild(sec);
    }
    $("updated").textContent = schedule.updatedAt ? `Games list last checked ${when(schedule.updatedAt)}.` : "";
  }

  function nextDateFor(weekday) {
    const d = new Date(`${todayISO()}T12:00:00Z`);
    while (((d.getUTCDay() + 6) % 7) + 1 !== weekday) d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }

  function card(g, w) {
    const el = document.createElement("article");
    const picked = isPicked(w, g);
    const rule = weeklyRuleFor(w, g);
    const r = results[g.key];
    const booked = r?.status === "booked";
    const s = statusOf(g, w);
    el.className = `game${picked || rule || booked ? " on" : ""}`;
    el.innerHTML = `
      <div class="game-main">
        <div class="game-time">${time12(g.start)}${g.end ? `<span class="muted"> – ${time12(g.end)}</span>` : ""}</div>
        <div class="game-title">${esc(g.title)}</div>
        <div class="game-meta muted">${esc(g.location)}${g.spots ? ` · ${esc(g.spots)}` : ""}</div>
        ${s ? `<div class="game-status ${s.cls}">${esc(s.text)}</div>` : ""}
      </div>
      <div class="game-actions"></div>`;
    const actions = el.querySelector(".game-actions");
    if (booked) {
      actions.innerHTML = `<span class="pill ok">Registered</span>`;
    } else if (rule) {
      actions.append(button(`Stop every ${dayName(g.date)}`, "secondary", () => toggleWeekly(g, false)));
    } else {
      actions.append(
        picked
          ? button("✓ Signed up · Undo", "secondary", () => togglePick(g, false))
          : button("Sign me up", "primary", () => togglePick(g, true)),
      );
      actions.append(button(`Every ${dayName(g.date)}`, "ghost", () => toggleWeekly(g, true)));
    }
    return el;
  }

  function button(label, kind, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `btn ${kind}`;
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ---------- actions ----------
  const pick = (g) => ({ key: g.key, eventId: g.eventId, calendarId: g.calendarId, widgetId: g.widgetId, title: g.title, date: g.date, start: g.start, location: g.location });

  async function save(next, message) {
    localStorage.setItem("hockeyPending", JSON.stringify({ at: Date.now(), wanted: next }));
    render();
    try {
      await dispatch("save.yml", { wanted: JSON.stringify({ sentAt: Date.now(), games: next.games, weekly: next.weekly }) });
      notice(message, "ok");
    } catch (e) {
      localStorage.removeItem("hockeyPending");
      render();
      notice(e.auth ? "Your link has stopped working. Please ask for a new one." : "Couldn't save just now. Please try again in a minute.", "bad");
    }
  }

  function togglePick(g, on) {
    const w = structuredClone(effectiveWanted());
    w.games = w.games.filter((x) => x.key !== g.key);
    if (on) w.games.push(pick(g));
    save(w, on ? `Got it. We'll sign you up for ${shortDay(g.date)} at ${time12(g.start)}.` : "Okay, that game is removed.");
  }

  function toggleWeekly(g, on) {
    const w = structuredClone(effectiveWanted());
    const day = weekdayNum(g.date);
    w.weekly = w.weekly.filter((r) => !(r.weekday === day && r.start === g.start && norm(r.title) === norm(g.title)));
    if (on) w.weekly.push({ weekday: day, start: g.start, title: g.title, location: g.location });
    else w.games = w.games.filter((x) => !(weekdayNum(x.date) === day && x.start === g.start && norm(x.title) === norm(g.title)));
    save(w, on ? `Great. We'll sign you up every ${dayName(g.date)} at ${time12(g.start)}.` : `Okay, no more automatic ${dayName(g.date)} games.`);
  }

  let noticeTimer;
  function notice(text, kind) {
    const n = $("notice");
    n.textContent = text;
    n.className = `notice ${kind}`;
    n.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (n.hidden = true), 8000);
  }

  $("refresh").addEventListener("click", async () => {
    try {
      await dispatch("refresh.yml", {});
      notice("Checking the rec site for new games. This takes about 2 minutes.", "ok");
      setTimeout(load, 150_000);
    } catch (e) {
      notice("Couldn't start the check. Please try again later.", "bad");
    }
  });

  // ---------- load ----------
  async function load() {
    try {
      [schedule, wanted, results] = await Promise.all([readData("schedule.json"), readData("wanted.json"), readData("results.json")]);
      wanted.games ||= [];
      wanted.weekly ||= [];
      $("loading").hidden = true;
      $("mine").hidden = $("all").hidden = false;
      render();
    } catch (e) {
      $("loading").hidden = true;
      if (e.auth) {
        $("setup").hidden = false;
      } else {
        notice("Couldn't load the games right now. Please try again shortly.", "bad");
      }
    }
  }

  $("phone").textContent = C.helpPhone;
  $("phone").href = `tel:${C.helpPhone.replace(/\D/g, "")}`;

  if (window.HOCKEY_DEMO) {
    ({ schedule, wanted, results } = window.HOCKEY_DEMO);
    $("loading").hidden = true;
    $("mine").hidden = $("all").hidden = false;
    render();
  } else if (!KEY) {
    $("loading").hidden = true;
    $("setup").hidden = false;
  } else {
    load();
    setInterval(load, 60_000);
  }
})();
