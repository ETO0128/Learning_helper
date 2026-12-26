# 六年级数学小助手（极简定制版）

专为小学六年级数学基础薄弱学生设计的轻量级 AI 辅导工具：
- **零游戏化、零广告、界面极简**：只有 4 个专用学习模式（Skill）+ 拍照/传图 + 数学公式清晰渲染 + 本地错题本。
- **零服务器费、零域名费、零 API 费**：使用 Google AI Studio 免费层 + Deno Deploy 免费云端转发（免梯子直连）+ GitHub Actions 自动打包安卓 APK。
- **上大学也能远程热更新**：修改仓库里的 `config/skills.json` 并提交，弟弟手机打开 App 自动生效，不用重新发 APK。

---

## 目录结构

- `config/skills.json`：底层总控 Prompt 与 4 个六年级数学 Skill 规范（随时可远程修改热更新）
- `server/main.ts`：Deno Deploy 云端转发脚本（隐藏 Gemini API Key + 提供热更新配置）
- `app/`：极简移动端前端（Vite + KaTeX 公式渲染 + Capacitor 安卓打包配置）
- `.github/workflows/build-apk.yml`：GitHub 云端自动构建安卓 APK（本地无需安装 Android Studio）

---

## 快速上线步骤（全流程约 10 分钟）

### 第 1 步：获取免费的 Gemini API Key
1. 登录 [Google AI Studio](https://aistudio.google.com/)（直接用你的 Google 账号）。
2. 点击 **Get API key** → **Create API key**，复制保存好这串 Key。

### 第 2 步：把本项目推送到你的 GitHub 仓库
在项目根目录执行：
```bash
git init
git add .
git commit -m "init: 六年级数学小助手 v1"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<你的仓库名>.git
git push -u origin main
```

### 第 3 步：在 Deno Deploy 免费部署云端转发
1. 登录 [Deno Deploy](https://dash.deno.com/)（直接用 GitHub 账号登录）。
2. 点击 **New Project** → 选择你刚建的 GitHub 仓库。
3. **Entrypoint**（入口文件）选择：`server/main.ts`。
4. 在项目 **Settings → Environment Variables** 中添加 2 个环境变量：
   - `GEMINI_API_KEY`：填入第 1 步拿到的 Key
   - `ACCESS_CODE`：自己定一个简单的访问口令（比如 `6688`，防止陌生人蹭额度）
5. 部署成功后，你会得到一个类似 `https://xxx.deno.dev` 的免费网址。浏览器访问 `https://xxx.deno.dev/api/health`，看到 `"ok": true` 即部署成功。

### 第 4 步：打包安卓 APK（免装 Android Studio）
1. （推荐）打开 `app/src/defaultSkills.js`，把 `DEFAULT_API_BASE` 改成你的 `https://xxx.deno.dev`，`DEFAULT_ACCESS_CODE` 改成你设的口令，然后 `git push`。这样弟弟装上 APK 后**开箱即用，连设置都不用填**。
2. 打开你的 GitHub 仓库 → 顶部 **Actions** 标签 → 点击 **Build Android APK** 最新一次运行记录。
3. 等待约 2 分钟构建完成后，在页面底部的 **Artifacts** 中下载 `math-tutor-android-apk`，解压出 `app-debug.apk` 发到弟弟安卓手机上安装即可。

---

## 你去上大学后如何维护？

- **想改 AI 的教学语气、新增规则或调整 Skill**：直接在 GitHub 网页上编辑 `config/skills.json` 并保存。Deno Deploy 会在几秒内自动重新部署，弟弟下次打开 App 自动生效。
- **本地开发调试前端**：
  ```bash
  cd app
  npm install
  npm run dev
  ```
