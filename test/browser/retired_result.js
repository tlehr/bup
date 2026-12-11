'use strict';
/* eslint no-undef: off -- Evaluated callbacks run in the real BUP browser page. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '../..');

(async () => {
 const server = http.createServer((req, res) => {
  const filename = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
  if (!filename.startsWith(root + path.sep)) {res.writeHead(403);res.end();return;}
  fs.readFile(filename, (error, data) => {
   if (error) {res.writeHead(404);res.end();return;}
   const types = {'.js':'text/javascript', '.html':'text/html', '.css':'text/css', '.svg':'image/svg+xml'};
   res.setHeader('Content-Type', types[path.extname(filename)] || 'application/octet-stream');res.end(data);
  });
 });
 let browser;
 try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await puppeteer.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome', headless:'new', args:['--no-sandbox', '--disable-dev-shm-usage']});
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewport({width:1024, height:768});
  await page.setRequestInterception(true);
  page.on('request', request => request.url().startsWith('http://127.0.0.1:') || request.url().startsWith('data:') ? request.continue() : request.abort());
  await page.goto('http://127.0.0.1:' + server.address().port + '/bup.html');
  await page.waitForFunction(() => window.state && state.settings);
  const initial = await page.evaluate(() => {
   network.send_press = s => {window.__lastSentPresses = JSON.parse(JSON.stringify(s.presses));};
   network.match_opened = () => {};
   Object.assign(state.settings, {devicemode:'umpire', tablet_mode:'umpire', court_id:'test-court', language:'de'});
   i18n.update_state(state, 'de');settings.hide();
   const setup = {match_id:'retired-browser-test', event_name:'HE', match_name:'Finale', counting:'3x21',
    scoring_format:calc.scoring_format_from_counting('3x21'), is_doubles:false,
    teams:[{players:[{name:'A'}]}, {players:[{name:'B'}]}]};
   const presses = [{type:'pick_side', team1_left:true}, {type:'pick_server', team_id:0, player_id:0},
    {type:'pick_receiver', team_id:1, player_id:0}, {type:'love-all'}, {type:'editmode_set-score', score:[3, 6], by_side:false}];
   control.start_match(state, setup, presses);
   control.on_press({type:'retired', team_id:0, player_id:0});
   return {dialog:document.querySelector('#postmatch-confirm-dialog').innerText,
    points:state.game.score, score:Array.from(document.querySelectorAll('#score_game_0 .score > span'), node => node.textContent)};
  });
  assert(initial.dialog.includes('A hat aufgegeben.'));
  assert(initial.dialog.includes('Das Spiel wurde gewonnen von\nB 6-3'));
  assert.deepStrictEqual(initial.points, [3, 6]);
  assert.deepStrictEqual(initial.score, ['3', '6']);
  console.log('PASS: retirement confirmation keeps the reached points and names B as winner');
  const overview = await page.evaluate(() => {
   const setup = state.setup;
   document.querySelector('#postmatch-confirm-dialog button').click();
   const result = calc.remote_state({}, setup, __lastSentPresses);
   const match = {setup, presses:__lastSentPresses, score_status:'retired', score_status_network_score:[[3, 6]], team1_won:false};
   const event = {event_name:'Test', editable:false, staticnet_message:'none', matches:[match]};
   eventutils.set_metadata(event);
   window.__retiredEvent = event;
   network.ui_install_staticnet(state, staticnet(event));
   return {confirmed:result.match.finish_confirmed, text:document.querySelector('.setup_network_match_score').textContent,
    transport:match.network_score, presses:__lastSentPresses.length};
  });
  assert.strictEqual(overview.confirmed, true);
  assert.strictEqual(overview.text, 'B: 6:3 (Aufgabe)');
  assert.deepStrictEqual(overview.transport, [[3, 21], [0, 21]]);
  console.log('PASS: confirmed match overview displays B: 6:3 (Aufgabe) without artificial games');
  const reopened = await page.evaluate(() => {
   const match = __retiredEvent.matches[0];
   control.stop_match(state);
   network.enter_match(match);
   return {score:state.game.score, winner:state.match.team1_won, confirmed:state.match.finish_confirmed,
    presses:state.presses.length, text:pronunciation.pronounce(state)};
  });
  assert.deepStrictEqual(reopened.score, [3, 6]);
  assert.strictEqual(reopened.winner, false);
  assert.strictEqual(reopened.confirmed, true);
  assert.strictEqual(reopened.presses, overview.presses);
  assert(reopened.text.includes('aufgegeben'));
  assert(reopened.text.includes('B 6-3'));
  console.log('PASS: reopening preserves retirement, winner, points and history');
  const imported = await page.evaluate(() => {
   control.stop_match(state);
   const match = {setup:{...__retiredEvent.matches[0].setup, match_id:'imported-retirement'},
    score_status:'retired', score_status_network_score:[[3, 6]], team1_won:false, network_score:[[3, 6]]};
   const event = {event_name:'Test', editable:false, staticnet_message:'none', matches:[match]};
   network.ui_install_staticnet(state, staticnet(event));
   document.querySelector('.setup_network_match').click();
   return {overview:document.querySelector('.setup_network_match_score').textContent, text:document.body.innerText};
  });
  assert.strictEqual(imported.overview, 'B: 6:3 (Aufgabe)');
  assert(imported.text.includes('bereits beendet (B: 6:3 (Aufgabe))'));
  assert(!imported.text.includes('Spiel bei 3-6 fortsetzen'));
  console.log('PASS: imported retirement is finished even with an incomplete score and no press history');
  assert.deepStrictEqual(errors, []);
 } finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
 }
})().catch(error => {console.error(error);process.exitCode = 1;});
