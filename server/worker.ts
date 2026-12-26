// Cloudflare Workers 云端转发、动态年级课标接口、安全限流、多模型容灾与家长看板
// 在 Cloudflare 后台 Settings -> Variables and Secrets 中配置：
//   GEMINI_API_KEY  - 必填（Secret），Google AI Studio 申请的 API Key
//   ACCESS_CODE     - 建议填（Secret），学生端内置暗码（例如 0309），防止外人蹭额度
//   PARENT_CODE     - 建议填（Secret），家长端 /parent 看板查看口令
//   DAILY_LIMIT     - 选填（Text），全站每日最大对话次数硬上限，默认 300
// 在 Settings -> Bindings 中绑定免费 KV Namespace：
//   STUDY_KV        - 选填（KV Namespace），用于学习日报、家长看板及限流/防爆破计数

import skillsConfig from "../config/skills.json";
import curriculumConfig from "../config/curriculum.json";

export interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number },
  ): Promise<void>;
}

export interface Env {
  GEMINI_API_KEY?: string;
  ACCESS_CODE?: string;
  PARENT_CODE?: string;
  DAILY_LIMIT?: string;
  STUDY_KV?: KVNamespaceLike;
}

const MAX_BODY_BYTES = 6 * 1024 * 1024; // 6MB 请求体硬上限
const MAX_TEXT_CHARS = 4000; // 单条文本最大字数
const MAX_IMAGES_PER_REQ = 3; // 单次请求最多图片数
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/jpg",
]);

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-access-code, x-parent-code",
};

// 内存级限流兜底（当未绑定 STUDY_KV 或同实例突发请求时生效）
const memRateMap = new Map<string, { count: number; resetAt: number }>();

interface ChatPart {
  text?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
}

interface ChatMessage {
  role: "user" | "model";
  parts: ChatPart[];
}

interface ChatRequestBody {
  skillId?: string;
  grade?: string;
  usePro?: boolean;
  customCurriculum?: string;
  learningContext?: string;
  hardProblemsContext?: string;
  messages?: ChatMessage[];
}

interface StudyLogEntry {
  time: string;
  grade: string;
  skillName: string;
  question: string;
  hasImage: boolean;
  topic?: string;
  status?: string;
}

interface DailyStudyData {
  date: string;
  count: number;
  lastActive: string;
  entries: StudyLogEntry[];
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
      ...CORS_HEADERS,
    },
  });
}

// 常量时间字符串比对，防时序侧信道
function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

function getClientIp(req: Request): string {
  return (
    req.headers.get("CF-Connecting-IP") ||
    req.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

function checkAccessCode(req: Request, env: Env): boolean {
  const expected = env.ACCESS_CODE?.trim();
  if (!expected) return true;
  const provided = req.headers.get("x-access-code")?.trim() || "";
  return timingSafeEqualStr(provided, expected);
}

function getBeijingDateStrings(offsetDays = 0): { date: string; time: string } {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000 + offsetDays * 86400000);
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mi = String(now.getUTCMinutes()).padStart(2, "0");
  return { date: `${yyyy}-${mm}-${dd}`, time: `${hh}:${mi}` };
}

// 单 IP 滑动窗口限流（默认每分钟 12 次）
function checkIpRateLimit(ip: string, limitPerMin = 12): boolean {
  const now = Date.now();
  const entry = memRateMap.get(ip);
  if (!entry || now > entry.resetAt) {
    memRateMap.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= limitPerMin) return false;
  entry.count += 1;
  return true;
}

// 全站每日总请求硬上限（防 API 账单被刷爆）
async function checkAndIncDailyQuota(env: Env): Promise<{ ok: boolean; limit: number }> {
  const limit = Math.max(10, parseInt(env.DAILY_LIMIT || "300", 10) || 300);
  if (!env.STUDY_KV) return { ok: true, limit };
  try {
    const { date } = getBeijingDateStrings(0);
    const key = `quota:${date}`;
    const current = parseInt((await env.STUDY_KV.get(key)) || "0", 10) || 0;
    if (current >= limit) {
      return { ok: false, limit };
    }
    await env.STUDY_KV.put(key, String(current + 1), {
      expirationTtl: 60 * 60 * 36,
    });
    return { ok: true, limit };
  } catch {
    return { ok: true, limit };
  }
}

// 家长端口令防暴力破解（同一 IP 连续输错 5 次锁定 15 分钟）
async function checkParentAuth(
  req: Request,
  env: Env,
): Promise<{ ok: boolean; status: number; error?: string }> {
  const expectedParent = env.PARENT_CODE?.trim();
  if (!expectedParent) return { ok: true, status: 200 };

  const ip = getClientIp(req);
  const lockKey = `pfail:${ip}`;

  if (env.STUDY_KV) {
    try {
      const fails = parseInt((await env.STUDY_KV.get(lockKey)) || "0", 10) || 0;
      if (fails >= 5) {
        return {
          ok: false,
          status: 429,
          error: "口令输错次数过多，请 15 分钟后再试。",
        };
      }
    } catch {
      // ignore
    }
  }

  const provided = req.headers.get("x-parent-code")?.trim() || "";
  if (timingSafeEqualStr(provided, expectedParent)) {
    return { ok: true, status: 200 };
  }

  if (env.STUDY_KV && provided) {
    try {
      const fails = parseInt((await env.STUDY_KV.get(lockKey)) || "0", 10) || 0;
      await env.STUDY_KV.put(lockKey, String(fails + 1), {
        expirationTtl: 60 * 15,
      });
    } catch {
      // ignore
    }
  }

  return { ok: false, status: 401, error: "家长口令不正确，请重新输入。" };
}

// 校验并清洗聊天消息数组，防超大包与非法结构
function sanitizeChatMessages(raw: unknown): {
  ok: boolean;
  error?: string;
  messages: ChatMessage[];
} {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "还没有输入题目或问题。", messages: [] };
  }

  let totalImages = 0;
  const cleaned: ChatMessage[] = [];

  for (const item of raw.slice(-16)) {
    if (!item || typeof item !== "object") continue;
    const msg = item as ChatMessage;
    const role = msg.role === "model" ? "model" : "user";
    if (!Array.isArray(msg.parts)) continue;

    const cleanParts: ChatPart[] = [];
    for (const part of msg.parts) {
      if (!part || typeof part !== "object") continue;
      if (typeof part.text === "string") {
        const t = part.text.trim();
        if (t.length > MAX_TEXT_CHARS) {
          return {
            ok: false,
            error: `单条消息过长（最多 ${MAX_TEXT_CHARS} 字），请精简后再发。`,
            messages: [],
          };
        }
        if (t) cleanParts.push({ text: t });
      } else if (part.inlineData && typeof part.inlineData.data === "string") {
        totalImages += 1;
        if (totalImages > MAX_IMAGES_PER_REQ) {
          return {
            ok: false,
            error: `单次对话最多携带 ${MAX_IMAGES_PER_REQ} 张图片，请新建对话或减少图片。`,
            messages: [],
          };
        }
        const mime = String(part.inlineData.mimeType || "image/jpeg").toLowerCase();
        if (!ALLOWED_MIME_TYPES.has(mime)) {
          return {
            ok: false,
            error: "仅支持 JPG / PNG / WebP 格式的图片。",
            messages: [],
          };
        }
        cleanParts.push({
          inlineData: {
            mimeType: mime === "image/jpg" ? "image/jpeg" : mime,
            data: part.inlineData.data,
          },
        });
      }
    }

    if (cleanParts.length > 0) {
      cleaned.push({ role, parts: cleanParts });
    }
  }

  if (cleaned.length === 0) {
    return { ok: false, error: "消息内容为空。", messages: [] };
  }

  return { ok: true, messages: cleaned };
}

async function recordStudyActivity(
  env: Env,
  params: {
    grade: string;
    skillName: string;
    lastUserMsg: ChatMessage | undefined;
    rawReply: string;
    learningContext?: string;
  },
) {
  if (!env.STUDY_KV) return;
  try {
    const { date, time } = getBeijingDateStrings(0);
    const key = `day:${date}`;
    const existingRaw = await env.STUDY_KV.get(key);
    const daily: DailyStudyData = existingRaw
      ? (JSON.parse(existingRaw) as DailyStudyData)
      : { date, count: 0, lastActive: time, entries: [] };

    const userText =
      params.lastUserMsg?.parts
        ?.map((p) => p.text ?? "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim() || "拍照提问";
    const hasImage = Boolean(
      params.lastUserMsg?.parts?.some((p) => Boolean(p.inlineData)),
    );

    const logMatch = params.rawReply.match(
      /<!--\s*LEARN_LOG:\s*(\{[\s\S]*?\})\s*-->/,
    );
    let topic = "";
    let status = "";
    if (logMatch) {
      try {
        const parsed = JSON.parse(logMatch[1]) as {
          topic?: string;
          status?: string;
        };
        topic = parsed.topic || "";
        status = parsed.status || "";
      } catch {
        // ignore
      }
    }

    daily.count += 1;
    daily.lastActive = time;
    daily.entries.unshift({
      time,
      grade: params.grade,
      skillName: params.skillName,
      question: userText.slice(0, 60),
      hasImage,
      topic,
      status,
    });
    daily.entries = daily.entries.slice(0, 40);

    await env.STUDY_KV.put(key, JSON.stringify(daily), {
      expirationTtl: 60 * 60 * 24 * 30,
    });

    if (params.learningContext?.trim()) {
      await env.STUDY_KV.put(
        "latest:weakness",
        JSON.stringify({
          updatedAt: `${date} ${time}`,
          grade: params.grade,
          summary: params.learningContext.trim().slice(0, 2000),
        }),
        { expirationTtl: 60 * 60 * 24 * 60 },
      );
    }
  } catch (err) {
    console.error("Failed to record study log:", err);
  }
}

function renderParentHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>学习小助手 · 家长督促看板</title>
  <style>
    :root { --bg:#f4f5f7; --card:#fff; --text:#18181b; --muted:#71717a; --primary:#3b5bdb; --soft:#edf2ff; --border:rgba(15,23,42,.08); }
    * { box-sizing:border-box; }
    body { margin:0; padding:16px; background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif; font-size:15px; line-height:1.6; }
    .wrap { max-width:640px; margin:0 auto; }
    h1 { font-size:20px; margin:0 0 4px; }
    .sub { color:var(--muted); font-size:13px; margin-bottom:16px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:16px; margin-bottom:12px; box-shadow:0 1px 3px rgba(15,23,42,.04); }
    .card h2 { font-size:15px; margin:0 0 10px; }
    .grid { display:grid; grid-template-columns:repeat(3,1fr); gap:10px; }
    .stat { background:#f8f9fb; border-radius:10px; padding:10px; text-align:center; }
    .stat-num { font-size:22px; font-weight:700; color:var(--primary); }
    .stat-label { font-size:12px; color:var(--muted); }
    .days { display:grid; grid-template-columns:repeat(7,1fr); gap:6px; margin-top:8px; }
    .day { background:#f8f9fb; border-radius:8px; padding:8px 4px; text-align:center; font-size:12px; }
    .day.active { background:var(--soft); color:var(--primary); font-weight:600; }
    .entry { padding:10px 0; border-bottom:1px solid var(--border); font-size:14px; }
    .entry:last-child { border-bottom:none; padding-bottom:0; }
    .entry-meta { font-size:12px; color:var(--muted); margin-bottom:2px; }
    .tag { display:inline-block; padding:1px 7px; border-radius:999px; font-size:11px; background:var(--soft); color:var(--primary); margin-left:6px; }
    .weak-box { white-space:pre-wrap; font-size:13.5px; color:#3f3f46; background:#f8f9fb; padding:10px 12px; border-radius:10px; }
    .auth-row { display:flex; gap:8px; }
    input { flex:1; padding:10px 12px; border:1px solid var(--border); border-radius:10px; font-size:15px; }
    button { border:none; background:var(--primary); color:#fff; border-radius:10px; padding:10px 16px; font-size:14px; font-weight:600; cursor:pointer; }
    .err { color:#e03131; font-size:13px; margin-top:8px; }
    .hidden { display:none; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>学习小助手 · 家长看板</h1>
    <div class="sub">免安装网页版，微信收藏即可随时查看今日学习动态与薄弱点进展</div>

    <div class="card" id="loginCard">
      <h2>输入家长口令</h2>
      <div class="auth-row">
        <input type="password" id="codeInput" placeholder="请输入家长口令" />
        <button id="loginBtn" type="button">查看</button>
      </div>
      <div class="err" id="errMsg"></div>
    </div>

    <div id="board" class="hidden">
      <div class="card">
        <h2>今日学习概览</h2>
        <div class="grid">
          <div class="stat"><div class="stat-num" id="todayCount">0</div><div class="stat-label">今日对话轮次</div></div>
          <div class="stat"><div class="stat-num" id="lastActive">--:--</div><div class="stat-label">最近活跃时间</div></div>
          <div class="stat"><div class="stat-num" id="weekDays">0/7</div><div class="stat-label">近 7 天学习天数</div></div>
        </div>
        <div class="days" id="daysGrid"></div>
      </div>

      <div class="card">
        <h2>近期薄弱点与掌握进展</h2>
        <div class="weak-box" id="weaknessBox">暂无薄弱点摘要</div>
      </div>

      <div class="card">
        <h2>AI 督学参谋（自动结合近 7 天记录）</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <button id="btnTodaySummary" type="button" style="border:1px solid var(--border);background:#f8f9fb;color:var(--primary);border-radius:999px;padding:5px 12px;font-size:13px;cursor:pointer;">一键生成今日总结</button>
          <button id="btnGapAnalysis" type="button" style="border:1px solid var(--border);background:#f8f9fb;color:var(--primary);border-radius:999px;padding:5px 12px;font-size:13px;cursor:pointer;">分析近期知识漏洞</button>
        </div>
        <div id="aiChatLog" style="display:flex;flex-direction:column;gap:8px;margin-bottom:10px;"></div>
        <div class="auth-row">
          <input type="text" id="aiInput" placeholder="问问孩子最近哪块薄弱、怎么督促..." />
          <button id="aiSendBtn" type="button">询问</button>
        </div>
      </div>

      <div class="card">
        <h2>今日提问记录摘要</h2>
        <div id="entriesBox">今天还没有开始学习。</div>
      </div>
    </div>
  </div>

  <script>
    const codeInput = document.getElementById("codeInput");
    const loginBtn = document.getElementById("loginBtn");
    const errMsg = document.getElementById("errMsg");
    const loginCard = document.getElementById("loginCard");
    const board = document.getElementById("board");

    function esc(s) { return String(s || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }

    async function loadSummary(code) {
      errMsg.textContent = "";
      try {
        const res = await fetch("/api/parent/summary", {
          headers: code ? { "x-parent-code": code } : {}
        });
        const data = await res.json();
        if (!res.ok) {
          errMsg.textContent = data.error || "口令不对，请重试";
          return;
        }
        if (code) localStorage.setItem("lh_parent_code", code);
        loginCard.classList.add("hidden");
        board.classList.remove("hidden");

        if (!data.kvBound) {
          document.getElementById("weaknessBox").textContent = "尚未在 Cloudflare 绑定免费 KV 存储（STUDY_KV），绑定后即可自动同步每日学习动态。";
          return;
        }

        document.getElementById("todayCount").textContent = data.today.count;
        document.getElementById("lastActive").textContent = data.today.count > 0 ? data.today.lastActive : "未学习";
        const activeDays = data.last7Days.filter(d => d.count > 0).length;
        document.getElementById("weekDays").textContent = activeDays + "/7";

        const daysGrid = document.getElementById("daysGrid");
        daysGrid.innerHTML = "";
        data.last7Days.forEach(d => {
          const el = document.createElement("div");
          el.className = "day" + (d.count > 0 ? " active" : "");
          el.innerHTML = "<div>" + esc(d.date.slice(5)) + "</div><div>" + Number(d.count) + "轮</div>";
          daysGrid.appendChild(el);
        });

        document.getElementById("weaknessBox").textContent =
          data.weakness?.summary
            ? ("更新时间：" + data.weakness.updatedAt + "（" + data.weakness.grade + "）\\n\\n" + data.weakness.summary)
            : "暂无薄弱点记录。";

        const entriesBox = document.getElementById("entriesBox");
        if (!data.today.entries.length) {
          entriesBox.innerHTML = '<div style="color:#71717a;font-size:14px;">今天还没有学习记录。</div>';
        } else {
          entriesBox.innerHTML = data.today.entries.map(e => {
            const statusMap = { weak: "卡壳", improved: "有进步", mastered: "已掌握" };
            const badge = e.topic ? '<span class="tag">' + esc(e.topic) + (e.status ? " · " + esc(statusMap[e.status] || e.status) : "") + '</span>' : "";
            return '<div class="entry"><div class="entry-meta">' + esc(e.time) + ' · ' + esc(e.grade) + ' · ' + esc(e.skillName) + (e.hasImage ? ' · 拍题' : '') + badge + '</div><div>' + esc(e.question) + '</div></div>';
          }).join("");
        }
      } catch {
        errMsg.textContent = "网络请求失败，请刷新重试";
      }
    }

    loginBtn.addEventListener("click", () => loadSummary(codeInput.value.trim()));
    codeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") loadSummary(codeInput.value.trim()); });

    const saved = localStorage.getItem("lh_parent_code") || "";
    if (saved) { codeInput.value = saved; loadSummary(saved); } else { loadSummary(""); }

    const aiChatLog = document.getElementById("aiChatLog");
    const aiInput = document.getElementById("aiInput");
    const aiSendBtn = document.getElementById("aiSendBtn");
    const aiHistory = [];

    function renderAiLog() {
      aiChatLog.innerHTML = aiHistory.map(m => {
        const bg = m.role === "user" ? "#edf2ff" : "#f8f9fb";
        const align = m.role === "user" ? "flex-end" : "flex-start";
        return '<div style="align-self:' + align + ';max-width:92%;background:' + bg + ';padding:9px 12px;border-radius:10px;font-size:14px;white-space:pre-wrap;">' + esc(m.text) + '</div>';
      }).join("");
    }

    async function askAi(text) {
      const q = (text || aiInput.value).trim();
      if (!q) return;
      aiInput.value = "";
      aiHistory.push({ role: "user", text: q });
      aiHistory.push({ role: "model", text: "正在结合学习记录分析..." });
      renderAiLog();
      aiSendBtn.disabled = true;
      try {
        const code = localStorage.getItem("lh_parent_code") || codeInput.value.trim();
        const res = await fetch("/api/parent/chat", {
          method: "POST",
          headers: Object.assign({ "Content-Type": "application/json" }, code ? { "x-parent-code": code } : {}),
          body: JSON.stringify({ messages: aiHistory.slice(0, -1) })
        });
        const data = await res.json().catch(() => ({}));
        aiHistory.pop();
        aiHistory.push({ role: "model", text: data.reply || data.error || "分析失败，请重试。" });
      } catch {
        aiHistory.pop();
        aiHistory.push({ role: "model", text: "网络请求失败，请稍后重试。" });
      } finally {
        aiSendBtn.disabled = false;
        renderAiLog();
      }
    }

    aiSendBtn.addEventListener("click", () => askAi(""));
    aiInput.addEventListener("keydown", (e) => { if (e.key === "Enter") askAi(""); });
    document.getElementById("btnTodaySummary").addEventListener("click", () => askAi("请根据今天的学习记录，帮我总结孩子今天学了什么、有哪些进步和漏洞，并给一句今晚适合跟孩子沟通的话。"));
    document.getElementById("btnGapAnalysis").addEventListener("click", () => askAi("请综合近 7 天的提问记录和薄弱点，帮我分析孩子目前最突出的 2-3 个知识漏洞，以及接下来在家里怎么针对性督促。"));
  </script>
</body>
</html>`;
}

export default {
  async fetch(
    req: Request,
    env: Env,
    ctx?: { waitUntil(p: Promise<unknown>): void },
  ): Promise<Response> {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(req.url);
    const grades = curriculumConfig.grades;
    const outlines = curriculumConfig.outlines as Record<string, string>;

    // 1. 健康检查
    if (url.pathname === "/" || url.pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        service: "math-tutor-worker",
        version: skillsConfig.version,
        model: skillsConfig.defaultModel,
        requiresCode: Boolean(env.ACCESS_CODE?.trim()),
        parentBoardEnabled: Boolean(env.STUDY_KV),
      });
    }

    // 1.5 自动检测更新版本接口
    if (url.pathname === "/api/version" && req.method === "GET") {
      const origin = url.origin;
      return jsonResponse({
        version: skillsConfig.version,
        releaseNotes: skillsConfig.releaseNotes || "常规体验优化与问题修复",
        studentApkUrl: `${origin}/download/student.apk`,
        parentApkUrl: `${origin}/download/parent.apk`,
      });
    }

    // 1.6 国内免梯子流式反代下载 GitHub Release 最新裸 APK
    if (
      (url.pathname === "/download/student.apk" ||
        url.pathname === "/download/parent.apk") &&
      req.method === "GET"
    ) {
      const repo = skillsConfig.githubRepo || "ETO0128/Learning_helper";
      const fileName =
        url.pathname === "/download/student.apk"
          ? "learning-helper-student.apk"
          : "learning-helper-parent.apk";
      const ghUrl = `https://github.com/${repo}/releases/download/latest/${fileName}`;

      try {
        const upstream = await fetch(ghUrl, {
          redirect: "follow",
          headers: { "User-Agent": "LearningHelper-Updater/1.0" },
        });
        if (!upstream.ok || !upstream.body) {
          return jsonResponse(
            {
              error: `暂未找到最新安装包（状态码 ${upstream.status}），请稍等 GitHub Actions 发布完成。`,
            },
            404,
          );
        }
        const headers = new Headers(SECURITY_HEADERS);
        headers.set("Content-Type", "application/vnd.android.package-archive");
        headers.set("Content-Disposition", `attachment; filename="${fileName}"`);
        const len = upstream.headers.get("content-length");
        if (len) headers.set("Content-Length", len);
        return new Response(upstream.body, { status: 200, headers });
      } catch {
        return jsonResponse({ error: "下载服务暂时繁忙，请稍后再试。" }, 502);
      }
    }

    // 2. 免安装家长督促看板网页
    if (url.pathname === "/parent" && req.method === "GET") {
      return new Response(renderParentHtml(), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          ...SECURITY_HEADERS,
        },
      });
    }

    // 3. 家长看板数据接口（带防暴力破解保护）
    if (url.pathname === "/api/parent/summary" && req.method === "GET") {
      const auth = await checkParentAuth(req, env);
      if (!auth.ok) {
        return jsonResponse({ error: auth.error }, auth.status);
      }

      if (!env.STUDY_KV) {
        return jsonResponse({
          kvBound: false,
          today: {
            date: getBeijingDateStrings(0).date,
            count: 0,
            lastActive: "",
            entries: [],
          },
          last7Days: [],
          weakness: null,
        });
      }

      const days: Array<{ date: string; count: number }> = [];
      let todayData: DailyStudyData = {
        date: getBeijingDateStrings(0).date,
        count: 0,
        lastActive: "",
        entries: [],
      };

      for (let i = -6; i <= 0; i++) {
        const { date } = getBeijingDateStrings(i);
        const raw = await env.STUDY_KV.get(`day:${date}`);
        if (raw) {
          const parsed = JSON.parse(raw) as DailyStudyData;
          days.push({ date, count: parsed.count || 0 });
          if (i === 0) todayData = parsed;
        } else {
          days.push({ date, count: 0 });
        }
      }

      const weaknessRaw = await env.STUDY_KV.get("latest:weakness");
      const weakness = weaknessRaw ? JSON.parse(weaknessRaw) : null;

      return jsonResponse({
        kvBound: true,
        today: todayData,
        last7Days: days,
        weakness,
      });
    }

    // 3.5 家长端 AI 督学参谋对话接口（带防爆破 + 频率限制 + 每日配额保护）
    if (url.pathname === "/api/parent/chat" && req.method === "POST") {
      const auth = await checkParentAuth(req, env);
      if (!auth.ok) {
        return jsonResponse({ error: auth.error }, auth.status);
      }

      if (!checkIpRateLimit(`parent:${getClientIp(req)}`, 10)) {
        return jsonResponse({ error: "提问太快了，请稍等几秒再试。" }, 429);
      }

      const quota = await checkAndIncDailyQuota(env);
      if (!quota.ok) {
        return jsonResponse(
          { error: `今日全站调用已达保护上限（${quota.limit} 次），明天自动恢复。` },
          429,
        );
      }

      const apiKey = env.GEMINI_API_KEY?.trim();
      if (!apiKey) {
        return jsonResponse({ error: "云端尚未配置 GEMINI_API_KEY。" }, 500);
      }

      let body: { messages?: Array<{ role: "user" | "model"; text: string }> };
      try {
        body = (await req.json()) as {
          messages?: Array<{ role: "user" | "model"; text: string }>;
        };
      } catch {
        return jsonResponse({ error: "请求格式不对。" }, 400);
      }

      const inputMsgs = Array.isArray(body.messages) ? body.messages : [];
      if (inputMsgs.length === 0) {
        return jsonResponse({ error: "请输入想询问的问题。" }, 400);
      }

      const contextLines: string[] = [];
      if (env.STUDY_KV) {
        const weaknessRaw = await env.STUDY_KV.get("latest:weakness");
        if (weaknessRaw) {
          const w = JSON.parse(weaknessRaw) as {
            updatedAt?: string;
            grade?: string;
            summary?: string;
          };
          contextLines.push(
            `【最新薄弱点掌握度（更新于 ${w.updatedAt || ""}，年级：${w.grade || ""}）】\n${w.summary || "无"}`,
          );
        }

        const dayLogs: string[] = [];
        for (let i = -6; i <= 0; i++) {
          const { date } = getBeijingDateStrings(i);
          const raw = await env.STUDY_KV.get(`day:${date}`);
          if (!raw) continue;
          const d = JSON.parse(raw) as DailyStudyData;
          if (!d.count) continue;
          const samples = d.entries
            .slice(0, 10)
            .map(
              (e) =>
                `  - ${e.time} [${e.skillName}] ${e.question}${e.topic ? `（知识点:${e.topic}/${e.status || ""}）` : ""}`,
            )
            .join("\n");
          dayLogs.push(
            `${date}（共 ${d.count} 轮，最近活跃 ${d.lastActive}）：\n${samples}`,
          );
        }
        contextLines.push(
          dayLogs.length > 0
            ? `【近 7 天真实学习记录】\n${dayLogs.join("\n")}`
            : "【近 7 天真实学习记录】暂无记录。",
        );
      } else {
        contextLines.push(
          "【提示】云端尚未绑定 STUDY_KV 存储，目前无法读取历史学习记录。",
        );
      }

      const parentSystemPrompt = `你是一位专业、客观、务实的家庭学习督导顾问，正在与学生的家长（或哥哥）交流。
请严格基于下方【近 7 天真实学习记录】与【最新薄弱点掌握度】如实回答，不要编造不存在的学习记录：
1. 语言平实、克制、不贩卖焦虑，适合家长在手机上快速阅读（短段落、分点、抓重点）。
2. 总结时先客观肯定孩子已付出的努力和有进步的地方，再精准点出最需要优先补的 1–3 个知识漏洞或学习习惯问题。
3. 给出具体、可落地的家庭督促或沟通建议。
4. 尽量使用纯文本分点，不要输出复杂公式源码。

${contextLines.join("\n\n")}`;

      const contents = inputMsgs.slice(-12).map((m) => ({
        role: m.role === "model" ? "model" : "user",
        parts: [{ text: String(m.text || "").slice(0, MAX_TEXT_CHARS) }],
      }));

      const rawQueue = [
        skillsConfig.defaultModel,
        ...(skillsConfig.fallbackModels ?? []),
      ];
      const modelQueue = [...new Set(rawQueue.filter(Boolean))];

      let lastStatus = 502;
      for (const model of modelQueue) {
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        const generationConfig: Record<string, unknown> = {
          temperature: 0.4,
          maxOutputTokens: 1536,
        };
        if (model.startsWith("gemini-4")) {
          generationConfig.thinkingConfig = { thinkingLevel: "low" };
        }
        try {
          const geminiRes = await fetch(geminiUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey,
            },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: parentSystemPrompt }] },
              contents,
              generationConfig,
            }),
            signal: AbortSignal.timeout(30000),
          });
          lastStatus = geminiRes.status;
          if (!geminiRes.ok) continue;

          const geminiData = (await geminiRes.json()) as {
            candidates?: Array<{
              content?: { parts?: Array<{ text?: string; thought?: boolean }> };
            }>;
          };
          const parts = geminiData?.candidates?.[0]?.content?.parts ?? [];
          const reply = parts
            .filter((p) => !p.thought)
            .map((p) => p.text ?? "")
            .join("")
            .trim();

          if (reply) {
            return jsonResponse({ reply, model });
          }
        } catch {
          continue;
        }
      }

      return jsonResponse(
        { error: `AI 参谋暂时连不上（状态码 ${lastStatus}），请稍后重试。` },
        502,
      );
    }

    // 4. Skill、年级列表与前端配置热更新接口
    if (url.pathname === "/api/config" && req.method === "GET") {
      return jsonResponse({
        version: skillsConfig.version,
        appTitle: skillsConfig.appTitle,
        defaultGrade: skillsConfig.defaultGrade,
        grades,
        skills: skillsConfig.skills.map((s) => ({
          id: s.id,
          name: s.name,
          shortName: s.shortName,
          description: s.description,
          placeholder: s.placeholder,
        })),
      });
    }

    // 5. 分年级官方课标大纲拉取接口
    if (url.pathname === "/api/curriculum" && req.method === "GET") {
      const requestedGrade = url.searchParams.get("grade")?.trim();
      if (requestedGrade) {
        return jsonResponse({
          version: curriculumConfig.version,
          grade: requestedGrade,
          outline: outlines[requestedGrade] || "",
        });
      }
      return jsonResponse({
        version: curriculumConfig.version,
        grades,
        outlines,
      });
    }

    // 6. 学生端 Gemini 对话转发接口（暗码校验 + 频率限制 + 每日限额 + 请求体积校验）
    if (url.pathname === "/api/chat" && req.method === "POST") {
      if (!checkAccessCode(req, env)) {
        return jsonResponse(
          { error: "访问口令不对，请点右上角设置检查口令。" },
          401,
        );
      }

      const contentLen = parseInt(req.headers.get("content-length") || "0", 10);
      if (contentLen > MAX_BODY_BYTES) {
        return jsonResponse(
          { error: "发送内容过大（图片可能太多或太大），请减少图片后重试。" },
          413,
        );
      }

      if (!checkIpRateLimit(`student:${getClientIp(req)}`, 12)) {
        return jsonResponse(
          { error: "发送太快了，请稍等几秒钟再发。" },
          429,
        );
      }

      const quota = await checkAndIncDailyQuota(env);
      if (!quota.ok) {
        return jsonResponse(
          {
            error: `今天的学习对话已达每日保护上限（${quota.limit} 次），明天自动恢复。`,
          },
          429,
        );
      }

      const apiKey = env.GEMINI_API_KEY?.trim();
      if (!apiKey) {
        return jsonResponse(
          {
            error:
              "云端还没有配置 GEMINI_API_KEY，请在 Cloudflare Settings -> Variables and Secrets 中填写。",
          },
          500,
        );
      }

      let body: ChatRequestBody;
      try {
        body = (await req.json()) as ChatRequestBody;
      } catch {
        return jsonResponse({ error: "请求格式不对，请重试。" }, 400);
      }

      const sanitized = sanitizeChatMessages(body.messages);
      if (!sanitized.ok) {
        return jsonResponse({ error: sanitized.error }, 400);
      }
      const trimmedMessages = sanitized.messages;

      const grade =
        body.grade && grades.includes(body.grade)
          ? body.grade
          : skillsConfig.defaultGrade;

      const curriculumText =
        body.customCurriculum?.trim().slice(0, 3000) ||
        outlines[grade]?.trim() ||
        "";

      const skill =
        skillsConfig.skills.find((s) => s.id === body.skillId) ??
        skillsConfig.skills[0];

      const baseSystemPrompt = skillsConfig.systemPrompt.replaceAll(
        "{{GRADE}}",
        grade,
      );

      const promptSections = [baseSystemPrompt];

      if (curriculumText) {
        promptSections.push(
          `【当前年级（${grade}）官方课标与教材大纲参考】\n${curriculumText}`,
        );
      } else {
        promptSections.push(
          `【当前年级（${grade}）课标参考】请严格参照中国教育部现行【${grade}】官方课程标准与主流教材知识点体系进行辅导。`,
        );
      }

      promptSections.push(skill.prompt);

      if (body.learningContext && body.learningContext.trim()) {
        promptSections.push(
          `【学生历史薄弱点与掌握度缓存（解题时请优先倾向于用其中易错的知识点/方法来强化练习）】\n${body.learningContext.trim().slice(0, 2000)}`,
        );
      }

      if (body.hardProblemsContext && body.hardProblemsContext.trim()) {
        promptSections.push(
          `【学生收录的真实难题母题库（用于参照命题骨架出受控变式与拔高，严禁凭空瞎编伪难题）】\n${body.hardProblemsContext.trim().slice(0, 3000)}`,
        );
      }

      const fullSystemPrompt = promptSections.join("\n\n");

      const rawQueue = body.usePro
        ? [
            skillsConfig.proModel,
            skillsConfig.defaultModel,
            ...(skillsConfig.fallbackModels ?? []),
          ]
        : [
            skillsConfig.defaultModel,
            ...(skillsConfig.fallbackModels ?? []),
          ];
      const modelQueue = [...new Set(rawQueue.filter(Boolean))];

      let lastStatus = 502;
      for (const model of modelQueue) {
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        const generationConfig: Record<string, unknown> = {
          temperature: 0.4,
          maxOutputTokens: 2048,
        };
        if (model.startsWith("gemini-4")) {
          generationConfig.thinkingConfig = {
            thinkingLevel: body.usePro ? "high" : "medium",
          };
        }

        try {
          const geminiRes = await fetch(geminiUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey,
            },
            body: JSON.stringify({
              systemInstruction: {
                parts: [{ text: fullSystemPrompt }],
              },
              contents: trimmedMessages,
              generationConfig,
            }),
            signal: AbortSignal.timeout(35000),
          });

          lastStatus = geminiRes.status;
          if (!geminiRes.ok) {
            console.error(
              `Gemini API error (${model}):`,
              geminiRes.status,
              await geminiRes.text().catch(() => ""),
            );
            continue;
          }

          const geminiData = (await geminiRes.json()) as {
            candidates?: Array<{
              content?: { parts?: Array<{ text?: string; thought?: boolean }> };
            }>;
          };

          const candidate = geminiData?.candidates?.[0];
          const parts = candidate?.content?.parts ?? [];
          const reply = parts
            .filter((p) => !p.thought)
            .map((p) => p.text ?? "")
            .join("")
            .trim();

          if (!reply) {
            return jsonResponse(
              {
                error:
                  "没有看清这道题，可以换个角度拍清楚再发一次吗？",
              },
              200,
            );
          }

          const lastUserMsg = [...trimmedMessages]
            .reverse()
            .find((m) => m.role === "user");

          const logTask = recordStudyActivity(env, {
            grade,
            skillName: skill.shortName || skill.name,
            lastUserMsg,
            rawReply: reply,
            learningContext: body.learningContext,
          });
          if (ctx?.waitUntil) {
            ctx.waitUntil(logTask);
          } else {
            await logTask;
          }

          return jsonResponse({
            reply,
            model,
            grade,
            skillId: skill.id,
          });
        } catch (err) {
          console.error(`Fetch Gemini failed (${model}):`, err);
          continue;
        }
      }

      if (lastStatus === 429) {
        return jsonResponse(
          { error: "当前请求太频繁，等 10 秒钟再试一次。" },
          429,
        );
      }
      return jsonResponse(
        {
          error: `暂时连不上模型服务（状态码 ${lastStatus}），请稍后再试。`,
        },
        502,
      );
    }

    return jsonResponse({ error: "Not Found" }, 404);
  },
};
