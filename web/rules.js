// Preview the supported rule shape. The companion remains authoritative.
function publicationDomain(value) {
  const domain = String(value || "").trim().replace(/[。．｡]/g, ".").replace(/\.$/, "");
  if (!domain || /^[\d.]+$/.test(domain) || /[\s:\\/?@#%*\[\]]/.test(domain)) return false;
  try {
    const host = new URL("http://" + domain).hostname;
    return host.includes(".") && host.length <= 253 && !/^[\d.]+$/.test(host)
      && host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
  } catch { return false; }
}

function canonicalDomain(value) {
  return String(value || "").toLowerCase().replace(/\.$/, "");
}

function rulePriority(rule) {
  if (rule.publication === "shared") return 4096;
  return (rule.processPath ? 2048 : 0) + (rule.match === "exact" ? 2 : 0)
    + canonicalDomain(rule.domain).length * 4 + (rule.port ? 1 : 0);
}

globalThis.RulePolicy = Object.freeze({
  expiresAt(value, previous = 0, now = Date.now()) {
    if (value === "keep") return previous || 0;
    if (value === undefined || value === null || value === "" || value === "0") return 0;
    const seconds = Number(value);
    if (![3600, 86400, 604800].includes(seconds)) throw new Error("无效的有效期");
    return Math.floor(now / 1000) + seconds;
  },
  sharedCandidate(rule) {
    const port = Number(rule.port);
    return rule.match === "exact" && Number.isInteger(port) && port > 0 && port <= 65535
      && !rule.processPath && !rule.expiresAt && publicationDomain(rule.domain);
  },
  fixed(row) {
    return row?.decision === "fixed" || row?.decision === "fixed-rule";
  },
  tcp(row) {
    return !row?.network || String(row.network).toLowerCase() === "tcp";
  },
  protected(host) {
    const value = canonicalDomain(host);
    return ["chatgpt.com", "openai.com", "oaistatic.com", "oaiusercontent.com"]
      .some(suffix => value === suffix || value.endsWith("." + suffix));
  },
  matching(row, rules, now = Date.now()) {
    if (this.fixed(row) || !this.tcp(row) || this.protected(row.domain)) return [];
    const host = canonicalDomain(row.domain);
    const path = String(row.processPath || "").replaceAll("/", "\\").toLowerCase();
    return rules.filter((rule) => {
      const domain = canonicalDomain(rule.domain);
      return (!rule.expiresAt || rule.expiresAt > now / 1000)
        && (host === domain || (rule.match === "suffix" && host.endsWith("." + domain)))
        && (!rule.port || Number(rule.port) === Number(row.port))
        && (!rule.processPath || rule.processPath.replaceAll("/", "\\").toLowerCase() === path);
    }).sort((a, b) => rulePriority(b) - rulePriority(a) || (b.updatedAt || 0) - (a.updatedAt || 0));
  },
  consoleURL(value) {
    if (typeof value !== "string" || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/open\/[a-f0-9]{64}$/.test(value)) return "";
    try {
      const url = new URL(value);
      return url.port && url.href === value ? url.href : "";
    } catch { return ""; }
  },
  editConflict(rule, target, editing) {
    const shared = this.sharedCandidate(rule);
    if (this.protected(String(rule.domain || "").trim())) return "该域名由客户端保护，手动规则不能改写。";
    if (editing && (editing.publication === "shared") !== shared) {
      return "此修改会改变发布范围。请保留原条件，或删除原规则后重新添加。";
    }
    if (!this.tcp(target)) return "管理器只处理自适应 TCP 连接，无法更改 UDP 出口。";
    return "";
  },
  publicationLabel(rule) {
    return rule.publication === "shared" ? "订阅候选 · TCP" : "仅本机";
  },
});
