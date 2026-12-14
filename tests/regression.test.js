'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const firestoreRules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const storageRules = fs.readFileSync(path.join(root, 'storage.rules'), 'utf8');

function extractFunction(source, name) {
  let start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `function ${name} harus ada`);
  if (source.slice(Math.max(0, start - 6), start) === 'async ') start -= 6;
  // Default parameter seperti `options={}` memiliki brace sebelum body.
  // Cari pasangan `) {` pertama setelah deklarasi, bukan brace pertama.
  const bodyMatch = source.slice(start).match(/\)\s*\{/);
  assert.ok(bodyMatch, `body function ${name} harus ada`);
  const brace = start + bodyMatch.index + bodyMatch[0].lastIndexOf('{');
  let depth = 0;
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = brace; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') { blockComment = false; i += 1; }
      continue;
    }
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') { lineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i += 1; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Penutup function ${name} tidak ditemukan`);
}

function between(start, end) {
  const a = html.indexOf(start);
  const b = html.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `segmen ${start} harus ada`);
  return html.slice(a, b);
}

function contextFor(code) {
  const context = { console };
  vm.createContext(context);
  vm.runInContext(code, context);
  return context;
}

test('semua JavaScript inline dan service worker valid secara sintaks', () => {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  let parsed = 0;
  scripts.forEach(match => {
    const tag = match[0].slice(0, match[0].indexOf('>'));
    if (/\bsrc\s*=/.test(tag) || /type\s*=\s*["'](?:application\/json|importmap)["']/i.test(tag)) return;
    assert.doesNotThrow(() => new Function(match[1]));
    parsed += 1;
  });
  assert.ok(parsed >= 1);
  assert.doesNotThrow(() => new vm.Script(sw));
});

test('rekap tanggal lama tidak mengubah data belum terkonfirmasi menjadi Alpha', () => {
  const ctx = contextFor(`
    const absDetId=(sesiId,sntId)=>'abs_'+sesiId+'_'+sntId;
    const mapBy=(arr,k)=>{const m={};arr.forEach(x=>m[x[k]]=x);return m};
    ${extractFunction(html, '_attendanceSourceForView')}
    ${extractFunction(html, '_attendanceTimeForView')}
    ${extractFunction(html, '_isAutoAlphaForView')}
    ${extractFunction(html, '_isExplicitAttendanceForView')}
    ${extractFunction(html, '_pickAttendanceForView')}
    ${extractFunction(html, 'mapAttendanceBySantri')}
    ${extractFunction(html, 'getEffectiveAttendanceStatus')}
    ${extractFunction(html, 'getSessionTargetIds')}
    ${extractFunction(html, 'getSessionAttendanceView')}
    this.api={getEffectiveAttendanceStatus,getSessionTargetIds,getSessionAttendanceView};
  `);
  const sesi = { id:'s1', locked:true, targetIds:['a','b'] };
  const santri = [{id:'a',aktif:true},{id:'b',aktif:true},{id:'baru',aktif:true}];
  const pending = ctx.api.getSessionAttendanceView(sesi, santri, [], [], {confirmed:false});
  assert.equal(pending.length, 2, 'snapshot historis tidak memasukkan santri baru');
  assert.equal(ctx.api.getEffectiveAttendanceStatus(pending[0], sesi), 'none');
  const confirmed = ctx.api.getSessionAttendanceView(sesi, santri, [], [], {confirmed:true});
  assert.equal(ctx.api.getEffectiveAttendanceStatus(confirmed[0], sesi), 'alpha');
  assert.equal(ctx.api.getEffectiveAttendanceStatus({_virtual:true,status:'sakit'}, sesi), 'sakit');
  assert.equal(ctx.api.getEffectiveAttendanceStatus({status:'hadir'}, sesi), 'hadir');
});

test('udzur hanya diturunkan untuk shalat dan tetap berlaku pada periode historis', () => {
  const ctx = contextFor(`
    const _SHALAT_RE=/(shalat|sholat|subuh|dzuhur|zuhur|ashar|asar|maghrib|isya|isha|tahajud|qiyamul|qiyam|jamaah|jemaah)/i;
    ${extractFunction(html, '_isShalatKegiatan')}
    ${extractFunction(html, '_hasActiveUzurForSession')}
    this.check=_hasActiveUzurForSession;
  `);
  const kg = {k1:{nama:'Shalat Maghrib'},k2:{nama:'Belajar'}};
  const rows = [{sntId:'a',tglMulai:'2026-09-01',tglSelesai:'2026-09-20',aktif:false}];
  assert.equal(ctx.check({tanggal:'2026-09-15',kgId:'k1'},'a',rows,kg,{}), true);
  assert.equal(ctx.check({tanggal:'2026-09-20',kgId:'k1'},'a',rows,kg,{}), false);
  assert.equal(ctx.check({tanggal:'2026-09-15',kgId:'k2'},'a',rows,kg,{}), false);
});

test('resolver dua HP melindungi input manusia dari status sistem dan cache usang', () => {
  const ctx = contextFor(`
    let _wq=[];
    const _fbNs=()=> 'tenant-a';
    ${extractFunction(html, '_inferAttendanceSource')}
    ${extractFunction(html, '_serverMillis')}
    ${extractFunction(html, '_recordedMillis')}
    ${extractFunction(html, '_isLegacyAutoAlpha')}
    ${extractFunction(html, '_isValidAttendance')}
    ${extractFunction(html, '_isExplicitAttendance')}
    ${extractFunction(html, '_attendanceMatchesCondition')}
    ${extractFunction(html, 'resolveAttendanceConflict')}
    this.api={resolveAttendanceConflict,setQueue:v=>{_wq=v}};
  `);

  ctx.api.setQueue([{store:'absensi',id:'x',tenantNs:'tenant-a',obj:{id:'x',status:'hadir',source:'manual'}}]);
  let out = ctx.api.resolveAttendanceConflict(
    {id:'x',status:'hadir',source:'manual'},
    {id:'x',status:'sakit',source:'system',serverReceivedAt:20},
    {reconnecting:true,tenantNs:'tenant-a'}
  );
  assert.equal(out.action, 'local');

  ctx.api.setQueue([{store:'absensi',id:'x',tenantNs:'tenant-a',obj:{id:'x',status:'sakit',source:'system'}}]);
  out = ctx.api.resolveAttendanceConflict(
    {id:'x',status:'sakit',source:'system'},
    {id:'x',status:'hadir',source:'manual',serverReceivedAt:20},
    {reconnecting:true,tenantNs:'tenant-a'}
  );
  assert.equal(out.action, 'remote');

  ctx.api.setQueue([{store:'absensi',id:'x',tenantNs:'tenant-a',obj:{id:'x',status:'sakit',source:'system',attendanceCondition:{allowMissing:true,allowedStatuses:['none']}}}]);
  out = ctx.api.resolveAttendanceConflict(
    {id:'x',status:'sakit',source:'system'},
    {id:'x',status:'hadir',source:'manual',serverReceivedAt:20},
    {reconnecting:true,tenantNs:'tenant-a'}
  );
  assert.equal(out.action, 'remote');
  assert.equal(out.dropPending, true);

  ctx.api.setQueue([]);
  out = ctx.api.resolveAttendanceConflict(
    {id:'x',status:'hadir',source:'manual',serverReceivedAt:10},
    {id:'x',status:'terlambat',source:'manual',serverReceivedAt:20},
    {reconnecting:true,tenantNs:'tenant-a'}
  );
  assert.equal(out.action, 'remote');
});

test('conditional write yang ditolak mengembalikan cache lokal ke status sebelumnya', async () => {
  const ctx = contextFor(`
    let saved=null,removed=null;
    let _origP=async(store,value)=>{saved={store,value}};
    let _origD=async(store,id)=>{removed={store,id}};
    const _awaitFbAuth=async()=>{};
    const _fbNs=()=> 'tenant-a';
    const ref={get:async()=>({exists:false})};
    const _tenantCol=()=>({doc:()=>ref});
    const _fsRetry=fn=>fn();
    const _fsDB={runTransaction:async fn=>fn({get:async()=>({exists:false}),set:()=>{throw new Error('write tidak boleh terjadi')}})};
    const _fsClean=v=>v;
    const _fsServerTs=()=>123;
    const _strip=v=>{const o={...v};delete o.attendanceCondition;delete o.attendanceBaseServerReceivedAt;return o};
    ${extractFunction(html, '_inferAttendanceSource')}
    ${extractFunction(html, '_serverMillis')}
    ${extractFunction(html, '_isLegacyAutoAlpha')}
    ${extractFunction(html, '_isExplicitAttendance')}
    ${extractFunction(html, '_normalizeServerRecord')}
    ${extractFunction(html, '_attendanceMatchesCondition')}
    ${extractFunction(html, '_writeAttendanceRemoteConditionally')}
    this.api={run:_writeAttendanceRemoteConditionally,state:()=>({saved,removed})};
  `);
  const previous = {id:'x',sesiId:'s',sntId:'a',status:'none'};
  const outcome = await ctx.api.run({
    id:'x',tenantNs:'tenant-a',obj:{
      id:'x',sesiId:'s',sntId:'a',status:'izin',source:'system',
      attendanceCondition:{allowMissing:false,allowedStatuses:['none'],rollbackRecord:previous}
    }
  });
  assert.equal(outcome.applied, false);
  assert.equal(outcome.record.status, 'none');
  assert.equal(ctx.api.state().saved.value.status, 'none');
  assert.equal(ctx.api.state().removed, null);
});

test('status Sembuh hanya diterima cloud jika absensi terkait sudah Hadir', async () => {
  const ctx = contextFor(`
    let attendance={id:'abs-x',status:'hadir',source:'manual',serverReceivedAt:10};
    let sickness={id:'sakit-x',status:'belum_sembuh',diagnosis:'Gatal',serverReceivedAt:8};
    let saved=null,removed=null,lastPatch=null;
    let _origP=async(store,value)=>{saved={store,value}};
    let _origD=async(store,id)=>{removed={store,id}};
    const _awaitFbAuth=async()=>{};
    const _fbNs=()=> 'tenant-a';
    const snap=value=>({exists:!!value,id:value?.id,data:()=>({...value})});
    const _tenantCol=store=>({doc:id=>({store,id,get:async()=>snap(store==='absensi'?attendance:sickness)})});
    const _fsRetry=fn=>fn();
    const _fsClean=v=>v;
    const _fsServerTs=()=>123;
    const _strip=v=>{const o={...v};delete o.sicknessCondition;return o};
    const _fsDB={runTransaction:async fn=>fn({
      get:async ref=>snap(ref.store==='absensi'?attendance:sickness),
      set:(ref,patch)=>{lastPatch={...patch};sickness={...(sickness||{}),...patch}}
    })};
    ${extractFunction(html, '_serverMillis')}
    ${extractFunction(html, '_normalizeServerRecord')}
    ${extractFunction(html, '_writeSicknessRemoteConditionally')}
    this.api={
      run:_writeSicknessRemoteConditionally,
      setAttendanceStatus:status=>{attendance={...attendance,status}},
      setSickness:value=>{sickness={...value}},
      state:()=>({saved,removed,lastPatch,sickness})
    };
  `);
  const item = {id:'sakit-x',tenantNs:'tenant-a',obj:{
    id:'sakit-x',status:'sembuh',tglSelesai:'2026-09-16',sembuhAt:20,
    sembuhOleh:'Pengurus',caraBerakhir:'hadir_manual',updatedAt:20,
    sicknessCondition:{attendanceId:'abs-x',expectedStatus:'hadir',rollbackRecord:{id:'sakit-x',status:'belum_sembuh'}}
  }};
  let outcome = await ctx.api.run(item);
  assert.equal(outcome.applied, true);
  assert.equal(ctx.api.state().lastPatch.status, 'sembuh');
  assert.equal(ctx.api.state().lastPatch.diagnosis, undefined, 'transaksi tidak menimpa diagnosis remote');

  ctx.api.setAttendanceStatus('terlambat');
  ctx.api.setSickness({id:'sakit-x',status:'belum_sembuh',diagnosis:'Gatal',serverReceivedAt:18});
  outcome = await ctx.api.run({...item,obj:{...item.obj,sembuhAt:30}});
  assert.equal(outcome.applied, false);
  assert.equal(outcome.record.status, 'belum_sembuh', 'record remote yang sudah ada tetap menjadi sumber kebenaran');
});

test('snapshot target sesi dari HP lama tidak dapat menimpa snapshot server', async () => {
  const ctx = contextFor(`
    let remote={id:'s1',targetIds:['a'],targetSnapshotVersion:1,targetCapturedAt:1,locked:false,status:'draft',serverReceivedAt:20};
    let saved=null,lastPatch=null;
    let _origP=async(store,value)=>{saved={store,value}};
    const _awaitFbAuth=async()=>{};
    const _fbNs=()=> 'tenant-a';
    const snap=()=>({exists:true,id:'s1',data:()=>({...remote})});
    const ref={get:async()=>snap()};
    const _tenantCol=()=>({doc:()=>ref});
    const _fsRetry=fn=>fn();
    const _fsClean=v=>v;
    const _fsServerTs=()=>123;
    const _strip=v=>{const o={...v};delete o.sessionCondition;delete o.sessionBaseServerReceivedAt;return o};
    const _fsDB={runTransaction:async fn=>fn({
      get:async()=>snap(),
      set:(unused,patch)=>{lastPatch={...patch};remote={...remote,...patch}}
    })};
    ${extractFunction(html, '_serverMillis')}
    ${extractFunction(html, '_normalizeServerRecord')}
    ${extractFunction(html, '_sessionMatchesCondition')}
    ${extractFunction(html, '_writeSessionRemoteConditionally')}
    this.api={run:_writeSessionRemoteConditionally,setRemote:value=>{remote={...value}},state:()=>({saved,lastPatch,remote})};
  `);
  let outcome = await ctx.api.run({id:'s1',tenantNs:'tenant-a',obj:{
    id:'s1',targetIds:['a','b'],locked:false,status:'draft',sessionBaseServerReceivedAt:0
  }});
  assert.equal(outcome.applied, false);
  assert.equal(ctx.api.state().saved.value.targetIds.length, 1);

  outcome = await ctx.api.run({id:'s1',tenantNs:'tenant-a',obj:{
    id:'s1',targetIds:['a','b'],locked:true,status:'selesai',sessionBaseServerReceivedAt:20
  }});
  assert.equal(outcome.applied, true);
  assert.equal(ctx.api.state().lastPatch.targetIds, undefined, 'field snapshot immutable tidak ikut patch');
  assert.equal(ctx.api.state().lastPatch.locked, true);

  ctx.api.setRemote({id:'s1',targetIds:['a'],locked:false,status:'draft',kgId:'server-kegiatan',serverReceivedAt:30});
  outcome = await ctx.api.run({id:'s1',tenantNs:'tenant-a',obj:{
    id:'s1',kgId:'cache-lama',locked:true,status:'selesai',closedAt:40,updatedAt:40,
    source:'system_auto_lock',sessionCondition:{allowMissing:true,requireUnlocked:true,rejectSuppressed:true}
  }});
  assert.equal(outcome.applied, true);
  assert.equal(ctx.api.state().lastPatch.kgId, undefined, 'auto-lock tidak membawa metadata sesi usang');
});

test('race reset tidak membiarkan auto-lock membuat atau menyisakan sesi palsu', async () => {
  const ctx = contextFor(`
    let remote=null, saved=null, removed=null;
    let _origP=async(store,value)=>{saved={store,value}};
    let _origD=async(store,id)=>{removed={store,id}};
    const _awaitFbAuth=async()=>{};
    const _fbNs=()=> 'tenant-a';
    const snap=()=>({exists:!!remote,id:'s1',data:()=>({...remote})});
    const ref={get:async()=>snap()};
    const _tenantCol=()=>({doc:()=>ref});
    const _fsRetry=fn=>fn();
    const _fsDB={runTransaction:async fn=>fn({
      get:async()=>snap(),
      set:()=>{throw new Error('auto-lock tidak boleh membuat sesi yang sudah hilang')}
    })};
    const _fsClean=v=>v;
    const _fsServerTs=()=>123;
    const _strip=v=>{const o={...v};delete o.sessionCondition;delete o.sessionBaseServerReceivedAt;return o};
    ${extractFunction(html, '_serverMillis')}
    ${extractFunction(html, '_normalizeServerRecord')}
    ${extractFunction(html, '_sessionMatchesCondition')}
    ${extractFunction(html, '_writeSessionRemoteConditionally')}
    this.api={run:_writeSessionRemoteConditionally,state:()=>({saved,removed})};
  `);
  const rollback={id:'s1',tanggal:'2026-09-17',locked:false,status:'draft'};
  const out=await ctx.api.run({id:'s1',tenantNs:'tenant-a',obj:{
    ...rollback,locked:true,status:'selesai',source:'system_auto_lock',
    sessionCondition:{allowMissing:false,requireUnlocked:true,rejectSuppressed:true,rollbackRecord:rollback}
  }});
  assert.equal(out.applied,false);
  assert.equal(ctx.api.state().saved.value.locked,false);
  assert.equal(ctx.api.state().removed,null);
});

test('prasyarat lock menarik sesi dan absensi server sebelum menyatakan data lengkap', async () => {
  const ctx = contextFor(`
    let _attendanceSessionPullCache=Object.create(null);
    let _wq=[];
    let _origD=async()=>{};
    let order=[];
    let session={id:'s1',locked:false};
    const navigator={online:true,get onLine(){return this.online}};
    const DB={g:async(store,id)=>store==='sesi'?session:null,by:async()=>[],ga:async()=>[]};
    const _fbFetch=async()=>({id:'s1',locked:false,serverReceivedAt:10});
    const _fbFetchFiltered=async()=>[{id:'a1',sesiId:'s1',sntId:'x',status:'hadir'}];
    const _normalizeServerRecord=(value,id)=>({...value,id:value.id||id});
    const _applyRemoteRecord=async(store,value)=>{order.push(store);session={...value};return{changed:true}};
    const _applyRekapRemote=async(store,rows)=>{order.push(store+':'+rows[0].status);return true};
    const _scheduleReRender=()=>{order.push('render')};
    ${extractFunction(html, '_attendanceSourceForView')}
    ${extractFunction(html, '_attendanceTimeForView')}
    ${extractFunction(html, '_isAutoAlphaForView')}
    ${extractFunction(html, '_isExplicitAttendanceForView')}
    ${extractFunction(html, '_pickAttendanceForView')}
    ${extractFunction(html, 'mapAttendanceBySantri')}
    ${extractFunction(html, '_markAttendanceSessionReady')}
    ${extractFunction(html, 'isAttendanceSessionReady')}
    ${extractFunction(html, '_hasPendingWrite')}
    ${extractFunction(html, '_applyAttendanceSessionSnapshot')}
    ${extractFunction(html, 'prepareAttendanceSessionForLock')}
    this.api={run:prepareAttendanceSessionForLock,ready:isAttendanceSessionReady,nav:navigator,order};
  `);
  let out = await ctx.api.run('s1');
  assert.equal(out.ready, true);
  assert.equal(ctx.api.ready('s1'), true);
  assert.deepEqual([...ctx.api.order].slice(0, 2), ['sesi', 'absensi:hadir']);

  ctx.api.nav.online = false;
  out = await ctx.api.run('s1');
  assert.equal(out.ready, false, 'lock offline ditunda meski cache pernah lengkap');
  out = await ctx.api.run('belum-pernah');
  assert.equal(out.ready, false, 'cache offline yang belum dikonfirmasi tidak boleh menghasilkan Alpha');
});

test('Hadir cloud mengalahkan Alpha otomatis legacy yang duplikat', () => {
  const ctx = contextFor(`
    ${extractFunction(html, '_attendanceSourceForView')}
    ${extractFunction(html, '_attendanceTimeForView')}
    ${extractFunction(html, '_isAutoAlphaForView')}
    ${extractFunction(html, '_isExplicitAttendanceForView')}
    ${extractFunction(html, '_pickAttendanceForView')}
    ${extractFunction(html, 'mapAttendanceBySantri')}
    this.pick=mapAttendanceBySantri;
  `);
  const selected=ctx.pick([
    {id:'old-random',sntId:'a',status:'alpha',oleh:'Sistem (Auto Lock)',updatedAt:999},
    {id:'abs_s1_a',sntId:'a',status:'hadir',source:'manual',serverReceivedAt:10}
  ]);
  assert.equal(selected.a.status,'hadir');
  assert.equal(selected.a.id,'abs_s1_a');
});

test('bootstrap hari ini hanya memakai sesi yang benar-benar ada di cloud', async () => {
  const ctx = contextFor(`
    const _todayAttendanceBootstrap=Object.create(null);
    const _todayAttendanceBootstrapInflight=Object.create(null);
    const navigator={onLine:true};
    const _fbNs=()=> 'tenant-a';
    const _todayLocal=()=> '2026-09-17';
    let fetchedIds=[], snapshots=[], marks=[], sessionOptions=null, attendanceOptions=[];
    const _fbFetchFiltered=async (store,...args)=>{
      sessionOptions=args.at(-1);
      return store==='sesi' ? [
      {id:'s-cloud-1',tanggal:'2026-09-17'},
      {id:'s-cloud-2',tanggal:'2026-09-17'}
      ] : [];
    };
    const _fbFetchWhereIn=async (store,field,ids,options)=>{
      fetchedIds.push([...ids]);
      attendanceOptions.push(options);
      return [{id:'abs_s-cloud-1_a',sesiId:'s-cloud-1',sntId:'a',status:'hadir'}];
    };
    const _applyRekapRemote=async()=>false;
    const _applyAttendanceSessionSnapshot=async(sid,rows)=>{snapshots.push({sid,rows});return false};
    const _markAttendanceSessionReady=sid=>{marks.push(sid);return true};
    const _scheduleReRender=()=>{};
    ${extractFunction(html, '_todayAttendanceBootstrapKey')}
    ${extractFunction(html, 'bootstrapTodayAttendance')}
    this.api={run:bootstrapTodayAttendance,state:()=>({fetchedIds,snapshots,marks,sessionOptions,attendanceOptions})};
  `);
  const out=await ctx.api.run({date:'2026-09-17',force:true});
  assert.equal(out.ready,true);
  assert.deepEqual([...out.sessionIds],['s-cloud-1','s-cloud-2']);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.api.state().fetchedIds)),[['s-cloud-1','s-cloud-2']]);
  assert.equal(ctx.api.state().snapshots.length,2);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.api.state().marks)),['s-cloud-1','s-cloud-2']);
  assert.equal(ctx.api.state().sessionOptions.source,'server');
  assert.equal(ctx.api.state().attendanceOptions[0].source,'server');
});

test('alur lock dan tampilan sesi memaksa pembacaan server, bukan cache Firestore', () => {
  const preLock = extractFunction(html, 'prepareAttendanceSessionForLock');
  const pullSession = extractFunction(html, 'pullAttendanceSession');
  const renderAbs = between('async renderAbs(sid,skId)', 'async _renderAbsBody(');
  assert.match(preLock, /_fbFetch\('\/sesi\/'\+key,'GET',null,null,\{source:'server'\}\)/);
  assert.match(preLock, /_fbFetchFiltered\('absensi','sesiId','==',key,null,null,undefined,0,\{source:'server'\}\)/);
  assert.match(pullSession, /options\.source==='cache' \? \{\} : \{source:'server'\}/);
  assert.match(renderAbs, /pullAttendanceSession\(sid,\{forceServer:true\}\)/);
});

test('alur sakit, timeline foto, pencarian, dan composer laporan tersedia', () => {
  assert.match(html, /Sudah Sembuh — Hadir &amp; Tutup Sakit/);
  assert.match(html, /Belum Sembuh — Tetap Catat Hadir/);
  assert.match(html, /choice==='tetap_sakit'/);
  assert.match(html, /tipe:'sakit_progress'/);
  assert.match(html, /sourceSakitId:sakitId/);
  assert.match(html, /lampiran:S\._sakitProgressFoto\|\|null/);
  assert.match(html, /id="izn-search"/);
  assert.match(html, /data-izn-search=/);
  assert.match(html, /_openShareComposer\(title,text,options=\{\}\)/);
  assert.match(html, /_copyShareComposer/);
  assert.match(html, /_shareSakitWali/);
  const izinDetail = between('async _detailIzin(id)', 'async _cetakSuratIzin(id)');
  assert.match(izinDetail, /_sharePerizinanWali/);
  assert.doesNotMatch(izinDetail, /href="https:\/\/wa\.me/);
  const izinShare = between('async _sharePerizinanWali(id)', '// Popup detail perizinan');
  assert.match(izinShare, /_openShareComposer\('Laporan untuk Wali'/);
  assert.match(html, /closeSicknessAfterAttendance\(sakit,attendanceId\)/);
});

test('bulk Hadir dan auto-lock tidak melakukan overwrite massal', () => {
  const allHadir = between('async allHadir(sid)', 'async allNone(sid)');
  assert.match(allHadir, /allowedStatuses:\['none'\]/);
  assert.match(allHadir, /Promise\.all\(writes\)/);
  assert.match(allHadir, /if\(current&&\(current\.status\|\|'none'\)!=='none'\)continue/);

  const autoLock = between('async _autoLockExpiredSesi()', 'async _checkAlphaWarning(today)');
  assert.match(autoLock, /autoLockAttendanceSession/);
  assert.match(autoLock, /bootstrapTodayAttendance\(\{date:today\}\)/);
  assert.match(autoLock, /prepareAttendanceSessionForLock\(sid\)/);
  assert.match(autoLock, /if\(!prepared\?\.ready\|\|!prepared\?\.existsRemote\)return/);
  assert.match(autoLock, /if\(sx\?\.locked===true\)[\s\S]*?!FBSync\?\.isAttendanceSessionReady\?\.\(sid\)[\s\S]*?prepareAttendanceSessionForLock\(sid\)/,
    'sesi yang sudah terkunci tetapi belum lengkap tetap ditarik dari server sekali');
  assert.match(autoLock, /if\(!remoteSessionIds\.has\(sid\)\)return/,
    'jadwal lewat tanpa sesi cloud tidak boleh menciptakan Alpha baru');
  const autoLockTransaction = extractFunction(html, 'autoLockAttendanceSession');
  assert.match(autoLockTransaction, /if\(!navigator\.onLine\)return\{applied:false,session,reason:'offline-lock-deferred'\}/);
  assert.match(autoLockTransaction, /sessionCondition:\{allowMissing:false,requireUnlocked:true,rejectSuppressed:true,rollbackRecord\}/);
  assert.doesNotMatch(autoLock, /if\(!sx\)sx=\{id:sid/,
    'auto-lock tidak membuat sesi baru dari jadwal lokal');
  assert.doesNotMatch(autoLock, /status\s*:\s*['"]alpha['"]/);
  const scheduler = between('(function _midnightScheduler()', '// ═══════════════════════════════════════════════════════════════\n// AUDIO');
  const beforeInterval = scheduler.slice(0, scheduler.indexOf('setInterval'));
  assert.doesNotMatch(beforeInterval, /App\._autoLockExpiredSesi\(\)/);
  assert.equal((html.match(/FBSync\.ensureAttendanceSession\(\{id:sid/g) || []).length >= 5, true);
});

test('write absensi/sesi memulai flush kritis segera setelah antrean aman', () => {
  const write = extractFunction(html, 'write');
  assert.match(write, /store==='absensi'\|\|store==='sesi'/);
  assert.match(write, /_flushWrites\(\)\.catch/);
});

test('laporan harian menyederhanakan Alpha dan tidak memuat belum ditakzir', () => {
  const report = between('async _shareSantriHariIni()', 'async renderIzn()');
  assert.match(report, /Alpha: \*'\+alphaToday\.size\+' dari '\+shouldAttendIds\.size/);
  assert.doesNotMatch(report, /belum.{0,8}tak.?zir/i);
  assert.match(report, /_openShareComposer\('Data Santri Hari Ini'/);
});

test('cache media tidak mencampur data Firestore dengan foto', () => {
  assert.match(sw, /MEDIA_MAX_AGE_MS\s*=\s*7\s*\*\s*24\s*\*\s*60\s*\*\s*60\s*\*\s*1000/);
  assert.match(sw, /MAX_MEDIA_ENTRIES\s*=\s*400/);
  assert.ok(sw.indexOf('if (isImageRequest(request, url)') < sw.indexOf('if (isDataOrApi(url)) return'));
  assert.match(sw, /firebasestorage\.googleapis\.com/);
  assert.match(sw, /staleWhileRevalidateShell/);
});

test('service worker memakai foto cache segar tanpa fetch kedua', async () => {
  const listeners = {};
  const stores = new Map();
  const keyOf = value => typeof value === 'string' ? value : value.url;
  class FakeCache {
    constructor() { this.items = new Map(); }
    async match(key) { const value = this.items.get(keyOf(key)); return value ? value.clone() : undefined; }
    async put(key, value) { this.items.set(keyOf(key), value.clone()); }
    async delete(key) { return this.items.delete(keyOf(key)); }
    async keys() { return [...this.items.keys()].map(url => new Request(url)); }
    async add(request) { const response = await sandbox.fetch(request); await this.put(request, response); }
  }
  let fetchCount = 0;
  const sandbox = {
    URL, Request, Response, Promise, Set, console,
    setTimeout, clearTimeout,
    fetch: async () => { fetchCount += 1; return new Response('image-bytes', {status:200,headers:{'content-type':'image/jpeg'}}); },
    caches: {
      open: async name => { if (!stores.has(name)) stores.set(name, new FakeCache()); return stores.get(name); },
      keys: async () => [...stores.keys()],
      delete: async name => stores.delete(name),
      match: async key => { for (const cache of stores.values()) { const hit = await cache.match(key); if (hit) return hit; } return undefined; }
    },
    self: {
      registration:{scope:'https://app.test/',showNotification:async()=>{}},
      location:{origin:'https://app.test'},
      clients:{claim:async()=>{},matchAll:async()=>[],openWindow:async()=>{}},
      addEventListener:(name,fn)=>{listeners[name]=fn},
      skipWaiting:()=>{}
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(sw, sandbox);
  async function dispatch(request) {
    let responsePromise = null;
    listeners.fetch({request,respondWith:value=>{responsePromise=Promise.resolve(value)}});
    return responsePromise ? responsePromise : null;
  }
  await dispatch(new Request('https://firebasestorage.googleapis.com/v0/b/test/o/photo.jpg?alt=media'));
  await dispatch(new Request('https://firebasestorage.googleapis.com/v0/b/test/o/photo.jpg?alt=media'));
  assert.equal(fetchCount, 1);

  let responded = false;
  listeners.fetch({
    request:new Request('https://firestore.googleapis.com/v1/projects/test/databases/(default)/documents/x'),
    respondWith:()=>{responded=true}
  });
  assert.equal(responded, false, 'request Firestore tidak boleh masuk Cache API');
});

test('runtime SDK tersedia dari cache saat aplikasi dibuka tanpa internet', async () => {
  const listeners = {};
  const stores = new Map();
  const keyOf = value => typeof value === 'string' ? value : value.url;
  class FakeCache {
    constructor() { this.items = new Map(); }
    async match(key) { const value = this.items.get(keyOf(key)); return value ? value.clone() : undefined; }
    async put(key, value) { this.items.set(keyOf(key), value.clone()); }
    async delete(key) { return this.items.delete(keyOf(key)); }
    async keys() { return [...this.items.keys()].map(url => new Request(url)); }
    async add(request) { const response = await sandbox.fetch(request); await this.put(request, response); }
  }
  let online = true;
  let fetchCount = 0;
  const sandbox = {
    URL, Request, Response, Promise, Set, console, setTimeout, clearTimeout,
    fetch: async () => {
      fetchCount += 1;
      if (!online) throw new Error('offline');
      return new Response('firebase-sdk', {status:200,headers:{'content-type':'application/javascript'}});
    },
    caches: {
      open: async name => { if (!stores.has(name)) stores.set(name, new FakeCache()); return stores.get(name); },
      keys: async () => [...stores.keys()],
      delete: async name => stores.delete(name),
      match: async key => { for (const cache of stores.values()) { const hit = await cache.match(key); if (hit) return hit; } return undefined; }
    },
    self: {
      registration:{scope:'https://app.test/',showNotification:async()=>{}},
      location:{origin:'https://app.test'},
      clients:{claim:async()=>{},matchAll:async()=>[],openWindow:async()=>{}},
      addEventListener:(name,fn)=>{listeners[name]=fn},
      skipWaiting:()=>{}
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(sw, sandbox);
  const request={
    method:'GET', url:'https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js',
    mode:'no-cors', destination:'script'
  };
  async function dispatch(req) {
    let responsePromise = null;
    listeners.fetch({request:req,respondWith:value=>{responsePromise=Promise.resolve(value)}});
    return responsePromise;
  }
  const first = await dispatch(request);
  assert.equal(await first.text(), 'firebase-sdk');
  online = false;
  const second = await dispatch(request);
  assert.equal(await second.text(), 'firebase-sdk', 'SDK boot harus tersedia dari cache offline');
  assert.equal(fetchCount, 2, 'refresh jaringan gagal tidak boleh menghalangi respons cache');
  assert.match(sw, /APP_RUNTIME_ASSETS\.map\(url => cacheRuntimeAsset\(url, cache\)\)/,
    'install service worker mencoba menyimpan runtime dependency saat online');
});

test('mode offline hanya dijanjikan setelah tenant dan akun pernah dimuat lokal', () => {
  assert.match(html, /Pemilihan\/pendaftaran pertama perlu internet/);
  assert.match(html, /Akun belum tersimpan di perangkat ini/);
  assert.match(html, /Absensi baru akan dikirim otomatis saat internet kembali/);
  assert.match(html, /const ns=localStorage\.getItem\('tenant_ns'\);[\s\S]*?if\(!ns\)\{await TenantPicker\.show\(\);return;\}/);
});

test('rules menjaga auth, snapshot sesi, progres sakit append-only, dan foto', () => {
  assert.match(firestoreRules, /request\.auth != null/);
  assert.match(firestoreRules, /request\.resource\.data\.targetIds == resource\.data\.targetIds/);
  assert.match(firestoreRules, /data\.tipe == 'sakit_progress'/);
  assert.match(firestoreRules, /allow update, delete:[\s\S]*!isSakitProgress\(resource\.data\)/);
  assert.match(storageRules, /request\.resource\.size < 5 \* 1024 \* 1024/);
  assert.match(storageRules, /contentType\.matches\('image\/\.\*'\)/);
  assert.match(storageRules, /match \/tenants\/\{tenant\}\/photos\/\{allPaths=\*\*\}/);
});