import assert from 'node:assert/strict';
import {test} from 'node:test';
import {terminalPreview} from '../src/terminal-preview.js';

const minute = 60 * 1000;
const lifetime = 360 * minute;

function fixture() {
  let time = 0;
  let sequence = 0;
  const timers = new Map();
  const preview = terminalPreview({
    now: () => time,
    schedule(callback, delay) {
      timers.set(++sequence, {callback, time: time + delay});
      return sequence;
    },
    unschedule: handle => timers.delete(handle),
  });
  function advance(ms) {
    const end = time + ms;
    while (timers.size) {
      const [id, timer] = [...timers].sort((a, b) => a[1].time - b[1].time)[0];
      if (timer.time > end) break;
      timers.delete(id);
      time = timer.time;
      timer.callback();
    }
    time = end;
  }
  return {preview, advance, jump: ms => { time += ms; }};
}

test('terminal preview streams fixed demo output, records failures and preserves history when cleared', () => {
  const {preview, advance} = fixture();
  const project = {id: 1, root: 'D:\Workspace'};
  preview.start(project);
  assert.equal(preview.session.project.root, project.root);
  assert.equal(preview.session.expiresAt, lifetime);
  assert.equal(preview.run('arbitrary command'), false);
  assert.equal(preview.run('version'), true);
  assert.equal(preview.run('error'), false);
  assert.equal(preview.start(null), false);
  assert.equal(preview.output.length, 1);
  advance(450);
  assert.equal(preview.output.length, 2);
  assert.equal(preview.running, true);
  advance(900);
  assert.equal(preview.history[0].state, 'Completed');
  assert.equal(preview.history[0].directory, project.root);

  preview.run('error');
  advance(900);
  assert.equal(preview.history[0].state, 'Failed');
  assert.ok(preview.output.some(line => line.error && /Demo target/.test(line.text)));
  preview.clear();
  assert.deepEqual(preview.output, []);
  assert.equal(preview.history.length, 2);
  preview.start(null);
  assert.equal(preview.session.state, 'Ready');
  assert.equal(preview.history.length, 2);
});

test('cancellation stops subsequent output and expiry rejects additional work', () => {
  const {preview, advance, jump} = fixture();
  preview.start(null);
  preview.run('version');
  advance(450);
  preview.cancel();
  const outputLength = preview.output.length;
  advance(1000);
  assert.equal(preview.output.length, outputLength);
  assert.equal(preview.history[0].state, 'Cancelled');
  advance(lifetime - 5 * minute - 1450);
  assert.equal(preview.session.warning, true);
  assert.equal(preview.run('version'), true);
  // Emulate a sleeping or backgrounded browser that missed timer callbacks.
  jump(5 * minute);
  preview.sync();
  assert.equal(preview.running, false);
  assert.equal(preview.session.expired, true);
  assert.equal(preview.history[0].state, 'Expired');
  assert.equal(preview.run('version'), false);
  assert.equal(preview.start(null), true);
  assert.equal(preview.session.expired, false);
  preview.run('version');
  preview.reset();
  advance(lifetime);
  assert.equal(preview.session, null);
  assert.equal(preview.running, false);
  assert.deepEqual(preview.output, []);
  assert.deepEqual(preview.history, []);
});
