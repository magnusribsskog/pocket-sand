// Pocket Sand — shared chrome.storage.local + AutoClicker service-worker stand-in for HTML harnesses.
// Mirrors extension/autoclicker/background.js's single serialized store queue, PocketSandPlain.applyOps,
// and atomic mtn:* counter folding so every HTML harness exercises the real extension saving path.
globalThis.PocketSandTestSW = (() => {
  "use strict";
  const clone = v => {
    if (v === undefined) return undefined;
    try { return structuredClone(v); } catch (_) { return JSON.parse(JSON.stringify(v)); }
  };
  const PAGE_PFX = "mt:", MTN_PFX = "mtn:", FOLDED_KEY = "mtw:folded", DELETED_KEY = "mtw:deleted";

  function createBus(opts = {}) {
    const data = opts.data || {};
    if (opts.initial) Object.assign(data, clone(opts.initial));
    const listeners = new Set();
    let sid = PocketSandPlain.newUid();
    let hold = false;
    const heldEvents = [];
    let getHook = opts.getHook || null;
    let setHook = opts.setHook || null;
    let removeHook = opts.removeHook || null;
    let sendHook = opts.sendHook || null;
    let setCount = 0, removeCount = 0;

    let swQueue = Promise.resolve();
    const enqueue = fn => {
      const r = swQueue.then(fn, fn);
      swQueue = r.then(() => {}, () => {});
      return r;
    };

    function emit(ch) {
      if (!Object.keys(ch).length) return;
      if (hold) { heldEvents.push(clone(ch)); return; }
      const toFold = Object.entries(ch).filter(([k, v]) =>
        k.startsWith(MTN_PFX) && Object.prototype.hasOwnProperty.call(v, "newValue") &&
        (v.newValue === null || (typeof v.newValue === "object" && v.newValue.closed))
      ).map(([k]) => k);
      if (toFold.length) enqueue(() => swFold(toFold)).catch(() => {});
      for (const fn of [...listeners]) {
        try { fn(clone(ch), "local"); } catch (e) { console.error(e); }
      }
    }

    const storageLocal = {
      _data: data,
      async getKeys() { return Object.keys(data); },
      async get(keys) {
        const gh = typeof getHook === "function" ? getHook : (typeof opts.getHookRef === "function" ? opts.getHookRef() : null);
        if (gh) return gh(keys, data);
        if (keys == null) return clone(data);
        const out = {};
        for (const k of [].concat(keys)) if (k in data && data[k] !== undefined) out[k] = clone(data[k]);
        return out;
      },
      async set(obj) {
        setCount++;
        const oldVals = {};
        for (const k of Object.keys(obj)) if (k in data) oldVals[k] = clone(data[k]);
        const sh = typeof setHook === "function" ? setHook : (typeof opts.setHookRef === "function" ? opts.setHookRef() : null);
        if (sh) {
          const res = await sh(obj, data, emit);
          if (res === "handled") return;
        }
        const ch = {};
        for (const [k, v] of Object.entries(obj)) {
          if (v === undefined) continue;
          data[k] = clone(v);
          ch[k] = { oldValue: oldVals[k], newValue: clone(v) };
        }
        emit(ch);
      },
      async remove(keys) {
        removeCount++;
        const rh = typeof removeHook === "function" ? removeHook : (typeof opts.removeHookRef === "function" ? opts.removeHookRef() : null);
        if (rh) {
          const res = await rh(keys, data, emit);
          if (res === "handled") return;
        }
        const ch = {};
        for (const k of [].concat(keys)) {
          if (k in data) {
            ch[k] = { oldValue: clone(data[k]) };
            delete data[k];
          }
        }
        emit(ch);
      }
    };

    async function swFold(mtnKeys) {
      const byPage = new Map(), stray = [];
      for (const mk of mtnKeys) {
        const p = PocketSandPlain.parseMtnKey(mk);
        if (!p) { stray.push(mk); continue; }
        (byPage.get(p.pageKey) || byPage.set(p.pageKey, []).get(p.pageKey)).push(mk);
      }
      if (stray.length) await storageLocal.remove(stray.length === 1 ? stray[0] : stray).catch(() => {});
      for (const [pageKey, keys] of byPage) {
        const got = await storageLocal.get([pageKey, FOLDED_KEY, DELETED_KEY, ...keys]);
        const present = Object.prototype.hasOwnProperty.call(got, pageKey) && got[pageKey] !== undefined;
        const foldedArr = Array.isArray(got[FOLDED_KEY]) ? got[FOLDED_KEY] : [];
        const foldedSet = new Set(foldedArr);
        const deletedArr = Array.isArray(got[DELETED_KEY]) ? got[DELETED_KEY] : [];
        const ops = [], toZero = {}, toRemove = [], newlyFolded = [];
        for (const mk of keys) {
          if (!Object.prototype.hasOwnProperty.call(got, mk)) continue;
          const v = got[mk], { docId } = PocketSandPlain.parseMtnKey(mk);
          if (v === null || typeof v !== "object" || foldedSet.has(docId)) { toRemove.push(mk); continue; }
          if (Array.isArray(v.ops)) ops.push(...v.ops);
          if (v.c || v.t) ops.push({ op: "fold", clicks: v.c, traps: v.t });
          toZero[mk] = null; toRemove.push(mk); newlyFolded.push(docId); foldedSet.add(docId);
        }
        if (newlyFolded.length) {
          const res = PocketSandPlain.applyOps(present, got[pageKey], ops, deletedArr);
          if (!res.ok) { await storageLocal.remove(toRemove.length === 1 ? toRemove[0] : toRemove).catch(() => {}); continue; }
          const nextFolded = foldedArr.concat(newlyFolded);
          const nextDeleted = res.deleted.length ? deletedArr.concat(res.deleted) : null;
          const dirty = res.changed || !!nextDeleted || ops.length > 0 || (!res.list.length && present);
          if (res.list.length > 0) {
            if (dirty) {
              const batch = Object.assign({ [FOLDED_KEY]: nextFolded }, toZero);
              if (res.changed) batch[pageKey] = res.list;
              if (nextDeleted) batch[DELETED_KEY] = nextDeleted;
              await storageLocal.set(batch);
            }
          } else {
            if (nextDeleted) await storageLocal.set({ [DELETED_KEY]: nextDeleted });
            if (present || res.changed) await storageLocal.remove(pageKey);
            if (dirty) await storageLocal.set(Object.assign({ [FOLDED_KEY]: nextFolded }, toZero));
          }
        }
        if (toRemove.length) await storageLocal.remove(toRemove.length === 1 ? toRemove[0] : toRemove).catch(() => {});
      }
    }

    async function swSweepClosed(pageKey = null) {
      const ks = (await storageLocal.getKeys()).filter(k =>
        k.startsWith(MTN_PFX) && (!pageKey || PocketSandPlain.isMtnFor(k, pageKey))).sort();
      if (!ks.length) return;
      const g = await storageLocal.get(ks);
      const closed = ks.filter(k => g[k] === null || typeof g[k] !== "object" || g[k].closed || g[k].sid !== sid);
      if (closed.length) await swFold(closed);
    }

    async function swMutate(key, ops) {
      if (typeof key !== "string" || !key.startsWith(PAGE_PFX) || key.length <= PAGE_PFX.length)
        return { ok: false, err: "invalid page key" };
      await swSweepClosed(key);
      const got = await storageLocal.get([key, DELETED_KEY]);
      const present = Object.prototype.hasOwnProperty.call(got, key) && got[key] !== undefined;
      const deletedArr = Array.isArray(got[DELETED_KEY]) ? got[DELETED_KEY] : [];
      const res = PocketSandPlain.applyOps(present, got[key], ops, deletedArr);
      if (!res.ok) return { ok: false, corrupt: !!res.corrupt, err: "unexpected data format in storage (not a list)" };
      const nextDeleted = res.deleted.length ? deletedArr.concat(res.deleted) : null;
      if (res.list.length > 0) {
        if (res.changed || nextDeleted) {
          const batch = {};
          if (res.changed) batch[key] = res.list;
          if (nextDeleted) batch[DELETED_KEY] = nextDeleted;
          await storageLocal.set(batch);
        }
      } else {
        if (nextDeleted) await storageLocal.set({ [DELETED_KEY]: nextDeleted });
        if (present || res.changed) await storageLocal.remove(key);
      }
      return { ok: true, list: res.list, idMap: res.idMap, droppedCreates: res.droppedCreates, sid };
    }

    function dispatchMessage(msg) {
      if (!msg) return Promise.resolve();
      if (msg.type === "MT_SESSION") return Promise.resolve({ ok: true, sid });
      if (msg.type === "MT_MUTATE" || msg.type === "MT_FOLD") {
        const run = msg.type === "MT_MUTATE"
          ? () => swMutate(msg.key, msg.ops)
          : () => swSweepClosed(msg.key || null).then(() => ({ ok: true }));
        return enqueue(run).catch(err => ({ ok: false, err: (err && err.message) || String(err) }));
      }
      return Promise.resolve({ ok: true });
    }

    function makeChromeForTab(tabOpts = {}) {
      const tabListeners = [];
      const onChanged = {
        addListener(fn) { tabListeners.push(fn); listeners.add(fn); }
      };
      const onSend = tabOpts.onSend || opts.onSend || null;
      return {
        chrome: {
          storage: { local: storageLocal, onChanged },
          runtime: {
            id: "test-ext",
            getURL: p => p,
            onMessage: { addListener(fn) { this._fn = fn; } },
            sendMessage(msg) {
              if (onSend) onSend(msg);
              const snh = typeof sendHook === "function" ? sendHook : (typeof opts.sendHookRef === "function" ? opts.sendHookRef() : null);
              if (snh) return snh(msg, () => dispatchMessage(msg));
              return dispatchMessage(msg);
            }
          }
        },
        destroy() { for (const fn of tabListeners) listeners.delete(fn); }
      };
    }

    return {
      data, storageLocal, makeChromeForTab,
      swFold: (ks) => enqueue(() => swFold(ks)),
      get setCount() { return setCount; },
      get removeCount() { return removeCount; },
      resetCounts() { setCount = 0; removeCount = 0; },
      setHold(on) {
        hold = !!on;
        if (!hold) {
          const q = heldEvents.splice(0);
          for (const ch of q) emit(ch);
        }
      },
      setHooks(sh, rh, gh, snh) {
        setHook = sh ?? null;
        if (arguments.length >= 2) removeHook = rh ?? null;
        if (arguments.length >= 3) getHook = gh ?? null;
        if (arguments.length >= 4) sendHook = snh ?? null;
      },
      clear() {
        for (const k of Object.keys(data)) delete data[k];
        heldEvents.length = 0;
        setCount = 0; removeCount = 0;
      }
    };
  }

  function install(opts = {}) {
    const bus = createBus(opts);
    const handle = bus.makeChromeForTab(opts);
    globalThis.chrome = handle.chrome;
    globalThis.__swBus = bus;
    return bus;
  }

  return { createBus, install };
})();
