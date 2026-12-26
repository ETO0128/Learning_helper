// 本地持久化管理：按学科分桶的难题母题库、规范命名对话历史、错题本、课标大纲
import { inferSubjectFromText, normalizeSubject } from "./learningCache.js";

const KEYS = {
  sessions: "lh_sessions_v2",
  hardProblemsV3: "lh_hard_problems_v3", // 按学科分桶：{ "数学": [...], "语文": [...] }
  legacyHardV2: "lh_hard_problems_v2",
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
    if (key === KEYS.sessions && Array.isArray(value) && value.length > 5) {
      localStorage.setItem(
        key,
        JSON.stringify(value.slice(0, Math.floor(value.length / 2))),
      );
    }
  }
}

/* ==================== 规范命名对话历史（自动带 [学科] 前缀） ==================== */

export function formatSessionTitle(subject, rawTitle) {
  const subj = normalizeSubject(subject);
  const cleaned = String(rawTitle || "")
    .replace(/^\[[^\]]+\]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  const base = cleaned || "学习对话";
  const shortBase = base.length > 18 ? `${base.slice(0, 18)}...` : base;
  return `[${subj}] ${shortBase}`;
}

export function loadSessions() {
  const list = safeRead(KEYS.sessions, []);
  return Array.isArray(list) ? list : [];
}

export function upsertSession(session) {
  const list = loadSessions().filter((s) => s.id !== session.id);
  const slimMessages = session.messages
    .filter((m) => !m.isTemp)
    .map((m) => ({
      role: m.role,
      text: m.text || "",
      hasImage: Boolean(m.imageDataUrl || m.imageId || m.hasImage),
      imageId: m.imageId || "",
      skillName: m.skillName || "",
      detectedTopic: m.detectedTopic || "",
      detectedSubject: m.detectedSubject || "",
    }));

  if (slimMessages.length === 0) return;

  const firstUser = slimMessages.find((m) => m.role === "user");
  const subject = normalizeSubject(
    session.subject || inferSubjectFromText(firstUser?.text || ""),
  );
  const title = formatSessionTitle(
    subject,
    session.title || firstUser?.text || "图片题目对话",
  );

  list.unshift({
    id: session.id,
    subject,
    title,
    grade: session.grade,
    skillId: session.skillId,
    updatedAt: Date.now(),
    messages: slimMessages,
  });

  safeWrite(KEYS.sessions, list.slice(0, 40));
}

export function deleteSession(id) {
  const next = loadSessions().filter((s) => s.id !== id);
  safeWrite(KEYS.sessions, next);
}

/* ==================== 难题母题缓存（按学科独立数组分桶存储） ==================== */

function migrateLegacyHardIfNeeded() {
  if (localStorage.getItem(KEYS.hardProblemsV3)) return;
  const legacy = safeRead(KEYS.legacyHardV2, []);
  if (Array.isArray(legacy) && legacy.length > 0) {
    const buckets = {};
    legacy.forEach((item) => {
      const subj = normalizeSubject(
        item.subject || inferSubjectFromText(`${item.topic} ${item.content}`),
      );
      if (!buckets[subj]) buckets[subj] = [];
      buckets[subj].push({ ...item, subject: subj });
    });
    safeWrite(KEYS.hardProblemsV3, buckets);
  }
}

export function loadHardProblemBuckets() {
  migrateLegacyHardIfNeeded();
  const raw = safeRead(KEYS.hardProblemsV3, {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

export function loadHardProblems(subject = "") {
  const buckets = loadHardProblemBuckets();
  if (subject && subject !== "全部") {
    return Array.isArray(buckets[subject]) ? buckets[subject] : [];
  }
  return Object.entries(buckets)
    .flatMap(([subj, list]) =>
      Array.isArray(list) ? list.map((x) => ({ ...x, subject: x.subject || subj })) : [],
    )
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export function addHardProblem({ subject, topic, content, grade }) {
  const text = String(content || "").trim();
  if (!text) return null;
  const subj = normalizeSubject(subject || inferSubjectFromText(`${topic} ${text}`));
  const buckets = loadHardProblemBuckets();
  if (!Array.isArray(buckets[subj])) buckets[subj] = [];

  const item = {
    id: Date.now().toString(),
    subject: subj,
    topic: String(topic || "综合拔高").trim(),
    grade: grade || "",
    content: text.slice(0, 800),
    createdAt: Date.now(),
  };
  buckets[subj].unshift(item);
  buckets[subj] = buckets[subj].slice(0, 30);
  safeWrite(KEYS.hardProblemsV3, buckets);
  return item;
}

export function deleteHardProblem(id, subject = "") {
  const buckets = loadHardProblemBuckets();
  if (subject && Array.isArray(buckets[subject])) {
    buckets[subject] = buckets[subject].filter((x) => x.id !== id);
    if (buckets[subject].length === 0) delete buckets[subject];
  } else {
    Object.keys(buckets).forEach((subj) => {
      buckets[subj] = (buckets[subj] || []).filter((x) => x.id !== id);
      if (buckets[subj].length === 0) delete buckets[subj];
    });
  }
  safeWrite(KEYS.hardProblemsV3, buckets);
}

export function buildHardProblemsContext(grade = "", subject = "", limit = 5) {
  const filterSubj = subject && subject !== "综合" ? subject : "";
  const all = loadHardProblems(filterSubj);
  if (all.length === 0) return "";
  const sorted = [
    ...all.filter((x) => !grade || x.grade === grade),
    ...all.filter((x) => grade && x.grade !== grade),
  ].slice(0, limit);

  return sorted
    .map(
      (item, idx) =>
        `${idx + 1}. [${item.subject} · ${item.topic}${item.grade ? ` · ${item.grade}` : ""}] ${item.content}`,
    )
    .join("\n");
}

/* ==================== 错题收藏（带学科标记） ==================== */

export function loadMistakes(subject = "") {
  const list = safeRead(KEYS.mistakes, []);
  const arr = Array.isArray(list) ? list : [];
  if (subject && subject !== "全部") {
    return arr.filter((x) => (x.subject || inferSubjectFromText(x.content)) === subject);
  }
  return arr;
}

export function saveMistake(content, skillName, subject = "") {
  const list = loadMistakes();
  const subj = normalizeSubject(subject || inferSubjectFromText(content));
  list.unshift({
    id: Date.now().toString(),
    subject: subj,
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
