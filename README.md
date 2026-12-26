# 学习小助手（极简定制版）

专为中小学生（小学一年级～高三可随时切换）设计的轻量级全科 AI 辅导工具，重点解决“基础薄弱、不爱学习、缺少主动复习动力”的痛点：
- **零游戏化、零广告、手机友好排版**：把原理和步骤讲透彻，通过短段落、留白、加粗和 KaTeX 公式排版消除小屏阅读压迫感。
- **动态年级 + 可更新课标接口**：顶部随时切换年级；支持通过 `/api/curriculum` 接口或在 App「设置」中随时粘贴/更新官方教材目录与课程大纲，不硬编码。
- **智能防垄断复习系统**：静默记录错题与卡壳点到手机本地缓存，掌握后自动降低复习频率；内置冷却轮转调度，防止单一高权重模块垄断复习；提供「趁热做 1 道同类小题」与首页「1 题小热身」低阻力入口。
- **零服务器费、免梯子直连、长期稳定**：Google AI Studio 免费层 + Cloudflare Workers + 自定义域名 + GitHub Actions 自动打包安卓 APK。

---

## 目录结构

- `config/skills.json`：底层总控 Prompt 与 4 个精简学习模式（`学习辅导`、`查草稿`、`复习练题`、`错题总结`），改完 push 即热更新
- `config/curriculum.json`：分年级教学大纲接口模板（小学一年级～高三），支持通过 App「设置」或 `/api/curriculum` 动态更新
- `server/worker.ts` + `wrangler.jsonc`：Cloudflare Workers 云端转发服务（保护 Gemini API Key + 多模型自动容灾 + 免梯子直连）
- `app/`：极简移动端前端（Vite + KaTeX 公式渲染 + 历史对话保存 + 薄弱点防垄断缓存 + 真实难题母题库 + Capacitor 安卓打包配置）
- `.github/workflows/build-apk.yml`：GitHub 云端自动构建安卓 APK（本地无需安装 Android Studio）

---

## 上线步骤（Cloudflare Workers）

### 第 1 步：在 Cloudflare 导入本 GitHub 仓库
1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/) → 左侧 **Workers & Pages** → **Create** → **Continue with GitHub**。
2. 选择 `Learning_helper` 仓库，保持默认直接点 **Deploy**（自动识别 `wrangler.jsonc`）。

### 第 2 步：填入加密的 Gemini API Key
1. 进入部署好的 `math-tutor-api` Worker → **Settings → Variables and Secrets → Add**：
   - 类型选 **Secret（机密）**
   - Variable name：`GEMINI_API_KEY`
   - Value：填入你在 Google AI Studio 拿到的密钥
   - （可选）如需加访问口令，再添加一条 `ACCESS_CODE`；不填则默认免口令开箱即用。
2. 点击保存并部署。

### 第 3 步：绑定自定义域名（免梯子直连）
1. 等待你的域名在 Cloudflare 变成 **Active（有效）** 状态。
2. 在 Worker 页面进入 **Settings → Domains & Routes → + Add Domain（蓝色按钮）**，填入 `study.01280309.xyz` 并确认。
3. 等约 30 秒，浏览器访问 `https://study.01280309.xyz/api/health`，看到 `"ok": true` 即上线成功。

### 第 4 步：下载安卓 APK 发给弟弟安装
1. 打开 GitHub 仓库的 **Actions → Build Android APK** 最新一次成功记录。
2. 在页面底部 **Artifacts** 下载 `math-tutor-android-apk`，解压出 `app-debug.apk` 安装到弟弟安卓手机上即可开箱使用（无需填任何 Key 或地址）。

---

## 上大学后如何远程维护？
- **修改教学风格、Prompt 或新增 Skill**：直接在 GitHub 网页上编辑 `config/skills.json` 保存。
- **按学校教材版本微调某年级大纲**：直接在 GitHub 网页上编辑 `config/curriculum.json` 保存。
- Cloudflare Workers 会在几秒内自动重新部署，弟弟下次打开 App 自动同步最新配置，无需重装 APK。

---

## 开启免安装「家长督促看板」（可选，免费 30 秒配置）

1. 在 Cloudflare 左侧进入 **Storage & Databases → KV**，新建一个 Namespace（名字随便填，如 `study_logs`）。
2. 回到 `math-tutor-api` Worker → **Settings → Bindings → Add → KV Namespace**：
   - Variable name 填：**`STUDY_KV`**
   - KV namespace 选择刚建的 `study_logs`，点保存。
3. 在 **Settings → Variables and Secrets** 新增一条 Secret：
   - 名称：**`PARENT_CODE`**
   - 值：给爸妈设一个简单的查看口令（比如 4 位数字），保存。
4. 爸妈在微信里打开并收藏 **`https://study.01280309.xyz/parent`**，输一次口令即可随时查看今日学习轮次、近 7 天活跃情况、今日提问摘要与薄弱点进展。
