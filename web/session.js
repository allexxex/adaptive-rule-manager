"use strict";

// Keep the capability within this tab and its random loopback origin.
const managerSession = (() => {
  const fragment = location.hash.slice(1);
  if (fragment) history.replaceState(null, "", "/");
  try {
    if (/^[0-9a-f]{64}$/.test(fragment)) sessionStorage.setItem("manager", fragment);
    return sessionStorage.getItem("manager") || "";
  } catch {
    return fragment;
  }
})();

async function exportRules() {
  const response = await fetch("/api/export", {
    headers: { "X-Manager-Session": managerSession },
    credentials: "omit",
    cache: "no-store",
  });
  if (!response.ok) throw new Error("导出失败，请确认已启用自适应并选中节点。");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await response.blob());
  link.download = "adaptive-rules.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
