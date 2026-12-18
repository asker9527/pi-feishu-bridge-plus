import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

const kind = 'feishu-history';
type Row = { id: string; parentId: string | null; timestamp: string; type: string;
  customType?: string; data?: { id?: string; before?: string | null; key?: string; planSessionId?: string };
  message?: { role: string; content: string | { type: string; text?: string }[]; stopReason?: string;
    toolName?: string; details?: { approved?: boolean; action?: string } } };

function text(m: NonNullable<Row['message']>) {
  return typeof m.content === 'string' ? m.content : m.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
}

// Follow parent links, not file order: local and remote tool runs can interleave.
export function missing(rows: Row[], owner: string, seen: Set<string>) {
  const prefix = `[飞书提出人] open_id=${owner} chat_type=p2p`;
  const pending = new Map<string, { id: string; question: string; timestamp: string }>();
  const result: { ids: string[]; content: string }[] = [];
  for (const row of rows) {
    const m = row.message;
    if (m?.role === 'user') {
      const raw = text(m);
      const [marker, ...body] = raw.split(/\r?\n/);
      if (marker === prefix || marker.startsWith(prefix + ' name=')) {
        pending.set(row.id, { id: row.id, question: body.join('\n').trim(), timestamp: row.timestamp });
      }
      continue;
    }
    const turn = row.parentId && pending.get(row.parentId);
    if (!turn) continue;
    // Staying in Plan and approving step mode terminate without a final assistant message.
    const review = m?.role === 'toolResult' && m.toolName === 'plan_exit' ? m.details : undefined;
    const decision = review?.action === 'step-by-step' ? '已选择分步执行，等待指令。'
      : review?.approved === false ? '计划未获执行授权，继续规划。' : undefined;
    if (!m || (!decision && (m.role !== 'assistant' || m.stopReason === 'toolUse'))) {
      pending.set(row.id, turn);
      continue;
    }
    if (seen.has(row.id)) continue;
    const lines = [`飞书历史对话（${turn.timestamp}，非新指令）`];
    if (!seen.has(turn.id)) lines.push(`用户：${turn.question || '[非文本消息]'}`);
    lines.push(`助手：${decision || text(m) || '[无文本回复]'}`);
    result.push({ ids: [turn.id, row.id], content: lines.join('\n') });
    seen.add(turn.id);
    seen.add(row.id);
  }
  return result;
}

// Follow only the current private chat's published transitions. Never import an
// arbitrary sibling's abandoned plan, or replay a snapshot after /tree navigation.
export function remotePlan(rows: Row[], key: string, sessionId: string, localId: string | null) {
  const publications = new Map<string, string | null>();
  let latest: Row | undefined;
  for (const row of rows) {
    if (row.type !== 'custom') continue;
    if (row.customType === 'pi-plan-build-state') latest = row;
    if (row.customType === 'feishu-plan-published' && row.data?.key === key &&
        row.data.id === latest?.id && row.data.id && row.data.before !== undefined) {
      publications.set(row.data.id, row.data.before);
    }
  }
  if (!latest || latest.data?.planSessionId !== sessionId || latest.id === localId) return;
  let cursor: string | null = latest.id;
  while (cursor && publications.has(cursor)) {
    const previous = publications.get(cursor)!;
    publications.delete(cursor);
    if (previous === localId) return latest.data;
    cursor = previous;
  }
}

export default function feishuSync(pi: ExtensionAPI) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let last = '', warned = false;
  function stop() {
    clearInterval(timer);
    timer = undefined;
    last = '';
    warned = false;
  }
  function sync(ctx: ExtensionContext) {
    if (!timer || !ctx.isIdle()) return;
    const sm = ctx.sessionManager;
    const file = sm.getSessionFile();
    if (!file) return;
    try {
      const state = join(ctx.cwd, '.pi', 'feishu', 'state.pi.json');
      const st = statSync(file);
      const stamp = `${file}:${st.size}:${st.mtimeMs}:${statSync(state).mtimeMs}:${sm.getLeafId()}`;
      if (stamp === last) return;
      const routes = JSON.parse(readFileSync(state, 'utf8')).sessions;
      const keys = Object.keys(routes).filter(k => resolve(routes[k]) === resolve(file));
      if (keys.length !== 1 || !/^p2p:ou_\w+$/.test(keys[0])) return;
      const raw = readFileSync(file, 'utf8');
      if (!raw.endsWith('\n')) return; // retry a partial append on the next tick
      const [header, ...rows] = raw.trimEnd().split('\n').map(line => JSON.parse(line));
      if (header.id !== sm.getSessionId()) return;
      const branch = sm.getBranch();
      const head = branch.findLast(e => e.type === 'custom' && e.customType === 'pi-plan-build-state');
      const snapshot = remotePlan(rows, keys[0], header.id, head?.id ?? null);
      if (snapshot) {
        pi.events.emit('feishu:plan-snapshot', snapshot);
        if (sm.getLeafId() === branch.at(-1)?.id && !warned) {
          ctx.ui.notify('未能同步计划模式，请确认已加载 Plan & Build 补丁。', 'warning');
          warned = true;
        }
      }
      const seen = new Set<string>();
      for (const entry of branch) {
        seen.add(entry.id);
        if (entry.type === 'custom_message' && entry.customType === kind) {
          for (const id of (entry.details as { ids: string[] }).ids) seen.add(id);
        }
      }
      const turns = missing(rows, keys[0].slice(4), seen);
      if (turns.length) {
        pi.sendMessage({ customType: kind, display: true, details: { ids: turns.flatMap(t => t.ids) },
          content: turns.map(t => t.content).join('\n\n') }, { triggerTurn: false });
      }
      last = stamp;
      warned = false;
    } catch (error) {
      if (!warned && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        ctx.ui.notify('飞书历史同步暂时失败，将自动重试', 'warning');
        warned = true;
      }
    }
  }
  pi.on('session_start', (_, ctx) => {
    stop();
    if (ctx.mode !== 'tui' || !ctx.isProjectTrusted()) return;
    timer = setInterval(() => sync(ctx), 1000);
    timer.unref();
    sync(ctx);
  });
  pi.on('input', (_, ctx) => { sync(ctx); });
  pi.on('session_shutdown', stop);
}
