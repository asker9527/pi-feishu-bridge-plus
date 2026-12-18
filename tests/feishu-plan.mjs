// Run with npm run test:plan. All writes stay in a disposable workspace.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-plan-test-'));
const repo = fileURLToPath(new URL('../', import.meta.url));
const mod = path.join(repo, 'node_modules');
const source = path.join(repo, 'src');
const bridge = file => import(pathToFileURL(path.join(source, file)));
const orig = process.cwd();
let runtime, local;
try {
  process.chdir(root);
  process.env.PI_FEISHU_CHILD_SESSION='1';
  const dir = process.env.PI_CODING_AGENT_DIR=path.join(root,'agent');
  fs.mkdirSync(path.join(dir,'npm'),{recursive:true});
  const plan = path.join(dir,'npm/node_modules/@janvitos/pi-plan-build');
  fs.cpSync(path.join(mod,'@janvitos/pi-plan-build'),plan,{recursive:true});
  execFileSync('git',['apply',path.join(repo,'patches/pi-plan-build-0.1.120.patch')],{cwd:plan});
  fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({packages:['npm:@janvitos/pi-plan-build@0.1.120']}));
  const {SessionManager,createAgentSession,DefaultResourceLoader} = await import('@earendil-works/pi-coding-agent');
  const {PiConversationRuntime} = await bridge('adapters/pi/PiConversationRuntime.ts');
  const {FeishuMessageHandler} = await bridge('feishu/message-handler.ts');
  const {createFeishuUiContext}=await bridge('adapters/pi/feishu-ui-context.ts');
  const {modes,planHead,planCurrent,publishPlan}=await bridge('adapters/pi/plan-bridge.ts');
  const {answerAsk,registerAsk,buildAskCard}=await bridge('feishu/ask.ts');
  const {default:sync,missing,remotePlan}=await import('../extras/feishu-sync.ts');
  const key='p2p:ou_test';
  const turns = missing([
    {id:'q',message:{role:'user',content:'[飞书提出人] open_id=ou_test chat_type=p2p name=test\nmake plan'}},
    {id:'a',parentId:'q',message:{role:'assistant',stopReason:'toolUse'}},
    {id:'r',parentId:'a',message:{role:'toolResult',toolName:'plan_exit',details:{approved:true,action:'step-by-step'}}},
  ],'ou_test',new Set());
  assert.match(turns[0].content,/分步执行/);
  const sm=SessionManager.create(root);
  sm.appendMessage({role:'user',content:'initial',timestamp:Date.now()});
  sm.appendMessage({role:'assistant',content:[{type:'text',text:'old reply'}],timestamp:Date.now(),stopReason:'stop'});
  const file=sm.getSessionFile();
  assert.ok(fs.existsSync(file));
  fs.mkdirSync('.pi/feishu',{recursive:true});
  fs.writeFileSync('.pi/feishu/state.pi.json',JSON.stringify({sessions:{[key]:file}}));
  const loader=new DefaultResourceLoader({cwd:root,agentDir:dir,extensionFactories:[sync],projectTrusted:true});
  await loader.reload();
  const errors=[];
  ({session:local}=await createAgentSession({cwd:root,agentDir:dir,sessionManager:sm,resourceLoader:loader}));
  const ui=createFeishuUiContext({sessionKey:key,pushUiNotify:()=>{},askUser:async()=>{throw Error('unexpected ask')}});
  let editor;
  ui.setEditorComponent=f=>{editor=f};
  ui.getEditorComponent=()=>editor;
  await local.bindExtensions({mode:'tui',uiContext:ui,onError:e=>errors.push(e.error)});
  assert.deepEqual(errors,[]);
  runtime = new PiConversationRuntime(root);
  runtime.getModelRuntime=async()=>({sessionOptions:{},getModel:()=>undefined});
  let result;
  const transport={settleReaction:async()=>{},getBotOpenId:()=> 'ou_bot',createCard:async()=> 'card',updateCard:async(_,c)=>{result=JSON.stringify(c)},replyText:async(_,t)=>{result=t}};
  const messages = new FeishuMessageHandler(runtime,()=>transport);
  let counter=0;
  async function send(text, extra={}) {
    result='';
    await messages.handle({messageId:`om_${++counter}`,chatType:'p2p',chatId:'oc_test',msgType:'text',senderOpenId:'ou_test',content:JSON.stringify({text}),...extra});
    return result;
  }
  assert.match(await send('/plan',{parentId:'om_q'}),/单独发送/);
  assert.match(await send('/build',{chatType:'group'}),/单独发送/);
  assert.match(await send('/build now'),/单独发送/);
  assert.match(await send('/plan'),/当前模式：Plan/);
  assert.match(result,/Plan · 规划/);
  const state=()=>sm.getBranch().findLast(e=>e.customType==='pi-plan-build-state')?.data;
  const localMode=()=>state()?.selectedMode;
  async function wait(ready) {
    const deadline=Date.now()+10000;
    while (!ready()) {
      assert.ok(Date.now()<deadline,'timed out waiting for plan sync');
      await new Promise(r=>setTimeout(r,75));
    }
  }
  await wait(()=>localMode()==='plan');
  assert.equal(localMode(),'plan');
  const probe={type:'tool_call',toolName:'write',toolCallId:'probe',input:{path:path.join(root,'not-the-plan.md'),content:'test'}};
  assert.equal((await local.extensionRunner.emitToolCall(probe))?.block,true);
  assert.match(await send('/plan show'),/Current plan: none/);
  assert.match(await send('/build'),/当前模式：Build/);
  await wait(()=>localMode()==='build');
  assert.equal(localMode(),'build');
  assert.notEqual((await local.extensionRunner.emitToolCall(probe))?.block,true);
  await local.prompt('/plan');
  assert.equal(localMode(),'plan');
  assert.match(await send('/plan list'),/Plan · 规划/);
  assert.match(await send('/plan new'),/New plan/);
  // Let the desktop append its mirrored snapshot before opening the review dialog.
  await wait(()=>state()?.collection.attached===1);
  const session=await runtime.getSession(key);
  assert.equal(modes.get(session),'plan');
  assert.equal(session.messages.filter(m=>m.role==='user').length,1);
  const planFile=path.join(dir,'plans',`${sm.getSessionId()}-001.md`);
  fs.writeFileSync(planFile,'# Test\n\n## Implementation Steps\n1. Test one.\n2. Test two.\n');
  assert.match(await send('/plan show'),/Test two/);
  console.log('Commands, no model turn, card mode, bidirectional mode sync OK');
  const active=await runtime.getSession(key);
  const ctx=active.extensionRunner.createCommandContext();
  const exit=active.extensionRunner.getAllRegisteredTools().find(t=>t.definition.name==='plan_exit').definition;
  let click='继续规划';
  let pages=0, alterPlan=false;
  runtime.askUser=async (k,questions)=>new Promise(resolve=>{
    const rec=registerAsk(k,questions,resolve);
    const card=buildAskCard(rec.askId,questions,rec.answers,'pending',[]);
    if (questions[0].options[0].label==='继续阅读') {
      pages++;
      assert.equal(answerAsk(rec.askId,0,'继续阅读',false,'ou_test').accepted,true);
      return;
    }
    assert.match(JSON.stringify(card),/Test two/);
    assert.doesNotMatch(JSON.stringify(card),/ask_form|Start fresh/);
    assert.equal(answerAsk(rec.askId,0,click,false,'ou_other').accepted,false);
    assert.equal(answerAsk(rec.askId,0,click,true,'ou_test').accepted,false);
    if (alterPlan) fs.appendFileSync(planFile,'\nChanged during review.\n');
    assert.equal(answerAsk(rec.askId,0,click,false,'ou_test').accepted,true);
    assert.equal(answerAsk(rec.askId,0,click,false,'ou_test').accepted,false);
  });
  const before=planHead(active);
  assert.ok(planCurrent(active));
  fs.writeFileSync(planFile,'# Review\n'+ '内容'.repeat(2400)+'\n\n## Implementation Steps\n1. Test one.\n2. Test two.\n');
  const stayed=await exit.execute('stay',{},undefined,undefined,ctx);
  assert.equal(pages,1);
  assert.equal(stayed.details.approved,false);
  assert.equal(modes.get(active),'plan');
  click='批准并在此执行';
  alterPlan=true;
  const stale=await exit.execute('stale',{},undefined,undefined,ctx);
  assert.equal(stale.details.approved,false);
  assert.equal(modes.get(active),'plan');
  alterPlan=false;
  click='分步执行';
  const approved=await exit.execute('call',{},undefined,undefined,ctx);
  assert.equal(approved.details.action,'step-by-step');
  assert.equal(modes.get(active),'build');
  publishPlan(active,key,before);
  const published=active.sessionManager.getBranch();
  assert.equal(remotePlan(published,'p2p:ou_other',sm.getSessionId(),before),undefined);
  assert.equal(remotePlan(published,key,sm.getSessionId(),'other-branch'),undefined);
  await wait(()=>localMode()==='build');
  assert.equal(state().collection.records.at(-1).execution.steps.length,2);
  assert.equal(planCurrent(active),false);
  const paused = await local.extensionRunner.getAllRegisteredTools().find(t=>t.definition.name==='plan_step_control').definition.execute('pause',{action:'pause'});
  assert.equal(paused.details.changed,true);
  assert.match(await send('/plan show'),/Execution: paused/);
  await local.extensionRunner.getAllRegisteredTools().find(t=>t.definition.name==='plan_step_control').definition.execute('cancel',{action:'cancel'});
  await local.prompt('/plan');
  assert.match(await send('/plan show'),/Plan · 规划/);
  click='批准并在此执行';
  const review=await runtime.getSession(key);
  const tool=review.extensionRunner.getAllRegisteredTools().find(t=>t.definition.name==='plan_exit').definition;
  const here=await tool.execute('here',{},undefined,undefined,review.extensionRunner.createCommandContext());
  assert.equal(here.details.approved,true);
  assert.equal(modes.get(review),'build');
  assert.notEqual(here.terminate,true);
  assert.deepEqual(errors,[]);
  console.log('Owner-only approval, paging, stay, replay and changed-plan rejection, real step-by-step state OK');
} finally {
  local?.dispose();
  runtime?.dispose?.();
  process.chdir(orig);
  fs.rmSync(root,{recursive:true,force:true});
}
