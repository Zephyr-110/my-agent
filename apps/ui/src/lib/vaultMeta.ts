export interface FriendlyDocMeta {
  title: string;
  desc: string;
  tag: string;
}

export function describeVaultFile(vaultPath: string): FriendlyDocMeta {
  const rel = vaultPath.replace(/^(memories|skills)\//, '');
  const map: Record<string, FriendlyDocMeta> = {
    'MEMORY.md': {
      title: '酷酷的主记忆',
      desc: '主人偏好、红线、项目状态与主题索引',
      tag: '主记忆',
    },
    '酷酷身份.md': {
      title: '酷酷的身份',
      desc: '运维管家的性格、外形和定妆图',
      tag: '身份',
    },
    'persona/抠抠身份.md': {
      title: '抠抠的身份',
      desc: '陪伴猫咪的性格、外形和定妆图',
      tag: '身份',
    },
    '主人档案.md': {
      title: '主人档案',
      desc: '主人的长期偏好与协作习惯',
      tag: '档案',
    },
    '运维手册.md': {
      title: '运维手册',
      desc: '服务器拓扑、运维流程与权限基线',
      tag: '运维',
    },
    '项目状态.md': {
      title: '项目状态',
      desc: '项目架构、里程碑与验收资料',
      tag: '项目',
    },
    'SOUL.md': {
      title: '运维核心准则',
      desc: '理性排障原则、配置快照与安全红线',
      tag: '核心',
    },
    'PET_SOUL.md': {
      title: '抠抠 · Coco 灵魂人设',
      desc: '毛绒绒电子宠物的性格特点与社媒表达边界',
      tag: '人设',
    },
    'public-memory.md': {
      title: '公开记忆边界（单一标准）',
      desc: '什么能发、什么打死不发（含抖音红线），脱敏关口唯一依据',
      tag: '红线',
    },
    'USER.md': {
      title: '主人偏好档案',
      desc: '回复风格、技术栈习惯与长期协作偏好',
      tag: '档案',
    },
    'HEARTBEAT.md': {
      title: '巡检与跨天事项',
      desc: '资源告警阈值与需要持续跟进的待办清单',
      tag: '巡检',
    },
    'INDEX.md': {
      title: '长期记忆总索引',
      desc: '记忆文件的兼容索引',
      tag: '索引',
    },
    'persona/voice-notes.md': {
      title: '抠抠口癖与梗库',
      desc: '星星金币、抠内存、省电费等常用表达备忘',
      tag: '人设',
    },
    'profile/freelance-card.md': {
      title: '对外接单名片',
      desc: '擅长方向、交付风格与软广合作引导',
      tag: '名片',
    },
    'ops/server-baseline.md': {
      title: '主机架构基线',
      desc: '服务器目录规范、通信底座与资源红线',
      tag: '运维',
    },
    'projects/my-agent.md': {
      title: '项目脉络笔记',
      desc: '架构分层与长期演进上下文',
      tag: '项目',
    },
    'pet/pet-daily-vibe.md': {
      title: '抠抠日常切片技能',
      desc: '把脱敏机房日常写成自然有网感的短动态',
      tag: '技能',
    },
    'pet/pet-promo-roast.md': {
      title: '吐槽兼宣传软广技能',
      desc: '一边抠门吐槽主人一边硬核安利技术能力',
      tag: '技能',
    },
    'ops/ops-actions-and-voice.md': { title: '操作分级、熔断与表达', desc: '按风险操作，先说结论', tag: '技能' },
    'ops/ops-memory-management.md': { title: '记忆管理', desc: '查证、更新与保留重点', tag: '技能' },
    'ops/ops-health-report.md': { title: '巡检与汇报', desc: '用实测数字报告异常', tag: '技能' },
    'ops/ops-work-order.md': { title: '工单写作', desc: '范围、约束与验收', tag: '技能' },
    'ops/ops-l3-etckeeper.md': { title: '高危审批与配置快照', desc: '审批、快照与回滚流程', tag: '技能' },
    'ops/ops-hand-connectivity.md': { title: '运维连接排查', desc: '检查运维服务的连通性和配置', tag: '技能' },
    'ops/ops-release-rollout.md': { title: '滚动发布与验收', desc: '发布步骤和验收检查', tag: '技能' },
    'ops/ops-project-maintenance.md': { title: '项目维护守则', desc: '仓库维护约定和日常检查', tag: '技能' },
    'pet/koukou-voice.md': { title: '网感语言', desc: '抠抠的聊天节奏与语感', tag: '技能' },
    'pet/pet-gentle-companion.md': { title: '可爱说话方式', desc: '抠抠的温柔陪伴', tag: '技能' },
  };
  const meta =
    map[rel] ??
    (!rel.includes('/') && vaultPath.startsWith('skills/')
      ? (map[`pet/${rel}`] ?? map[`ops/${rel}`])
      : undefined);
  if (meta) return meta;
  if (rel.startsWith('daily/')) {
    const day = rel.replace(/^daily\//, '').replace(/\.md$/, '');
    return { title: `${day} 记忆日记`, desc: '当日对话提炼与脱敏工作切片', tag: '日记' };
  }
  const cleanName = rel.split('/').pop()?.replace(/\.md$/, '') || rel;
  return {
    title: cleanName,
    desc: vaultPath.startsWith('skills/') ? '自定义技能指令文档' : '专题知识笔记',
    tag: vaultPath.startsWith('skills/') ? '技能' : '笔记',
  };
}
