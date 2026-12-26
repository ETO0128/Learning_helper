import "katex/dist/katex.min.css";
import "./style.css";
import {
  DEFAULT_ACCESS_CODE,
  DEFAULT_API_BASE,
  DEFAULT_GRADE,
  DEFAULT_GRADES,
  DEFAULT_SKILLS,
} from "./defaultSkills.js";
import {
  buildLearningContext,
  deleteLearningTopic,
  extractAndApplyLearnLogs,
  getPrioritizedTopics,
  loadLearningCache,
  markSessionPracticed,
} from "./learningCache.js";
import { renderMathMarkdown } from "./render.js";

const STORAGE_KEYS = {
  apiBase: "mt_api_base",
  accessCode: "mt_access_code",
  grade: "mt_grade",
  mistakes: "mt_mistakes_v1",
  curricula: "mt_curricula_v1",
};

const state = {
  apiBase: (localStorage.getItem(STORAGE_KEYS.apiBase) || DEFAULT_API_BASE).replace(/\/+$/, ""),
  accessCode: localStorage.getItem(STORAGE_KEYS.accessCode) || DEFAULT_ACCESS_CODE,
  grades: [...DEFAULT_GRADES],
  grade: localStorage.getItem(STORAGE_KEYS.grade) || DEFAULT_GRADE,
  skills: [...DEFAULT_SKILLS],
  activeSkillId: DEFAULT_SKILLS[0].id,
  usePro: false,
  modalTab: "mistakes", // 'mistakes' | 'weakness'
  messages: [], // { role, text, imageDataUrl?, mimeType?, base64?, skillName?, detectedTopic? }
  pendingImage: null,
  isSending: false,
};

const els = {
  appTitle: document.getElementById("appTitle"),
  gradeSelect: document.getElementById("gradeSelect"),
  skillBar: document.getElementById("skillBar"),
  chatArea: document.getElementById("chatArea"),
  fileInput: document.getElementById("fileInput"),
  cameraBtn: document.getElementById("cameraBtn"),
  imagePreviewBar: document.getElementById("imagePreviewBar"),
  imagePreviewImg: document.getElementById("imagePreviewImg"),
  removeImgBtn: document.getElementById("removeImgBtn"),
  messageInput: document.getElementById("messageInput"),
  proToggleBtn: document.getElementById("proToggleBtn"),
  sendBtn: document.getElementById("sendBtn"),
  newChatBtn: document.getElementById("newChatBtn"),
  mistakesBtn: document.getElementById("mistakesBtn"),
  settingsBtn: document.getElementById("settingsBtn"),
  mistakesModal: document.getElementById("mistakesModal"),
  mistakesList: document.getElementById("mistakesList"),
  tabMistakesBtn: document.getElementById("tabMistakesBtn"),
  tabWeaknessBtn: document.getElementById("tabWeaknessBtn"),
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
  return (
    state.skills.find((s) => s.id === state.activeSkillId) || state.skills[0]
  );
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

function renderSkillBar() {
  els.skillBar.innerHTML = "";
  state.skills.forEach((skill) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `skill-chip${skill.id === state.activeSkillId ? " active" : ""}`;
    btn.textContent = skill.shortName || skill.name;
    btn.title = skill.description;
    btn.addEventListener("click", () => {
      state.activeSkillId = skill.id;
      renderSkillBar();
      els.messageInput.placeholder = skill.placeholder || "输入你的问题...";
      if (state.messages.length === 0) renderChat();
    });
    els.skillBar.appendChild(btn);
  });
  const active = getActiveSkill();
  if (active?.placeholder) {
    els.messageInput.placeholder = active.placeholder;
  }
}

function triggerPracticeForTopic(topic, customPrompt) {
  state.activeSkillId = "practice_review";
  renderSkillBar();
  if (topic) markSessionPracticed(topic);
  const promptText =
    customPrompt ||
    (topic
      ? `请针对「${topic}」给我出 1 道简单的同类巩固题，我想试着自己做做看。`
      : "请根据我之前的薄弱点，智能轮换出 1 道基础巩固题给我做。");
  sendMessage(promptText);
}

function renderChat() {
  els.chatArea.innerHTML = "";

  if (state.messages.length === 0) {
    const active = getActiveSkill();
    const box = document.createElement("div");
    box.className = "welcome-box";
    box.innerHTML = `
      <strong>当前模式：${active.name}（${state.grade}）</strong>
      <div>${active.description}</div>
      <div style="margin-top:8px;">点左下角 📷 拍题目或手写草稿，或者直接打字提问都可以。</div>
    `;
    els.chatArea.appendChild(box);

    // 非强制“1 题小热身”卡片：有薄弱点缓存时自动展示
    const topWeak = getPrioritizedTopics(1)[0];
    if (topWeak) {
      const warmup = document.createElement("div");
      warmup.className = "warmup-card";
      warmup.innerHTML = `
        <div class="warmup-card-title">1 分钟小热身：${topWeak.topic}</div>
        <div class="warmup-card-sub">上次易错点：${topWeak.issue}（做对后会自动减少这类题的复习频率）</div>
      `;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "warmup-btn";
      btn.textContent = "来 1 道热身题";
      btn.addEventListener("click", () => {
        triggerPracticeForTopic(topWeak.topic);
      });
      warmup.appendChild(btn);
      els.chatArea.appendChild(warmup);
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
      bubble.appendChild(img);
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

      // 趁热打铁：一键出 1 道同类小题
      const drillBtn = document.createElement("button");
      drillBtn.type = "button";
      drillBtn.className = "action-pill-btn";
      drillBtn.textContent = msg.detectedTopic
        ? `来 1 道「${msg.detectedTopic}」小题`
        : "趁热做 1 道同类小题";
      drillBtn.addEventListener("click", () => {
        triggerPracticeForTopic(
          msg.detectedTopic,
          msg.detectedTopic
            ? `刚才讲了「${msg.detectedTopic}」，请趁热给我出 1 道换了数字的简单同类题巩固一下。`
            : "请针对刚才讨论的这道题，趁热给我出 1 道结构一样、数字更简单的同类题练练手。",
        );
      });
      meta.appendChild(drillBtn);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "action-pill-btn";
      saveBtn.textContent = "收藏到错题本";
      saveBtn.addEventListener("click", () => {
        saveMistake(msg.text, msg.skillName || getActiveSkill().name);
        saveBtn.textContent = "已收藏";
        saveBtn.disabled = true;
      });
      meta.appendChild(saveBtn);
      row.appendChild(meta);
    }

    els.chatArea.appendChild(row);

    if (index === state.messages.length - 1) {
      els.chatArea.scrollTop = els.chatArea.scrollHeight;
    }
  });
}

// 压缩图片，防止手机原图太大导致上传慢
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

async function fetchRemoteConfig() {
  if (!state.apiBase) return false;
  try {
    const res = await fetch(`${state.apiBase}/api/config`);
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

  // 在「复习练题」模式下，输入框为空直接点发送也能智能出 1 道题
  if (!text && !img && state.activeSkillId === "practice_review") {
    text = "请根据我的薄弱点记录，智能轮换出 1 道基础巩固题给我做。";
  }

  if (!text && !img) return;

  if (!state.apiBase) {
    openSettings("请先填一下云端服务地址，填好一次以后就不用再填了。");
    return;
  }

  const activeSkill = getActiveSkill();
  const userMsg = {
    role: "user",
    text: text || "请帮我看看这道题",
    imageDataUrl: img?.dataUrl,
    mimeType: img?.mimeType,
    base64: img?.base64,
  };

  state.messages.push(userMsg);
  if (!overrideText) {
    els.messageInput.value = "";
    els.messageInput.style.height = "auto";
  }
  clearPendingImage();

  const loadingMsg = {
    role: "model",
    text: "小助手正在认真思考...",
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

    const res = await fetch(`${state.apiBase}/api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        skillId: state.activeSkillId,
        grade: state.grade,
        usePro: state.usePro,
        customCurriculum: getGradeCurriculum(state.grade),
        learningContext: buildLearningContext(),
        messages: payloadMessages,
      }),
    });

    const data = await res.json().catch(() => ({}));
    state.messages.pop();

    if (!res.ok || data.error) {
      state.messages.push({
        role: "model",
        text: data.error || "连接有点问题，请稍后再试一次。",
        isTemp: true,
      });
    } else {
      const { cleanText, updatedTopics } = extractAndApplyLearnLogs(data.reply);
      state.messages.push({
        role: "model",
        text: cleanText,
        skillName: activeSkill.name,
        detectedTopic: updatedTopics[0]?.topic || "",
      });
    }
  } catch {
    state.messages.pop();
    state.messages.push({
      role: "model",
      text: "网络好像断开了，检查一下手机网络再试一次吧。",
      isTemp: true,
    });
  } finally {
    state.isSending = false;
    els.sendBtn.disabled = false;
    renderChat();
  }
}

// 本地错题本
function loadMistakes() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.mistakes) || "[]");
  } catch {
    return [];
  }
}

function saveMistake(content, skillName) {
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
  localStorage.setItem(STORAGE_KEYS.mistakes, JSON.stringify(list.slice(0, 100)));
}

function renderMistakesModal() {
  els.tabMistakesBtn.classList.toggle("active", state.modalTab === "mistakes");
  els.tabWeaknessBtn.classList.toggle("active", state.modalTab === "weakness");
  els.mistakesList.innerHTML = "";

  if (state.modalTab === "weakness") {
    const cache = loadLearningCache().sort((a, b) => b.weight - a.weight);
    if (cache.length === 0) {
      els.mistakesList.innerHTML =
        '<p class="hint-text">还没有薄弱点记录。平时查草稿、一步步解题或复习练题时，小助手会自动静默记录你的薄弱点和掌握度。</p>';
      return;
    }

    cache.forEach((item) => {
      const card = document.createElement("div");
      card.className = "mistake-item";

      const isMastered = item.weight <= 0.4;
      const head = document.createElement("div");
      head.className = "mistake-item-head";
      head.innerHTML = `
        <strong>${item.topic}</strong>
        <span class="badge ${isMastered ? "badge-ok" : "badge-weak"}">
          ${isMastered ? "已掌握 · 低频复习" : `待巩固 · 权重 ${item.weight}/5`}
        </span>
      `;

      const desc = document.createElement("div");
      desc.style.fontSize = "13px";
      desc.style.color = "var(--muted)";
      desc.style.marginBottom = "8px";
      desc.textContent = `易错/卡壳点：${item.issue}`;

      const actions = document.createElement("div");
      actions.style.display = "flex";
      actions.style.justifyContent = "space-between";
      actions.style.alignItems = "center";

      const drillBtn = document.createElement("button");
      drillBtn.className = "action-pill-btn";
      drillBtn.textContent = "现在练 1 道";
      drillBtn.addEventListener("click", () => {
        els.mistakesModal.classList.add("hidden");
        triggerPracticeForTopic(item.topic);
      });

      const delBtn = document.createElement("button");
      delBtn.className = "del-mistake-btn";
      delBtn.textContent = "移除";
      delBtn.addEventListener("click", () => {
        deleteLearningTopic(item.topic);
        renderMistakesModal();
      });

      actions.appendChild(drillBtn);
      actions.appendChild(delBtn);

      card.appendChild(head);
      card.appendChild(desc);
      card.appendChild(actions);
      els.mistakesList.appendChild(card);
    });
    return;
  }

  const list = loadMistakes();
  if (list.length === 0) {
    els.mistakesList.innerHTML =
      '<p class="hint-text">还没有收藏错题。平时点小助手回复下方的“收藏到错题本”就能存进来。</p>';
    return;
  }

  list.forEach((item) => {
    const card = document.createElement("div");
    card.className = "mistake-item";

    const head = document.createElement("div");
    head.className = "mistake-item-head";
    head.innerHTML = `<span>${item.time} · ${item.skillName || "学习"}</span>`;

    const delBtn = document.createElement("button");
    delBtn.className = "del-mistake-btn";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", () => {
      const next = loadMistakes().filter((x) => x.id !== item.id);
      localStorage.setItem(STORAGE_KEYS.mistakes, JSON.stringify(next));
      renderMistakesModal();
    });
    head.appendChild(delBtn);

    const body = document.createElement("div");
    body.className = "msg-bubble";
    body.style.padding = "0";
    body.style.border = "none";
    body.style.background = "transparent";
    body.innerHTML = renderMathMarkdown(item.content);

    card.appendChild(head);
    card.appendChild(body);
    els.mistakesList.appendChild(card);
  });
}

function loadAllCurricula() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.curricula) || "{}");
  } catch {
    return {};
  }
}

function getGradeCurriculum(grade) {
  return loadAllCurricula()[grade] || "";
}

function saveGradeCurriculum(grade, text) {
  const all = loadAllCurricula();
  const trimmed = text.trim();
  if (trimmed) {
    all[grade] = trimmed;
  } else {
    delete all[grade];
  }
  localStorage.setItem(STORAGE_KEYS.curricula, JSON.stringify(all));
}

function openSettings(statusText = "") {
  els.apiBaseInput.value = state.apiBase;
  els.accessCodeInput.value = state.accessCode;
  els.curriculumGradeLabel.textContent = state.grade;
  els.curriculumInput.value = getGradeCurriculum(state.grade);
  els.settingsStatus.textContent = statusText;
  els.settingsModal.classList.remove("hidden");
}

// 事件绑定
els.gradeSelect.addEventListener("change", (e) => {
  state.grade = e.target.value;
  localStorage.setItem(STORAGE_KEYS.grade, state.grade);
  if (state.messages.length === 0) renderChat();
});

els.cameraBtn.addEventListener("click", () => els.fileInput.click());

els.fileInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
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
  els.messageInput.style.height = `${Math.min(els.messageInput.scrollHeight, 110)}px`;
});

els.messageInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

els.newChatBtn.addEventListener("click", () => {
  state.messages = [];
  clearPendingImage();
  renderChat();
});

els.mistakesBtn.addEventListener("click", () => {
  renderMistakesModal();
  els.mistakesModal.classList.remove("hidden");
});

els.tabMistakesBtn.addEventListener("click", () => {
  state.modalTab = "mistakes";
  renderMistakesModal();
});

els.tabWeaknessBtn.addEventListener("click", () => {
  state.modalTab = "weakness";
  renderMistakesModal();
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
    els.settingsStatus.textContent = "连接成功！已同步最新学习规则。";
    setTimeout(() => els.settingsModal.classList.add("hidden"), 700);
  } else {
    els.settingsStatus.textContent =
      "暂时连不上这个地址，请检查网址是否正确或网络是否正常。";
  }
});

// 初始化
renderGradeSelect();
renderSkillBar();
renderChat();
fetchRemoteConfig();
