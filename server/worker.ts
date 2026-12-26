// Cloudflare Workers 云端转发、动态年级课标接口、多模型容灾与免安装家长看板
// 在 Cloudflare 后台 Settings -> Variables and Secrets 中配置：
//   GEMINI_API_KEY  - 必填（Secret），Google AI Studio 申请的 API Key
//   ACCESS_CODE     - 选填（Secret），学生端访问口令；不填则默认免口令
//   PARENT_CODE     - 选填（Secret），家长端 /parent 看板查看口令（建议设置，如 4-6 位数字）
// 在 Settings -> Bindings 中可选绑定一个免费 KV Namespace，变量名填：
//   STUDY_KV        - 选填（KV Namespace），绑定后自动记录学习日报供 /parent 查看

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
  STUDY_KV?: KVNamespaceLike;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-access-code, x-parent-code",
};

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
      ...CORS_HEADERS,
    },
  });
}

function checkAccessCode(req: Request, env: Env): boolean {
  const expected = env.ACCESS_CODE?.trim();
  if (!expected) return true;
  const provided = req.headers.get("x-access-code")?.trim();
  return provided === expected;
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

    // 保留 30 天
    await env.STUDY_KV.put(key, JSON.stringify(daily), {
      expirationTtl: 60 * 60 * 24 * 30,
    });

    if (params.learningContext?.trim()) {
      await env.STUDY_KV.put(
        "latest:weakness",
        JSON.stringify({
          updatedAt: `${date} ${time}`,
          grade: params.grade,
          summary: params.learningContext.trim(),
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
        <h2>今日提问记录摘要</h2>
        <div id="entriesBox">今天还没有开始学习哦。</div>
      </div>
    </div>
  </div>

  <script>
    const codeInput = document.getElementById("codeInput");
    const loginBtn = document.getElementById("loginBtn");
    const errMsg = document.getElementById("errMsg");
    const loginCard = document.getElementById("loginCard");
    const board = document.getElementById("board");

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
          el.innerHTML = "<div>" + d.date.slice(5) + "</div><div>" + d.count + "轮</div>";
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
            const badge = e.topic ? '<span class="tag">' + e.topic + (e.status ? " · " + (statusMap[e.status] || e.status) : "") + '</span>' : "";
            return '<div class="entry"><div class="entry-meta">' + e.time + ' · ' + e.grade + ' · ' + e.skillName + (e.hasImage ? ' · 📷拍题' : '') + badge + '</div><div>' + e.question.replace(/</g, "&lt;") + '</div></div>';
          }).join("");
        }
      } catch {
        errMsg.textContent = "网络请求失败，请刷新重试";
      }
    }

    loginBtn.addEventListener("click", () => loadSummary(codeInput.value.trim()));
    codeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") loadSummary(codeInput.value.trim()); });

    const saved = localStorage.getItem("lh_parent_code") || "";
    if (saved) {
      codeInput.value = saved;
      loadSummary(saved);
    } else {
      loadSummary("");
    }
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

    // 2. 免安装家长督促看板网页
    if (url.pathname === "/parent" && req.method === "GET") {
      return new Response(renderParentHtml(), {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // 3. 家长看板数据接口
    if (url.pathname === "/api/parent/summary" && req.method === "GET") {
      const expectedParent = env.PARENT_CODE?.trim();
      if (expectedParent) {
        const provided = req.headers.get("x-parent-code")?.trim();
        if (provided !== expectedParent) {
          return jsonResponse({ error: "家长口令不正确，请重新输入。" }, 401);
        }
      }

      if (!env.STUDY_KV) {
        return jsonResponse({
          kvBound: false,
          today: { date: getBeijingDateStrings(0).date, count: 0, lastActive: "", entries: [] },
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

    // 6. Gemini 对话转发接口
    if (url.pathname === "/api/chat" && req.method === "POST") {
      if (!checkAccessCode(req, env)) {
        return jsonResponse(
          { error: "访问口令不对，请点右上角设置检查口令。" },
          401,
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

      const messages = Array.isArray(body.messages) ? body.messages : [];
      if (messages.length === 0) {
        return jsonResponse({ error: "还没有输入题目或问题。" }, 400);
      }

      const grade =
        body.grade && grades.includes(body.grade)
          ? body.grade
          : skillsConfig.defaultGrade;

      const curriculumText =
        body.customCurriculum?.trim() || outlines[grade]?.trim() || "";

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
          `【学生历史薄弱点与掌握度缓存（解题时请优先倾向于用其中易错的知识点/方法来强化练习）】\n${body.learningContext.trim()}`,
        );
      }

      if (body.hardProblemsContext && body.hardProblemsContext.trim()) {
        promptSections.push(
          `【学生收录的真实难题母题库（用于参照命题骨架出受控变式与拔高，严禁凭空瞎编伪难题）】\n${body.hardProblemsContext.trim()}`,
        );
      }

      const fullSystemPrompt = promptSections.join("\n\n");
      const trimmedMessages = messages.slice(-16);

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
