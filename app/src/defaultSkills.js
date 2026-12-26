// 已预填专属域名与暗码，安装 APK 后开箱即用，无需手动填写设置。
export const APP_VERSION = "2.5.0";
export const DEFAULT_API_BASE = "https://study.01280309.xyz";
export const DEFAULT_ACCESS_CODE = "0309";
export const DEFAULT_GRADE = "小学六年级";

export const DEFAULT_GRADES = [
  "小学一年级",
  "小学二年级",
  "小学三年级",
  "小学四年级",
  "小学五年级",
  "小学六年级",
  "初一（七年级）",
  "初二（八年级）",
  "初三（九年级）",
  "高一",
  "高二",
  "高三",
];

// 离线兜底 Skill 列表（联网后会自动从云端 /api/config 热更新）
export const DEFAULT_SKILLS = [
  {
    id: "tutor",
    name: "学习辅导",
    shortName: "学习辅导",
    description: "拍题拆解引导、课内知识点精讲、基础补漏一站搞定",
    placeholder: "拍一道题，或直接问某个课内知识点...",
  },
  {
    id: "check_draft",
    name: "帮我查草稿",
    shortName: "查草稿",
    description: "拍下答题或计算过程，精准定位首个错点与原因",
    placeholder: "拍下手写过程，或直接输入你的步骤...",
  },
  {
    id: "practice_review",
    name: "复习练题",
    shortName: "复习练题",
    description: "按薄弱点轮换出题，或参照真实难题母题库做受控变式拔高",
    placeholder: "直接发送智能出 1 道题，或输入指定知识点/要求母题拔高...",
  },
  {
    id: "mistake_review",
    name: "错题总结",
    shortName: "错题总结",
    description: "整理结构化错题卡片，提炼破题思路与易错提醒",
    placeholder: "发送“总结刚才那道题”，生成错题卡片...",
  },
];
