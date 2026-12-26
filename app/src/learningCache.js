// 本地动态学习画像缓存（Learning Cache）+ 防单一模块垄断的冷却轮转调度
const CACHE_KEY = "mt_learning_cache_v1";

// 本次使用会话内的练习次数，防止同一个高权重知识点垄断整个复习过程
const sessionPracticeCount = new Map();

export function loadLearningCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function saveLearningCache(items) {
  localStorage.setItem(CACHE_KEY, JSON.stringify(items.slice(0, 60)));
}

export function deleteLearningTopic(topic) {
  const next = loadLearningCache().filter((x) => x.topic !== topic);
  saveLearningCache(next);
}

export function markSessionPracticed(topic) {
  if (!topic) return;
  sessionPracticeCount.set(topic, (sessionPracticeCount.get(topic) || 0) + 1);
  const items = loadLearningCache();
  const target = items.find((x) => x.topic === topic);
  if (target) {
    target.lastPracticedAt = Date.now();
    saveLearningCache(items);
  }
}

/**
 * 计算出题优先级：
 * priority = weight + 间隔遗忘加分(最多+2) - 本次会话冷却惩罚(sessionCount * 2.8)
 * 保证高权重薄弱点优先，但只要本次刚练过就会立刻进入冷却，轮换给其他模块。
 */
export function getPrioritizedTopics(limit = 5) {
  const items = loadLearningCache().filter((x) => x.weight > 0.4);
  const now = Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;

  return items
    .map((item) => {
      const daysSince = item.lastPracticedAt
        ? (now - item.lastPracticedAt) / DAY_MS
        : 2;
      const forgettingBoost = Math.min(daysSince * 0.4, 2.0);
      const cooldownPenalty = (sessionPracticeCount.get(item.topic) || 0) * 2.8;
      const priority = item.weight + forgettingBoost - cooldownPenalty;
      return { ...item, priority };
    })
    .sort((a, b) => b.priority - a.priority)
    .slice(0, limit);
}

/**
 * 解析并剥离 AI 回复中附带的 <!--LEARN_LOG:{...}--> 静默标记，更新本地缓存
 */
export function extractAndApplyLearnLogs(rawReply) {
  if (!rawReply) return { cleanText: "", updatedTopics: [] };

  const logRegex = /<!--\s*LEARN_LOG:\s*(\{[\s\S]*?\})\s*-->/g;
  const updatedTopics = [];
  const items = loadLearningCache();
  const now = Date.now();

  let match;
  while ((match = logRegex.exec(rawReply)) !== null) {
    try {
      const entry = JSON.parse(match[1]);
      const topic = String(entry.topic || "").trim();
      const issue = String(entry.issue || "").trim();
      const status = entry.status;
      if (!topic) continue;

      let existing = items.find((x) => x.topic === topic);
      if (!existing) {
        existing = {
          topic,
          issue: issue || "容易卡壳",
          weight: 2.5,
          streak: 0,
          lastPracticedAt: now,
          updatedAt: now,
        };
        items.unshift(existing);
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
        // 连续掌握则更快降频，避免反复刷已经学会的题
        const drop = existing.streak >= 2 ? 1.8 : 1.2;
        existing.weight = Math.max(0, Number((existing.weight - drop).toFixed(1)));
      }

      sessionPracticeCount.set(topic, (sessionPracticeCount.get(topic) || 0) + 1);
      updatedTopics.push({ topic, status, weight: existing.weight });
    } catch {
      // 忽略格式异常的标记
    }
  }

  if (updatedTopics.length > 0) {
    saveLearningCache(items);
  }

  const cleanText = rawReply.replace(logRegex, "").trim();
  return { cleanText, updatedTopics };
}

/**
 * 组装给云端 Worker 的极简学习画像摘要
 */
export function buildLearningContext() {
  const all = loadLearningCache();
  if (all.length === 0) return "";

  const recommended = getPrioritizedTopics(2);
  const weakList = all
    .filter((x) => x.weight > 0.4)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 8);
  const masteredList = all
    .filter((x) => x.weight <= 0.4)
    .slice(0, 5);

  const lines = [];
  if (recommended.length > 0) {
    lines.push(
      "本轮推荐优先复习（已自动避开刚练过的模块，防止死磕同一类题）：" +
        recommended
          .map((x) => `【${x.topic}】(错因:${x.issue}，当前权重:${x.weight}/5)`)
          .join("；"),
    );
  }
  if (weakList.length > 0) {
    lines.push(
      "全部待巩固薄弱点：" +
        weakList
          .map((x) => `${x.topic}(权重${x.weight}, 错因:${x.issue})`)
          .join("；"),
    );
  }
  if (masteredList.length > 0) {
    lines.push(
      "近期已掌握良好（减少重复出题频率）：" +
        masteredList.map((x) => x.topic).join("、"),
    );
  }
  return lines.join("\n");
}
