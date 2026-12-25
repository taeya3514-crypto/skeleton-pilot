'use strict';
var DAY = 86400000;
var KEY = 'skeleton_pilot_v2';

function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function md(s) { return s ? s.slice(5).replace('-', '/') : '-'; }
function diffDays(a, b) { return Math.round((Date.parse(a) - Date.parse(b)) / DAY); }

// 위에서 아래로: PH2, PH1, 지상층, 지하층, 기초, 버림 (현재 앱과 같은 순서)
function levels(maxFloor, below) {
  var out = ['PH2', 'PH1'];
  for (var f = maxFloor; f >= 1; f--) out.push(f + 'F');
  for (var b = 1; b <= below; b++) out.push('B' + b + 'F');
  return out.concat(['기초', '버림']);
}

// 칸 상태: done(정상 완료) / late(늦게 완료) / overdue(계획일 지남) / ''
function evalStep(plan, actual, today) {
  if (actual) {
    if (plan && diffDays(actual, plan) > 0) return { cls: 'late', tag: '+' + diffDays(actual, plan) + '일' };
    return { cls: 'done', tag: '완료' };
  }
  if (plan && diffDays(today, plan) > 0) return { cls: 'overdue', tag: 'D+' + diffDays(today, plan) };
  return { cls: '', tag: '' };
}

// 층 소요일수: 이 층 날짜 - 바로 아래층 날짜. 둘 중 하나라도 없으면 null
function cycleDays(rows, i, kind) {
  var cur = rows[i][kind], below = rows[i + 1] && rows[i + 1][kind];
  return cur && below ? diffDays(cur, below) : null;
}

// 평균 소요일수: 계획·실적 일수가 둘 다 있는 층만 비교한다. 없으면 null
function avgCycle(rows) {
  var p = 0, a = 0, n = 0;
  rows.forEach(function (_, i) {
    var pd = cycleDays(rows, i, 'plan'), ad = cycleDays(rows, i, 'actual');
    if (pd !== null && ad !== null) { p += pd; a += ad; n++; }
  });
  return n ? { plan: Math.round(p / n * 10) / 10, actual: Math.round(a / n * 10) / 10, floors: n } : null;
}

function addDays(s, n) { return new Date(Date.parse(s) + n * DAY).toISOString().slice(0, 10); }

// 예상일: 마지막 실적층 위부터, 아래층 예상일 + 계획의 층 일수. 첫 층이 오늘보다 앞서면 오늘로 둔다.
// 반환은 rows와 같은 순서(위→아래), 예측하지 않는 층은 ''
function forecast(rows, today) {
  var out = rows.map(function () { return ''; });
  var top = rows.findIndex(function (r) { return r.actual; });
  var start = top < 0 ? rows.length - 1 : top - 1;
  var prev = top < 0 ? '' : rows[top].actual;
  for (var i = start; i >= 0; i--) {
    var days = cycleDays(rows, i, 'plan');
    var date = prev && days !== null ? addDays(prev, days) : (!prev ? rows[i].plan : '');
    if (!date) break; // 계획 날짜가 비면 그 위는 예측하지 않는다
    if (i === start && date < today) date = today;
    out[i] = prev = date;
  }
  return out;
}

// 이상해 보이는 날짜를 알려 준다. 현장 예외가 있을 수 있어 막지는 않는다.
// values: 위→아래 순서의 그 종류(계획 또는 실적) 날짜, i: 고치는 층
function dateWarnings(values, i, value, kind, today) {
  var out = [];
  var below = values.slice(i + 1).find(Boolean), above = values.slice(0, i).reverse().find(Boolean);
  if (kind === 'actual' && value > today) out.push('실적이 오늘보다 뒤 날짜입니다.');
  if (below && value < below) out.push('아래층(' + md(below) + ')보다 앞선 날짜입니다.');
  if (above && value > above) out.push('위층(' + md(above) + ')보다 늦은 날짜입니다.');
  if (kind === 'actual' && i < values.length - 1 && !values[i + 1]) out.push('바로 아래층 실적이 비어 있습니다.');
  return out;
}

function fakeData(today) {
  return [['301', 25, 14], ['302', 25, 13], ['303', 25, 12], ['304', 25, 9], ['305', 25, 8], ['306', 25, 6], ['307', 25, 5]].map(function (cfg) {
    var rows = levels(cfg[1], 2).map(function (l) { return { floor: l, plan: '', actual: '' }; });
    var order = rows.slice().reverse(); // 버림부터
    order.forEach(function (row, i) {
      var plan = new Date(Date.parse(today) + (i - cfg[2]) * 7 * DAY);
      row.plan = ymd(plan);
      if (i < cfg[2] - 2) row.actual = ymd(new Date(plan.getTime() + (i % 4 === 3 ? 2 * DAY : 0)));
    });
    return { dong: cfg[0], rows: rows };
  });
}

if (typeof document !== 'undefined') (function () {
  var $ = function (id) { return document.getElementById(id); };
  var today = ymd(new Date());

  // 저장소. 연결 설정이 없으면 이 기기에 저장한다. (Supabase 저장소는 remote.js)
  var localStore = {
    load: function () {
      try { var s = JSON.parse(localStorage.getItem(KEY)); if (Array.isArray(s)) return Promise.resolve(s); } catch (e) { /* 새로 만든다 */ }
      return Promise.resolve(fakeData(today));
    },
    save: function () { return Promise.resolve(); },
    persist: function (d) { localStorage.setItem(KEY, JSON.stringify(d)); }
  };

  var store = localStore;
  var data = [];
  var pending = {}; // "동|층|kind" -> 날짜('' = 지움)
  var editing = ''; // 달력 창이 열린 칸
  var lastDate = today; // 빈 칸을 열면 마지막에 고른 날짜를 먼저 보여 준다
  var saving = false;
  var folded = {}; // 동 -> 접힘 여부
  var hideDays = false;
  var times = {};

  function showTimes() {
    $('timing').textContent = [times.load ? '열기 ' + times.load + '초' : '', times.save ? '저장 ' + times.save + '초' : ''].filter(Boolean).join(' · ');
  }
  function seconds(from) { return ((performance.now() - from) / 1000).toFixed(2); }
  var messageTimer;
  // 화면 아래 알림. 성공은 잠시 뒤 사라지고, 오류는 누를 때까지 남는다
  function message(text, ok) {
    clearTimeout(messageTimer);
    $('message').textContent = text;
    $('message').className = ok ? 'toast ok' : 'toast';
    $('message').hidden = !text;
    if (ok) messageTimer = setTimeout(function () { $('message').hidden = true; }, 3000);
  }
  $('message').onclick = function () { message(''); };
  window.addEventListener('beforeunload', function (e) {
    if (!Object.keys(pending).length) return;
    e.preventDefault();
    e.returnValue = '';
  });

  function reload() {
    var t = performance.now();
    return store.load().then(function (d) {
      var first = !data.length;
      data = d;
      times.load = seconds(t);
      if (first) {
        $('dongSel').length = 0;
        $('dongSel').add(new Option('전체', 'ALL'));
        data.forEach(function (x) { $('dongSel').add(new Option(x.dong + '동', x.dong)); });
        $('dongSel').selectedIndex = window.innerWidth > 768 ? 0 : 1; // 휴대폰은 첫 동부터
      }
      $('main').hidden = !$('help').hidden;
      render();
      showTimes();
    });
  }

  function cell(d, row, kind, ev, i, est) {
    var key = d.dong + '|' + row.floor + '|' + kind;
    var isPend = key in pending;
    var val = isPend ? pending[key] : row[kind];
    var cls = 'cell ' + (isPend ? 'pending' : (kind === 'actual' ? ev.cls : ''));
    var tag = kind === 'actual' && !isPend && ev.tag ? '<span>' + ev.tag + '</span>' : '';
    var days = isPend ? null : cycleDays(d.rows, i, kind);
    var text = md(val);
    if (kind === 'actual' && !isPend && !val && est) {
      cls += ' est';
      text = md(est);
    }
    return '<td class="' + cls + '" data-key="' + key + '">' + text + tag + '</td>' +
      '<td class="days">' + (days === null ? '-' : days + '일') + '</td>';
  }

  function visible() {
    var sel = $('dongSel').value;
    return data.filter(function (d) { return sel === 'ALL' || d.dong === sel; });
  }

  function render() {
    var total = 0, done = 0, overdue = 0, dueToday = 0, lastEst = '';
    data.forEach(function (d) {
      var end = forecast(d.rows, today)[0];
      if (end > lastEst) lastEst = end;
      d.rows.forEach(function (r) {
        total++;
        if (r.actual) done++;
        else if (r.plan === today) dueToday++;
        if (evalStep(r.plan, r.actual, today).cls === 'overdue') overdue++;
      });
    });
    $('summary').innerHTML = '<h2>진척률 ' + (Math.round(done / total * 1000) / 10) + '% (' + done + '/' + total + ')</h2>' +
      '<p class="overdue-text">⚠️ 지연 ' + overdue + '건</p><p>오늘 계획 ' + dueToday + '건</p>' + (lastEst ? '<p><strong>예상 골조 완료 ' + lastEst + '</strong></p>' : '');

    $('dongs').innerHTML = visible().map(function (d) {
      var avg = avgCycle(d.rows), open = !folded[d.dong];
      var est = forecast(d.rows, today), endText = '';
      if (est[0]) {
        var gap = d.rows[0].plan ? diffDays(est[0], d.rows[0].plan) : null;
        endText = '예상 ' + md(est[0]) + (gap === null ? '' : gap > 0 ? ' (+' + gap + '일)' : gap < 0 ? ' (' + gap + '일)' : ' (계획대로)');
      }
      var avgText = avg ? '평균 계획 ' + avg.plan + ' · 실적 ' + avg.actual + '일' : '평균: 실적 없음';
      return '<div class="card' + (Number(d.dong) % 2 ? '' : ' even') + '"><table><thead><tr><th class="dong" colspan="' + (hideDays ? 3 : 5) + '">' +
        '<button type="button" class="fold" data-fold="' + d.dong + '" aria-expanded="' + open + '">' +
        '<strong>' + (open ? '▼ ' : '▶ ') + d.dong + '동</strong><span class="small">' + avgText + '</span>' + (endText ? '<span class="small">' + endText + '</span>' : '') + '</button></th></tr>' +
        '<tr' + (open ? '' : ' hidden') + '><th>층</th><th>계획</th><th class="days">일수</th><th>실적</th><th class="days">일수</th></tr></thead><tbody' + (open ? '' : ' hidden') + '>' +
        d.rows.map(function (r, i) {
          var ev = evalStep(r.plan, r.actual, today);
          return '<tr><th>' + r.floor + '</th>' + cell(d, r, 'plan', ev, i) + cell(d, r, 'actual', ev, i, est[i]) + '</tr>';
        }).join('') + '</tbody></table></div>';
    }).join('');

    $('foldAllBtn').textContent = visible().some(function (d) { return !folded[d.dong]; }) ? '▼ 모두 접기' : '▶ 모두 펼치기';

    var n = Object.keys(pending).length;
    $('saveBar').hidden = n === 0;
    $('saveBtn').textContent = '💾 저장 (' + n + '건)';
  }

  function find(key) {
    var p = key.split('|');
    var row = data.find(function (d) { return d.dong === p[0]; }).rows.find(function (r) { return r.floor === p[1]; });
    return { row: row, kind: p[2] };
  }

  $('dongs').addEventListener('click', function (e) {
    var head = e.target.closest('button[data-fold]');
    if (head) { folded[head.dataset.fold] = !folded[head.dataset.fold]; render(); return; }
    var td = e.target.closest('td[data-key]');
    if (!td || saving) return;
    var f = find(td.dataset.key), p = td.dataset.key.split('|');
    editing = td.dataset.key;
    var current = editing in pending ? pending[editing] : f.row[f.kind];
    $('editTitle').textContent = p[0] + '동 ' + p[1] + ' ' + (p[2] === 'plan' ? '계획' : '실적');
    $('editDate').value = current || lastDate;
    resetWarning();
    $('editDialog').showModal();
  });

  // 고른 값이 저장된 값과 같으면 대기 목록에서 뺀다
  function setPending(value) {
    var f = find(editing);
    if (f.row[f.kind] === value) delete pending[editing];
    else pending[editing] = value;
    $('editDialog').close();
    render();
  }
  function resetWarning() {
    $('editWarn').hidden = true;
    $('editApply').textContent = '적용';
  }
  $('editDate').oninput = resetWarning;
  $('editApply').onclick = function () {
    var v = $('editDate').value;
    if (!v) return;
    var p = editing.split('|'), kind = p[2];
    var rows = data.find(function (d) { return d.dong === p[0]; }).rows;
    var values = rows.map(function (r) {
      var key = p[0] + '|' + r.floor + '|' + kind;
      return key in pending ? pending[key] : r[kind];
    });
    var i = rows.findIndex(function (r) { return r.floor === p[1]; });
    var warns = dateWarnings(values, i, v, kind, today);
    // 처음 누르면 경고만 보여 주고, 한 번 더 누르면 적용한다
    if (warns.length && $('editWarn').hidden) {
      $('editWarn').textContent = '⚠️ ' + warns.join(' ');
      $('editWarn').hidden = false;
      $('editApply').textContent = '그래도 적용';
      return;
    }
    lastDate = v;
    setPending(v);
  };
  $('editClear').onclick = function () { setPending(''); };
  $('editCancel').onclick = function () { $('editDialog').close(); };
  $('saveBtn').onclick = function () {
    var byRow = {};
    Object.keys(pending).forEach(function (k) {
      var f = find(k), id = k.slice(0, k.lastIndexOf('|'));
      if (!byRow[id]) byRow[id] = { row: f.row, set: {} };
      byRow[id].set[f.kind] = pending[k];
    });
    var changes = Object.keys(byRow).map(function (k) { return byRow[k]; });
    var t = performance.now();
    saving = true;
    $('saveBtn').disabled = $('cancelBtn').disabled = true;
    $('saveBtn').textContent = '저장 중...';
    message('');
    store.save(changes).then(function () {
      changes.forEach(function (c) { Object.assign(c.row, c.set); });
      if (store.persist) store.persist(data);
      var count = Object.keys(pending).length;
      pending = {};
      times.save = seconds(t);
      showTimes();
      message('✓ ' + count + '건 저장했습니다 (' + times.save + '초)', true);
    }).catch(function (err) {
      message('저장 실패: ' + err.message + ' (일부만 저장됐을 수 있어 다시 불러옵니다)');
      return reload();
    }).catch(function (err) {
      message('다시 불러오기 실패: ' + err.message);
    }).then(function () {
      saving = false;
      $('saveBtn').disabled = $('cancelBtn').disabled = false;
      render();
    });
  };
  $('cancelBtn').onclick = function () { pending = {}; render(); };
  $('dongSel').onchange = render;
  $('daysBtn').onclick = function () {
    var hide = hideDays = $('dongs').classList.toggle('nodays');
    this.textContent = hide ? '▶ 일수 펼치기' : '▼ 일수 접기';
    this.setAttribute('aria-expanded', !hide);
    render(); // 동 이름 칸의 colspan을 맞춘다
  };
  $('foldAllBtn').onclick = function () {
    var fold = visible().some(function (d) { return !folded[d.dong]; });
    visible().forEach(function (d) { folded[d.dong] = fold; });
    render();
  };
  function tab(help) {
    $('main').hidden = help;
    $('help').hidden = !help;
    $('tabMain').setAttribute('aria-selected', !help);
    $('tabHelp').setAttribute('aria-selected', help);
  }
  $('tabMain').onclick = function () { if (data.length) tab(false); };
  $('tabHelp').onclick = function () { tab(true); };

  function fail(err) { message('불러오기 실패: ' + err.message); }

  // 다른 기기에서 고친 값을 보려고, 이 화면으로 돌아오면 다시 불러온다
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && store !== localStore && data.length && !saving) reload().catch(fail);
  });

  var cfg = window.SUPABASE_CONFIG || {};
  if (!cfg.url || !cfg.key) { reload().catch(fail); return; }

  $('main').hidden = true;
  $('saveWhere').textContent = 'Supabase에 저장';
  var script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
  script.onerror = function () { message('연결 모듈을 불러오지 못했습니다. 인터넷 연결을 확인하세요.'); };
  script.onload = function () {
    var client = window.supabase.createClient(cfg.url, cfg.key);
    store = makeRemoteStore(client);
    function enter() {
      $('login').hidden = true;
      $('logoutBtn').hidden = false;
      message('');
      reload().catch(fail);
    }
    $('login').onsubmit = function (e) {
      e.preventDefault();
      message('');
      $('loginBtn').disabled = true;
      client.auth.signInWithPassword({ email: $('email').value, password: $('password').value }).then(function (res) {
        $('loginBtn').disabled = false;
        if (res.error) { message('로그인 실패: ' + res.error.message); return; }
        $('password').value = '';
        enter();
      });
    };
    $('logoutBtn').onclick = function () { client.auth.signOut().then(function () { location.reload(); }); };
    client.auth.getSession().then(function (res) {
      if (res.data.session) enter();
      else $('login').hidden = false;
    });
  };
  document.head.appendChild(script);
})();

if (typeof module !== 'undefined') module.exports = { levels: levels, evalStep: evalStep, cycleDays: cycleDays, avgCycle: avgCycle, forecast: forecast, dateWarnings: dateWarnings, fakeData: fakeData };
