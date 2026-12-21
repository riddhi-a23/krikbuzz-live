import test from 'node:test';
import assert from 'node:assert/strict';
import { summary, pointsFor, nextBall } from './core.js';
import { ask } from './ai.js';
const b = o => ({ over: 1, batter: 'Arjun', bowler: 'Cole', runs: 0, extra: null, wicket: false, ...o });
const balls = [b({ runs: 4 }), b({ runs: 1, extra: 'wide' }), b({ wicket: true })];
test('wides do not count as legal balls', () => {
  const s = summary(balls);
  assert.deepEqual([s.runs, s.wickets, s.overs, s.runRate], [5, 1, '0.2', 15]);
});
test('prediction points', () => {
  assert.deepEqual([pointsFor('0-5', 5), pointsFor('6-10', 5), pointsFor('11+', 5)], [10, 3, 0]);
});
test('innings ends at ten wickets', () => {
  assert.equal(nextBall(Array(10).fill(b({ wicket: true })), 1).innings, 2);
});
test('ask answers from data and refuses the rest', async () => {
  assert.equal(await ask('who is the top scorer?', balls), 'Arjun: 4 runs.');
  assert.match(await ask('who will win?', balls), /only answer/);
});
