import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as filesystemSkills from '@deepseek-ai/dsh-skill-filesystem';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { CommandDefinitionId } from '@deepseek-ai/dsh-commands/brand';
import { MiddlePlatformRuntime, MIDDLE_PLATFORM_ACTIONS } from './middle-platform-runtime.js';

/**
 * 创建供 dsh Agent 直接调用的「Naumi 企业中台互通工具」
 */
export function createMiddlePlatformTool(runtime) {
  return defineTool({
    name: 'naumi_middle_platform',
    description:
      'Naumi 多渠道电商企业中台官方互通工具（v0.4.29）。支持：查询中台连接状态(status)、拉取零密钥模型清单(list_models)、列出并调用受 @MallDataScope 数据权限保护的中台原生工具(list_tools/invoke_tool，如查经营利润/查库存/建钉钉协作任务/查知识库SOP)、同步企业 AI 技能库(sync_skills)、将本机采集的 VOC 评价/RPA 投流/选品情报回流中台(ingest_voc/ingest_ad_spend/ingest_market_intel)、以及经用户明确确认后的工作流归档(archive_session)。严禁泄露或猜测任何令牌密钥。',
    parameters: {
      action: { type: 'string', enum: MIDDLE_PLATFORM_ACTIONS, required: true },
      toolName: { type: 'string' },
      argumentsJson: { type: 'string' },
      payloadJson: { type: 'string' },
      activity: { type: 'string' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: (args, exec) => runtime.perform(args, exec?.signal),
  });
}

function enterpriseCommand(runtime) {
  const usage = '用法：/enterprise 模型ID 问题（仅本次文本，最多 1200 字符，不含历史、附件或工具）。';
  const errors = {
    MIDDLE_PLATFORM_NOT_CONNECTED: '请先在设置 → 企业中台连接账号。',
    MIDDLE_PLATFORM_DESKTOP_BRIDGE_REQUIRED: '此命令需要 Naumi 桌面端。',
    MIDDLE_PLATFORM_PAT_UNAUTHORIZED: '授权失效，请重新连接企业中台。',
    MIDDLE_PLATFORM_FORBIDDEN: '当前账号没有调用权限。',
    MIDDLE_PLATFORM_INSUFFICIENT_CREDITS: '中台积分不足，请在设置 → 企业中台核对余额。',
    MIDDLE_PLATFORM_TEXT_BUSY: '已有请求正在处理或本次命令已发送，未重复发送。',
    MIDDLE_PLATFORM_TEXT_CANCELLED: '已取消，未发送模型请求。',
    MIDDLE_PLATFORM_TEXT_INVALID: usage,
    MIDDLE_PLATFORM_PRICE_CHANGED: '中台标价已变更，本次未发送，请重新核对。',
    MIDDLE_PLATFORM_MODEL_UNAVAILABLE: '模型不可用或缺少对话标价，输入 /enterprise 刷新目录。',
    MIDDLE_PLATFORM_CONFIRM_REQUIRED: '当前桌面端无法确认费用，未发送。',
  };
  return {
    definitionId: CommandDefinitionId('@naumi/dsh-enterprise/text'),
    name: 'enterprise',
    description: '中台单次文本问答，确认积分后发送；不带参数查看对话模型',
    input: { hint: '模型ID 问题' },
    async handler({ rawInput, commandId, signal }) {
      const line = rawInput.trim();
      try {
        if (!line) {
          const models = await runtime.perform({ action: 'list_models' }, signal);
          const rows = models.filter(m => m.naumi_capability === 'CHAT' && Number.isSafeInteger(m.naumi_credit_cost) && m.naumi_credit_cost >= 0);
          const prices = rows.map(m => `${m.id} · ${m.naumi_credit_cost} 积分`);
          return { kind: 'success', text: `${usage}\n${prices.join('\n') || '暂无已标价的对话模型。'}` };
        }
        const match = /^(\S+)\s+([\s\S]+)$/.exec(line);
        if (!match) return { kind: 'error', text: usage };
        const r = await runtime.bridgeCall({ action: 'enterprise-text', model: match[1], prompt: match[2], commandId }, signal);
        const bill = `${r.model} · 输入 ${r.input} / 输出 ${r.output} / 总计 ${r.total} Token · 扣除 ${r.deducted} 积分 · 余额 ${r.balance}`;
        if (r.status !== 'completed') {
          const reason = r.status === 'gateway-only' ? '中台仅返回连通提示，未获得真实模型回答。' : '模型或回复与请求不符。';
          return { kind: 'error', text: `${reason}请核对中台记录，未重发。\n${bill}` };
        }
        return { kind: 'success', text: `${r.content}\n\n${bill}` };
      } catch (error) {
        return { kind: 'error', text: errors[error.message] ?? (line
          ? '请求结果或扣费尚未确认，请核对中台记录。本次未自动重发。'
          : '无法获取中台模型目录，请检查连接。') };
      }
    },
  };
}

export function installMiddlePlatform(ctx, { home = process.env.DSH_HOME } = {}) {
  const runtime = new MiddlePlatformRuntime({ home });
  ctx.inject(['commands'], scope => scope.effect(() => scope.commands.register(enterpriseCommand(runtime))));

  // 暴露给桌面端工作台前端页面的中台状态与快捷操作路由
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/naumi/middle-platform/status',
      handler: async (req, res) => {
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (!['GET', 'HEAD'].includes(req.method)) {
          res.writeHead(405); res.end(JSON.stringify({ok:false,error:'METHOD_NOT_ALLOWED'})); return;
        }
        const admission = ctx.connection.admit(req);
        if ('rejection' in admission) {
          res.writeHead(admission.rejection);
          res.end(JSON.stringify({ ok: false, error: 'HARNESS_AUTH_REQUIRED' }));
          return;
        }
        try {
          const data = await runtime.perform({ action: 'status' });
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, data }));
        } catch (error) {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: false, error: error.message, data: { connected: false } }));
        }
      },
    })
  );

  return ctx.inject(['skills', 'tools'], (scope) => {
    const customSkillDirs = [];
    if (home) {
      const syncedSkillsDir = path.join(path.resolve(home), 'middle-platform-skills');
      fs.mkdirSync(syncedSkillsDir, { recursive: true });
      customSkillDirs.push(syncedSkillsDir);
    }
    filesystemSkills.apply(scope, {
      providerName: 'naumi-middle-platform',
      includeDefaultRoots: false,
      watch: true,
      customSkillDirs,
      bundledSkillDir: fileURLToPath(new URL('./middle-platform-skills', import.meta.url)),
    });
    scope.effect(() => scope.tools.register(createMiddlePlatformTool(runtime)));
  });
}
