# Pocket Sand

Ten browser tools in one Chrome extension. No accounts or ads. Pocket Sand will never contain telemetry.

[Install](#install) · [Manual](docs/MANUAL.md) · [Try Bug Jar](#catch-your-first-bug) · [See a report](docs/bug-jar-example.org) · [Export to issue trackers](#export-to-issue-trackers) · [Explore the toolbox](#toolbox) · [Privacy and permissions](#privacy-and-permissions)

## Bug Jar

**Click the broken part of a web page and describe what went wrong.** Bug Jar turns that one sentence into a report you can hand to a developer or an AI assistant.

> After I close Help, clicking the mic no longer starts recording.

That’s everything you typed. Here’s what Bug Jar adds in this [example report](docs/bug-jar-example.org).

| Detail | What Bug Jar found |
| --- | --- |
| Button | Start voice input |
| Disabled | No |
| **Covering the button** | **Help dialog** |
| DOM path | `main › form#composer › button#mic` |
| Viewport | 1200 × 800 px |

Now you have a question worth asking. **Why is Help still in front of the microphone after you close it?** A screenshot could show a perfectly ordinary button.

In one timed try on Google’s AI page, we went from spotting a problem with the microphone icon to getting an AI reply in **17 seconds**, including the upload. That was one run. The example above uses a fictional chat app so you can inspect the report without anyone sharing a private conversation.

### Catch your first bug

1. Open Pocket Sand in the toolbar and choose **Catch a bug**.
2. Click the problem with either mouse button. Bug Jar intercepts that click, so you can point out a **Buy** button without placing an order. If something covers the button you meant, pick the button from the layers on the card. Bug Jar records what was above it.
3. Say what happened and what you expected. Check **Technical details**, then choose **Add to jar**.
4. Open **Bug Jar** in the toolbar popup. **Copy** a short plain-text summary for chat, or **Download all** for the full reports in one `.org` file.

**You decide what leaves your browser.** Check the page addresses and visible text before sharing. **Download all** can include several sites. The extension never submits a report for you.

### Hand it off

**For one bug**, give the file to a coding assistant with access to the project, or [convert it to Markdown](tools/bug-jar-convert.mjs) and paste it into an issue. GitHub doesn’t accept `.org` attachments. For the [sample report](docs/bug-jar-example.org), you might ask

> Trace what happens when Help closes. Check whether the dialog still intercepts clicks on the microphone. Show me how to reproduce it before changing the code.

**For a testing session**, keep going. Catch up to 200 findings, then download them grouped by site and page. Each entry starts with your words and includes the captured data as JSON. The file is plain text. You can read it in any editor.

### Export to issue trackers

One person can test a whole site without opening the issue tracker. Someone else can turn the findings into tickets later. The [converter](tools/bug-jar-convert.mjs) runs locally and produces one entry per finding.

| Where it’s going | What to use |
| --- | --- |
| [Jira Cloud](https://support.atlassian.com/jira-software-cloud/docs/create-issues-using-the-csv-importer/) or another tracker with CSV import | **CSV** (`-f csv`). Map the columns in your tracker and add any required project fields before importing. |
| GitHub Issues | **GitHub issue payloads** (`-f gh`) for a local preview, or the [GitHub helper](tools/bug-jar-to-github.mjs) to open issues with your approval. |
| An existing ticket or pull request | **Markdown** (`-f md`). Paste the report into a comment. |
| Your own integration | **JSON** (`-f json`). Feed the findings into your own script. |

**Try the adapter** from the repository root with Node.js 20 or later. No packages to install. This prints a CSV preview in your terminal.

```sh
node tools/bug-jar-convert.mjs docs/bug-jar-example.org -f csv
```

To make an import file, replace the sample path with your download and redirect the output to a new file, for example `> bugs.csv`. On Windows, use Command Prompt or PowerShell 7.4 or later. The older Windows PowerShell can garble the file. **Description contains your note.** Map **Covered by**, **DOM path**, **URL** and **Browser** separately if you want those clues in the ticket.

<details>
<summary><strong>Open GitHub issues from a download</strong></summary>

With GitHub CLI (`gh`) installed and signed in, replace `report.org` and `owner/repo` with your file and destination.

```sh
node tools/bug-jar-to-github.mjs report.org --repo owner/repo
```

The helper shows each proposed issue and asks before posting it. Check the repository visibility and page details before saying yes. A public issue is visible immediately.

</details>

<details>
<summary><strong>What Bug Jar captures and where it stops</strong></summary>

Bug Jar intercepts the selection click and records the page at that moment. You can report the whole page or choose from up to four layers under the pointer.

- **Element.** Role, label, visible text, DOM path, which one it is when several look alike, its test id or form name, what kind of element stands on each side of it (not what they say or are called), size, position, disabled state and any layers above the selected target in the list.
- **Page.** URL, viewport, browser, extension version and time. Query strings and fragments are omitted unless you include them.
- **Privacy.** The page can’t read your note in the isolated report card. Bug Jar leaves out form values, editable text, hidden text, HTML and screenshots. Visible text and URL paths can still identify people and private documents.
- **Limits.** Hover menus close when capture starts. The page can see pointer movement. What is inside a frame isn’t seen: Bug Jar reports the frame itself, and for one from another site only its origin. While a page has a dialog open that blocks the rest of it, the card blocks it too, until you close the card.
- **Storage.** Findings stay on this device. Copying leaves them in the jar. Downloading takes the exported findings out of the jar and keeps the last download until you forget or replace it.

</details>

## Toolbox

Alongside Bug Jar, Pocket Sand can automate repeated clicks, reach through invisible overlays, keep your screen awake, restore text selection, fix grammar, clean links, find images, pick colours and make QR codes.

<details>
<summary><strong>AutoClicker</strong>: element-bound auto-clicking with self-healing targets and conditional triggers.</summary>

- **Targeting.** Binds to an element by id, test id, link path, text, ARIA label, classes, position and the row it belongs to. Framework-generated ids are ignored. Works in open shadow roots. Canvas and video targets use a spot relative to the element, so it survives resizing.
- **Self-healing.** A replaced element is found again by scoring candidates on those properties. Ties are rejected, as are matches on appearance and position alone. Each repair is checked against the original target, not the previous repair.
- **Conditions.** Gate clicking on a second element: `≥`, `≤`, `=`, contains, or changes. Parses K/M/B/T suffixes.
- **Timing.** 30 ms minimum interval, optional ± jitter, or press and hold. Multiple clickers per page, with staggered starts when they share an interval.
- **Events.** Dispatches the full pointer and mouse sequence without moving the cursor. An element clicker waits while its target is covered. A clicker on a canvas, a video or a bare spot clicks whatever is on top there.
- **Iframes.** Supported natively. Sites that check `isTrusted` to refuse scripted clicks are respected, not bypassed. The clicks do carry the normal click count of 1, which some games look at.
- **Navigation.** Links and buttons that send a form are clicked once by default, after the page settles; the panel has a switch for it. Auto-start is off by default, has a 3-second grace period, and is refused if the clicker navigated away from the page last time.
- **Persistence.** Clickers are kept in local storage, with JSON export and import. They survive resizing, navigation, closing the tab and closing the browser, and can be removed from the clicker icon or the popup.
- **Stopping.** By click count or time, 10 minutes by default. Every stop states its reason. `Alt+Shift+S` stops all clickers in the tab.

**Limits.** Chrome throttles timers in background tabs. Before clicking, an element clicker checks that its target still sits in the row you chose, by the row's text. Rows that differ only by a number can't be told apart that way. When a page opens a dialog that blocks the rest of it, the clicker's icon and panel are behind it and can't be used until it is closed.

</details>

<details>
<summary><strong>Piercer</strong>: lets you click what you can see when an invisible layer is in the way.</summary>

Some pages put a transparent layer over a button or a video, so your click goes somewhere you didn't intend. While Piercer is on, invisible layers under the pointer stop catching clicks. The click that follows is your own, so the page treats it like any other.

It always shows what it is doing. A ring follows the pointer, the element that will receive your click is outlined, and a readout lists the layers it goes through. Press `F` to freeze the view and read it, `C` to copy it, and `Esc` to turn Piercer off.

Switch it on from the popup. It stays on in that tab as you move between pages, never spreads to other tabs, and ends when you close the browser.

**Limits.** It leaves alone anything that looks like a real control, such as an invisible checkbox over a styled one. Some pages use an invisible layer on purpose, for example to close a menu when you click outside it, and Piercer can go through that too.

</details>

<details>
<summary><strong>Keep Awake</strong>: keeps your screen and computer from going to sleep.</summary>

It asks Chrome to keep the display and the computer awake, until you switch it off or close the browser. It never comes back on by itself after a restart.

You can also nudge a tab. About every 30 seconds, the page is told that the mouse has moved very slightly. Your real pointer doesn't move and nothing is clicked.

**Limits.** Sites can ignore the nudge. Desktop apps can still show you as away, and a screen-lock policy on a work computer still applies.

</details>

<details>
<summary><strong>Unlock</strong>: gives back right-click, text selection, copy and paste on sites that block them.</summary>

Sites usually block these by catching the event before your browser can act on it. Unlock loads before the page's own scripts, so on the sites you choose, it can get there first and keep the page from stepping in.

Switch it on from the popup. It applies to that site in every tab, also after a restart, until you switch it off. A subdomain, such as `shop.example.com`, counts as a separate site. The settings page lists every site you have unlocked.

**Limits.** Some blocks are left: a page that stops the mouse press itself, or the key press of `Ctrl+C`, and text marked as not selectable inside a web component. While it is on, the site's own right-click menu and its copy and paste handling are off too. That can upset web editors, so switch it off there. It only gives you normal use of what the page already shows. It doesn't reveal anything hidden.

</details>

<details>
<summary><strong>GrammarFixer</strong>: quietly fixes small English slips in what you read, on the sites you choose.</summary>

It puts back missing apostrophes (`dont`, `youre`), the capital in `I`, and capitals at the start of sentences, so that untidy comments are easier to read. It is careful on purpose: slang stays, and when a word could mean something else, it is left alone.

It is off until you switch it on from the popup, one site at a time. Sites you haven't chosen don't load any of it, with one exception: if they show a site you did choose in a frame, the files load in that frame and do nothing. It changes only what you see: never what you type, and never links, code or ordinary buttons. Short labels are left alone too; a longer text that a page has marked as a button or a label may be tidied. Switch it off and the page's own words come back.

**Limits.** English only. Chrome's built-in language detector is asked first, and what it recognises as another language is left alone. A few words are often too little for it. Then the rest of the page decides, or its own language setting, and only if neither tells are the words treated as English. A comment section that comes from another site, such as Disqus, isn't fixed. If Purple Tuxedo of Shame, another extension of ours that filters comments, is already fixing the page, GrammarFixer stands aside.

</details>

<details>
<summary><strong>Copy clean link</strong>: copies a link without common tracking tags.</summary>

Right-click a web link and choose **Copy clean link**. It edits the address on your computer and never visits it.

- It removes `utm_*`, `fbclid` and `gclid` everywhere, and `__cft__`, `__xts__`, `__tn__` and `__eep__` on Facebook links.
- It unwraps Google's `/url`, in any country, and Facebook's `l.facebook.com` and `lm.facebook.com` redirects when it's clear where they lead, so you get the real address.
- When it removes a tag, the rest of the address stays exactly as it was.

**Limits.** It only removes tracking tags it knows, because removing the wrong one can break a link. Some links are signed and can stop working if they're edited, so it leaves the ones it recognises alone. If it can't copy on a page, use Chrome's own **Copy link address**.

</details>

<details>
<summary><strong>Image under the pointer</strong>: finds the picture you right-clicked, even under a clear layer.</summary>

Right-click a picture and choose **Image under the pointer**. A small card lists up to six images at that spot, including background images and ones covered by a transparent layer.

- **Save image** downloads the image file from its own address. If the picture is drawn on a canvas, it can be exported as a PNG when the page allows it.
- **Open** shows the image in a new tab.

**Limits.** Many sites keep their images on another server, which can refuse the direct save. If that happens, try opening the image in a new tab. It doesn't take screenshots or save video.

</details>

<details>
<summary><strong>Colour picker</strong>: picks a colour from the page and copies its hex code.</summary>

Open the popup, choose **Pick a colour**, and click anywhere on the page. You get a swatch and the hex code, which is copied for you. Click the code to copy it again, or press `Esc` while picking to cancel.

It uses the colour picker that is already built into Chrome, so nothing is added to the page.

</details>

<details>
<summary><strong>QR code</strong>: turns text or an address into a QR code.</summary>

Open it from the popup, and the current tab's address is filled in if it has one. You can replace it with any other text, including phone numbers, email addresses and Wi-Fi details. Choose the error correction and size, then copy the code as an image or download it as SVG or PNG.

The text goes directly into the code, with no redirect and no account. The code is made on your computer and works offline. It never expires, though a link inside it can.

**Limits.** A QR code can only hold so much, and more text makes a denser pattern. Anyone who can scan a Wi-Fi code can read the password in it.

</details>

We expect the toolbox to grow without compromising the properties described on this page.

## Install

Pocket Sand is not on the Chrome Web Store yet, so for now you load it by hand:

1. [Download the ZIP](https://github.com/magnusribsskog/pocket-sand/archive/refs/heads/main.zip) and unzip it, or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select the `extension/` folder inside it.

Reload any tabs you already had open. Open Pocket Sand from Chrome’s **Extensions** menu and choose **Catch a bug** to [try Bug Jar](#catch-your-first-bug). Pin Pocket Sand if you want it one click away.

To try AutoClicker, right-click a button, choose **Place Clicker-Icon**, then press **START**.

<details>
<summary>Updating, and limiting it to certain sites</summary>

To use it only on certain sites, open the extension's **Details** and change **Site access**.

To update, replace the contents of the folder Chrome already loads, then reload the extension. Loading it from a new folder can create a second copy with empty settings, and removing the extension deletes its settings and saved clickers.

</details>

## Dependencies

As of version 0.9.2:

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

<details>
<summary>Browser dependencies</summary>

Pocket Sand uses Chrome's Manifest V3 extension platform and the following APIs:

- `action`
- `alarms`
- `commands`
- `contextMenus`
- `i18n`
- `power`
- `runtime`
- `scripting`
- `storage`
- `tabs`

It also uses three ordinary web features: the EyeDropper API for the colour picker, the Clipboard API for copying, and the Web Locks API, so that Bug Jar's card and popup take turns with the jar.

</details>

## Size and memory

Ten utilities, about 540 KiB unpacked.

Measured with version 0.8.0, before Bug Jar: in our Chromium tests, Pocket Sand added approximately 26 MiB of RAM with one tab open and 43 MiB with ten, or 20 and 36 MiB in a browser already running another extension. Actual usage varies with pages and active tools.

## Privacy and permissions

No accounts, no ads, no telemetry.

Pocket Sand requests access to every website you visit so its early-load script can run before single-page apps (SPAs) take over the page. Restricting access to specific sites on demand forces a grant-and-reload loop on every new site, which breaks the flow and trains people to rubber-stamp permission prompts out of habit.

You should not have to take our word for what it does with that access.

The source code and tests are available in this repository, and [PRIVACY.md](PRIVACY.md) documents what Pocket Sand stores and which permissions it requests. The bugs you catch with Bug Jar stay on this device until you remove or download them, and the last download is kept until you forget it. Nothing is sent. [Site access](docs/SITE-ACCESS.md) explains why it needs them and how to limit them.

## Who pays?

Not you, probably.

Pocket Sand is free for personal use, hobby projects, schools, nonprofits and companies of up to 10 people, counting both employees and independent contractors.

Larger businesses need a commercial licence, and that's where we'd like to be paid. Contact **magnus.ribsskog@gmail.com**.

The full terms are in [LICENSE](LICENSE): the PolyForm Noncommercial License 1.0.0, plus the small-organisation permission stated at its top.

## What Pocket Sand will not do

Pocket Sand helps you use what a site has already shown you. It will not get you past a site's access controls. That means no bypassing paywalls, sign-in walls or subscription checks, even when the hidden content is sitting in the page. It also means no capturing DRM-protected video or audio, and no getting around a site's authentication. Issues and pull requests asking for these will be closed.

## Test the code

Pocket Sand comes with tests that run its real scripts on pages built to cause trouble, and the whole extension in a real browser. [test/README.md](test/README.md) lists them and explains how to run them. They are no substitute for real sites, so if something doesn't work on one, please open an issue.

This extension features widely in [The Museum of Hostile DOMs](https://magnusribsskog.github.io/museum-of-hostile-doms/), our art and test suite project. AI agents can start with its [room guide](https://magnusribsskog.github.io/museum-of-hostile-doms/rooms.html).

## Credits

Made by Magnus Ribsskog, with Florence and Sophie: persistent, multimodal AIs
running on Claude and Codex.
