"use strict";

const $ = (id) => document.getElementById(id);
const ui = {
  data: { active: false, scope: "", node: "", revision: 0, rules: [], history: [], canUndo: false },
  online: false,
  view: "overview",
  selected: null,
  selectedKind: "history",
  loading: false,
  busy: false,
  probing: false,
  probeKey: "",
  probes: new Map(),
  search: "",
  filter: "all",
  limit: 100,
  sort: "recent",
  sortAscending: false,
  editing: null,
  editScope: "",
  editRevision: 0,
  toastTimer: null,
  confirmResolve: null,
};

const views = {
  overview: ["总览", "自适应规则总览", "查看访问目标和程序来源，为本机的新连接设置访问规则。", "连接与已学目标"],
  connections: ["连接记录", "连接与已学目标", "按域名或程序查找最近连接和已学直连目标，查看分流依据与访问延迟。", "连接与已学目标"],
  rules: ["手动规则", "管理手动规则", "管理当前节点的手动规则，可设置有效期，也可随时恢复自动判断。", "手动规则"],
};

const errorMessages = {
  "offline": "未连接到配套内核，请先启动 Adaptive 客户端。",
  "core-unavailable": "暂时无法连接内核，请稍后刷新。",
  "not-active": "当前未启用自适应模式，请先在客户端选择自适应节点。",
  "inactive": "当前未启用自适应模式，请先在客户端选择自适应节点。",
  "no-adaptive": "当前未启用自适应模式，请先在客户端选择自适应节点。",
  "scope-changed": "当前节点已变化，请刷新后重新操作。",
  "scope-mismatch": "当前节点已变化，请刷新后重新操作。",
  "revision-conflict": "规则刚刚发生变化，请刷新后重新编辑。",
  "conflict": "规则刚刚发生变化，请刷新后重新编辑。",
  "invalid-domain": "请输入有效域名，例如 example.com。",
  "invalid-target": "测试目标无效，请检查域名和端口。",
  "invalid-rule": "请检查域名、端口、程序路径和有效期。",
  "invalid-port": "端口应为 1 至 65535，留空表示全部端口。",
  "not-found": "这条规则已不存在，请刷新查看。",
  "rule-not-found": "这条规则已不存在，请刷新查看。",
  "rule-limit": "手动规则已达到数量上限，请先删除不再需要的规则。",
  "nothing-to-undo": "没有可以撤销的修改。",
  "no-undo": "没有可以撤销的修改。",
  "storage-error": "规则保存失败，请检查数据目录的可写权限。",
  "write-failed": "规则保存失败，请检查数据目录的可写权限。原规则仍然保留。",
  "ip-needs-exact": "IP 地址仅支持精确匹配，请选择“仅此域名”。",
  "duplicate-rule": "相同域名、程序和端口的规则已存在，请修改已有规则。",
  "history-unavailable": "无法读取连接历史。原文件已保留，手动规则仍可正常使用。",
  "history-write-failed": "连接历史保存失败，当前记录可能无法在重启后恢复。",
  "connect-failed": "连接失败",
  "tls-failed": "TLS 握手失败",
  "tls-handshake-failed": "TLS 握手失败",
  "tls-config-failed": "TLS 配置不可用",
  "proxy-handshake-failed": "代理握手失败",
  "state-inaccessible": "无法读取规则数据。请检查数据文件后重试。",
  "state-corrupt": "规则数据损坏，已停止修改以保留原文件。",
  "busy": "另一项操作正在进行，请稍后再试。",
  "probe-busy": "另一项延迟测试正在进行，请稍后再试。",
  "timeout": "操作超时，请稍后重试。",
};

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function readableError(value) {
  const message = typeof value === "string" ? value : value?.message || "请求失败";
  return errorMessages[message] || message.slice(0, 220);
}

function toast(message, error = false) {
  clearTimeout(ui.toastTimer);
  $("toast").textContent = message;
  $("toast").classList.toggle("error", error);
  $("toast").hidden = false;
  ui.toastTimer = setTimeout(() => { $("toast").hidden = true; }, error ? 6500 : 3600);
}

function stamp(value, full = false) {
  if (!value) return "—";
  const at = new Date(typeof value === "number" ? (value > 1e16 ? value / 1e6 : value < 1e12 ? value * 1000 : value) : value);
  if (Number.isNaN(at.getTime())) return "—";
  if (full) return at.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const age = Math.max(0, (Date.now() - at.getTime()) / 1000);
  if (age < 60) return "刚刚";
  if (age < 3600) return `${Math.floor(age / 60)} 分钟前`;
  if (age < 86400) return `${Math.floor(age / 3600)} 小时前`;
  return at.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}

function expiry(rule) {
  if (!rule.expiresAt) return "永久";
  if (rule.expiresAt <= Date.now() / 1000) return "已过期";
  return `${stamp(rule.expiresAt, true)} 到期`;
}

function expiryDate(value) {
  return new Date(value * 1000).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

function programName(row) {
  return row.process || row.processPath?.split(/[\\/]/).pop() || "未知程序";
}

function rowKey(row, kind = ui.view === "rules" ? "rule" : "history") {
  return kind === "rule" ? row.id : JSON.stringify([row.domain, row.port, row.network, row.processPath, row.process]);
}

function selectedRow() {
  const rows = ui.selectedKind === "rule" ? ui.data.rules : ui.data.history;
  return rows.find((row) => rowKey(row, ui.selectedKind) === ui.selected) || null;
}

function canonicalDomain(value) {
  return String(value || "").toLowerCase().replace(/\.$/, "");
}

function matchingRules(row) {
  const host = canonicalDomain(row.domain);
  const path = String(row.processPath || "").replaceAll("/", "\\").toLowerCase();
  return ui.data.rules.filter((rule) => {
    const domain = canonicalDomain(rule.domain);
    return (!rule.expiresAt || rule.expiresAt > Date.now() / 1000)
      && (host === domain || (rule.match === "suffix" && host.endsWith(`.${domain}`)))
      && (!rule.port || Number(rule.port) === Number(row.port))
      && (!rule.processPath || rule.processPath.replaceAll("/", "\\").toLowerCase() === path);
  }).sort((a, b) => rulePriority(b) - rulePriority(a) || (b.updatedAt || 0) - (a.updatedAt || 0));
}

function rulePriority(rule) {
  return (rule.processPath ? 2048 : 0) + (rule.match === "exact" ? 2 : 0) + canonicalDomain(rule.domain).length * 4 + (rule.port ? 1 : 0);
}

function isDirect(row) {
  return (row.action || row.chosen) === "DIRECT";
}

function isManual(row) {
  return !!row.action || String(row.decision || "").startsWith("manual");
}

function routeBadge(row, prefix = "") {
  const via = row.action || row.chosen;
  if (!via) return badge("待判断", "");
  if (/^REJECT(?:-|$)/i.test(via)) return badge(prefix + "已拒绝", "failure");
  return badge(prefix + (isDirect(row) ? "↗ 直连" : "⇄ 代理"), isDirect(row) ? "direct" : "proxy");
}

function badge(text, kind) {
  return element("span", `badge ${kind || ""}`, text);
}

async function api(path, body) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    credentials: "omit",
    cache: "no-store",
    headers: { "X-Manager-Session": managerSession, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data;
  try { data = await response.json(); }
  catch { throw new Error(`请求失败（${response.status}）`); }
  if (!response.ok || data.error) {
    const error = new Error(data.error || `请求失败（${response.status}）`);
    error.offline = data.offline || response.status === 503;
    error.status = response.status;
    throw error;
  }
  return data;
}

function acceptStatus(data) {
  const previousScope = ui.data.scope;
  if (!Array.isArray(data.rules) || !Array.isArray(data.history)) return;
  ui.data = data;
  ui.online = true;
  if (previousScope && previousScope !== data.scope) {
    ui.selected = null;
    $("include-direct").checked = false;
    ui.probes.clear();
    toast("当前节点已变化，已切换到对应的规则与记录。");
  }
  render();
}

async function refresh(showToast = false) {
  if (ui.loading || ui.busy || document.visibilityState === "hidden") return;
  ui.loading = true;
  $("refresh-button").classList.add("spinning");
  try {
    const previous = ui.data;
    const status = await api("/api/status");
    if (ui.busy || ui.data !== previous) return;
    acceptStatus(status);
    $("last-updated").textContent = `最后同步 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
    if (showToast) toast("记录已刷新");
  } catch (error) {
    ui.online = false;
    render();
    $("notice").hidden = false;
    $("notice").textContent = readableError(error);
    if (showToast) toast(readableError(error), true);
  } finally {
    ui.loading = false;
    $("refresh-button").classList.remove("spinning");
  }
}

function updateControls() {
  const enabled = ui.online && ui.data.active && !ui.busy;
  $("open-client-button").hidden = ui.online && ui.data.active;
  $("add-button").disabled = !enabled;
  $("undo-button").disabled = !enabled || !ui.data.canUndo;
  const unreadable = ui.data.historyError === "history-unavailable";
  $("clear-history-button").disabled = !enabled || (!unreadable && !ui.data.history.some((row) => row.decision !== "learned-direct"));
  $("clear-history-button").textContent = unreadable ? "重置损坏的历史文件" : "清除近期记录";
  $("clear-history-button").hidden = ui.view === "rules";
  $("export-button").setAttribute("aria-disabled", String(!ui.online || !ui.data.active));
  $("save-rule").disabled = !enabled || ui.editScope !== ui.data.scope;
  $("edit-target-button").disabled = !enabled;
  const row = selectedRow();
  $("probe-button").disabled = !enabled || ui.probing || !row || !row.domain || (row.network && String(row.network).toUpperCase() !== "TCP");
  $("probe-button").textContent = ui.probing ? "正在测试，请稍候…" : "测试访问延迟";
  $("include-direct").disabled = $("probe-button").disabled;
}

function render() {
  const data = ui.data;
  $("connection-state").className = `connection-state ${ui.online ? "connected" : "offline"}`;
  $("connection-label").textContent = ui.online ? (data.active ? "已连接 · 自适应已启用" : "已连接 · 自适应未启用") : "内核未连接";
  $("notice").hidden = ui.online && data.active;
  if (ui.online && !data.active) $("notice").textContent = "请在配套客户端启用自适应模式并选择节点，然后回来管理规则。";
  if (ui.online && data.problem) { $("notice").hidden = false; $("notice").textContent = readableError(data.problem); }
  if (ui.online && data.historyError) { $("notice").hidden = false; $("notice").textContent = readableError(data.historyError); }
  $("node-value").textContent = data.node || (ui.online ? "尚未选择" : "等待连接");
  $("node-value").title = data.node || "";
  $("node-foot").textContent = data.node ? "规则绑定当前配置和节点" : "请启动配套的 Adaptive 客户端";
  $("history-count").textContent = ui.online || data.history.length ? data.history.length.toLocaleString() : "—";
  $("rule-count").textContent = ui.online || data.rules.length ? data.rules.filter((r) => !r.expiresAt || r.expiresAt > Date.now() / 1000).length.toLocaleString() : "—";
  $("program-count").textContent = ui.online || data.history.length ? new Set(data.history.filter((row) => row.processPath || row.process).map((row) => row.processPath || row.process)).size.toLocaleString() : "—";
  $("nav-count").textContent = data.history.length;
  $("nav-rules").textContent = data.rules.length;
  renderTable();
  renderDetail();
  updateControls();
}

function setView(view) {
  ui.view = view;
  ui.limit = 100;
  ui.selected = null;
  ui.filter = "all";
  $("route-filter").value = "all";
  $("route-filter").querySelector('[value="failed"]').hidden = view === "rules";
  $("route-filter").querySelector('[value="manual"]').hidden = view === "rules";
  const info = views[view];
  $("breadcrumb-current").textContent = info[0];
  $("page-title").textContent = info[1];
  $("page-description").textContent = info[2];
  $("records-heading").textContent = info[3];
  $("records-caption").textContent = view === "rules" ? "点击规则查看详情、修改或删除" : "选择一个目标，查看详情或调整规则";
  document.querySelectorAll("[data-view]").forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  ui.sort = "recent";
  ui.sortAscending = false;
  render();
}

function filteredRows() {
  let rows = (ui.view === "rules" ? ui.data.rules : ui.data.history).slice();
  const query = ui.search.toLowerCase().trim();
  if (query) rows = rows.filter((row) => [row.domain, row.process, row.processPath, row.chosen, row.action, row.port].some((value) => String(value || "").toLowerCase().includes(query)));
  rows = rows.filter((row) => {
    if (ui.filter === "direct") return isDirect(row);
    if (ui.filter === "proxy") return !!(row.action || row.chosen) && !isDirect(row) && !/^REJECT(?:-|$)/i.test(row.chosen || "");
    if (ui.filter === "tested") return !!probeResult(row);
    if (ui.filter === "manual") return isManual(row);
    if (ui.filter === "failed") return !!row.failed;
    return true;
  });
  const direction = ui.sortAscending ? 1 : -1;
  rows.sort((a, b) => {
    if (ui.sort === "recent") return direction * ((a.lastSeen || a.updatedAt || 0) - (b.lastSeen || b.updatedAt || 0));
    if (ui.sort === "domain") return direction * String(a.domain).localeCompare(String(b.domain));
    if (ui.sort === "program") return direction * programName(a).localeCompare(programName(b));
    if (ui.sort === "action") return direction * String(a.action || a.chosen || "").localeCompare(String(b.action || b.chosen || ""));
    if (ui.sort === "expiry") return direction * ((a.expiresAt || Number.MAX_SAFE_INTEGER) - (b.expiresAt || Number.MAX_SAFE_INTEGER));
    return 0;
  });
  return rows;
}

function renderTable() {
  const rules = ui.view === "rules";
  const heading = element("tr");
  [["目标域名", "domain"], [rules ? "适用程序" : "发起程序", "program"], [rules ? "规则" : "上次出口", "action"], [rules ? "有效期" : "最近记录", rules ? "expiry" : "recent"]].forEach(([label, sort]) => {
    const th = element("th");
    th.scope = "col";
    const button = element("button", "sort-button", label + (ui.sort === sort ? (ui.sortAscending ? " ↑" : " ↓") : ""));
    button.addEventListener("click", () => {
      ui.sortAscending = ui.sort === sort ? !ui.sortAscending : sort !== "recent";
      ui.sort = sort;
      renderTable();
    });
    th.setAttribute("aria-sort", ui.sort === sort ? (ui.sortAscending ? "ascending" : "descending") : "none");
    th.append(button);
    heading.append(th);
  });
  $("table-head").replaceChildren(heading);
  const rows = filteredRows();
  const fragment = document.createDocumentFragment();
  const kind = rules ? "rule" : "history";
  for (const row of rows.slice(0, ui.limit)) {
    const key = rowKey(row, kind);
    const tr = element("tr", ui.selectedKind === kind && ui.selected === key ? "selected" : "");
    const domainCell = element("td");
    const select = element("button", "domain-button", row.domain || "未识别域名");
    select.title = row.domain || "未识别域名";
    tr.addEventListener("click", () => selectRow(row, kind));
    domainCell.append(select, element("span", "cell-secondary", rules ? `${row.match === "suffix" ? "含子域名" : "精确匹配"} · ${row.port || "全部端口"}` : row.decision === "learned-direct" ? "此前已学习 · 无连接明细" : `${String(row.network || "TCP").toUpperCase()} · ${row.port || "—"}${row.count ? ` · ${row.count} 次` : ""}`));
    const measured = probeResult(row);
    if (measured) {
      const label = [["direct", "直连"], ["proxy", "代理"]].filter(([id]) => measured[id]).map(([id, name]) => {
        const { successes, medianMs } = measured[id];
        const time = successes && typeof medianMs === "number" ? (medianMs < 10 ? medianMs.toFixed(1) : Math.round(medianMs)) + " ms" : "失败";
        return name + " " + time;
      }).join(" · ");
      const summary = element("span", "cell-secondary measured", label);
      summary.title = stamp(measured.at, true) + " · " + label;
      domainCell.append(summary);
    }
    const processCell = element("td");
    const process = element("div", "program-name");
    const name = rules && !row.processPath ? "所有程序" : programName(row);
    process.title = row.processPath || name;
    process.append(element("span", "program-icon", name === "未知程序" ? "?" : name === "所有程序" ? "▦" : name.slice(0, 1).toUpperCase()), element("span", "", name));
    processCell.append(process);
    const routeCell = element("td");
    routeCell.append(routeBadge(row));
    if (row.failed) routeCell.append(element("span", "cell-secondary failure-text", "连接失败"));
    else if (isManual(row)) routeCell.append(element("span", "cell-secondary", "手动指定"));
    else routeCell.append(element("span", "cell-secondary", decisionLabel(row.decision)));
    const recent = element("td");
    if (rules) {
      recent.textContent = row.expiresAt ? (row.expiresAt <= Date.now() / 1000 ? "已过期" : expiryDate(row.expiresAt)) : "永久";
      recent.title = expiry(row);
    } else {
      recent.textContent = stamp(row.lastSeen);
      recent.title = stamp(row.lastSeen, true);
    }
    tr.append(domainCell, processCell, routeCell, recent);
    fragment.append(tr);
  }
  $("records-body").replaceChildren(fragment);
  $("empty-state").hidden = rows.length > 0;
  document.querySelector(".table-scroll").hidden = rows.length === 0;
  if (!rows.length) {
    if (ui.search || ui.filter !== "all") {
      $("empty-title").textContent = "没有找到匹配结果";
      $("empty-description").textContent = "试试其他关键词，或将访问方式切换为“全部”。";
    } else if (!ui.online) {
      $("empty-title").textContent = "等待配套内核连接";
      $("empty-description").textContent = "启动配套 Adaptive 客户端后，这里会自动显示当前节点的连接记录与规则。";
    } else if (rules) {
      $("empty-title").textContent = "还没有手动规则";
      $("empty-description").textContent = "添加一条域名规则，或从连接记录中选择需要调整的目标。";
    } else {
      $("empty-title").textContent = "还没有连接记录";
      $("empty-description").textContent = "通过配套客户端的自适应模式访问网站后，记录会出现在这里。未采集的旧连接无法补查。";
    }
  }
  const summary = $("record-summary");
  summary.replaceChildren(document.createTextNode(`共 ${rows.length.toLocaleString()} 条${!ui.online && rows.length ? " · 离线记录" : ""}`));
  if (rows.length > ui.limit) {
    summary.append(document.createTextNode(` · 已显示 ${ui.limit} 条 `));
    const more = element("button", "text-button", "显示更多");
    more.addEventListener("click", () => { ui.limit += 100; renderTable(); });
    summary.append(more);
  }
}

function decisionLabel(decision) {
  return ({ "race": "自动比较", "cache": "学习记录", "correction": "自动纠正", "tls-probe": "TLS 比较", "fallback": "默认回退", "manual": "手动指定", "manual-direct": "手动直连", "manual-proxy": "手动代理", "fixed": "固定规则", "fixed-rule": "固定规则", "rule": "规则匹配", "learned-direct": "已学直连" })[decision] || (decision ? String(decision) : "自动判断");
}

function reason(row) {
  if (ui.selectedKind === "rule") return `这条规则指定${isDirect(row) ? "直连" : "使用当前绑定的代理节点"}，${row.match === "suffix" ? "也匹配其下的所有子域名" : "仅精确匹配此域名"}。${row.expiresAt ? "有效期结束后不再匹配。" : "保存后持续生效，直到手动删除。"}`;
  const reasons = {
    "race": "内核比较两条路径的连接结果，使用当时先完成的可用路径。",
    "cache": "内核使用此前学习并保存的访问路径。",
    "correction": "此前的访问选择需要调整，内核重新选择了可用路径。",
    "tls-probe": "内核通过独立 TLS 探测选择访问路径。",
    "fallback": "本次连接使用内核的默认回退路径。",
    "manual": "本次连接遵循手动指定的访问路径。",
    "manual-direct": "本次连接匹配手动规则，直接访问目标。",
    "manual-proxy": "本次连接匹配手动规则，通过所选代理节点访问目标。",
    "fixed": "本次连接命中客户端的固定分流规则。",
    "fixed-rule": "最近一次连接命中客户端的固定分流规则。",
    "learned-direct": "这是此前自适应学习保存的直连目标。此记录没有发起程序或访问次数，也不代表刚刚连接成功。",
    "rule": "本次连接命中了内核的分流规则。",
  };
  return (reasons[row.decision] || "这里显示最近一次连接实际使用的访问路径。") + (row.failed ? " 最近一次连接未成功。" : "");
}

function selectRow(row, kind) {
  const changed = ui.selected !== rowKey(row, kind) || ui.selectedKind !== kind;
  ui.selected = rowKey(row, kind);
  ui.selectedKind = kind;
  if (changed) $("include-direct").checked = false;
  renderTable();
  renderDetail();
  updateControls();
  const panel = document.querySelector(".detail-panel");
  if (window.innerWidth <= 1000 || panel.getBoundingClientRect().top > 60 || panel.getBoundingClientRect().top < 0) {
    panel.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }
}

function fact(label, value, className) {
  const dd = element("dd", className, value);
  dd.title = String(value);
  return [element("dt", "", label), dd];
}

function renderDetail() {
  const row = selectedRow();
  $("detail-empty").hidden = !!row;
  $("detail-content").hidden = !row;
  if (!row) return;
  $("detail-domain").textContent = row.domain || "未识别域名";
  const badges = [routeBadge(row, ui.selectedKind === "rule" ? "" : row.decision === "learned-direct" ? "已学 " : "上次 ")];
  if (isManual(row)) badges.push(badge("手动指定", "manual"));
  if (row.failed) badges.push(badge("连接失败", "failure"));
  $("detail-badges").replaceChildren(...badges);
  const rule = ui.selectedKind === "rule";
  const facts = [
    ...fact(rule ? "适用程序" : "发起程序", rule && !row.processPath ? "所有程序" : programName(row) + (row.pid ? " · PID " + row.pid : "")),
    ...fact("程序路径", row.processPath || (rule ? "不限" : "未提供"), "path"),
    ...fact("目标端口", row.port || (rule ? "全部端口" : "—")),
    ...fact(rule ? "代理节点" : row.decision === "learned-direct" ? "学习结果" : "上次出口", rule ? (row.action === "DIRECT" ? "DIRECT" : ui.data.node || "—") : row.chosen || "未提供"),
  ];
  if (rule) facts.push(...fact("匹配范围", row.match === "suffix" ? "域名及其子域名" : "仅此域名"), ...fact("有效期", expiry(row)));
  else {
    facts.push(...fact(row.decision === "learned-direct" ? "学习记录" : "最近访问", stamp(row.lastSeen, true)));
    if (row.decision !== "learned-direct") facts.push(...fact("访问次数", row.count ?? "未提供"));
  }
  $("detail-facts").replaceChildren(...facts);
  $("detail-reason").textContent = reason(row);
  const matches = rule ? [row] : matchingRules(row);
  if (!rule) {
    const next = !ui.online ? "等待内核连接" : !ui.data.active ? "由客户端当前模式决定" : matches.length ? `${matches[0].action === "DIRECT" ? "直连" : `代理 · ${ui.data.node}`}（手动规则）` : "由自适应内核判断";
    $("detail-facts").append(...fact("新连接", next));
  }
  $("matching-count").textContent = matches.length;
  const list = document.createDocumentFragment();
  if (!matches.length) list.append(element("p", "matching-empty", "暂无适用的手动规则，交由内核判断。"));
  for (const match of matches) {
    const card = element("div", "matching-rule");
    const name = element("div", "matching-rule-name");
    name.append(element("span", "", match.domain), badge(match.action === "DIRECT" ? "直连" : "代理", match.action === "DIRECT" ? "direct" : "proxy"));
    const detail = element("div", "matching-rule-detail", `${match.match === "suffix" ? "含子域名" : "精确匹配"} · ${match.port || "全部端口"} · ${match.processPath ? programName(match) : "所有程序"} · ${expiry(match)}`);
    const actions = element("div", "matching-rule-actions");
    const edit = element("button", "text-button", "修改");
    edit.disabled = !ui.online || !ui.data.active || ui.busy;
    edit.addEventListener("click", () => openRule(match));
    const remove = element("button", "text-button", "删除规则");
    remove.disabled = !ui.online || !ui.data.active || ui.busy;
    remove.addEventListener("click", () => deleteRule(match));
    actions.append(edit, remove);
    card.append(name, detail, actions);
    list.append(card);
  }
  if (matches.length > 1) list.append(element("p", "help-text", "有多条适用规则。删除其中一条后，其他匹配规则仍可能生效。"));
  $("matching-rules").replaceChildren(list);
  $("edit-target-button").textContent = rule ? "修改这条规则" : "为此目标设置规则";
  renderProbe(row);
}

function targetProbeKey(row, scope = ui.data.scope) {
  return JSON.stringify([scope, row.domain, Number(row.port) || 443]);
}

function probeResult(row) {
  if (row.network && String(row.network).toUpperCase() !== "TCP") return null;
  return ui.probes.get(targetProbeKey(row));
}

function renderProbe(row) {
  const result = probeResult(row);
  const cards = [];
  const max = Math.max(1, result?.direct?.medianMs || 0, result?.proxy?.medianMs || 0);
  for (const [key, label] of [["direct", "直连"], ["proxy", "代理"]]) {
    const data = result?.[key];
    const failures = data?.samples?.filter((sample) => sample.error) || [];
    const card = element("div", `latency-card ${key}`);
    card.append(element("div", "latency-label", label));
    const number = element("div", "latency-number");
    if (data && typeof data.medianMs === "number" && data.successes > 0) {
      number.append(document.createTextNode(data.medianMs < 10 ? data.medianMs.toFixed(1) : Math.round(data.medianMs).toLocaleString()), element("small", "", "ms"));
    } else {
      number.textContent = data ? failures.length && failures.every((sample) => sample.error === "timeout") ? "超时" : "未成功" : "—";
      if (data) number.classList.add("failure");
    }
    card.append(number, element("div", "latency-success", data ? `${data.successes || 0} / ${data.total || 3} 次成功` : "尚未测试"));
    if (failures.length) {
      const failure = element("div", "latency-error", `${failures.length} 次失败 · ${failures[0].error === "timeout" ? "超时" : readableError(failures[0].error)}`);
      failure.title = [...new Set(failures.map((sample) => readableError(sample.error)))].join("、");
      card.append(failure);
    }
    const track = element("div", "latency-track");
    const fill = element("div", "latency-fill");
    fill.style.width = data?.medianMs ? `${Math.max(4, data.medianMs / max * 100)}%` : "0%";
    track.append(fill);
    card.append(track);
    if (data?.samples?.some((sample) => sample.error)) card.title = data.samples.map((sample, index) => `第 ${index + 1} 次 ${sample.error ? readableError(sample.error) : `${Number(sample.ms || 0).toFixed(1)} ms`}`).join("\n");
    cards.push(card);
  }
  $("latency-grid").replaceChildren(...cards);
  const pending = ui.probing && ui.probeKey === targetProbeKey(row);
  $("probe-meta").textContent = pending ? "正在独立测量每条路径，请稍候…" : result ? `${stamp(result.at, true)} · 目标端口 ${result.port}${result.direct ? "" : " · 未测试直连"}` : `尚未测试 · 目标端口 ${row.port || 443}。非 TLS 服务无法完成此测试。`;
  if (row.network && String(row.network).toUpperCase() !== "TCP") $("probe-meta").textContent = "当前记录为 UDP，暂不提供对应的 TLS 延迟测试。";
}

function openRule(rule = null, target = null) {
  if (!ui.online || !ui.data.active || ui.busy) return;
  ui.editing = rule;
  ui.editScope = ui.data.scope;
  ui.editRevision = ui.data.revision;
  $("rule-form").reset();
  $("dialog-title").textContent = rule ? "修改规则" : "添加规则";
  $("rule-domain").value = rule?.domain || target?.domain || "";
  $("rule-match").value = rule?.match || "exact";
  $("rule-port").value = rule?.port || target?.port || "";
  const select = $("rule-program");
  select.replaceChildren(new Option("所有程序", "all"));
  if (target?.processPath && !rule) select.add(new Option(`仅 ${programName(target)}`, "current"));
  select.add(new Option("指定程序路径", "custom"));
  select.value = rule?.processPath ? "custom" : "all";
  select.dataset.currentPath = target?.processPath || "";
  $("rule-path").value = rule?.processPath || "";
  $("rule-path").hidden = select.value !== "custom";
  $("rule-path").required = select.value === "custom";
  document.querySelector(`input[name="action"][value="${rule?.action === "DIRECT" ? "DIRECT" : "PROXY"}"]`).checked = true;
  $("rule-proxy-label").textContent = ui.data.node || "使用当前选中的节点";
  $("rule-proxy-label").title = ui.data.node || "";
  const keep = $("rule-expiry").querySelector('[value="keep"]');
  keep.hidden = !rule?.expiresAt || rule.expiresAt <= Date.now() / 1000;
  keep.textContent = rule?.expiresAt ? `保留原有效期 · ${stamp(rule.expiresAt, true)}` : "保留原有效期";
  $("rule-expiry").value = keep.hidden ? "0" : "keep";
  $("form-error").hidden = true;
  updateControls();
  $("rule-dialog").showModal();
  $("rule-domain").focus();
}

async function saveRule(event) {
  event.preventDefault();
  if (ui.busy) return;
  $("form-error").hidden = true;
  const pathMode = $("rule-program").value;
  const expires = $("rule-expiry").value;
  const processPath = pathMode === "current" ? $("rule-program").dataset.currentPath : pathMode === "custom" ? $("rule-path").value.trim() : "";
  if (pathMode !== "all" && !processPath) {
    $("form-error").textContent = "请输入程序的完整路径，或明确选择“所有程序”。";
    $("form-error").hidden = false;
    return;
  }
  const rule = {
    domain: $("rule-domain").value.trim(),
    match: $("rule-match").value,
    port: Number($("rule-port").value) || 0,
    processPath,
    action: document.querySelector('input[name="action"]:checked').value,
    expiresAt: expires === "keep" ? ui.editing.expiresAt : Number(expires) ? Math.floor(Date.now() / 1000) + Number(expires) : 0,
  };
  if (ui.editing?.id) rule.id = ui.editing.id;
  ui.busy = true;
  updateControls();
  try {
    const data = await api("/api/command", { action: "upsert", scope: ui.editScope, revision: ui.editRevision, rule });
    acceptStatus(data);
    $("rule-dialog").close();
    toast("规则已保存，将用于新建立的连接。");
  } catch (error) {
    $("form-error").textContent = readableError(error);
    $("form-error").hidden = false;
  } finally {
    ui.busy = false;
    render();
    await refresh();
  }
}

function confirmAction(title, description, action) {
  if (ui.confirmResolve) return Promise.resolve(false);
  $("confirm-title").textContent = title;
  $("confirm-text").textContent = description;
  $("confirm-ok").textContent = action;
  $("confirm-dialog").showModal();
  $("confirm-cancel").focus();
  return new Promise((resolve) => { ui.confirmResolve = resolve; });
}

function finishConfirm(result) {
  $("confirm-dialog").close();
  const resolve = ui.confirmResolve;
  ui.confirmResolve = null;
  if (resolve) resolve(result);
}

async function deleteRule(rule) {
  const scope = ui.data.scope;
  const revision = ui.data.revision;
  if (!await confirmAction("删除手动规则？", `删除 ${rule.domain} 的这条规则后，新连接将重新匹配其他规则或交由自动判断。已有连接不会中断。`, "删除规则")) return;
  await mutate({ action: "delete", scope, revision, id: rule.id }, "规则已删除。没有其他匹配规则时，将恢复自动判断。");
}

async function mutate(command, message) {
  if (ui.busy) return;
  ui.busy = true;
  render();
  try {
    acceptStatus(await api("/api/command", command));
    toast(message);
  } catch (error) {
    toast(readableError(error), true);
  } finally {
    ui.busy = false;
    render();
    await refresh();
  }
}

async function probe() {
  const row = selectedRow();
  if (!row || ui.probing || ui.busy || !ui.online || !ui.data.active) return;
  const scope = ui.data.scope;
  const key = targetProbeKey(row, scope);
  ui.probing = true;
  ui.probeKey = key;
  renderDetail();
  updateControls();
  try {
    const data = await api("/api/command", { action: "probe", scope, domain: row.domain, port: Number(row.port) || 443, includeDirect: $("include-direct").checked });
    if (data.probe && ui.data.scope === scope) {
      ui.probes.set(key, data.probe);
      renderTable();
      toast("延迟测试已完成，结果已更新。");
    }
  } catch (error) {
    toast(readableError(error), true);
  } finally {
    ui.probing = false;
    ui.probeKey = "";
    renderDetail();
    updateControls();
  }
}

document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => setView(button.dataset.view)));
$("search").addEventListener("input", (event) => { ui.search = event.target.value; ui.limit = 100; renderTable(); });
$("route-filter").addEventListener("change", (event) => { ui.filter = event.target.value; ui.limit = 100; renderTable(); });
$("refresh-button").addEventListener("click", () => refresh(true));
$("add-button").addEventListener("click", () => openRule());
$("open-client-button").addEventListener("click", async () => {
  $("open-client-button").disabled = true;
  try {
    await api("/api/open-client", {});
    toast("已打开配套客户端，请选择自适应模式和节点。");
  } catch (error) { toast(readableError(error), true); }
  finally { $("open-client-button").disabled = false; }
});
$("edit-target-button").addEventListener("click", () => {
  const row = selectedRow();
  if (row) openRule(ui.selectedKind === "rule" ? row : null, ui.selectedKind === "rule" ? null : row);
});
$("close-detail").addEventListener("click", () => { ui.selected = null; render(); });
$("close-dialog").addEventListener("click", () => $("rule-dialog").close());
$("cancel-dialog").addEventListener("click", () => $("rule-dialog").close());
$("rule-program").addEventListener("change", () => {
  $("rule-path").hidden = $("rule-program").value !== "custom";
  $("rule-path").required = $("rule-program").value === "custom";
  if (!$("rule-path").hidden) $("rule-path").focus();
});
$("rule-form").addEventListener("submit", saveRule);
$("rule-dialog").addEventListener("cancel", (event) => { if (ui.busy) event.preventDefault(); });
$("confirm-cancel").addEventListener("click", () => finishConfirm(false));
$("confirm-ok").addEventListener("click", () => finishConfirm(true));
$("confirm-dialog").addEventListener("cancel", (event) => { event.preventDefault(); finishConfirm(false); });
$("probe-button").addEventListener("click", probe);
$("undo-button").addEventListener("click", () => mutate({ action: "undo", scope: ui.data.scope, revision: ui.data.revision }, "已撤销上次修改。"));
$("clear-history-button").addEventListener("click", async () => {
  const command = { action: "clear-history", scope: ui.data.scope, revision: ui.data.revision };
  const unreadable = ui.data.historyError === "history-unavailable";
  const message = unreadable ? "原文件无法读取。重置将覆盖所有节点的旧历史文件，并清除当前节点的近期记录。可先退出客户端并备份原文件。手动规则不受影响。此操作无法撤销。" : "只清除当前节点的近期连接记录。手动规则和已学直连目标会保留，之后的新连接仍会记录。此操作无法撤销。";
  if (!await confirmAction(unreadable ? "重置所有节点的历史文件？" : "清除当前节点的连接记录？", message, unreadable ? "重置历史文件" : "清除记录")) return;
  await mutate(command, "当前节点的近期连接记录已清除。");
});
$("export-button").addEventListener("click", (event) => {
  event.preventDefault();
  if (ui.online && ui.data.active) exportRules().catch((error) => toast(readableError(error), true));
});
$("exit-button").addEventListener("click", async () => {
  if (!await confirmAction("退出规则管理器？", "已保存的规则会继续由内核执行。重新打开管理器即可继续查看和修改。", "退出管理器")) return;
  try {
    await api("/api/shutdown", {});
    document.querySelector(".app-shell").inert = true;
    toast("管理器已退出，可以关闭这个窗口。");
    clearInterval(pollTimer);
  } catch (error) { toast(readableError(error), true); }
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
const pollTimer = setInterval(refresh, 3000);
render();
refresh();
