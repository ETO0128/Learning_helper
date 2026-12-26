import katex from "katex";
import { marked } from "marked";

marked.setOptions({
  breaks: true,
  gfm: true,
});

function escapeHtml(str) {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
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

  // 渲染 Markdown
  let html = marked.parse(text);

  // 还原公式 HTML
  placeholders.forEach((rendered, idx) => {
    html = html.replaceAll(`@@MATH_BLOCK_${idx}@@`, rendered);
  });

  return html;
}
