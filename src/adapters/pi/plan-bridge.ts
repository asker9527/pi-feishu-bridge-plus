import { existsSync, readFileSync } from 'node:fs';
import type { AgentSession } from '@earendil-works/pi-coding-agent';

export const modes = new WeakMap<AgentSession, 'plan' | 'build'>();
const stateType = 'pi-plan-build-state';

export function planHead(s: AgentSession) {
  return s.sessionManager.getBranch().findLast(e => e.type === 'custom' && e.customType === stateType)?.id;
}

// A card can remain open while the desktop changes the attached task or mode.
// Native plan_exit independently rechecks the approved Markdown bytes.
export function planCurrent(s: AgentSession) {
  try {
    const file = s.sessionFile;
    if (!file || !existsSync(file)) return false;
    const raw = readFileSync(file, 'utf8');
    if (!raw.endsWith('\n')) return false;
    const lines = raw.trimEnd().split('\n');
    if (JSON.parse(lines[0]).id !== s.sessionId) return false;
    const id = planHead(s);
    for (let i = lines.length - 1; i > 0; i--) {
      if (!lines[i].includes(stateType)) continue;
      const row = JSON.parse(lines[i]);
      if (row.type === 'custom' && row.customType === stateType) return !!id && row.id === id;
    }
  } catch { /* unreadable or incomplete history must not authorize work */ }
  return false;
}

export async function runPlanCommand(s: AgentSession, key: string, text: string) {
  if (!/^p2p:ou_\w+$/.test(key) || !/^\/(?:plan(?: +(list|show|history|new))?|build)$/.test(text)) {
    throw Error('仅支持私聊中的独立计划命令。');
  }
  const [name, args = ''] = text.slice(1).split(/ +/);
  const command = s.extensionRunner.getCommand(name);
  const source = command?.sourceInfo.source;
  if (!modes.has(s) || !command || (source !== 'npm:@janvitos/pi-plan-build' && source !== 'npm:@janvitos/pi-plan-build@0.1.120')) {
    throw Error('未加载兼容的 Pi Plan & Build 扩展，未切换模式。请重启飞书桥接。');
  }
  if (!s.isIdle) throw Error('请等待当前任务结束。');
  // Same command context as Pi prompt(), but no fallback to a model turn on lookup failure.
  await command.handler(args, s.extensionRunner.createCommandContext());
  if (!args && modes.get(s) !== name) throw Error('未确认切换成功，请检查 Pi 计划状态。');
  if (args) return '请使用 /plan show 检查计划状态。';
  return name === 'plan' ? '当前模式：Plan（规划）。请描述需求，保存计划后再审批。' : '当前模式：Build（执行）。切换模式不会自动批准或开始任务。';
}

// Publish a pointer, not a second mutable copy of the Plan & Build collection.
export function publishPlan(s: AgentSession, key: string, before?: string) {
  if (!key.startsWith('p2p:') || !modes.has(s)) return;
  const id = planHead(s);
  if (id && id !== before && planCurrent(s)) {
    s.sessionManager.appendCustomEntry('feishu-plan-published', { key, id, before: before ?? null });
  }
}
