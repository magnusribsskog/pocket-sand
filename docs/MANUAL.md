# Pocket Sand user manual

Ten tools for working with web pages, in one Chrome extension. This manual covers version 0.9.3.

**Find a fault and hand it over:** [Bug Jar](#bug-jar)
**Click for you, or click through:** [AutoClicker](#autoclicker) · [Piercer](#piercer)
**Make a page behave:** [Unlock](#unlock) · [GrammarFixer](#grammarfixer) · [Keep awake](#keep-awake)
**Take something with you:** [Copy clean link](#copy-clean-link) · [Image under the pointer](#image-under-the-pointer) · [Pick a colour](#pick-a-colour) · [QR code](#qr-code)

To set it up, see [Install](../README.md#install).

## Where everything is

**The popup** opens when you click Pocket Sand in the toolbar. Bug Jar, Piercer, Unlock, GrammarFixer, Keep awake, the colour picker and QR codes start here.

**The right-click menu** has the rest:

| Right-click | Choose |
| --- | --- |
| A page | **Place Clicker-Icon**, **Pick element to auto-click** or **Image under the pointer…** |
| A link | **Copy clean link** |
| A picture | **Image under the pointer…** |

**Settings** opens from the popup. It lists your saved clickers and the sites where Unlock and GrammarFixer are on, and it imports and exports clickers.

| Shortcut | What it does |
| --- | --- |
| `Alt+Shift+A` | Start all clickers in this tab |
| `Alt+Shift+S` | Stop all clickers in this tab |
| `Esc` | Cancel picking, close an open card or panel, or switch Piercer off |

You can change the two `Alt+Shift` shortcuts at `chrome://extensions/shortcuts`.

## Bug Jar

Click what is wrong, say it in one sentence, and get a report that a developer or an AI assistant can work from.

Say that a microphone button does nothing because an invisible dialog lies on top of it. You click the button and write "The mic doesn't start." Bug Jar adds which button it was, what covered it, the address, the browser and the window size.

### Catch a bug

1. Choose **Catch a bug** in the popup.
2. Click what is wrong. The page never receives this click, so you can point at a **Buy** button without buying.
3. The card shows what you hit. If something lay on top of what you meant, choose the right one from the list. That is also how the report learns what was in the way.
4. Write what happened and what you expected. **Technical details** shows what else goes in.
5. Choose **Add to jar**.

For a fault that isn't in one place, choose **Report the whole page** in the popup instead.

`Esc` or **Close** throws the card and its note away. Picking ends by itself after a minute.

The report holds what the card shows: visible text, labels, the page address and your note. It leaves out form values, hidden text and screenshots. The part of the address after `?` or `#` can hold private codes, so it is left out unless you tick **Include the rest of the address**.

Clickers that are running pause while you point. Afterwards, click the notice on the page to restart them all, or a clicker's icon to restart that one.

### Look through the jar

Open **Bug Jar** in the popup and choose a site from the list.

| Button on a finding | What it does |
| --- | --- |
| **Edit** | Change what you wrote. It is saved as you type |
| **GitHub** | Open GitHub's form for a new issue, filled in |
| **Copy** | Copy this finding as plain text |
| **Remove** | Delete it |

The first time you choose **GitHub** for a site, it asks which repository the issue should go to. Write `owner/name` and choose **Open on GitHub**. The form opens in a new tab. After that, one press on **GitHub** is enough, and **Change** at the top of the jar picks another repository. Read it there, change what you like, and submit it. You need to be signed in to GitHub. The finding stays in the jar, so remove it when the issue is in place.

GitHub receives the text when the form opens. If a report holds something private, edit it first or send it another way.

### Empty the jar

| Button | What you get |
| --- | --- |
| **Copy site** | Your findings from the chosen site as plain text, for a chat or an e-mail. They stay in the jar |
| **Download all** | Every finding from every site in one `.org` file, with the technical details. They leave the jar |
| **Download again** | The last file once more. It is kept until you choose **Forget copy** or download a new one |
| **Discard this site's findings** | Nothing. They are deleted |

Read the report through before you share it.

The file is plain text and opens in any editor. Your words come first, and the exact data follows. Here is [an example](bug-jar-example.org). To turn a whole file into Jira rows, GitHub issues or JSON, see [From Bug Jar to your tracker](TRACKERS.md).

The jar holds 200 findings. When it is full, download it to make room.

**Inside a frame,** such as an embedded video or payment form, Bug Jar describes the frame and the site it comes from, and not what is in it.

## AutoClicker

Clicks a button for you, at the pace you choose. It follows the button when the page moves or redraws it, waits when something is in the way, and stops with a reason when the button is gone.

### Place a clicker

1. Right-click the button and choose **Place Clicker-Icon**. An icon appears, and the panel opens.
2. Set the interval and press `Enter`.
3. Press **START**.

| On the icon | What it does |
| --- | --- |
| Click | Start or stop |
| Right-click | Open the panel |
| Drag with the right button | Move it. A placed icon aims at whatever you drop it on |
| `Alt` + drag with the right button | Make a copy |

With **Pick element to auto-click** you choose the target from an outline instead. Hold `Alt` to get exactly the element under the pointer. Moving that icon doesn't change what it clicks.

**To remove a clicker,** choose **REMOVE** in its panel. **Remove all clickers** in the popup clears the page. Settings can remove clickers from pages you don't have open.

### The panel

| Setting | What it does |
| --- | --- |
| **action** | **auto-click** clicks again and again. **hold button** presses and holds |
| **interval (ms)** | Time between clicks. 1000 is one second, and 30 is the shortest |
| **jitter ± (ms)** | Varies the interval by up to this much |
| **stop after (clicks)** | 0 means no limit |
| **stop after (min)** | 10 minutes until you change it. 0 means no limit |
| **sensor** | Watch another element, and click only when it reads what you choose |
| **restart on page load** | Start again when you come back to the page |

**A sensor** is for buttons that are worth pressing only sometimes. To press **Collect** when a counter passes 100, choose **watch element…**, click the counter, and set **click when it reads** to `≥` and 100.

**Holding** has its own setting, **time to press (ms)**, where 0 holds until you let go. The buttons then read **PRESS** and **RELEASE**.

**On a canvas or a video,** the clicker clicks a spot, since there is no button to follow. For a placed clicker, the button at the top of the panel switches between the spot and the element under it.

**When a click would take you to another page,** the panel says so and ticks **click once, after the page settles**. That goes for most links, and for buttons that send a form. Untick it to click again and again. If the box isn't there, the clicker repeats: watch out with links that download a file. A click-once clicker doesn't wait for something to get out of the way. If its target is covered, it stops. Clear the way and press **START** again.

### Waiting or stopped?

Hover over the icon, or open the panel, to read the status.

| Status | What to do |
| --- | --- |
| Target covered, waiting | Nothing. It continues when the way is clear |
| Target covered, not clicked | It was to click only once. Clear the way and press **START** |
| Waiting for the sensor | Nothing. It clicks when the condition is met |
| Limit reached | Press **START**. The count and the time begin again |
| Target element lost | The button has been gone for several seconds. Bring it back and press **START**, or place a new clicker |

A clicker that stopped because of a fault has a red icon.

### Come back to it

Clickers are saved with the page and are there when you return, stopped. With **restart on page load** ticked, a clicker starts by itself after three seconds. Click its icon during the countdown to hold it. If its click took you away from the page last time, it doesn't start by itself. **Auto-start** in the popup is the main switch: when it reads **Auto-start blocked**, no clicker starts by itself anywhere.

To move clickers to another computer, use **Import & export** in Settings. For safety, the first **START** on an imported clicker only shows you what it will click. The second one starts it.

### Good to know

- For fast clicking, keep the tab in view. Chrome slows down tabs you aren't looking at.
- A tab is muted while its clickers run out of view. Change this under **Saved clickers & sound** in the popup.
- In a list where the rows differ only by a number, check that the clicker still has the right row when the list changes.
- Some sites ignore clicks made by programs. A clicker has no effect there.
- When a page opens a dialog that blocks everything else, the icon and panel are behind it. `Alt+Shift+S` still stops the clickers.

## Piercer

For the button you can see but can't press, because something invisible lies on top of it.

Switch on **Piercer** in the popup and move the pointer to the button. Where there is an invisible layer in the way, a ring appears, and the element that will get your click is outlined. Click as usual.

| Key | What it does |
| --- | --- |
| `F` | Freeze the view so you can read it, and release it again |
| `C` | Copy the names of all the layers |
| `Esc` | Switch Piercer off |

Piercer follows the tab from page to page until you switch it off.

Some invisible layers have a job, such as closing a menu when you click outside it. Piercer goes through those too, so switch it off when you are done.

## Unlock

Gives you back right-click, text selection, copy and paste on sites that take them away.

Switch on **Unlock** in the popup. It holds for that site, in every tab, until you switch it off there or in Settings. `shop.example.com` and `example.com` count as two sites.

While Unlock is on, the site's own right-click menu is off. Switch Unlock off in web editors and other pages that need their own menu, copy or paste.

A few sites block copying in ways that Unlock doesn't reach.

## GrammarFixer

Tidies small slips in the English you read: `dont` becomes `don't`, `i` becomes `I`, and sentences begin with a capital.

Switch on **GrammarFixer** in the popup, one site at a time. When you switch it off, the page's own words come back. It never touches what you write, and it leaves links, code and ordinary buttons alone.

It is made for English and leaves text alone when it recognises another language. That can fail in very short texts. Comment sections that a page loads from another site are left as they are.

## Keep awake

Keeps the screen and the computer from going to sleep.

Switch on **Keep awake** in the popup. It lasts until you switch it off or close the browser. A lock screen set by your workplace still applies.

Some pages sign you out, or show you as away, when the mouse is still. For those, open **Tab nudging & tool details** and choose **also nudge this tab**. The page is told about twice a minute that the mouse has moved, while your pointer stays where it is. It works on pages that accept such a signal. Nudging switches Keep awake on, and switching Keep awake off ends all nudging.

## Copy clean link

Right-click a link and choose **Copy clean link**. You get the address without the common tracking tags, and without the detour that Google and Facebook put in front of it.

The address is edited on your computer, and nothing is visited. Anything Copy clean link doesn't recognise as tracking stays, so that the link keeps working.

## Image under the pointer

Saves a picture even when the page puts something on top of it.

Right-click the picture and choose **Image under the pointer…** A card lists up to six images at that spot, including backgrounds and covered ones. **Save image** downloads one. **Open** shows it in a new tab, and is worth trying when saving fails.

For a canvas, the button reads **Export canvas**. Drawings and video frames are listed, but can't be saved.

## Pick a colour

Choose **Pick a colour** in the popup and click anywhere on the page. The hex code is copied for you. Click the code to copy it again.

## QR code

Choose **QR code** in the popup. The address of the page is filled in, and you can replace it with any text. Then choose **Copy as image**, **Download SVG** or **Download PNG**. **PNG size** sets the size of the PNG and of the copied image.

For Wi-Fi, a phone number or an e-mail address, the text needs a certain form. The page shows it under **Phone, email and Wi-Fi examples**. For Wi-Fi it is:

```
WIFI:T:WPA;S:network;P:password;;
```

Whoever scans that code can read the password.

The code is made on your computer, holds the text itself, and never expires. Shorter text gives a code that is easier to scan.

## When something doesn't work

| You see | Try |
| --- | --- |
| A tool does nothing on a page that was already open | Reload the page |
| A switch says "Unavailable on this page" | Use it on another page. Chrome keeps its own pages and the Web Store closed to extensions |
| A clicker does nothing after **START** | Read its status in the panel. An imported clicker needs **START** twice |
| A clicker doesn't start by itself | Tick **restart on page load** in its panel, and see that the popup reads **Auto-start allowed**. If its click took you away from the page last time, start it by hand |
| A site's menu or editor behaves strangely | Switch off **Unlock** there |
| Your clickers are gone after an update | Look for two copies of Pocket Sand at `chrome://extensions`. The old copy has them. To update, replace the files in the old folder instead of loading a new one |

Still wrong? Catch it with Bug Jar and [open an issue](https://github.com/magnusribsskog/pocket-sand/issues).

## Your data

Everything runs in your browser. There is no account and no analytics, and nothing is sent to us. [PRIVACY.md](../PRIVACY.md) lists what is stored, and [SITE-ACCESS.md](SITE-ACCESS.md) shows how to limit Pocket Sand to certain sites.
