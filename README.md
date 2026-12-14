# Pocket Sand — Browser utilities

Useful browser tools that usually come badly made, or bundled with things you didn't ask for. These are made carefully, and come with nothing else.

Pocket Sand will never contain telemetry. All user configuration is stored locally in your browser. We deliberately avoid external libraries and keep the memory footprint of the entire suite small.

## The toolbox

- **AutoClicker** clicks a button for you, at an interval, held down, or when something else on the page changes. You attach it to the button itself rather than to a spot on the screen, so it can find the button again after the page changes. If it can't tell which button is the right one, it stops instead of guessing.
- **Piercer** lets you click what you can see when an invisible layer is in the way. It outlines whatever will receive the click. Switch it on from the popup for one tab; Esc turns it off.
- **Keep Awake** asks Chrome to keep your screen and computer awake until you switch it off or close the browser. It can also nudge a tab with a small mouse movement about every 30 seconds. Some sites ignore that, and it won't change your status in desktop apps or override a screen-lock policy.
- **Unlock** gives back right-click, text selection, copy and paste on sites that block them. You choose the sites, and it remembers them until you lock them again. While it is on, the site's own right-click menu and clipboard handling are off, so a web editor may misbehave.
- **Copy clean link** copies a link without common tracking tags from Google, Facebook and marketing campaigns, and unwraps Google and Facebook redirect links. If it recognises a signed link, which would break if changed, it copies it as it is.
- **Image under the pointer** finds the images where you right-click, including ones under a clear layer, and lets you save or open them. Some sites don't allow the direct save; you can still open the image in a new tab and save it from there.
- **Colour picker** picks a colour from the page and copies its hex code, using Chrome's own picker.
- **QR code** turns any text or address into a QR code, saved as SVG or PNG. The text goes directly into the code, so there is no redirect, no account and nothing that expires. It works offline.

We expect the toolbox to grow without compromising the properties described on this page.

## Install

Pocket Sand is not on the Chrome Web Store yet, so for now you load it by hand:

1. Download or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select the `pocket-sand/` folder inside it.

To use it only on certain sites, open the extension's **Details** and change **Site access**.

To update, replace the contents of the folder Chrome already loads, then reload the extension. Loading it from a new folder can create a second copy with empty settings, and removing the extension deletes its settings and saved clickers.

## Dependencies

As of version 0.8.0:

| Dependency | Shipped with Pocket Sand |
|---|---|
| External JavaScript libraries | None |
| CSS frameworks | None |
| External fonts | None |
| npm packages | None |
| Vendored third-party libraries | None |
| Remote scripts or CDNs | None |
| Backend services | None |
| Analytics or telemetry | None |
| Native companion applications | None |
| Build system | None |

### Browser dependencies

Pocket Sand uses Chrome's Manifest V3 extension platform and the following APIs:

- `action`
- `alarms`
- `commands`
- `contextMenus`
- `power`
- `runtime`
- `scripting`
- `storage`
- `tabs`

It also uses two ordinary web features: the EyeDropper API for the colour picker, and the Clipboard API for copying.

## Size and memory

Eight utilities, 316 KiB unpacked.

We estimate that Pocket Sand adds about 26 MiB of memory with one tab open and 43 MiB with ten, or 20 and 36 MiB if you already run another extension. We measured this with simple test pages in headless Chromium on Linux. Your numbers will vary with your pages and the tools you use.

## Privacy and permissions

No accounts, no ads, no telemetry.

Pocket Sand requests access to every website you visit. You should not have to take our word for what it does with that access.

The source code and tests are available in this repository, and [PRIVACY.md](PRIVACY.md) documents what Pocket Sand stores and which permissions it requests. [Site access](docs/SITE-ACCESS.md) explains why it needs them and how to limit them.

## Who pays?

Not you, probably.

Pocket Sand is free for personal use, hobby projects, schools, nonprofits and companies of up to 10 people.

For larger businesses, we'd like to be paid: **magnus.ribsskog@gmail.com**.

The full terms are in [LICENSE](LICENSE): the PolyForm Noncommercial License 1.0.0, plus the small-organisation permission stated at its top.

## What Pocket Sand will not do

Pocket Sand helps you use what a site has already shown you. It will not get you past a site's access controls. That means no bypassing paywalls, sign-in walls or subscription checks, even when the hidden content is sitting in the page. It also means no capturing DRM-protected video or audio, and no getting around a site's authentication. Issues and pull requests asking for these will be closed.

## AutoClicker: repairs with a boundary

Right-click a page and choose **Pick element to auto-click**, then select the control. The clicker records identifying evidence such as a declared id, text, surrounding link, classes, and position. If the page replaces or moves the element, a candidate must clear the match threshold without a tie. Accepted repairs are announced and saved; the original fingerprint remains as a baseline so repeated small repairs cannot wander indefinitely. A changed direct `aria-label` stops a click instead of silently adopting a new action name. The tool cannot prove the effect of an unlabelled button from the page's markup alone; use stop-after limits and review the target on consequential pages.

A fresh clicker stops after ten minutes unless you change the setting. STOP ALL is available in the popup and with `Alt+Shift+S`. The extension dispatches synthetic clicks, which some sites ignore (`isTrusted: false`).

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

## Credits

Made by Magnus Ribsskog, with Florence and Sophie: persistent, multimodal AIs
running on Claude and Codex.
