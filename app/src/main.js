import "katex/dist/katex.min.css";
import "./style.css";
import {
  DEFAULT_ACCESS_CODE,
  DEFAULT_API_BASE,
  DEFAULT_SKILLS,
} from "./defaultSkills.js";
import { renderMathMarkdown } from "./render.js";

const STORAGE_KEYS = {
  apiBase: "mt_api_base",
  accessCode: "mt_access_code",
  mistakes: "mt_mistakes_v1",
};

const state = {
  apiBase: (localStorage.getItem(STORAGE_KEYS.apiBase) || DEFAULT_API_BASE).replace(/\/+$/, ""),
  accessCode: localStorage.getItem(STORAGE_KEYS.accessCode) || DEFAULT_ACCESS_CODE,
  skills: [...DEFAULT_SKILLS],
  activeSkillId: DEFAULT_SKILLS[0].id,
  usePro: false,
  messages: [], // { role: 'user'|'model', text: string, imageDataUrl?: string, mimeType?: string, base64?: string, skillName?: string }
  pendingImage: null, // { dataUrl, mimeType, base64 }
  isSending: false,
};

const els = {
  appTitle: document.getElementById("appTitle"),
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
  settingsModal: document.getElementById("settingsModal"),
  apiBaseInput: document.getElementById("apiBaseInput"),
  accessCodeInput: document.getElementById("accessCodeInput"),
  settingsStatus: document.getElementById("settingsStatus"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),
};

function getActiveSkill() {
  return (
    state.skills.find((s) => s.id === state.activeSkillId) || state.skills[0]
  );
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
    });
    els.skillBar.appendChild(btn);
  });
  const active = getActiveSkill();
  if (active?.placeholder) {
    els.messageInput.placeholder = active.placeholder;
  }
}

function renderChat() {
  els.chatArea.innerHTML = "";

  if (state.messages.length === 0) {
    const active = getActiveSkill();
    const box = document.createElement("div");
    box.className = "welcome-box";
    box.innerHTML = `
      <strong>当前模式：${active.name}</strong>
      <div>${active.description}</div>
      <div style="margin-top:8px;">点左下角 📷 拍作业题或手写草稿，直接发给我就可以开始。</div>
    `;
    els.chatArea.appendChild(box);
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

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "save-mistake-btn";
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

async function sendMessage() {
  if (state.isSending) return;

  const text = els.messageInput.value.trim();
  const img = state.pendingImage;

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
  els.messageInput.value = "";
  els.messageInput.style.height = "auto";
  clearPendingImage();

  const loadingMsg = {
    role: "model",
    text: "小助手正在看题思考...",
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
        usePro: state.usePro,
        messages: payloadMessages,
      }),
    });

    const data = await res.json().catch(() => ({}));
    state.messages.pop(); // 移除 loading

    if (!res.ok || data.error) {
      state.messages.push({
        role: "model",
        text: data.error || "连接有点问题，请稍后再试一次。",
        isTemp: true,
      });
    } else {
      state.messages.push({
        role: "model",
        text: data.reply,
        skillName: activeSkill.name,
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
  const list = loadMistakes();
  els.mistakesList.innerHTML = "";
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
    head.innerHTML = `<span>${item.time} · ${item.skillName || "数学"}</span>`;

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

function openSettings(statusText = "") {
  els.apiBaseInput.value = state.apiBase;
  els.accessCodeInput.value = state.accessCode;
  els.settingsStatus.textContent = statusText;
  els.settingsModal.classList.remove("hidden");
}

// 事件绑定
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

els.sendBtn.addEventListener("click", sendMessage);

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

els.settingsBtn.addEventListener("click", () => openSettings());

document.querySelectorAll("[data-close]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.getElementById(btn.dataset.close)?.classList.add("hidden");
  });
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
renderSkillBar();
renderChat();
fetchRemoteConfig();
