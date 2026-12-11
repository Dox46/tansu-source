# Tansu: competitor study and gap list

Research date: December 2026. Sources are official manuals or vendor pages where reachable.
Notes on certainty: voidtools.com did not answer during research, so the Everything section comes
from search-result extracts of its official pages plus well-known documented behaviour (marked *).
DocFetcher's manual URL returned 404; its section relies on the project homepage.

Baseline (what Tansu already has, from the repo): name + content + meaning search, OCR, photo
search, tags, ratings, notes, preview with passages; query operators `ext: type:/kind:
modified:/date: size: in:/path: name: content: -word`; background rescan every 5 min (no live
change journal); quick bar with apps, calculator/units/time zones, emoji, clipboard history
(pinning), web searches, Ctrl+K actions, favourites, compact mode; per-shortcut conflict warning.

---

## Part 1. File search tools

### Everything (voidtools), Windows
Source: https://www.voidtools.com/support/everything/search_functions/ , https://www.voidtools.com/en-us/support/everything/search_syntax
- Indexing*: reads the NTFS Master File Table, then follows the USN change journal, so the index is
  live within a second and survives reboots. Also folder indexing (non-NTFS, network) and ReFS.
  A small "Everything Service" runs elevated so the UI itself does not need admin.
- Content is not indexed by default: `content:` is slow and the docs say to combine it with other
  filters. 1.5 adds optional property/content indexing.
- Syntax: space = AND, `|` = OR, `!` = NOT, `< >` grouping, `"..."` phrase, `*` `?` wildcards.
  Modifiers*: `case:`, `regex:`, `path:`, `wfn:` (whole filename), `ww:` (whole word), `file:`, `folder:`.
  Functions: `size:2mb..3mb`, named sizes (tiny, small, medium...), `dm:`/`date-modified:today`,
  date constants (mtd, ytd, qtd, "5mins"), `ext:`, `dupe:` and sibling duplicate functions,
  `content:`, `child:`/`parent:`*, `len:`*, `attrib:`*. Macros such as `audio:`, `doc:`, `pic:`.
- Filters: named saved queries (Audio, Document, Picture...) chosen from a menu.
- Bookmarks*: save search text + filter + sort + index, recall by name or hotkey.
- Remote*: ETP server (FTP-like protocol for remote Everything clients) and a built-in HTTP server
  to search a machine from a browser.
- Onboarding*: installer asks whether to install the service and which volumes to index.

### Copernic Desktop Search, Windows only
Source: https://copernic.com/en/faq/ , https://copernic.com/comparison/
- Indexes 170+ file types (tier-dependent) plus Outlook/Thunderbird mail (PST, OST, MSG).
- OCR of images only in upper tiers; cloud connectors (OneDrive, Google Drive, Dropbox, SharePoint,
  Gmail, Outlook 365) are paid features.
- Settings organised by "what to index" (files, emails, cloud) and tiers gate whole categories.

### DocFetcher, Windows/macOS/Linux (Java, portable)
Source: https://docfetcher.sourceforge.io/
- Multiple named indexes the user creates per folder; optional daemon watches folders so indexes
  stay current while the app is closed.
- Query syntax: AND/OR/NOT, wildcards, phrase, fuzzy, proximity (Lucene-style). Portable builds.
- Maintenance only: FAQ says no new features planned.

### Recoll, Linux/Windows/macOS (Xapian)
Source: https://www.recoll.org/usermanual/webhelp/docs/RCL.SEARCH.LANG.html
- Query language derived from Xesam: boolean over body text or fields, field specifiers, range
  clauses, modifiers, wildcards and anchored search; same language in GUI, CLI, KIO and Web UI.
- "Show Query" link reveals the exact query run, which helps users debug syntax.
- GUI also has a separate "complex search" form that builds the same query.

### FileLocator Pro / Agent Ransack (Mythicsoft), Windows
Source: https://www.mythicsoft.com/filelocatorpro/
- Hundreds of formats incl. PDF, Office, ZIP archives; Outlook PST mail, contacts, calendar.
- Saved searches as favourites; keyword reports exported from results.
- Preview shows highlighted hits in context with source-code syntax highlighting.
- Optional user-defined indexes that can be shared over a network; otherwise live (crawl) search.
- Known for boolean and regex expressions in name and content fields (not confirmed on this page).

### HoudahSpot, macOS
Source: https://www.houdah.com/houdahSpot/
- Criteria builder: rows of attribute conditions grouped with any/all/none.
- Templates and saved searches (criteria + locations + columns); recent searches; shareable.
- Locations: several roots at once, include/exclude subfolders.
- Results as list/icons/thumbnails with hundreds of sortable metadata columns.
- Text Preview folds the document to show only text near matches.
- Requires Spotlight indexing enabled; it is a front end on the OS index.

### macOS Spotlight
Source: https://support.apple.com/guide/mac-help/mh15155/mac
- Operators AND / OR / NOT (upper case) and `-` for AND NOT.
- Attribute filters: `kind:images`, `created:`, `date:6/29/24-7/25/24`, `by:"author"`; dates follow
  regional format.
- Privacy list (System Settings, Spotlight) excludes folders/volumes from the system index.

### Windows Search
Source: https://learn.microsoft.com/windows/win32/search/-search-3x-advancedquerysyntax
- Advanced Query Syntax: property:value (`kind:`, `datemodified:`, `size:`, `author:`), ISO-8601
  dates since Windows 8, relative words (yesterday, last week), canonical syntax recommended so
  queries are language-independent.
- Classic vs Enhanced indexing mode chosen in Settings; WSearch service; Explorer falls back to
  slow crawl if the service is off.

### DEVONthink, macOS
Source: https://download.devontechnologies.com/download/devonthink/3.8.2/DEVONthink.help/Contents/Resources/pgs/appendix-operators.html
- Rich operators: NEAR/n, BEFORE/n, AFTER, case-sensitive operators, quoting disables operators.
- Fuzzy search toggle; smart groups (saved rule-based searches with date comparisons).
- Known for "See Also"/classify (related documents by content similarity), not verified this session.

### Eagle, Windows/macOS
Source: https://eagle.cool/ , https://www.hackdesign.org/toolkit/eagle/
- Visual asset library: tags with suggestions, folders, smart folders (rule-based: type, date, tags).
- Filters by colour (dominant colour), size, shape, dimensions, rating, annotations.
- Browser extension to capture images straight into the library with tags/folder.

### abhiramm7/sift (GitHub), macOS only
Source: https://github.com/abhiramm7/sift
- Not a general file search: a paper catalogue. Plain-file storage in a user-chosen synced folder,
  sidebar filters (kind, folder, author, tag), 1-5 ratings, read/saved state, PDF reader with
  highlights and in-document match navigation, optional AI auto-tagging via Claude Code or Ollama.
- Relevance to Tansu: name clash risk is low (different product), but "suggest tags at ingest" and
  "find-in-document with match counter" are ideas worth noting.

---

## Part 2. Launchers

### Raycast (macOS, Windows; iOS companion)
Source: https://manual.raycast.com/ (pages: search-bar, command-aliases-and-hotkeys, settings,
clipboard-history, snippets, quicklinks, file-search, notes, calculator, window-management,
dynamic-placeholders, import-export, extensions, ai/local-models, troubleshooting)
- Root search: apps, commands, files, contacts, calculator, quicklinks in one list. Ranking order:
  exact alias, alias prefix, fuzzy title, subtitle/keywords, then frecency. "Reset Ranking" per
  item. Root Search Sensitivity (High/Medium/Low). "Disable Command" removes an item from root.
- Favorites section above results, reorderable. Fallback commands (shown when nothing matches)
  configurable in Settings > Launcher.
- Aliases (strict match) and global hotkeys per command; hotkeys support double-tap modifiers and
  one-side modifiers; conflicts flagged and reassigned. A single Shortcuts page lists all.
- Quicklinks: named URLs/paths/deeplinks with `{argument}` placeholders, chosen "Open With" app,
  can receive selected text when triggered by hotkey. JSON import.
- Snippets: keyword expansion in any app (expand instantly or after delimiter), tags, up to 65k
  chars, import from TextExpander/aText/Espanso/PhraseExpress/Alfred.
- Dynamic placeholders: `{clipboard} {selection} {cursor} {date} {time} {uuid} {argument}
  {calculator} {browser-tab} {snippet name=..}` with modifiers `uppercase|trim|percent-encode|
  json-stringify`, chainable.
- Clipboard history: retention 1 day to unlimited; Disabled Applications (Passwords/Keychain by
  default, advice to add password managers and banking apps); pin; OCR of copied images (Fast/
  Accurate); filter by type (text, images, files, links, emails, colours); "Paste as", "prefer
  plain text"; Paste Sequentially; multi-file copies stored as one entry.
- File search: indexes home (and /Applications on Mac), respects `.gitignore/.ignore/.rayignore`,
  local-only index, sort by modified/created/name, content search, hidden-file toggle, Quick
  Look, "Exclude from Index" action, recently used files when empty. Asks for home folder access
  or specific folders, with a warning when limited.
- Calculator: units, currency incl. crypto, time zones (`time in tokyo`, `diff Paris`), date maths
  (`monday in 3 weeks`, `days until 31 Mar`), compound interest; history kept 3 months.
- Notes: toggle window by hotkey, daily note, menu-bar toggle, zoom, Esc-loses-focus option.
- Window management: halves/thirds/quarters/sixths, typed pixel move/resize, next display/Space,
  virtual desktops on Windows, custom layouts up to 8 windows.
- Extensions store filtered by OS; auto-updates; per-extension preferences and command toggles;
  script commands for user scripts.
- AI: chat, quick AI, commands, MCP, BYOK, local models via Ollama (requests go direct to the
  Ollama host, not Raycast servers); per-tool permission Ask/Auto/Always Allow.
- Settings tabs: Account, General (hotkey, appearance, window mode, region/currency/units),
  Launcher, Shortcuts, Keyboard (hyper key, Emacs/Vim navigation), Advanced (proxy, cert, import/
  export), AI, Applications, Extensions, Organizations, About.
- Import/export: one passphrase-encrypted `.rayconfig` bundling 11 categories (clipboard, snippets,
  notes, hotkeys, layouts...). Snippets/quicklinks also as plain JSON.
- macOS permissions (troubleshooting page): Accessibility for hotkeys and snippet expansion,
  Screen Recording for window management, Microphone for dictation; Calendar/Contacts prompted
  on first use. Windows: optional "Run Accessibility Helper Elevated".

### Alfred, macOS
Source: https://www.alfredapp.com/help/features/file-search/ , https://www.alfredapp.com/help/features/clipboard/ , https://www.alfredapp.com/help/getting-started/permissions/
- File keywords: `open`, `find` (reveal), `in` (content); renameable. Navigation by typing `/` or
  `~` then folder names; leading `*` wildcard; sort by name/created/modified, folders-first.
- File Buffer: collect several files with Alt+arrows, then act on all at once.
- Universal Actions hotkey acts on the current selection in any app; per-app recent documents.
- Clipboard: off by default; retention 24h to 3 months; ignore apps (password managers default);
  concealed (password-type) data ignored by default; merge by double Cmd+C; save clip as snippet.
- Workflows: visual graphs of triggers, inputs, actions, outputs (Powerpack).
- Permissions page maps each permission to features: Full Disk Access (file search/actions),
  Accessibility (snippets, simulated keys, clipboard), Automation (AppleScript/Terminal),
  Contacts, optional Input Monitoring.

### Flow Launcher, Windows
Source: https://github.com/Flow-Launcher/Flow.Launcher
- Apps, files and file contents via Everything or Windows Index back ends; env-variable paths.
- Plugin store, also manageable from the bar with `pm install/uninstall/update`.
- Action keywords route a query to one plugin; Ctrl+Tab autocomplete; shell with Ctrl+Shift+Enter
  as admin; browser bookmarks; system and Control Panel commands; portable mode.

### PowerToys Command Palette (and legacy PowerToys Run), Windows
Source: https://learn.microsoft.com/en-us/windows/powertoys/command-palette/overview
- Prefixes: `>` shell, `??` web, `=` calculator, `$` Windows Settings, `file ` file search.
- WinGet search/install, window switcher, clipboard history, Windows services, Terminal profiles,
  registry, Remote Desktop, system metrics, system commands.
- Home with pinned + recent; compact search box with a "quick access shelf"; Alt+1..9 run nth
  result; Ctrl+Shift+Enter run as admin; "Copy command link" to start a command from scripts.
- Bookmarks with `{query}` placeholders filled inline; Dock of pinned commands per display.
- Extension Gallery in settings (install/update/uninstall).

### Listary, Windows
Source: https://help.listary.com/
- Quick Switch: jump an Open/Save dialog to the folder open in Explorer (main differentiator).
- Custom filters, index online drives and shared folders, user actions/commands that call other
  apps via command line, web search keywords.

### Ueli, Windows/macOS/Linux
Source: https://github.com/oliverschwendener/ueli
- Archived Dec 2026 (last 9.29.2). 23 toggleable extensions (apps, calculator, files, web search,
  terminal launcher, VS Code, password generator). Ctrl/Cmd+K actions, favourites first.
- Note: leaves a cross-platform open-source gap that Tansu can occupy, especially on Linux.

---

## Part 3. Patterns worth noting

- Every serious file tool offers saved searches (Everything bookmarks, HoudahSpot templates,
  FileLocator favourites, DEVONthink smart groups, Eagle smart folders).
- Live change tracking is the expectation on Windows (Everything via USN journal).
- Launchers separate "how to reach a command" (alias, hotkey, favourite, fallback) from the
  command itself, and list all of it on one shortcuts page.
- Permissions are requested on first use of the feature that needs them, with a page mapping
  permission to feature (Alfred, Raycast).
- Clipboard privacy defaults: ignore password managers, ignore concealed data, finite retention.
- Settings export is one file, encrypted when it contains clipboard or notes.

---

## Part 4. GAP LIST for Tansu

Legend: effort S/M/L. Area: E engine, W main window, Q quick bar, S settings, O onboarding.
[P] privacy care. [OS] needs an OS permission (macOS Accessibility, Full Disk Access, Screen
Recording, Input Monitoring; Windows elevation).

### Must
1. Live change tracking (USN journal on NTFS, FSEvents, inotify/fanotify) instead of a 5-min
   rescan; power users expect new files findable within seconds. L, E. [OS] Windows USN read
   needs an elevated helper or service; macOS FSEvents may need Full Disk Access for some folders.
2. Saved searches / smart folders: name a query (operators + folders + sort) and reopen it from
   sidebar or quick bar; universal in the category. M, W + Q.
3. OR, grouping and phrase on names: `a | b`, `( )`, `"exact name"`; Tansu only ANDs and excludes,
   so many Everything habits fail. M, E.
4. Filters for Tansu's own metadata in the query: `tag:`, `rating:>=4`, `has:note`, `is:photo`,
   `ocr:`; data already exists but cannot be combined with text. S, E.
5. Created/accessed dates and ranges: `created:`, `modified:2026-01..2026-03`, `today`, `ytd`;
   ISO and relative forms, independent of UI language. S, E.
6. Folder-scoped exclusions and ignore files beyond `.gitignore` (`.ignore`, an app-specific
   ignore file) plus an "Exclude from index" action on any result. S, E + W. [P]
7. Per-permission onboarding on macOS: ask only when a feature needs it, show which feature
   needs which permission, and degrade gracefully (limited folders warning). M, O. [OS]
8. Clipboard privacy controls: ignore list of apps (password managers by default), skip concealed
   or "transient" clipboard formats, retention presets, clear-on-lock option. M, Q + S. [P]
9. Global hotkey and alias per quick-bar item (app, web search, action, saved search), with a
   single page listing all shortcuts and conflicts. M, Q + S.
10. Settings export/import in one file, encrypted when it includes clipboard, notes or keys. M, S. [P]

### Should
11. Regex and whole-word modifiers (`regex:`, `case:`, `ww:`) for names and content. M, E.
12. Duplicate finder: same name, same size, same hash; for photos, near-duplicates via existing
    image embeddings. M, E + W.
13. "Show query" / query explainer: display how Tansu parsed the input (which words went to name,
    text, meaning) to debug surprises. S, W.
14. Find-in-preview navigation: next/previous match, match counter, fold to matching passages. S, W.
15. File buffer / multi-select actions: collect results across queries, then copy, move, zip,
    tag or rate all at once. M, W + Q.
16. Quicklinks with `{argument}` placeholders and "open with" app; reuse for custom web searches
    and folders. S, Q.
17. Text snippets with keyword expansion in any app and dynamic placeholders (date, clipboard,
    cursor). L, Q + S. [OS] macOS Accessibility (and sometimes Input Monitoring); Windows
    low-level keyboard hook. [P] the expander sees typed text.
18. Clipboard extras: OCR of copied images (reuse OCR engine), filter by type, paste as plain text,
    paste sequentially, merge clips. M, Q. [P]
19. Fallback actions when nothing matches (search web, search content, ask AI). S, Q.
20. Frecency ranking with "reset ranking" per item, plus Alt+1..9 to run the nth result. S, Q.
21. Calculator: date maths (`days until`, `monday in 3 weeks`), currency with refreshable rates,
    calculation history. M, Q. [P] rate fetch is a network call; make it opt-in.
22. Open/Save dialog integration: jump a file dialog to a result or the current Explorer folder.
    M, Q. Windows first; macOS needs Accessibility. [OS]
23. Recent files view (empty query) and sort toggle by modified/created/name, remembered. S, W + Q.
24. Email archive search (PST/OST/MBOX/EML) as an optional indexer. L, E. [P]
25. Archive content search (zip/7z listing and text inside). M, E.

### Could
26. Window management (snap, thirds, move to display, layouts). L, Q. [OS] macOS Accessibility;
    Raycast also lists Screen Recording.
27. Remote search of another Tansu machine over LAN (HTTP/ETP-like), read-only, authenticated.
    L, E. [P] exposes file names; off by default.
28. Proximity and fuzzy operators for content (`NEAR/5`, `~`). M, E.
29. Colour search for photos (dominant colour filter) and dimension/orientation filters. M, E + W.
30. Related documents ("more like this") using existing semantic vectors. S, E + W.
31. Tag suggestions at ingest from the local model (optional, on-device). M, E. [P]
32. Floating notes window with hotkey and daily note, sharing Tansu's notes store. M, Q.
33. Script commands: user scripts appear as quick-bar items with arguments. M, Q. [P] runs code.
34. Extension/plugin API and gallery. L, Q + S. Security review needed before third-party code.
35. Command links / deeplinks (`tansu://search?...`) so scripts and other launchers can open a
    query or command. S, Q + W.
36. System commands and Windows Settings pages (`$ display`, lock, empty bin). S, Q.
37. Portable mode (settings and index beside the executable). M, S.
38. Vim/Emacs navigation bindings and hyper-key option. S, Q + S.
39. Browser bookmarks and history search. M, Q. [P] reads browser profile data; opt-in.
40. Keyword reports / export of result lists (CSV) for audits. S, W.
