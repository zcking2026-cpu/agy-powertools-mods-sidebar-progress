import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createStepReader,
  normalizeNativeSteps,
  parseChecklistMarkdown
} from '../src/step-reader.mjs';

function mkAppDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-step-'));
}

function writeBrainFile(appDataDir, cid, relPath, content) {
  const full = path.join(appDataDir, 'brain', cid, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

test('normalizeNativeSteps counts done ONLY in numerator and separates skipped', () => {
  const res = normalizeNativeSteps([
    { title: 'Step 1', status: 'done' },
    { title: 'Step 2', status: 'done' },
    { title: 'Step 3', status: 'skipped' },
    { title: 'Step 4', status: 'in_progress' },
    { title: 'Step 5', status: 'pending' }
  ]);
  assert.equal(res.completedSteps, 2);
  assert.equal(res.skippedSteps, 1);
  assert.equal(res.totalSteps, 5);
  assert.equal(res.remainingSteps, 2);
  assert.equal(res.hasFailedStep, false);
  assert.equal(res.currentStepIndex, 4);
  assert.equal(res.currentStepTitle, 'Step 4');

  // F-011: Exact native 'done' only — completion aliases do NOT inflate numerator
  const strict = normalizeNativeSteps([
    { title: 'Exact done', status: 'done' },
    { title: 'Alias completed', status: 'completed' },
    { title: 'Alias complete', status: 'complete' }
  ]);
  assert.equal(strict.completedSteps, 1);
  assert.equal(strict.totalSteps, 3);
  assert.equal(strict.remainingSteps, 2);
});

test('parseChecklistMarkdown counts leaf checkboxes only', () => {
  const md = [
    '- [ ] Parent task',
    '  - [x] Child done',
    '  - [/] Child running',
    '  - [ ] Child pending',
    '- [x] Standalone done'
  ].join('\n');
  const items = parseChecklistMarkdown(md);
  assert.equal(items.length, 4);
  assert.equal(items.filter((i) => i.status === 'done').length, 2);
  assert.equal(items.filter((i) => i.status === 'in_progress').length, 1);
  assert.equal(items.filter((i) => i.status === 'pending').length, 1);
});

test('reads single transcript.jsonl latest update_steps and trailing unrecovered error', () => {
  const appDir = mkAppDir();
  try {
    const cid = 'conv-single-1';
    const lines = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'update_steps', args: { steps: JSON.stringify([{ title: 'A', status: 'in_progress' }, { title: 'B', status: 'pending' }]) } }]
      }),
      JSON.stringify({
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'update_steps', args: { steps: [{ title: 'A', status: 'done' }, { title: 'B', status: 'failed' }] } }]
      }),
      JSON.stringify({
        step_index: 3,
        type: 'ERROR_MESSAGE',
        content: 'Upstream 503 overloaded'
      })
    ].join('\n') + '\n';
    writeBrainFile(appDir, cid, '.system_generated/logs/transcript.jsonl', lines);

    const reader = createStepReader({ appDataDir: appDir });
    const res = reader.readConversationSteps(cid);
    assert.equal(res.scanStatus, 'found');
    assert.equal(res.source, 'update_steps');
    assert.equal(res.completedSteps, 1);
    assert.equal(res.totalSteps, 2);
    assert.equal(res.hasFailedStep, true);
    assert.equal(res.currentStepIndex, 2);
    assert.equal(res.trailingError.hasError, true);
    assert.match(res.trailingError.message, /503/);

    // Subsequent valid planner response clears trailingError
    fs.appendFileSync(
      path.join(appDir, 'brain', cid, '.system_generated/logs/transcript.jsonl'),
      JSON.stringify({ step_index: 4, type: 'PLANNER_RESPONSE', content: 'Recovered and completed.' }) + '\n',
      'utf8'
    );
    const res2 = reader.readConversationSteps(cid);
    assert.equal(res2.trailingError.hasError, false);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('multi-chunk reverse scan tolerates truncated tail and preserves cached steps on budget_exhausted', () => {
  const appDir = mkAppDir();
  try {
    const cid = 'conv-chunks-1';
    writeBrainFile(
      appDir,
      cid,
      '.system_generated/logs/chunks/transcript/00000000.jsonl',
      JSON.stringify({
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{
          name: 'update_steps',
          args: {
            steps: JSON.stringify([
              { title: 'S1', status: 'done' },
              { title: 'S2', status: 'done' },
              { title: 'S3', status: 'done' },
              { title: 'S4', status: 'in_progress' },
              { title: 'S5', status: 'pending' }
            ])
          }
        }]
      }) + '\n{"truncated_line": true'
    );

    const reader = createStepReader({ appDataDir: appDir, defaultMaxChunks: 8, deepMaxChunks: 24 });
    const initial = reader.readConversationSteps(cid);
    assert.equal(initial.scanStatus, 'found');
    assert.equal(initial.completedSteps, 3);
    assert.equal(initial.totalSteps, 5);
    assert.equal(initial.staleSteps, false);

    // Append 9 noisy chunks without update_steps so default 8-chunk tail scan hits budget
    for (let i = 1; i <= 9; i++) {
      const name = String(i).padStart(8, '0') + '.jsonl';
      writeBrainFile(
        appDir,
        cid,
        `.system_generated/logs/chunks/transcript/${name}`,
        JSON.stringify({ step_index: 10 + i, type: 'TOOL_RESULT', content: 'noisy log ' + i }) + '\n'
      );
    }

    const budgeted = reader.readConversationSteps(cid);
    assert.equal(budgeted.scanStatus, 'budget_exhausted');
    assert.equal(budgeted.completedSteps, 3);
    assert.equal(budgeted.totalSteps, 5);
    assert.equal(budgeted.staleSteps, true);

    // Deep scan recovers full chunk 00000000.jsonl cleanly
    const deepRes = reader.readConversationSteps(cid, { deep: true });
    assert.equal(deepRes.scanStatus, 'found');
    assert.equal(deepRes.completedSteps, 3);
    assert.equal(deepRes.totalSteps, 5);
    assert.equal(deepRes.staleSteps, false);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('task.md fallback respects mtime precedence and rejects invalid conversationId', () => {
  const appDir = mkAppDir();
  try {
    const cid = 'conv-taskmd-1';
    const taskPath = writeBrainFile(appDir, cid, 'task.md', '- [x] A\n- [ ] B\n- [ ] C\n');
    const reader = createStepReader({ appDataDir: appDir });

    const r1 = reader.readConversationSteps(cid);
    assert.equal(r1.scanStatus, 'found');
    assert.equal(r1.source, 'task.md');
    assert.equal(r1.completedSteps, 1);
    assert.equal(r1.totalSteps, 3);

    // Newer update_steps wins over older task.md
    const older = new Date(Date.now() - 60_000);
    fs.utimesSync(taskPath, older, older);
    writeBrainFile(
      appDir,
      cid,
      '.system_generated/logs/transcript.jsonl',
      JSON.stringify({
        step_index: 5,
        created_at: new Date().toISOString(),
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'update_steps', args: { steps: [{ title: 'X', status: 'done' }, { title: 'Y', status: 'done' }] } }]
      }) + '\n'
    );
    const r2 = reader.readConversationSteps(cid);
    assert.equal(r2.source, 'update_steps');
    assert.equal(r2.completedSteps, 2);
    assert.equal(r2.totalSteps, 2);

    // Path traversal rejected
    const bad = reader.readConversationSteps('../escape');
    assert.equal(bad.scanStatus, 'missing');
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('older task.md does not discard cached native progress on budget_exhausted, and deep scan runs at most once per unchanged stamp', async () => {
  const appDir = mkAppDir();
  try {
    const cid = 'conv-budget-md';
    // Older task.md has 1/2
    const taskPath = writeBrainFile(appDir, cid, 'task.md', '- [x] Old A\n- [ ] Old B\n');
    const oldTime = new Date(Date.now() - 120_000);
    fs.utimesSync(taskPath, oldTime, oldTime);

    // Native chunk 0 has 3/5
    writeBrainFile(
      appDir,
      cid,
      '.system_generated/logs/chunks/transcript/00000000.jsonl',
      JSON.stringify({
        step_index: 1,
        created_at: new Date().toISOString(),
        type: 'PLANNER_RESPONSE',
        tool_calls: [{
          name: 'update_steps',
          args: {
            steps: [
              { title: 'N1', status: 'done' },
              { title: 'N2', status: 'done' },
              { title: 'N3', status: 'done' },
              { title: 'N4', status: 'in_progress' },
              { title: 'N5', status: 'pending' }
            ]
          }
        }]
      }) + '\n'
    );

    const reader = createStepReader({ appDataDir: appDir, defaultMaxChunks: 2, deepMaxChunks: 4 });
    const r0 = reader.readConversationSteps(cid);
    assert.equal(r0.scanStatus, 'found');
    assert.equal(r0.completedSteps, 3);
    assert.equal(r0.totalSteps, 5);

    // Add 3 noisy chunks -> exceeds defaultMaxChunks (2) but within deepMaxChunks (4)
    for (let i = 1; i <= 3; i++) {
      writeBrainFile(
        appDir,
        cid,
        `.system_generated/logs/chunks/transcript/${String(i).padStart(8, '0')}.jsonl`,
        JSON.stringify({ step_index: 10 + i, type: 'TOOL_RESULT', content: 'noise ' + i }) + '\n'
      );
    }

    // Shallow scan hits budget: MUST preserve cached native 3/5 as stale and keep scanStatus=budget_exhausted (NOT replace with task.md 1/2!)
    const rShallow = reader.readConversationSteps(cid);
    assert.equal(rShallow.scanStatus, 'budget_exhausted');
    assert.equal(rShallow.staleSteps, true);
    assert.equal(rShallow.completedSteps, 3);
    assert.equal(rShallow.totalSteps, 5);
    assert.equal(rShallow.deepAttempted, false);

    // Bounded deep continuation recovers chunk 00000000.jsonl
    let deepCallbacks = 0;
    const scheduled = reader.scheduleDeepScan(cid, () => { deepCallbacks++; });
    assert.equal(scheduled, true);
    await new Promise((r) => setImmediate(r));
    assert.equal(deepCallbacks, 1);
    const rAfterDeep = reader.readConversationSteps(cid);
    assert.equal(rAfterDeep.scanStatus, 'found');
    assert.equal(rAfterDeep.staleSteps, false);
    assert.equal(rAfterDeep.completedSteps, 3);
    assert.equal(rAfterDeep.totalSteps, 5);

    // Now push update_steps beyond EVEN deepMaxChunks (4) -> deep scan runs ONCE per unchanged stamp and does NOT loop
    for (let i = 4; i <= 6; i++) {
      writeBrainFile(
        appDir,
        cid,
        `.system_generated/logs/chunks/transcript/${String(i).padStart(8, '0')}.jsonl`,
        JSON.stringify({ step_index: 20 + i, type: 'TOOL_RESULT', content: 'deep noise ' + i }) + '\n'
      );
    }
    const rBeyond = reader.readConversationSteps(cid);
    assert.equal(rBeyond.scanStatus, 'budget_exhausted');
    assert.equal(rBeyond.deepAttempted, false);

    let loopCallbacks = 0;
    assert.equal(reader.scheduleDeepScan(cid, () => { loopCallbacks++; }), true);
    // Duplicate schedule while pending is suppressed
    assert.equal(reader.scheduleDeepScan(cid, () => { loopCallbacks++; }), false);
    await new Promise((r) => setImmediate(r));
    // Result did not change (still budget_exhausted with cached 3/5), so callback is NOT fired in a loop
    assert.equal(loopCallbacks, 0);
    const rAfterDeepExhaust = reader.readConversationSteps(cid);
    assert.equal(rAfterDeepExhaust.deepAttempted, true);
    // Further scheduleDeepScan for the same unchanged stamp is strictly rejected
    assert.equal(reader.scheduleDeepScan(cid, () => { loopCallbacks++; }), false);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('hasCompletionEvidence distinguishes final planner reply from user-only or tool-output transcripts', () => {
  const appDir = mkAppDir();
  try {
    const cidIncomplete = 'conv-incomplete-tail';
    writeBrainFile(
      appDir,
      cidIncomplete,
      '.system_generated/logs/transcript.jsonl',
      [
        JSON.stringify({ step_index: 1, type: 'USER_REQUEST', content: 'Please check X' }),
        JSON.stringify({ step_index: 2, type: 'TOOL_RESULT', content: 'partial output' })
      ].join('\n') + '\n'
    );
    const reader = createStepReader({ appDataDir: appDir });
    const resInc = reader.readConversationSteps(cidIncomplete);
    assert.equal(resInc.scanStatus, 'confirmed_none');
    assert.equal(resInc.hasCompletionEvidence, false);

    const cidComplete = 'conv-complete-reply';
    writeBrainFile(
      appDir,
      cidComplete,
      '.system_generated/logs/transcript.jsonl',
      [
        JSON.stringify({ step_index: 1, type: 'USER_REQUEST', content: 'What is 2+2?' }),
        JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', content: 'It is 4.' })
      ].join('\n') + '\n'
    );
    const resDone = reader.readConversationSteps(cidComplete);
    assert.equal(resDone.scanStatus, 'confirmed_none');
    assert.equal(resDone.hasCompletionEvidence, true);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('shallow cache eviction preserves completed deep scan results and prevents refresh loops (F-006)', async () => {
  const appDir = mkAppDir();
  try {
    // 1. Conversation whose update_steps is within deepMaxChunks=2 but outside defaultMaxChunks=1
    const cidRecovered = 'conv-deep-recovered';
    writeBrainFile(
      appDir,
      cidRecovered,
      '.system_generated/logs/chunks/transcript/00000000.jsonl',
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'update_steps', args: { steps: [{ title: 'A', status: 'done' }, { title: 'B', status: 'pending' }] } }]
      }) + '\n'
    );
    writeBrainFile(
      appDir,
      cidRecovered,
      '.system_generated/logs/chunks/transcript/00000001.jsonl',
      JSON.stringify({ step_index: 2, type: 'TOOL_RESULT', content: 'noise' }) + '\n'
    );

    // 2. Conversation that exhausts EVEN deepMaxChunks=2
    const cidExhausted = 'conv-deep-exhausted';
    for (let i = 0; i < 4; i++) {
      writeBrainFile(
        appDir,
        cidExhausted,
        `.system_generated/logs/chunks/transcript/${String(i).padStart(8, '0')}.jsonl`,
        JSON.stringify({ step_index: i + 1, type: 'TOOL_RESULT', content: 'deep noise ' + i }) + '\n'
      );
    }

    // 3. Extra conversations to force eviction from a tiny shallow cache (maxCacheEntries: 2)
    for (let k = 1; k <= 3; k++) {
      writeBrainFile(
        appDir,
        `conv-evictor-${k}`,
        '.system_generated/logs/transcript.jsonl',
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'ok ' + k }) + '\n'
      );
    }

    const reader = createStepReader({ appDataDir: appDir, maxCacheEntries: 2, defaultMaxChunks: 1, deepMaxChunks: 2 });

    // Initial shallow scans -> both hit budget
    assert.equal(reader.readConversationSteps(cidRecovered).scanStatus, 'budget_exhausted');
    assert.equal(reader.readConversationSteps(cidExhausted).scanStatus, 'budget_exhausted');

    let recoveredCb = 0;
    let exhaustedCb = 0;
    assert.equal(reader.scheduleDeepScan(cidRecovered, () => { recoveredCb++; }), true);
    assert.equal(reader.scheduleDeepScan(cidExhausted, () => { exhaustedCb++; }), true);
    await new Promise((r) => setImmediate(r));
    assert.equal(recoveredCb, 1);
    assert.equal(exhaustedCb, 0);

    // Evict both entries from shallow cache by reading 3 unrelated conversations
    for (let k = 1; k <= 3; k++) {
      reader.readConversationSteps(`conv-evictor-${k}`);
    }

    // Re-reading after shallow eviction MUST retain recovered deep result & completed deepAttempted flag without restarting deep scans!
    const afterEvictRec = reader.readConversationSteps(cidRecovered);
    assert.equal(afterEvictRec.scanStatus, 'found');
    assert.equal(afterEvictRec.completedSteps, 1);
    assert.equal(afterEvictRec.totalSteps, 2);
    assert.equal(afterEvictRec.deepAttempted, true);
    assert.equal(reader.scheduleDeepScan(cidRecovered, () => { recoveredCb++; }), false);

    const afterEvictEx = reader.readConversationSteps(cidExhausted);
    assert.equal(afterEvictEx.scanStatus, 'budget_exhausted');
    assert.equal(afterEvictEx.deepAttempted, true);
    assert.equal(reader.scheduleDeepScan(cidExhausted, () => { exhaustedCb++; }), false);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('malformed recent update_steps record does not hide earlier valid checklist (F-010)', () => {
  const appDir = mkAppDir();
  try {
    const cid = 'conv-malformed-recent';
    const lines = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'update_steps', args: { steps: [{ title: 'Valid 1', status: 'done' }, { title: 'Valid 2', status: 'pending' }] } }]
      }),
      JSON.stringify({
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'update_steps', args: { steps: [{ title: '' }, { nope: true }] } }]
      })
    ].join('\n') + '\n';
    writeBrainFile(appDir, cid, '.system_generated/logs/transcript.jsonl', lines);

    const reader = createStepReader({ appDataDir: appDir });
    const res = reader.readConversationSteps(cid);
    assert.equal(res.scanStatus, 'found');
    assert.equal(res.completedSteps, 1);
    assert.equal(res.totalSteps, 2);
    assert.equal(res.currentStepTitle, 'Valid 2');
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});
