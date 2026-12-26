// 分学科动态学习画像缓存（Learning Cache）+ 防单一模块垄断的冷却轮转调度
// 存储结构：按学科独立数组分桶 { "数学": [...], "语文": [...], "英语": [...] }

const CACHE_KEY_V2 = "mt_learning_cache_v2";
const LEGACY_CACHE_KEY_V1 = "mt_learning_cache_v1";

export const SUBJECTS = [
  "数学",
  "语文",
  "英语",
  "物理",
  "化学",
  "道法",
  "历史",
  "科学",
  "综合",
];

// 本次使用会话内的练习次数，按 "学科::知识点" 计数，防止单一高权重模块垄断
const sessionPracticeCount = new Map();

export function normalizeSubject(raw) {
  const s = String(raw || "").trim();
  if (SUBJECTS.includes(s)) return s;
  for (const known of SUBJECTS) {
    if (s.includes(known)) return known;
  }
  return "综合";
}

// 根据文本关键词进行轻量本地学科兜底推断
export function inferSubjectFromText(text) {
  const t = String(text || "");
  if (/[a-zA-Z]{4,}|单词|语法|时态|完形|阅读理解|作文|英语|过去式|从句/.test(t)) {
    if (/英语|单词|语法|时态|完形|过去式|从句|[a-zA-Z]{5,}/.test(t)) return "英语";
  }
  if (/古诗|文言文|修辞|比喻|拟人|中心思想|段意|赏析|句子作用|阅读理解|语文|作文|仿写|成语/.test(t)) {
    return "语文";
  }
  if (/电路|电阻|欧姆|压强|浮力|透镜|折射|牛顿|速度|密度|物理/.test(t)) {
    return "物理";
  }
  if (/化学|方程式配平|酸碱盐|溶液|分子|原子|氧气|二氧化碳/.test(t)) {
    return "化学";
  }
  if (/方程|分数|百分数|比例|圆|圆柱|圆锥|面积|周长|三角形|应用题|算式|计算|几分之几|单位1|单位“1”|鸡兔同笼|数学|[+\-×÷=]/.test(t)) {
    return "数学";
  }
  return "综合";
}

function migrateLegacyCacheIfNeeded() {
  const existingV2 = localStorage.getItem(CACHE_KEY_V2);
  if (existingV2) return;
  const legacyRaw = localStorage.getItem(LEGACY_CACHE_KEY_V1);
  if (!legacyRaw) return;
  try {
    const arr = JSON.parse(legacyRaw);
    if (Array.isArray(arr) && arr.length > 0) {
      const buckets = {};
      arr.forEach((item) => {
        const subj = normalizeSubject(item.subject || inferSubjectFromText(item.topic));
        if (!buckets[subj]) buckets[subj] = [];
        buckets[subj].push({ ...item, subject: subj });
      });
      localStorage.setItem(CACHE_KEY_V2, JSON.stringify(buckets));
    }
  } catch {
    // ignore
  }
}

export function loadLearningBuckets() {
  migrateLegacyCacheIfNeeded();
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY_V2) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

export function saveLearningBuckets(buckets) {
  localStorage.setItem(CACHE_KEY_V2, JSON.stringify(buckets));
}

export function loadLearningCache(subject = "") {
  const buckets = loadLearningBuckets();
  if (subject && subject !== "全部") {
    const list = buckets[subject];
    return Array.isArray(list) ? list : [];
  }
  return Object.entries(buckets).flatMap(([subj, list]) =>
    Array.isArray(list) ? list.map((item) => ({ ...item, subject: item.subject || subj })) : [],
  );
}

export function deleteLearningTopic(topic, subject) {
  const buckets = loadLearningBuckets();
  if (subject && Array.isArray(buckets[subject])) {
    buckets[subject] = buckets[subject].filter((x) => x.topic !== topic);
    if (buckets[subject].length === 0) delete buckets[subject];
  } else {
    Object.keys(buckets).forEach((subj) => {
      buckets[subj] = (buckets[subj] || []).filter((x) => x.topic !== topic);
      if (buckets[subj].length === 0) delete buckets[subj];
    });
  }
  saveLearningBuckets(buckets);
}

export function markSessionPracticed(topic, subject = "综合") {
  if (!topic) return;
  const subj = normalizeSubject(subject);
  const key = `${subj}::${topic}`;
  sessionPracticeCount.set(key, (sessionPracticeCount.get(key) || 0) + 1);

  const buckets = loadLearningBuckets();
  const list = buckets[subj];
  if (Array.isArray(list)) {
    const target = list.find((x) => x.topic === topic);
    if (target) {
      target.lastPracticedAt = Date.now();
      saveLearningBuckets(buckets);
    }
  }
}

/**
 * 计算出题优先级：
 * priority = weight + min(daysSinceLast * 0.4, 2.0) - sessionCount * 2.8
 * - 高权重薄弱点优先；
 * - 距上次练习越久，遗忘加分越高（上限 +2.0）；
 * - 本次会话刚练过的知识点立刻扣除 2.8 分进入冷却，自动轮换给其他模块，防止饥饿/垄断。
 */
export function getPrioritizedTopics(limit = 5, subject = "") {
  const items = loadLearningCache(subject).filter((x) => x.weight > 0.4);
  const now = Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;

  return items
    .map((item) => {
      const subj = normalizeSubject(item.subject);
      const daysSince = item.lastPracticedAt
        ? (now - item.lastPracticedAt) / DAY_MS
        : 2;
      const forgettingBoost = Math.min(daysSince * 0.4, 2.0);
      const cooldownPenalty =
        (sessionPracticeCount.get(`${subj}::${item.topic}`) || 0) * 2.8;
      const priority = item.weight + forgettingBoost - cooldownPenalty;
      return { ...item, subject: subj, priority };
    })
    .sort((a, b) => b.priority - a.priority)
    .slice(0, limit);
}

/**
 * 解析并剥离 AI 回复中的 <!--SESSION_META:{...}--> 与 <!--LEARN_LOG:{...}-->，
 * 按学科独立数组更新本地缓存。
 */
export function extractAndApplyAiMetadata(rawReply, fallbackSubject = "综合") {
  if (!rawReply) {
    return { cleanText: "", sessionMeta: null, updatedTopics: [] };
  }

  let sessionMeta = null;
  const metaRegex = /<!--\s*SESSION_META:\s*(\{[\s\S]*?\})\s*-->/g;
  let metaMatch;
  while ((metaMatch = metaRegex.exec(rawReply)) !== null) {
    try {
      const parsed = JSON.parse(metaMatch[1]);
      if (parsed.subject || parsed.title) {
        sessionMeta = {
          subject: parsed.subject ? normalizeSubject(parsed.subject) : "",
          title: String(parsed.title || "").trim(),
        };
      }
    } catch {
      // ignore
    }
  }

  const logRegex = /<!--\s*LEARN_LOG:\s*(\{[\s\S]*?\})\s*-->/g;
  const updatedTopics = [];
  const buckets = loadLearningBuckets();
  const now = Date.now();

  let logMatch;
  while ((logMatch = logRegex.exec(rawReply)) !== null) {
    try {
      const entry = JSON.parse(logMatch[1]);
      const topic = String(entry.topic || "").trim();
      const issue = String(entry.issue || "").trim();
      const status = entry.status;
      if (!topic) continue;

      const subject = normalizeSubject(
        entry.subject || sessionMeta?.subject || fallbackSubject,
      );
      if (!Array.isArray(buckets[subject])) {
        buckets[subject] = [];
      }
      const list = buckets[subject];

      let existing = list.find((x) => x.topic === topic);
      if (!existing) {
        existing = {
          subject,
          topic,
          issue: issue || "容易卡壳",
          weight: 2.5,
          streak: 0,
          lastPracticedAt: now,
          updatedAt: now,
        };
        list.unshift(existing);
      }

      if (issue) existing.issue = issue;
      existing.lastPracticedAt = now;
      existing.updatedAt = now;

      if (status === "weak") {
        existing.weight = Math.min(5, Number((existing.weight + 1).toFixed(1)));
        existing.streak = 0;
      } else if (status === "improved") {
        existing.weight = Math.max(0.5, Number((existing.weight - 0.5).toFixed(1)));
        existing.streak = (existing.streak || 0) + 1;
      } else if (status === "mastered") {
        existing.streak = (existing.streak || 0) + 1;
        const drop = existing.streak >= 2 ? 1.8 : 1.2;
        existing.weight = Math.max(0, Number((existing.weight - drop).toFixed(1)));
      }

      buckets[subject] = list.slice(0, 40);
      const countKey = `${subject}::${topic}`;
      sessionPracticeCount.set(countKey, (sessionPracticeCount.get(countKey) || 0) + 1);
      updatedTopics.push({ subject, topic, status, weight: existing.weight });
    } catch {
      // ignore
    }
  }

  if (updatedTopics.length > 0) {
    saveLearningBuckets(buckets);
  }

  const cleanText = rawReply
    .replace(metaRegex, "")
    .replace(logRegex, "")
    .trim();

  return { cleanText, sessionMeta, updatedTopics };
}

/**
 * 组装给云端 Worker 的学习画像摘要（按当前学科精准筛选，避免跨科干扰）
 */
export function buildLearningContext(subject = "") {
  const filterSubj = subject && subject !== "综合" ? subject : "";
  const all = loadLearningCache(filterSubj);
  if (all.length === 0) return "";

  const recommended = getPrioritizedTopics(2, filterSubj);
  const weakList = all
    .filter((x) => x.weight > 0.4)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 8);
  const masteredList = all
    .filter((x) => x.weight <= 0.4)
    .slice(0, 5);

  const lines = [];
  if (filterSubj) {
    lines.push(`当前学科范围：${filterSubj}`);
  }
  if (recommended.length > 0) {
    lines.push(
      "本轮推荐优先复习（已自动避开刚练过的模块，防止死磕同一类题）：" +
        recommended
          .map(
            (x) =>
              `[${x.subject}]【${x.topic}】(错因:${x.issue}，当前权重:${x.weight}/5)`,
          )
          .join("；"),
    );
  }
  if (weakList.length > 0) {
    lines.push(
      "待巩固薄弱点：" +
        weakList
          .map((x) => `[${x.subject}]${x.topic}(权重${x.weight}, 错因:${x.issue})`)
          .join("；"),
    );
  }
  if (masteredList.length > 0) {
    lines.push(
      "近期已掌握良好（减少重复出题频率）：" +
        masteredList.map((x) => `[${x.subject}]${x.topic}`).join("、"),
    );
  }
  return lines.join("\n");
}
