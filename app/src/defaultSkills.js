// 已预填专属域名，弟弟装上 APK 后开箱即用，无需手动填写设置。
export const DEFAULT_API_BASE = "https://study.01280309.xyz";
export const DEFAULT_ACCESS_CODE = "";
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
    id: "step_by_step",
    name: "拍题一步步教",
    shortName: "一步步教",
    description: "拍下不会做的题，带你拆开一步步讲透并做出来",
    placeholder: "拍一道题发给我，或者说说卡在哪儿了...",
  },
  {
    id: "concept_lesson",
    name: "课内知识点精讲",
    shortName: "知识点精讲",
    description: "系统预习或复习某个课内知识点，讲透原理、配典型例题并支持拓展",
    placeholder: "想学或复习哪个知识点？比如：分数乘法、圆的面积、比例尺、一般过去时...",
  },
  {
    id: "basics_repair",
    name: "听不懂·讲基础",
    shortName: "讲基础",
    description: "概念或公式忘了？用大白话结合例子讲明白",
    placeholder: "哪里没听懂？比如：分数除法、单位1、一般过去时...",
  },
  {
    id: "check_draft",
    name: "帮我查草稿",
    shortName: "查草稿",
    description: "拍下你的答题或计算过程，精准找错并分析原因",
    placeholder: "拍下你的手写草稿，或者把你的步骤发给我...",
  },
  {
    id: "practice_review",
    name: "复习练题",
    shortName: "复习练题",
    description: "根据薄弱点智能轮换出题巩固，学会了自动降低复习频率",
    placeholder: "直接点发送智能出 1 道薄弱点题，或输入你想练的知识点...",
  },
  {
    id: "mistake_review",
    name: "错题总结",
    shortName: "错题总结",
    description: "搞懂一道题后，提炼结构化错题卡片方便收藏复习",
    placeholder: "发“帮我总结一下刚才那道题”，生成错题卡片...",
  },
];
