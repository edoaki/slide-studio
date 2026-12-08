import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { Workspace } from '../../packages/core/src/workspace.js';
import { ChatStore } from '../../packages/core/src/chat-store.js';
import { AIStatus } from '../../packages/ai/src/status.js';
import { Providers, type ProviderStatus } from '../../packages/ai/src/providers.js';
import type { ReviewImage } from '../../packages/ai/src/review-scope.js';
import { Workflow, type Check, type Runner, type Round } from '../../packages/ai/src/workflow.js';
class FakeProviders extends Providers {
  override async detectAll(): Promise<ProviderStatus[]> {
    return [{id: 'codex', name: 'Fixture', ok: true, reason: '', message: '', default: 'fixture', models: [{id: 'fixture', name: 'Fixture', efforts: ['medium'], effort: 'medium', context: 100000}]}];
  }
}
function fixture(t: TestContext, runner: Runner, check: () => Promise<Check> = async () => ({errors: [], warnings: []}), images: ReviewImage[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'studio-workflow-'));
  const ws = Workspace.open(join(root, 'workspace')); ws.new_deck('demo', 'topic');
  const status = new AIStatus(new FakeProviders(join(root, 'ai')));
  const store = new ChatStore(ws, {providerOf: key => status.providerOf(key), defaultModel: () => status.cached(ws).default, status: () => status.cached(ws), broadcast() {}});
  const workflow = new Workflow(ws, store, status, {runner, check, reviewContext: async () => images, changed() {}, async saveScript(deck, base, text) {
    assert.equal(createHash('sha256').update(readFileSync(ws.qmd(deck))).digest('hex'), base);
    writeFileSync(ws.qmd(deck), text);
  }});
  t.after(async () => { try { await workflow.close(); } finally { rmSync(root, {recursive: true, force: true}); } });
  const base = () => createHash('sha256').update(readFileSync(ws.qmd('demo'))).digest('hex');
  const send = () => workflow.send('demo', store.state('demo').tabs[0]!.id, {base: base(), items: [{key: 'deck', text: '直してください'}]});
  return {ws, status, store, workflow, base, send};
}
async function settled(round: Round) {
  const deadline = Date.now() + 4000;
  while (['queued', 'run', 'check', 'review'].includes(round.state)) {
    if (Date.now() > deadline) throw Error('workflow did not settle');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
const final = {summary: '完了', results: [{item: 1, ok: true, text: '直しました'}], questions: []};

test('follow-up messages in a busy tab run in order and reuse the conversation', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const f = fixture(t, async (_id, _ws, options) => {
    const message = ['first', 'second', 'third'].find(text => options.prompt.includes(text))!;
    calls.push(message);
    if (message === 'first') {
      options.onEvent({session: 'same-chat'});
      await gate;
    } else assert.equal(options.session, 'same-chat');
    return {final};
  });
  const tab = f.store.state('demo').tabs[0]!;
  tab.ai_roles.review = {enabled: false};
  const send = (text: string) => f.workflow.send('demo', tab.id, {base: f.base(), items: [{key: 'deck', text}]});
  const first = await send('first');
  let second: Round, third: Round;
  try {
    second = await send('second');
    third = await send('third');
    assert.deepEqual([second.state, third.state], ['queued', 'queued']);
  } finally { release(); }
  await settled(third);
  assert.deepEqual(calls, ['first', 'second', 'third']);
  assert.deepEqual([first.state, second.state, third.state], ['done', 'done', 'done']);
  assert.deepEqual(third.overlap, []);
});

test('applying a follow-up interrupts the current edit and uses its partial work and session', async t => {
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let calls = 0;
  const f = fixture(t, async (_id, ws, options) => {
    if (++calls === 1) {
      options.onEvent({session: 'editing'});
      writeFileSync(ws.qmd('demo'), readFileSync(ws.qmd('demo'), 'utf8') + '\n<!-- partial -->\n');
      entered();
      await new Promise<void>((_, reject) => options.signal!.addEventListener('abort', () => reject(Error('stopped')), {once: true}));
    }
    assert.equal(options.session, 'editing');
    assert.match(options.prompt, /赤くして/);
    assert.match(options.prompt, /青に訂正/);
    assert.match(options.prompt, /最新の指示を優先/);
    assert.match(readFileSync(ws.qmd('demo'), 'utf8'), /partial/);
    return {final};
  });
  const tab = f.store.state('demo').tabs[0]!;
  tab.ai_roles.review = {enabled: false};
  const send = (text: string) => f.workflow.send('demo', tab.id, {base: f.base(), items: [{key: 'deck', text}]});
  const original = await send('赤くして');
  await started;
  const discarded = await send('不要な追記');
  const correction = await send('青に訂正');
  await f.workflow.followup('demo', discarded.id, 'discard');
  await f.workflow.followup('demo', correction.id, 'apply');
  await settled(correction);
  assert.deepEqual([original.state, correction.state, calls], ['cancelled', 'done', 2]);
  assert.equal(f.store.state('demo').rounds.some(r => r.id === discarded.id), false);
});

test('continuing an interrupted review checks prior edits without repeating the editor', async t => {
  let edits = 0, reviews = 0;
  const f = fixture(t, async (_id, ws, options) => {
    if (options.role === 'review') {
      if (++reviews === 1) throw Error('review disconnected');
      assert.match(options.prompt, /decks\/demo\/slides.qmd/);
      return {final: {summary: '確認済み', issues: []}};
    }
    edits++;
    writeFileSync(ws.qmd('demo'), readFileSync(ws.qmd('demo'), 'utf8') + '\n<!-- once -->\n');
    return {final};
  });
  const round = await f.send(); await settled(round); assert.equal(round.state, 'error');
  const continued = await f.workflow.continue('demo', round.id, f.base()); await settled(continued);
  assert.equal(continued.state, 'done'); assert.equal(continued.review_only, true);
  assert.equal(edits, 1); assert.equal(reviews, 2); assert.equal(continued.review_ok, true);
});

test('page review ignores a concurrent edit, its diagnostics and a stray reviewer question', async t => {
  const source = '---\ntitle: Demo\ntopic: topic\ntheme: default\n---\n\n## デコーダー {#decoder}\n\n元の説明。\n\n## 評価 {#evaluation}\n\n128本の経路。\n';
  const image = (page: string, index: number) => ({page, sourcePage: index, slide: index + 1, step: 1, image: page + '.png'});
  let edits = 0;
  const f = fixture(t, async (_id, ws, options) => {
    if (options.role === 'review') {
      const data = JSON.parse(options.prompt.split('\n').at(-1)!);
      assert.deepEqual(data.pages.map((p: {id: string}) => p.id), ['decoder']);
      assert.equal(data.source, 'decks/demo/slides.qmd');
      assert.ok(options.prompt.includes(data.source + ' の先行ページと対象ページの表示順'));
      assert.deepEqual(data.baseline.pages.map((p: {id: string}) => p.id), ['decoder']);
      assert.match(data.pages[0].text, /新しい説明/);
      assert.match(data.baseline.pages[0].text, /元の説明/);
      assert.doesNotMatch(options.prompt, /128本の経路|短縮した説明/);
      assert.match(readFileSync(data.baseline.path, 'utf8'), /短縮した説明/);
      assert.deepEqual(data.visual.map((i: ReviewImage) => i.image), ['decoder.png']);
      assert.deepEqual(data.check.errors, []);
      assert.deepEqual(data.check.warnings, []);
      return {final: {summary: '評価の確認が必要です', issues: [
        {affected_key: 'evaluation', target: '評価', message: '【要判断】意図した変更ですか', suggestion: '元に戻す'},
        {affected_key: 'evaluation', target: '評価', message: '説明を戻す', suggestion: '128本を再掲する'},
      ]}};
    }
    edits++;
    const ai = source.replace('元の説明', '新しい説明'), concurrent = ai.replace('128本の経路', '短縮した説明');
    writeFileSync(ws.qmd('demo'), ai);
    await f.workflow.userSaved('demo', ai, concurrent);
    writeFileSync(ws.qmd('demo'), concurrent);
    return {final};
  }, async () => ({
    errors: edits ? [{kind: 'layout', page_id: 'evaluation', message: 'はみ出し'}] : [],
    warnings: [{page: 1, message: '余白'}],
  }), [image('decoder', 0), image('evaluation', 1)]);
  writeFileSync(f.ws.qmd('demo'), source);
  const round = await f.workflow.send('demo', f.store.state('demo').tabs[0]!.id, {
    base: f.base(), items: [{key: 'decoder', text: '説明を更新'}],
  });
  await settled(round);
  assert.equal(round.state, 'done', round.error ?? undefined);
  assert.equal(edits, 1);
  assert.deepEqual(round.agents.at(-1)?.issues, []);
  assert.doesNotMatch(round.agents.at(-1)!.summary, /評価/);
  assert.match(readFileSync(f.ws.qmd('demo'), 'utf8'), /短縮した説明/);
});

test('a requested figure retains its page checks and a decision affecting that figure', async t => {
  const key = 'fig:topic/example';
  let edits = 0;
  const f = fixture(t, async (_id, ws, options) => {
    if (options.role === 'review') {
      const data = JSON.parse(options.prompt.split('\n').at(-1)!);
      assert.deepEqual(data.pages.map((p: {id: string}) => p.id), ['decoder']);
      return {final: {summary: '要確認', issues: [{affected_key: key, target: '図', message: '【要判断】どちらの定義を使いますか', suggestion: '定義を選ぶ'}]}};
    }
    edits++;
    writeFileSync(ws.qmd('demo'), readFileSync(ws.qmd('demo'), 'utf8') + '\n');
    return {final};
  }, async () => ({errors: edits === 1 ? [{page_id: 'decoder', message: '図のはみ出し'}] : [], warnings: []}));
  writeFileSync(f.ws.qmd('demo'), '---\ntitle: Demo\ntopic: topic\ntheme: default\n---\n\n## Other {#other}\n\n本文\n\n## Decoder {#decoder}\n\n{{< fig topic/example >}}\n');
  const round = await f.workflow.send('demo', f.store.state('demo').tabs[0]!.id, {base: f.base(), items: [{key, text: '図を直す'}]});
  await settled(round);
  assert.equal(edits, 2);
  assert.equal(round.state, 'fail', round.error ?? undefined);
  assert.equal(round.agents.at(-1)?.issues.length, 1);
});

test('one accepted run retains editor, check repair, review repair and final snapshot together', async t => {
  let edits = 0, reviews = 0;
  const f = fixture(t, async (_id, ws, options) => {
    options.onEvent({session: options.role === 'review' ? 'review-session' : 'editor-session'});
    if (options.role === 'review') {
      assert.equal(options.readonly, true);
      return {final: {summary: '確認', issues: ++reviews === 1 ? [{target: 'deck', message: '直す箇所', suggestion: '直す'}] : []}};
    }
    edits++;
    writeFileSync(ws.qmd('demo'), readFileSync(ws.qmd('demo'), 'utf8') + `\n<!-- edit ${edits} -->\n`);
    options.onEvent({step: {id: 'edit', kind: 'file', text: 'slides.qmd'}});
    return {final};
  }, async () => ({errors: edits === 1 ? [{kind: 'layout', message: 'new overflow'}] : [], warnings: []}));
  const round = await f.send(); await settled(round);
  assert.equal(round.state, 'done'); assert.equal(edits, 3); assert.equal(reviews, 2);
  assert.equal((round.fixes as unknown[]).length, 1); assert.equal((round.review_fixes as unknown[]).length, 1);
  assert.ok(round.snapshot); assert.ok(round.files?.modified.includes('decks/demo/slides.qmd'));
  assert.equal(round.agents.length, 5); assert.equal(round.review_ok, true);
  await f.store.flush();
  const saved = JSON.parse(readFileSync(join(f.ws.state, 'chat/demo.json'), 'utf8'));
  assert.equal(saved.rounds[0].state, 'done');
});

test('cancel retains partial edits, persists cancellation, and continuation resumes the same session', async t => {
  let calls = 0;
  const f = fixture(t, async (_id, ws, options) => {
    calls++;
    if (calls === 1) {
      options.onEvent({session: 'kept-session'});
      writeFileSync(ws.qmd('demo'), readFileSync(ws.qmd('demo'), 'utf8') + '\n<!-- partial -->\n');
      await new Promise<void>((_, reject) => options.signal!.addEventListener('abort', () => reject(Error('cancelled')), {once: true}));
    }
    assert.equal(options.session, 'kept-session');
    return {final};
  });
  const tab = f.store.state('demo').tabs[0]!; tab.ai_roles.review = {enabled: false};
  const round = await f.send();
  while (!calls) await new Promise(resolve => setTimeout(resolve, 5));
  await f.workflow.cancel('demo', round.id);
  assert.equal(round.state, 'cancelled'); assert.ok(round.files?.modified.length);
  const next = await f.workflow.continue('demo', round.id, f.base()); await settled(next);
  assert.equal(next.state, 'done'); assert.equal(next.continued_from, round.id);
});

test('stale send leaves drafts intact and talk runs do not acquire an edit lock or snapshot', async t => {
  let release!: () => void;
  const f = fixture(t, async (_id, _ws, options) => {
    assert.equal(options.readonly, true);
    await new Promise<void>(resolve => { release = resolve; });
    return {final: {summary: '回答', questions: []}};
  });
  const tab = f.store.state('demo').tabs[0]!; tab.drafts = {deck: '保存する'};
  await assert.rejects(f.workflow.send('demo', tab.id, {base: 'stale', items: [{key: 'deck', text: '依頼'}]}), /原稿が変わって/);
  assert.deepEqual(tab.drafts, {deck: '保存する'});
  const round = await f.workflow.send('demo', tab.id, {base: f.base(), items: [{key: 'deck', text: '質問'}], talk: true});
  assert.equal(f.store.public('demo').locked, false);
  while (!release) await new Promise(resolve => setTimeout(resolve, 5));
  release(); await settled(round);
  assert.equal(round.snapshot, null); assert.equal(round.summary, '回答');
});

test('a new instruction after cancellation carries prior targets forward in the same tab', async t => {
  let calls=0;
  const f=fixture(t,async(_id,_ws,options)=>{
    if(++calls===1) await new Promise<void>((_,reject)=>options.signal!.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
    assert.match(options.prompt,/直してください/);assert.match(options.prompt,/追加の修正/);
    return {final};
  });
  const tab=f.store.state('demo').tabs[0]!;tab.ai_roles.review={enabled:false};
  const first=await f.send();while(!calls)await new Promise(resolve=>setTimeout(resolve,5));await f.workflow.cancel('demo',first.id);
  const next=await f.workflow.send('demo',tab.id,{base:f.base(),items:[{key:'deck',text:'追加の修正'}]});await settled(next);
  assert.equal(next.state,'done');assert.equal(next.resumed_from,first.id);assert.equal(next.items.length,2);
});

test('speaker script fills only empty visible pages and preserves the rest of the source', async t => {
  let calls = 0;
  const f = fixture(t, async (_id, _ws, options) => {
    calls++;
    assert.equal(options.readonly, true);
    assert.ok(options.outputSchema?.properties);
    assert.match(options.prompt, /"page":2,"title":"図😀"/);
    return {final: {notes: [{page: 2, text: 'この図をご覧ください。\n\n## 説明\n:::'}]}};
  });
  const original = '---\ntitle: 発表\ntopic: topic\n---\n\n::: {.note .presentation-note}\n5分\n:::\n\n## はじめに\n\n::: {.notes}\n手書きの原稿\n:::\n\n## 図😀\n\n結果。\n\n## 予備 {.studio-skip}\n\n資料。\n';
  const path = f.ws.qmd('demo');
  writeFileSync(path, original);
  const generate = () => f.workflow.send('demo', f.store.state('demo').tabs[0]!.id, {base: f.base(), items: [{key: 'deck', text: '/発表原稿\n5分で'}]});
  const round = await generate(); await settled(round);
  assert.equal(round.error, null); assert.equal(round.state, 'done');
  const output = readFileSync(path, 'utf8');
  assert.ok(output.startsWith(original.split('## 予備')[0]!));
  assert.ok(output.endsWith('## 予備 {.studio-skip}\n\n資料。\n'));
  assert.match(output, /この図をご覧ください/);
  const second = await generate(); await settled(second);
  assert.equal(calls, 1); assert.equal(second.state, 'done');
  assert.equal(readFileSync(path, 'utf8'), output);
  await f.workflow.restore('demo', round.id);
  assert.equal(readFileSync(path, 'utf8'), original);
});

test('a natural language script request rejects incomplete output without changing the deck', async t => {
  const f = fixture(t, async (_id, _ws, options) => {
    assert.equal(options.readonly, true);
    return {final: {notes: []}};
  });
  const path = f.ws.qmd('demo');
  writeFileSync(path, '---\ntopic: topic\n---\n\n## 本文\n\n説明。\n');
  const before = readFileSync(path, 'utf8');
  const round = await f.workflow.send('demo', f.store.state('demo').tabs[0]!.id, {
    base: f.base(), items: [{key: 'deck', text: '発表原稿を考えて'}],
  });
  await settled(round);
  assert.equal(round.state, 'error'); assert.match(round.error!, /原稿がそろいません/);
  assert.equal(readFileSync(path, 'utf8'), before);
});
