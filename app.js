const FEED_API = "https://pdhdzilewcizrnidstln.supabase.co/functions/v1/morgenbrief-feed";
const PREVIEW_COUNT = 5;

const BUILTIN_TOPICS = [
  { id: "wirtschaft", name: "Wirtschaft, Finanzen & Trading", shortName: "Wirtschaft" },
  { id: "tech", name: "KI, Tech & E-Commerce", shortName: "Tech" },
  { id: "nachrichten", name: "Aktuelle Nachrichten (DE & Welt)", shortName: "Nachrichten" },
  { id: "mode", name: "Mode & Style", shortName: "Mode" },
  { id: "fitness", name: "Fitness & Ernährung", shortName: "Fitness" },
];

const WEEKDAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const MONTHS = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];

const KEYS = {
  prefs: "morgenbrief:v1:prefs",
  bookmarks: "morgenbrief:v1:bookmarks",
  edition: "morgenbrief:v1:edition",
  theme: "morgenbrief:v1:theme",
  customFeeds: "morgenbrief:v1:custom-feeds",
};

const state = {
  now: new Date(),
  prefs: { enabledTopicIds: BUILTIN_TOPICS.map((topic) => topic.id), customTopics: [] },
  bookmarks: [],
  edition: null,
  customFeeds: {},
  filter: "alle",
  expanded: {},
  theme: "system",
  sheetOpen: false,
  loading: true,
  refreshing: false,
  offline: false,
  fromCache: false,
  error: null,
  customName: "",
  customUrl: "",
  customError: null,
};

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function loadPrefs() {
  const prefs = readJson(KEYS.prefs, state.prefs);
  const enabled = Array.isArray(prefs.enabledTopicIds) ? prefs.enabledTopicIds : state.prefs.enabledTopicIds;
  return {
    enabledTopicIds: enabled.length ? enabled : BUILTIN_TOPICS.map((topic) => topic.id),
    customTopics: Array.isArray(prefs.customTopics) ? prefs.customTopics : [],
  };
}

function applyTheme(preference) {
  const dark =
    preference === "dark" ||
    (preference === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

function greetingForHour(hour) {
  if (hour < 11) return "Guten Morgen";
  if (hour < 18) return "Guten Tag";
  return "Guten Abend";
}

function formatGermanDate(date) {
  return `${WEEKDAYS[date.getDay()]}, ${date.getDate()}. ${MONTHS[date.getMonth()]}`;
}

function formatStand(date) {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `Stand: ${hh}:${mm} Uhr`;
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function formatArticleTime(iso, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diffMin = Math.round((now.getTime() - date.getTime()) / 60000);
  if (diffMin >= 0 && diffMin < 60) return diffMin <= 1 ? "Gerade eben" : `Vor ${diffMin} Min.`;
  const diffHours = Math.round(diffMin / 60);
  if (diffMin >= 60 && diffHours < 6 && sameDay(date, now)) return `Vor ${diffHours} Std.`;
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  if (sameDay(date, now)) return `Heute, ${hh}:${mm}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return `Gestern, ${hh}:${mm}`;
  return `${date.getDate()}. ${MONTHS[date.getMonth()].slice(0, 3)}.`;
}

function meldungenLabel(count) {
  return count === 1 ? "1 Meldung" : `${count} Meldungen`;
}

function topicTitle(id) {
  const builtin = BUILTIN_TOPICS.find((topic) => topic.id === id);
  if (builtin) return builtin.name;
  return state.prefs.customTopics.find((topic) => topic.id === id)?.name ?? id;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "#";
  } catch {
    return "#";
  }
}

function enabledBuiltin() {
  return BUILTIN_TOPICS.filter((topic) => state.prefs.enabledTopicIds.includes(topic.id));
}

function enabledCustom() {
  return state.prefs.customTopics.filter((topic) => state.prefs.enabledTopicIds.includes(topic.id));
}

function sections() {
  const builtinSections = (state.edition?.topics ?? []).filter((topic) =>
    state.prefs.enabledTopicIds.includes(topic.id),
  );
  const customSections = enabledCustom().map((topic) => ({
    id: topic.id,
    name: topic.name,
    articles: state.customFeeds[topic.id] ?? [],
  }));
  return [...builtinSections, ...customSections];
}

function visibleArticles() {
  if (state.filter === "gespeichert") return state.bookmarks;
  if (state.filter === "alle") return sections().flatMap((section) => section.articles);
  return sections().find((section) => section.id === state.filter)?.articles ?? [];
}

async function loadCustomTopics(topics, refresh = false) {
  const entries = await Promise.all(
    topics.map(async (topic) => {
      try {
        const params = new URLSearchParams({
          customUrl: topic.url,
          topicId: topic.id,
          name: topic.name,
        });
        if (refresh) params.set("refresh", "1");
        const response = await fetch(`${FEED_API}?${params.toString()}`);
        if (!response.ok) return [topic.id, []];
        const data = await response.json();
        return [topic.id, data.articles ?? []];
      } catch {
        return [topic.id, []];
      }
    }),
  );
  state.customFeeds = Object.fromEntries(entries);
  writeJson(KEYS.customFeeds, state.customFeeds);
}

async function loadFeed(refresh = false) {
  state.error = null;
  if (refresh) state.refreshing = true;
  else state.loading = true;
  render();

  try {
    const response = await fetch(refresh ? `${FEED_API}?refresh=1` : FEED_API, { cache: "no-store" });
    if (!response.ok) throw new Error("feed");
    const data = await response.json();
    state.edition = data;
    writeJson(KEYS.edition, data);
    state.fromCache = false;
    state.offline = !navigator.onLine;
    state.now = new Date();
    await loadCustomTopics(loadPrefs().customTopics, refresh);
  } catch {
    const cached = readJson(KEYS.edition, null);
    if (cached) {
      state.edition = cached;
      state.fromCache = true;
      state.offline = true;
    } else {
      state.error = "Die Ausgabe konnte gerade nicht geladen werden.";
    }
  } finally {
    state.loading = false;
    state.refreshing = false;
    render();
  }
}

function toggleBookmark(article) {
  const exists = state.bookmarks.some((item) => item.id === article.id);
  state.bookmarks = exists
    ? state.bookmarks.filter((item) => item.id !== article.id)
    : [article, ...state.bookmarks];
  writeJson(KEYS.bookmarks, state.bookmarks);
  render();
}

function persistPrefs(next) {
  state.prefs = next;
  writeJson(KEYS.prefs, next);
}

const TOPIC_ICONS = {
  wirtschaft: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17l5-5 4 3 7-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 7h5v5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  tech: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  nachrichten: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3.5 12h17M12 3.5c2.6 2.6 2.6 14.4 0 17M12 3.5c-2.6 2.6-2.6 14.4 0 17" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  mode: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.2 5.6L20 11l-5.8 2.4L12 19l-2.2-5.6L4 11l5.8-2.4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  fitness: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
};
const DEFAULT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14v14H5z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 9h8M8 12h8M8 15h5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

function topicAccentId(id) {
  return TOPIC_ICONS[id] ? id : "custom";
}

function usefulSummary(article) {
  if (!article.summary) return false;
  const norm = (v) => String(v).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const t = norm(article.title), s = norm(article.summary);
  return !(s === t || (s.length < t.length * 1.25 && (t.startsWith(s) || s.startsWith(t))));
}

function fallbackHtml(topicId, label) {
  return '<div class="fallback" aria-hidden="true">' + (TOPIC_ICONS[topicId] || DEFAULT_ICON) + (label ? '<span>' + escapeHtml(label) + '</span>' : '') + '</div>';
}

function imageHtml(article, featured) {
  const img = article.image ? safeUrl(article.image) : "#";
  if (!article.image || img === "#") return fallbackHtml(article.topicId, featured ? article.source : "");
  return '<img src="' + escapeHtml(img) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />' + fallbackHtml(article.topicId, featured ? article.source : "");
}

function articleCard(article, featured = false) {
  const saved = state.bookmarks.some((item) => item.id === article.id);
  const hasImage = Boolean(article.image) && safeUrl(article.image) !== "#";
  return '<article class="card ' + (featured ? "card-featured" : "card-compact") + (hasImage ? " has-image" : " no-image") + '" data-topic="' + escapeHtml(topicAccentId(article.topicId)) + '">' +
    (featured ? '<a href="' + escapeHtml(safeUrl(article.url)) + '" target="_blank" rel="noopener noreferrer" class="media media-hero" tabindex="-1" aria-hidden="true">' + imageHtml(article, true) + '</a>' : '') +
    '<div class="card-body">' +
      '<a href="' + escapeHtml(safeUrl(article.url)) + '" target="_blank" rel="noopener noreferrer" class="card-link">' +
        '<div class="card-meta"><span class="source">' + escapeHtml(article.source) + '</span><span class="dot-sep">·</span><span>' + escapeHtml(formatArticleTime(article.publishedAt, state.now)) + '</span></div>' +
        '<h3>' + escapeHtml(article.title) + '</h3>' +
        (usefulSummary(article) ? '<p>' + escapeHtml(article.summary) + '</p>' : '') +
      '</a>' +
      '<button type="button" class="save-btn' + (saved ? " saved" : "") + '" data-bookmark="' + escapeHtml(article.id) + '" aria-pressed="' + saved + '">' +
        (saved
          ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v17l-6-4-6 4z" fill="currentColor"/></svg>Gemerkt'
          : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v17l-6-4-6 4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>Merken') +
      '</button>' +
    '</div>' +
    (!featured ? '<a href="' + escapeHtml(safeUrl(article.url)) + '" target="_blank" rel="noopener noreferrer" class="media media-thumb" tabindex="-1" aria-hidden="true">' + imageHtml(article, false) + '</a>' : '') +
  '</article>';
}

function __unused_articleCard(article) {
  const saved = state.bookmarks.some((item) => item.id === article.id);
  return `
    <article class="card">
      <a href="${escapeHtml(safeUrl(article.url))}" target="_blank" rel="noopener noreferrer" class="card-link">
        <div class="card-meta">
          <span class="source">${escapeHtml(article.source)}</span>
          <span>${escapeHtml(formatArticleTime(article.publishedAt, state.now))}</span>
        </div>
        <h3>${escapeHtml(article.title)}</h3>
        ${article.summary ? `<p>${escapeHtml(article.summary)}</p>` : ""}
      </a>
      <button type="button" class="save-btn${saved ? " saved" : ""}" data-bookmark="${escapeHtml(article.id)}" aria-pressed="${saved}">
        ${saved ? "Gemerkt" : "Merken"}
      </button>
    </article>
  `;
}

function renderSheet() {
  if (!state.sheetOpen) return "";
  const builtinRows = BUILTIN_TOPICS.map((topic) => {
    const on = state.prefs.enabledTopicIds.includes(topic.id);
    return `
      <li>
        <div><strong>${escapeHtml(topic.name)}</strong></div>
        <button type="button" class="switch${on ? " on" : ""}" data-toggle-topic="${escapeHtml(topic.id)}" aria-pressed="${on}"><span></span></button>
      </li>
    `;
  }).join("");
  const customRows = state.prefs.customTopics.map((topic) => {
    const on = state.prefs.enabledTopicIds.includes(topic.id);
    return `
      <li>
        <div>
          <strong>${escapeHtml(topic.name)}</strong>
          <small>${escapeHtml(topic.url)}</small>
        </div>
        <div class="custom-actions">
          <button type="button" class="switch${on ? " on" : ""}" data-toggle-topic="${escapeHtml(topic.id)}" aria-pressed="${on}"><span></span></button>
          <button type="button" class="text-btn danger" data-remove-topic="${escapeHtml(topic.id)}">Entfernen</button>
        </div>
      </li>
    `;
  }).join("");

  return `
    <div class="sheet-backdrop" data-close-sheet="1">
      <div class="sheet" role="dialog" aria-labelledby="themen-title">
        <div class="sheet-handle"></div>
        <div class="sheet-head">
          <h2 id="themen-title">Themen verwalten</h2>
          <button type="button" class="text-btn" data-close-sheet="1">Fertig</button>
        </div>
        <ul class="topic-toggles">${builtinRows}${customRows}</ul>
        <form class="custom-form" id="custom-form">
          <h3>Eigenes Thema</h3>
          <label>Name
            <input name="name" value="${escapeHtml(state.customName)}" placeholder="z. B. Wissenschaft" autocomplete="off" />
          </label>
          <label>RSS-Feed-URL
            <input name="url" value="${escapeHtml(state.customUrl)}" placeholder="https://…" inputmode="url" autocomplete="off" />
          </label>
          ${state.customError ? `<p class="form-error">${escapeHtml(state.customError)}</p>` : ""}
          <button type="submit" class="manage-btn">Thema hinzufügen</button>
        </form>
        <div class="theme-row">
          <span>Erscheinungsbild</span>
          <div class="theme-choices">
            ${["system", "light", "dark"].map((value) => `
              <button type="button" class="pill${state.theme === value ? " active" : ""}" data-theme-choice="${value}">
                ${value === "system" ? "System" : value === "light" ? "Hell" : "Dunkel"}
              </button>
            `).join("")}
          </div>
        </div>
      </div>
    </div>
  `;
}

function render() {
  const standDate = state.edition ? new Date(state.edition.generatedAt) : state.now;
  const showOfflineHint = state.offline || state.fromCache;
  const dark = document.documentElement.dataset.theme === "dark";
  const currentSections = sections();
  const articles = visibleArticles();

  const pills = [
    `<button type="button" class="pill${state.filter === "alle" ? " active" : ""}" data-filter="alle">Alle</button>`,
    `<button type="button" class="pill${state.filter === "gespeichert" ? " active" : ""}" data-filter="gespeichert">Gespeichert${
      state.bookmarks.length ? `<span class="badge">${state.bookmarks.length}</span>` : ""
    }</button>`,
    ...enabledBuiltin().map((topic) =>
      `<button type="button" class="pill${state.filter === topic.id ? " active" : ""}" data-filter="${topic.id}">${escapeHtml(topic.shortName)}</button>`
    ),
    ...enabledCustom().map((topic) =>
      `<button type="button" class="pill${state.filter === topic.id ? " active" : ""}" data-filter="${escapeHtml(topic.id)}">${escapeHtml(topic.name)}</button>`
    ),
  ].join("");

  let main = "";
  if (state.loading && !state.edition) {
    main += `<p class="status">Die Morgenausgabe wird zusammengestellt …</p>`;
  }
  if (state.error && !state.edition) {
    main += `<p class="status error">${escapeHtml(state.error)}</p>`;
  }

  if (state.filter === "alle") {
    main += currentSections.map((section) => {
      const open = Boolean(state.expanded[section.id]);
      const shown = open ? section.articles : section.articles.slice(0, PREVIEW_COUNT);
      return `
        <section class="topic-section" data-topic="${escapeHtml(topicAccentId(section.id))}">
          <div class="section-head">
            <h2>${escapeHtml(topicTitle(section.id))}</h2>
            <span>${meldungenLabel(section.articles.length)}</span>
          </div>
          ${shown.length ? shown.map((art, i) => articleCard(art, i === 0)).join("") : `<p class="empty">Für dieses Thema liegen gerade keine Meldungen vor.</p>`}
          ${section.articles.length > PREVIEW_COUNT
            ? `<button type="button" class="more-btn" data-expand="${escapeHtml(section.id)}">${open ? "Weniger anzeigen" : "Mehr anzeigen"}</button>`
            : ""}
        </section>
      `;
    }).join("");
  } else {
    main += `
      <section class="topic-section" data-topic="${state.filter === "gespeichert" ? "saved" : escapeHtml(topicAccentId(state.filter))}">
        <div class="section-head">
          <h2>${state.filter === "gespeichert" ? "Gespeichert" : escapeHtml(topicTitle(state.filter))}</h2>
          <span>${meldungenLabel(articles.length)}</span>
        </div>
        ${articles.length
          ? articles.map((art, i) => articleCard(art, i === 0 && state.filter !== "gespeichert")).join("")
          : `<p class="empty">${
              state.filter === "gespeichert"
                ? "Noch nichts gemerkt. Tippe bei einem Artikel auf „Merken“."
                : "Für dieses Thema liegen gerade keine Meldungen vor."
            }</p>`}
      </section>
    `;
  }

  document.getElementById("app").innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand"><span class="brand-mark" aria-hidden="true"></span><span class="kicker">Morgenbrief</span></div>
        <div class="masthead-actions">
          <button type="button" class="icon-btn" data-refresh="1" aria-label="Ausgabe aktualisieren" ${state.refreshing ? "disabled" : ""}>
            <svg class="${state.refreshing ? "spin" : ""}" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 12a8 8 0 1 1-2.2-5.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"></path>
              <path d="M20 5v5h-5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"></path>
            </svg>
          </button>
          <button type="button" class="icon-btn" data-toggle-theme="1" aria-label="${dark ? "Helles Design" : "Dunkles Design"}">
            ${dark
              ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.6" fill="none" stroke="currentColor" stroke-width="1.9"></circle><path d="M12 3.5v1.8M12 18.7v1.8M3.5 12h1.8M18.7 12h1.8M6 6l1.3 1.3M16.7 16.7 18 18M18 6l-1.3 1.3M7.3 16.7 6 18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"></path></svg>'
              : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 4.5A7.5 7.5 0 1 0 19 15.2 6 6 0 0 1 15.5 4.5Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"></path></svg>'}
          </button>
          <button type="button" class="icon-btn" data-open-sheet="1" aria-label="Themen verwalten">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><circle cx="16" cy="7" r="2.2" fill="none" stroke="currentColor" stroke-width="1.9"/><circle cx="8" cy="17" r="2.2" fill="none" stroke="currentColor" stroke-width="1.9"/></svg>
          </button>
        </div>
      </header>
      <div class="hero">
        <p class="date-line">${formatGermanDate(state.now)}</p>
        <h1>${greetingForHour(state.now.getHours())}</h1>
        <div class="stand-row">
          <p class="stand">${formatStand(standDate)}</p>
          ${showOfflineHint ? '<span class="offline-hint">Offline-Ausgabe</span>' : ""}
        </div>
      </div>
      <nav class="pills" aria-label="Themenfilter">${pills}</nav>
      <main class="edition">${main}</main>
      <footer class="app-footer">
        <button type="button" class="manage-btn" data-open-sheet="1">Themen verwalten</button>
        <p>Zum Home-Bildschirm: Teilen → Zum Home-Bildschirm</p>
      </footer>
      ${renderSheet()}
    </div>
  `;
}

function findArticle(id) {
  const pools = [
    state.bookmarks,
    ...(state.edition?.topics ?? []).map((topic) => topic.articles),
    ...Object.values(state.customFeeds),
  ];
  for (const pool of pools) {
    const match = pool.find((article) => article.id === id);
    if (match) return match;
  }
  return null;
}

document.addEventListener("click", (event) => {
  const target = event.target.closest("button, [data-close-sheet]");
  if (!target) return;

  if (target.dataset.closeSheet && (target.classList.contains("sheet-backdrop") || target.dataset.closeSheet)) {
    if (target.classList.contains("sheet-backdrop") && event.target !== target) return;
    state.sheetOpen = false;
    render();
    return;
  }
  if (target.dataset.refresh) {
    void loadFeed(true);
    return;
  }
  if (target.dataset.toggleTheme) {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    state.theme = next;
    writeJson(KEYS.theme, next);
    applyTheme(next);
    render();
    return;
  }
  if (target.dataset.filter) {
    state.filter = target.dataset.filter;
    render();
    return;
  }
  if (target.dataset.expand) {
    state.expanded[target.dataset.expand] = !state.expanded[target.dataset.expand];
    render();
    return;
  }
  if (target.dataset.bookmark) {
    const article = findArticle(target.dataset.bookmark);
    if (article) toggleBookmark(article);
    return;
  }
  if (target.dataset.openSheet) {
    state.sheetOpen = true;
    render();
    return;
  }
  if (target.dataset.toggleTopic) {
    const id = target.dataset.toggleTopic;
    const enabled = state.prefs.enabledTopicIds.includes(id);
    const enabledTopicIds = enabled
      ? state.prefs.enabledTopicIds.filter((topicId) => topicId !== id)
      : [...state.prefs.enabledTopicIds, id];
    persistPrefs({ ...state.prefs, enabledTopicIds });
    if (enabled && state.filter === id) state.filter = "alle";
    render();
    return;
  }
  if (target.dataset.removeTopic) {
    const id = target.dataset.removeTopic;
    persistPrefs({
      customTopics: state.prefs.customTopics.filter((topic) => topic.id !== id),
      enabledTopicIds: state.prefs.enabledTopicIds.filter((topicId) => topicId !== id),
    });
    delete state.customFeeds[id];
    writeJson(KEYS.customFeeds, state.customFeeds);
    if (state.filter === id) state.filter = "alle";
    render();
    return;
  }
  if (target.dataset.themeChoice) {
    state.theme = target.dataset.themeChoice;
    writeJson(KEYS.theme, state.theme);
    applyTheme(state.theme);
    render();
  }
});

document.addEventListener("submit", async (event) => {
  if (event.target.id !== "custom-form") return;
  event.preventDefault();
  const form = event.target;
  const name = form.name.value.trim();
  const url = form.url.value.trim();
  state.customName = name;
  state.customUrl = url;
  state.customError = null;
  if (!name || !url) {
    state.customError = "Bitte Name und Feed-Adresse angeben.";
    render();
    return;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      state.customError = "Bitte eine http- oder https-Adresse verwenden.";
      render();
      return;
    }
  } catch {
    state.customError = "Die Feed-Adresse ist ungültig.";
    render();
    return;
  }
  const topic = { id: `custom-${Date.now()}`, name, url };
  persistPrefs({
    customTopics: [...state.prefs.customTopics, topic],
    enabledTopicIds: [...state.prefs.enabledTopicIds, topic.id],
  });
  state.customName = "";
  state.customUrl = "";
  render();
  await loadCustomTopics(state.prefs.customTopics, true);
  render();
});

document.addEventListener("input", (event) => {
  if (event.target.closest("#custom-form")) {
    if (event.target.name === "name") state.customName = event.target.value;
    if (event.target.name === "url") state.customUrl = event.target.value;
  }
});

document.addEventListener("error", (event) => {
  const el = event.target;
  if (el && el.tagName === "IMG" && el.closest(".media")) {
    el.closest(".media").classList.add("is-fallback");
    el.remove();
  }
}, true);

function boot() {
  state.prefs = loadPrefs();
  state.bookmarks = readJson(KEYS.bookmarks, []);
  state.theme = readJson(KEYS.theme, "system");
  applyTheme(state.theme);
  const cached = readJson(KEYS.edition, null);
  if (cached) {
    state.edition = cached;
    state.fromCache = true;
    state.loading = false;
  }
  state.customFeeds = readJson(KEYS.customFeeds, {});
  state.offline = !navigator.onLine;
  render();
  void loadFeed(false);

  window.addEventListener("online", () => {
    state.offline = false;
    void loadFeed(true);
  });
  window.addEventListener("offline", () => {
    state.offline = true;
    render();
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (readJson(KEYS.theme, "system") === "system") {
      applyTheme("system");
      render();
    }
  });
  window.setInterval(() => {
    state.now = new Date();
    if (!state.sheetOpen) render();
  }, 30000);

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
  }
}

boot();
