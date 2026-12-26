// 本地持久化管理：对话历史列表、难题母题缓存、错题本、课标大纲

const KEYS = {
  sessions: "lh_sessions_v2",
  hardProblems: "lh_hard_problems_v2",
  mistakes: "mt_mistakes_v1",
  curricula: "mt_curricula_v1",
};

function safeRead(key, fallback) {
  try {
    const val = JSON.parse(localStorage.getItem(key) || "");
    return val ?? fallback;
  } catch {
    return fallback;
  }
}

function safeWrite(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 容量不足时自动裁剪旧会话
    if (key === KEYS.sessions && Array.isArray(value) && value.length > 5) {
      localStorage.setItem(key, JSON.stringify(value.slice(0, Math.floor(value.length / 2))));
    }
  }
}

/* ==================== 对话历史 ==================== */

export function loadSessions() {
  const list = safeRead(KEYS.sessions, []);
  return Array.isArray(list) ? list : [];
}

export function upsertSession(session) {
  const list = loadSessions().filter((s) => s.id !== session.id);
  // 持久化时剥离大体积图片 base64，仅保留文字与图片标记，防止撑爆 localStorage
  const slimMessages = session.messages
    .filter((m) => !m.isTemp)
    .map((m) => ({
      role: m.role,
      text: m.text || "",
      hasImage: Boolean(m.imageDataUrl || m.hasImage),
      skillName: m.skillName || "",
      detectedTopic: m.detectedTopic || "",
    }));

  if (slimMessages.length === 0) return;

  const firstUser = slimMessages.find((m) => m.role === "user");
  const rawTitle = (firstUser?.text || "图片题目对话").replace(/\s+/g, " ").trim();
  const title = rawTitle.length > 22 ? `${rawTitle.slice(0, 22)}...` : rawTitle;

  list.unshift({
    id: session.id,
    title,
    grade: session.grade,
    skillId: session.skillId,
    updatedAt: Date.now(),
    messages: slimMessages,
  });

  safeWrite(KEYS.sessions, list.slice(0, 35));
}

export function deleteSession(id) {
  const next = loadSessions().filter((s) => s.id !== id);
  safeWrite(KEYS.sessions, next);
}

/* ==================== 难题母题缓存 ==================== */

export function loadHardProblems() {
  const list = safeRead(KEYS.hardProblems, []);
  return Array.isArray(list) ? list : [];
}

export function addHardProblem({ topic, content, grade }) {
  const text = String(content || "").trim();
  if (!text) return null;
  const list = loadHardProblems();
  const item = {
    id: Date.now().toString(),
    topic: String(topic || "综合拔高").trim(),
    grade: grade || "",
    content: text.slice(0, 800),
    createdAt: Date.now(),
  };
  list.unshift(item);
  safeWrite(KEYS.hardProblems, list.slice(0, 40));
  return item;
}

export function deleteHardProblem(id) {
  const next = loadHardProblems().filter((x) => x.id !== id);
  safeWrite(KEYS.hardProblems, next);
}

export function buildHardProblemsContext(grade = "", limit = 5) {
  const all = loadHardProblems();
  if (all.length === 0) return "";
  // 优先挑当前年级的真实难题母题
  const sorted = [
    ...all.filter((x) => !grade || x.grade === grade),
    ...all.filter((x) => grade && x.grade !== grade),
  ].slice(0, limit);

  return sorted
    .map(
      (item, idx) =>
        `${idx + 1}. [${item.topic}${item.grade ? ` · ${item.grade}` : ""}] ${item.content}`,
    )
    .join("\n");
}

/* ==================== 错题收藏 ==================== */

export function loadMistakes() {
  const list = safeRead(KEYS.mistakes, []);
  return Array.isArray(list) ? list : [];
}

export function saveMistake(content, skillName) {
  const list = loadMistakes();
  list.unshift({
    id: Date.now().toString(),
    time: new Date().toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }),
    skillName,
    content,
  });
  safeWrite(KEYS.mistakes, list.slice(0, 100));
}

export function deleteMistake(id) {
  const next = loadMistakes().filter((x) => x.id !== id);
  safeWrite(KEYS.mistakes, next);
}

/* ==================== 分年级官方课标大纲 ==================== */

export function loadAllCurricula() {
  return safeRead(KEYS.curricula, {});
}

export function getGradeCurriculum(grade) {
  return loadAllCurricula()[grade] || "";
}

export function saveGradeCurriculum(grade, text) {
  const all = loadAllCurricula();
  const trimmed = String(text || "").trim();
  if (trimmed) {
    all[grade] = trimmed;
  } else {
    delete all[grade];
  }
  safeWrite(KEYS.curricula, all);
}
