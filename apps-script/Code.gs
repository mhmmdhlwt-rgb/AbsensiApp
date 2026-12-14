/**
 * Pesantrenku — Google Sheets Server & Auto-Lock/Auto-Alpha Backend (v31)
 * ═══════════════════════════════════════════════════════════════════════
 * Cara pasang:
 * 1. Buka Google Sheet "Pesantrenku Database (Google Sheets Server)"
 * 2. Klik menu: Ekstensi -> Apps Script
 * 3. Hapus kode bawaan, tempel seluruh isi file ini, lalu klik Simpan.
 * 4. Klik Terapkan (Deploy) -> Deployment Baru -> Jenis: Aplikasi Web
 *    - Jalankan sebagai: Saya (Me)
 *    - Yang memiliki akses: Siapa saja (Anyone)
 * 5. Salin URL Web App (https://script.google.com/macros/s/.../exec)
 * 6. Jalankan fungsi `setupAutoLockTrigger` 1x di editor Apps Script agar
 *    server otomatis mengunci kegiatan habis waktu & menandai Alpha setiap 5 menit
 *    meskipun semua HP/browser sedang tertutup.
 * 7. Tempel URL Web App di aplikasi Pesantrenku -> Pengaturan -> Server Google Sheets.
 */

const SPREADSHEET_ID = '1VRj_80pPxTmMA-YYmzx8hG_QAMEJ883WZ7BRaJMbPDQ';
const MEDIA_ROOT_FOLDER_NAME = 'Pesantrenku_Media';
const DEFAULT_TIMEZONE = 'Asia/Jakarta';

const DEDICATED_SCHEMAS = {
  registry: ['tenant', 'id', 'nama', 'tipe', 'pin', 'createdAt', 'updatedAt', 'deleted', 'json'],
  santri: ['tenant', 'id', 'nis', 'nama', 'kamar', 'aktif', 'updatedAt', 'deleted', 'json'],
  kegiatan: ['tenant', 'id', 'nama', 'jamMulai', 'jamSelesai', 'hariAktif', 'aktif', 'updatedAt', 'deleted', 'json'],
  subKeg: ['tenant', 'id', 'kgId', 'nama', 'jamMulai', 'jamSelesai', 'hariAktif', 'aktif', 'updatedAt', 'deleted', 'json'],
  anggota: ['tenant', 'id', 'skId', 'sntId', 'updatedAt', 'deleted', 'json'],
  sesi: ['tenant', 'id', 'tanggal', 'kgId', 'skId', 'status', 'locked', 'closedAt', 'updatedAt', 'deleted', 'json'],
  absensi: ['tenant', 'id', 'sesiId', 'sntId', 'status', 'oleh', 'perizinanId', 'updatedAt', 'deleted', 'json'],
  pelanggaran: ['tenant', 'id', 'sntId', 'sntNama', 'tanggal', 'pelanggaranJenis', 'status', 'autoSource', 'updatedAt', 'deleted', 'json'],
  perizinan: ['tenant', 'id', 'sntId', 'tanggalMulai', 'tanggalSelesai', 'status', 'updatedAt', 'deleted', 'json'],
  uzur: ['tenant', 'id', 'sntId', 'tanggal', 'aktif', 'updatedAt', 'deleted', 'json'],
  catatanSakit: ['tenant', 'id', 'sntId', 'tanggal', 'status', 'updatedAt', 'deleted', 'json'],
  users: ['tenant', 'id', 'nama', 'role', 'updatedAt', 'deleted', 'json'],
  settings: ['tenant', 'id', 'updatedAt', 'deleted', 'json']
};

const GENERIC_SCHEMA = ['tenant', 'store', 'id', 'updatedAt', 'deleted', 'json'];
const GENERIC_SHEET_NAME = 'data_store';

function _getSS() {
  try {
    const active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) return active;
  } catch (e) {}
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

function _isDedicated(store) {
  return Object.prototype.hasOwnProperty.call(DEDICATED_SCHEMAS, store);
}

function _getSheetForStore(store) {
  const ss = _getSS();
  const isDed = _isDedicated(store);
  const name = isDed ? store : GENERIC_SHEET_NAME;
  const headers = isDed ? DEDICATED_SCHEMAS[store] : GENERIC_SCHEMA;
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  } else if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  }
  return { sh, headers, isDed };
}

function _jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  try {
    const p = (e && e.parameter) ? e.parameter : {};
    if (p.action === 'ping' || !p.action) {
      const ss = _getSS();
      return _jsonOut({
        ok: true,
        server: 'Pesantrenku Google Sheets Server',
        version: 'v31',
        spreadsheetName: ss.getName(),
        spreadsheetId: ss.getId(),
        serverNow: Date.now()
      });
    }
    const payload = p.payload ? JSON.parse(p.payload) : p;
    return _jsonOut(_dispatch(payload));
  } catch (err) {
    return _jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const payload = JSON.parse(raw);
    return _jsonOut(_dispatch(payload));
  } catch (err) {
    return _jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function _dispatch(req) {
  const action = String(req.action || 'ping');
  if (action === 'ping' || action === 'health') {
    const ss = _getSS();
    return {
      ok: true,
      server: 'Pesantrenku Google Sheets Server',
      version: 'v31',
      spreadsheetName: ss.getName(),
      spreadsheetId: ss.getId(),
      serverNow: Date.now()
    };
  }
  if (action === 'get') return _handleGet(req);
  if (action === 'query') return _handleQuery(req);
  if (action === 'set' || action === 'patch') return _withLock(() => _handleSet(req));
  if (action === 'delete') return _withLock(() => _handleDelete(req));
  if (action === 'batch') return _withLock(() => _handleBatch(req));
  if (action === 'uploadPhoto') return _handleUploadPhoto(req);
  if (action === 'runAutoLock') return _withLock(() => autoLockExpiredSessionsServer(req.tenant || null));
  throw new Error('Action tidak dikenal: ' + action);
}

function _withLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    return fn();
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

function _normalizeDoc(data, id) {
  const obj = (data && typeof data === 'object') ? Object.assign({}, data) : {};
  if (id && !obj.id) obj.id = String(id);
  const now = Date.now();
  if (obj._srvTs === '__SERVER_TIMESTAMP__') obj._srvTs = now;
  if (obj.serverReceivedAt === '__SERVER_TIMESTAMP__') obj.serverReceivedAt = now;
  return obj;
}

function _toRow(store, tenant, id, obj, headers, isDed) {
  const jsonStr = JSON.stringify(obj);
  return headers.map(col => {
    if (col === 'tenant') return String(tenant || 'default');
    if (col === 'store') return String(store || '');
    if (col === 'id') return String(id || obj.id || '');
    if (col === 'json') return jsonStr;
    const v = obj[col];
    if (v === undefined || v === null) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return v;
  });
}

function _readStoreRows(tenant, store) {
  const { sh, headers, isDed } = _getSheetForStore(store);
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  const values = sh.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const idxTenant = headers.indexOf('tenant');
  const idxStore = headers.indexOf('store');
  const idxId = headers.indexOf('id');
  const idxJson = headers.indexOf('json');
  const tStr = String(tenant || 'default');
  const sStr = String(store || '');
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    if (String(r[idxTenant] || '') !== tStr) continue;
    if (!isDed && String(r[idxStore] || '') !== sStr) continue;
    const id = String(r[idxId] || '');
    if (!id) continue;
    let doc = null;
    try {
      doc = r[idxJson] ? JSON.parse(String(r[idxJson])) : { id };
    } catch (e) {
      doc = { id };
    }
    if (!doc.id) doc.id = id;
    out.push({ rowIndex: i + 2, id, data: doc });
  }
  return out;
}

function _handleGet(req) {
  const tenant = String(req.tenant || 'default');
  const store = String(req.store || '');
  const id = String(req.id || '');
  const rows = _readStoreRows(tenant, store);
  const hit = rows.find(r => r.id === id);
  return { ok: true, exists: !!hit, data: hit ? hit.data : null, serverNow: Date.now() };
}

function _cmpVal(a, b) {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function _matchFilter(doc, f) {
  const val = doc[f.field];
  const target = f.val;
  switch (f.op) {
    case '==': return val === target || String(val) === String(target);
    case '!=': return val !== target && String(val) !== String(target);
    case '<': return _cmpVal(val, target) < 0;
    case '<=': return _cmpVal(val, target) <= 0;
    case '>': return _cmpVal(val, target) > 0;
    case '>=': return _cmpVal(val, target) >= 0;
    case 'in': return Array.isArray(target) && target.some(t => t === val || String(t) === String(val));
    case 'array-contains': return Array.isArray(val) && val.includes(target);
    default: return true;
  }
}

function _handleQuery(req) {
  const tenant = String(req.tenant || 'default');
  const store = String(req.store || '');
  const filters = Array.isArray(req.filters) ? req.filters : [];
  const orderBy = req.orderBy || null;
  const orderDir = (req.orderDir === 'desc') ? -1 : 1;
  const limit = req.limit ? Number(req.limit) : 0;
  const startAfterId = req.startAfterId ? String(req.startAfterId) : null;

  let items = _readStoreRows(tenant, store).map(r => r.data);
  if (filters.length) {
    items = items.filter(doc => filters.every(f => _matchFilter(doc, f)));
  }
  if (orderBy) {
    items.sort((a, b) => _cmpVal(a[orderBy], b[orderBy]) * orderDir);
  }
  if (startAfterId) {
    const idx = items.findIndex(x => String(x.id) === startAfterId);
    if (idx >= 0) items = items.slice(idx + 1);
  }
  if (limit > 0 && items.length > limit) {
    items = items.slice(0, limit);
  }
  return { ok: true, items, serverNow: Date.now() };
}

function _upsertInStore(tenant, store, id, data, merge, preserveSessionTargets) {
  const { sh, headers, isDed } = _getSheetForStore(store);
  const rows = _readStoreRows(tenant, store);
  const hit = rows.find(r => r.id === String(id));
  const incoming = _normalizeDoc(data, id);
  let finalDoc;
  if (hit && merge !== false) {
    const patch = Object.assign({}, incoming);
    if (preserveSessionTargets && store === 'sesi' && Array.isArray(hit.data.targetIds)) {
      delete patch.targetIds;
      delete patch.targetSnapshotVersion;
      delete patch.targetCapturedAt;
    }
    finalDoc = Object.assign({}, hit.data, patch);
  } else {
    finalDoc = incoming;
  }
  finalDoc.id = String(id);
  const rowVals = _toRow(store, tenant, id, finalDoc, headers, isDed);
  if (hit) {
    sh.getRange(hit.rowIndex, 1, 1, headers.length).setValues([rowVals]);
  } else {
    sh.appendRow(rowVals);
  }
  return finalDoc;
}

function _handleSet(req) {
  const tenant = String(req.tenant || 'default');
  const store = String(req.store || '');
  const id = String(req.id || (req.data && req.data.id) || '');
  if (!store || !id) throw new Error('store dan id wajib diisi');
  const finalDoc = _upsertInStore(tenant, store, id, req.data || {}, req.merge !== false, req.preserveSessionTargets === true);
  return { ok: true, data: finalDoc, serverNow: Date.now() };
}

function _handleDelete(req) {
  const tenant = String(req.tenant || 'default');
  const store = String(req.store || '');
  const id = req.id ? String(req.id) : '';
  const { sh } = _getSheetForStore(store);
  const rows = _readStoreRows(tenant, store);
  const toDelete = id ? rows.filter(r => r.id === id) : rows;
  // Delete from bottom up to preserve row indices
  toDelete.sort((a, b) => b.rowIndex - a.rowIndex).forEach(r => sh.deleteRow(r.rowIndex));
  return { ok: true, deletedCount: toDelete.length, serverNow: Date.now() };
}

function _handleBatch(req) {
  const ops = Array.isArray(req.ops) ? req.ops : [];
  if (!ops.length) return { ok: true, count: 0, serverNow: Date.now() };

  // Group by (tenant, store) for fast sheet operations
  const groups = {};
  ops.forEach(op => {
    const key = String(op.tenant || 'default') + '::' + String(op.store || '');
    if (!groups[key]) groups[key] = { tenant: String(op.tenant || 'default'), store: String(op.store || ''), ops: [] };
    groups[key].ops.push(op);
  });

  let processed = 0;
  Object.keys(groups).forEach(key => {
    const g = groups[key];
    const { sh, headers, isDed } = _getSheetForStore(g.store);
    const existing = _readStoreRows(g.tenant, g.store);
    const byId = {};
    existing.forEach(r => { byId[r.id] = r; });

    const toAppend = [];
    const toDeleteRows = [];

    g.ops.forEach(op => {
      const id = String(op.id || (op.data && op.data.id) || '');
      if (!id) return;
      if (op.op === 'delete') {
        if (byId[id]) {
          toDeleteRows.push(byId[id].rowIndex);
          delete byId[id];
        }
        processed++;
      } else {
        const hit = byId[id];
        const incoming = _normalizeDoc(op.data || {}, id);
        let finalDoc;
        if (hit && op.merge !== false) {
          const patch = Object.assign({}, incoming);
          if (op.preserveSessionTargets && g.store === 'sesi' && Array.isArray(hit.data.targetIds)) {
            delete patch.targetIds;
            delete patch.targetSnapshotVersion;
            delete patch.targetCapturedAt;
          }
          finalDoc = Object.assign({}, hit.data, patch);
        } else {
          finalDoc = incoming;
        }
        finalDoc.id = id;
        const rowVals = _toRow(g.store, g.tenant, id, finalDoc, headers, isDed);
        if (hit && hit.rowIndex > 0) {
          sh.getRange(hit.rowIndex, 1, 1, headers.length).setValues([rowVals]);
          hit.data = finalDoc;
        } else {
          toAppend.push(rowVals);
          byId[id] = { rowIndex: -1, id, data: finalDoc };
        }
        processed++;
      }
    });

    if (toAppend.length) {
      const startRow = sh.getLastRow() + 1;
      sh.getRange(startRow, 1, toAppend.length, headers.length).setValues(toAppend);
    }
    if (toDeleteRows.length) {
      const uniq = Array.from(new Set(toDeleteRows)).sort((a, b) => b - a);
      uniq.forEach(rIdx => sh.deleteRow(rIdx));
    }
  });

  return { ok: true, count: processed, serverNow: Date.now() };
}

function _getOrCreateSubFolder(parent, name) {
  const safe = String(name || 'default').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60) || 'default';
  const it = parent.getFoldersByName(safe);
  return it.hasNext() ? it.next() : parent.createFolder(safe);
}

function _handleUploadPhoto(req) {
  const dataUrl = String(req.dataUrl || '');
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) throw new Error('Format dataUrl tidak valid');
  const mime = m[1] || 'image/jpeg';
  const bytes = Utilities.base64Decode(m[2]);
  const ext = mime.indexOf('png') >= 0 ? 'png' : 'jpg';
  const filename = String(req.filename || ('foto_' + Date.now() + '.' + ext));

  const rootIt = DriveApp.getFoldersByName(MEDIA_ROOT_FOLDER_NAME);
  const root = rootIt.hasNext() ? rootIt.next() : DriveApp.createFolder(MEDIA_ROOT_FOLDER_NAME);
  const tFolder = _getOrCreateSubFolder(root, req.tenant || 'default');
  const kFolder = _getOrCreateSubFolder(tFolder, req.kind || 'media');

  const blob = Utilities.newBlob(bytes, mime, filename);
  const file = kFolder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  const url = 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1000';
  return { ok: true, url, fileId: file.getId(), serverNow: Date.now() };
}

// ═══════════════════════════════════════════════════════════════════════
// SERVER-SIDE AUTO-LOCK & AUTO-ALPHA ENGINE
// Jalankan setupAutoLockTrigger() sekali di Apps Script editor.
// Setiap 5 menit server otomatis mengunci kegiatan yang waktunya habis
// dan menandai Alpha semua santri yang belum hadir (menghormati Uzur/Sakit/Izin).
// ═══════════════════════════════════════════════════════════════════════

function setupAutoLockTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(t => {
    if (t.getHandlerFunction() === 'autoLockExpiredSessionsServer') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('autoLockExpiredSessionsServer')
    .timeBased()
    .everyMinutes(5)
    .create();
  return 'Trigger autoLockExpiredSessionsServer aktif setiap 5 menit.';
}

function _parseTimeMin(str) {
  const m = String(str || '').trim().match(/^(\d{1,2})[:.](\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]), mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function _isShalatName(kgNama, skNama) {
  const txt = (String(kgNama || '') + ' ' + String(skNama || '')).toLowerCase();
  return /(shalat|sholat|solat|subuh|shubuh|dzuhur|zuhur|ashar|asar|maghrib|magrib|isya|jamaah|berjamaah|dhuha|tahajud|qiyamul)/i.test(txt);
}

function autoLockExpiredSessionsServer(onlyTenant) {
  const tz = _getSS().getSpreadsheetTimeZone() || DEFAULT_TIMEZONE;
  const now = new Date();
  const today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const nowHH = Number(Utilities.formatDate(now, tz, 'HH'));
  const nowMM = Number(Utilities.formatDate(now, tz, 'mm'));
  const nowMin = nowHH * 60 + nowMM;
  const dayOfWeek = Number(Utilities.formatDate(now, tz, 'u')) % 7; // 0=Min..6=Sab

  const regRows = _readStoreRows('global', 'registry');
  const tenants = new Set();
  if (onlyTenant) {
    tenants.add(String(onlyTenant));
  } else {
    regRows.forEach(r => { if (r.id) tenants.add(String(r.id)); });
    // Also discover tenants from kegiatan sheet
    const kgSheet = _getSheetForStore('kegiatan').sh;
    if (kgSheet.getLastRow() >= 2) {
      const vals = kgSheet.getRange(2, 1, kgSheet.getLastRow() - 1, 1).getValues();
      vals.forEach(v => { if (v[0]) tenants.add(String(v[0])); });
    }
  }

  let totalLocked = 0;
  let totalAlpha = 0;

  tenants.forEach(tenant => {
    const kgList = _readStoreRows(tenant, 'kegiatan').map(r => r.data).filter(x => !x.deleted && x.aktif !== false);
    const skList = _readStoreRows(tenant, 'subKeg').map(r => r.data).filter(x => !x.deleted && x.aktif !== false);
    const sntList = _readStoreRows(tenant, 'santri').map(r => r.data).filter(x => !x.deleted && x.aktif !== false);
    const angList = _readStoreRows(tenant, 'anggota').map(r => r.data).filter(x => !x.deleted);
    const sesList = _readStoreRows(tenant, 'sesi').map(r => r.data).filter(x => !x.deleted);
    const absList = _readStoreRows(tenant, 'absensi').map(r => r.data).filter(x => !x.deleted);
    const pelList = _readStoreRows(tenant, 'pelanggaran').map(r => r.data).filter(x => !x.deleted);
    const iznList = _readStoreRows(tenant, 'perizinan').map(r => r.data).filter(x => !x.deleted);
    const sktList = _readStoreRows(tenant, 'catatanSakit').map(r => r.data).filter(x => !x.deleted);
    const uzrList = _readStoreRows(tenant, 'uzur').map(r => r.data).filter(x => !x.deleted);

    const sntMap = {}; sntList.forEach(s => { sntMap[s.id] = s; });
    const sesMap = {}; sesList.forEach(s => { sesMap[s.id] = s; });
    const pelByAbs = {}; pelList.forEach(p => { if (p.absId) pelByAbs[p.absId] = p; });

    const izinMap = {};
    iznList.forEach(p => {
      if (p.status === 'aktif' || p.status === 'disetujui') {
        const start = String(p.tanggalMulai || p.tglMulai || '');
        const end = String(p.tanggalSelesai || p.tglKembali || p.tglSelesai || '9999-12-31');
        if ((!start || today >= start) && today <= end) izinMap[p.sntId] = p.id;
      }
    });
    const sakitMap = {};
    sktList.forEach(s => {
      if (s.status === 'sakit' || s.status === 'aktif' || (!s.tanggalSembuh && s.status !== 'sembuh')) {
        sakitMap[s.sntId] = true;
      }
    });
    const uzurMap = {};
    uzrList.forEach(u => {
      if (u.aktif === true || u.status === 'aktif') uzurMap[u.sntId] = true;
    });

    const activeToday = (hariAktif) => {
      if (!Array.isArray(hariAktif) || !hariAktif.length) return true;
      return hariAktif.includes(dayOfWeek);
    };

    const batchOps = [];
    const nowTs = Date.now();

    const finalizeSession = (sid, tanggal, kgObj, skObj, targetIds) => {
      let sx = sesMap[sid];
      if (sx && (sx.locked === true || sx.autoLockSuppressed === true)) return;
      const existingAbs = absList.filter(a => a.sesiId === sid);
      const absBySnt = {};
      existingAbs.forEach(a => { absBySnt[a.sntId] = a; });

      const finalTargets = (sx && Array.isArray(sx.targetIds)) ? sx.targetIds : targetIds;
      const isShalat = _isShalatName(kgObj && kgObj.nama, skObj && skObj.nama);

      finalTargets.forEach(sntId => {
        const rec = absBySnt[sntId];
        if (rec && rec.status && rec.status !== 'none') return; // Sudah hadir/izin/sakit/uzur/terlambat/alpha
        let finalStatus = 'alpha';
        let finalOleh = 'Server Sheets (Auto — waktu habis)';
        let finalPid = null;
        if (isShalat && uzurMap[sntId]) {
          finalStatus = 'uzur'; finalOleh = 'Server Sheets (Uzur aktif)';
        } else if (sakitMap[sntId]) {
          finalStatus = 'sakit'; finalOleh = 'Server Sheets (Catatan Sakit)';
        } else if (izinMap[sntId]) {
          finalStatus = 'izin'; finalOleh = 'Server Sheets (Perizinan)'; finalPid = izinMap[sntId];
        }
        const absId = 'abs_' + sid + '_' + sntId;
        const updatedAbs = Object.assign({}, rec || { id: absId, sesiId: sid, sntId }, {
          status: finalStatus,
          oleh: finalOleh,
          perizinanId: finalPid,
          updatedAt: nowTs,
          _srvTs: nowTs,
          serverReceivedAt: nowTs
        });
        batchOps.push({ tenant, store: 'absensi', op: 'set', id: absId, data: updatedAbs, merge: true });

        if (finalStatus === 'alpha') {
          totalAlpha++;
          if (!pelByAbs[absId]) {
            const sn = sntMap[sntId];
            const pelId = 'pel_auto_' + absId;
            const newPel = {
              id: pelId,
              tipe: 'auto',
              absId: absId,
              sntId: sntId,
              sntNama: (sn && sn.nama) || '-',
              kgId: kgObj ? kgObj.id : '',
              kgNama: (kgObj && kgObj.nama) || '-',
              skId: skObj ? skObj.id : null,
              skNama: (skObj && skObj.nama) || '',
              tanggal: tanggal,
              status: 'belum',
              catatanHukuman: '',
              fotoHukuman: '',
              pelanggaranJenis: 'Alpha',
              autoSource: 'waktu_habis_server',
              createdAt: nowTs,
              updatedAt: nowTs,
              _srvTs: nowTs
            };
            batchOps.push({ tenant, store: 'pelanggaran', op: 'set', id: pelId, data: newPel, merge: true });
            pelByAbs[absId] = newPel;
          }
        }
      });

      const lockedSesi = Object.assign({}, sx || {
        id: sid,
        tanggal: tanggal,
        kgId: kgObj ? kgObj.id : '',
        skId: skObj ? skObj.id : null,
        targetIds: finalTargets,
        createdAt: nowTs
      }, {
        locked: true,
        status: 'selesai',
        autoLockSuppressed: false,
        closedAt: nowTs,
        updatedAt: nowTs,
        _srvTs: nowTs
      });
      batchOps.push({ tenant, store: 'sesi', op: 'set', id: sid, data: lockedSesi, merge: true, preserveSessionTargets: true });
      totalLocked++;
    };

    // 1. Sub-kegiatan hari ini yang sudah lewat jamSelesai
    skList.forEach(s => {
      const parent = kgList.find(k => k.id === s.kgId);
      if (!parent) return;
      const startMin = _parseTimeMin(s.jamMulai || parent.jamMulai);
      const endMin = _parseTimeMin(s.jamSelesai || parent.jamSelesai);
      if (startMin === null || endMin === null) return;
      const effHari = (Array.isArray(s.hariAktif) && s.hariAktif.length) ? s.hariAktif : parent.hariAktif;
      if (!activeToday(effHari)) return;
      const expired = (startMin <= endMin) ? (nowMin >= endMin) : (nowMin >= endMin && nowMin < startMin);
      if (!expired) return;
      const sid = 'ses_' + today + '_' + s.kgId + '_' + s.id;
      const targets = angList.filter(a => a.skId === s.id && sntMap[a.sntId]).map(a => a.sntId);
      finalizeSession(sid, today, parent, s, targets);
    });

    // 2. Kegiatan induk tanpa sub-kegiatan yang sudah lewat jamSelesai
    kgList.forEach(k => {
      const hasSub = skList.some(s => s.kgId === k.id);
      if (hasSub) return;
      const startMin = _parseTimeMin(k.jamMulai);
      const endMin = _parseTimeMin(k.jamSelesai);
      if (startMin === null || endMin === null) return;
      if (!activeToday(k.hariAktif)) return;
      const expired = (startMin <= endMin) ? (nowMin >= endMin) : (nowMin >= endMin && nowMin < startMin);
      if (!expired) return;
      const sid = 'ses_' + today + '_' + k.id;
      const targets = sntList.map(x => x.id);
      finalizeSession(sid, today, k, null, targets);
    });

    // 3. Sesi tanggal lampau (< today) yang belum dikunci
    sesList.forEach(sx => {
      if (sx.locked === true || sx.autoLockSuppressed === true) return;
      if (!sx.tanggal || sx.tanggal >= today) return;
      const parent = kgList.find(k => k.id === sx.kgId) || { id: sx.kgId, nama: '-' };
      const skObj = sx.skId ? (skList.find(s => s.id === sx.skId) || { id: sx.skId, nama: '' }) : null;
      const targets = sx.skId
        ? angList.filter(a => a.skId === sx.skId && sntMap[a.sntId]).map(a => a.sntId)
        : sntList.map(x => x.id);
      finalizeSession(sx.id, sx.tanggal, parent, skObj, targets);
    });

    if (batchOps.length) {
      _handleBatch({ ops: batchOps });
    }
  });

  return { ok: true, lockedCount: totalLocked, alphaCount: totalAlpha, serverNow: Date.now() };
}
