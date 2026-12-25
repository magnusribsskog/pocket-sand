// Pocket Sand — AutoClicker worker regression tests (no browser required).
//
// Evaluates extension/autoclicker/plain-address.js and extension/autoclicker/background.js
// directly inside a mocked chrome.* environment with controllable storage/event ordering.
// Covers Sophie's two findings (including 0, 63, and 64 intervening folds, missing session
// owner + empty frame scan, eviction replay, browser-restart session boundary with restored
// tabs writing concurrently, and create -> remove/removePage -> delayed closed create+patch).
//
//   node test/autoclicker-worker-test.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLAIN_SRC = readFileSync(join(ROOT, "extension/autoclicker/plain-address.js"), "utf8");
const BG_SRC = readFileSync(join(ROOT, "extension/autoclicker/background.js"), "utf8");

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const tick = () => new Promise((r) => setImmediate(r));

function makeArea(backing, onChangedListeners, areaName) {
  let setHook = null;
  let getHook = null;
  return {
    _data: backing,
    setHooks({ set, get } = {}) { setHook = set || null; getHook = get || null; },
    async getKeys() { return Object.keys(backing); },
    async get(keys) {
      if (getHook) await getHook(keys);
      if (keys == null) return clone(backing);
      const out = {};
      for (const k of [].concat(keys)) {
        if (Object.prototype.hasOwnProperty.call(backing, k) && backing[k] !== undefined)
          out[k] = clone(backing[k]);
      }
      return out;
    },
    async set(obj) {
      if (setHook) await setHook(obj);
      const ch = {};
      for (const [k, v] of Object.entries(obj)) {
        if (v === undefined) continue;
        const had = Object.prototype.hasOwnProperty.call(backing, k);
        const oldValue = had ? clone(backing[k]) : undefined;
        backing[k] = clone(v);
        ch[k] = had ? { oldValue, newValue: clone(v) } : { newValue: clone(v) };
      }
      if (Object.keys(ch).length) {
        for (const fn of [...onChangedListeners]) fn(clone(ch), areaName);
      }
    },
    async remove(keys) {
      const ch = {};
      for (const k of [].concat(keys)) {
        if (Object.prototype.hasOwnProperty.call(backing, k)) {
          ch[k] = { oldValue: clone(backing[k]) };
          delete backing[k];
        }
      }
      if (Object.keys(ch).length) {
        for (const fn of [...onChangedListeners]) fn(clone(ch), areaName);
      }
    },
    async clear() {
      const ks = Object.keys(backing);
      if (ks.length) await this.remove(ks);
    }
  };
}

function createBrowserEnv({ local = {}, session = {}, tabs = [], execScript = null } = {}) {
  const localData = clone(local);
  const sessionData = clone(session);
  let tabList = clone(tabs);
  let execImpl = execScript;

  function bootWorker() {
    const onChangedListeners = [];
    const onMessageListeners = [];
    const onRemovedListeners = [];
    const onUpdatedListeners = [];
    const onStartupListeners = [];

    const localArea = makeArea(localData, onChangedListeners, "local");
    const sessionArea = makeArea(sessionData, onChangedListeners, "session");

    const chrome = {
      runtime: {
        id: "test-ext-id",
        lastError: null,
        onInstalled: { addListener() {} },
        onConnect: { addListener() {} },
        onStartup: { addListener(fn) { onStartupListeners.push(fn); } },
        onMessage: { addListener(fn) { onMessageListeners.push(fn); } }
      },
      contextMenus: {
        removeAll(cb) { if (cb) cb(); },
        create() {},
        onClicked: { addListener() {} }
      },
      commands: { onCommand: { addListener() {} } },
      action: {
        setBadgeText: async () => {},
        setBadgeTitle: async () => {},
        setBadgeBackgroundColor: () => {},
        setBadgeTextColor: () => {}
      },
      tabs: {
        onUpdated: { addListener(fn) { onUpdatedListeners.push(fn); } },
        onRemoved: { addListener(fn) { onRemovedListeners.push(fn); } },
        async query() { return clone(tabList); },
        async get(id) {
          const t = tabList.find((x) => x.id === id);
          if (!t) throw new Error(`No tab with id: ${id}`);
          return clone(t);
        },
        async update() {}
      },
      scripting: {
        async executeScript(spec) {
          if (execImpl) return execImpl(spec);
          return [];
        }
      },
      storage: {
        local: localArea,
        session: sessionArea,
        onChanged: { addListener(fn) { onChangedListeners.push(fn); } }
      }
    };

    const ctx = vm.createContext({
      chrome,
      console,
      crypto: globalThis.crypto,
      URL,
      setTimeout,
      clearTimeout,
      Promise,
      Set,
      Map,
      Object,
      Array,
      Number,
      String,
      Boolean,
      Error,
      JSON,
      Math,
      Date
    });
    ctx.globalThis = ctx;
    vm.runInContext(PLAIN_SRC, ctx, { filename: "extension/autoclicker/plain-address.js" });
    vm.runInContext(BG_SRC, ctx, { filename: "extension/autoclicker/background.js" });

    async function sendMessage(msg, sender = {}) {
      for (const fn of [...onMessageListeners]) {
        let responded = false;
        let response;
        let resolveResp;
        const wait = new Promise((r) => { resolveResp = r; });
        const keepOpen = fn(clone(msg), clone(sender), (val) => {
          if (!responded) { responded = true; response = val; resolveResp(val); }
        });
        if (keepOpen === true) return await wait;
        if (responded) return response;
      }
      return undefined;
    }

    async function drain() {
      for (let i = 0; i < 6; i++) await tick();
      await sendMessage({ type: "MT_FOLD", key: "mt:https://drain.invalid/" });
      for (let i = 0; i < 6; i++) await tick();
    }

    async function getSessionId() {
      const res = await sendMessage({ type: "MT_SESSION" });
      return (res && typeof res.sid === "string" && res.sid) ? res.sid : null;
    }

    return {
      ctx,
      local: localArea,
      session: sessionArea,
      sendMessage,
      drain,
      getSessionId,
      fireTabRemoved(tabId) {
        for (const fn of [...onRemovedListeners]) fn(tabId, {});
      },
      fireTabUpdated(tabId, info) {
        for (const fn of [...onUpdatedListeners]) fn(tabId, info, { id: tabId });
      },
      fireStartup() {
        for (const fn of [...onStartupListeners]) fn();
      }
    };
  }

  return {
    localData,
    sessionData,
    setTabs(t) { tabList = clone(t); },
    setExecScript(fn) { execImpl = fn; },
    clearSession() { for (const k of Object.keys(sessionData)) delete sessionData[k]; },
    bootWorker
  };
}

const KEY = "mt:https://example.test/page";
const mtnOf = (docId, key = KEY) => "mtn:" + key.slice(3) + ":" + docId;
const sampleRec = (uid, extra = {}) => Object.assign({
  id: 1,
  uid,
  mode: "element",
  fp: { tag: "BUTTON", id: "go", css: "#go", text: "Go" },
  fp0: { tag: "BUTTON", id: "go", css: "#go", text: "Go" },
  x: 40,
  y: 40,
  intervalMs: 1000,
  jitterMs: 0,
  stopAfterMin: 0,
  autoStart: false,
  lifetime: 10
}, extra);

const results = [];
const check = (name, cond, detail = "") => {
  results.push(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
};

// ── 1a. Sophie Case 1 (0 intervening folds): tab removed before delayed final payload ──
{
  const env = createBrowserEnv({ local: { [KEY]: [sampleRec("uA", { lifetime: 10, intervalMs: 1000 })] } });
  const w = env.bootWorker();
  await w.drain();
  const sid = await w.getSessionId();
  const basePayload = sid ? { sid } : {};

  await w.sendMessage({ type: "MT_DOC_HELLO", docId: "docA" }, { tab: { id: 1 }, documentId: "chromedoc-1" });
  await w.local.set({ [mtnOf("docA")]: { c: { uA: 3 }, ...basePayload } });
  await w.drain();

  // Tab 1 is reported removed BEFORE docA's delayed final pagehide payload arrives.
  w.fireTabRemoved(1);
  await w.drain();

  // Delayed closed payload arrives with cumulative 5 and an intervalMs patch.
  await w.local.set({
    [mtnOf("docA")]: {
      c: { uA: 5 },
      ops: [{ op: "patch", cid: "uA", fields: { intervalMs: 250 } }],
      closed: true,
      ...basePayload
    }
  });
  await w.drain();

  const rec = env.localData[KEY]?.[0];
  check(
    "Sophie 1a: tab removed before delayed closed payload (3 -> closed 5 + patch) -> 15 and patch applied",
    rec?.lifetime === 15 && rec?.intervalMs === 250 && !(mtnOf("docA") in env.localData),
    `lifetime=${rec?.lifetime}, intervalMs=${rec?.intervalMs}, mtnLeft=${mtnOf("docA") in env.localData}`
  );
}

// ── 1b. Sophie Case 1: missing session owner + empty frame scan before delayed final payload ──
{
  const env = createBrowserEnv({
    local: { [KEY]: [sampleRec("uB", { lifetime: 10, intervalMs: 1000 })] },
    tabs: [{ id: 1, url: "https://example.test/page" }],
    execScript: async () => [] // successful but empty frame scan
  });
  const w1 = env.bootWorker();
  await w1.drain();
  const sid = await w1.getSessionId();
  const basePayload = sid ? { sid } : {};

  // Publish unclosed 3 WITHOUT sending MT_DOC_HELLO (missing session owner).
  await w1.local.set({ [mtnOf("docB")]: { c: { uB: 3 }, ...basePayload } });
  await w1.drain();

  // Service worker sleeps and wakes within the SAME browser session (session storage intact).
  const w2 = env.bootWorker();
  await w2.drain();
  await w2.sendMessage({ type: "MT_FOLD", checkUnclosed: true });
  await w2.drain();

  // Delayed final closed payload arrives with cumulative 5 + patch.
  await w2.local.set({
    [mtnOf("docB")]: {
      c: { uB: 5 },
      ops: [{ op: "patch", cid: "uB", fields: { intervalMs: 320 } }],
      closed: true,
      ...basePayload
    }
  });
  await w2.drain();

  const rec = env.localData[KEY]?.[0];
  check(
    "Sophie 1b: missing session owner + empty frame scan + SW wake before delayed final payload -> 15 and patch applied",
    rec?.lifetime === 15 && rec?.intervalMs === 320 && !(mtnOf("docB") in env.localData),
    `lifetime=${rec?.lifetime}, intervalMs=${rec?.intervalMs}, mtnLeft=${mtnOf("docB") in env.localData}`
  );
}

// ── 1c. Sophie Case 1: 63 intervening one-click folds before delayed final payload -> 78 ──
{
  const env = createBrowserEnv({ local: { [KEY]: [sampleRec("u63", { lifetime: 10, intervalMs: 1000 })] } });
  const w = env.bootWorker();
  await w.drain();
  const sid = await w.getSessionId();
  const basePayload = sid ? { sid } : {};

  await w.sendMessage({ type: "MT_DOC_HELLO", docId: "doc63" }, { tab: { id: 1 }, documentId: "chromedoc-63" });
  await w.local.set({ [mtnOf("doc63")]: { c: { u63: 3 }, ...basePayload } });
  await w.drain();

  w.fireTabRemoved(1);
  await w.drain();

  for (let i = 1; i <= 63; i++) {
    await w.local.set({ [mtnOf("other63_" + i)]: { c: { u63: 1 }, closed: true, ...basePayload } });
  }
  await w.drain();

  await w.local.set({
    [mtnOf("doc63")]: {
      c: { u63: 5 },
      ops: [{ op: "patch", cid: "u63", fields: { intervalMs: 400 } }],
      closed: true,
      ...basePayload
    }
  });
  await w.drain();

  const rec = env.localData[KEY]?.[0];
  check(
    "Sophie 1c: 63 intervening one-click folds before delayed final payload -> 78 and patch applied (not 76)",
    rec?.lifetime === 78 && rec?.intervalMs === 400 && !(mtnOf("doc63") in env.localData),
    `lifetime=${rec?.lifetime}, intervalMs=${rec?.intervalMs}`
  );
}

// ── 1d. Sophie Case 1: 64 intervening one-click folds before delayed final payload -> 79 ──
{
  const env = createBrowserEnv({ local: { [KEY]: [sampleRec("u64", { lifetime: 10, intervalMs: 1000 })] } });
  const w = env.bootWorker();
  await w.drain();
  const sid = await w.getSessionId();
  const basePayload = sid ? { sid } : {};

  await w.sendMessage({ type: "MT_DOC_HELLO", docId: "doc64" }, { tab: { id: 1 }, documentId: "chromedoc-64" });
  await w.local.set({ [mtnOf("doc64")]: { c: { u64: 3 }, ...basePayload } });
  await w.drain();

  w.fireTabRemoved(1);
  await w.drain();

  for (let i = 1; i <= 64; i++) {
    await w.local.set({ [mtnOf("other64_" + i)]: { c: { u64: 1 }, closed: true, ...basePayload } });
  }
  await w.drain();

  await w.local.set({
    [mtnOf("doc64")]: {
      c: { u64: 5 },
      ops: [{ op: "patch", cid: "u64", fields: { intervalMs: 450 } }],
      closed: true,
      ...basePayload
    }
  });
  await w.drain();

  const rec = env.localData[KEY]?.[0];
  check(
    "Sophie 1d: 64 intervening one-click folds before delayed final payload -> 79 and patch applied (not 82)",
    rec?.lifetime === 79 && rec?.intervalMs === 450 && !(mtnOf("doc64") in env.localData),
    `lifetime=${rec?.lifetime}, intervalMs=${rec?.intervalMs}`
  );
}

// ── 1e. Eviction safety: closed doc replayed after 64 other folds in the same session -> no double-count ──
{
  const env = createBrowserEnv({ local: { [KEY]: [sampleRec("uEv", { lifetime: 10 })] } });
  const w = env.bootWorker();
  await w.drain();
  const sid = await w.getSessionId();
  const basePayload = sid ? { sid } : {};

  await w.local.set({ [mtnOf("docEv")]: { c: { uEv: 5 }, closed: true, ...basePayload } });
  await w.drain();

  for (let i = 1; i <= 64; i++) {
    await w.local.set({ [mtnOf("otherEv_" + i)]: { c: { uEv: 1 }, closed: true, ...basePayload } });
  }
  await w.drain();

  // Simulate retryFailedMtn replaying docEv after an ambiguous failure in bfcache.
  await w.local.set({ [mtnOf("docEv")]: { c: { uEv: 5 }, closed: true, ...basePayload } });
  await w.drain();

  const rec = env.localData[KEY]?.[0];
  check(
    "Sophie 1e: closed doc replayed after 64 other folds in same session is not double-counted (79, not 84)",
    rec?.lifetime === 79 && !(mtnOf("docEv") in env.localData),
    `lifetime=${rec?.lifetime}, mtnLeft=${mtnOf("docEv") in env.localData}`
  );
}

// ── 1f. Browser restart: prior-session crashed unclosed mtn folds while restored tab's unclosed mtn stays untouched ──
{
  const env = createBrowserEnv({ local: { [KEY]: [sampleRec("uRst", { lifetime: 10, intervalMs: 1000 })] } });
  const w1 = env.bootWorker();
  await w1.drain();
  const sid1 = await w1.getSessionId();

  // Session 1 crashed tab leaves unclosed mtn with 3 clicks.
  await w1.local.set({ [mtnOf("crashed1")]: { c: { uRst: 3 }, ...(sid1 ? { sid: sid1 } : {}) } });
  await w1.drain();
  const foldedDuringS1 = !(mtnOf("crashed1") in env.localData);

  // Browser restarts: session storage is wiped, new worker boots, and a restored tab
  // immediately requests MT_SESSION and writes its own unclosed mtn during startup.
  env.clearSession();
  const w2 = env.bootWorker();
  // Restored tab asks for session id concurrently with startup sweep.
  const sid2Promise = w2.getSessionId();
  // Another restored tab closes early (before knowing sid2) and writes closed:true with no sid.
  await w2.local.set({ [mtnOf("earlyClose2")]: { c: { uRst: 1 }, closed: true } });
  const sid2 = await sid2Promise;
  await w2.local.set({ [mtnOf("restored2")]: { c: { uRst: 2 }, ...(sid2 ? { sid: sid2 } : {}) } });
  // Even if onStartup fires AFTER restored2 already wrote its unclosed mtn, restored2 must stay untouched.
  w2.fireStartup();
  await w2.drain();

  const midLife = env.localData[KEY]?.[0]?.lifetime;
  const crashedGone = !(mtnOf("crashed1") in env.localData);
  const restoredKept = (mtnOf("restored2") in env.localData);

  // Even if earlyClose2 is replayed after startup cleared prior-session folded markers, it must NOT double-count.
  await w2.local.set({ [mtnOf("earlyClose2")]: { c: { uRst: 1 }, closed: true } });
  await w2.drain();
  const afterEarlyReplay = env.localData[KEY]?.[0]?.lifetime;

  // Now restored2 closes with cumulative 4 and a patch.
  await w2.local.set({
    [mtnOf("restored2")]: {
      c: { uRst: 4 },
      ops: [{ op: "patch", cid: "uRst", fields: { intervalMs: 555 } }],
      closed: true,
      ...(sid2 ? { sid: sid2 } : {})
    }
  });
  await w2.drain();

  const rec = env.localData[KEY]?.[0];
  check(
    "Session boundary: browser restart folds Session-1 crashed mtn, spares Session-2 restored tab, preserves early-close dedup",
    !foldedDuringS1 && sid1 && sid2 && sid1 !== sid2 &&
      crashedGone && restoredKept && midLife === 14 && afterEarlyReplay === 14 &&
      rec?.lifetime === 18 && rec?.intervalMs === 555,
    `foldedS1=${foldedDuringS1}, sid1=${sid1}, sid2=${sid2}, crashedGone=${crashedGone}, restoredKept=${restoredKept}, mid=${midLife}, afterReplay=${afterEarlyReplay}, final=${rec?.lifetime}/${rec?.intervalMs}`
  );
}

// ── 2a. Sophie Case 2: create U -> remove U -> delayed closed payload create U + patch -> U stays deleted ──
{
  const env = createBrowserEnv();
  const w = env.bootWorker();
  await w.drain();
  const sid = await w.getSessionId();
  const basePayload = sid ? { sid } : {};
  const recU = sampleRec("uDel2a", { lifetime: 0, intervalMs: 1000 });

  await w.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "create", record: recU }] });
  const afterCreate = env.localData[KEY]?.length;

  await w.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "remove", cids: ["uDel2a"] }] });
  const afterRemove = env.localData[KEY];

  // Tab A sealed while _creating with no _snap -> closed mtn emits create U + patch U.
  await w.local.set({
    [mtnOf("docCreate2a")]: {
      ops: [
        { op: "create", record: recU },
        { op: "patch", cid: "uDel2a", fields: { intervalMs: 333 } }
      ],
      c: { uDel2a: 2 },
      closed: true,
      ...basePayload
    }
  });
  await w.drain();

  check(
    "Sophie 2a: create U -> remove U -> delayed closed create U + patch -> U stays deleted",
    afterCreate === 1 && afterRemove === undefined && !(KEY in env.localData) && !(mtnOf("docCreate2a") in env.localData),
    `afterCreate=${afterCreate}, afterRemove=${JSON.stringify(afterRemove)}, final=${JSON.stringify(env.localData[KEY])}`
  );
}

// ── 2b. Sophie Case 2 variant: create U -> removePage -> delayed closed create U + patch -> U stays deleted ──
{
  const env = createBrowserEnv();
  const w = env.bootWorker();
  await w.drain();
  const sid = await w.getSessionId();
  const basePayload = sid ? { sid } : {};
  const recU = sampleRec("uDel2b", { lifetime: 0, intervalMs: 1000 });

  await w.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "create", record: recU }] });
  await w.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "removePage" }] });

  await w.local.set({
    [mtnOf("docCreate2b")]: {
      ops: [
        { op: "create", record: recU },
        { op: "patch", cid: "uDel2b", fields: { intervalMs: 444 } }
      ],
      closed: true,
      ...basePayload
    }
  });
  await w.drain();

  check(
    "Sophie 2b: create U -> removePage -> delayed closed create U + patch -> U stays deleted",
    !(KEY in env.localData) && !(mtnOf("docCreate2b") in env.localData),
    `final=${JSON.stringify(env.localData[KEY])}`
  );
}

// ── 2c. Sophie Case 2 across browser restart: unfolded closed create U survives shutdown -> still deleted on restart, then cleared ──
{
  const env = createBrowserEnv();
  const w1 = env.bootWorker();
  await w1.drain();
  const sid1 = await w1.getSessionId();
  const recU = sampleRec("uDel2c", { lifetime: 0, intervalMs: 1000 });

  await w1.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "create", record: recU }] });
  await w1.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "remove", cids: ["uDel2c"] }] });

  // Simulate delayed closed mtn landing in storage right as browser exits (no onChanged handled in Session 1).
  env.localData[mtnOf("docCreate2c")] = {
    ops: [
      { op: "create", record: recU },
      { op: "patch", cid: "uDel2c", fields: { intervalMs: 555 } }
    ],
    closed: true,
    ...(sid1 ? { sid: sid1 } : {})
  };

  // Browser restarts: Session 2 sweeps prior-session mtn USING prior-session mtw:deleted, then clears mtw:deleted/mtw:folded.
  env.clearSession();
  const w2 = env.bootWorker();
  await w2.drain();

  check(
    "Sophie 2c: create U -> remove U -> shutdown with unfolded create U -> restart keeps U deleted and clears prior lists",
    !(KEY in env.localData) && !(mtnOf("docCreate2c") in env.localData) &&
      !("mtw:deleted" in env.localData) && !("mtw:folded" in env.localData),
    `page=${JSON.stringify(env.localData[KEY])}, mtnLeft=${mtnOf("docCreate2c") in env.localData}, deleted=${JSON.stringify(env.localData["mtw:deleted"])}, folded=${JSON.stringify(env.localData["mtw:folded"])}`
  );
}

// ── 2d. Re-importing a deleted clicker backup in the same session succeeds with a fresh uid; delayed create U still blocked ──
{
  const env = createBrowserEnv();
  const w = env.bootWorker();
  await w.drain();
  const sid = await w.getSessionId();
  const basePayload = sid ? { sid } : {};
  const recU = sampleRec("uDel2d", { lifetime: 7, intervalMs: 1000 });

  await w.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "create", record: recU }] });
  await w.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "remove", cids: ["uDel2d"] }] });
  await w.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "import", records: [recU] }] });

  // Delayed create+patch for the OLD deleted uid must neither duplicate nor mutate the re-imported clicker.
  await w.local.set({
    [mtnOf("docCreate2d")]: {
      ops: [
        { op: "create", record: recU },
        { op: "patch", cid: "uDel2d", fields: { intervalMs: 99 } }
      ],
      closed: true,
      ...basePayload
    }
  });
  await w.drain();

  const list = env.localData[KEY] || [];
  check(
    "Sophie 2d: re-import after delete succeeds with fresh uid while delayed create U + patch stays blocked",
    list.length === 1 && list[0].uid && list[0].uid !== "uDel2d" && list[0].intervalMs === 1000,
    JSON.stringify(list.map((r) => ({ id: r.id, uid: r.uid, ms: r.intervalMs })))
  );
}

// ── 2e. Normal create-on-exit when initial MT_MUTATE never reached worker still creates U ──
{
  const env = createBrowserEnv();
  const w = env.bootWorker();
  await w.drain();
  const sid = await w.getSessionId();
  const basePayload = sid ? { sid } : {};
  const recU = sampleRec("uFresh2e", { lifetime: 0, intervalMs: 1000 });

  await w.local.set({
    [mtnOf("docCreate2e")]: {
      ops: [
        { op: "create", record: recU },
        { op: "patch", cid: "uFresh2e", fields: { intervalMs: 666 } }
      ],
      c: { uFresh2e: 2 },
      closed: true,
      ...basePayload
    }
  });
  await w.drain();

  const list = env.localData[KEY] || [];
  check(
    "Sophie 2e: normal closed create U + patch (never deleted) still creates U with patch and clicks",
    list.length === 1 && list[0].uid === "uFresh2e" && list[0].intervalMs === 666 && list[0].lifetime === 2,
    JSON.stringify(list.map((r) => ({ uid: r.uid, ms: r.intervalMs, life: r.lifetime })))
  );
}

// ── 2f. Same-session SW sleep/wake preserves mtw:deleted so delayed create U + patch stays blocked ──
{
  const env = createBrowserEnv();
  const w1 = env.bootWorker();
  await w1.drain();
  const sid1 = await w1.getSessionId();
  const recU = sampleRec("uDel2f", { lifetime: 0, intervalMs: 1000 });

  await w1.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "create", record: recU }] });
  await w1.sendMessage({ type: "MT_MUTATE", key: KEY, ops: [{ op: "remove", cids: ["uDel2f"] }] });

  // SW sleeps and wakes in the SAME browser session (storage.session NOT cleared).
  const w2 = env.bootWorker();
  await w2.drain();

  await w2.local.set({
    [mtnOf("docCreate2f")]: {
      ops: [
        { op: "create", record: recU },
        { op: "patch", cid: "uDel2f", fields: { intervalMs: 777 } }
      ],
      closed: true,
      ...(sid1 ? { sid: sid1 } : {})
    }
  });
  await w2.drain();

  check(
    "Sophie 2f: same-session SW sleep/wake preserves mtw:deleted -> delayed create U + patch stays deleted",
    !(KEY in env.localData) && !(mtnOf("docCreate2f") in env.localData),
    `final=${JSON.stringify(env.localData[KEY])}`
  );
}

const fails = results.filter((l) => l.startsWith("FAIL")).length;
console.log((fails ? `${results.length - fails} passed, ${fails} FAILED` : `ALL PASS (${results.length})`) + "\n" + results.join("\n"));
process.exit(fails ? 1 : 0);
