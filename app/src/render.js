import katex from "katex";
import { marked } from "marked";

marked.setOptions({
  breaks: true,
  gfm: true,
});

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * 轻量 HTML 安全清洗：剥离 script/iframe/object/embed/style 标签与内联事件/javascript: 协议
 */
function sanitizeHtml(html) {
  if (!html) return "";
  return html
    .replace(/<\s*(script|iframe|object|embed|style|form)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*(script|iframe|object|embed|style|link|meta)[^>]*\/?\s*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*(['"]?)\s*javascript:[^'"\s>]*/gi, '$1=$2#');
}

/**
 * 将包含 LaTeX ($...$ / $$...$$) 和 Markdown 的文本安全渲染为 HTML
 */
export function renderMathMarkdown(rawText) {
  if (!rawText) return "";

  const placeholders = [];
  const hold = (html) => {
    const token = `@@MATH_BLOCK_${placeholders.length}@@`;
    placeholders.push(html);
    return token;
  };

  // 先提取块级公式 $$...$$
  let text = rawText.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => {
    try {
      return hold(
        `<div class="math-block">${katex.renderToString(expr.trim(), {
          displayMode: true,
          throwOnError: false,
        })}</div>`,
      );
    } catch {
      return hold(`<code>${escapeHtml(expr)}</code>`);
    }
  });

  // 再提取行内公式 $...$
  text = text.replace(/\$([^\n$]+?)\$/g, (_, expr) => {
    try {
      return hold(
        katex.renderToString(expr.trim(), {
          displayMode: false,
          throwOnError: false,
        }),
      );
    } catch {
      return hold(`<code>${escapeHtml(expr)}</code>`);
    }
  });

  // 渲染 Markdown 并进行 XSS 清洗
  let html = sanitizeHtml(marked.parse(text));

  // 还原公式 HTML
  placeholders.forEach((rendered, idx) => {
    html = html.replaceAll(`@@MATH_BLOCK_${idx}@@`, rendered);
  });

  return html;
}
