// Pocket Sand · background service worker (merged 2026-09-23)
//
// One extension, several tools, and each tool keeps its own worker file so it
// can be read, and reasoned about, on its own. MV3 allows one service
// worker; importScripts at top level is how a classic worker composes, and
// the files register their listeners synchronously during this first
// evaluation, which is what MV3 requires for events to wake the worker.
//
// Shared surfaces, and who owns them:
//   - the toolbar button opens popup.html (AutoClicker's circuit breaker,
//     now with a Piercer switch). Neither tool listens to action.onClicked.
//   - the badge is AutoClicker's click counter. Piercer no longer badges:
//     its on-page announcement (ring, outline, readout) says it is on.
//   - commands: AutoClicker's alone since Pocket Sand 0.7.0 (Piercer's chord was dropped).
//   - storage.session, by prefix: AutoClicker's mute (mute:) and session id
//     (mtw:sid), Piercer's per-tab mode (mtp:), Keep Awake (awake:).
//   - storage.local also holds Unlock's site list (unlock:sites), which the
//     popup and options page write and every page reads itself: Unlock has
//     no worker part.
//   - storage.local "grammar:sites" is GrammarFixer's site list. Its worker part registers its
//     page scripts for those sites only; no other page loads them.
//   - the context menu: AutoClicker creates all items
//     in one removeAll() callback; each worker answers only its own.
//   - toast() lives in autoclicker/background.js; Grab and Clean Link use it too.
importScripts("autoclicker/plain-address.js", "autoclicker/background.js",
              "piercer/background.js", "awake/background.js",
              "grab/background.js", "cleanlink/background.js");
importScripts("bug-jar/basket.js", "bug-jar/background.js");
importScripts("grammar/background.js");
