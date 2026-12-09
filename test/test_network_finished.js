'use strict';

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const calc = require('../js/calc');
const pronunciation = require('../js/pronunciation');
const i18n = require('../js/i18n');

function finishedChecker() {
 const errors = [], source = fs.readFileSync(require.resolve('../js/network'), 'utf8').split('/*@DEV*/')[0];
 // Expose the private result helpers only in the VM, without changing the
 // application's public API or replacing any of its calculation logic.
 const context = {calc, pronunciation, report_problem:{silent_error:message => errors.push(message)}};
 vm.runInNewContext(source.replace('return {\n\tcalc_team0_left:', 'return {\n test_finished: _match_finished,\n test_score: _match_score_text,\n\tcalc_team0_left:'), context);
 return {finished:context.network.test_finished, score:context.network.test_score, errors};
}

describe('Network retired result display', function() {
 const setup = {counting:'3x21', is_doubles:false, teams:[{players:[{name:'A'}]}, {players:[{name:'B'}]}]};
 const language = {};i18n.update_state(language, 'de');
 function match(team, score, previous = [], status = 'retired') {
  const presses = [{type:'pick_side', team1_left:true}, {type:'pick_server', team_id:0, player_id:0},
   {type:'pick_receiver', team_id:1, player_id:0}, {type:'love-all'}];
  if (previous.length) presses.push({type:'editmode_set-finished_games', scores:previous, by_side:false});
  presses.push({type:'editmode_set-score', score, by_side:false}, {type:status, team_id:team, player_id:0}, {type:'postmatch-confirm'});
  const state = calc.remote_state({}, setup, presses);
  return {setup, presses, network_score:calc.netscore(state, true)};
 }
 it('shows the actual 6:3 result for B after A retires at 3:6', function() {
  const game = match(0, [3, 6]), before = JSON.stringify(game);
  assert.strictEqual(finishedChecker().score(language, game), 'B: 6:3 (Aufgabe)');
  assert.strictEqual(JSON.stringify(game), before);
 });
 it('uses the retiring player to determine the winner even when the winner has fewer points', function() {
  assert.strictEqual(finishedChecker().score(language, match(1, [3, 6])), 'A: 3:6 (Aufgabe)');
 });
 it('keeps completed games and the reached score without adding artificial games', function() {
  const game = match(0, [3, 6], [[21, 15]]);
  game.presses_json = JSON.stringify(game.presses);delete game.presses;
  assert.strictEqual(finishedChecker().score(language, game), 'B: 15:21 6:3 (Aufgabe)');
 });
 it('keeps a zero-zero score when a player retires before the first point', function() {
  assert.strictEqual(finishedChecker().score(language, match(0, [0, 0])), 'B: 0:0 (Aufgabe)');
 });
 it('uses the explicit status, reached score and winner when press history is unavailable', function() {
  const game = {setup, score_status:'retired', score_status_network_score:[[3, 6]], team1_won:false, network_score:[[3, 21], [0, 21]]};
  assert.strictEqual(finishedChecker().score(language, game), 'B: 6:3 (Aufgabe)');
  assert.strictEqual(finishedChecker().finished(game), true);
 });
 it('displays corrected reached points supplied by BTS even when the original history is unchanged', function() {
  const game = match(0, [3, 6]);
  Object.assign(game, {score_status:'retired', score_status_network_score:[[4, 6]], team1_won:false});
  assert.strictEqual(finishedChecker().score(language, game), 'B: 6:4 (Aufgabe)');
 });
 it('also retains actual points after disqualification', function() {
  assert.strictEqual(finishedChecker().score(language, match(0, [3, 6], [], 'disqualified')), 'B: 6:3 (Disqualifikation)');
 });
 it('does not show an undone retirement as a final result', function() {
  const game = match(0, [3, 6]);game.presses.pop();game.presses.push({type:'undo'});
  game.score_status = 'retired';game.network_score = [[3, 6]];
  assert.strictEqual(finishedChecker().score(language, game), '3-6');
 });
 it('preserves the regular score display for normally completed matches', function() {
  assert.strictEqual(finishedChecker().score(language, {setup, network_score:[[21, 17], [21, 19]]}), '21-17 21-19');
 });
});

describe('Network match completion labels', function() {
 it('does not recalculate incomplete legacy court summaries on every refresh', function() {
  const check = finishedChecker(), match = {setup:{match_id:'legacy-picker'}, network_score:[[21, 15], [21, 17]]};
  for (let i = 0; i < 100; i++) assert.strictEqual(check.finished(match), false);
  assert.deepStrictEqual(check.errors, []);
 });
 it('recognizes explicit finish information even without a scoring format', function() {
  const check = finishedChecker();
  for (const match of [{end_ts:123}, {end_timestamp:123}, {team1_won:false}, {setup:{state:'finished'}}]) {
   assert.strictEqual(check.finished(match), true);
  }
  assert.deepStrictEqual(check.errors, []);
 });
 it('handles missing matches and empty scores without calculation errors', function() {
  const check = finishedChecker();
  for (const match of [null, {}, {setup:{}, network_score:[]}, {network_score:[[1, 0]]}]) assert.strictEqual(check.finished(match), false);
  assert.deepStrictEqual(check.errors, []);
 });
 it('still distinguishes completed and unfinished standard matches', function() {
  const check = finishedChecker(), setup = {counting:'3x21'};
  assert.strictEqual(check.finished({setup, network_score:[[21, 15], [21, 17]]}), true);
  assert.strictEqual(check.finished({setup, network_score:[[21, 15], [7, 8]]}), false);
  assert.deepStrictEqual(check.errors, []);
 });
 it('uses the actual custom format when no named counting scheme exists', function() {
  const check = finishedChecker(), setup = {scoring_format:{numSets:1, set_points:{end_points:9, max_points:9}}};
  assert.strictEqual(check.finished({setup, network_score:[[9, 4]]}), true);
  assert.strictEqual(check.finished({setup, network_score:[[8, 4]]}), false);
  assert.deepStrictEqual(check.errors, []);
 });
 it('continues to report an explicitly invalid counting scheme', function() {
  const check = finishedChecker();
  assert.strictEqual(check.finished({setup:{counting:'invalid-test'}, network_score:[[1, 0]]}), false);
  assert.strictEqual(check.errors.length, 1);
  assert(check.errors[0].includes('Invalid counting scheme invalid-test'));
 });
 it('preserves scoring and finish metadata while converting a court picker into a network event', function() {
  const source = fs.readFileSync(require.resolve('../js/btsh'), 'utf8');
  const converter = source.match(/function _v2_picker_state_to_event\(msg\) \{[\s\S]*?\n\t\}/)[0];
  const match = {id:'picker',status:'finished',end_ts:123,team1_won:false,score_status:'retired',score_status_network_score:[[3, 6]],network_score:[[9, 4]],setup:{scoring_format:{numSets:1,set_points:{end_points:9,max_points:9}}}};
  const event = vm.runInNewContext('(' + converter + ')(message)', {message:{courts:[{court_id:'court-1',match}]}});
  assert.strictEqual(event.matches[0].setup.state, 'finished');
  assert.strictEqual(event.matches[0].end_ts, 123);
  assert.strictEqual(event.matches[0].team1_won, false);
  assert.strictEqual(event.matches[0].score_status, 'retired');
  assert.strictEqual(JSON.stringify(event.matches[0].score_status_network_score), '[[3,6]]');
  assert.strictEqual(event.matches[0].setup.scoring_format.numSets, 1);
  assert.strictEqual(finishedChecker().finished(event.matches[0]), true);
 });
 it('accepts corrected reached points, status or winner even when the scoring history is unchanged', function() {
  const source = fs.readFileSync(require.resolve('../js/btsh'), 'utf8');
  const signature = source.match(/function _score_event_signature\(event\) \{[\s\S]*?\n\t\}/)[0];
  const match = {setup:{match_id:'special'}, network_score:[[3, 21], [0, 21]], presses_json:'[]',
   score_status:'retired', score_status_network_score:[[3, 6]], team1_won:false};
  const hash = value => vm.runInNewContext('(' + signature + ')(event)', {event:{matches:[value]}});
  for (const correction of [{score_status_network_score:[[4, 6]]}, {score_status:'disqualified'}, {team1_won:true}]) {
   assert.notStrictEqual(hash({...match, ...correction}), hash(match));
  }
 });
});
