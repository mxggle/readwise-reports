"use strict";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const TOKEN = $('meta[name="panel-token"]').content;
const PAGE_SIZE = 30;
const state = { sources: [], catalog: [], items: [], total: 0, view: "all", sourceId: "", category: "", q: "", unread: false, offset: 0, selectedId: null, entry: null, listRequest: 0, detailRequest: 0, refreshing: false };

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = String(text);
  return element;
}

function button(text, className, action) {
  const element = node("button", className, text);
  element.type = "button";
  element.addEventListener("click", action);
  return element;
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function externalLink(text, url, className) {
  const href = safeUrl(url);
  if (!href) return node("span", className, text);
  const link = node("a", className, text);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function dateText(value, full = false) {
  const date = value && new Date(value);
  if (!date || Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, full ? { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric" }).format(date);
}

function sourceName(id) { return state.sources.find(source => source.id === id)?.title || "Source"; }

async function api(path, { method = "GET", body } = {}) {
  const headers = { accept: "application/json" };
  if (method !== "GET") headers["x-panel-token"] = TOKEN;
  if (body !== undefined) headers["content-type"] = "application/json";
  let response;
  try { response = await fetch(`/api/hub${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new Error("Cannot reach your local Reading Hub. Check that the server is running."); }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success) throw new Error(result?.error || `Request failed (${response.status}). Please try again.`);
  return result.data;
}

function toast(message, error = false) {
  const item = node("div", `toast${error ? " error" : ""}`, message);
  $("#toasts").append(item);
  setTimeout(() => item.remove(), error ? 8500 : 4500);
}

function errorMessage(error) { return error instanceof Error ? error.message : String(error); }

function setBusy(element, busy, label) {
  element.disabled = busy;
  if (busy) element.dataset.originalLabel = element.textContent;
  element.textContent = busy ? label : element.dataset.originalLabel || element.textContent;
}

function openMenu(open) {
  const wasOpen = $("#sidebar").classList.contains("mobile-open");
  $("#sidebar").classList.toggle("mobile-open", open);
  $("#menu-scrim").hidden = !open;
  $(".main-pane").inert = open;
  $("#open-menu").setAttribute("aria-expanded", String(open));
  if (open) $("#close-menu").focus();
  else if (wasOpen) $("#open-menu").focus();
}

function updateHeading() {
  const titles = { all: "All subscriptions", today: "A fresh perspective", saved: "Saved for later" };
  const descriptions = { all: "Every story from the sources you choose.", today: "Today’s stories, gathered in one place.", saved: "Good reads waiting for the right moment." };
  $("#view-title").textContent = state.sourceId ? sourceName(state.sourceId) : titles[state.view];
  $("#view-description").textContent = state.sourceId ? "Every story from this subscription, at your own pace." : descriptions[state.view];
  $$('[data-view]').forEach(item => {
    const active = item.dataset.view === state.view && !state.sourceId;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current");
  });
  $$(".source-nav-item").forEach(item => {
    const active = item.dataset.sourceId === state.sourceId;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current");
  });
}

function chooseView(view, sourceId = "") {
  state.view = view;
  state.sourceId = sourceId;
  state.offset = 0;
  state.category = "";
  $("#category").value = "";
  updateHeading();
  openMenu(false);
  closeReader();
  loadEntries();
}

async function loadSources() {
  state.sources = await api("/sources");
  renderSourceNav();
  renderManage();
  renderCatalog();
  updateHeading();
  $("#connection-status").textContent = "Local library";
  $("#connection-status").classList.add("connected");
}

function renderSourceNav() {
  const root = $("#source-nav");
  root.replaceChildren();
  if (!state.sources.length) root.append(node("p", "sidebar-hint", "A world of stories starts with your first source."));
  for (const source of state.sources) {
    const item = button("", "source-nav-item", () => chooseView("all", source.id));
    item.dataset.sourceId = source.id;
    const monogram = node("span", "source-monogram", (source.title || "?").slice(0, 1).toUpperCase());
    monogram.setAttribute("aria-hidden", "true");
    const title = node("span", "source-nav-title", source.title);
    item.append(monogram, title);
    if (source.lastError) {
      const warning = node("span", "source-warning", "!");
      warning.title = source.lastError;
      warning.setAttribute("aria-label", "Last refresh failed");
      item.append(warning);
    } else if (!source.enabled) {
      const paused = node("span", "source-paused", "Ⅱ");
      paused.title = "Feed paused";
      item.append(paused);
    }
    if (source.unreadCount) item.append(node("span", "count", source.unreadCount));
    root.append(item);
  }
  const unread = state.sources.reduce((sum, source) => sum + source.unreadCount, 0);
  $("#all-count").textContent = unread || "";
  $("#source-count").textContent = state.sources.length;
  const categories = [...new Set(state.sources.map(source => source.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const select = $("#category");
  select.replaceChildren(new Option("All categories", ""), ...categories.map(category => new Option(category, category)));
  if (categories.includes(state.category)) select.value = state.category;
  else { state.category = ""; select.value = ""; }
  $("#category-options").replaceChildren(...categories.map(category => new Option(category, category)));
}

async function loadEntries() {
  const request = ++state.listRequest;
  $("#entry-list").setAttribute("aria-busy", "true");
  $("#result-count").textContent = "Loading stories…";
  $("#previous-page").disabled = true;
  $("#next-page").disabled = true;
  const query = new URLSearchParams({ view: state.view, limit: String(PAGE_SIZE), offset: String(state.offset) });
  for (const key of ["sourceId", "category", "q"]) if (state[key]) query.set(key, state[key]);
  if (state.unread) query.set("unread", "true");
  try {
    const result = await api(`/entries?${query}`);
    if (request !== state.listRequest) return;
    state.items = result.items;
    state.total = result.total;
    if (!result.items.length && result.total > 0 && state.offset >= result.total) {
      state.offset = Math.floor((result.total - 1) / PAGE_SIZE) * PAGE_SIZE;
      return loadEntries();
    }
    renderEntries();
  } catch (error) {
    if (request !== state.listRequest) return;
    $("#entry-list").replaceChildren(emptyState("Couldn’t load your library", errorMessage(error), "Try again", loadEntries));
    $("#result-count").textContent = "Unable to load";
    $("#pagination").hidden = true;
  } finally { if (request === state.listRequest) $("#entry-list").setAttribute("aria-busy", "false"); }
}

function emptyState(title, description, actionLabel, action) {
  const root = node("div", "empty-state");
  root.append(node("span", "empty-symbol", "◌"), node("h3", "", title), node("p", "", description));
  if (actionLabel) root.append(button(actionLabel, "button secondary", action));
  return root;
}

function renderEntries() {
  const root = $("#entry-list");
  root.replaceChildren();
  $("#result-count").textContent = `${state.total.toLocaleString()} ${state.total === 1 ? "story" : "stories"}${state.unread ? " unread" : ""}`;
  if (!state.items.length) {
    const filtered = state.q || state.category || state.unread;
    if (filtered) root.append(emptyState("No matching stories", "Try a different search or clear your filters.", "Clear filters", clearFilters));
    else if (!state.sources.length) root.append(emptyState("Build your own reading corner", "Add your favorite feeds or explore a few starting points. Every story stays in your library.", "Explore sources", () => openSources("discover")));
    else if (state.view === "saved") root.append(emptyState("Keep something worth returning to", "Save any story with the bookmark button. You’ll find it here whenever you’re ready."));
    else root.append(emptyState(state.view === "today" ? "A quiet day so far" : "Ready for your first stories", "Refresh your feeds to bring new stories into your library.", "Refresh feeds", () => refreshFeeds()));
  }
  for (const entry of state.items) {
    const card = node("article", `entry-card${entry.read ? " is-read" : ""}${entry.id === state.selectedId ? " selected" : ""}`);
    card.dataset.entryId = entry.id;
    const open = button("", "entry-open", () => openEntry(entry.id));
    open.setAttribute("aria-label", `${entry.read ? "" : "Unread: "}${entry.title || "Untitled story"}`);
    if (entry.id === state.selectedId) open.setAttribute("aria-current", "true");
    const meta = node("div", "entry-meta");
    meta.append(node("span", "entry-source", entry.sourceTitle || sourceName(entry.sourceId)), node("span", "entry-date", dateText(entry.publishedAt || entry.ingestedAt)));
    const heading = node("h2", "entry-title", entry.title || "Untitled story");
    open.append(meta, heading);
    if (entry.contentText) open.append(node("p", "entry-preview", entry.contentText.slice(0, 220)));
    const bottom = node("div", "entry-bottom");
    bottom.append(node("span", "entry-category", entry.category || "Uncategorized"));
    const status = node("span", "entry-status", entry.read ? "Read" : "Unread");
    bottom.append(status);
    const save = button(entry.saved ? "◆" : "◇", `save-icon${entry.saved ? " saved" : ""}`, async () => {
      save.disabled = true;
      try { await updateEntry(entry.id, { saved: !entry.saved }); }
      catch (error) { toast(errorMessage(error), true); save.disabled = false; }
    });
    save.title = entry.saved ? "Remove from saved" : "Save for later";
    save.setAttribute("aria-label", `${entry.saved ? "Remove from saved" : "Save for later"}: ${entry.title}`);
    save.setAttribute("aria-pressed", String(entry.saved));
    bottom.append(save);
    card.append(open, bottom);
    root.append(card);
  }
  $("#pagination").hidden = state.total <= PAGE_SIZE;
  $("#previous-page").disabled = state.offset === 0;
  $("#next-page").disabled = state.offset + PAGE_SIZE >= state.total;
  $("#page-label").textContent = `${Math.floor(state.offset / PAGE_SIZE) + 1} / ${Math.max(1, Math.ceil(state.total / PAGE_SIZE))}`;
}

function clearFilters() {
  clearTimeout(searchTimer);
  state.q = "";
  state.category = "";
  state.unread = false;
  state.offset = 0;
  $("#search").value = "";
  $("#category").value = "";
  $("#unread").checked = false;
  loadEntries();
}

async function openEntry(id) {
  const request = ++state.detailRequest;
  state.selectedId = id;
  state.entry = null;
  $("#reader-placeholder").hidden = true;
  $("#reader-content").hidden = false;
  $("#reader").classList.add("is-open");
  $("#reader-content").replaceChildren(button("← Back to stories", "quiet reader-back", closeReader), node("p", "reader-loading", "Opening your story…"));
  renderEntries();
  try {
    const entry = await api(`/entries/${encodeURIComponent(id)}`);
    if (request !== state.detailRequest) return;
    state.entry = entry;
    renderReader();
    $(".article-title", $("#reader-content"))?.focus({ preventScroll: true });
    $("#reader").scrollTop = 0;
    if (!entry.read) {
      try { await updateEntry(id, { read: true }); }
      catch (error) { toast(`Story opened, but its reading state was not saved: ${errorMessage(error)}`, true); }
    }
  } catch (error) {
    if (request !== state.detailRequest) return;
    $("#reader-content").replaceChildren(button("← Back to stories", "quiet reader-back", closeReader), emptyState("Couldn’t open this story", errorMessage(error), "Try again", () => openEntry(id)));
  }
}

function closeReader() {
  state.detailRequest++;
  state.selectedId = null;
  state.entry = null;
  $("#reader").classList.remove("is-open");
  $("#reader-placeholder").hidden = false;
  $("#reader-content").hidden = true;
  renderEntries();
}

async function updateEntry(id, fields) {
  const entry = await api(`/entries/${encodeURIComponent(id)}`, { method: "PATCH", body: fields });
  if (state.selectedId === id) { state.entry = entry; renderReader(); }
  const results = await Promise.allSettled([loadSources(), loadEntries()]);
  for (const result of results) if (result.status === "rejected") toast(errorMessage(result.reason), true);
  return entry;
}

function renderReader() {
  const entry = state.entry;
  if (!entry) return;
  const root = $("#reader-content");
  const focusedAction = root.contains(document.activeElement) ? document.activeElement.dataset.action : null;
  const focusedHeading = document.activeElement.classList.contains("article-title");
  root.replaceChildren();
  const toolbar = node("div", "reader-toolbar");
  toolbar.append(button("← Stories", "quiet reader-back", closeReader));
  const controls = node("div", "reader-actions");
  for (const [label, field, value] of [[entry.read ? "Mark unread" : "Mark read", "read", !entry.read], [entry.saved ? "◆ Saved" : "◇ Save", "saved", !entry.saved]]) {
    const control = button(label, `button secondary${field === "saved" && entry.saved ? " active-save" : ""}`, async () => {
      controls.querySelectorAll("button").forEach(item => { item.disabled = true; });
      try { await updateEntry(entry.id, { [field]: value }); }
      catch (error) { toast(errorMessage(error), true); controls.querySelectorAll("button").forEach(item => { item.disabled = false; }); }
    });
    if (field === "saved") control.setAttribute("aria-pressed", String(entry.saved));
    control.dataset.action = field;
    controls.append(control);
  }
  toolbar.append(controls);
  const article = node("article", "reading-article");
  const title = node("h2", "article-title", entry.title || "Untitled story");
  title.tabIndex = -1;
  article.append(node("p", "eyebrow article-source", entry.sourceTitle || sourceName(entry.sourceId)), title);
  const meta = node("p", "article-meta", [entry.author, dateText(entry.publishedAt || entry.ingestedAt, true)].filter(Boolean).join(" · "));
  article.append(meta);
  const completeness = node("div", `content-note${entry.contentKind === "excerpt" ? " is-excerpt" : ""}`);
  completeness.append(node("span", "", entry.contentKind === "excerpt" ? "FEED EXCERPT" : "FEED-PROVIDED CONTENT"), node("p", "", entry.contentKind === "excerpt" ? "This feed includes a preview. Open the original for the complete story." : "Content supplied by this feed. The original may contain additional text, images, or formatting."));
  article.append(completeness);
  article.append(node("div", "article-body", entry.contentText || "This story has no text in its feed. Open the original to view its images, media, or full content."));
  const end = node("footer", "article-end");
  end.append(node("span", "", "Continue at the source"), externalLink("Read original ↗", entry.url, "original-link"));
  article.append(end);
  root.append(toolbar, article);
  if (focusedAction) $(`[data-action="${focusedAction}"]`, root)?.focus({ preventScroll: true });
  else if (focusedHeading) title.focus({ preventScroll: true });
}

async function refreshFeeds(sourceId) {
  if (state.refreshing) return;
  if (!sourceId && !state.sources.some(source => source.enabled)) {
    toast("Add or enable a subscription before refreshing.");
    return;
  }
  state.refreshing = true;
  setBusy($("#refresh"), true, "Refreshing…");
  $$(".source-refresh").forEach(item => { item.disabled = true; });
  const resultBox = $("#refresh-result");
  resultBox.hidden = false;
  resultBox.replaceChildren(node("p", "", "Checking your sources for new stories…"));
  try {
    const { results } = await api("/refresh", { method: "POST", body: sourceId ? { sourceId } : {} });
    const added = results.reduce((sum, result) => sum + (result.added || 0), 0);
    const failed = results.filter(result => result.status === "failed");
    const busy = results.filter(result => result.status === "busy");
    const message = `${added} new ${added === 1 ? "story" : "stories"} · ${results.length - failed.length - busy.length} ${results.length - failed.length - busy.length === 1 ? "feed" : "feeds"} checked${failed.length ? ` · ${failed.length} failed` : ""}${busy.length ? ` · ${busy.length} deferred` : ""}`;
    resultBox.replaceChildren(node("p", "", message));
    if (failed.length || busy.length) {
      const details = node("details");
      details.append(node("summary", "", "See sources not refreshed"));
      const errors = node("ul");
      [...failed, ...busy].forEach(result => errors.append(node("li", "", `${sourceName(result.sourceId)}: ${result.error || (result.status === "busy" ? "Deferred. Try refreshing again shortly." : "Refresh failed")}`)));
      details.append(errors);
      resultBox.append(details);
    }
    toast(message, failed.length > 0);
    await loadSources();
    await loadEntries();
  } catch (error) {
    resultBox.replaceChildren(node("p", "form-error", errorMessage(error)));
    toast(errorMessage(error), true);
  } finally {
    state.refreshing = false;
    setBusy($("#refresh"), false);
    $$(".source-refresh").forEach(item => { item.disabled = false; });
  }
}

function selectPane(name) {
  $$("[data-pane]").forEach(tab => {
    const selected = tab.dataset.pane === name;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(`#pane-${tab.dataset.pane}`).hidden = !selected;
  });
}

async function openSources(pane = "manage") {
  openMenu(false);
  selectPane(pane);
  if (!$("#sources-dialog").open) $("#sources-dialog").showModal();
  $("#sources-dialog").append($("#toasts"));
  try {
    await loadSources();
    if (!state.catalog.length) { state.catalog = await api("/catalog"); renderCatalog(); }
  } catch (error) { toast(errorMessage(error), true); }
}

function renderManage() {
  const root = $("#manage-list");
  root.replaceChildren();
  if (!state.sources.length) root.append(emptyState("Your next good read starts here", "Subscribe to a feed or import your current subscriptions.", "Discover sources", () => selectPane("discover")));
  for (const source of state.sources) {
    const row = node("article", "manage-source");
    const heading = node("div", "manage-source-heading");
    const titles = node("div");
    titles.append(node("h3", "", source.title), externalLink(source.url, source.url, "feed-address"));
    const enabledLabel = node("label", "enabled-label");
    const enabled = node("input");
    enabled.type = "checkbox";
    enabled.checked = source.enabled;
    enabled.setAttribute("aria-label", `Enable ${source.title}`);
    enabledLabel.append(enabled, node("span", "", source.enabled ? "Active" : "Paused"));
    enabled.addEventListener("change", async () => {
      enabled.disabled = true;
      try {
        await api(`/sources/${encodeURIComponent(source.id)}`, { method: "PATCH", body: { enabled: enabled.checked } });
        await loadSources();
      } catch (error) { enabled.checked = source.enabled; enabled.disabled = false; toast(errorMessage(error), true); }
    });
    heading.append(titles, enabledLabel);
    const status = node("p", `source-health${source.lastError ? " has-error" : ""}`, source.lastError ? `Refresh failed: ${source.lastError}` : source.lastSuccessAt ? `Last updated ${dateText(source.lastSuccessAt, true)} · ${source.entryCount} stories` : "Not fetched yet · refresh to collect stories");
    const controls = node("div", "manage-source-actions");
    const refresh = button("↻ Refresh", "quiet source-refresh", () => refreshFeeds(source.id));
    refresh.disabled = state.refreshing;
    const edit = node("details", "source-edit");
    edit.append(node("summary", "", "Edit details"));
    const form = node("form", "source-edit-form");
    const titleLabel = node("label", "", "Name");
    const title = node("input");
    title.value = source.title;
    title.maxLength = 200;
    title.required = true;
    titleLabel.append(title);
    const categoryLabel = node("label", "", "Category");
    const category = node("input");
    category.value = source.category || "";
    category.maxLength = 100;
    category.setAttribute("list", "category-options");
    categoryLabel.append(category);
    const submit = node("button", "button secondary", "Save changes");
    submit.type = "submit";
    form.append(titleLabel, categoryLabel, submit);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      setBusy(submit, true, "Saving…");
      try {
        await api(`/sources/${encodeURIComponent(source.id)}`, { method: "PATCH", body: { title: title.value.trim(), category: category.value.trim() } });
        await loadSources();
        await loadEntries();
        toast("Subscription updated.");
      } catch (error) { toast(errorMessage(error), true); setBusy(submit, false); }
    });
    edit.append(form);
    controls.append(refresh, edit);
    row.append(heading, status, controls);
    root.append(row);
  }
}

function renderCatalog() {
  const root = $("#catalog");
  root.replaceChildren();
  if (!state.catalog.length) { root.append(node("p", "section-help", "Loading suggested sources…")); return; }
  for (const source of state.catalog) {
    const item = node("article", "catalog-card");
    const text = node("div");
    text.append(node("span", "eyebrow", source.category || "DISCOVER"), node("h4", "", source.title), externalLink(new URL(source.url).hostname, source.url, "catalog-url"));
    const subscribed = state.sources.some(existing => existing.url === source.url);
    const add = button(subscribed ? "Added ✓" : "+ Add", "button secondary", async () => {
      setBusy(add, true, "Adding…");
      try {
        await api("/sources", { method: "POST", body: { url: source.url, title: source.title, category: source.category } });
        await loadSources();
        await loadEntries();
        toast(`${source.title} added. Refresh feeds to collect its stories.`);
      } catch (error) { toast(errorMessage(error), true); setBusy(add, false); }
    });
    add.disabled = subscribed;
    add.setAttribute("aria-label", `${subscribed ? "Already subscribed to" : "Subscribe to"} ${source.title}`);
    item.append(text, add);
    root.append(item);
  }
}

$("#add-form").addEventListener("submit", async event => {
  event.preventDefault();
  const submit = $("#add-submit");
  $("#add-error").hidden = true;
  setBusy(submit, true, "Adding…");
  try {
    await api("/sources", { method: "POST", body: { url: $("#feed-url").value.trim(), title: $("#feed-title").value.trim() || undefined, category: $("#feed-category").value.trim() || undefined } });
    $("#add-form").reset();
    await loadSources();
    await loadEntries();
    toast("Subscription added. Refresh feeds to collect its stories.");
    selectPane("manage");
  } catch (error) { $("#add-error").textContent = errorMessage(error); $("#add-error").hidden = false; }
  finally { setBusy(submit, false); }
});

$("#opml-file").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    if (file.size > 1024 * 1024) throw new Error("Choose an OPML file no larger than 1 MB.");
    $("#opml-text").value = await file.text();
  } catch (error) { toast(errorMessage(error), true); event.target.value = ""; }
});

$("#import-form").addEventListener("submit", async event => {
  event.preventDefault();
  const submit = $("#import-submit");
  const result = $("#import-result");
  result.hidden = true;
  setBusy(submit, true, "Importing…");
  try {
    const data = await api("/import", { method: "POST", body: { opml: $("#opml-text").value } });
    result.replaceChildren(node("h3", "", `${data.added} ${data.added === 1 ? "subscription" : "subscriptions"} added`), node("p", "", `${data.duplicates} duplicates skipped. ${data.errors.length} could not be imported.`));
    if (data.errors.length) {
      const errors = node("ul", "import-errors");
      data.errors.forEach(error => errors.append(node("li", "", error)));
      result.append(errors);
    }
    if (data.added) result.append(button("Refresh feeds to collect stories", "button secondary", () => refreshFeeds()));
    result.hidden = false;
    await loadSources();
    await loadEntries();
  } catch (error) { result.replaceChildren(node("p", "form-error", errorMessage(error))); result.hidden = false; }
  finally { setBusy(submit, false); }
});

let searchTimer;
function queueSearch(event) {
  clearTimeout(searchTimer);
  if (event.isComposing) return;
  const query = event.target.value.trim();
  searchTimer = setTimeout(() => { state.q = query; state.offset = 0; loadEntries(); }, 250);
}
$("#search").addEventListener("input", queueSearch);
$("#search").addEventListener("compositionend", queueSearch);
$("#category").addEventListener("change", event => { state.category = event.target.value; state.offset = 0; loadEntries(); });
$("#unread").addEventListener("change", event => { state.unread = event.target.checked; state.offset = 0; loadEntries(); });
$("#previous-page").addEventListener("click", () => { state.offset = Math.max(0, state.offset - PAGE_SIZE); loadEntries(); $("#stream").scrollTop = 0; });
$("#next-page").addEventListener("click", () => { state.offset += PAGE_SIZE; loadEntries(); $("#stream").scrollTop = 0; });
$("#refresh").addEventListener("click", () => refreshFeeds());
$("#open-menu").addEventListener("click", () => openMenu(true));
$("#close-menu").addEventListener("click", () => openMenu(false));
$("#menu-scrim").addEventListener("click", () => openMenu(false));
$("#close-sources").addEventListener("click", () => $("#sources-dialog").close());
$("#sources-dialog").addEventListener("close", () => document.body.append($("#toasts")));
$$('[data-view]').forEach(item => item.addEventListener("click", () => chooseView(item.dataset.view)));
$$(".add-source").forEach(item => item.addEventListener("click", () => openSources(state.sources.length ? "manage" : "discover")));
$$("[data-pane]").forEach(tab => tab.addEventListener("click", () => selectPane(tab.dataset.pane)));
$(".dialog-tabs").addEventListener("keydown", event => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const tabs = $$("[data-pane]");
  let index = tabs.indexOf(document.activeElement);
  if (index < 0) return;
  event.preventDefault();
  index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  selectPane(tabs[index].dataset.pane);
  tabs[index].focus();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("#sources-dialog").open) {
    if ($("#sidebar").classList.contains("mobile-open")) openMenu(false);
    else if (state.selectedId) closeReader();
  }
});
$("#date-label").textContent = new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric" }).format(new Date()).toUpperCase();
async function boot() {
  try { await loadSources(); }
  catch (error) {
    $("#connection-status").textContent = "Connection unavailable";
    $("#source-nav").replaceChildren(button("Couldn’t load sources · Retry", "sidebar-hint quiet", boot));
    toast(errorMessage(error), true);
  }
  await loadEntries();
}
boot();
