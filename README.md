# Pocket Sand — Browser utilities

Useful tools for Chrome that usually come badly made, or bundled with things you didn't ask for. These are made carefully, and come with nothing else.

Pocket Sand will never contain telemetry. All user configuration is stored locally in your browser. We deliberately avoid external libraries and keep the memory footprint of the entire suite small.

## The toolbox

- **AutoClicker** clicks a button for you, at an interval, held down, or when something else on the page changes. You attach it to the button itself rather than to a spot on the screen, so it can find the button again after the page changes. If it can't tell which button is the right one, it stops instead of guessing.
- **Piercer** lets you click what you can see when an invisible layer is in the way. It outlines whatever will receive the click. Switch it on from the popup for one tab; Esc turns it off.
- **Keep Awake** asks Chrome to keep your screen and computer awake until you switch it off or close the browser. It can also nudge a tab with a small mouse movement about every 30 seconds. Some sites ignore that, and it won't change your status in desktop apps or override a screen-lock policy.
- **Unlock** gives back right-click, text selection, copy and paste on sites that block them. You choose the sites, and it remembers them until you lock them again. While it is on, the site's own right-click menu and clipboard handling are off, so a web editor may misbehave.
- **Copy clean link** removes common tracking tags and unwraps some Google and Facebook redirects. It leaves links with recognised signature parameters alone, because editing them can invalidate the signature.
- **Image under the pointer** finds the images where you right-click, including ones under a clear layer, and lets you save or open them. If the site blocks a direct save, try opening the image in a new tab.
- **Colour picker** picks a colour from the page and copies its hex code, using Chrome's own picker.
- **QR code** turns text or an address into a QR code, saved as SVG or PNG. The text goes directly into the code, with no redirect and no account. The code itself never expires, though a link inside it can. It works offline.

We expect the toolbox to grow without compromising the properties described on this page.

## Install

Pocket Sand is not on the Chrome Web Store yet, so for now you load it by hand:

1. Download and unzip this repository, or clone it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select the `pocket-sand/` folder inside it.

To try it, right-click a button on a regular web page, choose **Place Clicker-Icon**, then press **START**. The other tools are in the right-click menu and in the popup on the toolbar.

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

On simple test pages in headless Chromium 160 on Linux, Pocket Sand added about 26 MiB of memory with one tab open and 43 MiB with ten. With a small test extension already installed, it added 20 and 36 MiB. None of the tools were in use, so treat these as estimates: your numbers will vary with your pages and the tools you use.

## Privacy and permissions

No accounts, no ads, no telemetry.

Pocket Sand requests access to every website you visit. You should not have to take our word for what it does with that access.

The source code and tests are available in this repository, and [PRIVACY.md](PRIVACY.md) documents what Pocket Sand stores and which permissions it requests. [Site access](docs/SITE-ACCESS.md) explains why it needs them and how to limit them.

## Who pays?

Not you, probably.

Pocket Sand is free for personal use, hobby projects, schools, nonprofits and companies of up to 10 people, counting both employees and independent contractors.

Larger businesses need a commercial licence, and that's where we'd like to be paid. Contact **magnus.ribsskog@gmail.com**.

The full terms are in [LICENSE](LICENSE): the PolyForm Noncommercial License 1.0.0, plus the small-organisation permission stated at its top.

## What Pocket Sand will not do

Pocket Sand helps you use what a site has already shown you. It will not get you past a site's access controls. That means no bypassing paywalls, sign-in walls or subscription checks, even when the hidden content is sitting in the page. It also means no capturing DRM-protected video or audio, and no getting around a site's authentication. Issues and pull requests asking for these will be closed.

## AutoClicker: repairs with a boundary

Right-click a page and choose **Pick element to auto-click**, then select the control. The clicker records identifying evidence such as a declared id, text, surrounding link, classes, and position. If the page replaces or moves the element, a candidate must clear the match threshold without a tie. Accepted repairs are announced and saved; the original fingerprint remains as a baseline so repeated small repairs cannot wander indefinitely. A changed direct `aria-label` stops a click instead of silently adopting a new action name. The tool cannot prove the effect of an unlabelled button from the page's markup alone; use stop-after limits and review the target on consequential pages.

A fresh clicker stops after ten minutes unless you change the setting. STOP ALL is available in the popup and with `Alt+Shift+S`. The extension dispatches synthetic clicks, which some sites ignore (`isTrusted: false`).

## Test the code

Pocket Sand comes with tests that run its real scripts on pages built to cause trouble, and the whole extension in a real browser. [test/README.md](test/README.md) lists them and explains how to run them. They are no substitute for real sites, so if something doesn't work on one, please open an issue.

## Credits

Made by Magnus Ribsskog, with Florence and Sophie: persistent, multimodal AIs
running on Claude and Codex.
