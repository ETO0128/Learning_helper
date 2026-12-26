# 六年级数学小助手（极简定制版）

专为小学六年级数学基础薄弱学生设计的轻量级 AI 辅导工具：
- **零游戏化、零广告、界面极简**：只有 4 个专用学习模式（Skill）+ 拍照/传图 + 数学公式清晰渲染 + 本地错题本。
- **零服务器费、免梯子直连、长期稳定**：使用 **Google AI Studio 免费层** + **Cloudflare Workers**（每天 10 万次免费请求）+ **自定义域名** + **GitHub Actions 自动打包安卓 APK**。
- **开箱即用 & 上大学远程热更新**：API Key 藏在 Cloudflare 加密环境变量里，弟弟装上 APK 直接能用；以后修改仓库里的 `config/skills.json` 并提交，弟弟打开 App 自动生效，不用重新装 APK。

---

## 目录结构

- `config/skills.json`：底层总控 Prompt 与 4 个六年级数学 Skill 规范（改完 push 自动热更新）
- `server/worker.ts` + `wrangler.jsonc`：Cloudflare Workers 云端转发（隐藏 Gemini API Key + 免梯子直连）
- `app/`：极简移动端前端（Vite + KaTeX 公式渲染 + Capacitor 安卓打包配置）
- `.github/workflows/build-apk.yml`：GitHub 云端自动构建安卓 APK（本地无需安装 Android Studio）

---

## 上线步骤（Cloudflare Workers）

### 第 1 步：在 Cloudflare 导入本 GitHub 仓库
1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)。
2. 左侧菜单进入 **Workers & Pages** → 点击 **Create（创建）** → 选择 **Continue with GitHub**（导入仓库）。
3. 选择 `Learning_helper` 仓库，保持默认配置直接点击 **Deploy（部署）**（Cloudflare 会自动识别根目录的 `wrangler.jsonc`）。

### 第 2 步：填入加密的 Gemini API Key（安全不泄露）
1. 进入刚部署好的 `math-tutor-api` Worker 页面。
2. 点击 **Settings（设置）→ Variables and Secrets（变量和机密）→ Add（添加）**：
   - 类型选 **Secret（机密）**
   - Variable name：`GEMINI_API_KEY`
   - Value：粘贴你在 Google AI Studio 拿到的密钥
   - （可选）如果想加访问口令，再添加一条 `ACCESS_CODE`；不填则默认免口令开箱即用。
3. 点击 **Deploy / Save** 保存生效。

### 第 3 步：绑定你的自定义域名（免梯子直连）
1. 在同一个 Worker 页面，进入 **Settings → Domains & Routes → Add → Custom Domain（自定义域）**。
2. 填入：`study.01280309.xyz`，点 **Add domain**。
3. 等待约 30 秒，浏览器打开 `https://study.01280309.xyz/api/health`，看到 `"ok": true` 即大功告成！

### 第 4 步：下载安卓 APK 发给弟弟安装
1. 打开 GitHub 仓库的 **Actions → Build Android APK** 最新一次成功记录。
2. 在页面底部 **Artifacts** 下载 `math-tutor-android-apk`，解压出 `app-debug.apk` 发到弟弟安卓手机上安装即可开箱使用（无需填任何 Key 或地址）。

---

## 你去上大学后如何维护？
- **想改教学风格、调整规则或新增 Skill**：直接在 GitHub 网页上编辑 `config/skills.json` 并保存，Cloudflare 会自动重新部署，弟弟下次打开 App 自动生效。
