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
4. 爸妈既可安装 **`learning-helper-parent.apk`**（或直接通过 `https://study.01280309.xyz/download/parent.apk` 下载），也可在微信收藏网页版 `https://study.01280309.xyz/parent`，随时查看学习概览并用 AI 督学参谋分析知识漏洞。

---

## 反馈学习与防垄断调度算法说明

系统在手机本地（`localStorage`）按**学科分桶**维护独立数组，实现跨学科隔离、自动记录错因与均衡轮换复习：

### 1. 分学科独立存储
- **薄弱点缓存**（`mt_learning_cache_v2`）：按 `{ "数学": [...], "语文": [...], "英语": [...] }` 分桶存储，每条包含 `{ subject, topic, issue, weight, streak, lastPracticedAt }`。
- **真实难题母题库**（`lh_hard_problems_v3`）：同样按学科独立数组分桶存储，确保做数学题时只注入数学薄弱点与数学母题，不产生跨科干扰。
- **会话规范命名与串科检测**：AI 通过静默标记 `<!--SESSION_META:{"subject":"数学","title":"..."}-->` 自动将历史对话命名为 `[学科] 主题`；若在已锁定学科的对话中提出另一学科的问题，界面弹出提醒并支持**一键转移到新学科对话**。

### 2. 动态权重更新规则（静默 `LEARN_LOG` 协议）
AI 在观察到明确知识点表现时输出隐藏标记 `<!--LEARN_LOG:{...}-->`（前端自动剥离不展示），新记录初始权重为 `2.5`（范围 `0 ~ 5`）：
- **`weak`（卡壳或犯错）**：`weight = min(5, weight + 1.0)`，`streak = 0`（连对清零，提高复习频率）；
- **`improved`（经提示后做对）**：`weight = max(0.5, weight - 0.5)`，`streak += 1`；
- **`mastered`（独立做对、不再犯同类错）**：`streak += 1`，首次降 `1.2`，连续 2 次及以上加速降 `1.8`（`weight = max(0, weight - drop)`）；当 `weight <= 0.4` 时标记为「已掌握」，移出高频复习池。

### 3. 防单一模块垄断的优先级调度公式
为防止某个权重始终为 `5` 的薄弱点垄断整个复习过程、导致其他知识点“饥饿”永远轮不到，出题调度采用**权重 + 间隔遗忘加分 − 会话冷却惩罚**的动态优先级算法：

$$\text{priority} = \text{weight} + \min(\text{daysSinceLast} \times 0.4,\; 2.0) - \text{sessionCount} \times 2.8$$

- `weight`：当前掌握度权重（`0.5 ~ 5.0`）；
- `min(daysSinceLast * 0.4, 2.0)`：距离上次练习天数越多，遗忘补偿越高（上限 `+2.0`，让久未复习的薄弱点自然浮出）；
- `sessionCount * 2.8`：本次使用会话中该知识点已练次数乘以 `2.8` 的强冷却惩罚——只要刚练过 1 次，优先级立刻下降 `2.8`，强制下一题轮换给其他待巩固知识点。

### 4. 解题方向偏好迁移
每次对话将当前学科排名前列的易错知识点注入上下文，约束模型在一题多解时**优先引导使用学生近期易错的方法/知识点来解**（除非其他方法具有明显简洁优势），将刻意练习自然融入日常解题。
