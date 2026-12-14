// services/sheetsService.js — Google Sheets Server Adapter (v31)
// Menggantikan seluruh backend Firebase (Firestore, Auth, Storage, Messaging)
// dengan Google Sheets + Google Drive melalui Google Apps Script Web App.
(function SheetsDBSetup() {
  'use strict';
  if (typeof window === 'undefined') return;

  const URL_KEY = 'pesantrenku_sheets_url';
  const DEFAULT_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1VRj_80pPxTmMA-YYmzx8hG_QAMEJ883WZ7BRaJMbPDQ/edit';
  const SERVER_TS_SENTINEL = '__SERVER_TIMESTAMP__';

  function getUrl() {
    try {
      return (window.PESANTRENKU_SHEETS_URL || localStorage.getItem(URL_KEY) || '').trim();
    } catch (e) { return ''; }
  }
  function setUrl(u) {
    try {
      const clean = String(u || '').trim();
      if (clean) localStorage.setItem(URL_KEY, clean);
      else localStorage.removeItem(URL_KEY);
      window.PESANTRENKU_SHEETS_URL = clean;
    } catch (e) {}
  }
  function isConfigured() {
    const u = getUrl();
    if (!u || /script\.google\.com\/macros\/(?:lil|userinterfaces)/i.test(u)) return false; return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec/i.test(u) || (/^https:\/\/[^\s/]+/i.test(u) && !/script\.google\.com\/macros\/?$/i.test(u));
  }

  async function rpc(payload, timeoutMs = 15000) {
    const url = getUrl();
    if (!url) {
      throw new Error('URL Server Google Sheets belum diatur. Buka Pengaturan → Cek Server untuk menempel URL Web App Apps Script.');
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('Browser sedang offline');
    }
    const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!res.ok) throw new Error('HTTP ' + res.status + ' dari Google Sheets Server');
      const txt = await res.text();
      let data;
      try { data = JSON.parse(txt); }
      catch (e) { throw new Error('Respons server bukan JSON valid (pastikan deployment Web App akses "Siapa saja").'); }
      if (data && data.ok === false) throw new Error(data.error || 'Error Google Sheets Server');
      return data;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function makeDocSnap(id, data, ref) {
    const exists = data !== null && data !== undefined;
    return {
      id: String(id || (data && data.id) || ''),
      exists,
      ref,
      data: () => exists ? JSON.parse(JSON.stringify(data)) : undefined
    };
  }

  function makeQuerySnap(items, colRef, prevMap) {
    const docs = (items || []).map(item => makeDocSnap(item.id, item, colRef.doc(item.id)));
    return {
      docs,
      empty: docs.length === 0,
      size: docs.length,
      forEach: fn => docs.forEach(fn),
      docChanges: () => {
        if (!prevMap) return docs.map(doc => ({ type: 'added', doc }));
        const changes = [];
        const nextIds = new Set();
        docs.forEach(doc => {
          nextIds.add(doc.id);
          const prevStr = prevMap.get(doc.id);
          const curStr = JSON.stringify(doc.data());
          if (prevStr === undefined) changes.push({ type: 'added', doc });
          else if (prevStr !== curStr) changes.push({ type: 'modified', doc });
        });
        prevMap.forEach((_, oldId) => {
          if (!nextIds.has(oldId)) {
            changes.push({ type: 'removed', doc: makeDocSnap(oldId, { id: oldId, deleted: true }, colRef.doc(oldId)) });
          }
        });
        return changes;
      }
    };
  }

  class SheetsDocRef {
    constructor(tenant, store, id) {
      this._tenant = tenant || 'default';
      this._store = store;
      this.id = String(id || '');
      this.path = (tenant === 'global' ? store : ('tenants/' + this._tenant + '/' + store)) + '/' + this.id;
    }
    collection(subStore) {
      if (this._store === 'tenants') {
        return new SheetsColRef(this.id, subStore);
      }
      return new SheetsColRef(this._tenant, this._store + '_' + subStore);
    }
    async get() {
      if (!isConfigured()) return makeDocSnap(this.id, null, this);
      const r = await rpc({ action: 'get', tenant: this._tenant, store: this._store, id: this.id });
      return makeDocSnap(this.id, r.exists ? r.data : null, this);
    }
    async set(data, opts = {}) {
      if (!isConfigured()) return;
      const merge = opts.merge !== false;
      await rpc({
        action: merge ? 'patch' : 'set',
        tenant: this._tenant,
        store: this._store,
        id: this.id,
        data: data || {},
        merge,
        preserveSessionTargets: opts.preserveSessionTargets === true
      });
    }
    async update(data) {
      return this.set(data, { merge: true });
    }
    async delete() {
      if (!isConfigured()) return;
      await rpc({ action: 'delete', tenant: this._tenant, store: this._store, id: this.id });
    }
    onSnapshot(onNext, onErr) {
      let stopped = false;
      let prevStr = null;
      const poll = async () => {
        if (stopped || !isConfigured()) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        try {
          const snap = await this.get();
          const curStr = JSON.stringify(snap.exists ? snap.data() : null);
          if (curStr !== prevStr) {
            prevStr = curStr;
            onNext(snap);
          }
        } catch (e) {
          if (onErr) onErr(e);
        }
      };
      poll();
      const iv = setInterval(poll, 20000);
      return () => { stopped = true; clearInterval(iv); };
    }
  }

  class SheetsColRef {
    constructor(tenant, store, opts = {}) {
      this._tenant = tenant || 'default';
      this._store = store;
      this._filters = opts.filters ? opts.filters.slice() : [];
      this._orderBy = opts.orderBy || null;
      this._orderDir = opts.orderDir || 'asc';
      this._limit = opts.limit || 0;
      this._startAfterId = opts.startAfterId || null;
    }
    _clone(patch) {
      return new SheetsColRef(this._tenant, this._store, Object.assign({
        filters: this._filters,
        orderBy: this._orderBy,
        orderDir: this._orderDir,
        limit: this._limit,
        startAfterId: this._startAfterId
      }, patch));
    }
    doc(id) {
      const docId = id || ('doc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7));
      return new SheetsDocRef(this._tenant, this._store, docId);
    }
    where(field, op, val) {
      return this._clone({ filters: this._filters.concat([{ field, op, val }]) });
    }
    orderBy(field, dir = 'asc') {
      return this._clone({ orderBy: field, orderDir: dir });
    }
    limit(n) {
      return this._clone({ limit: Number(n) || 0 });
    }
    startAfter(cursor) {
      const cid = cursor && cursor.id ? cursor.id : String(cursor || '');
      return this._clone({ startAfterId: cid });
    }
    async get() {
      if (!isConfigured()) return makeQuerySnap([], this, null);
      const r = await rpc({
        action: 'query',
        tenant: this._tenant,
        store: this._store,
        filters: this._filters,
        orderBy: this._orderBy,
        orderDir: this._orderDir,
        limit: this._limit,
        startAfterId: this._startAfterId
      });
      return makeQuerySnap(r.items || [], this, null);
    }
    onSnapshot(onNext, onErr) {
      let stopped = false;
      let prevMap = null;
      const intervalMs = (this._store === 'absensi' || this._store === 'sesi') ? 15000 : 30000;
      const poll = async () => {
        if (stopped || !isConfigured()) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        try {
          const r = await rpc({
            action: 'query',
            tenant: this._tenant,
            store: this._store,
            filters: this._filters,
            orderBy: this._orderBy,
            orderDir: this._orderDir,
            limit: this._limit,
            startAfterId: this._startAfterId
          });
          const items = r.items || [];
          const snap = makeQuerySnap(items, this, prevMap);
          const nextMap = new Map();
          items.forEach(it => nextMap.set(String(it.id), JSON.stringify(it)));
          const hadPrev = prevMap !== null;
          prevMap = nextMap;
          if (!hadPrev || snap.docChanges().length > 0) {
            onNext(snap);
          }
        } catch (e) {
          if (onErr) onErr(e);
        }
      };
      poll();
      const iv = setInterval(poll, intervalMs);
      return () => { stopped = true; clearInterval(iv); };
    }
  }

  class SheetsBatch {
    constructor() { this._ops = []; }
    set(ref, data, opts = {}) {
      this._ops.push({
        tenant: ref._tenant,
        store: ref._store,
        op: 'set',
        id: ref.id,
        data: data || {},
        merge: opts.merge !== false,
        preserveSessionTargets: opts.preserveSessionTargets === true
      });
      return this;
    }
    update(ref, data) { return this.set(ref, data, { merge: true }); }
    delete(ref) {
      this._ops.push({ tenant: ref._tenant, store: ref._store, op: 'delete', id: ref.id });
      return this;
    }
    async commit() {
      if (!this._ops.length || !isConfigured()) return;
      await rpc({ action: 'batch', ops: this._ops }, 25000);
      this._ops = [];
    }
  }

  const firestoreShim = {
    collection(name) {
      if (name === 'tenants') return new SheetsColRef('global', 'tenants');
      return new SheetsColRef('global', name);
    },
    batch() { return new SheetsBatch(); },
    settings() {},
    enablePersistence() { return Promise.resolve(); },
    async runTransaction(updateFn) {
      const pending = [];
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data, opts = {}) => { pending.push({ op: 'set', ref, data, opts }); },
        update: (ref, data) => { pending.push({ op: 'set', ref, data, opts: { merge: true } }); },
        delete: (ref) => { pending.push({ op: 'delete', ref }); }
      };
      const result = await updateFn(tx);
      if (pending.length && isConfigured()) {
        const b = new SheetsBatch();
        pending.forEach(p => {
          if (p.op === 'delete') b.delete(p.ref);
          else b.set(p.ref, p.data, Object.assign({ preserveSessionTargets: p.ref._store === 'sesi' }, p.opts));
        });
        await b.commit();
      }
      return result;
    }
  };

  async function uploadPhoto(dataUrl, meta = {}) {
    if (!isConfigured()) return dataUrl;
    const r = await rpc({
      action: 'uploadPhoto',
      tenant: meta.tenant || 'default',
      kind: meta.kind || 'media',
      filename: meta.filename || ('foto_' + Date.now() + '.jpg'),
      dataUrl
    }, 25000);
    return r.url || dataUrl;
  }

  const SheetsDB = {
    SPREADSHEET_ID: '1VRj_80pPxTmMA-YYmzx8hG_QAMEJ883WZ7BRaJMbPDQ',
    SPREADSHEET_URL: DEFAULT_SHEET_URL,
    SERVER_TS_SENTINEL,
    getUrl,
    setUrl,
    isConfigured,
    rpc,
    ping: () => rpc({ action: 'ping' }, 10000),
    runServerAutoLock: (tenant) => rpc({ action: 'runAutoLock', tenant: tenant || null }, 25000),
    uploadPhoto,
    getFirestoreShim: () => firestoreShim
  };

  // Minimal compatibility shim for legacy references to `firebase`
  const fakeUser = {
    uid: 'sheets_' + (localStorage.getItem('device_id') || 'local'),
    isAnonymous: true
  };
  const authShim = {
    currentUser: fakeUser,
    signInAnonymously: () => Promise.resolve({ user: fakeUser })
  };

  window.SheetsDB = SheetsDB;
  window.firebase = window.firebase || {
    apps: [{ name: 'sheets-backend' }],
    initializeApp: () => ({ name: 'sheets-backend' }),
    auth: () => authShim,
    firestore: Object.assign(() => firestoreShim, {
      FieldValue: { serverTimestamp: () => SERVER_TS_SENTINEL }
    }),
    storage: () => null,
    messaging: null
  };

  // Compatibility FirestoreService class backed by SheetsDB
  class FirestoreService {
    constructor(db, namespaceFn) {
      this._db = db || firestoreShim;
      this._nsFn = namespaceFn || (() => localStorage.getItem('tenant_ns') || 'default');
      this._AUDIT_TRAIL_STORES = new Set(['absensi','auditLog','pelanggaran','perizinan','catatanSakit','uzur']);
    }
    static _instance = null;
    static getInstance(db, nsFn) {
      if (!FirestoreService._instance) FirestoreService._instance = new FirestoreService(db || firestoreShim, nsFn);
      return FirestoreService._instance;
    }
    _col(store) { return this._db.collection('tenants').doc(this._nsFn()).collection(store); }
    async get(store, id) {
      const snap = await this._col(store).doc(id).get();
      return snap.exists ? snap.data() : null;
    }
    async set(store, id, data, opts = {}) {
      const cleaned = JSON.parse(JSON.stringify(data || {}));
      if (this._AUDIT_TRAIL_STORES.has(store)) cleaned._srvTs = SERVER_TS_SENTINEL;
      await this._col(store).doc(id).set(cleaned, { merge: opts.merge !== false });
      return data;
    }
    async delete(store, id) { await this._col(store).doc(id).delete(); }
  }
  window.FirestoreService = FirestoreService;
  console.log('[SheetsDB] Google Sheets Server Adapter v31 loaded.');
})();
