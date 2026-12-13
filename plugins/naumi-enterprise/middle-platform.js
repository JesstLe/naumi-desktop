import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as filesystemSkills from '@deepseek-ai/dsh-skill-filesystem';
import { defineTool } from '@deepseek-ai/dsh-tools';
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

/**
 * 在 @naumi/dsh-enterprise 插件中注册中台工具、中台协作技能、以及动态同步的企业 AI 技能目录
 */
export function installMiddlePlatform(ctx, { home = process.env.DSH_HOME } = {}) {
  const runtime = new MiddlePlatformRuntime({ home });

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
