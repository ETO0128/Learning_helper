// Cloudflare Workers 云端转发、动态年级课标接口与 Skill 热更新服务
// 在 Cloudflare 后台 Settings -> Variables and Secrets 中配置：
//   GEMINI_API_KEY  - 必填（Secret），Google AI Studio 申请的 API Key
//   ACCESS_CODE     - 选填（Secret），简单访问口令；不填则默认免口令直接可用

import skillsConfig from "../config/skills.json";
import curriculumConfig from "../config/curriculum.json";

export interface Env {
  GEMINI_API_KEY?: string;
  ACCESS_CODE?: string;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-access-code",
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

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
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
      });
    }

    // 2. Skill、年级列表与前端配置热更新接口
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

    // 3. 分年级官方课标大纲拉取接口（供 App 内按年级同步更新）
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

    // 4. Gemini 对话转发接口
    if (url.pathname === "/api/chat" && req.method === "POST") {
      if (!checkAccessCode(req, env)) {
        return jsonResponse(
          { error: "访问口令不对哦，请点右上角设置检查一下口令。" },
          401,
        );
      }

      const apiKey = env.GEMINI_API_KEY?.trim();
      if (!apiKey) {
        return jsonResponse(
          {
            error:
              "云端还没有配置 GEMINI_API_KEY，请让哥哥在 Cloudflare 后台填一下。",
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
        return jsonResponse({ error: "还没有输入题目或问题哦。" }, 400);
      }

      const grade =
        body.grade && grades.includes(body.grade)
          ? body.grade
          : skillsConfig.defaultGrade;

      // 优先使用 App 内更新的官方课标/教材目录，其次使用云端接口配置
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
          `【学生历史薄弱点与掌握度缓存（系统自动维护）】\n${body.learningContext.trim()}`,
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
            // 503/429/404/400/5xx 自动切下一个备用模型重试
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
                  "小助手没有看清这道题，可以换个角度拍清楚再发一次吗？",
              },
              200,
            );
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
          { error: "小助手刚才太忙了，等 10 秒钟再发一次试试吧！" },
          429,
        );
      }
      return jsonResponse(
        {
          error: `小助手暂时连不上（状态码 ${lastStatus}），请稍后再试一次。`,
        },
        502,
      );
    }

    return jsonResponse({ error: "Not Found" }, 404);
  },
};
