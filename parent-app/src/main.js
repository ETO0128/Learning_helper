import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";

const APP_VERSION = "2.4.3";
const API_BASE = "https://study.01280309.xyz";
const CODE_KEY = "lh_parent_app_code";

function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
  if (typeof AbortController === "undefined") {
    return fetch(url, options);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() =>
    clearTimeout(timer),
  );
}

const loginCard = document.getElementById("loginCard");
const board = document.getElementById("board");
const codeInput = document.getElementById("codeInput");
const loginBtn = document.getElementById("loginBtn");
const errMsg = document.getElementById("errMsg");
const refreshBtn = document.getElementById("refreshBtn");
const switchCodeBtn = document.getElementById("switchCodeBtn");

function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

async function loadSummary(code) {
  errMsg.textContent = "";
  refreshBtn.textContent = "刷新中...";
  refreshBtn.disabled = true;

  try {
    const res = await fetchWithTimeout(
      `${API_BASE}/api/parent/summary`,
      {
        headers: code ? { "x-parent-code": code } : {},
      },
      15000,
    );
    const data = await res.json().catch(() => ({}));

    if (res.status === 401) {
      loginCard.classList.remove("hidden");
      board.classList.add("hidden");
      errMsg.textContent = code ? data.error || "口令不正确，请重新输入" : "";
      return;
    }

    if (!res.ok) {
      errMsg.textContent = data.error || "加载失败，请稍后点刷新重试";
      loginCard.classList.remove("hidden");
      return;
    }

    if (code) localStorage.setItem(CODE_KEY, code);
    loginCard.classList.add("hidden");
    board.classList.remove("hidden");

    if (!data.kvBound) {
      document.getElementById("weaknessBox").textContent =
        "云端尚未绑定免费 KV（STUDY_KV），在 Cloudflare 绑定后即可自动同步每日学习动态。";
      return;
    }

    document.getElementById("todayCount").textContent = data.today.count;
    document.getElementById("lastActive").textContent =
      data.today.count > 0 ? data.today.lastActive : "未学习";
    const activeDays = data.last7Days.filter((d) => d.count > 0).length;
    document.getElementById("weekDays").textContent = `${activeDays}/7`;

    const daysGrid = document.getElementById("daysGrid");
    daysGrid.innerHTML = "";
    data.last7Days.forEach((d) => {
      const el = document.createElement("div");
      el.className = `day${d.count > 0 ? " active" : ""}`;
      el.innerHTML = `<div>${d.date.slice(5)}</div><div>${d.count}轮</div>`;
      daysGrid.appendChild(el);
    });

    document.getElementById("weaknessBox").textContent = data.weakness?.summary
      ? `更新时间：${data.weakness.updatedAt}（${data.weakness.grade}）\n\n${data.weakness.summary}`
      : "暂无薄弱点记录。";

    const entriesBox = document.getElementById("entriesBox");
    if (!data.today.entries.length) {
      entriesBox.innerHTML =
        '<div style="color:#71717a;font-size:14px;">今天还没有学习记录。</div>';
    } else {
      const statusMap = {
        weak: "卡壳",
        improved: "有进步",
        mastered: "已掌握",
      };
      entriesBox.innerHTML = data.today.entries
        .map((e) => {
          const badge = e.topic
            ? `<span class="tag">${escapeHtml(e.topic)}${e.status ? ` · ${statusMap[e.status] || e.status}` : ""}</span>`
            : "";
          return `<div class="entry">
            <div class="entry-meta">${e.time} · ${escapeHtml(e.grade)} · ${escapeHtml(e.skillName)}${e.hasImage ? " · 拍题" : ""}${badge}</div>
            <div>${escapeHtml(e.question)}</div>
          </div>`;
        })
        .join("");
    }
  } catch {
    errMsg.textContent = "网络连接失败，请检查网络后点刷新重试。";
    loginCard.classList.remove("hidden");
  } finally {
    refreshBtn.textContent = "刷新";
    refreshBtn.disabled = false;
  }
}

loginBtn.addEventListener("click", () => loadSummary(codeInput.value.trim()));
codeInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadSummary(codeInput.value.trim());
});

refreshBtn.addEventListener("click", () => {
  loadSummary(localStorage.getItem(CODE_KEY) || "");
});

switchCodeBtn.addEventListener("click", () => {
  codeInput.value = localStorage.getItem(CODE_KEY) || "";
  loginCard.classList.remove("hidden");
});

const savedCode = localStorage.getItem(CODE_KEY) || "";
codeInput.value = savedCode;
loadSummary(savedCode);

// 自动检测家长端新版本
function isNewerVersion(remote, local) {
  const r = String(remote || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
  const l = String(local || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((r[i] || 0) > (l[i] || 0)) return true;
    if ((r[i] || 0) < (l[i] || 0)) return false;
  }
  return false;
}

(async function checkParentUpdate() {
  try {
    const res = await fetch(`${API_BASE}/api/version`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.version && isNewerVersion(data.version, APP_VERSION)) {
      const card = document.getElementById("updateCard");
      const text = document.getElementById("updateText");
      const btn = document.getElementById("updateDownloadBtn");
      text.textContent = `发现新版本 v${data.version}`;
      btn.onclick = async () => {
        const url = data.parentApkUrl || `${API_BASE}/download/parent.apk`;
        if (Capacitor.isNativePlatform()) {
          try {
            await Browser.open({ url });
            return;
          } catch {
            // fallback
          }
        }
        window.open(url, "_blank");
      };
      card.classList.remove("hidden");
    }
  } catch {
    // ignore
  }
})();

// AI 督学参谋对话
const aiChatLog = document.getElementById("aiChatLog");
const aiInput = document.getElementById("aiInput");
const aiSendBtn = document.getElementById("aiSendBtn");
const btnTodaySummary = document.getElementById("btnTodaySummary");
const btnGapAnalysis = document.getElementById("btnGapAnalysis");
const aiHistory = [];

function renderAiLog() {
  aiChatLog.innerHTML = "";
  aiHistory.forEach((m) => {
    const div = document.createElement("div");
    div.className = `ai-msg ${m.role}`;
    div.textContent = m.text;
    aiChatLog.appendChild(div);
  });
}

async function askAi(presetText = "") {
  const q = (presetText || aiInput.value).trim();
  if (!q) return;
  if (!presetText) aiInput.value = "";

  aiHistory.push({ role: "user", text: q });
  aiHistory.push({ role: "model", text: "正在结合近 7 天学习记录分析..." });
  renderAiLog();
  aiSendBtn.disabled = true;

  try {
    const code = localStorage.getItem(CODE_KEY) || codeInput.value.trim();
    const res = await fetchWithTimeout(
      `${API_BASE}/api/parent/chat`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(code ? { "x-parent-code": code } : {}),
        },
        body: JSON.stringify({ messages: aiHistory.slice(0, -1) }),
      },
      40000,
    );
    const data = await res.json().catch(() => ({}));
    aiHistory.pop();
    aiHistory.push({
      role: "model",
      text: data.reply || data.error || "分析失败，请稍后重试。",
    });
  } catch {
    aiHistory.pop();
    aiHistory.push({
      role: "model",
      text: "网络连接失败，请检查网络后重试。",
    });
  } finally {
    aiSendBtn.disabled = false;
    renderAiLog();
  }
}

aiSendBtn.addEventListener("click", () => askAi());
aiInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") askAi();
});
btnTodaySummary.addEventListener("click", () =>
  askAi(
    "请根据今天的学习记录，帮我总结孩子今天学了什么、有哪些进步和漏洞，并给一句今晚适合跟孩子沟通的话。",
  ),
);
btnGapAnalysis.addEventListener("click", () =>
  askAi(
    "请综合近 7 天的提问记录和薄弱点，帮我分析孩子目前最突出的 2-3 个知识漏洞，以及接下来在家里怎么针对性督促。",
  ),
);
