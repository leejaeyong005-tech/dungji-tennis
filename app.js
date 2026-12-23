// 둥지 테니스 기록 — Supabase 연결 버전
(function(){
"use strict";
const SB_URL = 'https://oftmhyaqlomqqhsvqppw.supabase.co';
const SB_KEY = 'sb_publishable_nNaiMgeEMsA8HBczx4rFZA_6PFp7Re3';   // 브라우저용 공개 키 (RLS로 보호)
const CACHE_KEY = 'dungji-tennis-cache-v1';

const $ = (s, el) => (el || document).querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => ymd(new Date());
const uid = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const pct = r => (r * 100).toFixed(1) + '%';
const sgn = n => n > 0 ? '+' + n : String(n);

/* ---------- state ---------- */
let state = { club: '둥지 테니스 클럽', players: [], matches: [], events: [], seasons: [], minGames: 3, drawAt: 5, drawMode: 'half', seasonUnit: 'half' };
let conn = 'loading';          // loading | ok | offline
let lastSync = null;
let sb = null;

const VIEWS = ['ranking', 'events', 'add', 'matches', 'players', 'settings'];
let view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'ranking';
let viewPid = null;
let filter = { period: 'all', from: '', to: '', type: 'all' };
let periodTouched = false;                 // 사용자가 기간을 직접 고르기 전에는 '현재 기수'를 기본으로
let seasonForm = { name: '', start: '', end: '' };
let sort = { key: 'rank', dir: 1 };
let form = { date: today(), type: 'D', a1: '', a2: '', b1: '', b2: '', sa: '', sb: '', note: '', err: '' };
let bulk = { text: '', preview: null };
let newPlayer = '';
let showTrash = false;
let viewEid = null;
let evForm = { date: '', name: '' };
let evMode = 'kdk';                         // 대회 탭 만들기: 'kdk' | 'event'(일반 대회, 관리자)
let kdkForm = null;                         // { date, name, sel: [ids], guests: [names], per, courts, guest }
const newKdkForm = () => ({ date: today(), name: '', sel: [], guests: [], per: 4, courts: 2, guest: '' });
let busy = false;

let isAdmin = false, adminEmail = '', signedIn = false;
const canAdd = () => conn === 'ok' && !busy;                 // 회원 누구나: 경기·선수 추가
const canAdmin = () => canAdd() && isAdmin;                  // 관리자만: 전체 수정
// 수정 기한: 등록한 날과 그다음 날까지(한국 시간)는 누구나, 그 뒤로는 관리자만. 서버 규칙(in_edit_window)과 같음
const kstDay = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
const inWindow = r => !!(r && r.created_at) && kstDay(new Date(r.created_at).getTime()) >= kstDay(Date.now() - 86400000);
const canEdit = r => canAdmin() || (canAdd() && inWindow(r));
const canTrash = canEdit;
const live = () => state.matches.filter(m => !m.deleted_at);
const trash = () => state.matches.filter(m => m.deleted_at).sort((x, y) => (y.deleted_at > x.deleted_at ? 1 : -1));
const visiblePlayers = () => state.players.filter(p => !p.deleted_at);
let PM = new Map();
const reindex = () => {
  PM = new Map(state.players.map(p => [p.id, p]));
  EV = new Map(liveEvents().filter(e => !isKdk(e)).map(e => [e.date, e]));
  KDK = new Map(liveEvents().filter(isKdk).map(e => [e.id, e]));
};
const isKdk = e => !!e && e.type === 'kdk';
const liveEvents = () => (state.events || []).filter(e => !e.deleted_at).sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
let EV = new Map();                                   // 대회 날짜 → 일반 대회
let KDK = new Map();                                  // KDK id → KDK
const isKdkMatch = m => !!m.event_id && KDK.has(m.event_id);
const isEventMatch = m => EV.has(m.date) || isKdkMatch(m);
const regular = () => live().filter(m => !isEventMatch(m));   // 평소 통계용 (대회 날짜·KDK 대진표 경기 제외)
const nameOf = id => (PM.get(id) || {}).name || '(알 수 없음)';
// 게스트1·용병2·손님 같은 이름이 아닌 항목은 맨 뒤로. 숫자는 크기 순(게스트2 < 게스트10)
const GUEST_RE = /^(게스트|guest|손님|용병|객원|비회원|임시)/i;
const isGuestName = n => GUEST_RE.test(String(n).trim()) || /\d/.test(String(n));
const nameCmp = (a, b) => (isGuestName(a) - isGuestName(b)) || String(a).localeCompare(String(b), 'ko', { numeric: true });
const plink = id => `<a class="p" data-act="player" data-id="${esc(id)}">${esc(nameOf(id))}</a>`;
const names = ids => ids.map(plink).join(' · ');

/* ---------- data ---------- */
function fromDb(s, players, matches, events, seasons){
  state.seasons = (seasons || []).map(x => ({ id: x.id, name: x.name, start: x.start_date, end: x.end_date, deleted_at: x.deleted_at || null }));
  state.events = (events || []).map(e => ({ id: e.id, date: e.date, name: e.name, type: e.type || 'event', config: e.config || null, deleted_at: e.deleted_at || null, created_at: e.created_at || null }));
  state.club = (s && s.club) || '둥지 테니스 클럽';
  state.minGames = s ? s.min_games : 3;
  state.drawAt = s ? s.draw_at : 5;
  state.drawMode = s && s.draw_mode === 'exclude' ? 'exclude' : 'half';
  state.seasonUnit = s && ['quarter', 'half', 'year'].includes(s.season_unit) ? s.season_unit : 'half';
  state.kdkRank = s && ['wins_rate_diff', 'wins_diff', 'diff', 'rate'].includes(s.kdk_rank) ? s.kdk_rank : 'wins_rate_diff';
  state.kdkWin = s && Number.isFinite(+s.kdk_win) && s.kdk_win >= 2 ? +s.kdk_win : 6;
  state.kdkDraw = s ? s.kdk_draw !== false : true;
  state.players = players.map(p => ({ id: p.id, name: p.name, active: p.active !== false, deleted_at: p.deleted_at || null, created_at: p.created_at || null }));
  state.matches = matches.map(m => ({ id: m.id, t: Number(m.t) || 0, date: m.date, type: m.type, a: m.a || [], b: m.b || [], sa: m.sa, sb: m.sb, note: m.note || '', deleted_at: m.deleted_at || null, created_at: m.created_at || null, event_id: m.event_id || null, slot: m.slot || null }));
  reindex();
}
async function fetchAll(table){
  const out = []; const step = 1000;
  for (let i = 0; ; i += step) {
    const { data, error } = await sb.from(table).select('*').range(i, i + step - 1);
    if (error) throw error;
    out.push(...data);
    if (data.length < step) break;
  }
  return out;
}
async function load(silent){
  if (!sb) { conn = 'offline'; render(); return; }
  try {
    const [sres, players, matches, events, seasons] = await Promise.all([sb.from('settings').select('*').eq('id', 1), fetchAll('players'), fetchAll('matches'), fetchAll('events'), fetchAll('seasons')]);
    if (sres.error) throw sres.error;
    fromDb(sres.data && sres.data[0], players, matches, events, seasons);
    applyDefaultPeriod();
    conn = 'ok'; lastSync = new Date();
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch (e) {}
  } catch (e) {
    conn = 'offline';
    if (!silent) toast('서버에 연결하지 못했어요. 저장된 기록을 보여 드려요.');
  }
  render();
}
function loadCache(){
  try { const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (c && Array.isArray(c.matches)) { state = Object.assign(state, c); reindex(); return true; } } catch (e) {}
  return false;
}
let pre = null;
const mark = () => { pre = JSON.stringify(state); };
async function run(label, fn){
  // 서버에 쓰기. 실패하면 서버 기록을 다시 불러와 화면을 맞춥니다.
  busy = true;
  try { const r = await fn(); if (r && r.error) throw r.error; return true; }
  catch (e) {
    toast(label + ' 실패: ' + ((e && e.message) || e) + ' — 저장되지 않았어요.');
    if (pre) { try { state = JSON.parse(pre); reindex(); } catch (x) {} }
    await load(true); return false;
  }
  finally { busy = false; try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch (e) {} render(); }
}
const matchRowDb = m => Object.assign({ id: m.id, t: m.t, date: m.date, type: m.type, a: m.a, b: m.b, sa: m.sa, sb: m.sb, note: m.note || '' }, m.event_id ? { event_id: m.event_id, slot: m.slot } : {});

/* ---------- stats ---------- */
/* ---------- 기수 ---------- */
const liveSeasons = () => (state.seasons || []).filter(x => !x.deleted_at).sort((a, b) => a.start < b.start ? 1 : a.start > b.start ? -1 : 0);
const seasonById = id => liveSeasons().find(x => x.id === id);
const currentSeason = () => { const t = today(); return liveSeasons().find(x => x.start <= t && t <= x.end); };
const UNIT_LABEL = { quarter: '분기', half: '반기', year: '연' };
const parseD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
function unitPeriod(dateStr, unit){          // 날짜가 속한 분기/반기/연의 [시작, 끝]
  const d = parseD(dateStr), y = d.getFullYear(), m = d.getMonth();
  const len = unit === 'quarter' ? 3 : unit === 'year' ? 12 : 6;
  const sm = Math.floor(m / len) * len;
  return [ymd(new Date(y, sm, 1)), ymd(new Date(y, sm + len, 0))];
}
function periodLabel(start, unit){
  const d = parseD(start), y = d.getFullYear(), m = d.getMonth();
  if (unit === 'year') return y + '년';
  if (unit === 'quarter') return y + '년 ' + (Math.floor(m / 3) + 1) + '분기';
  return y + '년 ' + (m < 6 ? '상반기' : '하반기');
}
function nextSeasonSuggestion(){
  const all = liveSeasons(), last = all[0];
  let start;
  if (last) { const d = parseD(last.end); d.setDate(d.getDate() + 1); start = ymd(d); }
  else start = unitPeriod(today(), state.seasonUnit)[0];
  let end = unitPeriod(start, state.seasonUnit)[1];
  if ((parseD(end) - parseD(start)) / 86400000 < 31) {   // 기간이 당겨져 자투리만 남으면 다음 단위 끝까지
    const nd = parseD(end); nd.setDate(nd.getDate() + 1); end = unitPeriod(ymd(nd), state.seasonUnit)[1];
  }
  let name = '1기';
  if (last) { const m = last.name.match(/^(.*?)(\d+)(\D*)$/); name = m ? m[1] + (Number(m[2]) + 1) + m[3] : last.name + ' 다음'; }
  return { name, start, end };
}
function seasonErr(name, start, end, selfId){
  if (!name) return '기수 이름을 넣어 주세요.';
  if (!start || !end) return '시작일과 종료일을 모두 넣어 주세요.';
  if (start > end) return '시작일이 종료일보다 늦어요.';
  const o = liveSeasons().find(x => x.id !== selfId && x.start <= end && start <= x.end);
  if (o) return `'${o.name}' (${o.start} ~ ${o.end}) 기간과 겹쳐요.`;
  return '';
}
function applyDefaultPeriod(){
  if (filter.period.startsWith('season:') && !seasonById(filter.period.slice(7))) filter.period = 'all';
  if (!periodTouched) { const c = currentSeason(); if (c) filter.period = 'season:' + c.id; }
}
const seasonText = x => `${esc(x.name)} <span class="muted small">${x.start.replace(/-/g, '.')} ~ ${x.end.replace(/-/g, '.')}</span>`;

function periodRange(){
  const d = new Date();
  if (filter.period.startsWith('season:')) { const x = seasonById(filter.period.slice(7)); return x ? [x.start, x.end] : ['', '']; }
  switch (filter.period) {
    case 'month': return [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), ''];
    case 'year': return [d.getFullYear() + '-01-01', ''];
    case '3m': { const s = new Date(d); s.setMonth(s.getMonth() - 3); return [ymd(s), '']; }
    case 'custom': return [filter.from, filter.to];
    default: return ['', ''];
  }
}
const byDate = (x, y) => x.date < y.date ? -1 : x.date > y.date ? 1 : (x.t || 0) - (y.t || 0);
function periodMatches(onlyType){       // 기간·종류 필터 (대회 경기 포함)
  const [from, to] = periodRange(), ty = onlyType || filter.type;
  return live().filter(m => (!from || m.date >= from) && (!to || m.date <= to) && (ty === 'all' || m.type === ty));
}
function filteredMatches(onlyType){     // 평소 통계용: 대회 날짜 경기 제외
  return periodMatches(onlyType).filter(m => !isEventMatch(m));
}
function rateOf(r){
  if (state.drawMode === 'exclude') return (r.w + r.l) ? r.w / (r.w + r.l) : 0;
  return r.n ? (r.w + r.d * 0.5) / r.n : 0;
}
const wdl = r => r.w + '-' + r.d + '-' + r.l;
const isDraw = m => m.sa === m.sb;
function computeStats(ms){
  const P = {}, pairs = {};
  const get = id => P[id] || (P[id] = { id, n: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, seq: [], partners: {}, opps: {} });
  const tally = (r, res) => { r.n++; res === 'W' ? r.w++ : res === 'D' ? r.d++ : r.l++; };
  const rec = (o, k, res) => tally(o[k] || (o[k] = { n: 0, w: 0, d: 0, l: 0 }), res);
  for (const m of ms.slice().sort(byDate)) {
    const aWin = m.sa > m.sb;
    for (const side of ['a', 'b']) {
      const mine = m[side], other = m[side === 'a' ? 'b' : 'a'];
      const res = m.sa === m.sb ? 'D' : (side === 'a') === aWin ? 'W' : 'L';
      const gf = side === 'a' ? m.sa : m.sb, ga = side === 'a' ? m.sb : m.sa;
      for (const pid of mine) {
        const s = get(pid); tally(s, res); s.gf += gf; s.ga += ga; s.seq.push(res);
        for (const q of mine) if (q !== pid) rec(s.partners, q, res);
        for (const o of other) rec(s.opps, o, res);
      }
      if (m.type === 'D' && mine.length === 2) {
        const ids = mine.slice().sort(), key = ids.join('|');
        const r = pairs[key] || (pairs[key] = { ids, n: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, seq: [] });
        tally(r, res); r.gf += gf; r.ga += ga; r.seq.push(res);
      }
    }
  }
  for (const s of Object.values(P)) { s.rate = rateOf(s); s.diff = s.gf - s.ga; s.streak = streak(s.seq); }
  for (const r of Object.values(pairs)) { r.rate = rateOf(r); r.diff = r.gf - r.ga; }
  return { P, pairs };
}
function streak(seq){
  if (!seq.length) return '';
  const last = seq[seq.length - 1]; let k = 0;
  if (last === 'D') return '';
  for (let i = seq.length - 1; i >= 0 && seq[i] === last; i--) k++;
  return k + (last === 'W' ? '연승' : '연패');
}
const rankCmp = (x, y) => (y.rate - x.rate) || (y.w - x.w) || (y.diff - x.diff);
function assignRanks(rows){
  rows.sort(rankCmp);
  rows.forEach((r, i) => { const p = rows[i - 1]; r.rank = (p && !rankCmp(p, r)) ? p.rank : i + 1; });
}
const chips = seq => `<span class="chips">${seq.map(c => `<span class="chip ${c}">${c === 'W' ? '승' : c === 'D' ? '무' : '패'}</span>`).join('')}</span>`;
const diffCell = n => `<span class="${n > 0 ? 'pos' : n < 0 ? 'neg' : ''}">${sgn(n)}</span>`;
const streakCell = s => s ? `<span class="${s.endsWith('연승') ? 'pos' : 'neg'}">${s}</span>` : '';

/* ---------- views ---------- */
function render(){
  const root = $('#root');
  const ae = document.activeElement;
  const keep = ae && ae.dataset && (ae.dataset.form || ae.hasAttribute('data-bulk') || ae.hasAttribute('data-np') || ae.dataset.ev || ae.dataset.sf || ae.dataset.kf) ? (ae.dataset.kf ? 'kf:' + ae.dataset.kf : ae.dataset.sf ? 'sf:' + ae.dataset.sf : ae.dataset.ev ? 'ev:' + ae.dataset.ev : ae.dataset.form || (ae.hasAttribute('data-bulk') ? 'bulk' : 'np')) : null;
  const y = window.scrollY;
  root.innerHTML = header() + '<main><div class="wrap">' + iconNotice() + body() + '</div></main>';
  window.scrollTo(0, y);
  if (keep) { const el = keep === 'bulk' ? $('[data-bulk]') : keep === 'np' ? $('[data-np]') : keep.startsWith('ev:') ? $(`[data-ev="${keep.slice(3)}"]`) : keep.startsWith('sf:') ? $(`[data-sf="${keep.slice(3)}"]`) : keep.startsWith('kf:') ? $(`[data-kf="${keep.slice(3)}"]`) : $(`[data-form="${keep}"]`); if (el && el.tagName !== 'SELECT') el.focus(); }
}
function header(){
  const tabs = [['ranking', '순위'], ['events', '대회'], ['add', '경기 입력'], ['matches', '경기 기록'], ['players', '선수'], ['settings', '설정']];
  const cur = view === 'player' ? 'players' : view === 'event' ? 'events' : view;
  const st = conn === 'loading' ? '<span class="sync">불러오는 중…</span>'
    : conn === 'offline' ? '<button class="sync off" data-act="refresh">연결 안 됨 · 보기만 가능 ↻</button>'
    : `<button class="sync" data-act="refresh" title="새로고침">↻ ${lastSync ? pad(lastSync.getHours()) + ':' + pad(lastSync.getMinutes()) : ''}</button>`;
  return `<header><div class="wrap"><div class="toprow"><div class="club haslogo"><img class="clublogo" src="emblem-96.png" alt="">${esc(state.club)}${isAdmin ? ' <span class="badge">관리자</span>' : ''}</div>${st}</div><h1>경기 결과 · 통계</h1>
    <nav>${tabs.map(([k, l]) => `<button data-act="tab" data-v="${k}" class="${cur === k ? 'on' : ''}">${l}</button>`).join('')}</nav></div></header>`;
}
function body(){
  if (conn === 'loading' && !state.matches.length && !state.players.length) return '<div class="card empty">기록을 불러오는 중이에요…</div>';
  switch (view) {
    case 'add': return addView();
    case 'matches': return matchesView();
    case 'players': return playersView();
    case 'settings': return settingsView();
    case 'player': return playerView(viewPid);
    case 'events': return eventsView();
    case 'event': return eventView(viewEid);
    default: return rankingView();
  }
}
function opt(list, cur){ return list.map(([v, l]) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(l)}</option>`).join(''); }
function filterBar(noType){
  return `<div class="filters">
    <label>기간 <select data-f="period">${opt([['all', '전체']].concat(liveSeasons().map(x => ['season:' + x.id, x.name + (currentSeason() === x ? ' (진행 중)' : '') + ' · ' + x.start.slice(2).replace(/-/g, '.') + '~' + x.end.slice(2).replace(/-/g, '.')]), [['month', '이번 달'], ['3m', '최근 3개월'], ['year', '올해'], ['custom', '직접 지정']]), filter.period)}</select></label>
    ${filter.period === 'custom' ? `<label>시작 <input type="date" data-f="from" value="${esc(filter.from)}"></label><label>끝 <input type="date" data-f="to" value="${esc(filter.to)}"></label>` : ''}
    ${noType ? '<span class="badge">복식 경기 기준</span>' : `<label>종류 <select data-f="type">${opt([['all', '전체'], ['D', '복식'], ['S', '단식']], filter.type)}</select></label>`}
  </div>`;
}
function emptyState(){
  return `<div class="card empty"><b>아직 기록이 없어요</b>
    선수를 등록하고 경기 결과를 입력하면 순위와 통계가 자동으로 계산돼요.
    <div class="row" style="justify-content:center;margin-top:14px">
      <button class="primary" data-act="tab" data-v="add">경기 입력하기</button>
      <button class="ghost" data-act="tab" data-v="players">선수 등록하기</button>
    </div></div>`;
}

function rankingView(){
  if (!live().length) return emptyState();
  if (!regular().length) return filterBar(true) + '<div class="card empty"><b>평소 경기 기록이 없어요</b>지금까지 입력된 경기는 모두 대회 날 경기예요. 대회 탭에서 볼 수 있어요.</div>';
  const ms = filteredMatches('D');
  const singles = filteredMatches('S').length;
  const evExcluded = periodMatches('all').filter(isEventMatch).length;
  const { P, pairs } = computeStats(ms);
  const rows = Object.values(P);
  const q = rows.filter(r => r.n >= state.minGames), low = rows.filter(r => r.n < state.minGames);
  assignRanks(q);
  if (sort.key !== 'rank') {
    const k = sort.key;
    q.sort((x, y) => k === 'name' ? nameCmp(nameOf(x.id), nameOf(y.id)) * sort.dir : ((x[k] - y[k]) * -sort.dir) || (x.rank - y.rank));
  }
  const draws = ms.filter(isDraw).length;
  const top = q.slice().sort(rankCmp)[0];
  const th = (k, l, cls) => `<th class="${cls || ''} ${sort.key === k ? 'sorted' : ''}" data-act="sort" data-k="${k}">${l}${sort.key === k ? (sort.dir > 0 ? ' ▾' : ' ▴') : ''}</th>`;
  const prow = r => `<tr class="${r.rank === 1 ? 'rank1' : ''}"><td>${r.rank || '–'}</td><td class="name">${plink(r.id)}</td><td>${r.n}</td><td>${r.w}</td><td>${r.d}</td><td>${r.l}</td><td><b>${pct(r.rate)}</b></td><td>${diffCell(r.diff)}</td><td>${chips(r.seq.slice(-5))}</td><td>${streakCell(r.streak)}</td></tr>`;
  const TEAM_MIN = 3, TEAM_TOP = 15;      // 팀 순위: 함께 3경기 이상, 상위 15위까지
  const teamAll = Object.values(pairs).filter(r => r.n >= TEAM_MIN); assignRanks(teamAll);
  const pairRows = teamAll.filter(r => r.rank <= TEAM_TOP);
  return filterBar(true) + `
  <div class="tiles">
    <div class="tile"><div class="k">복식 경기</div><div class="v">${ms.length}<small> 경기</small></div></div>
    <div class="tile"><div class="k">무승부</div><div class="v">${draws}<small> 경기</small></div></div>
    <div class="tile"><div class="k">참가 선수</div><div class="v">${rows.length}<small> 명</small></div></div>
    <div class="tile"><div class="k">승률 1위</div><div class="v" style="font-size:18px">${top ? esc(nameOf(top.id)) + ` <small>${pct(top.rate)}</small>` : '–'}</div></div>
  </div>
  <div class="card"><h2>개인 순위<small>복식 ${state.minGames}경기 이상 · 승률 → 승수 → 게임 득실 순 · ${state.drawMode === 'half' ? '무승부는 0.5승' : '무승부는 승률에서 제외'}</small></h2>
    ${q.length ? `<div class="tablewrap"><table><thead><tr>${th('rank', '순위')}${th('name', '이름', 'name')}${th('n', '경기')}${th('w', '승')}${th('d', '무')}${th('l', '패')}${th('rate', '승률')}${th('diff', '게임 득실')}<th>최근 5경기</th><th>연속</th></tr></thead>
    <tbody>${q.map(prow).join('')}</tbody></table></div>` : `<p class="muted small">이 기간에 복식 ${state.minGames}경기 이상 뛴 선수가 없어요.</p>`}
    ${low.length ? `<p class="muted small" style="margin:12px 0 4px">경기 수 부족 (${state.minGames}경기 미만)</p>
      <div class="tablewrap"><table><tbody>${low.sort(rankCmp).map(r => prow(Object.assign(r, { rank: 0 }))).join('')}</tbody></table></div>` : ''}
    ${singles ? `<p class="help" style="margin-top:10px">단식 ${singles}경기는 개인 순위에 들어가지 않아요. 경기 기록과 선수 상세에서 볼 수 있어요.</p>` : ''}
    ${evExcluded ? `<p class="help" style="margin-top:6px">🏆 대회 날 경기 ${evExcluded}경기는 평소 통계에서 빠지고 대회 탭에서 따로 집계돼요.</p>` : ''}
  </div>
  <div class="card"><h2>팀 순위<small>복식 파트너 · 함께 ${TEAM_MIN}경기 이상 · 상위 ${TEAM_TOP}위까지</small></h2>
    ${pairRows.length ? `<div class="tablewrap"><table><thead><tr><th>순위</th><th class="name">팀</th><th>경기</th><th>승-무-패</th><th>승률</th><th>게임 득실</th><th>최근 5경기</th></tr></thead><tbody>
    ${pairRows.map(r => `<tr class="${r.rank === 1 ? 'rank1' : ''}"><td>${r.rank}</td><td class="name">${names(r.ids)}</td><td>${r.n}</td><td>${wdl(r)}</td><td><b>${pct(r.rate)}</b></td><td>${diffCell(r.diff)}</td><td>${chips(r.seq.slice(-5))}</td></tr>`).join('')}
    </tbody></table></div>${teamAll.length > pairRows.length ? `<p class="help" style="margin-top:8px">${TEAM_MIN}경기 이상 함께한 ${teamAll.length}팀 중 상위 ${TEAM_TOP}위까지 보여요.</p>` : ''}` : `<p class="muted small">아직 ${TEAM_MIN}경기 이상 함께한 팀이 없어요.</p>`}
  </div>
  ${seasonsHistoryCard()}`;
}
function seasonResult(x){                  // 기수 순위: 복식, 대회 날 제외, 최소 경기 수 이상
  const ms = regular().filter(m => m.type === 'D' && m.date >= x.start && m.date <= x.end);
  const { P } = computeStats(ms);
  const q = Object.values(P).filter(r => r.n >= state.minGames); assignRanks(q);
  return { ms, P, q };
}
function seasonsHistoryCard(){
  const list = liveSeasons();
  if (!list.length) return '';
  const cur = currentSeason();
  return `<div class="card"><h2>기수별 순위<small>복식 ${state.minGames}경기 이상 · 대회 제외</small></h2>
  ${list.map(x => {
    const { ms, q } = seasonResult(x);
    const top = q.filter(r => r.rank <= 3);
    return `<div class="seasonrow"><div><b>${esc(x.name)}</b>${x === cur ? ' <span class="badge">진행 중</span>' : ''} <span class="muted small">${x.start.replace(/-/g, '.')} ~ ${x.end.replace(/-/g, '.')} · ${ms.length}경기</span></div>
      <div class="small">${top.length ? top.map(r => `${MEDAL[r.rank - 1]} ${plink(r.id)} <span class="muted">${pct(r.rate)}</span>`).join('&nbsp;&nbsp; ') : '<span class="muted">순위 대상 없음</span>'}</div>
      <button class="ghost tiny" data-act="seasonview" data-id="${esc(x.id)}">자세히</button></div>`;
  }).join('')}</div>`;
}

function matchRow(m, restore){
  const aWin = m.sa > m.sb, bWin = m.sb > m.sa;
  const btn = (isKdkMatch(m) && !restore) ? `<button class="ghost tiny" data-act="event" data-id="${esc(m.event_id)}">KDK</button>` : !canEdit(m) ? '<span></span>' : restore
    ? `<span class="mbtns"><button class="ghost tiny" data-act="restorematch" data-id="${esc(m.id)}">되살리기</button><button class="ghost tiny purge" data-act="purgematch" data-id="${esc(m.id)}">완전 삭제</button></span>`
    : `<span class="mbtns"><button class="x" data-act="editmatch" data-id="${esc(m.id)}" title="수정">✎</button><button class="x" data-act="delmatch" data-id="${esc(m.id)}" title="휴지통으로">✕</button></span>`;
  return `<div class="match"><span class="badge ${m.type}">${m.type === 'D' ? '복식' : '단식'}${isKdkMatch(m) ? ' KDK' : EV.has(m.date) ? ' 🏆' : ''}</span>
    <span class="side ${aWin ? 'win' : ''}">${names(m.a)}</span>
    <span class="score">${m.sa} : ${m.sb}${isDraw(m) ? '<span class="drawtag">무승부</span>' : ''}</span>
    <span class="side b ${bWin ? 'win' : ''}">${names(m.b)}</span>
    ${btn}
    ${m.note ? `<span class="note">${esc(m.note)}</span>` : ''}</div>`;
}
function matchList(ms, restore){
  const sorted = restore ? ms : ms.slice().sort(byDate).reverse();
  let out = '', last = '';
  for (const m of sorted) {
    if (m.date !== last) { out += `<div class="day">${dayLabel(m.date)}${EV.has(m.date) ? ` · <span class="evtag">🏆 ${esc(EV.get(m.date).name)}</span>` : ''}</div>`; last = m.date; }
    out += matchRow(m, restore);
  }
  return out;
}
function dayLabel(s){
  const d = new Date(s + 'T00:00:00');
  if (isNaN(d)) return esc(s);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${'일월화수목금토'[d.getDay()]})`;
}
function matchesView(){
  const tr = trash();
  if (!live().length && !tr.length) return emptyState();
  const ms = periodMatches();
  return filterBar() + `<div class="card"><h2>경기 기록<small>${ms.length}경기${ms.some(isEventMatch) ? ' · 🏆 표시는 대회 경기' : ''}</small></h2>${ms.length ? matchList(ms) : '<p class="muted small">이 조건에 맞는 경기가 없어요.</p>'}</div>
  ${tr.length ? `<div class="card"><h2 style="margin:0"><button class="back" style="margin:0" data-act="trash">${showTrash ? '▾' : '▸'} 휴지통 ${tr.length}경기</button></h2>
    ${showTrash ? `<p class="help">실수로 지운 경기는 여기서 되살릴 수 있어요. 휴지통 경기는 통계에 들어가지 않고, 휴지통에 들어간 지 30일이 지나면 자동으로 완전히 지워져요.</p>
      ${tr.some(canEdit) ? `<div class="row end" style="margin-bottom:6px"><button class="ghost tiny purge" data-act="purgeall">휴지통 비우기 (${tr.filter(canEdit).length}경기)</button></div>` : ''}
      ${matchList(tr, true)}` : ''}</div>` : ''}`;
}

function addView(){
  if (conn !== 'ok') return '<div class="card empty">서버에 연결되어 있을 때만 경기를 입력할 수 있어요. 인터넷 연결을 확인하고 위쪽 ↻ 를 눌러 주세요.</div>';
  const active = visiblePlayers().filter(p => p.active !== false).sort((a, b) => nameCmp(a.name, b.name));
  if (active.length < 2) return `<div class="card empty"><b>선수가 2명 이상 필요해요</b>먼저 선수 탭에서 회원을 등록하거나, 아래 '여러 경기 한 번에 입력'에 이름을 그대로 적으면 자동으로 등록돼요.</div>` + bulkCard();
  const opts = active.slice();
  for (const k of ['a1', 'a2', 'b1', 'b2']) if (form[k] && !opts.some(p => p.id === form[k]) && PM.get(form[k])) opts.push(PM.get(form[k]));   // 수정할 경기의 휴면 선수도 보이게
  const sel = k => `<select data-form="${k}"><option value="">선수 선택</option>${opts.map(p => `<option value="${esc(p.id)}" ${form[k] === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`;
  const editing = form.editId && state.matches.find(m => m.id === form.editId);
  const D = form.type === 'D';
  const N = state.drawAt, G = N + 1, quick = [];
  for (let i = 0; i < N; i++) quick.push(G + ':' + i);
  quick.push(N + ':' + N);
  for (let i = 0; i < N; i++) quick.push(i + ':' + G);
  const sameDay = live().filter(m => m.date === form.date);
  const ev = EV.get(form.date);
  return `${ev ? `<div class="card evnote">🏆 <b>${esc(form.date)}</b>은 <b>${esc(ev.name)}</b> 대회 날이에요. 이 날 경기는 대회 기록으로만 집계되고 평소 통계에는 들어가지 않아요.</div>` : ''}<div class="card ${editing ? 'editing' : ''}"><h2>${editing ? '경기 수정<small>저장하면 바로 반영돼요</small>' : '경기 결과 입력'}</h2>
  <form id="addform" autocomplete="off">
    <div class="row" style="gap:14px;margin-bottom:12px">
      <label class="field" style="margin:0"><span>날짜</span><input type="date" data-form="date" value="${esc(form.date)}"></label>
      <div class="field" style="margin:0"><span>종류</span><div class="seg"><button type="button" data-act="ftype" data-v="D" class="${D ? 'on' : ''}">복식</button><button type="button" data-act="ftype" data-v="S" class="${!D ? 'on' : ''}">단식</button></div></div>
    </div>
    <div class="teams">
      <div class="team"><b>팀 A</b>${sel('a1')}${D ? sel('a2') : ''}</div>
      <div class="vs">VS</div>
      <div class="team"><b>팀 B</b>${sel('b1')}${D ? sel('b2') : ''}</div>
    </div>
    <div class="field" style="margin-top:14px;align-items:center"><span>게임 스코어 (A : B) · ${N}:${N}는 무승부</span>
      <div class="scorebox"><input type="number" min="0" max="99" inputmode="numeric" data-form="sa" value="${esc(form.sa)}"><b>:</b><input type="number" min="0" max="99" inputmode="numeric" data-form="sb" value="${esc(form.sb)}"></div>
      <div class="quick">${quick.map(s => `<button type="button" data-act="quick" data-v="${s}">${s}</button>`).join('')}</div>
    </div>
    <label class="field"><span>메모 (선택)</span><input type="text" data-form="note" value="${esc(form.note)}" placeholder="예: 정기 모임, 코트 2번"></label>
    ${form.err ? `<div class="err">${esc(form.err)}</div>` : ''}
    <div class="row end">${editing ? '<button class="ghost" type="button" data-act="canceledit">취소</button>' : ''}<button class="primary" type="submit" ${busy ? 'disabled' : ''}>${editing ? '수정 저장' : '경기 추가'}</button></div>
  </form></div>
  ${sameDay.length ? `<div class="card"><h2>${dayLabel(form.date)} 경기<small>${sameDay.length}경기</small></h2>${matchList(sameDay)}</div>` : ''}
  ${bulkCard()}`;
}
function bulkCard(){
  const pv = bulk.preview;
  const ok = pv ? pv.filter(r => !r.err) : [];
  return `<div class="card"><h2>여러 경기 한 번에 입력</h2>
    <p class="help">한 줄에 한 경기씩, <code>팀A 선수들 점수 팀B 선수들</code> 순서로 적어 주세요. 단톡방 기록을 붙여 넣어도 돼요.<br>
    예) <code>김민준 이서연 6:4 박지훈 최수아</code> · <code>2026-11-15 김민준 6-3 박지훈</code> (날짜를 안 쓰면 위 입력 날짜 ${esc(form.date)})<br>
    처음 보는 이름은 새 선수로 등록돼요.</p>
    <textarea data-bulk placeholder="김민준 이서연 6:4 박지훈 최수아">${esc(bulk.text)}</textarea>
    <div class="row end" style="margin-top:8px"><button class="ghost" data-act="bulkpreview">미리보기</button>
    ${ok.length ? `<button class="primary" data-act="bulkadd" ${busy ? 'disabled' : ''}>${ok.length}경기 추가</button>` : ''}</div>
    ${pv ? `<div style="margin-top:10px">${pv.map(r => r.err
      ? `<div class="err">✕ ${esc(r.line)} — ${esc(r.err)}</div>`
      : `<div class="match"><span class="badge ${r.type}">${r.type === 'D' ? '복식' : '단식'}</span><span class="side ${r.sa > r.sb ? 'win' : ''}">${r.a.map(bn).join(' · ')}</span><span class="score">${r.sa} : ${r.sb}${r.sa === r.sb ? '<span class="drawtag">무승부</span>' : ''}</span><span class="side b ${r.sb > r.sa ? 'win' : ''}">${r.b.map(bn).join(' · ')}</span><span class="muted small">${esc(r.date)}${EV.has(r.date) ? ' 🏆' : ''}</span></div>`).join('')}</div>` : ''}
  </div>`;
}
const bn = n => esc(n) + (visiblePlayers().some(p => p.name === n) ? '' : '<span class="new">새</span>');
function normDate(s){
  const m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  return m ? m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]) : null;
}
function scoreErr(sa, sb){
  const N = state.drawAt;
  if (sa === sb) return sa === N ? '' : `동점은 ${N}:${N}만 무승부로 입력할 수 있어요.`;
  if (Math.max(sa, sb) !== N + 1 || Math.min(sa, sb) > N - 1) return `${N + 1}게임 선승이에요. ${N + 1}:0 ~ ${N + 1}:${N - 1} 사이로 입력해 주세요.`;
  return '';
}
function parseBulk(text){
  const out = [];
  for (const raw of text.split(/\n/)) {
    const line = raw.trim(); if (!line) continue;
    let rest = line, date = form.date;
    const dm = rest.match(/^(\d{4}[-./]\d{1,2}[-./]\d{1,2})\.?\s+/);
    if (dm) { const d = normDate(dm[1]); if (d) date = d; rest = rest.slice(dm[0].length); }
    const sm = rest.match(/(\d{1,2})\s*[:\-]\s*(\d{1,2})/);
    if (!sm) { out.push({ line, err: '점수(예: 6:4)를 찾지 못했어요' }); continue; }
    const split = s => s.split(/[\s,\/&·+]+/).map(x => x.trim()).filter(x => x && !/^vs\.?$/i.test(x));
    const a = split(rest.slice(0, sm.index)), b = split(rest.slice(sm.index + sm[0].length));
    const sa = +sm[1], sb = +sm[2];
    if (!((a.length === 1 && b.length === 1) || (a.length === 2 && b.length === 2))) { out.push({ line, err: '인원이 맞지 않아요 (단식 1:1, 복식 2:2)' }); continue; }
    if (new Set([...a, ...b]).size !== a.length + b.length) { out.push({ line, err: '같은 이름이 두 번 들어 있어요' }); continue; }
    const ve = scoreErr(sa, sb); if (ve) { out.push({ line, err: ve }); continue; }
    out.push({ line, date, type: a.length === 2 ? 'D' : 'S', a, b, sa, sb });
  }
  return out;
}
// 이름 → 선수 id. 새 이름이면 추가 목록에, 휴지통에 있던 이름이면 되살리기 목록에 넣음
function resolveNames(nameList){
  const add = [], revive = [], map = {};
  for (const n of nameList) {
    if (map[n]) continue;
    const p = state.players.find(x => x.name === n);
    if (p) { map[n] = p.id; if (isAdmin && (p.deleted_at || p.active === false)) revive.push(p); }
    else { const np = { id: uid(), name: n, active: true, deleted_at: null, created_at: new Date().toISOString() }; add.push(np); map[n] = np.id; }
  }
  return { add, revive, map };
}
async function savePlayers(add, revive){
  if (add.length) { const { error } = await sb.from('players').insert(add.map(p => ({ id: p.id, name: p.name, active: true }))); if (error) throw error; }
  for (const p of revive) { const { error } = await sb.from('players').update({ deleted_at: null, active: true }).eq('id', p.id); if (error) throw error; }
}

function playersView(){
  const { P } = computeStats(regular().filter(m => m.type === 'D'));
  const list = visiblePlayers().sort((a, b) => ((a.active === false) - (b.active === false)) || nameCmp(a.name, b.name));
  const ed = canAdmin();
  const edp = p => canEdit(p);
  return `${conn === 'ok' ? `<div class="card"><h2>선수 등록</h2>
    <form id="playerform" class="row" autocomplete="off"><input type="text" data-np value="${esc(newPlayer)}" placeholder="이름 (여러 명은 쉼표로 구분)" style="flex:1;min-width:180px"><button class="primary" type="submit" ${busy ? 'disabled' : ''}>추가</button></form></div>` : ''}
  <div class="card"><h2>선수 목록<small>${list.length}명 · 전체 기간 복식 기준 (대회 제외)</small></h2>
  ${list.length ? `<div class="tablewrap"><table class="plist"><thead><tr><th class="name">이름</th><th>경기</th><th>승-무-패</th><th>승률</th><th>상태</th><th></th></tr></thead><tbody>
  ${list.map(p => { const s = P[p.id]; return `<tr class="${p.active === false ? 'inactive' : ''}">
    <td class="name">${plink(p.id)}</td>
    <td>${s ? s.n : 0}</td><td>${s ? wdl(s) : '–'}</td><td>${s ? pct(s.rate) : '–'}</td>
    <td><span class="muted small">${p.active === false ? '휴면' : '활동'}</span></td>
    <td>${edp(p) ? `<button class="x" data-act="editplayer" data-id="${esc(p.id)}" title="선수 정보 수정">✎</button>` : ''}</td></tr>`; }).join('')}
  </tbody></table></div><p class="help">이름을 누르면 개인 기록을 볼 수 있어요. ✎를 누르면 이름·활동/휴면을 고치거나 삭제할 수 있어요. ${ed ? '' : '선수 정보는 등록한 날과 그다음 날까지 누구나 고칠 수 있고, 그 뒤로는 관리자만 고칠 수 있어요(✎가 보이는 선수만 수정 가능).'} '휴면' 선수는 경기 입력 목록에서 빠지지만 기록은 그대로 남아요.</p>` : '<p class="muted small">등록된 선수가 없어요.</p>'}
  </div>`;
}

function playerView(pid){
  const p = PM.get(pid);
  if (!p) { view = 'players'; return playersView(); }
  const ms = filteredMatches().filter(m => m.a.includes(pid) || m.b.includes(pid));
  const { P } = computeStats(ms);
  const s = P[pid];
  const back = `<button class="back" data-act="tab" data-v="players">‹ 선수 목록</button>`;
  const editBtn = canEdit(p) ? `<button class="ghost tiny" data-act="editplayer" data-id="${esc(p.id)}">✎ 선수 정보 수정</button>` : '';
  if (!s) return back + `<div class="card phead"><h2 style="margin:0">${esc(p.name)} ${p.active === false ? '<span class="badge S">휴면</span>' : ''}</h2>${editBtn}</div>` + filterBar() + '<div class="card empty">이 조건에서 뛴 평소 경기가 없어요.</div>' + playerSeasonsCard(pid) + playerEventsCard(pid);
  const relTable = (obj, label) => {
    const rows = Object.entries(obj).map(([id, r]) => Object.assign({ id, rate: rateOf(r) }, r)).sort((x, y) => (y.n - x.n) || (y.rate - x.rate));
    if (!rows.length) return `<p class="muted small">기록 없음</p>`;
    return `<div class="tablewrap"><table><thead><tr><th>#</th><th class="name">${label}</th><th>경기</th><th>승-무-패</th><th>승률</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr><td>${i + 1}</td><td class="name">${plink(r.id)}</td><td>${r.n}</td><td>${wdl(r)}</td><td><b class="${r.rate >= .5 ? 'pos' : 'neg'}">${pct(r.rate)}</b></td></tr>`).join('')}</tbody></table></div>`;
  };
  return back + `<div class="card phead"><h2 style="margin:0;font-size:20px">${esc(p.name)} ${p.active === false ? '<span class="badge S">휴면</span>' : ''}</h2>${editBtn}</div>
  ${filterBar()}
  <div class="tiles">
    <div class="tile"><div class="k">경기</div><div class="v">${s.n}</div></div>
    <div class="tile"><div class="k">승 - 무 - 패</div><div class="v">${s.w}<small> - ${s.d} - ${s.l}</small></div></div>
    <div class="tile"><div class="k">승률</div><div class="v">${pct(s.rate)}</div></div>
    <div class="tile"><div class="k">게임 득실</div><div class="v">${diffCell(s.diff)}<small> (${s.gf}:${s.ga})</small></div></div>
    <div class="tile"><div class="k">현재</div><div class="v" style="font-size:18px">${streakCell(s.streak) || '–'}</div></div>
  </div>
  <div class="card"><h2>최근 10경기<small>대회 제외</small></h2>${chips(s.seq.slice(-10))}</div>
  ${playerSeasonsCard(pid)}
  ${playerEventsCard(pid)}
  <div class="grid2">
    <div class="card"><h2>파트너별 전적<small>복식</small></h2>${relTable(s.partners, '파트너')}</div>
    <div class="card"><h2>상대별 전적</h2>${relTable(s.opps, '상대')}</div>
  </div>
  <div class="card"><h2>경기 기록<small>${ms.length}경기</small></h2>${matchList(ms)}</div>`;
}

/* ---------- 대회 ---------- */
const MEDAL = ['🥇', '🥈', '🥉'];
function eventResult(ev){
  if (isKdk(ev)) return kdkResult(ev);
  const ms = live().filter(m => m.date === ev.date && !m.event_id);
  const { P, pairs } = computeStats(ms);
  const ind = Object.values(P); assignRanks(ind);
  const prs = Object.values(pairs); assignRanks(prs);
  return { ms, ind, prs };
}

/* ---------- KDK ---------- */
const KDK_RANK = {
  wins_rate_diff: { label: '승수 → 승률 → 게임 득실', cmp: (x, y) => (y.w - x.w) || (y.rate - x.rate) || (y.diff - x.diff) },
  wins_diff: { label: '승수 → 게임 득실', cmp: (x, y) => (y.w - x.w) || (y.diff - x.diff) },
  diff: { label: '게임 득실 → 승수', cmp: (x, y) => (y.diff - x.diff) || (y.w - x.w) },
  rate: { label: '승률 → 승수 → 게임 득실', cmp: (x, y) => (y.rate - x.rate) || (y.w - x.w) || (y.diff - x.diff) },
};
const kdkCmp = () => (KDK_RANK[state.kdkRank] || KDK_RANK.wins_rate_diff).cmp;
function assignRanksBy(rows, cmp){
  rows.sort(cmp);
  rows.forEach((r, i) => { const p = rows[i - 1]; r.rank = (p && !cmp(p, r)) ? p.rank : i + 1; });
}
const kdkSlots = ev => { const out = []; ((ev.config && ev.config.rounds) || []).forEach((rd, r) => rd.forEach((g, j) => out.push({ r, j, slot: r + '-' + j, a: g.a, b: g.b }))); return out; };
const kdkMatches = ev => live().filter(m => m.event_id === ev.id);
function kdkResult(ev){
  const ms = kdkMatches(ev);
  const { P } = computeStats(ms);
  for (const id of ((ev.config && ev.config.players) || [])) if (!P[id]) P[id] = { id, n: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, seq: [], partners: {}, opps: {}, rate: 0, diff: 0 };
  const ind = Object.values(P); assignRanksBy(ind, kdkCmp());
  return { ms, ind, prs: [], total: kdkSlots(ev).length };
}
function kdkScoreErr(sa, sb){
  const W = state.kdkWin, D = state.kdkDraw;
  if (sa === sb) return D && sa === W - 1 ? '' : D ? `동점은 ${W - 1}:${W - 1}만 무승부예요.` : '무승부 없이 승부를 가려 주세요.';
  const hi = Math.max(sa, sb), lo = Math.min(sa, sb), maxLo = D ? W - 2 : W - 1;
  if (hi !== W || lo > maxLo) return `${W}게임 선승이에요. ${W}:0 ~ ${W}:${maxLo} 사이로 입력해 주세요.`;
  return '';
}
const canEditKdk = ev => canAdmin() || (canAdd() && inWindow(ev));

// 대진표 만들기: 모두 같은 경기 수, 같은 파트너 반복 최소, 같은 상대 반복 최소, 연속 휴식 최소
function makeKdkSchedule(ids, per, courts){
  const N = ids.length, M = N * per / 4, C = Math.max(1, Math.min(courts, Math.floor(N / 4)));
  const key = (a, b) => a < b ? a + '|' + b : b + '|' + a;
  const shuffle = arr => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
  function attempt(){
    const games = {}, rest = {}; ids.forEach(i => { games[i] = 0; rest[i] = 0; });
    const partner = new Map(), opp = new Map(), inc = (mp, k) => mp.set(k, (mp.get(k) || 0) + 1);
    const pc = A => (partner.get(key(A[0], A[1])) || 0) * 100;
    const oc = (A, B) => { let t = 0; for (const a of A) for (const b of B) { const v = opp.get(key(a, b)) || 0; t += v * v * 8; } return t; };
    const rounds = []; let made = 0, cost = 0;
    while (made < M) {
      const k = Math.min(C, M - made);
      const cand = ids.filter(i => games[i] < per).map(i => ({ i, s: games[i] * 10 - rest[i] * 4 + Math.random() * 3 })).sort((a, b) => a.s - b.s).map(x => x.i);
      if (cand.length < 4 * k) return null;
      const pick = cand.slice(0, 4 * k);
      let bestG = null, bestC = Infinity;
      for (let t = 0; t < 80; t++) {
        const sh = shuffle(pick.slice()), gs = []; let c = 0;
        for (let j = 0; j < k; j++) {
          const q = sh.slice(j * 4, j * 4 + 4);
          let bo = null, bc = Infinity;
          for (const [A, B] of [[[q[0], q[1]], [q[2], q[3]]], [[q[0], q[2]], [q[1], q[3]]], [[q[0], q[3]], [q[1], q[2]]]]) {
            const cc = pc(A) + pc(B) + oc(A, B); if (cc < bc) { bc = cc; bo = [A, B]; }
          }
          gs.push(bo); c += bc;
        }
        if (c < bestC) { bestC = c; bestG = gs; }
      }
      for (const [A, B] of bestG) {
        inc(partner, key(A[0], A[1])); inc(partner, key(B[0], B[1]));
        for (const a of A) for (const b of B) inc(opp, key(a, b));
        for (const x of A.concat(B)) games[x]++;
      }
      const playing = new Set(bestG.flat(2));
      for (const i of ids) { if (playing.has(i)) rest[i] = 0; else if (games[i] < per) { rest[i]++; if (rest[i] >= 2) cost += 30; } }
      cost += bestC; rounds.push(bestG.map(([A, B]) => ({ a: A, b: B }))); made += k;
    }
    return { rounds, cost };
  }
  let best = null;
  for (let t = 0; t < 300; t++) { const r = attempt(); if (r && (!best || r.cost < best.cost)) { best = r; if (best.cost === 0) break; } }
  return best ? best.rounds : null;
}
function kdkFormInfo(f){
  const n = f.sel.length + f.guests.length, per = +f.per, courts = +f.courts;
  let err = '';
  if (n < 5) err = '참가자를 5명 이상 골라 주세요.';
  else if ((n * per) % 4) err = `${n}명이 ${per}경기씩이면 경기 수가 딱 나누어떨어지지 않아요. 1인당 경기 수나 인원을 바꿔 주세요.`;
  const M = n * per / 4, C = Math.max(1, Math.min(courts, Math.floor(n / 4)));
  return { n, per, courts: C, M, R: Math.ceil(M / C), err };
}
function podium(rows, label){
  const top = rows.filter(r => r.rank <= 3);
  if (!top.length) return '';
  return `<div class="podium">${top.map(r => `<div class="prize r${r.rank}"><span class="medal">${MEDAL[r.rank - 1]}</span>
    <span class="pname">${r.ids ? names(r.ids) : plink(r.id)}</span>
    <span class="pstat">${r.rank}위 · ${wdl(r)} · ${pct(r.rate)} · 득실 ${sgn(r.diff)}</span></div>`).join('')}</div>`;
}
function eventsView(){
  const evs = liveEvents();
  const admin = canAdmin();
  const mode = admin ? evMode : 'kdk';
  const createCard = conn !== 'ok' ? '' : `<div class="card"><h2>새로 만들기</h2>
    ${admin ? `<div class="seg" style="margin-bottom:12px"><button type="button" data-act="evmode" data-v="kdk" class="${mode === 'kdk' ? 'on' : ''}">KDK</button><button type="button" data-act="evmode" data-v="event" class="${mode === 'event' ? 'on' : ''}">일반 대회</button></div>` : ''}
    ${mode === 'kdk' ? kdkFormHtml() : `<p class="help" style="margin-top:0">날짜를 대회로 지정하면 그날 경기는 대회 기록으로만 집계되고, 평소 순위와 통계에서는 빠져요.</p>
    <form id="eventform" class="row" autocomplete="off">
      <input type="date" data-ev="date" value="${esc(evForm.date || today())}" required>
      <input type="text" data-ev="name" value="${esc(evForm.name)}" placeholder="대회 이름 (예: 송년 대회)" style="flex:1;min-width:160px" required>
      <button class="primary" type="submit" ${busy ? 'disabled' : ''}>지정</button>
    </form>`}</div>`;
  return createCard + `<div class="card"><h2>대회 · KDK 목록<small>${evs.length}개</small></h2>
  ${evs.length ? evs.map(ev => {
    const res = eventResult(ev);
    const win = res.ind.filter(r => r.rank === 1 && r.n > 0);
    const kd = isKdk(ev), done = kd ? res.ms.length >= res.total : true;
    return `<button class="evrow" data-act="event" data-id="${esc(ev.id)}">
      <span class="evname">${kd ? '<span class="badge">KDK</span> ' : '🏆 '}${esc(ev.name)}</span>
      <span class="muted small">${dayLabel(ev.date)} · ${kd ? `${res.ms.length}/${res.total}경기 · ${res.ind.length}명` : res.ms.length + '경기'}</span>
      <span class="small">${win.length && done ? '우승 ' + win.map(r => esc(nameOf(r.id))).join(', ') : kd && res.ms.length ? '진행 중' : (ev.date > today() ? '예정' : '경기 기록 없음')}</span></button>`;
  }).join('') : '<p class="muted small">아직 대회나 KDK가 없어요.</p>'}
  </div>`;
}
function kdkFormHtml(){
  if (!kdkForm) kdkForm = newKdkForm();
  const f = kdkForm, info = kdkFormInfo(f);
  const list = visiblePlayers().filter(p => p.active !== false).sort((a, b) => nameCmp(a.name, b.name));
  return `<form id="kdkform" autocomplete="off">
    <p class="help" style="margin-top:0">참가자를 고르면 매 경기 파트너와 상대가 바뀌는 대진표를 만들어 줘요. KDK 경기는 평소 순위·통계에서 빠지고 여기서 따로 순위를 매겨요.</p>
    <div class="row" style="gap:10px;margin-bottom:10px">
      <label class="field" style="margin:0"><span>날짜</span><input type="date" data-kf="date" value="${esc(f.date)}"></label>
      <label class="field" style="margin:0;flex:1;min-width:150px"><span>이름</span><input type="text" data-kf="name" value="${esc(f.name)}" placeholder="예: 12월 정기 KDK"></label>
    </div>
    <div class="field"><span>참가자 (${info.n}명 선택)</span>
      <div class="pickgrid">${list.map(p => `<button type="button" class="pick ${f.sel.includes(p.id) ? 'on' : ''}" data-act="kdkpick" data-id="${esc(p.id)}">${esc(p.name)}</button>`).join('')}
      ${f.guests.map((g, i) => `<button type="button" class="pick on guest" data-act="kdkunguest" data-i="${i}">${esc(g)} ✕</button>`).join('')}</div>
      <div class="row" style="margin-top:6px"><input type="text" data-kf="guest" value="${esc(f.guest)}" placeholder="게스트·새 선수 이름" style="flex:1;min-width:140px"><button type="button" class="ghost tiny" data-act="kdkguest">추가</button></div>
    </div>
    <div class="row" style="gap:14px">
      <label class="field" style="margin:0"><span>1인당 경기 수</span><select data-kf="per">${[3, 4, 5, 6].map(v => `<option value="${v}" ${+f.per === v ? 'selected' : ''}>${v}경기</option>`).join('')}</select></label>
      <label class="field" style="margin:0"><span>코트 수</span><select data-kf="courts">${[1, 2, 3, 4].map(v => `<option value="${v}" ${+f.courts === v ? 'selected' : ''}>${v}면</option>`).join('')}</select></label>
    </div>
    <p class="help">${info.err ? `<span class="err">${esc(info.err)}</span>` : `총 <b>${info.M}경기</b> · 코트 ${info.courts}면에서 <b>${info.R}라운드</b> · 규칙: ${state.kdkWin}게임 선승${state.kdkDraw ? `, ${state.kdkWin - 1}:${state.kdkWin - 1} 무승부` : ', 무승부 없음'} · 순위 ${KDK_RANK[state.kdkRank].label}`}</p>
    <div class="row end"><button class="primary" type="submit" ${info.err || busy ? 'disabled' : ''}>대진표 만들기</button></div>
  </form>`;
}
function kdkView(ev){
  const { ms, ind, total } = kdkResult(ev);
  const cfg = ev.config || {}, slots = kdkSlots(ev);
  const bySlot = new Map(ms.map(m => [m.slot, m]));
  const ed = canEditKdk(ev), done = ms.length >= total;
  const back = `<button class="back" data-act="tab" data-v="events">‹ 대회 목록</button>`;
  const head = `<div class="card evhead"><div class="muted small">${dayLabel(ev.date)} · <span class="badge">KDK</span></div>
    ${ed ? `<input class="evtitle" type="text" data-evname="${esc(ev.id)}" value="${esc(ev.name)}">` : `<h2 class="evtitle">${esc(ev.name)}</h2>`}
    <div class="muted small">참가 ${(cfg.players || []).length}명 · 1인당 ${cfg.per}경기 · 코트 ${cfg.courts}면 · 진행 ${ms.length}/${total}경기</div></div>`;
  const rankLabel = KDK_RANK[state.kdkRank].label;
  const row = r => `<tr class="${r.rank === 1 && r.n ? 'rank1' : ''}"><td>${r.n ? r.rank : '–'}</td><td class="name">${plink(r.id)}</td><td>${r.n}</td><td>${r.w}</td><td>${r.d}</td><td>${r.l}</td><td>${diffCell(r.diff)}</td><td>${r.n ? pct(r.rate) : '–'}</td></tr>`;
  const podiumHtml = ms.length ? podium(ind.filter(r => r.n > 0)) : '';
  const roundsHtml = (cfg.rounds || []).map((rd, r) => {
    const playing = new Set(rd.flatMap(g => g.a.concat(g.b)));
    const resting = (cfg.players || []).filter(id => !playing.has(id));
    return `<div class="card kround"><h2>${r + 1}라운드</h2>${rd.map((g, j) => {
      const m = bySlot.get(r + '-' + j);
      const aw = m && m.sa > m.sb, bw = m && m.sb > m.sa;
      const can = m ? canEdit(m) : canAdd();
      return `<div class="kgame"><span class="muted small">코트 ${j + 1}</span>
        <span class="side ${aw ? 'win' : ''}">${names(g.a)}</span>
        ${m ? `<span class="score">${m.sa} : ${m.sb}${isDraw(m) ? '<span class="drawtag">무승부</span>' : ''}</span>` : '<span class="score muted">vs</span>'}
        <span class="side b ${bw ? 'win' : ''}">${names(g.b)}</span>
        ${can ? `<button class="${m ? 'x' : 'primary tiny'}" data-act="kdkscore" data-id="${esc(ev.id)}" data-slot="${r}-${j}">${m ? '✎' : '점수'}</button>` : '<span></span>'}</div>`;
    }).join('')}${resting.length ? `<div class="muted small" style="margin-top:6px">쉬는 사람: ${resting.map(id => esc(nameOf(id))).join(', ')}</div>` : ''}</div>`;
  }).join('');
  return back + head + `
  ${podiumHtml ? `<div class="card"><h2>${done ? '시상' : '현재 순위 1~3위'}<small>${rankLabel}</small></h2>${podiumHtml}</div>` : ''}
  <div class="card"><h2>순위<small>${rankLabel}${done ? '' : ' · 진행 중'}</small></h2>
    <div class="tablewrap"><table><thead><tr><th>순위</th><th class="name">이름</th><th>경기</th><th>승</th><th>무</th><th>패</th><th>득실</th><th>승률</th></tr></thead><tbody>${ind.map(row).join('')}</tbody></table></div></div>
  ${roundsHtml}
  ${ed ? `<div class="card"><h2>KDK 관리</h2><p class="help" style="margin-top:0">이름은 위 제목을 눌러 고칠 수 있어요. 점수를 넣기 전까지는 대진표를 다시 섞을 수 있어요. KDK를 지우면 입력한 결과도 휴지통으로 옮겨져요.</p>
    <div class="row end">${ms.length ? '' : `<button class="ghost" data-act="kdkshuffle" data-id="${esc(ev.id)}">다시 섞기</button>`}<button class="danger" data-act="kdkdelete" data-id="${esc(ev.id)}">KDK 지우기</button></div></div>` : ''}`;
}
function kdkScoreDialog(ev, g, m){
  return new Promise(res => {
    const W = state.kdkWin, D = state.kdkDraw, maxLo = D ? W - 2 : W - 1, quick = [];
    for (let i = 0; i <= maxLo; i++) quick.push(W + ':' + i);
    if (D) quick.push((W - 1) + ':' + (W - 1));
    for (let i = 0; i <= maxLo; i++) quick.push(i + ':' + W);
    const d = document.createElement('div'); d.className = 'modal-bg';
    d.innerHTML = `<div class="modal"><h2 style="margin:0 0 10px;font-size:17px">점수 입력</h2>
      <div class="kdlg"><b>${esc(g.a.map(nameOf).join(' · '))}</b><span class="muted">vs</span><b>${esc(g.b.map(nameOf).join(' · '))}</b></div>
      <div class="scorebox"><input type="number" min="0" max="99" inputmode="numeric" class="k-sa" value="${m ? m.sa : ''}"><b>:</b><input type="number" min="0" max="99" inputmode="numeric" class="k-sb" value="${m ? m.sb : ''}"></div>
      <div class="quick">${quick.map(q => `<button type="button" data-q="${q}">${q}</button>`).join('')}</div>
      <div class="err k-err" style="min-height:1em"></div>
      <div class="row" style="justify-content:space-between;margin-top:6px">
        ${m ? '<button class="ghost k-clear" style="color:var(--loss)">결과 지우기</button>' : '<span></span>'}
        <span class="row"><button class="ghost k-cancel">취소</button><button class="primary k-save">저장</button></span></div></div>`;
    const close = v => { d.remove(); res(v); };
    d.addEventListener('click', e => {
      if (e.target === d || e.target.closest('.k-cancel')) return close(null);
      const q = e.target.closest('[data-q]');
      if (q) { const [x, y] = q.dataset.q.split(':'); d.querySelector('.k-sa').value = x; d.querySelector('.k-sb').value = y; return; }
      if (e.target.closest('.k-clear')) return close({ clear: true });
      if (e.target.closest('.k-save')) {
        const sa = parseInt(d.querySelector('.k-sa').value, 10), sb2 = parseInt(d.querySelector('.k-sb').value, 10);
        const err = !Number.isFinite(sa) || !Number.isFinite(sb2) || sa < 0 || sb2 < 0 ? '점수를 입력해 주세요.' : kdkScoreErr(sa, sb2);
        if (err) { d.querySelector('.k-err').textContent = err; return; }
        close({ sa, sb: sb2 });
      }
    });
    document.body.appendChild(d);
  });
}
function eventView(eid){
  const kev = liveEvents().find(e => e.id === eid);
  if (isKdk(kev)) return kdkView(kev);
  const ev = kev;
  if (!ev) { view = 'events'; return eventsView(); }
  const { ms, ind, prs } = eventResult(ev);
  const back = `<button class="back" data-act="tab" data-v="events">‹ 대회 목록</button>`;
  const admin = canAdmin();
  const head = `<div class="card evhead"><div class="muted small">${dayLabel(ev.date)}</div>
    ${admin ? `<input class="evtitle" type="text" data-evname="${esc(ev.id)}" value="${esc(ev.name)}">` : `<h2 class="evtitle">🏆 ${esc(ev.name)}</h2>`}
    <div class="muted small">${ms.length}경기 · 참가 ${ind.length}명</div></div>`;
  if (!ms.length) return back + head + `<div class="card empty">아직 이 날 입력된 경기가 없어요. 경기 입력 탭에서 날짜를 ${esc(ev.date)}로 골라 입력하면 여기에 집계돼요.</div>` + eventAdmin(ev);
  const row = r => `<tr class="${r.rank === 1 ? 'rank1' : ''}"><td>${r.rank}</td><td class="name">${r.ids ? names(r.ids) : plink(r.id)}</td><td>${r.n}</td><td>${wdl(r)}</td><td><b>${pct(r.rate)}</b></td><td>${diffCell(r.diff)}</td></tr>`;
  const table = (rows, label) => `<div class="tablewrap"><table><thead><tr><th>순위</th><th class="name">${label}</th><th>경기</th><th>승-무-패</th><th>승률</th><th>게임 득실</th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>`;
  return back + head + `
  <div class="card"><h2>개인 시상<small>그날 경기만 · 승률 → 승수 → 게임 득실 순</small></h2>${podium(ind)}</div>
  ${prs.length ? `<div class="card"><h2>복식 조합 시상</h2>${podium(prs)}</div>` : ''}
  <div class="card"><h2>개인 순위 전체</h2>${table(ind, '이름')}</div>
  ${prs.length ? `<div class="card"><h2>조합 순위 전체</h2>${table(prs, '조합')}</div>` : ''}
  <div class="card"><h2>대회 경기<small>${ms.length}경기</small></h2>${matchList(ms)}</div>
  ${eventAdmin(ev)}`;
}
function eventAdmin(ev){
  if (!canAdmin()) return '';
  return `<div class="card"><h2>대회 관리</h2><p class="help" style="margin-top:0">대회 이름은 위 제목을 눌러 고칠 수 있어요. 대회 지정을 해제하면 이 날 경기는 다시 평소 통계에 들어가요.</p>
    <div class="row end"><button class="danger" data-act="delevent" data-id="${esc(ev.id)}">대회 지정 해제</button></div></div>`;
}
function playerSeasonsCard(pid){
  const rows = [];
  for (const x of liveSeasons()) {
    const { P, q } = seasonResult(x);
    const r = P[pid]; if (!r) continue;
    const qr = q.find(y => y.id === pid);
    rows.push(`<tr><td>${qr ? (qr.rank <= 3 ? MEDAL[qr.rank - 1] : qr.rank + '위') : '<span class="muted small">-</span>'}</td><td class="name">${esc(x.name)}</td><td>${r.n}</td><td>${wdl(r)}</td><td>${pct(r.rate)}</td></tr>`);
  }
  if (!rows.length) return '';
  return `<div class="card"><h2>기수별 성적<small>복식 · '-'는 ${state.minGames}경기 미만</small></h2><div class="tablewrap"><table><thead><tr><th>순위</th><th class="name">기수</th><th>경기</th><th>승-무-패</th><th>승률</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></div>`;
}
function playerEventsCard(pid){
  const rows = [];
  for (const ev of liveEvents()) {
    const { ind } = eventResult(ev);
    const r = ind.find(x => x.id === pid && x.n > 0);
    if (r) rows.push(`<tr><td>${r.rank <= 3 ? MEDAL[r.rank - 1] : r.rank + '위'}</td><td class="name"><a class="p" data-act="event" data-id="${esc(ev.id)}">${esc(ev.name)}</a>${isKdk(ev) ? ' <span class="badge">KDK</span>' : ''} <span class="muted small">${esc(ev.date)}</span></td><td>${wdl(r)}</td><td>${pct(r.rate)}</td></tr>`);
  }
  if (!rows.length) return '';
  return `<div class="card"><h2>대회 성적</h2><div class="tablewrap"><table><tbody>${rows.join('')}</tbody></table></div></div>`;
}

function adminCard(){
  if (isAdmin) return `<div class="card"><h2>관리자</h2><p class="help" style="margin-top:0">관리자로 로그인되어 있어요${adminEmail ? ' (' + esc(adminEmail) + ')' : ''}. 지난 기록 삭제·되살리기, 선수 수정, 설정 변경을 할 수 있어요.</p>
    <div class="row end"><button class="ghost" data-act="logout">로그아웃</button></div></div>`;
  if (signedIn) return `<div class="card"><h2>관리자</h2><p class="err">이 계정은 관리자로 등록되어 있지 않아요.</p><div class="row end"><button class="ghost" data-act="logout">로그아웃</button></div></div>`;
  return `<div class="card"><h2>관리자 로그인</h2>
    <p class="help" style="margin-top:0">회원은 로그인 없이 경기를 입력할 수 있어요. 기록 전체를 고치려면 관리자 로그인이 필요해요.</p>
    <form id="loginform" autocomplete="on">
      <label class="field"><span>이메일</span><input type="email" name="email" autocomplete="username" required></label>
      <label class="field"><span>비밀번호</span><input type="password" name="password" autocomplete="current-password" required></label>
      <div class="row end"><button class="primary" type="submit" ${conn === 'ok' ? '' : 'disabled'}>로그인</button></div>
    </form></div>`;
}
function kdkRulesCard(ed){
  const W = state.kdkWin;
  return `<div class="card"><h2>KDK 규칙</h2>
    <p class="help" style="margin-top:0">KDK 경기의 점수 규칙과 순위 기준이에요. 평소 경기 설정과는 따로예요. 바꾸면 지난 KDK 순위도 새 기준으로 다시 계산돼요.${ed ? '' : ' 규칙은 관리자만 바꿀 수 있어요.'}</p>
    <label class="field"><span>순위 기준</span><select data-set="kdkRank" ${ed ? '' : 'disabled'}>${opt(Object.entries(KDK_RANK).map(([k, v]) => [k, v.label]), state.kdkRank)}</select></label>
    <div class="row" style="gap:14px">
      <label class="field" style="margin:0"><span>몇 게임 선승</span><select data-set="kdkWin" ${ed ? '' : 'disabled'}>${[4, 5, 6, 7, 8].map(v => `<option value="${v}" ${W === v ? 'selected' : ''}>${v}게임</option>`).join('')}</select></label>
      <label class="field" style="margin:0"><span>무승부</span><select data-set="kdkDraw" ${ed ? '' : 'disabled'}><option value="1" ${state.kdkDraw ? 'selected' : ''}>${W - 1}:${W - 1}이면 무승부</option><option value="0" ${state.kdkDraw ? '' : 'selected'}>무승부 없음 (${W}:${W - 1}까지)</option></select></label>
    </div></div>`;
}
function seasonsCard(ed){
  const list = liveSeasons();
  const sug = nextSeasonSuggestion();
  const f = { name: seasonForm.name || sug.name, start: seasonForm.start || sug.start, end: seasonForm.end || sug.end };
  const cur = currentSeason();
  return `<div class="card"><h2>기수 관리</h2>
    <p class="help" style="margin-top:0">기수 기간에 맞춰 순위를 따로 볼 수 있어요. 코트 사정 등으로 기간이 바뀌면 날짜를 고치면 바로 반영돼요.${ed ? '' : ' 기수 수정은 관리자만 할 수 있어요.'}</p>
    ${ed ? `<label class="field"><span>기본 단위 (다음 기수 자동 제안용)</span><select data-set="seasonUnit" style="width:140px">${opt([['quarter', '분기'], ['half', '반기'], ['year', '연']], state.seasonUnit)}</select></label>` : ''}
    ${list.length ? `<div class="seasonlist">${list.map(x => ed ? `<div class="seasonedit">
        <input type="text" data-season="${esc(x.id)}" data-k="name" value="${esc(x.name)}" class="sname">
        <input type="date" data-season="${esc(x.id)}" data-k="start" value="${esc(x.start)}">
        <span class="muted">~</span>
        <input type="date" data-season="${esc(x.id)}" data-k="end" value="${esc(x.end)}">
        ${x === cur ? '<span class="badge">진행 중</span>' : ''}
        <button class="x" data-act="delseason" data-id="${esc(x.id)}" title="삭제">✕</button></div>`
      : `<div class="seasonedit">${seasonText(x)} ${x === cur ? '<span class="badge">진행 중</span>' : ''}</div>`).join('')}</div>` : '<p class="muted small">아직 등록된 기수가 없어요.</p>'}
    ${ed ? `<form id="seasonform" class="seasonedit add" autocomplete="off">
        <input type="text" data-sf="name" value="${esc(f.name)}" class="sname" placeholder="이름">
        <input type="date" data-sf="start" value="${esc(f.start)}">
        <span class="muted">~</span>
        <input type="date" data-sf="end" value="${esc(f.end)}">
        <button class="primary tiny" type="submit" ${busy ? 'disabled' : ''}>기수 추가</button></form>
      <p class="help">다음 기수 제안(${UNIT_LABEL[state.seasonUnit]} 단위, ${periodLabel(f.start, state.seasonUnit)}부터)이 채워져 있어요. 이름과 날짜를 고쳐서 추가해도 돼요.</p>` : ''}
  </div>`;
}
function settingsView(){
  const ed = canAdmin();
  return `${adminCard()}<div class="card"><h2>클럽 설정</h2>
    <p class="help" style="margin-top:0">${ed ? '여기서 바꾸면 모든 회원 화면에 똑같이 적용돼요.' : '설정은 관리자만 바꿀 수 있어요.'}</p>
    <label class="field"><span>클럽 이름</span><input type="text" data-set="club" value="${esc(state.club)}" ${ed ? '' : 'disabled'}></label>
    <label class="field"><span>순위에 들어가는 최소 경기 수</span><input type="number" min="0" max="99" data-set="minGames" value="${state.minGames}" style="width:100px" ${ed ? '' : 'disabled'}></label>
    <label class="field"><span>무승부 게임 스코어 (이 점수에서 끝나면 무승부, 그 외에는 ${state.drawAt + 1}게임 선승)</span><div class="row"><input type="number" min="1" max="20" data-set="drawAt" value="${state.drawAt}" style="width:80px" ${ed ? '' : 'disabled'}><span class="muted">: ${state.drawAt}</span></div></label>
    <label class="field"><span>승률 계산 방식</span><select data-set="drawMode" ${ed ? '' : 'disabled'}>${opt([['half', '무승부 = 0.5승  (승 + 무×0.5) ÷ 경기'], ['exclude', '무승부 제외  승 ÷ (승 + 패)']], state.drawMode)}</select></label>
  </div>
  ${seasonsCard(ed)}
  ${kdkRulesCard(ed)}
  <div class="card"><h2>앱으로 설치하기</h2>
    <p class="help" style="margin:0">
      <b>아이폰:</b> 사파리에서 이 페이지 → 공유 버튼 → '홈 화면에 추가'<br>
      <b>안드로이드:</b> 크롬에서 이 페이지 → 메뉴(⋮) → '앱 설치' 또는 '홈 화면에 추가'</p></div>
  <div class="card"><h2>백업 · 내보내기</h2>
    <div class="row"><button class="ghost" data-act="copyjson">백업 데이터 복사</button><button class="ghost" data-act="copycsv">경기 기록 CSV 복사 (엑셀용)</button></div>
    ${ed ? `<p class="help" style="margin-top:14px">백업 데이터를 붙여 넣으면 없는 선수와 경기만 추가돼요. 지금 기록은 지워지지 않아요.</p>
    <textarea id="restore" placeholder='{"players": [...], "matches": [...]}'></textarea>
    <div class="row end" style="margin-top:8px"><button class="ghost" data-act="import">가져오기</button></div>` : ''}
  </div>`;
}

/* ---------- 아이콘 변경 안내 (홈 화면에 설치해서 쓰는 사람에게 한 번) ---------- */
const ICON_NOTICE_KEY = 'dungji-icon-notice-v2';
const APP_URL = 'https://leejaeyong005-tech.github.io/dungji-tennis/';
const isStandalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
function iconNotice(){
  if (!isStandalone()) return '';
  try { if (localStorage.getItem(ICON_NOTICE_KEY)) return ''; } catch (e) { return ''; }
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const steps = ios
    ? `<li>홈 화면의 둥지 아이콘을 길게 눌러 <b>앱 제거 → 홈 화면에서 제거</b></li><li><b>사파리</b>에서 앱 주소를 열고 <b>공유 버튼 → 홈 화면에 추가</b></li>`
    : `<li>홈 화면의 둥지 아이콘을 길게 눌러 <b>제거</b>(또는 앱 정보 → 제거)</li><li><b>크롬</b>에서 앱 주소를 열고 <b>메뉴(⋮) → 앱 설치</b></li>`;
  return `<div class="card evnote notice"><b>🎾 앱 아이콘이 새 엠블럼으로 바뀌었어요</b><br>
    홈 화면 아이콘이 아직 예전 그림이면 아래처럼 다시 설치해 주세요. 경기 기록은 서버에 있어서 지워지지 않아요.
    <ol>${steps}</ol>
    <span class="muted small">관리자는 다시 설치한 뒤 설정 탭에서 한 번 더 로그인해 주세요.</span>
    <div class="row end" style="margin-top:8px"><button class="ghost tiny" data-act="copyurl">앱 주소 복사</button><button class="primary tiny" data-act="iconnotice">확인했어요</button></div></div>`;
}

/* ---------- helpers ---------- */
let toastTimer;
function toast(msg){
  let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), 2800);
}
function ask(msg, ok, danger){
  return new Promise(res => {
    const d = document.createElement('div'); d.className = 'modal-bg';
    d.innerHTML = `<div class="modal"><p>${esc(msg)}</p><div class="row end"><button class="ghost" data-r="0">취소</button><button class="${danger ? 'danger' : 'primary'}" data-r="1">${esc(ok || '확인')}</button></div></div>`;
    d.addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b || e.target === d) { d.remove(); res(!!b && b.dataset.r === '1'); } });
    document.body.appendChild(d);
  });
}
// 선수 정보 수정 창: 이름, 활동/휴면, 삭제. 저장을 눌러야 반영
function playerDialog(p, nMatches){
  return new Promise(res => {
    const d = document.createElement('div'); d.className = 'modal-bg';
    d.innerHTML = `<div class="modal"><h2 style="margin:0 0 12px;font-size:17px">선수 정보 수정</h2>
      <label class="field"><span>이름</span><input type="text" class="pd-name" value="${esc(p.name)}" maxlength="30"></label>
      <div class="field"><span>상태</span><div class="seg pd-seg"><button type="button" data-v="1" class="${p.active !== false ? 'on' : ''}">활동</button><button type="button" data-v="0" class="${p.active === false ? 'on' : ''}">휴면</button></div>
        <span class="help" style="margin:4px 0 0">휴면 선수는 경기 입력 목록에서 빠지지만 기록은 남아요.</span></div>
      <div class="err pd-err" style="min-height:1em"></div>
      <div class="row" style="justify-content:space-between;margin-top:6px">
        ${nMatches ? `<span class="muted small">경기 기록 ${nMatches}건이 있어 삭제할 수 없어요</span>` : '<button class="ghost pd-del" style="color:var(--loss)">선수 삭제</button>'}
        <span class="row"><button class="ghost pd-cancel">취소</button><button class="primary pd-save">저장</button></span>
      </div></div>`;
    let active = p.active !== false;
    const close = v => { d.remove(); res(v); };
    d.addEventListener('click', e => {
      if (e.target === d || e.target.closest('.pd-cancel')) return close(null);
      const sb2 = e.target.closest('.pd-seg button');
      if (sb2) { active = sb2.dataset.v === '1'; d.querySelectorAll('.pd-seg button').forEach(b => b.classList.toggle('on', b === sb2)); return; }
      if (e.target.closest('.pd-del')) return close({ del: true });
      if (e.target.closest('.pd-save')) {
        const name = d.querySelector('.pd-name').value.trim();
        const err = !name ? '이름을 비울 수 없어요.' : state.players.some(x => x !== p && x.name === name) ? '같은 이름의 선수가 이미 있어요.' : '';
        if (err) { d.querySelector('.pd-err').textContent = err; return; }
        if (name === p.name && active === (p.active !== false)) return close(null);
        close({ name, active });
      }
    });
    d.querySelector('.pd-name').addEventListener('keydown', e => { if (e.key === 'Enter') d.querySelector('.pd-save').click(); });
    document.body.appendChild(d);
    setTimeout(() => d.querySelector('.pd-name').focus(), 0);
  });
}
function showText(title, text){
  const d = document.createElement('div'); d.className = 'modal-bg';
  d.innerHTML = `<div class="modal"><p>${esc(title)}</p><textarea readonly style="min-height:200px">${esc(text)}</textarea><div class="row end" style="margin-top:10px"><button class="primary" data-r="1">닫기</button></div></div>`;
  d.addEventListener('click', e => { if (e.target.closest('[data-r]') || e.target === d) d.remove(); });
  document.body.appendChild(d); const ta = $('textarea', d); ta.focus(); ta.select();
}
async function copy(text, label){
  try { await navigator.clipboard.writeText(text); toast(label + ' 복사했어요.'); }
  catch (e) { showText('자동 복사가 안 돼서 아래 내용을 직접 복사해 주세요.', text); }
}
function csv(){
  const q = v => /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  const rows = [['날짜', '종류', '팀A', '팀A 점수', '팀B 점수', '팀B', '승리', '대회', '메모']];
  for (const m of live().sort(byDate)) rows.push([m.date, m.type === 'D' ? '복식' : '단식', m.a.map(nameOf).join(' / '), String(m.sa), String(m.sb), m.b.map(nameOf).join(' / '), m.sa > m.sb ? 'A' : m.sb > m.sa ? 'B' : '무승부', isKdkMatch(m) ? KDK.get(m.event_id).name + ' (KDK)' : EV.has(m.date) ? EV.get(m.date).name : '', m.note || '']);
  return rows.map(r => r.map(q).join(',')).join('\n');
}
function go(v, pid){ view = v; viewPid = pid || null; if (VIEWS.includes(v) && location.hash.slice(1) !== v) { try { history.replaceState(null, '', '#' + v); } catch (e) {} } render(); window.scrollTo(0, 0); }
const settingsRow = () => ({ club: state.club, min_games: state.minGames, draw_at: state.drawAt, draw_mode: state.drawMode, season_unit: state.seasonUnit, kdk_rank: state.kdkRank, kdk_win: state.kdkWin, kdk_draw: state.kdkDraw });

/* ---------- events ---------- */
const root = $('#root');
root.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act, id = el.dataset.id;
  switch (act) {
    case 'tab': go(el.dataset.v); break;
    case 'iconnotice': try { localStorage.setItem(ICON_NOTICE_KEY, '1'); } catch (e) {} render(); break;
    case 'copyurl': copy(APP_URL, '앱 주소를'); break;
    case 'player': go('player', id); break;
    case 'event': viewEid = id; go('event'); break;
    case 'evmode': evMode = el.dataset.v === 'event' ? 'event' : 'kdk'; render(); break;
    case 'kdkpick': { if (!kdkForm) break; const i = kdkForm.sel.indexOf(id); if (i >= 0) kdkForm.sel.splice(i, 1); else kdkForm.sel.push(id); render(); break; }
    case 'kdkunguest': { if (!kdkForm) break; kdkForm.guests.splice(+el.dataset.i, 1); render(); break; }
    case 'kdkguest': {
      if (!kdkForm) break;
      const n = (kdkForm.guest || '').trim(); kdkForm.guest = '';
      if (!n) { render(); break; }
      const p = visiblePlayers().find(x => x.name === n);
      if (p) { if (!kdkForm.sel.includes(p.id)) kdkForm.sel.push(p.id); }
      else if (!kdkForm.guests.includes(n)) kdkForm.guests.push(n);
      render(); setTimeout(() => { const i = $('[data-kf="guest"]'); if (i) i.focus(); }, 0);
      break;
    }
    case 'kdkscore': {
      const ev = KDK.get(id), slot = el.dataset.slot; if (!ev || !slot) break;
      const [r, j] = slot.split('-').map(Number); const g = ev.config.rounds[r] && ev.config.rounds[r][j]; if (!g) break;
      const m = kdkMatches(ev).find(x => x.slot === slot);
      if (m ? !canEdit(m) : !canAdd()) break;
      const out = await kdkScoreDialog(ev, g, m); if (!out) break; mark();
      if (out.clear) {
        m.deleted_at = new Date().toISOString(); render();
        if (await run('결과 지우기', () => sb.from('matches').update({ deleted_at: m.deleted_at }).eq('id', m.id))) toast('결과를 지웠어요.');
      } else if (m) {
        m.sa = out.sa; m.sb = out.sb; render();
        if (await run('점수 수정', () => sb.from('matches').update({ sa: out.sa, sb: out.sb }).eq('id', m.id))) toast('점수를 고쳤어요.');
      } else {
        const nm = { id: uid(), t: Date.now(), date: ev.date, type: 'D', a: g.a, b: g.b, sa: out.sa, sb: out.sb, note: '', deleted_at: null, created_at: new Date().toISOString(), event_id: ev.id, slot };
        state.matches.push(nm); render();
        if (await run('점수 입력', () => sb.from('matches').insert(matchRowDb(nm)))) toast('점수를 넣었어요.');
      }
      break;
    }
    case 'kdkshuffle': {
      const ev = KDK.get(id); if (!ev || !canEditKdk(ev) || kdkMatches(ev).length) break; mark();
      const c = ev.config, rounds = makeKdkSchedule(c.players, c.per, c.courts);
      if (!rounds) { toast('대진표를 다시 만들지 못했어요.'); break; }
      ev.config = Object.assign({}, c, { rounds }); render();
      if (await run('다시 섞기', () => sb.from('events').update({ config: ev.config }).eq('id', id))) toast('대진표를 다시 섞었어요.');
      break;
    }
    case 'kdkdelete': {
      const ev = KDK.get(id); if (!ev || !canEditKdk(ev)) break; mark();
      const ms = kdkMatches(ev);
      if (!(await ask(`'${ev.name}' KDK를 지울까요?${ms.length ? `\n입력한 결과 ${ms.length}경기도 휴지통으로 옮겨져요.` : ''}`, '지우기', true))) break;
      const now = new Date().toISOString();
      ev.deleted_at = now; ms.forEach(m => { m.deleted_at = now; }); reindex(); go('events');
      if (await run('KDK 지우기', async () => {
        const r1 = await sb.from('events').update({ deleted_at: now }).eq('id', id); if (r1.error) throw r1.error;
        return ms.length ? sb.from('matches').update({ deleted_at: now }).eq('event_id', id) : null;
      })) toast('KDK를 지웠어요.');
      break;
    }
    case 'seasonview': filter.period = 'season:' + id; periodTouched = true; go('ranking'); break;
    case 'delseason': {
      if (!canAdmin()) break; mark();
      const x = seasonById(id); if (!x) break;
      if (!(await ask(`'${x.name}' 기수를 삭제할까요?\n경기 기록은 그대로 남고, 기수 구분만 없어져요.`, '삭제', true))) break;
      x.deleted_at = new Date().toISOString(); applyDefaultPeriod(); render();
      if (await run('기수 삭제', () => sb.from('seasons').update({ deleted_at: x.deleted_at }).eq('id', id))) toast('기수를 삭제했어요.');
      break;
    }
    case 'delevent': {
      if (!canAdmin()) break; mark();
      const ev = liveEvents().find(e => e.id === id); if (!ev) break;
      if (!(await ask(`'${ev.name}' (${ev.date}) 대회 지정을 해제할까요?\n이 날 경기는 다시 평소 순위와 통계에 들어가요. 경기 기록은 지워지지 않아요.`, '해제', true))) break;
      ev.deleted_at = new Date().toISOString(); reindex(); go('events');
      if (await run('대회 해제', () => sb.from('events').update({ deleted_at: ev.deleted_at }).eq('id', id))) toast('대회 지정을 해제했어요.');
      break;
    }
    case 'refresh': conn = 'loading'; render(); await load(); toast('최신 기록을 불러왔어요.'); break;
    case 'trash': showTrash = !showTrash; render(); break;
    case 'sort': { const k = el.dataset.k; if (sort.key === k) sort.dir *= -1; else sort = { key: k, dir: 1 }; render(); break; }
    case 'ftype': form.type = el.dataset.v; if (form.type === 'S') { form.a2 = ''; form.b2 = ''; } render(); break;
    case 'quick': { const [x, y] = el.dataset.v.split(':'); form.sa = x; form.sb = y; render(); break; }
    case 'delmatch': {
      const m = state.matches.find(x => x.id === id); if (!m || !canTrash(m)) break; mark();
      if (!(await ask(`${m.date}  ${m.a.map(nameOf).join('·')} ${m.sa}:${m.sb} ${m.b.map(nameOf).join('·')}\n이 경기를 휴지통으로 옮길까요? 경기 기록 탭 아래 휴지통에서 되살릴 수 있어요.`, '휴지통으로', true))) break;
      m.deleted_at = new Date().toISOString(); render();
      if (await run('삭제', () => sb.from('matches').update({ deleted_at: m.deleted_at }).eq('id', id))) toast('휴지통으로 옮겼어요.');
      break;
    }
    case 'editmatch': {
      const m = state.matches.find(x => x.id === id); if (!m || !canEdit(m)) break;
      const D = m.type === 'D';
      form = { date: m.date, type: m.type, a1: m.a[0] || '', a2: D ? m.a[1] || '' : '', b1: m.b[0] || '', b2: D ? m.b[1] || '' : '', sa: String(m.sa), sb: String(m.sb), note: m.note || '', err: '', editId: m.id };
      go('add');
      break;
    }
    case 'canceledit': form = { date: form.date, type: 'D', a1: '', a2: '', b1: '', b2: '', sa: '', sb: '', note: '', err: '' }; render(); break;
    case 'purgematch': {
      const m = state.matches.find(x => x.id === id); if (!m || !m.deleted_at || !canEdit(m)) break; mark();
      if (!(await ask(`${m.date}  ${m.a.map(nameOf).join('·')} ${m.sa}:${m.sb} ${m.b.map(nameOf).join('·')}\n이 경기를 완전히 지울까요? 지우면 되돌릴 수 없어요.`, '완전 삭제', true))) break;
      state.matches = state.matches.filter(x => x.id !== id); render();
      if (await run('완전 삭제', () => sb.from('matches').delete().eq('id', id))) toast('경기를 완전히 지웠어요.');
      break;
    }
    case 'purgeall': {
      const del = trash().filter(canEdit); if (!del.length) break; mark();
      const others = trash().length - del.length;
      if (!(await ask(`휴지통의 ${del.length}경기를 완전히 지울까요? 지우면 되돌릴 수 없어요.${others ? `\n(수정 기한이 지난 ${others}경기는 관리자만 지울 수 있어 남겨 둬요)` : ''}`, '휴지통 비우기', true))) break;
      const ids = new Set(del.map(m => m.id));
      state.matches = state.matches.filter(x => !ids.has(x.id)); render();
      if (await run('휴지통 비우기', () => sb.from('matches').delete().in('id', [...ids]))) toast(del.length + '경기를 완전히 지웠어요.');
      break;
    }
    case 'restorematch': {
      const m = state.matches.find(x => x.id === id); if (!m || !canTrash(m)) break; mark();
      m.deleted_at = null; render();
      if (await run('되살리기', () => sb.from('matches').update({ deleted_at: null }).eq('id', id))) toast('경기를 되살렸어요.');
      break;
    }
    case 'editplayer': {
      const p = PM.get(id); if (!p || !canEdit(p)) break;
      const nMatches = state.matches.filter(m => m.a.includes(id) || m.b.includes(id)).length;
      const r = await playerDialog(p, nMatches);
      if (!r) break;
      if (r.del) { el.dataset.act = 'delplayer'; }
      else {
        if (!canEdit(p)) break; mark();
        p.name = r.name; p.active = r.active; render();
        if (await run('선수 정보 수정', () => sb.from('players').update({ name: r.name, active: r.active }).eq('id', id))) toast('선수 정보를 고쳤어요.');
        break;
      }
    }
    // fallthrough: 수정 창에서 '선수 삭제'를 누른 경우
    case 'delplayer': {
      const p = PM.get(id); if (!p || !canEdit(p)) break; mark();
      const n = state.matches.filter(m => m.a.includes(id) || m.b.includes(id)).length;
      if (n) { await ask(`${p.name} 님은 ${n}경기 기록이 있어서 삭제할 수 없어요. (휴지통 경기 포함)\n대신 '휴면'으로 바꾸면 입력 목록에서 빠져요.`, '알겠어요'); break; }
      if (!(await ask(`${p.name} 님을 목록에서 삭제할까요?`, '삭제', true))) break;
      p.deleted_at = new Date().toISOString(); render();
      await run('삭제', () => sb.from('players').update({ deleted_at: p.deleted_at }).eq('id', id));
      break;
    }
    case 'bulkpreview': bulk.preview = parseBulk(bulk.text); render(); break;
    case 'bulkadd': {
      if (!canAdd()) break; mark();
      const ok = (bulk.preview || []).filter(r => !r.err);
      const { add, revive, map } = resolveNames(ok.flatMap(r => [...r.a, ...r.b]));
      let t = Date.now();
      const rows = ok.map(r => ({ id: uid(), t: t++, date: r.date, type: r.type, a: r.a.map(n => map[n]), b: r.b.map(n => map[n]), sa: r.sa, sb: r.sb, note: '', deleted_at: null, created_at: new Date().toISOString() }));
      state.players.push(...add); revive.forEach(p => { p.deleted_at = null; p.active = true; }); reindex();
      state.matches.push(...rows); render();
      const good = await run('경기 추가', async () => { await savePlayers(add, revive); return sb.from('matches').insert(rows.map(matchRowDb)); });
      if (good) { bulk = { text: '', preview: null }; render(); toast(rows.length + '경기를 추가했어요.'); }
      break;
    }
    case 'copyjson': copy(JSON.stringify({ club: state.club, players: state.players, matches: live() }, null, 1), '백업 데이터를'); break;
    case 'copycsv': copy(csv(), 'CSV를'); break;
    case 'logout': await sb.auth.signOut().catch(() => {}); await checkAdmin(); render(); toast('로그아웃했어요.'); break;
    case 'import': {
      if (!canAdmin()) break; mark();
      let d; try { d = JSON.parse($('#restore').value); } catch (err) { toast('백업 데이터 형식이 올바르지 않아요.'); break; }
      if (!d || !Array.isArray(d.matches) || !Array.isArray(d.players)) { toast('선수/경기 정보가 없는 데이터예요.'); break; }
      const oldName = {}; d.players.forEach(p => { oldName[p.id] = p.name; });
      const { add, revive, map } = resolveNames(d.players.map(p => p.name).filter(Boolean));
      const have = new Set(state.matches.map(m => m.id));
      const rows = d.matches.filter(m => m && m.id && !have.has(m.id) && Array.isArray(m.a) && Array.isArray(m.b) && m.a.concat(m.b).every(x => map[oldName[x]]))
        .map(m => ({ id: m.id, t: Number(m.t) || Date.now(), date: m.date, type: m.type === 'S' ? 'S' : 'D', a: m.a.map(x => map[oldName[x]]), b: m.b.map(x => map[oldName[x]]), sa: +m.sa, sb: +m.sb, note: m.note || '', deleted_at: null, created_at: new Date().toISOString() }));
      if (!(await ask(`새 선수 ${add.length}명, 새 경기 ${rows.length}건을 추가할까요?`, '가져오기'))) break;
      state.players.push(...add); reindex(); state.matches.push(...rows); render();
      if (await run('가져오기', async () => { await savePlayers(add, []); return rows.length ? sb.from('matches').insert(rows.map(matchRowDb)) : null; })) { $('#restore') && ($('#restore').value = ''); toast('가져왔어요.'); }
      break;
    }
  }
});
root.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.form) form[t.dataset.form] = t.value;
  else if (t.hasAttribute('data-bulk')) bulk.text = t.value;
  else if (t.hasAttribute('data-np')) newPlayer = t.value;
  else if (t.dataset.ev) evForm[t.dataset.ev] = t.value;
  else if (t.dataset.sf) seasonForm[t.dataset.sf] = t.value;
  else if (t.dataset.kf && kdkForm) kdkForm[t.dataset.kf] = t.value;
});
root.addEventListener('change', async e => {
  const t = e.target;
  if (t.dataset.f) { filter[t.dataset.f] = t.value; if (t.dataset.f === 'period') periodTouched = true; render(); }
  else if (t.dataset.kf && kdkForm) { kdkForm[t.dataset.kf] = t.value; if (t.dataset.kf === 'per' || t.dataset.kf === 'courts') render(); }
  else if (t.dataset.form) { form[t.dataset.form] = t.value; if (t.dataset.form === 'date') render(); }
  else if (t.dataset.set) {
    if (!canAdmin()) return; mark();
    const k = t.dataset.set;
    if (k === 'club') state.club = t.value.trim() || state.club;
    else if (k === 'drawAt') state.drawAt = Math.max(1, parseInt(t.value, 10) || 5);
    else if (k === 'drawMode') state.drawMode = t.value === 'exclude' ? 'exclude' : 'half';
    else if (k === 'kdkRank') state.kdkRank = KDK_RANK[t.value] ? t.value : 'wins_rate_diff';
    else if (k === 'kdkWin') state.kdkWin = Math.max(2, Math.min(9, parseInt(t.value, 10) || 6));
    else if (k === 'kdkDraw') state.kdkDraw = t.value === '1';
    else if (k === 'seasonUnit') { state.seasonUnit = ['quarter', 'half', 'year'].includes(t.value) ? t.value : 'half'; seasonForm = { name: '', start: '', end: '' }; }
    else state.minGames = Math.max(0, parseInt(t.value, 10) || 0);
    render();
    if (await run('설정 저장', () => sb.from('settings').update(settingsRow()).eq('id', 1))) toast('설정을 저장했어요.');
  }
  else if (t.dataset.season) {
    if (!canAdmin()) return; mark();
    const x = seasonById(t.dataset.season); if (!x) return;
    const nv = Object.assign({ name: x.name, start: x.start, end: x.end }, { [t.dataset.k]: t.dataset.k === 'name' ? t.value.trim() : t.value });
    const err = seasonErr(nv.name, nv.start, nv.end, x.id);
    if (err) { toast(err); render(); return; }
    Object.assign(x, nv); applyDefaultPeriod(); render();
    if (await run('기수 수정', () => sb.from('seasons').update({ name: nv.name, start_date: nv.start, end_date: nv.end }).eq('id', x.id))) toast(`'${nv.name}' 기수를 고쳤어요.`);
  }
  else if (t.dataset.evname) {
    const ev = liveEvents().find(e => e.id === t.dataset.evname); const v = t.value.trim();
    if (!ev || !(isKdk(ev) ? canEditKdk(ev) : canAdmin())) return; mark();
    if (!ev || !v || v === ev.name) { render(); return; }
    ev.name = v; reindex(); render();
    if (await run('대회 이름 변경', () => sb.from('events').update({ name: v }).eq('id', ev.id))) toast('대회 이름을 바꿨어요.');
  }
});
root.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'loginform') {
    const fd = new FormData(e.target);
    const btn = e.target.querySelector('button'); btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: String(fd.get('email') || '').trim(), password: String(fd.get('password') || '') });
    if (error) { btn.disabled = false; toast('로그인하지 못했어요. 이메일과 비밀번호를 확인해 주세요.'); return; }
    await checkAdmin(); await load(true);
    toast(isAdmin ? '관리자로 로그인했어요.' : '관리자로 등록된 계정이 아니에요.');
    return;
  }
  if (e.target.id === 'seasonform') {
    if (!canAdmin()) return; mark();
    const sug = nextSeasonSuggestion();
    const name = (seasonForm.name || sug.name).trim(), start = seasonForm.start || sug.start, end = seasonForm.end || sug.end;
    const err = seasonErr(name, start, end, null);
    if (err) { toast(err); return; }
    const x = { id: uid(), name, start, end, deleted_at: null };
    state.seasons = (state.seasons || []).concat(x); seasonForm = { name: '', start: '', end: '' }; applyDefaultPeriod(); render();
    if (await run('기수 추가', () => sb.from('seasons').insert({ id: x.id, name, start_date: start, end_date: end }))) toast(`'${name}' 기수를 추가했어요.`);
    return;
  }
  if (e.target.id === 'kdkform') {
    if (!canAdd() || !kdkForm) return; mark();
    const f = kdkForm, info = kdkFormInfo(f);
    if (info.err) { toast(info.err); return; }
    const { add, revive, map } = resolveNames(f.guests);
    const ids = f.sel.concat(f.guests.map(n => map[n]));
    const rounds = makeKdkSchedule(ids, info.per, info.courts);
    if (!rounds) { toast('대진표를 만들지 못했어요. 인원이나 경기 수를 바꿔 주세요.'); return; }
    const date = f.date || today();
    const name = (f.name || '').trim() || `${+date.slice(5, 7)}월 ${+date.slice(8, 10)}일 KDK`;
    const ev = { id: uid(), date, name, type: 'kdk', config: { players: ids, per: info.per, courts: info.courts, rounds }, deleted_at: null, created_at: new Date().toISOString() };
    state.players.push(...add); revive.forEach(p => { p.deleted_at = null; p.active = true; });
    state.events = (state.events || []).concat(ev); reindex(); kdkForm = null; viewEid = ev.id; go('event');
    if (await run('KDK 만들기', async () => { await savePlayers(add, revive); return sb.from('events').insert({ id: ev.id, date, name, type: 'kdk', config: ev.config }); })) toast('대진표를 만들었어요. 경기 칸의 [점수]를 눌러 결과를 넣어 주세요.');
    return;
  }
  if (e.target.id === 'eventform') {
    if (!canAdmin()) return; mark();
    const date = evForm.date || today(), name = evForm.name.trim();
    if (!name) { toast('대회 이름을 넣어 주세요.'); return; }
    if (EV.has(date)) { toast(date + '은 이미 대회로 지정되어 있어요.'); return; }
    const old = (state.events || []).find(x => x.date === date && !isKdk(x));
    let ev;
    if (old) { old.name = name; old.deleted_at = null; ev = old; }
    else { ev = { id: uid(), date, name, deleted_at: null }; state.events = (state.events || []).concat(ev); }
    reindex(); evForm = { date: '', name: '' }; render();
    const ok = await run('대회 지정', () => old ? sb.from('events').update({ name, deleted_at: null }).eq('id', old.id) : sb.from('events').insert({ id: ev.id, date, name }));
    if (ok) toast(`${date} '${name}' 대회를 지정했어요.`);
    return;
  }
  if (!canAdd()) return; mark();
  if (e.target.id === 'playerform') {
    const ns = [...new Set(newPlayer.split(/[,\n]/).map(s => s.trim()).filter(Boolean))];
    const fresh = ns.filter(n => !visiblePlayers().some(p => p.name === n && p.active !== false));
    newPlayer = '';
    if (!fresh.length) { if (ns.length) toast('이미 등록된 이름이에요.'); render(); return; }
    const { add, revive } = resolveNames(fresh);
    state.players.push(...add); revive.forEach(p => { p.deleted_at = null; p.active = true; }); reindex(); render();
    if (await run('선수 등록', () => savePlayers(add, revive))) toast(fresh.join(', ') + ' 님을 등록했어요.');
    setTimeout(() => { const i = $('[data-np]'); if (i) i.focus(); }, 0);
    return;
  }
  if (e.target.id === 'addform') {
    const D = form.type === 'D';
    const a = D ? [form.a1, form.a2] : [form.a1], b = D ? [form.b1, form.b2] : [form.b1];
    const sa = parseInt(form.sa, 10), sbv = parseInt(form.sb, 10);
    let err = '';
    if (!form.date) err = '날짜를 골라 주세요.';
    else if ([...a, ...b].some(x => !x)) err = '선수를 모두 골라 주세요.';
    else if (new Set([...a, ...b]).size !== a.length + b.length) err = '같은 선수가 두 번 들어가 있어요.';
    else if (!Number.isFinite(sa) || !Number.isFinite(sbv) || sa < 0 || sbv < 0) err = '점수를 입력해 주세요.';
    else err = scoreErr(sa, sbv);
    form.err = err;
    if (err) { render(); return; }
    const editing = form.editId && state.matches.find(x => x.id === form.editId);
    if (editing) {
      if (!canEdit(editing)) { toast('수정할 수 있는 기간이 지났어요. 관리자에게 부탁해 주세요.'); return; }
      const patch = { date: form.date, type: form.type, a, b, sa, sb: sbv, note: form.note.trim() };
      Object.assign(editing, patch);
      form = { date: form.date, type: 'D', a1: '', a2: '', b1: '', b2: '', sa: '', sb: '', note: '', err: '' };
      render();
      if (await run('경기 수정', () => sb.from('matches').update(patch).eq('id', editing.id))) toast('경기를 고쳤어요.');
      return;
    }
    const m = { id: uid(), t: Date.now(), date: form.date, type: form.type, a, b, sa, sb: sbv, note: form.note.trim(), deleted_at: null, created_at: new Date().toISOString() };
    state.matches.push(m);
    form = Object.assign(form, { a1: '', a2: '', b1: '', b2: '', sa: '', sb: '', note: '', err: '' });
    render();
    if (await run('경기 추가', () => sb.from('matches').insert(matchRowDb(m)))) toast('경기를 추가했어요.');
  }
});
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (VIEWS.includes(h) && h !== view) go(h); });

// 다른 회원이 입력한 기록 반영: 앱으로 돌아올 때, 그리고 열려 있는 동안 1분마다
function typing(){ const a = document.activeElement; return a && /INPUT|TEXTAREA|SELECT/.test(a.tagName); }
const onLogin = () => view === 'settings' && !signedIn;   // 로그인 입력 중에는 화면을 새로 그리지 않음
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !busy && !onLogin()) load(true); });
setInterval(() => { if (document.visibilityState === 'visible' && !busy && !typing() && !onLogin() && !$('.modal-bg')) load(true); }, 60000);

/* ---------- start ---------- */
if (loadCache()) conn = 'loading';
render();
try { sb = window.supabase.createClient(SB_URL, SB_KEY); } catch (e) { sb = null; }
async function checkAdmin(){
  isAdmin = false; signedIn = false; adminEmail = '';
  if (!sb) return;
  try {
    const { data } = await sb.auth.getSession();
    const user = data && data.session && data.session.user;
    if (!user) return;
    signedIn = true; adminEmail = user.email || '';
    const r = await sb.rpc('is_admin');
    isAdmin = !r.error && r.data === true;
  } catch (e) {}
}
checkAdmin().then(() => load());
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
})();
