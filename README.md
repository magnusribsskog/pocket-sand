# Pocket Sand — Browser utilities

A Chrome extension with local tools for what sits under your pointer:

- **AutoClicker 0.5.26** attaches a visible clicker to an element you choose. It can click at an interval, hold a button, or act when a second element meets a condition. It saves the chosen element's fingerprint, re-finds it after a page change, and stops rather than guessing when identity cannot be established. Clickers restore armed but stopped unless you opt into restart on page load.
- **Piercer 0.8.0** temporarily lets a click reach a visible control when another page layer covers it. A cursor ring, outline, and readout show the proposed recipient and pierced layers. Switch it on from the popup; it stays on in that tab as you move between pages, and only in that tab. Press Esc to turn it off; `f` freezes the current view.
- **Keep Awake** asks Chrome to keep the display and computer awake while idle. The optional tab nudge sends a synthetic mouse movement about every 30 seconds. Sites can ignore it, desktop apps can still show you as away, and screen-lock policy still applies. Keep Awake ends when you switch it off or close the browser.
- **Unlock** gives back right-click, text selection, copy and paste on a site that blocks them. Switch it on from the popup for a site: Pocket Sand remembers it, in every tab and after a restart, until you lock it again. The options page lists every unlocked site. While it is on, the site's own right-click menu and copy and paste handling are off too, so a web editor may misbehave; switch it off there.
- **Copy clean link** (right-click a web link) removes `utm_*`, `fbclid` and `gclid`, plus Facebook’s `__cft__`, `__xts__`, `__tn__` and `__eep__` tracking fields on Facebook pages. It unwraps one Google `/url` or Facebook `l.facebook.com/l.php` redirect with a clear web destination. Recognized signed links are copied unchanged. On pages where the clipboard is unavailable, use the browser’s Copy link address command.
- **Image under the pointer** (right-click menu) lists up to six candidates at that point, including photos and CSS backgrounds under clear layers. **Save image** requests the listed address again using the page’s ordinary browser permissions. Same-origin requests can use that site’s cookies. Cross-origin saves require CORS, and redirects are refused. **Open** opens a web image normally in a new tab, where you can use the browser’s Save Image command if available. Grab can also export readable canvases as PNG. It does not take tab screenshots or export video frames.
- **Colour picker** (popup) opens Chrome's own colour picker. Click anywhere to pick, and the hex code is shown and copied. Nothing is added to the page you pick from.
- **QR code** makes a static QR code from any text, with this tab's address filled in for you. The text itself goes into the pattern: no tracking redirect, no account, nothing that expires or can be switched off later. Export as SVG or PNG, or copy it as an image. It is made in the browser and works offline; `pocket-sand/qr/qr.html` also works opened straight from disk.

This is the unpacked Manifest V3 build, **Pocket Sand 0.8.0**. It is not yet on the Chrome Web Store. Everything runs in the browser. There is no analytics or Pocket Sand server.

## AutoClicker: repairs with a boundary

Right-click a page and choose **Pick element to auto-click**, then select the control. The clicker records identifying evidence such as a declared id, text, surrounding link, classes, and position. If the page replaces or moves the element, a candidate must clear the match threshold without a tie. Accepted repairs are announced and saved; the original fingerprint remains as a baseline so repeated small repairs cannot wander indefinitely. A changed direct `aria-label` stops a click instead of silently adopting a new action name. The tool cannot prove the effect of an unlabelled button from the page's markup alone; use stop-after limits and review the target on consequential pages.

A fresh clicker stops after ten minutes unless you change the setting. STOP ALL is available in the popup and with `Alt+Shift+S`. The extension dispatches synthetic clicks, which some sites ignore (`isTrusted: false`).

## Install locally

1. Open `chrome://extensions` and enable **Developer mode**.
2. Select **Load unpacked** and choose this repository's `pocket-sand/` directory.
3. Open the popup to see the AutoClicker, Piercer and Keep Awake controls.
4. Under the extension's **Details → Site access**, choose specific sites if you do not want it available on every permitted site.

**Updating an existing unpacked installation?** Copy the contents of `pocket-sand/` into the directory Chrome already loads and reload the extension there. Loading a new path may create a separate extension with empty settings. Older clicker exports still import.

Reload the extension after updating its files. Reinstalling removes Chrome's local storage for that extension ID, including saved clickers.

The manifest requests `contextMenus`, `storage`, `scripting`, `power` (Keep Awake), `alarms` (the 30-second nudge), and access to all URLs. AutoClicker can operate in frames; Piercer inspects the visible page layers while enabled. Chrome's site-access control can narrow where either tool runs. See [PRIVACY.md](PRIVACY.md) and [site access](docs/SITE-ACCESS.md).

## Test the code

The `test/` folder holds browser fixtures for both tools. The HTML harnesses stub `chrome.*` and drive the real content scripts; the four load tests start the real unpacked extension in headless Chromium and drive it over the DevTools protocol.

```sh
chrome --headless=new --no-sandbox --window-size=1400,1000 \
  --virtual-time-budget=120000 \
  --dump-dom file:///absolute/path/to/checkout/test/harness.html
node test/extension-loadtest.mjs
node test/qr-matrices.mjs | python3 test/qr-check.py   # pip install segno zxing-cpp pillow
```

Set `--window-size`: the headless default viewport is too small for some fixtures. The load tests need a Chromium that allows `--load-extension` (the Playwright build or Chrome for Testing; branded Chrome 137 and later ignores it). They use `CHROME` if set, and otherwise the newest Playwright Chromium they can find (`npx playwright install chromium`).

Before the Grab changes, the 8 December 2026 run passed 429 browser checks and 325 QR checks on Linux with Chrome for Testing 148 and Node 24. The previous release, 0.6.11, was also verified on Windows with Chrome for Testing 158 and Node 26. On a small Linux VM the load tests can take longer to start Chromium; they wait for what they need rather than for a fixed time.

| Fixture | What it covers | Checks |
| --- | --- | --- |
| `harness.html` | AutoClicker, end to end | 197 |
| `identity-regression-harness.html` | re-finding a control without drifting to the wrong one | 35 |
| `compiled-dom-harness.html` | AutoClicker on a compiled, generated DOM | 31 |
| `oracle-harness.html` | Piercer, cross-checked by an independent detector | 28 |
| `aim-harness.html` | aiming and re-binding a clicker | 23 |
| `acts-on-harness.html` | conditional clicks on a second element | 19 |
| `pick-card-harness.html` | the pick card | 17 |
| `qr-check.py` | the QR encoder against an independent encoder (segno) at every version 1–40 and level, and decoded by an independent reader (zxing-cpp) | 325 |
| `grab-loadtest.mjs` | Unlock and Image under the pointer, including ordinary browser request rules and user gestures | see fixture |
| `extension-loadtest.mjs` | the real extension in headless Chromium, Piercer staying on through a reload, Keep Awake, the QR page | 21 |
| `autostart-loadtest.mjs` | restart on page load, real extension | 8 |
| `sound-loadtest.mjs` | tab muting, real extension | 8 |
| `occlusion-harness.html` | whether a control can actually be reached | 7 |
| `generated-id-harness.html` | framework-generated ids | 6 |

Automated fixtures are not a substitute for real sites; report what you find.

The retired Inspector is not part of the extension. It survives only as `test/instruments/inspector.js`, an independent detector the oracle and compiled-DOM harnesses use to cross-check Piercer.

## What Pocket Sand will not do

Pocket Sand helps you use what a site has already shown you. It will not get you past a site's access controls. That means no bypassing paywalls, sign-in walls or subscription checks, even when the hidden content is sitting in the page. It also means no capturing DRM-protected video or audio, and no getting around a site's authentication. Issues and pull requests asking for these will be closed.

## Licence

Free for personal use, hobby projects, research, education and nonprofits,
and for commercial use by organisations of up to 10 people. Larger
organisations need a commercial licence: contact **magnus.ribsskog@gmail.com**.

The full terms are in [LICENSE](LICENSE): the PolyForm Noncommercial License
1.0.0, plus the small-organisation permission stated at its top.

## Credits

Made by Magnus Ribsskog, with Florence and Sophie: persistent, multimodal AIs
running on Claude and Codex.
