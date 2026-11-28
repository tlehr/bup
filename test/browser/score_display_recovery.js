'use strict';
/* eslint no-undef: off -- Evaluated callbacks run in the real BUP browser page. */

// Isolated real-browser regression: no live tournament or score endpoint.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '../..');

(async () => {
 const server = http.createServer((req, res) => {
  const filename = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
  if (!filename.startsWith(root + path.sep)) { res.writeHead(403);res.end();return; }
  fs.readFile(filename, (error, data) => {
   if (error) { res.writeHead(404);res.end();return; }
   const types = {'.js':'text/javascript', '.html':'text/html', '.css':'text/css', '.svg':'image/svg+xml'};
   res.setHeader('Content-Type', types[path.extname(filename)] || 'application/octet-stream');res.end(data);
  });
 });
 let browser;
 try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await puppeteer.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome', headless:'new', args:['--no-sandbox', '--disable-dev-shm-usage']});
  const page = await browser.newPage();
  await page.setViewport({width:1024, height:768});
  await page.setRequestInterception(true);
  page.on('request', request => request.url().startsWith('http://127.0.0.1:') || request.url().startsWith('data:') ? request.continue() : request.abort());
  await page.goto('http://127.0.0.1:' + server.address().port + '/bup.html');
  await page.waitForFunction(() => window.state && state.settings);
  await page.evaluate(() => {
   window.__reports = [];window.__sent = 0;
   console.warn = (...args) => __reports.push(args);
   network.send_press = () => { __sent++; };network.match_opened = () => {};
   state.settings.devicemode = 'umpire';state.settings.tablet_mode = 'umpire';state.settings.court_id = 'test-court';
   settings.hide();
   const setup = {match_id:'test-handover', counting:'3x21', scoring_format:calc.scoring_format_from_counting('3x21'), is_doubles:false,
    teams:[{players:[{name:'Test A'}]}, {players:[{name:'Test B'}]}]};
   const presses = [{type:'pick_side',team1_left:true}, {type:'pick_server',team_id:0,player_id:0},
    {type:'pick_receiver',team_id:1,player_id:0}, {type:'love-all'}, {type:'editmode_set-score',score:[7,4],by_side:false}];
   control.start_match(state, setup, presses);
   control.on_press({type:'score',side:'left'});
   window.__before = JSON.stringify({presses:state.presses, score:calc.netscore(state, true), sent:__sent});
   document.querySelector('#score_game_0 .score_left > span').textContent = '7';
  });
  await page.waitForFunction(() => __reports.length === 1, {timeout:5000});
  assert(await page.evaluate(() => document.querySelector('#score_game_0 .score_left > span').textContent === String(state.game.score[0])));
  assert(await page.evaluate(() => __before === JSON.stringify({presses:state.presses, score:calc.netscore(state, true), sent:__sent})));
  assert(await page.evaluate(() => __reports[0][1].repaired && __reports[0][1].match_id === 'test-handover'));
  console.log('PASS: automatic repair after takeover and point, with no score or network mutation');
  assert(await page.evaluate(() => {
   const row = document.querySelector('#score_game_0');render.check_score_display(state);return row === document.querySelector('#score_game_0');
  }));
  console.log('PASS: healthy display retains its DOM');
  assert(await page.evaluate(() => {
   state.ui.editmode_active = true;
   const label = document.querySelector('#score_game_0 .score_left > span');label.textContent = '99';
   render.check_score_display(state);const untouched = label.textContent === '99';state.ui.editmode_active = false;return untouched;
  }));
  assert(await page.evaluate(() => {
   render.hide();render.check_score_display(state);const untouched = document.querySelector('#score_game_0 .score_left > span').textContent === '99';render.show();return untouched;
  }));
  assert(await page.evaluate(() => {
   state.settings.tablet_mode = 'scorecard';render.check_score_display(state);
   const untouched = document.querySelector('#score_game_0 .score_left > span').textContent === '99';state.settings.tablet_mode = 'umpire';return untouched;
  }));
  console.log('PASS: manual editing, hidden game and scorecard are left untouched');
  assert(await page.evaluate(() => {
   document.querySelector('#score_game_0').remove();return render.check_score_display(state) === true && __reports.length === 1;
  }));
  console.log('PASS: missing score row repaired, repeated diagnostics rate-limited');
  assert(await page.evaluate(() => {
   control.on_press({type:'editmode_change-ends'});
   const expected = state.game.score[state.game.team1_left ? 0 : 1];
   document.querySelector('#score_game_0 .score_left > span').textContent = '99';
   return render.check_score_display(state) && document.querySelector('#score_game_0 .score_left > span').textContent === String(expected);
  }));
  console.log('PASS: swapped court sides use the correct team scores');
  assert(await page.evaluate(() => {
   const before = __sent, presses = state.presses.length;
   document.querySelector('#left_score').click();
   return __sent === before + 1 && state.presses.length === presses + 1 &&
    document.querySelector('#score_game_0 .score_left > span').textContent === String(state.game.score[state.game.team1_left ? 0 : 1]);
  }));
  console.log('PASS: the next real scoring button still counts exactly once');
  assert(await page.evaluate(() => {
   const table = document.querySelector('#score_table'), parent = table.parentNode, next = table.nextSibling;
   table.remove();
   const failed = render.check_score_display(state) === false && __reports.at(-1)[1].repaired === false;
   parent.insertBefore(table, next);
   table.querySelector('.score_left > span').textContent = '99';
   return failed && render.check_score_display(state) === true && __reports.at(-1)[1].repaired === true;
  }));
  console.log('PASS: failed repair and subsequent recovery are both diagnosed');

 } finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
 }
})().catch(error => { console.error(error);process.exitCode = 1; });
