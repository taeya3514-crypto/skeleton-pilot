'use strict';
// Supabase 저장소. client는 supabase-js의 createClient 결과
function toData(records) {
  var dongs = [], byDong = {};
  records.slice().sort(function (a, b) { return a.dong.localeCompare(b.dong) || a.sort - b.sort; }).forEach(function (r) {
    if (!byDong[r.dong]) dongs.push(byDong[r.dong] = { dong: r.dong, rows: [] });
    byDong[r.dong].rows.push({ id: r.id, floor: r.floor, plan: r.plan_date || '', actual: r.actual_date || '' });
  });
  return dongs;
}

function makeRemoteStore(client) {
  return {
    load: function () {
      return client.from('struct_steps').select('id,dong,floor,sort,plan_date,actual_date').then(function (res) {
        if (res.error) throw new Error(res.error.message);
        if (!res.data.length) throw new Error('볼 수 있는 데이터가 없습니다. 이 계정이 현장 구성원(members)에 등록됐는지 확인하세요.');
        return toData(res.data);
      });
    },
    // changes: [{ row, set: { plan?, actual? } }] — 고친 칸만 보내 다른 기기의 값을 덮지 않는다
    save: function (changes) {
      return Promise.all(changes.map(function (c) {
        var patch = {};
        if ('plan' in c.set) patch.plan_date = c.set.plan || null;
        if ('actual' in c.set) patch.actual_date = c.set.actual || null;
        return client.from('struct_steps')
          .update(patch)
          .eq('id', c.row.id).select('id').then(function (res) {
            if (res.error) throw new Error(res.error.message);
            // 권한이 없으면 오류 없이 0건이 온다
            if (!res.data.length) throw new Error('저장 권한이 없습니다.');
          });
      }));
    }
  };
}

if (typeof module !== 'undefined') module.exports = { toData: toData, makeRemoteStore: makeRemoteStore };
