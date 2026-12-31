# Pocket Sand user manual

Ten tools for working with web pages, in one Chrome extension. This manual covers version 0.9.2.

**Find a fault and hand it over:** [Bug Jar](#bug-jar)
**Click for you, or click through:** [AutoClicker](#autoclicker) · [Piercer](#piercer)
**Make a page behave:** [Unlock](#unlock) · [GrammarFixer](#grammarfixer) · [Keep Awake](#keep-awake)
**Take something with you:** [Copy clean link](#copy-clean-link) · [Image under the pointer](#image-under-the-pointer) · [Colour picker](#colour-picker) · [QR code](#qr-code)

Setting it up is described under [Install](../README.md#install). Working with an AI assistant? Give it [AGENTS.md](AGENTS.md).

## Where everything is

- **The popup.** Click Pocket Sand in the toolbar. Every tool starts here, except the ones that begin with a right-click.
- **The right-click menu.** On a page: **Place Clicker-Icon** and **Pick element to auto-click**. On a link: **Copy clean link**. On a picture: **Image under the pointer…**
- **Settings.** Opened from the popup. Choose which tools are shown, manage saved clickers, see which sites you have unlocked, and import or export.

| Shortcut | What it does |
| --- | --- |
| `Alt+Shift+A` | Start all clickers in this tab |
| `Alt+Shift+S` | Stop all clickers in this tab |
| `Esc` | Leave Bug Jar's picking, Piercer or the colour picker |

The two `Alt+Shift` shortcuts can be changed at `chrome://extensions/shortcuts`.

## Bug Jar

Click what is wrong, say it in one sentence, and get a report that a developer or an AI assistant can work from. You supply the sentence. Bug Jar supplies the element, what was covering it, its place in the page, the address, the browser and the window size.

### Catch a bug

1. Choose **Catch a bug** in the popup.
2. Click what is wrong. The page never receives this click, so you can point at a **Buy** button without buying.
3. If something lies on top of what you meant, choose the right layer on the card. For a fault that isn't in one place, choose the whole page.
4. Write what happened and what you expected. Open **Technical details** to see what else goes in.
5. Choose **Add to jar**.

Running clickers pause while you point. They stay paused until you start them again from the notice on the page, or leave the page.

### Empty the jar

Open **Bug Jar** in the popup.

| Button | What you get |
| --- | --- |
| **Copy site** | The findings from this site as plain text, for a chat or an e-mail. They stay in the jar. |
| **Download all** | Every finding from every site in one `.org` file, with the technical details. They leave the jar. |
| **Download again** | The last file once more, until you choose **Forget copy** or download a new one. |

The jar holds up to 200 findings. The file is plain text and opens in any editor: your words come first, and the exact data follows as JSON. Here is [an example](bug-jar-example.org).

### Send it on

Three small programs in `tools/` take the file further. They need Node.js 20 or later and nothing else.

**To a tracker that reads CSV,** such as Jira:

```sh
node tools/bug-jar-convert.mjs report.org -f csv > bugs.csv
```

Map **Summary** to the title and **Description** to your own words. **Covered by**, **DOM path**, **URL** and **Browser** are separate columns.

**To GitHub issues, one at a time:**

```sh
node tools/bug-jar-to-github.mjs report.org --repo owner/name
```

It shows each issue and waits for your yes. This one also needs [GitHub's own program, `gh`](https://cli.github.com), signed in.

**To an existing ticket or pull request:** use `-f md` and paste the result.

**To your own script:** use `-f json`.

Add `--host example.org` for one site, or `--state TODO` for one state.

**Good to know**
- A finding holds what the card showed: visible text, labels, the page address and your note. It leaves out form values, hidden text and screenshots. The address is kept without its query unless you include it. Read a report through before you share it.
- Menus that open on hover close when picking starts.
- Inside a frame, Bug Jar reports the frame and not what is in it. For a frame from another site it gives only the address of that site.
- On Windows, make the CSV file from Command Prompt or PowerShell 7.4 or later.

## AutoClicker

A clicker belongs to an element and not to a spot on the screen. It finds its button again when the page moves it or redraws it, and it stops and tells you why when it can't be sure.

### Place a clicker

1. Right-click a button and choose **Place Clicker-Icon**. To choose more freely, use **Pick element to auto-click** and click the element. Hold `Alt` for exactly the element under the pointer.
2. The panel opens. Set the interval, and press `Enter`. A number counts when you press `Enter`, not while you type.
3. Press **START**.

Click the icon to pause and resume, right-click it for the panel, and drag it with the right button to move it.

### The panel

| Setting | What it does |
| --- | --- |
| **action** | Click again and again, or hold the button down |
| **interval (ms)** | Time between clicks, 30 at the least |
| **jitter ± (ms)** | Varies the interval by up to this much |
| **stop after** | A number of clicks, a number of minutes, or both. 0 means no limit. The time limit is 10 minutes until you change it |
| **sensor** | Watch another element, and click only when it reads what you choose: `≥`, `≤`, `=`, contains, or changes |
| **restart on page load** | Start again when you come back to the page. This also needs **Auto-start** in the popup |

You can have several clickers on a page. They are saved with it, and are there when you come back. Take them to another computer with **Import & export** in Settings.

### When it stops

Every stop gives its reason on the page. The usual ones are that the limit is reached, that something covers the target, or that the target has changed. Put the page right, and press **START** again.

**Good to know**
- A link, or a button that sends a form, is clicked once unless you say otherwise in the panel.
- Chrome slows down timers in tabs you aren't looking at.
- Rows that differ only by a number look alike to the clicker.
- While a page shows a dialog that blocks everything else, the icon and the panel are behind it.
- Sites that refuse clicks made by programs are respected.

## Piercer

For the button you can see but can't press, because something invisible lies on top of it.

Switch on **Piercer** in the popup. A ring follows the pointer, the element that will get your click is outlined, and a readout names the layers in between. Then click as usual.

| Key | What it does |
| --- | --- |
| `F` | Freeze the view so you can read it |
| `C` | Copy the readout |
| `Esc` | Switch Piercer off |

It follows the tab from page to page until you switch it off or close the browser.

**Good to know.** Some invisible layers have a job, such as closing a menu when you click outside it. Piercer goes through those too. It leaves alone whatever looks like a real control.

## Unlock

Gives you back right-click, text selection, copy and paste on sites that take them away.

Switch on **Unlock** in the popup. It holds for that site, in every tab, until you switch it off. Settings lists the sites you have unlocked.

**Good to know**
- The site's own right-click menu and its own handling of copy and paste are off meanwhile. Switch Unlock off in web editors that depend on them.
- `shop.example.com` and `example.com` are two sites.
- A few blocks remain: pages that stop the mouse press itself or the keys for copying, and text marked as not selectable inside a web component.

## GrammarFixer

Tidies small slips in the English you read: `dont` becomes `don't`, `i` becomes `I`, and sentences begin with a capital.

Switch on **GrammarFixer** in the popup, one site at a time. Switch it off, and the page's own words come back. It never touches what you write, or links, code and ordinary buttons.

**Good to know.** English only; other languages are recognised and left alone. Where a word could mean something else, it stays as it was. Comment sections that come from another site aren't covered.

## Keep Awake

Keeps the screen and the computer from going to sleep.

Switch on **Keep awake** in the popup. It lasts until you switch it off or close the browser. To keep a page from thinking that you have left, open **Tab nudging & tool details** and choose **Nudge this tab**. The page is then told about twice a minute that the mouse has moved. Your pointer stays where it is.

**Good to know.** A page can ignore the nudge. A lock screen set by your workplace still applies.

## Copy clean link

Right-click a link and choose **Copy clean link**. You get the address without the common tracking tags, and without the detour that Google and Facebook put in front of it. Nothing is visited; the address is edited on your computer.

**Good to know.** It removes only what it knows to be tracking, and leaves the rest of the address as it was. Links that are signed are left alone when they are recognised.

## Image under the pointer

Right-click a picture and choose **Image under the pointer…** A card lists up to six images at that spot, background images and covered ones included. **Save image** downloads one, and **Open** shows it in a new tab.

**Good to know.** Where the picture's server refuses to have it saved this way, **Open** usually works. It doesn't save video.

## Colour picker

Choose **Pick a colour** in the popup and click anywhere on the page. The hex code is copied for you. Click the code to copy it again.

## QR code

Choose **QR code** in the popup. The address of the page is filled in, and you can write any other text instead: a phone number, an e-mail address, your Wi-Fi. Choose size and error correction, then **Copy as image**, **Download SVG** or **Download PNG**.

The code is made on your computer, holds the text itself, and never expires.

**Good to know.** Longer text makes a denser pattern. Whoever can scan a Wi-Fi code can read the password.

## When something doesn't work

| You see | Try |
| --- | --- |
| Nothing happens on a page that was open when you installed or updated | Reload the page |
| "Pocket Sand cannot run on this page" | Chrome keeps its own pages and the Web Store closed to every extension |
| A clicker that has stopped | Read the reason beside it, put the page right, press **START** |
| A clicker that doesn't start by itself | Both **restart on page load** in its panel and **Auto-start** in the popup have to be on |
| A site's menu or editor behaves strangely | Switch off **Unlock** there |
| Two copies of Pocket Sand, one of them empty | It was loaded from a new folder. Update by replacing what is in the old one |

Still wrong? Catch it with Bug Jar and [open an issue](https://github.com/magnusribsskog/pocket-sand/issues).

## Your data

Everything runs in your browser. No account, no analytics, and nothing is sent to us. [PRIVACY.md](../PRIVACY.md) lists what is stored, and [SITE-ACCESS.md](SITE-ACCESS.md) shows how to limit Pocket Sand to certain sites.
