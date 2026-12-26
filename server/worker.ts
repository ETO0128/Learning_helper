// Cloudflare Workers 云端转发与 Skill 热更新服务
// 在 Cloudflare 后台 Settings -> Variables and Secrets 中配置：
//   GEMINI_API_KEY  - 必填（Secret），Google AI Studio 申请的 API Key
//   ACCESS_CODE     - 选填（Secret），简单访问口令；不填则默认免口令直接可用

import skillsConfig from "../config/skills.json";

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
  usePro?: boolean;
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

    // 2. Skill 与前端配置热更新接口
    if (url.pathname === "/api/config" && req.method === "GET") {
      return jsonResponse({
        version: skillsConfig.version,
        appTitle: skillsConfig.appTitle,
        skills: skillsConfig.skills.map((s) => ({
          id: s.id,
          name: s.name,
          shortName: s.shortName,
          description: s.description,
          placeholder: s.placeholder,
        })),
      });
    }

    // 3. Gemini 对话转发接口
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

      const skill =
        skillsConfig.skills.find((s) => s.id === body.skillId) ??
        skillsConfig.skills[0];

      const fullSystemPrompt = `${skillsConfig.systemPrompt}\n\n${skill.prompt}`;
      const model = skillsConfig.defaultModel;
      const thinkingLevel = body.usePro ? "high" : "low";

      // 限制最近 16 轮对话，避免上下文过长
      const trimmedMessages = messages.slice(-16);

      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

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
            generationConfig: {
              temperature: 0.4,
              maxOutputTokens: 1536,
              thinkingConfig: {
                thinkingLevel,
              },
            },
          }),
        });

        const geminiData = (await geminiRes.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string; thought?: boolean }> };
          }>;
        };

        if (!geminiRes.ok) {
          console.error("Gemini API error:", geminiRes.status, geminiData);
          if (geminiRes.status === 429) {
            return jsonResponse(
              { error: "小助手刚才太忙了，等 10 秒钟再发一次试试吧！" },
              429,
            );
          }
          return jsonResponse(
            {
              error: `小助手暂时连不上（状态码 ${geminiRes.status}），请稍后再试。`,
            },
            502,
          );
        }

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
          thinkingLevel,
          skillId: skill.id,
        });
      } catch (err) {
        console.error("Fetch Gemini failed:", err);
        return jsonResponse(
          { error: "网络有点卡顿，请稍后再试一次。" },
          502,
        );
      }
    }

    return jsonResponse({ error: "Not Found" }, 404);
  },
};
