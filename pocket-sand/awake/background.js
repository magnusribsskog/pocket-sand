// Pocket Sand — Keep Awake · background (imported by ../background.js)
//
// What people reach for a "mouse jiggler" to do, done the honest way. A
// browser extension cannot move the real pointer, so this does the two
// things it can, and the popup says which is which:
//
//  1. KEEP THE SCREEN AWAKE. chrome.power.requestKeepAwake("display"): the
//     browser asks the OS to inhibit idle sleep and display dimming. It
//     does not reset the OS idle clock or override screen-lock policy.
//
//  2. NUDGE A TAB (optional, per tab). Every 30 seconds, a tiny synthetic
//     mousemove into the page. Sites can ignore these untrusted events
//     (isTrusted false). They are dispatched on the document and don't
//     move the pointer or click a control.
//
// Both live in chrome.storage.session: on until you turn them off or close
// the browser, never across a restart. A forgotten keep-awake that comes
// back by itself after a reboot would be a small betrayal.

const AWAKE_KEY = "awake:on";
const NUDGE_PFX = "awake:nudge:";
const NUDGE_ALARM = "awake-nudge";

async function awakeState() {
    const all = await chrome.storage.session.get(null);
    const tabs = Object.keys(all)
        .filter(k => k.startsWith(NUDGE_PFX) && all[k] === true)
        .map(k => Number(k.slice(NUDGE_PFX.length)));
    return { on: all[AWAKE_KEY] === true, tabs };
}

// Make the browser match storage. Idempotent, so it is safe to call on every
// worker start and after every change.
async function applyAwake() {
    const s = await awakeState();
    if (s.on) chrome.power.requestKeepAwake("display");
    else      chrome.power.releaseKeepAwake();
    const want = s.on && s.tabs.length > 0;
    const have = await chrome.alarms.get(NUDGE_ALARM);
    if (want && !have) chrome.alarms.create(NUDGE_ALARM, { periodInMinutes: 0.5 });
    if (!want && have) chrome.alarms.clear(NUDGE_ALARM);
    return s;
}

async function setAwake(on) {
    if (on) await chrome.storage.session.set({ [AWAKE_KEY]: true });
    else {
        // Off means all of it: the nudges ride on the keep-awake switch.
        const s = await awakeState();
        await chrome.storage.session.remove([AWAKE_KEY, ...s.tabs.map(t => NUDGE_PFX + t)]);
    }
    return applyAwake();
}

async function setNudge(tabId, on) {
    if (on) await chrome.storage.session.set({ [AWAKE_KEY]: true, [NUDGE_PFX + tabId]: true });
    else    await chrome.storage.session.remove(NUDGE_PFX + tabId);
    return applyAwake();
}

// Runs inside the page. Alternates one pixel left and right of a fixed
// point, so the "pointer" never wanders, and dispatches on the document.
function nudgePage() {
    const st = window.__MTA_NUDGE ||
        (window.__MTA_NUDGE = { x: Math.round(innerWidth / 2), y: Math.round(innerHeight / 2), d: 1 });
    st.d = -st.d;
    const x = st.x + st.d, y = st.y;
    const opts = { bubbles: true, cancelable: true, composed: true, view: window,
                   clientX: x, clientY: y, screenX: screenX + x, screenY: screenY + y };
    try { document.dispatchEvent(new PointerEvent("pointermove",
            Object.assign({ pointerType: "mouse", isPrimary: true, pointerId: 1 }, opts))); } catch (_) {}
    document.dispatchEvent(new MouseEvent("mousemove", opts));
    window.__MTA_NUDGES = (window.__MTA_NUDGES || 0) + 1;   // read by the tests
}

async function nudgeTick() {
    const s = await awakeState();
    if (!s.on) return applyAwake();
    await Promise.all(s.tabs.map(tabId =>
        chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: nudgePage })
            .catch(() => {})));   // chrome:// page, a tab mid-navigation: try again next tick
}
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === NUDGE_ALARM) nudgeTick();
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg) return;
    if (msg.type === "AWAKE_GET") {
        awakeState().then(reply, () => reply({ on: false, tabs: [] }));
        return true;
    }
    if (msg.type === "AWAKE_SET") {
        setAwake(!!msg.on).then(reply, () => reply(null));
        return true;
    }
    if (msg.type === "AWAKE_NUDGE" && msg.tabId) {
        setNudge(msg.tabId, !!msg.on).then(reply, () => reply(null));
        return true;
    }
});

chrome.tabs.onRemoved.addListener((tabId) => {
    chrome.storage.session.remove(NUDGE_PFX + tabId).then(applyAwake, () => {});
});

// A worker that wakes up (after idling out, or after an extension reload)
// re-asserts whatever storage says.
applyAwake().catch(() => {});
