"use strict";

const state = { result: null, accessToken: "", manageToken: "", runId: "", busy: false };
const $ = (selector) => document.querySelector(selector);
const form = $("#audit-form");
const industry = $("#industry");
const dialog = $("#privacy-dialog");
const groupLabels = { category_need: "品类需求问题 / 不含品牌名", brand_awareness: "品牌认知问题 / 含品牌名" };
const statusLabels = { mentioned: "本次回答提到品牌", not_mentioned: "本次回答未提到品牌", unavailable: "本次未获得有效回答" };

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined && text !== null) element.textContent = String(text);
  if (className) element.className = className;
  return element;
}

function append(parent, tag, text, className) {
  const child = node(tag, text, className);
  parent.append(child);
  return child;
}

function safeLink(parent, url, label) {
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) return;
    const link = node("a", label || url);
    link.href = parsed.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer nofollow";
    parent.append(link);
  } catch { /* untrusted links remain unrendered */ }
}

function setError(message) {
  const box = $("#form-error");
  box.textContent = message;
  box.hidden = !message;
}

async function api(path, options = {}) {
  const headers = { Accept: "application/json", ...(options.headers || {}) };
  if (options.body) headers["Content-Type"] = "application/json";
  if (state.accessToken) headers.Authorization = `Bearer ${state.accessToken}`;
  const response = await fetch(path, { ...options, headers });
  if (!response.ok) {
    let message = `请求失败（HTTP ${response.status}）`;
    try { const data = await response.json(); if (data.detail) message = data.detail; } catch { /* no JSON */ }
    throw new Error(message);
  }
  return response.json();
}

industry.addEventListener("change", () => {
  $("#custom-industry-wrap").hidden = industry.value !== "generic";
});

document.querySelectorAll("[data-dialog]").forEach((button) => {
  button.addEventListener("click", () => dialog.showModal());
});
$(".dialog-close").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.busy) return;
  setError("");
  if (!form.reportValidity()) return;
  const includeAI = $("#include-ai").checked;
  state.busy = true;
  $("#submit-button").disabled = true;
  $("#submit-button").textContent = "正在获取真实结果…";
  $("#results").hidden = true;
  $("#progress").hidden = false;
  $("#progress-text").textContent = includeAI ? "正在检查官网，并执行两项 DeepSeek 观察。通常需要 30–120 秒，请勿重复提交。" : "正在检查官网，通常需要 10–45 秒，请勿重复提交。";
  $("#progress").scrollIntoView({ behavior: "smooth", block: "center" });
  try {
    const data = await api("/api/audits", {
      method: "POST",
      body: JSON.stringify({
        brand: $("#brand").value.trim(),
        website_url: $("#website").value.trim(),
        industry: industry.value,
        custom_industry: $("#custom-industry").value.trim(),
        aliases: $("#aliases").value.split(/[，,]/).map((value) => value.trim()).filter(Boolean).slice(0, 8),
        include_ai: includeAI,
        privacy_acknowledged: $("#privacy").checked,
      }),
    });
    state.result = data.result;
    state.accessToken = data.access_token;
    state.manageToken = data.manage_token;
    state.runId = data.run_id;
    try { sessionStorage.setItem("geo-current-audit", JSON.stringify(data)); } catch { /* privacy mode */ }
    renderResult(data.result);
    $("#results").hidden = false;
    $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
    $("#result-title").focus?.();
  } catch (error) { setError(error.message); }
  finally {
    state.busy = false;
    $("#submit-button").disabled = false;
    $("#submit-button").textContent = "开始免费诊断 ↗";
    $("#progress").hidden = true;
  }
});

function renderResult(result) {
  $("#result-subject").textContent = `${result.subject.brand} · ${result.subject.website_url} · ${result.subject.industry_label}`;
  $("#run-id").textContent = `run_id: ${result.run_id}`;
  $("#run-time").textContent = `完成时间: ${result.finished_at || "部分完成"} · 报告到期: ${result.expires_at.slice(0, 10)}`;
  renderWebsite(result.website);
  renderBrand(result.brand_observation || []);
  const list = $("#limitations-list");
  list.replaceChildren();
  (result.limitations || []).forEach((text) => append(list, "li", text));
  $("#lead-status").textContent = "";
  $("#delete-status").textContent = "";
}

function renderWebsite(website) {
  const summary = $("#website-summary");
  const recommendations = $("#website-recommendations");
  const dimensions = $("#website-dimensions");
  const issues = $("#website-issues");
  [summary, recommendations, dimensions, issues].forEach((element) => element.replaceChildren());
  $("#website-source").textContent = website?.source?.name ? `${website.source.name} / 真实扫描` : "官网体检";
  if (!website) {
    append(summary, "div", "本次未执行官网体检", "empty-state");
    return;
  }
  const failed = website.status === "fetch_failed" || website.status === "unavailable";
  const cells = [
    [failed ? "—" : website.score ?? "N/A", failed ? "未形成有效评分" : "技术就绪度 / 100"],
    [failed ? "—" : website.grade ?? "N/A", failed ? "抓取失败或未完成" : "等级"],
    [failed ? "—" : `${website.checks_passed ?? "N/A"} / ${website.checks_run ?? "N/A"}`, "检查通过"],
  ];
  cells.forEach(([value, label]) => {
    const cell = append(summary, "div", "", failed ? "summary-cell failed" : "summary-cell");
    append(cell, "strong", value);
    append(cell, "span", label);
  });
  if (failed) append(recommendations, "p", website.error_message || "官网未能稳定抓取。请先恢复公开访问，再用同一地址复测；兜底分数不会作为网站质量结论。", "empty-state");
  (website.recommendations || []).forEach((item) => {
    const card = append(recommendations, "article", "", "recommendation");
    const body = append(card, "div");
    append(body, "h3", item.title);
    append(body, "p", `修复位置与责任角色：${item.owner}`, "owner");
    append(body, "p", item.action);
    if (item.evidence) append(body, "p", `实际证据：${item.evidence}`);
    if (item.guide_url) safeLink(body, item.guide_url, "查看对应检查说明");
  });
  (website.dimensions || []).forEach((dimension) => {
    const card = append(dimensions, "div", "", "dimension-item");
    append(card, "strong", dimension.label);
    append(card, "span", `${dimension.earned ?? "—"} / ${dimension.possible ?? "—"} · 权重 ${dimension.weight ?? "—"}%`);
  });
  (website.issues || []).forEach((issue) => {
    const card = append(issues, "article", "", "issue-item");
    append(card, "h4", issue.label || issue.id);
    append(card, "p", issue.evidence || "上游未提供证据");
    if (issue.guide_url) safeLink(card, issue.guide_url, "查看检查说明");
  });
}

function renderBrand(observations) {
  const container = $("#brand-observations");
  container.replaceChildren();
  if (!observations.length) {
    append(container, "p", "本次未执行真实品牌观察，或当前服务未配置真实模型。未生成模拟回答，也不显示 0%。", "empty-state");
    return;
  }
  observations.forEach((observation) => {
    const card = append(container, "article", "", "observation");
    const header = append(card, "header", "", "observation-header");
    append(header, "h3", groupLabels[observation.question_group] || observation.question_group);
    append(header, "span", statusLabels[observation.mention_status] || observation.mention_status, `observation-status status-${observation.mention_status}`);
    append(card, "p", observation.question_text, "observation-question");
    if (observation.raw_output) append(card, "div", observation.raw_output, "answer-text");
    else append(card, "p", `本次无有效回答（${observation.error_code || "unavailable"}）。这不是“未提及”，不得换算为 0%。`, "empty-state");
    const traces = observation.tool_trace || [];
    const mode = traces.length ? `真实 Web Tools 轨迹 ${traces.length} 条` : "本次未返回联网工具轨迹";
    append(card, "p", `${observation.provider || "deepseek"} / ${observation.model || "未知模型"} · ${mode} · ${observation.created_at}`, "observation-meta");
    append(card, "p", `完整回答 SHA-256：${observation.output_sha256 || "N/A"} · 上游响应：${observation.provider_response_id || "N/A"}`, "observation-meta");
    if (traces.length) {
      const details = append(card, "details", "", "trace-list");
      append(details, "summary", "查看实际搜索与读取轨迹");
      traces.forEach((trace) => {
        const item = append(details, "div", "", "trace-item");
        append(item, "strong", `${trace.kind || trace.type || "tool"} / ${trace.status || "未知状态"}`);
        append(item, "span", JSON.stringify(trace.action || {}));
      });
    }
    const citations = observation.citations || [];
    if (citations.length) {
      const details = append(card, "details", "", "citation-list");
      append(details, "summary", `查看本次回答引用（${citations.length}）`);
      citations.forEach((citation) => {
        const item = append(details, "div", "", "citation-item");
        safeLink(item, citation.url, citation.title || citation.url);
        if (citation.snippet) append(item, "p", citation.snippet);
      });
    }
  });
}

document.querySelectorAll("[data-export]").forEach((button) => {
  button.addEventListener("click", async () => {
    if (!state.runId) return;
    button.disabled = true;
    $("#export-status").textContent = "正在根据当前 run_id 生成文件，不会重新采样…";
    try {
      const response = await fetch(`/api/audits/${state.runId}/report/${button.dataset.export}`, { headers: { Authorization: `Bearer ${state.accessToken}` } });
      if (!response.ok) {
        let message = `导出失败（HTTP ${response.status}）`;
        try { const data = await response.json(); message = data.detail || message; } catch { /* no JSON */ }
        throw new Error(message);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `geo-audit-${state.runId.slice(0, 8)}.${button.dataset.export}`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      $("#export-status").textContent = "报告已生成，内容与本次诊断一致。";
    } catch (error) { $("#export-status").textContent = error.message; }
    finally { button.disabled = false; }
  });
});

$("#lead-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.runId || !event.target.reportValidity()) return;
  const button = event.target.querySelector("button[type=submit]");
  button.disabled = true;
  $("#lead-status").textContent = "正在提交…";
  try {
    const data = await api(`/api/audits/${state.runId}/leads`, {
      method: "POST",
      body: JSON.stringify({ name: $("#lead-name").value.trim(), email: $("#lead-email").value.trim(), question: $("#lead-question").value.trim(), privacy_acknowledged: $("#lead-privacy").checked }),
    });
    $("#lead-status").textContent = `${data.message}：${data.lead_id}`;
    event.target.reset();
  } catch (error) { $("#lead-status").textContent = error.message; }
  finally { button.disabled = false; }
});

$("#delete-report").addEventListener("click", async () => {
  if (!state.runId || !window.confirm("确定永久删除本次诊断及咨询记录吗？")) return;
  try {
    await api(`/api/audits/${state.runId}`, { method: "DELETE", headers: { Authorization: `Bearer ${state.manageToken}` } });
    $("#delete-status").textContent = "本次诊断数据已删除。";
    try { sessionStorage.removeItem("geo-current-audit"); } catch { /* no-op */ }
    document.querySelectorAll("[data-export]").forEach((button) => { button.disabled = true; });
    $("#lead-form").querySelectorAll("input,textarea,button").forEach((field) => { field.disabled = true; });
  } catch (error) { $("#delete-status").textContent = error.message; }
});
