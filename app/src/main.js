import "katex/dist/katex.min.css";
import "./style.css";
import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";
import { Camera, CameraResultType, CameraSource } from "@capacitor/camera";
import {
  APP_VERSION,
  DEFAULT_ACCESS_CODE,
  DEFAULT_API_BASE,
  DEFAULT_GRADE,
  DEFAULT_GRADES,
  DEFAULT_SKILLS,
} from "./defaultSkills.js";
import {
  SUBJECTS,
  buildLearningContext,
  deleteLearningTopic,
  extractAndApplyAiMetadata,
  getPrioritizedTopics,
  inferSubjectFromText,
  loadLearningCache,
  markSessionPracticed,
} from "./learningCache.js";
import {
  addHardProblem,
  buildHardProblemsContext,
  deleteHardProblem,
  deleteMistake,
  deleteSession,
  formatSessionTitle,
  getGradeCurriculum,
  loadHardProblems,
  loadMistakes,
  loadSessions,
  saveGradeCurriculum,
  saveMistake,
  upsertSession,
} from "./storage.js";
import {
  deleteImagesFromDb,
  getImageFromDb,
  saveImageToDb,
} from "./imageStore.js";
import { escapeHtml, renderMathMarkdown } from "./render.js";

const STORAGE_KEYS = {
  apiBase: "mt_api_base",
  accessCode: "mt_access_code",
  grade: "mt_grade",
};

function createSessionId() {
  return `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

const state = {
  sessionId: createSessionId(),
  sessionSubject: "",
  sessionTitle: "",
  apiBase: (localStorage.getItem(STORAGE_KEYS.apiBase) || DEFAULT_API_BASE).replace(/\/+$/, ""),
  accessCode: localStorage.getItem(STORAGE_KEYS.accessCode) || DEFAULT_ACCESS_CODE,
  grades: [...DEFAULT_GRADES],
  grade: localStorage.getItem(STORAGE_KEYS.grade) || DEFAULT_GRADE,
  skills: [...DEFAULT_SKILLS],
  activeSkillId: DEFAULT_SKILLS[0].id,
  historyFilterSkillId: DEFAULT_SKILLS[0].id,
  moduleDrafts: {}, // { [skillId]: { sessionId, sessionSubject, sessionTitle, messages } }
  usePro: false,
  vaultTab: "mistakes", // 'mistakes' | 'weakness' | 'hard'
  vaultSubjectFilter: "全部",
  messages: [],
  pendingImage: null,
  isSending: false,
};

const els = {
  appTitle: document.getElementById("appTitle"),
  gradeSelect: document.getElementById("gradeSelect"),
  skillBar: document.getElementById("skillBar"),
  updateBanner: document.getElementById("updateBanner"),
  updateText: document.getElementById("updateText"),
  updateDownloadBtn: document.getElementById("updateDownloadBtn"),
  updateDismissBtn: document.getElementById("updateDismissBtn"),
  chatArea: document.getElementById("chatArea"),
  fileInput: document.getElementById("fileInput"),
  cameraBtn: document.getElementById("cameraBtn"),
  imagePreviewBar: document.getElementById("imagePreviewBar"),
  imagePreviewImg: document.getElementById("imagePreviewImg"),
  removeImgBtn: document.getElementById("removeImgBtn"),
  messageInput: document.getElementById("messageInput"),
  proToggleBtn: document.getElementById("proToggleBtn"),
  sendBtn: document.getElementById("sendBtn"),
  historyBtn: document.getElementById("historyBtn"),
  newChatBtn: document.getElementById("newChatBtn"),
  vaultBtn: document.getElementById("vaultBtn"),
  settingsBtn: document.getElementById("settingsBtn"),
  historyDrawer: document.getElementById("historyDrawer"),
  historyFilterBar: document.getElementById("historyFilterBar"),
  historyList: document.getElementById("historyList"),
  imageLightbox: document.getElementById("imageLightbox"),
  lightboxImg: document.getElementById("lightboxImg"),
  vaultModal: document.getElementById("vaultModal"),
  vaultBody: document.getElementById("vaultBody"),
  tabMistakesBtn: document.getElementById("tabMistakesBtn"),
  tabWeaknessBtn: document.getElementById("tabWeaknessBtn"),
  tabHardBtn: document.getElementById("tabHardBtn"),
  settingsModal: document.getElementById("settingsModal"),
  apiBaseInput: document.getElementById("apiBaseInput"),
  accessCodeInput: document.getElementById("accessCodeInput"),
  curriculumGradeLabel: document.getElementById("curriculumGradeLabel"),
  curriculumInput: document.getElementById("curriculumInput"),
  syncCurriculumBtn: document.getElementById("syncCurriculumBtn"),
  settingsStatus: document.getElementById("settingsStatus"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),
};

function getActiveSkill() {
  return state.skills.find((s) => s.id === state.activeSkillId) || state.skills[0];
}

function persistCurrentSession() {
  upsertSession({
    id: state.sessionId,
    subject: state.sessionSubject,
    title: state.sessionTitle,
    grade: state.grade,
    skillId: state.activeSkillId,
    messages: state.messages,
  });
}

function renderGradeSelect() {
  els.gradeSelect.innerHTML = "";
  state.grades.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g;
    opt.textContent = g;
    if (g === state.grade) opt.selected = true;
    els.gradeSelect.appendChild(opt);
  });
}

function switchSkillModule(targetSkillId) {
  if (!targetSkillId || targetSkillId === state.activeSkillId) return;
  state.moduleDrafts[state.activeSkillId] = {
    sessionId: state.sessionId,
    sessionSubject: state.sessionSubject,
    sessionTitle: state.sessionTitle,
    messages: state.messages,
  };
  state.activeSkillId = targetSkillId;
  const saved = state.moduleDrafts[targetSkillId];
  if (saved) {
    state.sessionId = saved.sessionId;
    state.sessionSubject = saved.sessionSubject || "";
    state.sessionTitle = saved.sessionTitle || "";
    state.messages = saved.messages;
  } else {
    state.sessionId = createSessionId();
    state.sessionSubject = "";
    state.sessionTitle = "";
    state.messages = [];
  }
  clearPendingImage();
  renderSkillBar();
  renderChat();
}

function renderSkillBar() {
  els.skillBar.innerHTML = "";
  state.skills.forEach((skill) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `skill-chip${skill.id === state.activeSkillId ? " active" : ""}`;
    btn.textContent = skill.shortName || skill.name;
    btn.title = skill.description;
    btn.addEventListener("click", () => {
      switchSkillModule(skill.id);
    });
    els.skillBar.appendChild(btn);
  });
  const active = getActiveSkill();
  if (active?.placeholder) {
    els.messageInput.placeholder = active.placeholder;
  }
}

function triggerPractice(topic, customPrompt, subject = "") {
  switchSkillModule("practice_review");
  if (topic) markSessionPracticed(topic, subject || state.sessionSubject || "综合");
  const promptText =
    customPrompt ||
    (topic
      ? `请针对「${topic}」出 1 道同类巩固题。`
      : "请根据薄弱点缓存，智能轮换出 1 道巩固题。");
  sendMessage(promptText);
}

// 串科一键转移：把最后这一轮跨学科对话剥离并无缝转移到一个全新的对应学科会话中
function moveLastTurnToNewSubjectSession(newSubject, suggestedTitle = "") {
  if (state.messages.length < 2) return;
  const lastModel = state.messages[state.messages.length - 1];
  const lastUser = state.messages[state.messages.length - 2];
  if (lastUser.role !== "user" || lastModel.role !== "model") return;

  // 从旧会话移除这轮跨科对话并保存旧会话
  const remaining = state.messages.slice(0, -2);
  if (remaining.length > 0) {
    upsertSession({
      id: state.sessionId,
      subject: state.sessionSubject,
      title: state.sessionTitle,
      grade: state.grade,
      skillId: state.activeSkillId,
      messages: remaining,
    });
  }

  // 创建新的目标学科会话
  const cleanModel = { ...lastModel, subjectMismatch: null };
  state.sessionId = createSessionId();
  state.sessionSubject = newSubject;
  state.sessionTitle = formatSessionTitle(newSubject, suggestedTitle || lastUser.text);
  state.messages = [{ ...lastUser }, cleanModel];
  state.moduleDrafts[state.activeSkillId] = {
    sessionId: state.sessionId,
    sessionSubject: state.sessionSubject,
    sessionTitle: state.sessionTitle,
    messages: state.messages,
  };
  persistCurrentSession();
  renderChat();
}

function renderChat() {
  els.chatArea.innerHTML = "";

  if (state.messages.length === 0) {
    const active = getActiveSkill();
    const card = document.createElement("div");
    card.className = "welcome-card";
    card.innerHTML = `
      <div class="welcome-title">${escapeHtml(active.name)} · ${escapeHtml(state.grade)}</div>
      <div class="welcome-desc">${escapeHtml(active.description)}</div>
      <div class="welcome-tip">支持拍照发题、查手写草稿、直接问课内知识点，所有对话会自动保存在左上角历史记录中。</div>
    `;
    els.chatArea.appendChild(card);

    const quickWrap = document.createElement("div");
    quickWrap.className = "quick-cards";

    // 卡片 1：非强制薄弱点 1 题热身
    const topWeak = getPrioritizedTopics(1)[0];
    if (topWeak) {
      const warmup = document.createElement("div");
      warmup.className = "quick-card accent";
      warmup.innerHTML = `
        <div class="quick-card-info">
          <div class="quick-card-title">薄弱点热身：${escapeHtml(topWeak.topic)}</div>
          <div class="quick-card-sub">上次易错：${escapeHtml(topWeak.issue)}</div>
        </div>
      `;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quick-card-btn";
      btn.textContent = "练 1 道";
      btn.addEventListener("click", () => triggerPractice(topWeak.topic, "", topWeak.subject));
      warmup.appendChild(btn);
      quickWrap.appendChild(warmup);
    }

    // 卡片 2：若有真实难题母题库，提供一键参照母题拔高入口
    const hardList = loadHardProblems();
    if (hardList.length > 0) {
      const hardCard = document.createElement("div");
      hardCard.className = "quick-card";
      hardCard.innerHTML = `
        <div class="quick-card-info">
          <div class="quick-card-title">难题母题拔高（已存 ${hardList.length} 题）</div>
          <div class="quick-card-sub">参照真实考试难题骨架出 1 道受控变式题</div>
        </div>
      `;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quick-card-btn";
      btn.textContent = "拔高 1 题";
      btn.addEventListener("click", () => {
        triggerPractice(
          "",
          "请从我的真实难题母题库中挑 1 道最适合当前年级的母题，严格参照其命题骨架做一次受控变式出 1 道拔高题，并先在内部验算确保答案干净。",
        );
      });
      hardCard.appendChild(btn);
      quickWrap.appendChild(hardCard);
    }

    if (quickWrap.children.length > 0) {
      els.chatArea.appendChild(quickWrap);
    }
    return;
  }

  state.messages.forEach((msg, index) => {
    const row = document.createElement("div");
    row.className = `msg-row ${msg.role}`;

    const bubble = document.createElement("div");
    bubble.className = "msg-bubble";

    if (msg.imageDataUrl) {
      const img = document.createElement("img");
      img.src = msg.imageDataUrl;
      img.className = "msg-img";
      img.alt = "题目图片";
      img.style.cursor = "zoom-in";
      img.addEventListener("click", () => {
        els.lightboxImg.src = msg.imageDataUrl;
        els.imageLightbox.classList.remove("hidden");
      });
      bubble.appendChild(img);
    } else if (msg.imageId) {
      const img = document.createElement("img");
      img.className = "msg-img hidden";
      img.alt = "题目图片";
      img.style.cursor = "zoom-in";
      const placeholder = document.createElement("div");
      placeholder.className = "img-tag";
      placeholder.textContent = "加载图片中...";
      bubble.appendChild(placeholder);
      bubble.appendChild(img);

      getImageFromDb(msg.imageId).then((url) => {
        if (url) {
          msg.imageDataUrl = url;
          img.src = url;
          img.classList.remove("hidden");
          placeholder.remove();
          img.addEventListener("click", () => {
            els.lightboxImg.src = url;
            els.imageLightbox.classList.remove("hidden");
          });
        } else {
          placeholder.textContent = "[图片已过期清理]";
        }
      });
    } else if (msg.hasImage) {
      const tag = document.createElement("div");
      tag.className = "img-tag";
      tag.textContent = "[已附题目图片]";
      bubble.appendChild(tag);
    }

    if (msg.text) {
      const content = document.createElement("div");
      if (msg.role === "model") {
        content.innerHTML = renderMathMarkdown(msg.text);
      } else {
        content.textContent = msg.text;
      }
      bubble.appendChild(content);
    }

    row.appendChild(bubble);

    if (msg.role === "model" && !msg.isTemp) {
      const meta = document.createElement("div");
      meta.className = "msg-meta";

      // 趁热打铁出 1 道同类小题
      const drillBtn = document.createElement("button");
      drillBtn.type = "button";
      drillBtn.className = "pill-btn primary";
      drillBtn.textContent = msg.detectedTopic
        ? `练 1 道「${msg.detectedTopic}」`
        : "趁热做 1 道同类题";
      drillBtn.addEventListener("click", () => {
        triggerPractice(
          msg.detectedTopic,
          msg.detectedTopic
            ? `针对刚才的「${msg.detectedTopic}」，出 1 道换数字的同类巩固题。`
            : "针对刚才讨论的这道题，出 1 道结构相同、数字简洁的同类巩固题。",
          msg.detectedSubject || state.sessionSubject,
        );
      });
      meta.appendChild(drillBtn);

      // 收藏到错题本
      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "pill-btn";
      saveBtn.textContent = "存错题本";
      saveBtn.addEventListener("click", () => {
        saveMistake(
          msg.text,
          msg.skillName || getActiveSkill().name,
          msg.detectedSubject || state.sessionSubject,
        );
        saveBtn.textContent = "已存错题";
        saveBtn.disabled = true;
      });
      meta.appendChild(saveBtn);

      // 一键存入真实难题母题库
      const hardBtn = document.createElement("button");
      hardBtn.type = "button";
      hardBtn.className = "pill-btn";
      hardBtn.textContent = "存难题库";
      hardBtn.addEventListener("click", () => {
        const prevUser = [...state.messages.slice(0, index)]
          .reverse()
          .find((m) => m.role === "user");
        const contentText = prevUser?.text
          ? `原题：${prevUser.text}\n要点：${msg.text.slice(0, 260)}`
          : msg.text.slice(0, 400);
        addHardProblem({
          subject: msg.detectedSubject || state.sessionSubject,
          topic: msg.detectedTopic || "综合拔高",
          content: contentText,
          grade: state.grade,
        });
        hardBtn.textContent = "已入难题库";
        hardBtn.disabled = true;
      });
      meta.appendChild(hardBtn);

      row.appendChild(meta);

      // 串科提醒条：当前对话已锁定某学科，但本轮检测到另一个学科
      if (msg.subjectMismatch && index === state.messages.length - 1) {
        const alertBar = document.createElement("div");
        alertBar.className = "subject-alert";
        alertBar.innerHTML = `<span>检测到切换至「${escapeHtml(msg.subjectMismatch.to)}」（当前为「${escapeHtml(msg.subjectMismatch.from)}」对话）</span>`;
        const moveBtn = document.createElement("button");
        moveBtn.type = "button";
        moveBtn.className = "pill-btn primary";
        moveBtn.textContent = `转到新「${msg.subjectMismatch.to}」对话`;
        moveBtn.addEventListener("click", () => {
          moveLastTurnToNewSubjectSession(
            msg.subjectMismatch.to,
            msg.subjectMismatch.title,
          );
        });
        alertBar.appendChild(moveBtn);
        row.appendChild(alertBar);
      }
    }

    els.chatArea.appendChild(row);

    if (index === state.messages.length - 1) {
      els.chatArea.scrollTop = els.chatArea.scrollHeight;
    }
  });
}

function compressImage(file, maxSide = 1280, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("解析图片失败"));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          const ratio = Math.min(maxSide / width, maxSide / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        const base64 = dataUrl.split(",")[1];
        resolve({ dataUrl, mimeType: "image/jpeg", base64 });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function clearPendingImage() {
  state.pendingImage = null;
  els.fileInput.value = "";
  els.imagePreviewBar.classList.add("hidden");
  els.imagePreviewImg.src = "";
}

function fetchWithTimeout(url, options = {}, timeoutMs = 45000) {
  if (typeof AbortController === "undefined") {
    return fetch(url, options);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() =>
    clearTimeout(timer),
  );
}

async function fetchRemoteConfig() {
  if (!state.apiBase) return false;
  try {
    const res = await fetchWithTimeout(`${state.apiBase}/api/config`, {}, 15000);
    if (!res.ok) return false;
    const data = await res.json();
    if (data.appTitle) {
      els.appTitle.textContent = data.appTitle;
    }
    if (Array.isArray(data.grades) && data.grades.length > 0) {
      state.grades = data.grades;
      if (!state.grades.includes(state.grade)) {
        state.grade = data.defaultGrade || state.grades[0];
      }
      renderGradeSelect();
    }
    if (Array.isArray(data.skills) && data.skills.length > 0) {
      state.skills = data.skills;
      if (!state.skills.some((s) => s.id === state.activeSkillId)) {
        state.activeSkillId = state.skills[0].id;
      }
      renderSkillBar();
      if (state.messages.length === 0) renderChat();
    }
    return true;
  } catch {
    return false;
  }
}

async function sendMessage(overrideText = "") {
  if (state.isSending) return;

  let text = overrideText ? overrideText.trim() : els.messageInput.value.trim();
  const img = state.pendingImage;

  if (!text && !img && state.activeSkillId === "practice_review") {
    text = "请根据我的薄弱点记录，智能轮换出 1 道基础巩固题。";
  }

  if (!text && !img) return;

  if (!state.apiBase) {
    openSettings("请先填写云端服务地址。");
    return;
  }

  const activeSkill = getActiveSkill();
  const imageId = img?.dataUrl ? await saveImageToDb(img.dataUrl) : "";
  const userMsg = {
    role: "user",
    text: text || "请帮我看看这道题",
    imageDataUrl: img?.dataUrl,
    imageId,
    mimeType: img?.mimeType,
    base64: img?.base64,
    hasImage: Boolean(img),
  };

  state.messages.push(userMsg);
  if (!overrideText) {
    els.messageInput.value = "";
    els.messageInput.style.height = "auto";
  }
  clearPendingImage();

  const loadingMsg = {
    role: "model",
    text: "正在分析...",
    isTemp: true,
  };
  state.messages.push(loadingMsg);
  state.isSending = true;
  els.sendBtn.disabled = true;
  renderChat();

  try {
    const payloadMessages = state.messages
      .filter((m) => !m.isTemp)
      .map((m) => {
        const parts = [];
        if (m.base64 && m.mimeType) {
          parts.push({
            inlineData: {
              mimeType: m.mimeType,
              data: m.base64,
            },
          });
        }
        if (m.text) {
          parts.push({ text: m.text });
        }
        return { role: m.role, parts };
      });

    const headers = { "Content-Type": "application/json" };
    if (state.accessCode) {
      headers["x-access-code"] = state.accessCode;
    }

    const activeSubject =
      state.sessionSubject || inferSubjectFromText(userMsg.text);

    const res = await fetchWithTimeout(
      `${state.apiBase}/api/chat`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          skillId: state.activeSkillId,
          grade: state.grade,
          usePro: state.usePro,
          customCurriculum: getGradeCurriculum(state.grade),
          learningContext: buildLearningContext(activeSubject),
          hardProblemsContext: buildHardProblemsContext(state.grade, activeSubject),
          messages: payloadMessages,
        }),
      },
      45000,
    );

    const data = await res.json().catch(() => ({}));
    state.messages.pop();

    if (!res.ok || data.error) {
      state.messages.push({
        role: "model",
        text: data.error || "连接异常，请稍后重试。",
        isTemp: true,
      });
    } else {
      const { cleanText, sessionMeta, updatedTopics } =
        extractAndApplyAiMetadata(data.reply, activeSubject);

      const detectedSubject =
        sessionMeta?.subject || updatedTopics[0]?.subject || activeSubject;

      let subjectMismatch = null;
      if (
        state.sessionSubject &&
        state.sessionSubject !== "综合" &&
        detectedSubject &&
        detectedSubject !== "综合" &&
        detectedSubject !== state.sessionSubject
      ) {
        subjectMismatch = {
          from: state.sessionSubject,
          to: detectedSubject,
          title: sessionMeta?.title || userMsg.text,
        };
      } else if (!state.sessionSubject || state.sessionSubject === "综合") {
        state.sessionSubject = detectedSubject || "综合";
      }

      if (!state.sessionTitle && sessionMeta?.title) {
        state.sessionTitle = formatSessionTitle(
          state.sessionSubject,
          sessionMeta.title,
        );
      }

      state.messages.push({
        role: "model",
        text: cleanText,
        skillName: activeSkill.name,
        detectedTopic: updatedTopics[0]?.topic || "",
        detectedSubject,
        subjectMismatch,
      });
      persistCurrentSession();
    }
  } catch {
    state.messages.pop();
    state.messages.push({
      role: "model",
      text: "网络好像断开了，请检查手机网络后重试。",
      isTemp: true,
    });
  } finally {
    state.isSending = false;
    els.sendBtn.disabled = false;
    renderChat();
  }
}

/* ==================== 历史对话抽屉 ==================== */

function renderHistoryDrawer() {
  const allSessions = loadSessions();

  // 渲染 4 个模块归档标签
  els.historyFilterBar.innerHTML = "";
  state.skills.forEach((sk) => {
    const count = allSessions.filter((s) => (s.skillId || "tutor") === sk.id).length;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `drawer-tab${state.historyFilterSkillId === sk.id ? " active" : ""}`;
    btn.textContent = `${sk.shortName || sk.name} (${count})`;
    btn.addEventListener("click", () => {
      state.historyFilterSkillId = sk.id;
      renderHistoryDrawer();
    });
    els.historyFilterBar.appendChild(btn);
  });

  const sessions = allSessions.filter(
    (s) => (s.skillId || "tutor") === state.historyFilterSkillId,
  );
  els.historyList.innerHTML = "";

  if (sessions.length === 0) {
    els.historyList.innerHTML =
      '<p class="hint-text">当前模块暂无历史对话归档。</p>';
    return;
  }

  sessions.forEach((s) => {
    const item = document.createElement("div");
    item.className = `history-item${s.id === state.sessionId ? " active" : ""}`;

    const title = document.createElement("div");
    title.className = "history-item-title";
    title.textContent = s.title;

    const meta = document.createElement("div");
    meta.className = "history-item-meta";
    const timeStr = new Date(s.updatedAt).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    meta.innerHTML = `<span>${timeStr} · ${s.grade || ""} · ${s.messages.length}条</span>`;

    const delBtn = document.createElement("button");
    delBtn.className = "del-btn";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const imgIds = (s.messages || []).map((m) => m.imageId).filter(Boolean);
      if (imgIds.length > 0) deleteImagesFromDb(imgIds);
      deleteSession(s.id);
      if (s.id === state.sessionId) {
        startNewChat();
      }
      renderHistoryDrawer();
    });
    meta.appendChild(delBtn);

    item.appendChild(title);
    item.appendChild(meta);
    item.addEventListener("click", () => {
      const targetSkill =
        s.skillId && state.skills.some((sk) => sk.id === s.skillId)
          ? s.skillId
          : state.skills[0].id;
      state.moduleDrafts[state.activeSkillId] = {
        sessionId: state.sessionId,
        sessionSubject: state.sessionSubject,
        sessionTitle: state.sessionTitle,
        messages: state.messages,
      };
      state.activeSkillId = targetSkill;
      state.sessionId = s.id;
      state.sessionSubject = s.subject || "";
      state.sessionTitle = s.title || "";
      state.messages = s.messages.map((m) => ({ ...m }));
      state.moduleDrafts[targetSkill] = {
        sessionId: state.sessionId,
        sessionSubject: state.sessionSubject,
        sessionTitle: state.sessionTitle,
        messages: state.messages,
      };
      if (s.grade && state.grades.includes(s.grade)) {
        state.grade = s.grade;
        renderGradeSelect();
      }
      renderSkillBar();
      els.historyDrawer.classList.add("hidden");
      renderChat();
    });

    els.historyList.appendChild(item);
  });
}

function startNewChat() {
  state.sessionId = createSessionId();
  state.sessionSubject = "";
  state.sessionTitle = "";
  state.messages = [];
  state.moduleDrafts[state.activeSkillId] = {
    sessionId: state.sessionId,
    sessionSubject: "",
    sessionTitle: "",
    messages: state.messages,
  };
  clearPendingImage();
  renderChat();
}

/* ==================== 知识库弹窗：错题本 / 薄弱点 / 难题库 ==================== */

function renderVaultModal() {
  els.tabMistakesBtn.classList.toggle("active", state.vaultTab === "mistakes");
  els.tabWeaknessBtn.classList.toggle("active", state.vaultTab === "weakness");
  els.tabHardBtn.classList.toggle("active", state.vaultTab === "hard");
  els.vaultBody.innerHTML = "";

  // 顶部学科筛选条（分学科查看）
  const filterBar = document.createElement("div");
  filterBar.className = "subject-filter-bar";
  ["全部", "数学", "语文", "英语", "物理", "化学", "综合"].forEach((subj) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `drawer-tab${state.vaultSubjectFilter === subj ? " active" : ""}`;
    btn.textContent = subj;
    btn.addEventListener("click", () => {
      state.vaultSubjectFilter = subj;
      renderVaultModal();
    });
    filterBar.appendChild(btn);
  });
  els.vaultBody.appendChild(filterBar);

  // Tab 1: 薄弱点掌握度
  if (state.vaultTab === "weakness") {
    const cache = loadLearningCache(state.vaultSubjectFilter).sort(
      (a, b) => b.weight - a.weight,
    );
    if (cache.length === 0) {
      const p = document.createElement("p");
      p.className = "hint-text";
      p.textContent = "该学科暂无薄弱点记录。平时查草稿、解题或复习练题时会自动按学科静默更新。";
      els.vaultBody.appendChild(p);
      return;
    }

    cache.forEach((item) => {
      const card = document.createElement("div");
      card.className = "vault-item";
      const isMastered = item.weight <= 0.4;
      card.innerHTML = `
        <div class="vault-item-head">
          <strong style="color:var(--text);font-size:14px;">[${escapeHtml(item.subject || "综合")}] ${escapeHtml(item.topic)}</strong>
          <span class="badge ${isMastered ? "badge-ok" : "badge-weak"}">
            ${isMastered ? "已掌握 · 低频复习" : `待巩固 · 权重 ${Number(item.weight)}/5`}
          </span>
        </div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:8px;">易错/卡壳点：${escapeHtml(item.issue)}</div>
      `;

      const row = document.createElement("div");
      row.style.display = "flex";
      row.style.justifyContent = "space-between";

      const drillBtn = document.createElement("button");
      drillBtn.className = "pill-btn primary";
      drillBtn.textContent = "练 1 道";
      drillBtn.addEventListener("click", () => {
        els.vaultModal.classList.add("hidden");
        triggerPractice(item.topic, "", item.subject);
      });

      const delBtn = document.createElement("button");
      delBtn.className = "del-btn";
      delBtn.textContent = "移除";
      delBtn.addEventListener("click", () => {
        deleteLearningTopic(item.topic, item.subject);
        renderVaultModal();
      });

      row.appendChild(drillBtn);
      row.appendChild(delBtn);
      card.appendChild(row);
      els.vaultBody.appendChild(card);
    });
    return;
  }

  // Tab 2: 真实难题母题库
  if (state.vaultTab === "hard") {
    const addBox = document.createElement("div");
    addBox.className = "vault-add-box";
    const subjectOpts = SUBJECTS.map(
      (s) =>
        `<option value="${s}"${(state.vaultSubjectFilter !== "全部" ? state.vaultSubjectFilter : "数学") === s ? " selected" : ""}>${s}</option>`,
    ).join("");
    addBox.innerHTML = `
      <div style="font-size:13px;font-weight:600;color:var(--primary);margin-bottom:6px;">录入真实考试/教辅难题（按学科独立归档）</div>
      <div style="display:flex;gap:8px;margin-bottom:8px;">
        <select id="hardSubjectSelect" class="text-input" style="width:92px;background:#fff;padding:8px;">${subjectOpts}</select>
        <input type="text" id="hardTopicInput" class="text-input" placeholder="知识点标签（如：分数工程综合）" style="flex:1;background:#fff;" />
      </div>
      <textarea id="hardContentInput" class="text-input" rows="3" placeholder="粘贴或输入一道真实难题原题..." style="margin-bottom:8px;background:#fff;"></textarea>
      <button class="primary-btn" id="addHardSubmitBtn" type="button">加入难题库</button>
    `;
    els.vaultBody.appendChild(addBox);

    addBox.querySelector("#addHardSubmitBtn").addEventListener("click", () => {
      const subject = addBox.querySelector("#hardSubjectSelect").value;
      const topic = addBox.querySelector("#hardTopicInput").value.trim();
      const content = addBox.querySelector("#hardContentInput").value.trim();
      if (!content) return;
      addHardProblem({
        subject,
        topic: topic || "综合拔高",
        content,
        grade: state.grade,
      });
      renderVaultModal();
      if (state.messages.length === 0) renderChat();
    });

    const hardList = loadHardProblems(state.vaultSubjectFilter);
    if (hardList.length === 0) {
      const empty = document.createElement("p");
      empty.className = "hint-text";
      empty.textContent =
        "该学科难题库为空。你可以在上方手动录入真实难题，或在聊天中点「存难题库」收录。";
      els.vaultBody.appendChild(empty);
      return;
    }

    hardList.forEach((item) => {
      const card = document.createElement("div");
      card.className = "vault-item";
      card.innerHTML = `
        <div class="vault-item-head">
          <strong style="color:var(--text);font-size:13.5px;">[${escapeHtml(item.subject || "综合")}] ${escapeHtml(item.topic)}</strong>
          <span>${escapeHtml(item.grade || "")}</span>
        </div>
        <div style="font-size:13.5px;color:var(--text-secondary);white-space:pre-wrap;margin-bottom:8px;">${escapeHtml(item.content)}</div>
      `;

      const row = document.createElement("div");
      row.style.display = "flex";
      row.style.justifyContent = "space-between";

      const refBtn = document.createElement("button");
      refBtn.className = "pill-btn primary";
      refBtn.textContent = "参照此题出变式";
      refBtn.addEventListener("click", () => {
        els.vaultModal.classList.add("hidden");
        triggerPractice(
          item.topic,
          `请严格参照下面这道真实母题的命题骨架，做一次受控微变形出 1 道拔高变式题（先在内部验算确保答案干净简洁）：\n${item.content}`,
          item.subject,
        );
      });

      const delBtn = document.createElement("button");
      delBtn.className = "del-btn";
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", () => {
        deleteHardProblem(item.id, item.subject);
        renderVaultModal();
        if (state.messages.length === 0) renderChat();
      });

      row.appendChild(refBtn);
      row.appendChild(delBtn);
      card.appendChild(row);
      els.vaultBody.appendChild(card);
    });
    return;
  }

  // Tab 3: 错题收藏本
  const list = loadMistakes(state.vaultSubjectFilter);
  if (list.length === 0) {
    const p = document.createElement("p");
    p.className = "hint-text";
    p.textContent = "该学科还没有收藏错题。平时点回复下方的「存错题本」即可收录。";
    els.vaultBody.appendChild(p);
    return;
  }

  list.forEach((item) => {
    const card = document.createElement("div");
    card.className = "vault-item";

    const head = document.createElement("div");
    head.className = "vault-item-head";
    head.innerHTML = `<span>[${item.subject || "综合"}] ${item.time} · ${item.skillName || "学习"}</span>`;

    const delBtn = document.createElement("button");
    delBtn.className = "del-btn";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", () => {
      deleteMistake(item.id);
      renderVaultModal();
    });
    head.appendChild(delBtn);

    const body = document.createElement("div");
    body.className = "msg-bubble";
    body.style.padding = "0";
    body.style.border = "none";
    body.style.background = "transparent";
    body.style.boxShadow = "none";
    body.innerHTML = renderMathMarkdown(item.content);

    card.appendChild(head);
    card.appendChild(body);
    els.vaultBody.appendChild(card);
  });
}

function openSettings(statusText = "") {
  els.apiBaseInput.value = state.apiBase;
  els.accessCodeInput.value = state.accessCode;
  els.curriculumGradeLabel.textContent = state.grade;
  els.curriculumInput.value = getGradeCurriculum(state.grade);
  els.settingsStatus.textContent = statusText;
  els.settingsModal.classList.remove("hidden");
}

/* ==================== 事件绑定 ==================== */

els.gradeSelect.addEventListener("change", (e) => {
  state.grade = e.target.value;
  localStorage.setItem(STORAGE_KEYS.grade, state.grade);
  if (state.messages.length === 0) renderChat();
});

els.cameraBtn.addEventListener("click", async () => {
  if (Capacitor.isNativePlatform()) {
    try {
      const photo = await Camera.getPhoto({
        quality: 82,
        width: 1280,
        allowEditing: false,
        resultType: CameraResultType.DataUrl,
        source: CameraSource.Prompt,
        promptLabelHeader: "添加题目图片",
        promptLabelPicture: "直接拍照",
        promptLabelPhoto: "从相册选择",
        promptLabelCancel: "取消",
      });
      if (photo?.dataUrl) {
        const parts = photo.dataUrl.split(",");
        const mimeMatch = parts[0].match(/data:(.*?);base64/);
        state.pendingImage = {
          dataUrl: photo.dataUrl,
          mimeType: mimeMatch ? mimeMatch[1] : "image/jpeg",
          base64: parts[1],
        };
        els.imagePreviewImg.src = photo.dataUrl;
        els.imagePreviewBar.classList.remove("hidden");
      }
    } catch (err) {
      // 用户主动取消拍照时不弹错误提示
      const msg = String(err?.message || err || "");
      if (!msg.toLowerCase().includes("cancel")) {
        els.fileInput.click();
      }
    }
    return;
  }
  els.fileInput.click();
});

els.fileInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    alert("请选择图片文件（JPG / PNG / WebP）");
    clearPendingImage();
    return;
  }
  if (file.size > 15 * 1024 * 1024) {
    alert("图片太大（超过 15MB），请重新拍摄或裁剪后再试");
    clearPendingImage();
    return;
  }
  try {
    const compressed = await compressImage(file);
    state.pendingImage = compressed;
    els.imagePreviewImg.src = compressed.dataUrl;
    els.imagePreviewBar.classList.remove("hidden");
  } catch {
    alert("图片处理失败，请重试");
  }
});

els.removeImgBtn.addEventListener("click", clearPendingImage);

els.proToggleBtn.addEventListener("click", () => {
  state.usePro = !state.usePro;
  els.proToggleBtn.classList.toggle("active", state.usePro);
});

els.sendBtn.addEventListener("click", () => sendMessage());

els.messageInput.addEventListener("input", () => {
  els.messageInput.style.height = "auto";
  els.messageInput.style.height = `${Math.min(els.messageInput.scrollHeight, 112)}px`;
});

els.messageInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

els.historyBtn.addEventListener("click", () => {
  state.historyFilterSkillId = state.activeSkillId;
  renderHistoryDrawer();
  els.historyDrawer.classList.remove("hidden");
});

els.imageLightbox.addEventListener("click", () => {
  els.imageLightbox.classList.add("hidden");
  els.lightboxImg.src = "";
});

els.historyDrawer.addEventListener("click", (e) => {
  if (e.target === els.historyDrawer) {
    els.historyDrawer.classList.add("hidden");
  }
});

els.newChatBtn.addEventListener("click", startNewChat);

els.vaultBtn.addEventListener("click", () => {
  renderVaultModal();
  els.vaultModal.classList.remove("hidden");
});

els.tabMistakesBtn.addEventListener("click", () => {
  state.vaultTab = "mistakes";
  renderVaultModal();
});

els.tabWeaknessBtn.addEventListener("click", () => {
  state.vaultTab = "weakness";
  renderVaultModal();
});

els.tabHardBtn.addEventListener("click", () => {
  state.vaultTab = "hard";
  renderVaultModal();
});

els.settingsBtn.addEventListener("click", () => openSettings());

document.querySelectorAll("[data-close]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.getElementById(btn.dataset.close)?.classList.add("hidden");
  });
});

els.syncCurriculumBtn.addEventListener("click", async () => {
  const base = (els.apiBaseInput.value.trim() || state.apiBase).replace(/\/+$/, "");
  if (!base) {
    els.settingsStatus.textContent = "请先填写云端服务地址。";
    return;
  }
  els.settingsStatus.textContent = `正在从云端拉取「${state.grade}」课标大纲...`;
  try {
    const res = await fetch(
      `${base}/api/curriculum?grade=${encodeURIComponent(state.grade)}`,
    );
    if (!res.ok) throw new Error("fetch failed");
    const data = await res.json();
    if (data.outline) {
      els.curriculumInput.value = data.outline;
      saveGradeCurriculum(state.grade, data.outline);
      els.settingsStatus.textContent = `已同步「${state.grade}」云端课标大纲。`;
    } else {
      els.settingsStatus.textContent = `云端暂未配置「${state.grade}」专属大纲，可直接在此粘贴官方教材目录。`;
    }
  } catch {
    els.settingsStatus.textContent = "拉取云端课标失败，请检查网络连接。";
  }
});

els.saveSettingsBtn.addEventListener("click", async () => {
  const url = els.apiBaseInput.value.trim().replace(/\/+$/, "");
  const code = els.accessCodeInput.value.trim();

  if (!url) {
    els.settingsStatus.textContent = "请填写云端服务地址。";
    return;
  }

  state.apiBase = url;
  state.accessCode = code;
  localStorage.setItem(STORAGE_KEYS.apiBase, url);
  localStorage.setItem(STORAGE_KEYS.accessCode, code);
  saveGradeCurriculum(state.grade, els.curriculumInput.value);

  els.settingsStatus.textContent = "正在测试连接并同步最新学习规则...";
  const ok = await fetchRemoteConfig();
  if (ok) {
    els.settingsStatus.textContent = "连接成功！已同步最新配置。";
    setTimeout(() => els.settingsModal.classList.add("hidden"), 700);
  } else {
    els.settingsStatus.textContent = "暂时连不上该地址，请检查网址或网络。";
  }
});

function isNewerVersion(remote, local) {
  const r = String(remote || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
  const l = String(local || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((r[i] || 0) > (l[i] || 0)) return true;
    if ((r[i] || 0) < (l[i] || 0)) return false;
  }
  return false;
}

async function checkAppUpdate() {
  if (!state.apiBase) return;
  try {
    const res = await fetch(`${state.apiBase}/api/version`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.version && isNewerVersion(data.version, APP_VERSION)) {
      els.updateText.textContent = `发现新版本 v${data.version}`;
      els.updateDownloadBtn.onclick = async () => {
        const url = data.studentApkUrl || `${state.apiBase}/download/student.apk`;
        if (Capacitor.isNativePlatform()) {
          try {
            await Browser.open({ url });
            return;
          } catch {
            // fallback
          }
        }
        window.open(url, "_blank");
      };
      els.updateDismissBtn.onclick = () => {
        els.updateBanner.classList.add("hidden");
      };
      els.updateBanner.classList.remove("hidden");
    }
  } catch {
    // 静默忽略检测失败
  }
}

// 初始化
renderGradeSelect();
renderSkillBar();
renderChat();
fetchRemoteConfig();
checkAppUpdate();
