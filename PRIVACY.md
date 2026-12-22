# Privacy note for Pocket Sand — Browser utilities

Pocket Sand has no analytics, account, remote code, or Pocket Sand server. Its content scripts are injected on sites Chrome permits; Chrome's site-access setting can restrict those sites. No page content or saved clicker data is sent to us.

AutoClicker stores your chosen clickers in `chrome.storage.local`, keyed by page origin and path. A record includes position, interval and stop settings, action and sensor settings, and fingerprints of the chosen controls. A fingerprint can contain a short visible text label, an element id or test id, classes, CSS path, surrounding link path, and position. These are used to re-find the controls after the page changes. The suite also stores your arm/restart preference, sound preference, and Piercer legend preference locally. Temporary per-tab state uses `chrome.storage.session` and ends with the browser session: AutoClicker's mute state, which tabs have Piercer switched on, and whether Keep Awake is on and which tabs it nudges. The sites you unlock are kept in `chrome.storage.local` as a list of site addresses (origins, such as `https://www.example.com`), until you lock or forget them; the options page shows the list.

Piercer examines page layers under the pointer while it is enabled and keeps its short diagnostic log in page memory. It does not persist a browsing history. AutoClicker observes the page enough to find saved controls and respond to your actions; Piercer responds to the visible layer under the pointer. Neither tool sends these observations to a server.

Unlock runs from the start of every page so that it can act before the page's own scripts; until you switch it on for a site, it only remembers where your last right-click was, in page memory. Image under the pointer opens its card only from the browser’s menu. Save image makes a new request to the listed address from the page, under its ordinary browser permissions. For same-origin requests the browser may send the site’s cookies. Cross-origin requests require CORS and omit cookies. Grab refuses redirects, makes no privileged background request and takes no screenshots. Open uses normal browser navigation.

GrammarFixer reads the text of the sites you switch it on for, in the page, and changes how it is shown. The text is not stored or sent anywhere; Chrome's own language detector looks at it on your device. The sites you choose are kept in `chrome.storage.local` as a list of site addresses until you switch them off or forget them. Other sites don't load it.

Bug Jar stores findings on this device until you remove or download them. It keeps the last download until you forget it or replace it. A finding can include your note, visible page text, the element’s location and labels, browser details and the page address. By default the address omits the query and fragment. **The path itself can still identify a private document or conversation**, for example `/app/<chat-id>`. Review the address and details before sharing. Copying or downloading a report does not submit it to anyone.

Keep Awake asks Chrome to keep the display awake and, for tabs you choose, dispatches a synthetic mouse movement into the page every 30 seconds. It reads nothing from the page.

The manifest requests `contextMenus` to create clickers, `storage` for local settings and saved clickers, `scripting` for cross-frame controls, Keep Awake's nudge and loading GrammarFixer on the sites you choose, `power` to keep the display awake, `alarms` to time the nudge, and access to all URLs so the tools can run wherever you choose to use them. You can restrict this access in Chrome's extension details. The extension includes no external libraries or remotely hosted scripts.

Contact: Magnus Ribsskog, magnus.ribsskog@gmail.com.

Copy clean link processes the link you right-clicked locally and writes it to the clipboard. It does not visit the destination, store the address or read the clipboard.
