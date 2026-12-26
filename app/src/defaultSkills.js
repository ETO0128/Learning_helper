// 打包 APK 前可以把你的 Deno Deploy 地址和口令填在这里，
// 这样弟弟装上 APK 后开箱即用，不用自己进设置填写。
export const DEFAULT_API_BASE = "";
export const DEFAULT_ACCESS_CODE = "";

// 离线兜底 Skill 列表（联网后会自动从云端 /api/config 热更新）
export const DEFAULT_SKILLS = [
  {
    id: "step_by_step",
    name: "拍题一步步教",
    shortName: "一步步教",
    description: "拍下不会做的题，带你拆开一步步算出来",
    placeholder: "拍一道题发给我，或者说说卡在哪儿了...",
  },
  {
    id: "basics_repair",
    name: "听不懂·讲基础",
    shortName: "讲基础",
    description: "概念或公式忘了？用大白话从头讲清楚",
    placeholder: "哪里没听懂？比如：分数除法、单位1、比例...",
  },
  {
    id: "check_draft",
    name: "帮我查草稿",
    shortName: "查草稿",
    description: "拍下你的计算过程，帮你找卡在哪里算错了",
    placeholder: "拍下你的手写草稿，或者把你的算式发给我...",
  },
  {
    id: "mistake_review",
    name: "错题总结与巩固",
    shortName: "错题巩固",
    description: "搞懂一道题后，提炼口诀并出 1 道简单同类题",
    placeholder: "发“帮我总结一下”，提炼口诀并出 1 道巩固题...",
  },
];
