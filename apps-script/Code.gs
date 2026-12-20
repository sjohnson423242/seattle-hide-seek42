// Seattle Hide and Seek: multi-team game server (Google Apps Script).
// Paste this whole file into Code.gs. Built from src/rules.js, src/server.js and src/sheets.js; edit those, not this.

// Shared question rules for the multi-team app. The same file runs in the browser (shading, records)
// and on the Apps Script server (real answers). Plain JavaScript, no browser or Google APIs.
// Wording and logic are copied from the practice app (practice-app/index.html v6.10).
var RULES = (function () {
 const FT = 0.3048, MI = 1609.344, CLOSE = 100 * FT, ELEV_CLOSE = 10 * FT;
 const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
 const mi = m => m / MI;
 const fmtD = m => m < 1000 * FT ? Math.round(m / FT / 10) * 10 + ' ft' : mi(m).toFixed(mi(m) < 10 ? 2 : 1) + ' mi';
 const SECTOR = {N:'N',NE:'NE',NW:'NW',E:'E',W:'W',S:'S',SW:'SW',SE:'SE',Downtown:'Downtown'};
 const LAND = {north:'North of the Ship Canal', west:'West of the Duwamish (West Seattle side)', middle:'The middle'};
 const MATCH = [
  ['land',3,'set','in the same land area as me: north of the Ship Canal, west of the Duwamish, or the middle', v => LAND[v] || v],
  ['golf',3,'same','nearest public golf course the same as mine'],
  ['bigp',2,'same','nearest big park the same as mine (Discovery, Green Lake, Magnuson, Arboretum, Seward)'],
  ['rr',2,'same','nearest RapidRide stop on the same line as mine (C, D, E, G, H)'],
  ['rt',2,'same','stop served by any route that stops where I am (bus, streetcar, Link or monorail)'],
  ['cd',2,'set','in the same city council district as me', v => 'District ' + v],
  ['sec',2,'same','address sector the same as mine (N, NE, NW, E, W, S, SW, or Downtown)', v => SECTOR[v] || v],
  ['medp',2,'same','nearest medium park the same as mine'],
  ['hosp',2,'same','nearest hospital (24-hour ER) the same as mine'],
  ['link',2,'same','nearest Link station the same as mine'],
  ['lib',2,'same','nearest library the same as mine'],
  ['ar',2,'set','in the same neighborhood area as me (23 areas)'],
  ['sk',1,'same','street the same as mine, ignoring N, S, E and W'],
 ];
 const MEAS = [
  ['link','Link station','link'],['water','the water inside the city (Puget Sound with Elliott Bay, Lake Washington, Lake Union, the Ship Canal, the Duwamish or Green Lake)'],
  ['hosp','hospital','hosp'],['lib','library','lib'],['park','park (any of the 14 big or medium parks)','park'],
  ['needle','the Space Needle'],['bridge','drawbridge','bridge'],['rrstop','RapidRide stop']];
 const BASE = [];
 for (const [k, price, kind, words, fmt] of MATCH) BASE.push({id:'m-'+k, cat:'Matching', price, kind, key:k, fmt,
   text: (kind === 'set' ? 'Is the hiding place ' : "Is the hiding place's ") + words + '?'});
 for (const [k, words, nn] of MEAS) BASE.push({id:'d-'+k, cat:'Measuring', price:2, kind:'measure', key:k, nn,
   text: words.startsWith('the ') ? `Is the hiding place closer to ${words} than I am?` : `Is the hiding place closer to its nearest ${words} than I am to mine?`});
 BASE.push({id:'d-elev', cat:'Measuring', price:2, kind:'elev', text:'Is the hiding place higher or lower than me?'});
 for (const [m, price, label] of [[.25,1,'¼ mile'],[.5,2,'½ mile'],[1,2,'1 mile'],[2,2,'2 miles'],[5,3,'5 miles']])
   BASE.push({id:'r-'+m, cat:'Radar', price, kind:'radar', miles:m, label, text:`Is the hiding place within ${label} of me?`});
 for (const [m, label] of [[.5,'½ mile'],[1,'1 mile'],[2,'2 miles']])
   BASE.push({id:'t-'+m, cat:'Thermometer', price:2, kind:'thermo', miles:m, label, text:`Thermometer, ${label}: I'll travel at least ${label} in a straight line, then ask: am I hotter or colder?`});
 for (const n of [0,1,2]) BASE.push({id:'p-'+n, cat:'Photos', price:3, kind:'photo', n, text:`Photo ${n+1}: show me a street photo taken near the hiding place.`});
 BASE.push({id:'p-trace', cat:'Photos', price:4, kind:'trace', text:'Street trace: show me the street the hiding place is on (500 ft across, north up, no names).'});
 const CATS = ['Matching', 'Measuring', 'Radar', 'Thermometer', 'Photos'];

 // The question list with the host's prices (a price the host left blank keeps the default)
 function catalog(prices) {
  prices = prices || {};
  return BASE.map(q => Object.assign({}, q, {base:q.price, price:(prices[q.id] != null && prices[q.id] !== '' && isFinite(+prices[q.id])) ? Math.max(0, Math.round(+prices[q.id])) : q.price}));
 }

 const LANDS = {north:'north of the Ship Canal', west:'west of the Duwamish (the West Seattle side)', middle:'in the middle'};
 const SUBJ = {golf:'nearest public golf course', bigp:'nearest big park', medp:'nearest medium park', rr:'nearest RapidRide stop line',
  hosp:'nearest hospital', link:'nearest Link station', lib:'nearest library', sec:'address sector'};
 const SAYV = {land:v => LANDS[v] || v, cd:v => 'in District ' + v, ar:v => 'in the ' + v + ' area', sec:v => v === 'Downtown' ? 'Downtown' : v,
  rr:v => 'the ' + v, golf:v => v + (/(Golf|Course)/.test(v) ? '' : ' Golf Course'), bigp:v => v + (/Park/.test(v) ? '' : ' Park'), medp:v => v + (/Park|Preserve/.test(v) ? '' : ' Park')};
 const MEAS_THING = {link:'its nearest Link station', water:'the water', hosp:'its nearest hospital', lib:'its nearest library', park:'its nearest big or medium park',
  needle:'the Space Needle', bridge:'its nearest drawbridge', rrstop:'its nearest RapidRide stop'};
 const orList = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' or ' + a[a.length - 1];

 // t = the asking team's stop record, h = the hiding place's record (from data.json locs).
 // ex.start = thermometer start record; ex.media/ex.photoOrder = the hiding place's photos (server only).
 // quick = only the one-word answer (used to test other possible hiding places for shading).
 function answer(q, t, h, ex, quick) {
  ex = ex || {};
  const r = {q:q.id, cost:q.price};
  if (q.kind === 'same' || q.kind === 'set') {
   // the seeker is in exactly one area; the hiding place counts in every area within 100 ft of it
   const a = q.kind === 'set' && t.one ? [t.one[q.key]] : [].concat(t[q.key]), b = [].concat(h[q.key]);
   const yes = a.some(v => b.includes(v));
   r.word = yes ? 'Yes' : 'No';
   if (quick) return r;
   const f = v => (q.fmt ? q.fmt(v) : v);
   const show = q.key === 'sk' ? (x => x.st) : (x => [].concat(x === t && q.kind === 'set' && t.one ? t.one[q.key] : x[q.key]).map(f).join(' / '));
   r.why = `You: ${show(t)}. Hiding place: ${show(h)}.`;
   const sv = SAYV[q.key] || (v => v), mine = orList(a.map(sv));
   if (q.key === 'sk') r.say = yes ? `Yes: the hiding place is also on ${t.st} (ignoring N, S, E and W).` : `No: the hiding place is not on ${t.st} (ignoring N, S, E and W).`;
   else if (q.kind === 'set') r.say = yes ? `Yes: the hiding place is ${q.key === 'land' && a.length < 2 ? 'also ' : ''}${mine}.` : `No: the hiding place is not ${mine}.`;
   else if (q.key === 'rt') r.say = !a.length ? 'No: no route stops where you are at weekend midday, so nothing can match.' : yes ? `Yes: at least one of your routes (${a.join(', ')}) also stops at the hiding place.` : `No: none of your routes (${a.join(', ')}) stop at the hiding place.`;
   else if (q.key === 'rr') r.say = yes ? `Yes: the hiding place's nearest RapidRide stop is also on ${mine}.` : `No: the hiding place's nearest RapidRide stop is not on ${mine}.`;
   else if (q.key === 'sec') r.say = yes ? `Yes: the hiding place's street is also in the ${mine} sector.` : `No: the hiding place's street is not in the ${mine} sector.`;
   else r.say = yes ? `Yes: the hiding place's ${SUBJ[q.key]} is also ${mine}.` : `No: the hiding place's ${SUBJ[q.key]} is not ${mine}.`;
  } else if (q.kind === 'measure') {
   const a = t.d[q.key], b = h.d[q.key];
   const closer = b <= a + CLOSE;
   r.word = closer ? 'Closer' : 'Farther';
   if (quick) return r;
   const nm = x => q.nn ? (x[q.nn] || (x.nn && x.nn[q.nn]) || '') : '';
   r.why = `You: ${fmtD(a)}${nm(t) ? ' (' + nm(t) + ')' : ''}. Hiding place: ${fmtD(b)}${nm(h) ? ' (' + nm(h) + ')' : ''}.` + (closer && b > a ? ' Within 100 ft, so it goes your way.' : '');
   const yours = nm(t) ? ` Yours is ${nm(t)}, ${fmtD(a)} from you.` : ` You are ${fmtD(a)} away.`;
   if (a < 1) r.say = closer ? `Closer: the hiding place is within 100 ft of ${MEAS_THING[q.key]}.${yours}` : `Farther: the hiding place is more than 100 ft from ${MEAS_THING[q.key]}.${yours}`;
   else r.say = closer ? `Closer: the hiding place is less than ${fmtD(a)} from ${MEAS_THING[q.key]}.${yours} A tie within 100 ft counts as closer.` : `Farther: the hiding place is more than ${fmtD(a)} from ${MEAS_THING[q.key]}.${yours}`;
  } else if (q.kind === 'elev') {
   const higher = h.el >= t.el - ELEV_CLOSE;
   r.word = higher ? 'Higher' : 'Lower';
   if (quick) return r;
   r.why = `You: about ${Math.round(t.el / FT)} ft. Hiding place: about ${Math.round(h.el / FT)} ft.` + (higher && h.el < t.el ? ' Within 10 ft, so it answers higher.' : '');
   r.say = higher ? `Higher: the hiding place is above about ${Math.round(t.el / FT - 10)} ft (your height is about ${Math.round(t.el / FT)} ft; within 10 ft counts as higher).` : `Lower: the hiding place is below about ${Math.round(t.el / FT - 10)} ft (your height is about ${Math.round(t.el / FT)} ft).`;
  } else if (q.kind === 'radar') {
   const d = dist(t, h), yes = d <= q.miles * MI;
   r.word = yes ? 'Yes' : 'No';
   if (quick) return r;
   r.why = `Straight-line distance: ${fmtD(d)}.`;
   r.say = yes ? `Yes: the hiding place is within ${q.label} of ${t.n}.` : `No: the hiding place is more than ${q.label} from ${t.n}.`;
  } else if (q.kind === 'thermo') {
   const st = ex.start, a = dist(st, h), b = dist(t, h), hot = b <= a + CLOSE;
   r.word = hot ? 'Hotter' : 'Colder';
   if (quick) return r;
   r.why = `Started ${fmtD(a)} away at ${st.n}. Now ${fmtD(b)} away.`;
   r.say = hot ? `Hotter: ${t.n} is closer to the hiding place than ${st.n} (${fmtD(dist(st, t))} apart), or within 100 ft.` : `Colder: ${t.n} is farther from the hiding place than ${st.n} (${fmtD(dist(st, t))} apart).`;
  } else if (q.kind === 'photo' || q.kind === 'trace') {
   const m = ex.media || {};
   if (q.kind === 'trace') {
    r.tv = m.tv; r.rot = 0; r.word = 'Street trace';
    r.cap = 'The street the hiding place is on, 250 ft each way from the place (500 ft across), north up. The bar is 100 ft.';
   } else {
    const ph = (m.photos || [])[(ex.photoOrder || [0, 1, 2])[q.n]];
    if (ph) { r.sprite = ph.f; r.k = ph.k; r.n = ph.n; r.credit = ph.c; r.link = ph.u }
    r.word = 'Photo ' + (q.n + 1);
   }
  }
  return r;
 }
 function mediaReady(q, m) {
  m = m || {};
  if (q.kind === 'trace') return !!(m.tv && m.tv.length);
  if (q.kind === 'photo') return (m.photos || []).length > q.n;
  return true;
 }
 return {FT, MI, CLOSE, ELEV_CLOSE, SECTOR, LAND, CATS, dist, mi, fmtD, catalog, answer, mediaReady};
})();

// Game logic for the multi-team app. Runs on the Apps Script server (Code.gs) and in the local test server.
// `store` hides where things are kept (Google Sheet in real use, memory in tests).
// Every rule about coins, questions and declares lives here, so the phones can't change them.
var GAME = (function () {
 const DEFAULTS = {minMin:20, maxMin:0, mpc:4, wrongCost:10, shade:true, asked:true, prices:{}};
 const COLORS = ['#e4572e', '#2e86ab', '#7a9e2e', '#9b5de5', '#f2a900', '#00a6a6'];
 const MAX_TEAMS = 6;
 const nz = (v, d) => v == null ? d : v;

 function blankTeam(id, name) {
  return {id, name, color:COLORS[(id - 1) % COLORS.length], loc:null, path:[], spent:0, asked:0, meters:0, travelMin:0, moves:0, wrong:0,
   used:{}, therm:null, log:[], ev:[], found:false, foundAt:0};
 }
 const score = (t, g) => Math.round(t.travelMin + t.spent * nz((g.settings || DEFAULTS).mpc, 4));
 function fresh() { return {status:'setup', round:0, t0:0, tEnd:0, start:null, settings:JSON.parse(JSON.stringify(DEFAULTS))} }

 function make(store, now) {
  now = now || (() => Date.now());
  const game = () => store.getGame() || fresh();
  const teamsOf = () => store.getTeams() || [];
  const qs = g => RULES.catalog((g.settings || {}).prices);
  const qby = (g, id) => qs(g).find(q => q.id === id);
  function need(cond, msg) { if (!cond) throw new Error(msg) }
  function getTeam(id) { const t = teamsOf().find(t => t.id === +id); need(t, 'No such team. Pick your team again.'); return t }
  function playing(g, t) {
   need(g.status === 'play', g.status === 'over' ? 'The game is over.' : 'The game hasn\u2019t started yet.');
   need(!t.found, 'You already found the hiding place. Waiting for the other teams.');
  }
  function logRow(t, action, detail) { try { store.log([new Date(now()), t ? t.name : 'Host', action, detail || '']) } catch (e) {} }
  const clean = s => String(s == null ? '' : s).trim().slice(0, 30);

  // What one team (or the host, or a team-picker) gets on every refresh
  function view(teamId, host) {
   const g = game(), ts = teamsOf(), over = g.status === 'over';
   const out = {now:now(), game:{status:g.status, round:g.round, t0:g.t0, tEnd:g.tEnd, start:g.start, settings:g.settings},
    teams:ts.map(t => ({id:t.id, name:t.name, color:t.color, asked:t.asked, spent:t.spent, travelMin:t.travelMin, wrong:t.wrong, found:t.found, foundAt:t.foundAt,
      score:score(t, g), moves:t.moves, loc:(host || over) ? t.loc : null, path:over ? t.path : null}))};
   if (over || host === 'peek') { const h = store.getHider(); if (h) out.hider = {idx:h.idx, id:h.id, name:h.name, loc:h.loc} }
   if (teamId) {
    const t = ts.find(t => t.id === +teamId);
    if (t) {
     const open = over || t.found;
     const me = JSON.parse(JSON.stringify(t));
     if (!open) for (const r of me.log) { delete r.why; delete r.link }
     if (t.found && !over) { const h = store.getHider(); if (h) out.hider = {idx:h.idx, id:h.id, name:h.name, loc:h.loc} }
     out.me = me;
    }
   }
   return out;
  }

  const api = {
   poll(teamId) { return view(teamId, false) },
   hostPoll(peek) { return view(null, peek ? 'peek' : true) },

   // Host: team names and settings (only before or after a game)
   hostSetup(arg) {
    const g = game();
    need(g.status !== 'play', 'End the current game first.');
    const names = (arg.teams || []).map(clean).filter(Boolean).slice(0, MAX_TEAMS);
    need(names.length >= 1, 'Add at least one team.');
    const s = Object.assign({}, DEFAULTS, g.settings || {}, arg.settings || {});
    s.minMin = Math.max(0, +s.minMin || 0); s.maxMin = Math.max(0, +s.maxMin || 0); s.mpc = Math.max(0, +s.mpc || 0);
    s.wrongCost = Math.max(0, Math.round(+s.wrongCost || 0)); s.shade = !!s.shade; s.asked = !!s.asked;
    const pr = {}; for (const [k, v] of Object.entries(s.prices || {})) if (v !== '' && v != null && isFinite(+v)) pr[k] = Math.max(0, Math.round(+v));
    s.prices = pr;
    g.settings = s; g.status = 'setup';
    store.setGame(g);
    store.setTeams(names.map((n, i) => blankTeam(i + 1, n)));
    logRow(null, 'Setup', names.length + ' teams: ' + names.join(', '));
    return view(null, true);
   },

   // Host: start. pool = place indices the host's page found in the time range from the start stop.
   hostStart(arg) {
    const g = game(), ts = teamsOf();
    need(g.status !== 'play', 'A game is already running.');
    need(ts.length, 'Set up the teams first.');
    need(Number.isInteger(arg.start) && arg.start >= 0, 'Pick a start stop.');
    const D = store.asset('data.json'), M = store.asset('media.json');
    let pool = (arg.pool || []).filter(i => D.places[i]);
    if (!pool.length) pool = D.places.map((p, i) => i).filter(i => D.places[i].loc !== arg.start);
    const recent = (store.recentHiders(3) || []);
    const fresh_ = pool.filter(i => !recent.includes(D.places[i].id));
    if (fresh_.length) pool = fresh_;
    const idx = pool[Math.floor(Math.random() * pool.length)], p = D.places[idx];
    const media = M[p.id] || {};
    const n = (media.photos || []).length;
    const order = [...Array(n).keys()].sort(() => Math.random() - .5);
    store.setHider({idx, id:p.id, name:p.name, loc:p.loc, rec:D.locs[p.loc], media, photoOrder:order, at:now(), pool:pool.length});
    Object.assign(g, {status:'play', round:(g.round || 0) + 1, t0:now(), tEnd:0, start:arg.start, startName:D.locs[arg.start].n});
    store.setGame(g);
    store.setTeams(ts.map(t => Object.assign(blankTeam(t.id, t.name), {loc:arg.start, path:[arg.start]})));
    logRow(null, 'Start', 'Game ' + g.round + ' from ' + g.startName + ' (' + pool.length + ' possible places)');
    return view(null, true);
   },

   hostEnd() {
    const g = game();
    need(g.status === 'play', 'No game is running.');
    g.status = 'over'; g.tEnd = now(); store.setGame(g);
    const h = store.getHider(), ts = teamsOf();
    store.addHistory({round:g.round, t0:g.t0, tEnd:g.tEnd, start:g.startName, hider:h && h.id, hiderName:h && h.name,
     teams:ts.map(t => ({name:t.name, found:t.found, score:score(t, g), asked:t.asked, coins:t.spent, transitMin:t.travelMin, wrong:t.wrong}))});
    logRow(null, 'End', 'Hiding place was ' + (h ? h.name : '?'));
    return view(null, true);
   },

   hostNew() {
    const g = game();
    need(g.status !== 'play', 'End the current game first.');
    g.status = 'setup'; store.setGame(g);
    store.setTeams(teamsOf().map(t => blankTeam(t.id, t.name)));
    return view(null, true);
   },

   move(teamId, to, min, m, name) {
    const g = game(), t = getTeam(teamId);
    playing(g, t);
    need(Number.isInteger(to) && to >= 0, 'Bad stop.');
    if (to === t.loc) return view(teamId);
    min = Math.max(0, Math.round(+min || 0)); m = Math.max(0, +m || 0);
    t.ev.push({k:'move', at:now(), from:t.loc, to, min, m:Math.round(m)});
    t.meters += m; t.travelMin += min; t.moves++; t.loc = to; t.path.push(to);
    store.setTeam(t);
    logRow(t, 'Move', (name || ('stop ' + to)) + ' (' + min + ' min)');
    return view(teamId);
   },

   // rec = the team's stop record (from data.json), sent by its own page. Honor rule: only your own location.
   ask(teamId, qid, rec) {
    const g = game(), t = getTeam(teamId);
    playing(g, t);
    const q = qby(g, qid); need(q, 'Unknown question.');
    need(!t.used[qid], 'Already asked.');
    need(!t.therm, 'Finish or cancel your thermometer trip first.');
    need(rec && rec.n && isFinite(rec.x), 'Your stop is missing. Reload the page.');
    const h = store.getHider(); need(h, 'No hiding place yet.');
    need(RULES.mediaReady(q, h.media), 'That question isn\u2019t ready for this place. No coins spent.');
    t.used[qid] = true; t.spent += q.price; t.asked++;
    let r;
    if (q.kind === 'thermo') {
     t.therm = {q:qid, start:t.loc, at:now(), rec};
     r = {q:qid, from:t.loc, start:t.loc, at:now(), cost:q.price, word:'Trip open', say:`Move at least ${q.label} in a straight line from ${rec.n}, then read it.`, open:true};
    } else {
     r = Object.assign(RULES.answer(q, rec, h.rec, {media:h.media, photoOrder:h.photoOrder}), {from:t.loc, at:now()});
    }
    t.log.unshift(r);
    store.setTeam(t);
    logRow(t, 'Ask', q.text + ' -> ' + r.word + (r.say ? ' (' + r.say + ')' : ''));
    return view(teamId);
   },

   readTherm(teamId, rec) {
    const g = game(), t = getTeam(teamId);
    playing(g, t);
    need(t.therm, 'No thermometer trip open.');
    const q = qby(g, t.therm.q), st = t.therm.rec;
    need(rec && isFinite(rec.x), 'Your stop is missing. Reload the page.');
    need(RULES.dist(rec, st) >= q.miles * RULES.MI, 'Not far enough yet.');
    const h = store.getHider();
    const i = t.log.findIndex(r => r.open && r.q === t.therm.q), o = i >= 0 ? t.log.splice(i, 1)[0] : null;
    const r = Object.assign(RULES.answer(q, rec, h.rec, {start:st}), {cost:q.price, from:t.loc, start:t.therm.start, at:now(), startAt:o ? o.at : t.therm.at});
    t.log.unshift(r); t.therm = null;
    store.setTeam(t);
    logRow(t, 'Thermometer', q.label + ' -> ' + r.word);
    return view(teamId);
   },

   cancelTherm(teamId) {
    const g = game(), t = getTeam(teamId);
    playing(g, t);
    need(t.therm, 'No thermometer trip open.');
    const i = t.log.findIndex(r => r.open && r.q === t.therm.q), o = i >= 0 ? t.log.splice(i, 1)[0] : {q:t.therm.q, from:t.therm.start, start:t.therm.start, cost:(qby(g, t.therm.q) || {}).price};
    Object.assign(o, {at:now(), startAt:o.at, word:'Trip cancelled', say:'Coins are not refunded.', open:false, cancelled:true});
    t.log.unshift(o); t.therm = null;
    store.setTeam(t);
    logRow(t, 'Thermometer', 'cancelled');
    return view(teamId);
   },

   // A team says it's at the hiding place. placeId comes from its own stop record.
   declare(teamId, placeId, stopName) {
    const g = game(), t = getTeam(teamId);
    playing(g, t);
    const h = store.getHider();
    if (h && placeId && placeId === h.id && t.loc === h.loc) {
     t.found = true; t.foundAt = now();
     t.ev.push({k:'found', at:now(), loc:t.loc});
     store.setTeam(t);
     logRow(t, 'FOUND', h.name + ' · score ' + score(t, g));
     // everyone found: the game ends by itself
     if (teamsOf().every(x => x.found)) api.hostEnd();
    } else {
     const c = nz((g.settings || DEFAULTS).wrongCost, 10);
     t.wrong++; t.spent += c;
     t.ev.push({k:'declare', at:now(), loc:t.loc});
     t.log.unshift({q:'declare', from:t.loc, at:now(), cost:c, word:'Not here', say:`You declared at ${stopName || 'this stop'}, but the hiding place is somewhere else. A wrong declare costs ${c} coins.`});
     store.setTeam(t);
     logRow(t, 'Wrong declare', (stopName || '') + ' (' + c + ' coins)');
    }
    return view(teamId);
   },
  };
  return api;
 }
 return {make, DEFAULTS, COLORS, MAX_TEAMS, score};
})();

// ---------------- Apps Script part: the Google Sheet is the game's memory, and doGet serves the page.
// Where the map, photos and page live (a public GitHub Pages site). Change only if the site moves.
var ASSET_BASE = 'https://sjohnson423242.github.io/seattle-hide-seek42/';

var TABS = {
 game: ['Game', ['What', 'Value']],
 teams: ['Teams', ['Team', 'Name', 'Status', 'Questions', 'Coins', 'Transit min', 'Score', 'Wrong declares', 'Now at', 'Found at', 'Data (don\u2019t edit)']],
 log: ['Log', ['Time', 'Team', 'Action', 'Details']],
 history: ['History', ['Game', 'Started', 'Ended', 'Start stop', 'Hiding place', 'Results', 'Data (don\u2019t edit)']],
 hider: ['Hider', ['Place id', 'Name', 'Picked at', 'Data (don\u2019t edit)']],
};
function tab_(k) {
 var ss = SpreadsheetApp.getActiveSpreadsheet(), d = TABS[k], sh = ss.getSheetByName(d[0]);
 if (!sh) {
  sh = ss.insertSheet(d[0]);
  sh.getRange(1, 1, 1, d[1].length).setValues([d[1]]).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (k === 'hider') sh.hideSheet();
 }
 return sh;
}
function readJSON_(sh, row, col) { var v = sh.getRange(row, col).getValue(); return v ? JSON.parse(v) : null }

var SHEET_STORE = {
 getGame: function () { var g = readJSON_(tab_('game'), 2, 2); if (g && g.settings) SHEET_STORE._mpc = g.settings.mpc; return g },
 setGame: function (g) {
  if (g.settings) SHEET_STORE._mpc = g.settings.mpc;
  var sh = tab_('game');
  sh.getRange(2, 1, 6, 2).setValues([
   ['Data (don\u2019t edit)', JSON.stringify(g)],
   ['Status', g.status], ['Game number', g.round || ''], ['Start stop', g.startName || ''],
   ['Started', g.t0 ? new Date(g.t0) : ''], ['Ended', g.tEnd ? new Date(g.tEnd) : '']]);
 },
 getTeams: function () {
  var sh = tab_('teams'), n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 11, n, 1).getValues().map(function (r) { return r[0] ? JSON.parse(r[0]) : null }).filter(Boolean);
 },
 setTeams: function (ts) {
  var sh = tab_('teams'), n = sh.getLastRow() - 1;
  if (n > 0) sh.getRange(2, 1, n, 11).clearContent();
  if (ts.length) sh.getRange(2, 1, ts.length, 11).setValues(ts.map(teamRow_));
 },
 setTeam: function (t) {
  var sh = tab_('teams'), n = Math.max(sh.getLastRow() - 1, 0);
  var ids = n ? sh.getRange(2, 1, n, 1).getValues().map(function (r) { return +r[0] }) : [];
  var i = ids.indexOf(t.id);
  sh.getRange(i < 0 ? n + 2 : i + 2, 1, 1, 11).setValues([teamRow_(t)]);
 },
 getHider: function () { return readJSON_(tab_('hider'), 2, 4) },
 setHider: function (h) { tab_('hider').getRange(2, 1, 1, 4).setValues([[h.id, h.name, new Date(h.at), JSON.stringify(h)]]) },
 recentHiders: function (n) {
  var sh = tab_('history'), k = sh.getLastRow() - 1;
  if (k < 1) return [];
  return sh.getRange(2, 7, k, 1).getValues().map(function (r) { try { return JSON.parse(r[0]).hider } catch (e) { return null } }).reverse().slice(0, n);
 },
 addHistory: function (h) {
  tab_('history').appendRow([h.round, new Date(h.t0), new Date(h.tEnd), h.start, h.hiderName,
   h.teams.map(function (t) { return t.name + ': ' + (t.found ? 'found, score ' + t.score : 'not found') + ', ' + t.asked + ' q, ' + t.coins + ' coins, ' + t.transitMin + ' min' }).join(' | '),
   JSON.stringify(h)]);
 },
 log: function (row) { tab_('log').appendRow(row) },
 asset: function (name) {
  var res = UrlFetchApp.fetch(ASSET_BASE + name, {muteHttpExceptions: true});
  if (res.getResponseCode() !== 200) throw new Error('Could not load ' + name + ' from ' + ASSET_BASE + ' (' + res.getResponseCode() + ')');
  return JSON.parse(res.getContentText());
 },
};
function teamRow_(t) {
 var mpc = SHEET_STORE._mpc == null ? 4 : SHEET_STORE._mpc;
 return [t.id, t.name, t.found ? 'Found' : t.loc == null ? 'Waiting' : 'Searching', t.asked, t.spent, t.travelMin,
  Math.round(t.travelMin + t.spent * mpc), t.wrong, t.loc == null ? '' : 'stop ' + t.loc, t.foundAt ? new Date(t.foundAt) : '', JSON.stringify(t)];
}

// One lock for every change, so two phones can't write at the same moment.
function locked_(fn) {
 var lock = LockService.getScriptLock();
 lock.waitLock(20000);
 try { return fn(GAME.make(SHEET_STORE)) } finally { lock.releaseLock() }
}
function api(name, args) {
 if (['poll', 'hostPoll'].indexOf(name) >= 0) return JSON.stringify(GAME.make(SHEET_STORE)[name].apply(null, args || []));
 return JSON.stringify(locked_(function (g) {
  if (typeof g[name] !== 'function') throw new Error('Unknown action ' + name);
  return g[name].apply(null, args || []);
 }));
}

// The page itself comes from the asset site, so it can be updated without touching this script.
function doGet(e) {
 var p = (e && e.parameter) || {};
 var cache = CacheService.getScriptCache(), html = cache.get('page');
 if (!html || p.fresh) {
  var res = UrlFetchApp.fetch(ASSET_BASE + 'index.html?v=' + Date.now(), {muteHttpExceptions: true});
  if (res.getResponseCode() !== 200) return HtmlService.createHtmlOutput('<p>Could not load the game page from ' + ASSET_BASE + ' (' + res.getResponseCode() + ').</p>');
  html = res.getContentText();
  try { cache.put('page', html, 300) } catch (err) {}
 }
 var boot = {asset: ASSET_BASE, host: !!p.host, url: ScriptApp.getService().getUrl()};
 html = html.replace('/*BOOT*/', 'window.BOOT=' + JSON.stringify(boot).replace(/</g, '\\u003c') + ';');
 return HtmlService.createHtmlOutput(html).setTitle('Seattle Hide and Seek').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// Run once from the editor (select setup, press Run) to create the tabs and grant permissions.
function setup() {
 Object.keys(TABS).forEach(tab_);
 if (!SHEET_STORE.getGame()) SHEET_STORE.setGame({status:'setup', round:0, t0:0, tEnd:0, start:null, settings:GAME.DEFAULTS});
 SHEET_STORE.asset('data.json');
 Logger.log('Ready. Now deploy as a web app.');
}
