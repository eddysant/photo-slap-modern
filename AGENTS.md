# photo-slap — Architecture Notes

Retro-styled Electron photo/video slideshow app by Eddy Sant, built with AI assistance. Modernized July 2026; dependencies kept current since (Electron 45, React 19, Vite 8, TypeScript 6, ESLint 10 flat config — see **Dependencies**).

## Process model

Standard three-part Electron app built with `vite-plugin-electron`:

| Part | Source | Output | Notes |
|---|---|---|---|
| Main | `electron/main.ts` | `dist-electron/main.js` | ESM (`"type": "module"`), window + menu + protocol + all IPC handlers |
| Preload | `electron/preload.ts` | `dist-electron/preload.mjs` | `contextBridge` exposes `window.api` only |
| Renderer | `src/` | `dist/` | React 19, no direct Node access (`contextIsolation: true`, `nodeIntegration: false`) |

`npm run dev` runs Vite; the electron plugin builds main/preload in watch mode and launches Electron pointed at the dev server. `npm run build` = `tsc && vite build && electron-builder`.

**Vite 8 uses Rolldown**: bundler options for the main process live under `build.rolldownOptions` (NOT `rollupOptions` — those are silently ignored). `sharp` (native) and `heic-decode` (WASM) are externalized there and shipped via explicit `files` globs + `asarUnpack` in `electron-builder.json5`.

## Project layout

```
electron/                 Main & preload (bundled to dist-electron/)
  main.ts                 Window, menu, CSP, media:// protocol, IPC handlers
  preload.ts              contextBridge -> window.api
  pathAccess.ts           The allowlist every path-touching handler checks
  fileScanner.ts          Recursive scanner; owns the supported-format list
  dirWatcher.ts           Watches open folders; debounced re-scan and diff
  libraryMeta.ts          .photo-slap.json sidecar load/merge/save
  libraryHealth.ts        Diagnostics, repair, quarantine manifest
  exifRead.ts             How much of a file is worth reading for EXIF
  isoBmff.ts              One box-header reader, shared by the two below
  heifStructure.ts        HEIC dimensions + integrity without a decode
  videoStructure.ts       mp4/mov integrity without a decode
  matroskaStructure.ts    webm/mkv integrity without a decode
  appLog.ts               The app's own log file: JSON lines, rotated, nothing personal
  trashDiagnosis.ts       Why the Trash refused a file: drive, mount, Trash folder, ownership
  trashCheck.ts           Whether the Trash will take a file, asked before deleting; unlocking
  dedupe.ts               Exact duplicates (size grouping + SHA-256, one entry per inode)
  spaceReport.ts          Where a library's space goes: by kind, folder, type, largest
  remoteServer.ts         LAN remote: transport, browse/queue, reactions, uploads
  remoteGuard.ts          Session token, auth throttle, upload budget
  guestUpload.ts          Filename sanitizing and collision-free naming
  imageDeriver.ts         HEIC transcodes + downscales, the disk cache, variant reuse
  imageCache.ts           Atomic writes into the derived-image cache
  stampedCache.ts         A value remembered against a file's size:mtime, and its JSON file
  dateTaken.ts            Date taken from EXIF, remembered across launches
  perceptualHashCache.ts  Hashes a duplicate scan already computed
  concurrencyLimit.ts     Caps simultaneous image derivations
  lazyDeps.ts             Deferred, serialised heic-decode (see Memory)
  deepVerifyCache.ts      What the deep scan already decoded, so it can resume
src/                      React renderer
  App.tsx                 Slideshow state, viewer, video controls
  components/             SettingsMenu, GridView, DedupeModal, LibraryHealthModal,
                          QuarantineManager, SpaceReportModal, IntroScreen, ShortcutsOverlay,
                          FrameOverlay, TagEditor, ZoomPan, Toast
  hooks/                  usePlayableList, useSlidePosition, useSlideNavigation,
                          useSlideshowPlayback, useVideoElement, useLibraryMeta,
                          useShuffleCycle, usePendingDeletes, useImagePreloader,
                          useSlideSource, useSlideDecorations, useAmbientColor,
                          useRemote, useToast, usePersistedState
  workers/phashWorker.ts  Perceptual hashing off the main thread
  playlist.ts             Filters, sort, and the position maths
  quickMove.ts            What a quick-move reports, in one sentence
  trashBlock.ts           What a delete says when some of it cannot go to the Trash
  shuffleHistory.ts       No-repeat shuffle cycles
  similarity.ts           Transitive perceptual-hash grouping (union-find)
  hashReuse.ts            Which files a duplicate scan still has to hash
  dedupeHistory.ts        Pairs the duplicate review has already been told about
  dedupeBest.ts           What the duplicate grid pre-picks
  bulkReview.ts           Similar groups a page at a time: rows, decisions, the re-check
  heldAction.ts           One destructive action held for an undo window
  scanEta.ts              How long a similar scan has left, in words
  gridNav.ts              Arrow keys in the grid, and the thumbnail sizes
  exactClear.ts           Which copy of an exact duplicate stays, re-checked before trashing
  transitions.ts          Transition variants, the star wipe, random selection
  gridFilters.ts          Composable grid filters
  settingsPresets.ts      Photo Frame / Party / Culling / TV presets
  shortcuts.ts            The shortcut list, shared with the help overlay
  utils.ts                media:// URLs and display-size bucketing
tests/                    Vitest unit tests
scripts/e2e.mjs           End-to-end test (CDP-driven)
scripts/smoke-packaged.mjs  Smoke test for the shipped configuration
scripts/memory.mjs        Resident-set measurement against the packaged app
```

## The media:// protocol

Local media is served through a privileged custom scheme (`protocol.handle('media', ...)` in `electron/main.ts`) instead of `file://` — `webSecurity` stays enabled.

- URL shape: `media://local/<encoded absolute path>`, built by `src/utils.ts:getFileUrl`. The `local` host is a required placeholder: standard-scheme URLs swallow (and lowercase) the first path segment as a host if you omit it.
- **Allowlist**: only files under directories the user opened (folder picker, CLI arg, drag-drop) are served; anything else gets 403. Lives in `electron/pathAccess.ts` (`allowRoot` / `isAllowedPath` / `assertAllowedPath`), which is also the guard for **every** file-touching IPC handler — not just the protocol. Paths are `resolve()`d before comparison so `../` cannot escape, matching is case-insensitive on macOS/Windows, and a sibling directory sharing a root's name prefix does not match. Comparison is against where a path **really** goes: roots and requests both go through `realPathOf` (`fs.realpathSync`, falling back to the nearest existing ancestor plus the remainder, since `file:move` names a destination before creating it), so a symlink *inside* an opened folder cannot point out of it — and a root that is itself a symlink still works, because both sides are stored in the same form. It costs ~20µs a path, which only shows up on a whole-library `filterAllowedPaths` batch, and it loses nothing: `scanDirectory` never offers a file reached through a symlink (a `Dirent` for one is neither `isFile()` nor `isDirectory()`), which `tests/fileScanner.test.ts` pins so the two cannot drift apart.
- Scheme privileges include `supportFetchAPI` + `corsEnabled`, and every response carries `Access-Control-Allow-Origin: *` — without both, `fetch()` from the renderer/worker fails with "Failed to fetch" even though `<img>`/`<video>` tags work.
- **HEIC/HEIF**: Chromium can't decode them, and prebuilt sharp binaries can't either (HEVC is patent-encumbered — sharp only ships AVIF). So `heic-decode` (WASM libheif/libde265) decodes to raw RGBA and sharp encodes JPEG.
- **Display-sized variants** (`?w=<maxDim>`): the renderer never paints full-resolution originals — a 48MP photo is a ~200MB GPU texture, and several alive at once during a transition caused texture thrash (visible artifacts mid-star-wipe). The slideshow and the grid size their request to the window and to the cell (see **Memory**), the blurred smart background asks for `?w=1600`, and a source already within the requested size is served without being touched (`getDisplayUrl` in `src/utils.ts`). sharp downscales (and bakes EXIF rotation); GIFs are excluded (animation), PNGs stay PNG (alpha). All derived images (transcodes + downscales) are **cached on disk** (`userData/image-cache`, keyed by path+mtime+size+dim, LRU-capped at 500MB). The LRU sweep runs at startup *and* every 50MB written — a photo-frame install runs for weeks, so a startup-only sweep let the cache grow unbounded for the whole session. Derived responses are sent `Cache-Control: no-cache`: the URL is only path + `?w=`, so a time-based cache kept serving a stale render after a file was edited in place; the disk cache (which does key on mtime) makes the re-derive cheap. The preloader calls `img.decode()` so incoming slides are pixel-ready before the wipe starts.
- **A HEIC is decoded once, not once per size** (`electron/imageDeriver.ts`, which now holds everything that was `deriveImage` in `main.ts` — the pipeline, the disk cache and the LRU sweep — so that it can be tested). Every variant of a HEIC used to be made by decoding the original again, and one iPhone photo is asked for at several sizes: the slide, the 64px variant the ambient colour is averaged from, the grid thumbnail, the 256px one a duplicate scan hashes, the 512px one the phone remote shows — each a separate ~300ms WASM decode, serialised behind everyone else's. Measured on the real app over 10 camera-size HEICs, slide then ambient then 512 then 256 for each: **11.4s before, 2.5s after**; the same three asked for at once, 8.3s to 4.0s. Two runs each, within 1%. Six things it rests on:
  - **A variant is cut from a larger one when a larger one exists**, and only ever downwards. A thumbnail made *before* the slide still costs the slide its own decode later; closing that would mean encoding a full-size copy of every HEIC a grid scrolls past, and it is left alone on purpose. The test says so in as many words.
  - **Requests for one file that overlap share one decode**, whichever arrives first. The slide and its ambient colour are asked for within a frame of each other.
  - **A smaller request waits for a larger derive that is past its decode and still encoding**, and does that waiting *before* taking a derive slot. Waiting inside a slot for a job that is itself queued for one is how three thumbnails could have held all three slots forever.
  - **A variant finished but not yet on disk is still findable** (`pendingWrites`). The write is not awaited, which left a window where it was in neither place — and a slide's ambient colour is requested in exactly that window.
  - **The dimension is in the cache filename** (`<sha1 of path:mtime:size>-<dim>.jpg`), because a hash of everything at once cannot be asked "what else do you have for this file". The index of which variants exist is built once from the directory listing at startup and is **a hint, never the authority**: an entry whose file was evicted fails its read and falls through to the decode. Entries written under the old naming are never matched again and simply age out through the LRU; there is no migration.
  - **The sweep survives an entry vanishing mid-pass.** It stat'd every name inside one `Promise.all`, so a temp file renamed into place between the listing and the stat rejected the lot and the sweep was abandoned — a hazard the atomic write below had just made routine.
- HEIC only: a JPEG original is already cheap to downscale (libjpeg shrinks on load), so reuse there should be measured before it is built.
- **A cache entry is published with a rename, not written in place** (`electron/imageCache.ts`). The write was `fs.writeFile` straight to the final path, fire-and-forget, while the read side is a bare `readFile` that treats any successful read as a hit — so a request for the same path+`?w=` arriving mid-write was served a **truncated JPEG**, with a 200 and nothing logged anywhere. The renderer's `<img onError>` then skipped a perfectly healthy photo out of the slideshow for the rest of the session, which is the kind of failure that looks like a corrupt file and is not one. The in-flight coalescing does not cover it: the write is never awaited, so the job settles and the key is deleted while the bytes are still going down. Three things worth knowing:
  - **The hazard is not theoretical, and the test says so.** A 2MB entry written this way was read half-written **192 times in 200 attempts**. `tests/imageCache.test.ts` asserts that a plain `writeFile` really can be caught mid-flight before asserting that the fix cannot be — otherwise the second test would pass on any platform where nothing ever raced, including one where the fix had been removed.
  - **The temp name is unique per writer.** Two callers may derive the same key at once — the coalescing window is exactly what this bug lives in — and a shared temp name makes one of them rename a file the other already moved.
  - **An orphan left by a crash needs no special handling.** The LRU sweep reads every name in the directory, so a temp file is already eligible for eviction by mtime like any other entry.
- Found while pointing `test:folder` at a library of real camera files, by reading the write and the read against each other rather than from a failure — the failures in that run turned out to be the script's own. It is reachable only with a cold cache and several requests for the same variant in flight, which is why nothing had seen it: a warm cache hides it completely, and the fixture libraries are too small to produce the overlap.
- **Byte ranges**: `Range` requests get real 206 responses (`fs.createReadStream` + `Readable.toWeb`), and full responses advertise `Accept-Ranges: bytes`, so `<video>` seeking doesn't re-download the file.

## Renderer sandboxing

`contextIsolation: true` / `nodeIntegration: false` are only half of it — the preload exposes `window.api` to *whatever document* ends up in that renderer, so the window is pinned to the app's own page:

- **CSP** is set as a response header from `applyContentSecurityPolicy()` in `electron/main.ts`, not a `<meta>` tag, so the packaged app gets `default-src 'none'` + `script-src 'self'` while the Vite dev server still gets the inline preamble and websocket HMR needs. `style-src` must keep `'unsafe-inline'` (React `style={{…}}` attributes are inline styles).
- **Navigation guards**: `will-navigate` and `setWindowOpenHandler` send anything that isn't the app's own page to the real browser via `shell.openExternal` instead of loading it in a privileged renderer. `setPermissionRequestHandler` denies camera/mic/geolocation outright.
- **Fonts are self-hosted** — Silkscreen (the retro UI face, `@font-face` in `index.html`) *and* Inter (the `body` font, in `src/index.css`). Google Fonts was a launch-time network dependency on an app meant to run offline as a photo frame, and it would have forced two external origins into the CSP. **Both** matter: 1.6.0 self-hosted only Silkscreen and left Inter as a Google `@import`, which the CSP then blocked, so every non-Silkscreen surface silently fell back to `system-ui`. Nothing caught it until `test:smoke` existed. Any new external resource needs either bundling or an explicit CSP entry.

## Look and feel

**Two type roles, six sizes** (tokens in `src/index.css`). Silkscreen (`--font-display`) is for short labels: window titles, buttons, section headings, badges, counters, keys. Inter (`--font-body`) is for anything read as a sentence, a file name or a path. Sizes are `--text-xs` (10px) to `--text-2xl` (24px); nothing goes below 10px. The slideshow's own filename bar, counter and toasts stay in the pixel face as the retro frame around the photo.

- **Why it exists:** the app had thirty font sizes from 0.48rem to 6rem and the pixel face declared forty-one times, so the same kind of thing came out differently in every window — the Library Health panel set file paths in 8px pixel capitals, and the duplicate grid turned `photo-1-small.jpg` into `PHOTO-1-SMALL.JPG`, a file that does not exist. Found from a screenshot tour of every surface, not from reading CSS.
- **The role rules live last in `App.css`** ("Type roles and title-screen effects"), so they win over what each surface set for itself. A badge inside a prose row is still a label and is put back explicitly.
- **`tests/typeScale.test.ts` reads the stylesheets**: every `font-size` is a scale token or one of a named handful that are not type (the logo, the frame clock, emoji/icon glyphs), every `font-family` is a role. The e2e measures the smallest visible text in the options panel and in Library Health, since a token can be overridden by something the guard does not see.

**The title screen's effects, reused** — the red/blue split (`--split-red`, `--split-blue`), the float, the scanlines:

- Every window title shares one style and **glitches in once** when its window opens (`title-glitch-in`, stepped rather than eased — a glitch jumps). The e2e samples it doing so and settling into the split.
- Header bars carry the start screen's scanlines; the done screen's headline floats like the logo; primary buttons flicker the split on hover; toasts switch on like the CRT (a line that opens out, in `Toast.tsx`).
- **Looping and hover effects are gated on `prefers-reduced-motion: no-preference`**, and the start screen's own float and sweep stop under `reduce`. framer-motion's app-wide reduced-motion switch is deliberately not used: it would also stop the slideshow transitions.
- **Controls size** (`controlsSize`: small / medium / large, persisted; Options › Controls size). `zoom` on `.control-bar` (0.75 / 1 / 1.4) rather than a transform, so the bar's layout box scales too and stays centred, including the left-side layout. Presets deliberately leave it alone — it is about legibility, like `metadataStorage` is about consent. The e2e changes it through the real select and measures the bar.
- **The pointer hides with the controls** (`.viewer-container.pointer-hidden`, every descendant included, since ZoomPan sets its own grab cursor) and returns on the next movement. Only the viewer: a modal over it keeps its pointer. The e2e moves a real mouse over CDP and then waits.
- **Keyboard focus is visible.** Several controls set `outline: none`, so tabbing through a window showed nothing. `:is(button, select, input, …):focus-visible` draws the blue split colour — keyboard only, never on a click — written with `:is()` so it outranks the class rules that removed the outline. The e2e presses real Tab keys over CDP (`Input.dispatchKeyEvent`) and reads the outline off the focused element.

## Launch options

- `photo-slap <directory>` (packaged) or `PHOTO_SLAP_DIR=<dir> npm run dev` — auto-opens that folder (renderer pulls it via `app:getAutoOpen` on mount; pull, not push, to avoid load-order races).
- `PHOTO_SLAP_DEBUG_PORT=<port>` — exposes the Chrome DevTools Protocol; used by `npm run test:e2e`.
- The app is **single-instance** (`requestSingleInstanceLock`); a second launch focuses the running window and, if given a directory argument, pushes its scan to the renderer over `app:openScan`. This also means dev and packaged builds can't run simultaneously.
- Folders can also arrive by **drag-and-drop** (renderer resolves paths via `webUtils.getPathForFile` in the preload — `File.path` no longer exists) or the intro screen's **Resume** button (`lastDirs` in electron-store). All ingestion paths funnel through `ingestScanResult` in App.
- **The folders on show are watched** (`electron/dirWatcher.ts`), so media copied or synced in while the app runs joins the slideshow instead of waiting for the next launch — a photo frame on a login item runs for weeks. Design notes:
  - **`fs.watch` events are a hint, never the answer.** A change under a root schedules a debounced (1.5s) re-run of `scanDirectory` and a diff against what the watcher last knew. Events are coalesced, duplicated and sometimes nameless depending on the platform, and `fileScanner` is already the single authority on what counts as playable — interpreting events directly would fork that decision.
  - **Dot-prefixed event paths are dropped before the debounce.** They can never change a diff (`scanDirectory` skips them), and the app writes `.photo-slap.json` on an 800ms debounce as tags are edited — without the filter, every heart press would re-scan the whole library.
  - **New files are size-settled before being announced** (two stat samples 700ms apart, non-empty and unchanged). A file being copied in exists from its first byte, so admitting it on sight hands the slideshow a truncated image. Anything still growing is left out and the root is re-queued.
  - **A copy that stalls across both samples is caught on a later pass instead.** stat cannot tell a paused copy from a finished small file, so such a file *is* admitted, truncated — and being `known` from then on, the diff alone would never notice it finish. `RecentAdmissions` keeps `path -> size` for the last 64 admissions and `findGrownFiles` re-checks them each pass: a file bigger than the one admitted is the same file arriving a second time, so it re-settles and is announced again. The window is what keeps this a handful of stats per pass rather than one per library file, and the files a root is **seeded** with are deliberately not recorded — opening a 5,000-file folder must not fill it. If the renderer still holds the truncated file (the `<img onError>` skip did not fire because the slide never came round), the re-announce is a no-op there and the repaint is handled by the derived-image cache keying on mtime.
  - **A pass whose scan could not read everything reports no removals.** `scanDirectory` collects per-directory errors and still returns the partial scan, so an external drive or network share that blinks would otherwise look like the whole library vanishing — and then, when it came back, like the whole library arriving as new media (front of the shuffle order, viewer at slide 1). Additions are still reported: those are files actually seen.
  - **`watch()` seeds from a scan before watching**, or the first pass would announce the whole library as new. It is serialized, and `watchedRoots()` reflects what is live.
  - **`acknowledge(path)` records a file the app itself placed** without announcing it. A quick-move target (`Keep/`, `Later/`) often lives inside the library, and without this the photo the user just filed away rejoined the show a second later. Guest uploads acknowledge too, since `remote:uploaded` already announces them.
  - The renderer registers roots over `dir:watch` whenever `currentDirs` changes (`[]` stops the watcher) and applies the diff in `applyWatchChange`. Removals take files out of the **view only** and deliberately do **not** prune sidecar metadata — same reasoning as the image-error skip, a file can vanish from a scan without being gone for good. Recursive watching that the platform refuses is caught and logged; the app then behaves exactly as it did before.

## Menus & displays

- `buildApplicationMenu()` in `electron/main.ts` owns the whole menu and is re-run on `screen` `display-added`/`display-removed` so **Window → Send to Display** stays current. `sendToDisplay` moves the window to a display's bounds and fullscreens it (leaving fullscreen first if needed — the macOS transition is animated, hence the `leave-full-screen` wait).
- The **Actions** menu lists every renderer keyboard shortcut using `registerAccelerator: false` (macOS): the key is *displayed* but not registered, so the renderer's keydown handler remains the single owner (registering `Space`/letter accelerators would swallow them from inputs). Menu clicks dispatch over the `menu:action` channel.
- **Edit → Undo Delete (⌘Z)** uses the same trick: shown, not registered, so ⌘Z in the tag editor or the grid filter is still the text field's own undo. The keydown handler checks `isUndoChord` (`src/shortcuts.ts`) after the form-control rule and before the rule that ignores every other chord. The Edit menu also carries cut/copy/paste/select-all roles, since on macOS those keys reach a text field only through the menu.
- **Menu items must mean the same thing as the keys they display.** The culling items used to dispatch `next` and `delete`, so the item labelled "Culling: Reject to Trash" *trashed the file* while the `X` key it claimed to mirror only recorded a sidecar decision. They now dispatch `culling-keep` / `culling-reject`, and `tests/menuActions.test.ts` asserts every menu item has a renderer handler and that only one item (`Move File to Trash`) is destructive.
- True AirPlay initiation is impossible from Electron; the supported flow is macOS Screen Mirroring (extended display) + Send to Display, documented in the README.

## IPC channels (all defined in `electron/main.ts`, typed in `src/vite-env.d.ts`)

Every handler that touches a path runs it through `assertAllowedPath` / `assertAllowedPaths` / `filterAllowedPaths` first (`filter*` for batch stat lookups, where a stale path is expected and shouldn't fail the whole request). `file:move` allowlists its destination via `allowRoot`, since quick-move targets are chosen in Settings rather than opened as library roots.

| Channel | Direction | Purpose |
|---|---|---|
| `dialog:openDirectory` | invoke | Folder picker (multi-select) → recursive scan → `{ paths, files, errors }` |
| `app:getAutoOpen` | invoke | Scan the CLI/env-provided directory, if any |
| `dir:scan` | invoke | Scan an arbitrary directory (drag-and-drop, Resume) and allowlist it |
| `files:getDates` | invoke | Date-taken per path: EXIF `DateTimeOriginal` from the head of the file, mtime fallback (16-way concurrent), remembered in `userData/date-taken.json` against each file's size:mtime |
| `app:openScan` | main → renderer | Scan result pushed from a second app launch |
| `dir:watch` | invoke | Watch exactly these roots for media appearing/vanishing (`[]` stops) |
| `app:filesChanged` | main → renderer | `{ added, removed }` from a watched root |
| `file:checkTrash` | invoke | Per path, what would make the Trash refuse it (`locked`, `locked-system`, `folder-read-only`) or `null`; the first few refusals are logged with the full diagnosis |
| `file:unlock` | invoke | Clear Finder's Locked flag (`chflags nouchg`) — the "Unlock and Trash" action; the system flag is left alone |
| `file:delete` | invoke | Move file to Trash (`shell.trashItem`); returns `{ ok, reason? }` so the refusal can be explained, and names a lock as a lock |
| `file:move` | invoke | Quick-move to a target folder (rename, EXDEV copy+unlink fallback; refuses to overwrite) |
| `power:setBlocked` | invoke | `powerSaveBlocker` on/off — renderer keeps the display awake while playing |
| `file:showInFolder` | invoke | Reveal in Finder/Explorer |
| `file:getExif` | invoke | Read EXIF via `exifreader` → flattened `ExifData` or `null` |
| `store:get` / `store:set` | invoke | Settings persistence (`electron-store`) |
| `dialog:pickDirectory` | invoke | Folder picker without scanning (dedupe-from-start-screen); allowlists the dir |
| `dedupe:scan:exact` | invoke | Exact dupes across a *list* of roots: fast-glob → group by size → SHA-256, 8-way concurrent (videos optional) |
| `dedupe:scan:files` | invoke | Lists image or video paths across roots (perceptual hashing happens renderer-side) |
| `dedupe:hashes:get` | invoke | Which of these paths already have a perceptual hash that is still good, plus every file's current stamp |
| `dedupe:hashes:put` | invoke | Store `{ path, stamp, hash }` entries from a scan; malformed or non-allowlisted entries are dropped |
| `files:getInfo` | invoke | Size/mtime per path, for the dedupe review's tiles and its space-freed count |
| `files:getDimensions` | invoke | Original width/height per image, from headers only (sharp metadata; the HEIF box reader for HEIC) — the duplicate review's best pick |
| `library:health` | invoke | Scan roots for corrupt/tiny/unsupported/undated media and orphaned sidecar entries; `{ deep }` decodes every photo instead of reading headers, reusing what an earlier deep scan already decoded |
| `library:health:cancel` | invoke | Stop the running scan; generation-matched so it cannot cancel the next one |
| `library:health:progress` | main → renderer | `{ done, total }` from the running scan, throttled to 150ms |
| `library:health:repair` | invoke | Remove orphan sidecar metadata or quarantine selected corrupt files under `.photo-slap-quarantine` |
| `library:space` | invoke | Add up every file under the roots: by kind, top-level folder and extension, the largest files, and the volume's free space |
| `library:health:export` | invoke | Save a health report as quoted CSV via the native Save dialog |
| `quarantine:list` | invoke | List manifest-backed and legacy files under each root's hidden quarantine tree |
| `quarantine:restore` | invoke | Restore known quarantine entries without overwriting destination collisions |
| `quarantine:delete` | invoke | Permanently delete selected, validated quarantine entries |
| `quarantine:export` | invoke | Save the current quarantine manifest as CSV |
| `menu:open-directory`, `menu:show-in-finder`, `menu:open-settings` | main → renderer | App menu items (Cmd+O / Cmd+Shift+O / Cmd+,) forward to renderer handlers |
| `menu:action` | main → renderer | Actions-menu items AND phone-remote actions (next/prev/toggle-play/grid/frame/favorite/tags/seek/reveal/delete) dispatch to the same handlers as the keyboard shortcuts |
| `remote:setEnabled` | invoke | Start/stop the LAN remote server; returns the tokenized URL |
| `remote:status` | renderer → main | Playback status pushed for the remote page's polling |
| `remote:library` | renderer → main | The playable list, mirrored so the remote can offer a browse grid |
| `remote:queue` | main → renderer | A guest picked a slide by index; it jumps the queue |

## Renderer structure

- `App.tsx` — slideshow state (file list, index, playback), viewer, video controls. Scan results from any source (dialog, drag-drop, resume, CLI, second instance) go through `ingestScanResult`, which only sets `allFiles`; a single reactive effect derives the playable `files` list from `allFiles` + mediaFilter + sortOrder + shuffle, so persisted settings hydrating after launch re-sort automatically.
- **Date sort**: lazily fetches `files:getDates` the first time a date sort is active (toast: "Reading photo dates…"), cached in `usePlayableList` until another folder is opened. Name sort runs first so it's the tiebreaker. The fetch is **incremental** — files that join the list later (a guest upload, the folder watcher) would otherwise stay undated and sort to one end. `datesRequestedRef` keys off what was *asked for*, not what came back: keying off the result would re-request every file the EXIF reader can't date, on every re-derive. **The answers also outlive the session** (`electron/dateTaken.ts`, persisted as `userData/date-taken.json`): the renderer's cache lasted until another folder was opened, so every launch under a date sort read the head of every file again. Main keeps each date against the file's `size:mtime`. Measured on the real app over 2,000 dated JPEGs on a local SSD, three launches: **316ms with nothing remembered, 120ms on the next launch, 324ms on a control launch with the cache deleted** — so the saving is the reads, and what is left is 2,000 stats and the IPC round trip. That is a modest 200ms here; the case it is for is the one not measured, a photo frame starting from a network share, where the reads are the slow part and the stats are not. "No date in here" is an answer and is remembered — otherwise the files with nothing to find would be the only ones still read at every launch — while "could not read it" is not, or a share that blinked would pin its photos to their mtime until next edited. **Shuffle skips the lookup entirely** (`needsDateLookup` in `playlist.ts`): the shuffle order depends on nothing but the paths and the seed, so it replaces the date sort outright — and paying for it means reading the first 256 KB of every file in the library, over a gigabyte of I/O on a few thousand photos, behind a "Reading photo dates…" toast, for an order nobody will ever see.
- `hooks/usePersistedState.ts` — `useState` that hydrates from electron-store on mount and persists on set; all settings use it.
- `hooks/useLibraryMeta.ts` — favorites/tags/ratings/culling, sidecar load + debounced save. Every mutation goes through it, so a save can't be forgotten. Mutations compute the next value from a `stateRef` mirror and then set it, rather than doing work inside a setState updater (StrictMode double-invokes those). Exports pure `pruneMetadata` / `toggleTag` for testing. **Writing is a user setting** (`metadataStorage`, see below); the write policy lives in `createSidecarSaver`, a plain object outside React that owns the debounce and the current mode, so it can be tested against a fake clock rather than a rendered tree. It is built in an effect, not in render — it closes over refs and nothing it does produces a frame — and built and configured by the **same** effect, because splitting them made the saver's mode depend on the order two effects happened to be declared in, which silently turns memory mode off at launch. Two more things it has to get right, both of which it got wrong:
  - **A write carries the roots it was made in** (`MetaSnapshot`), not whichever roots are open when the debounce lands. Open a second library inside those 800ms and the first library's entries match none of the new roots, so every bucket comes out empty — and `saveLibraryMeta` rewrites an existing sidecar even when it empties, because that is how clearing the last favorite sticks. The newly opened library's favorites, tags and vocabulary were erased. `tests/libraryMeta.test.ts` pins the main-process behaviour this guards against.
  - **An edit made while a load is in flight survives it.** The load replaces the whole state when it arrives, so a heart press during one vanished — and the load globs the entire library, which is slow enough to hit on a network volume. Updaters are pure by construction, so they are recorded and replayed over the loaded state.
- `hooks/useSlideshowPlayback.ts` — owns "the show must keep moving": the image interval **and** the video stall watchdog (see below).
- `hooks/usePendingDeletes.ts` — deferred trash with an undo window (see below). The per-file trashing is a plain exported `trashFiles(files, trash)` so the "which ones did the OS refuse" logic can be tested without rendering anything.
- `hooks/useShuffleCycle.ts` — what has been seen, in what order, under which seed, and when a cycle is over: three electron-store-backed stores with different lifetimes that were six refs and nine call sites in `App`. `startNewCycle(key, items)` is the one way to begin the next one (used by wrapping past the last slide and by an explicit reset), so forgetting to mint a new seed is no longer possible.
- `hooks/usePlayableList.ts` — **the single owner of what the slideshow draws from.** `allFiles` narrowed by the favourites/tag filters, ordered by `sortPlayable`, re-ordered by shuffle, with the slide position resolved against the result — all in one `setFiles` batch, because resolving the position a render later is what produced the "it jumped back to slide 1" bugs. It owns the date-taken cache too, and calls `useSlidePosition` itself rather than taking it as an argument, since the derive is the only thing that may consume a pin. The favourites set and tag map are read through **refs**: a heart press must not re-derive the list, while the filter *toggles* are real dependencies. Three callers replace the list outside the derive (a finished shuffle cycle, an explicit history reset, un-favouriting under the favourites filter) and go through `replaceFiles`, which `useSlidePosition`'s safety-net effect backs up.
- `hooks/useSlidePosition.ts` — **the single owner of where the slideshow is.** Index, the pending position, the stale-index clamp, and the safety net for lists set outside the derive. It replaced two refs, two effects and half a dozen `pendingPathRef.current = …` assignments scattered through `App`, which is where three separate "it jumped back to slide 1" bugs came from. Callers say what they want in words — `hold()`, `pinSurvivorOf(removed)`, `pinPath(p)`, `pinIndex(n)`, `goTo(n)` — and the derive asks `resolveFor(list)` for the answer, in the same setState batch as the list so no frame is ever rendered against a stale index. Everything except the index is referentially stable, so delete/restore callbacks no longer churn the keydown and `menu:action` listeners.
- `hooks/useSlideNavigation.ts` — **where the show goes next, and whether it is going anywhere by itself.** The navigation direction, the play flag, the guest queue and the decision to start a new shuffle cycle; the last of the engine that was still loose in `App`. `useSlidePosition` owns *where* the viewer is and `usePlayableList` owns *what* it draws from, so this owns the moves between them — which is why all three "it jumped back to slide 1" bugs were reachable from here. Two things it is careful about:
  - **A guest's pick is held as a path, not an index**, and `takeQueued` is pure so the awkward case is testable: a photo queued from a phone and then deleted, or filtered out, before its turn. Stopping at the stale entry would wedge the queue and dropping the queue would lose the other picks, so it skips. A pick also comes **before** the end-of-cycle check, or a queued photo arriving on the last slide of a shuffle cycle would be thrown away by the reshuffle.
  - **`jumpTo(index, from)` takes the index it is coming from** rather than reading `currentIndex` as state. The direction only decides which way the transition mirrors, and taking the index as an input would make every callback the hook returns churn once a second while a video plays — the churn the other engine hooks are memoized to avoid.
- `hooks/useVideoElement.ts` — **the two `<video>` elements, and the single owner of play/pause/seek for both.** The blurred smart-background video deliberately has no `autoPlay` attribute: with one, turning smart background on while the main video was paused started the blur playing behind a still frame. Three things fell out of getting it out of `App`:
  - **An element is brought in line when it mounts, not only when the state changes.** The play/pause effect used to list `isSmart` and `isSmartVideoEnabled` as dependencies purely as a proxy for "the background element may have just appeared". Driving it from the attach callback says that directly, and the two settings are no longer inputs to the hook at all.
  - **Everything is keyed on the current file's path**, which is also the slide wrapper's React key — so a new path really is a new element, and a re-sort that leaves the same file on screen leaves the playing video alone. Keyed on `currentIndex`, as it was, a re-sort snapped the scrubber back to 0 while the element kept playing.
  - **The arithmetic is pure and separate** (`seekTarget`, `progressPercent`, `percentToTime`). A relative seek stops 0.1s short of the end because seeking to exactly `duration` fires `ended`, so `M` near the end of a clip advanced the slideshow instead of scrubbing it; and `duration` is `NaN` until metadata arrives, which made the scrubber `NaN` and rendered blank. Neither is visible from a hook test, and neither had a test at all before.
- `hooks/useSlideDecorations.ts` — **the two things a slide picks up when it lands: its EXIF, and the pan it will drift with.** Neither is the engine, and that is why they sat in `App` as one effect keyed on `currentIndex` plus the whole `files` array, with nothing cancelling the fetch. Both were wrong in the same way:
  - **Everything is keyed on the file's path.** `files` is a new array after every delete, every re-sort and every folder-watch diff, so a re-derive that left the same photo on screen re-rolled the Ken Burns class — and changing a className restarts the CSS animation, so the pan visibly jumped back to its start. The same mistake `useVideoElement` made by keying on the index, and the same fix.
  - **A late EXIF read is discarded.** The read is async and nothing cancelled it, so navigating while one was in flight put the previous photo's camera settings on the photo now on screen.
  - **They are two effects, not one.** With one, turning the EXIF readout on re-rolled the pan of the photo already showing. A video clears the class rather than keeping the last photo's, and `pickKenBurns` is pure so the choice can be driven from a test instead of from chance.
- `hooks/useRemote.ts` — remote server lifecycle, the status feed, reactions, guest uploads, join QR. The status push is skipped entirely while the remote is off.
- `hooks/useImagePreloader.ts` — insertion-ordered cache of upcoming slides. Advancing one slide used to discard ten `Image` objects and build ten more, nine of them the same URLs. Only the first couple are decoded to pixels, and evictions clear `src`; see **Memory**.
- `playlist.ts` — `filterByMediaType`, `applyLibraryFilters` and `sortPlayable` (the order the derive starts from; the name pass runs even for a date sort, so photos taken in the same second don't fall back to scan order), plus `clampIndex`, `survivingNeighbourPath` and `resolvePosition`, the pure position maths behind "deleting keeps your place". `resolvePosition` is the whole decision in one function: a pinned path wins, then a pinned index, and **a pinned path that is missing from the new list clamps the position the viewer already had rather than falling back to 0** — "slide 1" is the one answer that is always wrong, and a silent fallback to it caused every bug in this area. No request at all still means 0, because that is a new folder or a re-sort.
- `components/ZoomPan.tsx` — wheel-zoom toward cursor / drag-pan / double-click toggle for photos. Transform state lives in refs and is written straight to the DOM (no re-render per pointermove); the wheel listener is attached manually to be non-passive. Resets on slide change via `resetKey`; reports `onZoomChange` so App suspends the Ken Burns class while zoomed.
- `components/SettingsMenu.tsx` — the wider, sectioned options side panel (pure props). It exposes named Photo Frame/Party/Culling/TV presets from `settingsPresets.ts`, remains available on the intro screen, and groups controls by task instead of presenting one long list.
- **Culling mode**: persisted setting, forces photos-only paused review when enabled from the UI. The review bar maps `K`/`Enter` and `X` to persistent, non-destructive Keep/Reject decisions, supports 1–5 ratings, and retains the `H` and `1`–`3` favorite/quick-move shortcuts. Decisions and ratings live in `.photo-slap.json`; Trash remains separate.
- **No-repeat shuffle**: `shuffleHistory.ts` orders unseen paths before seen paths and resets only after the eligible set completes. `useShuffleCycle` persists history in electron-store keyed by sorted root set + media filter, records a slide as soon as it is displayed, shows cycle progress, and exposes an explicit history reset. Three things keep the order from thrashing, all of which it used to do:
  - **Order comes from a seeded rank, not Fisher-Yates.** A path's position is a hash of the path and the cycle's seed, so it depends on nothing else — removing a file leaves every other file where it was. The old in-place shuffle re-randomised the whole queue on every re-derive, and the list is re-derived on *every delete*. Ranks are computed **once per path** (`sortByRank`), not inside the comparator: hashing both operands per comparison is ~123,000 hashes of full path strings to order 5,000 files, measured at 14.3ms against 3.4ms, for byte-identical output. The `|| path` tiebreaker is not decoration — FNV-1a is 32 bits, a real collision is in `tests/shuffleHistory.test.ts`, and without it those two files order by scan order and the same library shuffles differently between runs.
  - **Mid-cycle re-derives reuse the running order** (`reconcileShuffleOrder`, backed by a session-only `shuffleOrderRef`). Re-partitioning into unseen-then-seen is right when a cycle *begins* and wrong afterwards: it threw everything already watched to the back, so each delete dumped the viewer at index 0 with the counter snapping to "1 / N". Files that appear mid-cycle (a guest upload) are definitely unseen, so they go to the front.
  - **A cycle ends when everything has been seen** (`hasSeenEverything`), not when `currentIndex` happens to be the last one. Keying off position meant wrapping backwards from slide 1 landed on the last slide, and the next press reshuffled the entire library.
  - **The running order keeps paths that have left the list** (`retainShuffleOrder`). `shuffleOrderRef` used to be overwritten with exactly the current list, so a photo that came back — an undone delete, or one the Trash refused — was a path `reconcileShuffleOrder` had never seen, went to the **front** as if it were new media, and the delete pin followed it there: every restore threw the viewer to slide 1. The retained order only grows within a cycle, and a new cycle replaces it outright. Genuinely new files (a guest upload, a file copied in) are still the ones `current` introduces, and still lead.
  - Seeds live in `shuffleSeeds` in electron-store, separate from the viewed list so an older saved history still loads. A finished cycle and an explicit reset both mint a new seed, or the next pass would replay the same order.
- `components/LibraryHealthModal.tsx` + `electron/libraryHealth.ts` — filterable health report and confirmed repair actions. Main-process workers validate image decoding, HEIC structure (see below), video signatures, tiny dimensions/size, embedded capture dates, common unsupported media extensions, and missing paths referenced by merged sidecars. Repairs remove orphan metadata or preserve corrupt files under the root's hidden `.photo-slap-quarantine` tree; reports export as CSV.
- **The deep scan is the opposite trade, offered explicitly** (`deep` on `library:health`, a checkbox in the health panel). A header is not evidence about an image, and the shallow scan is all headers: `sharp().metadata()` reports a confident `1600x1200` for a JPEG missing 60% of its scan data, and `heifStructure` calls a HEIC with a scribbled `mdat` intact — both measured, both now tests. Deep decodes every photo's pixels instead, and it is **not HEIC-only**: the truncated JPEG and PNG were invisible to every scan this app has ever run, which is the larger half of what this buys. What it costs is real (minutes against seconds on a large library), so it is a per-scan choice, session-only, never persisted, and the report carries `deep` so two reports are not mistaken for comparable. Three things worth knowing:
  - **It is still not a proof of health.** Of four byte-level corruptions injected into a real HEIC's payload libde265 rejected three, and the fourth — twenty bytes near the end — decoded without complaint; a JPEG with 400 scribbled bytes mid-scan decoded too. There is no cheap check that is also total, which is the reason this is a choice rather than the default.
  - **The decode is resized to 1px wide on the way out.** libvips reads sequentially and never materialises the full bitmap, so verifying a 48MP photo does not cost 200MB of main — which matters here more than the milliseconds. sharp's default `failOn: 'warning'` is what turns libjpeg's complaints into a thrown error instead of a shrug; weakening it would quietly make the deep scan pass everything.
  - **A structurally damaged HEIC keeps its own diagnosis.** The box reader's "ends before its own structure does" says what happened; flattening it into the generic decode failure would lose that, so the structural verdict returns before the decode is reached.
- `components/QuarantineManager.tsx` — lists quarantined files with original locations, size, and timestamp. Restore uses the manifest and collision-safe naming, refreshes the open library and health report, permanent delete requires confirmation, and the manifest exports as CSV. Legacy pre-manifest quarantine files are inferred from their relative path.
- **HEIC health is read, not decoded** (`electron/heifStructure.ts`). `inspectMediaFile` only ever wanted two things from a HEIC — its dimensions, and the knowledge that the file is not rotten — and got both by running the WASM HEVC decoder over every photo in the library, measured at 1020ms each on a camera file: half an hour on a 2,000-photo library against thirty seconds. HEIF is ISO base media format, so walking the box tree answers both questions off the head of the file (0.7ms on a real Apple HEIC, against 147ms to decode the same one). A whole-library scan of 30 real HEICs: **12ms against 2126ms**, same verdicts either way — which is the cross-check that matters, since a faster check that disagrees with the decoder is worth nothing. Four things this had to get right:
  - **It is a weaker guarantee, and says so.** The result is `intact`, `damaged` or **`unknown`**, and `unknown` falls through to the real decode, which stays the authority. A file whose boxes are all present and whose HEVC payload is nonetheless garbage reads as `intact` — that is the trade, and `tests/heifStructure.test.ts` states it as a test so nobody mistakes the check for a decode. What it does catch is truncation — a copy that stopped, a sync that died, a card pulled mid-write — which is how a photo in someone's library actually goes bad, and exactly what the boxes' declared extents expose.
  - **The brand is checked before truncation is alleged.** Reading box lengths out of bytes that are not a box tree yields enormous sizes reaching past the end of the file — the same signature as a short file — so judging truncation first reported every unrecognised `.heic` as a truncated photo instead of handing it to the decoder. A mutation test caught this: the "falls back to the decoder" test was passing for the wrong reason until the order changed.
  - **Dimensions come from the largest `ispe`, not the first.** A HEIC holds an extent per item — thumbnails, and the tiles of a grid — and a 4032x3024 photo out of Apple's own encoder leads with its **512x512 tile** extent. Taking the first would have put a tile's dimensions in every health report.
  - **Only box headers are read against the file size.** `mdat` legitimately extends past the 256KB head, so the top-level walk reads headers and compares declared extents to the real size on disk; a header falling outside the head is `unknown` rather than a guess. Nested parsing (inside `meta`) requires the whole box to be present.
- **Videos are read the same way, and for the same reason** (`electron/videoStructure.ts`). A video used to be checked by its first twelve bytes: `.mp4`/`.mov` had to start with `ftyp`, `.webm`/`.mkv` with the EBML magic, and that was the whole test — so a download or a card copy cut short kept a perfectly valid signature and was reported healthy by the shallow **and** the deep scan, which is image-only. `.mp4`, `.mov` and `.heic` are the same ISO-BMFF container, so this is the walk `heifStructure.ts` already does, and `isoBmff.ts` now holds the one copy of the box-header parsing both use. Four things it has to get right:
  - **It seeks rather than buffering.** `moov` is the index and a file that is not faststart writes it *after* `mdat`, so it can sit behind gigabytes; the walk reads 16 bytes per top-level box and follows the declared sizes. Capped at 256 top-level boxes, since a walk is only cheap while it is short.
  - **`moov` and `mdat` must both be there.** Missing `moov` is what a cut-short download leaves behind — the boxes that did arrive are internally consistent, and nothing can play the file. Each gets its own wording, because "no index" and "no media data" are different accidents.
  - **An empty box is legal.** ffmpeg writes a `free` of exactly 8 bytes, header and no payload, as padding. Rejecting a zero-length payload called every ordinary mp4 unreadable — found against real ffmpeg output, and the same latent bug was in `heifStructure.ts`, where no fixture had an empty box either.
  - **Anything not understood is `unknown`, never `damaged`.** A `damaged` verdict is what gets a file offered for quarantine, so the reader declines to judge a file whose first box is not `ftyp`, whose size fields are nonsense, or that it cannot open.
- **And `.webm`/`.mkv` are read too, by their own reader** (`electron/matroskaStructure.ts`). These were the last videos resting on a signature: four magic bytes said "this began life as Matroska" and nothing else. EBML is a different format from ISO-BMFF — nothing is shared with `isoBmff.ts`, because the length encoding *is* the difference between the two containers — with the same useful property: every element declares its own length, so the structure can be checked against the bytes on disk. `Tracks` is the index and a `Cluster` is the media, so both must be present; they get separate wording for the same reason `moov` and `mdat` do. Four things specific to EBML:
  - **A length is a variable-length integer, and one encoding means "unknown".** The width comes from the leading zero bits of the first byte, and all value bits set means the length is not known yet — which is legal and in use: a muxer writing to a pipe cannot know how long its Segment will be, and ffmpeg emits exactly that. Read as a number it is 2^56, so every live-muxed video in a library would have been reported corrupt. The walk descends into an open-ended Segment and still catches truncation there, because the children carry their own lengths (verified against real piped ffmpeg output, not just a fixture).
  - **The first element has to be plausible, not merely present.** Four magic bytes are a weak claim — anything may start with them, and the next byte then reads as a length field, yielding an extent far past the end of the file: the signature of truncation. So a first element declaring more than 4KB (real EBML headers are ~31 bytes) means these are not elements at all, and the magic-byte check stays the authority. The *plausibly* over-long header is still truncation and still reported. This is the ordering `heifStructure` had to learn, arrived at the same way: an existing test that said an unreadable container must not be accused.
  - **Unknown-size elements nest.** A `Cluster` may be open-ended too, and nothing after one can be located — so the walk stops there and counts what it found, rather than guessing a sibling's offset.
  - **The fixtures are checked against a real muxer.** The mp4 sibling had a bug no hand-built fixture could have caught (ffmpeg's empty `free` box), so these tests run against real `ffmpeg` output when it is on the machine and skip when it is not — and they fail loudly rather than returning quietly if an encode does not happen, since ffmpeg's presence was already established. `.ogg` still gets the signature check only; nothing reads its structure.
- **A long scan can be watched and stopped** (`onProgress`/`isCancelled` on `scanLibraryHealth`, `library:health:progress` and `library:health:cancel`). A deep scan of camera HEICs is minutes, and it used to be minutes behind a spinner. Three details:
  - **The total is known before the first file**, so the bar does not move under the user; progress is throttled to 150ms, because the point is a readable bar rather than one IPC message per file.
  - **Cancellation is checked between files and the partial report says so** (`cancelled` on the report). The sidecar-orphan pass is skipped on a cancel: the user has said they do not want the result.
  - **What it decoded survives the cancel** (`electron/deepVerifyCache.ts`, persisted as `userData/deep-verify.json`). A cancel used to discard everything the scan had learned, so a user who stopped at 90% and came back paid the whole cost again — which made the cancel and the resume half-pointless together. Five things worth knowing:
    - **Only the expensive step is remembered**: one boolean per file saying whether its pixels decoded, keyed by path + `size:mtime`. Everything else a report carries — tiny dimensions, a missing capture date, an unsupported extension, an orphaned sidecar entry — is cheap and recomputed every pass, so a resumed report is assembled fresh rather than replayed. Caching whole issue lists would mean wording that outlives the code that produced it.
    - **A failure is remembered as a failure.** Not re-decoding a rotten file is the obvious saving; the subtler point is that a resumed scan must still *report* it, or it would announce a clean library.
    - **A shallow scan may neither read nor write it.** It decodes nothing, so a verdict from one would make the next deep scan skip the only thing it exists to do — and the report would look right having decoded none of it. `scanLibraryHealth` drops the cache outright when `deep` is false rather than trusting its callers, main only builds one for a deep scan, and both are tested, one of them by reading source.
    - **"It skipped N files" is not the same claim as "it did not decode N files".** The count comes from the cache being consulted, so a scan that read the cache and then decoded anyway passed the first tests written for this. A mutation test found it. The tests now plant a verdict that contradicts the file — an `ok` for a photo that cannot decode, and vice versa — which is the only way to observe from outside whether a decode happened.
    - It lives in a file in `userData`, not electron-store: the store holds settings and is read whole at startup, while this reaches a couple of megabytes on a large library (capped at 20,000 entries, oldest dropped). Read once per deep scan, written once at the end of one — including a cancelled one, which is the entire point.
  - **A cancel cannot leak into the next scan.** Each scan takes a generation number and the cancel records the generation it applies to — a repair kicks off a fresh scan immediately, and a flag left standing would have cancelled that one too. The modal deliberately does **not** hand a cancelled report to App either: the grid's health filters would then present "no issues" for files nothing ever looked at.
- `components/GridView.tsx` + `gridFilters.ts` — virtualized grid with composable filename/tag/favorite/health/rating/culling filters and matching batch metadata actions.
- The blurred smart-background video has **no autoPlay attribute**: the playback-sync effect in App is the single owner of play/pause/seek for both videos, so pausing the main video (or toggling smart background while paused) can't leave the blur playing.
- `components/DedupeModal.tsx` — duplicate finder wizard. One **strictness slider**: level 0 = exact (SHA-256 in main), levels 1–3 = perceptual with Hamming thresholds 4/12/20. Image hashing runs in `workers/phashWorker.ts` (module worker: fetch over media:// → `createImageBitmap` → 16×16 OffscreenCanvas → `blockhash-core`); videos (optional) are hashed by a frame sampled ~1s in, on the main thread — the `<video>` element MUST set `crossOrigin='anonymous'` or the canvas is tainted and `getImageData` throws (media:// is cross-origin to the app). Grouping is transitive union-find in `similarity.ts`. Review shows **a whole group at once** as a grid, with the best file already picked — see the bullet below. Deletions are reported to App via `onFilesDeleted` so the slideshow drops them immediately.
- **The review decides a group at once, not a pair at a time** (`src/dedupeBest.ts`). The pairwise review asked one question per file — a burst of twelve was eleven decisions, and on a 50,000-photo library that is what made the finder unusable. The grid shows the whole group, pre-selects one file, and Enter keeps the selection and trashes the rest; a click or `1`–`0` changes it, `K` keeps everything, `S` skips, Space opens a larger look. Five things it rests on:
  - **The pick is most pixels, then largest file, then scan order.** Pixels lead because the usual near-duplicate is a smaller copy (resized, re-saved by a messaging app, screenshotted), and that copy can be larger on disk. The last tie is scan order so an exact group keeps the file the pairwise review would have offered. It is a pre-selection, shown and never applied by itself.
  - **Dimensions come from the originals' headers** (`files:getDimensions`), because every tile is a display-sized variant and its pixels say nothing about the file; a full-resolution tile per photo would be gigabytes of bitmap for a burst of thirty. Videos report their own size, being never scaled. Nothing can be applied until the group is measured, or Enter could act on a guess.
  - **The modal owns the keyboard while it is open.** App's handler is on the window, where `1`–`3` quick-move the slide on screen and Backspace trashes it — so a digit meant for a tile filed away the photo behind the modal. The modal listens in the capture phase and stops every key there. This also fixed keys reaching the slideshow behind the old pairwise review, which nobody had noticed. The e2e sends keys to the page, as a real key arrives, and checks that `Keep/` stays empty.
  - **Every answer is a group, recorded as all its pairs**, through one `remember` → `saveHistory` site: skip and keep-all over the group, and the files kept on purpose when some were trashed.
  - **It counts what it freed** — the button says how much the selection will trash, the header keeps a running total, and the final screen says the space comes back once the Trash is emptied, since a file in the Trash still fills the drive.
- **The space report says where a full drive went** (`electron/spaceReport.ts`, `components/SpaceReportModal.tsx`, from Library tools or the start screen). Duplicates are the visible problem on a full drive and rarely the largest one; nothing in the app could say whether it was photos or a few hundred long videos. One stat per file, no reads — every file under the roots, media or not, since a folder of zips fills a drive as well as a folder of photos. Four things it rests on:
  - **One physical file counts once.** Symlinks are not followed and hard links collapse onto one inode — the same two rules as the exact-duplicate scan, for the same reason, and the e2e fixture has both.
  - **Kind is by extension, playable or not.** A RAW or an `.avi` is a photo or a video when the question is what fills the drive; `tests/spaceReport.test.ts` fails if a format the app plays, or names as unsupported, ever falls into "other".
  - **Hidden files are counted apart, not dropped.** Dot-folders hold the health scan's quarantine and whatever a sync client keeps, and both take real space the slideshow never shows.
  - **Short totals say so.** A folder the OS will not let the walk into is counted (a second, directory-only walk, one directory at a time — all at once ran out of file handles, which would then read as "unreadable"), and the report names the number. Play jumps the slideshow to a file and is refused with a reason when the file is filtered out of the show; Reveal always works. The window owns the keyboard like the duplicate review, and the e2e presses Backspace in it to prove nothing behind it is trashed.
- **Similar photos are reviewed a page of groups at a time** (`src/bulkReview.ts`, the `bulk` step in `DedupeModal`). The grid asks one question per group, the right size for a hard call and the wrong size for a library: a Normal scan of 50,000 photos is thousands of groups, nearly all bursts or resaves where the pre-pick is already the answer. A similar scan now opens eight groups to a page, each row with its best photo (`pickBest`) kept and the rest marked; the user clicks only where they disagree, and Apply (or Enter) acts on the whole page. "One group at a time" still opens the grid at the page's first group. Five things it rests on:
  - **A row can never end up with nothing kept** (`toggleInRow` refuses the last keeper's click): trashing a whole group removes the photo, not a duplicate of it. Keep all and Skip are per-row modes, and a click on a photo in such a row returns it to picking from that photo.
  - **The page is re-checked against the disk before anything moves** (`confirmTrash`): a photo whose size or mtime moved since the scan is left alone and counted on the final screen, and a row whose kept photos have all changed or gone trashes nothing — the same rule as the exact clear, for the same reason.
  - **Dimensions are measured a page at a time**, cancelled on a page change, because measuring every group up front is thousands of header reads before the first page could show.
  - **One report to the slideshow per page**, and every row's answer goes into the history (keep-all and an explicit multi-keep as `kept`, Skip as `skipped`), so a re-scan asks only what is still open. `tests/bulkReview.test.ts` reads the source to hold the order: re-check, then trash only what it confirmed, then remember.
  - **Checked by looking**: the first capture of the real page showed square tiles spending a quarter of each row on black bands — two and a half rows in an 800px window. Bulk tiles are 4:3 now, and a page of three fits whole.
  - **It has a keyboard** (`bulkKeyAction`): Up and Down choose the row the other keys act on, 1–9 (0 the tenth) toggle its photos, K keeps the row, S skips it, Space enlarges the photo under the pointer or the row's best, Enter applies the page. The e2e makes two of its three row edits with keys.
- **A similar scan says how long it has left** (`src/scanEta.ts`): files per second so far and the time remaining at that rate, under the bar. Nothing is promised before three seconds and ten files — an estimate from less is a guess wearing a number.
- **Exact duplicates are cleared in one step** (`src/exactClear.ts`). Byte-identical copies need no looking at — the grid could only ever say "keep one" — so an exact scan stops at a summary instead: how many files have copies, how many copies and how much space, five examples of what stays and what goes, and one button that keeps one of each and trashes the rest. "Review one by one" still leads to the grid. Four things it rests on:
  - **Which copy stays is about where it sits, not what it is.** The default keeps the name without a file manager's copy marker (` copy`, ` copy 2`, ` (1)`, `Copy of `), then the first by path. Deliberately not `-1` or `_2`: cameras number their own files that way. The user can name a top-level folder whose copies win; only folders that some group's copies are actually spread across are offered.
  - **The plan is checked against the disk again before anything moves** (`confirmPlan`). A keeper that has changed or gone since the scan takes its whole group out of the plan, so no photo can lose its last copy; a copy whose size or mtime moved is left alone, and the final screen counts those. A file that cannot be stat'd counts as changed.
  - **One file under two names is not a duplicate** (`electron/dedupe.ts`). The exact scanner followed symlinked folders and listed hard links separately, so a file reached through `Alias/` came back as a copy of itself — and trashing that "copy" trashes the file it points at, keeper included. Measured before the fix: one file in a folder with a symlink and a hard link to it was reported as **five** copies of itself. This was reachable from the pairwise review long before one-click clearing existed. The glob no longer follows symlinks (matching `fileScanner`, which never offers a file through one) and paths sharing a `dev:ino` collapse onto the first; `tests/dedupe.test.ts` fails on the old scanner both ways.
  - **The slideshow is told in batches of 200**, not per file: `onFilesDeleted` re-derives the playable list, and thousands of those over a 50,000-photo library would be the slow part. Closing the modal stops the clear between files; what was already trashed is still reported.
- **A re-scan does not re-ask what you have already answered** (`src/dedupeHistory.ts`, persisted as `dedupeDecisions` in electron-store). Running the finder again found the same pairs again and walked you back through every one you had deliberately kept, which is what made the second scan of a library worse than useless. Six things this had to get right:
  - **The unit is a pair, not a group.** Groups are not stable between scans — a different strictness, one file added or deleted, and the same photos fall into a differently-shaped group — but "I looked at these two and they are both staying" is a fact about two files and nothing else. A deletion needs no record: the file is gone.
  - **A decided pair is dropped exactly the way "Keep Both" drops a challenger** (`undecidedFrom`): the keeper stays and faces the next file. Any second rule here could disagree with the live review about which file survives, and then the history would be deciding something the user never did.
  - **Skip Group records every pair still in contention**, not the pair on screen. The review walks a group pairwise, so one entry left a three-file group asking about its third file on the next scan — which is not what skipping it looked like. A skip and a keep-both suppress the same question; the verdict is still stored, because *why* the app is not asking is a different fact.
  - **A decision is about the files as the user saw them.** Each side carries a `size:mtime` stamp, and an edited file makes the pair a fresh question — most pointedly, edit one of two photos you kept apart and they may now actually be the same photo. A stamp that is simply unknown cannot contradict anything, so it does not: the alternative is nagging because `files:getInfo` happened to miss a file. The stats come from one batch over the files of the found groups (bounded by what matched, not by the library), which also pre-fills the compare cards.
  - **A scan that found sixteen groups and shows four says so.** The count of suppressed groups is on the review header and on the final screen, and the intro offers **Forget** — without those, the history is indistinguishable from the scanner being broken.
  - **`pairKey` is length-prefixed, not merely separated.** `\u0000` is a byte no filesystem admits in a path, which makes a separator alone safe on the strength of an argument about the OS; the prefix makes the encoding injective for any two strings at all, which is a property the module can state and test for itself. Decisions are capped at 5,000, oldest dropped first.
- **Hashes are remembered between scans** (`electron/perceptualHashCache.ts`, `src/hashReuse.ts`, persisted as `userData/phash-cache.json`). The history above stops a re-scan from *asking* about answered pairs, but finding the pairs still hashed the whole library: a fetch, a decode and a canvas read per photo, and about a second per video on the main thread. The scan now asks main which files already have a hash that is still good and hashes only the rest; a scan with nothing to do does not start the worker at all. Five things this had to get right:
  - **The stamp is taken when the scan starts and handed back with each hash**, not re-read when the hash is stored. A file edited while it was being hashed then carries the stamp of the file as it was, the next scan sees a mismatch, and it is hashed again. Stat it at store time and the new stamp vouches for the old pixels.
  - **The grouping gets the same list whatever was cached** (`inScanOrder`). `groupSimilar` walks its input in order and a group's first file is the one the review offers to keep, so remembered hashes placed ahead of fresh ones would change the keeper depending on whether the library had been scanned before. The test runs the grouping with nothing, some and everything cached and requires identical groups — and checks that reversing the input *does* change them, so the assertion is not vacuous.
  - **A cancelled scan keeps what it hashed.** The worker hands hashes over in batches of 25 as well as all at once at the end, and each video's as it is made; main writes on a 2s debounce. The deep health scan already paid for this lesson.
  - **A scan that finishes at once says why** (`scanStatus`): "All 4,812 files already hashed in an earlier scan". Without it the cache is indistinguishable from the scanner doing nothing.
  - **Storing is not a way to write about arbitrary files.** `dedupe:hashes:put` takes its entries from the renderer, so each path goes through the allowlist and each hash has to look like one; and the file carries a version, so changing what is hashed — the 256px variant, the sampled frame, the hash size — retires every stored hash at once.
- **Three caches, one shape** (`electron/stampedCache.ts`): a value against a file's `size:mtime`, capped at 20,000 with the least recently useful dropped, kept in one versioned JSON file written by rename on a 2s debounce and at quit. `deepVerifyCache.ts` was the first and is deliberately not ported onto it. The one departure: a hit refreshes an entry's `at` only once a day, because refreshing on every hit makes every read a write — a date sort hits the whole library at launch and would rewrite a megabyte of JSON to record that nothing changed.
- `components/Toast.tsx` + `hooks/useToast.ts` — transient notices (no media found, unreadable folders). The hook owns the rule that **a toast carrying an action is not replaceable**: see the bullet on toasts below.
- `transitions.ts` — slide transition variants; see below. `resolveTransition` implements the **Surprise Me** setting, picking a concrete style per slide and never repeating back-to-back. Crucially the pick happens *after* a slide lands, choosing the style for the **next** change: framer-motion reads `variants` when the incoming slide mounts, and `AnimatePresence`'s `mode` must not flip in the same render as the key (the star wipe needs `sync`, everything else `wait` — see `presenceModeFor`).
- **Ambient letterbox** (`hooks/useAmbientColor.ts` + `file:getAmbientColor`): fills the bars around a photo with the photo's own average colour, dimmed to 42% so it reads as a backdrop. Main derives it from the existing 64px variant (so HEIC decoding, the disk cache and the concurrency cap are reused) and a 1x1 resize is then the arithmetic mean; results are memoised by path+mtime in main and by path in the hook. Images only — a video would need a frame grab. Mutually exclusive with the blurred smart background, which fills the same space, so the toggle is hidden while that is on and every preset picks one deliberately.
- **framer-motion does not animate `filter` here.** The CRT transition originally blew out brightness on entry; measured over 53 frames the transform tweened smoothly while `filter` snapped between exactly two values, for both a multi-function string and a lone `brightness()`. `boxShadow` *does* interpolate (verified the same way), so the CRT glow uses that. Don't reach for `filter` in a variant without measuring it first.
- **Keeping the show moving** (`useSlideshowPlayback`): images advance on an interval; videos advance on `onEnded` and loop when paused. `onEnded` is not guaranteed — it never fires for a file Chromium can't decode (HEVC `.mov` straight off an iPhone is the common case), a truncated or corrupt file, or one deleted from disk while queued. That left the slideshow **parked on that slide forever** with `isPlaying` still true. Two defences now: the `<video>` has an `onError` handler that toasts and skips, and a watchdog skips any video that produces no `timeupdate` for 15s (`onTimeUpdate` re-arms it, so long videos are unaffected). Covered end-to-end by the `2-broken.mp4` fixture in `scripts/e2e.mjs`.
- **Media that cannot be displayed is skipped, not shown broken.** The `<video>` has an `onError`, and so now does the slideshow `<img>` — a photo deleted from disk mid-show used to sit there as a broken-image icon. The handler removes it from the view only: the file is left alone and its sidecar metadata is **not** pruned, because an image can fail to load for reasons unrelated to it being gone. `GridView` falls back to the same placeholder tile videos use. Covered by the `9-corrupt.jpg` fixture in `scripts/e2e.mjs` — garbage bytes rather than a deleted file, because a deleted file can still be served from the preloader's in-memory decode and the check would pass for the wrong reason.
- **A stale index is self-healed**: `currentIndex` past the end of a shrunken list meant `files[currentIndex]` was `undefined`, which both killed the advance timer *and* threw while rendering. `currentFile` is now `files[currentIndex] ?? null`, and an effect clamps the index. Emptying `allFiles` also clears `files` — the derive used to bail out early and leave the last deleted photo on screen.

### Slide transitions

Framer-motion **variants** (`enter`/`center`/`exit`) on a keyed `motion.div` inside `AnimatePresence`, with the navigation direction (1/-1) passed as `custom` on BOTH the motion.div and AnimatePresence — the latter is what updates the already-mounted outgoing slide's exit when direction just flipped (baking direction into a plain `exit` prop leaves it one navigation stale). Directional styles (slide/flip/zoom) mirror when going backwards. The slide wrapper is `position: absolute; inset: 0` so slides can stack.

The **star wipe** needs the outgoing slide to stay visible while the incoming slide is revealed through a growing star-shaped `clip-path`:

- `AnimatePresence` uses `mode="sync"` for star (both slides mounted at once) and `mode="wait"` for everything else.
- `starPolygon(scale)` generates the polygon; scale 0 = collapsed point, scale 4 = inner vertices clear the screen corners (corner distance in % space ≈ 70.7; inner vertices sit at ≈ 18.6 × scale).
- The outgoing slide's `exit` keeps it fully visible (opacity drops only after a 0.65 s delay, once covered) and lowers `zIndex`.
- Don't reintroduce an opacity fade on the star variant — it degrades the wipe into a crossfade (the original bug).
- **Slides are opaque** (`.slide-frame { background-color: var(--bg-primary) }`). A reveal uncovers the incoming slide over the outgoing one, and a transparent slide only covers where its photo is: going from a landscape photo to a portrait one, the old photo stayed visible either side of the new one for the whole wipe, then blinked away when the old slide was removed. Being the colour behind it, this changes nothing for any other transition; the ambient letterbox still sets its own colour inline. The e2e checks real screen pixels mid-iris, landscape to portrait, at a point just outside the new photo's edge.

**Four more styles** (1.15): **CRT Power-Off**, **VHS Glitch**, **Iris** and **Venetian Blinds**. Labels and menu order live in `TRANSITION_LABELS` beside the styles, and the options panel is built from it, so a style cannot exist without being offered (a test holds the map to the type). What each rests on:

- **Iris and Blinds are reveals, like the star** (`REVEAL_TRANSITIONS`, mode `sync`, the old slide held underneath by `stayUnderneath(delay)` until covered). The delay-outlasts-duration invariant is tested for every reveal at every speed, not just the star. `blindsPolygon` is one polygon of 4 points per slat joined along the left edge, so its point count is constant and framer-motion can interpolate it; fully open, each slat overlaps the next by a hair or the seams show. The iris opens to `circle(72%)`: a circle's percentage radius is measured against diagonal/√2, so the corners sit at 70.7%.
- **CRT Power-Off burns the picture out to white through a CSS variable**, because the obvious tools do not work here. `filter: brightness()` does not tween (above), and a box-shadow glow is scaled to nothing by the same squash that makes the line. The exit animates `--crt-flash` and `.slide-frame::after` — a white layer on every slide, invisible at rest — reads it. **The layer needs `z-index: 3`**: `.media-element` sits at 2, and without it the layer's opacity animated perfectly underneath the photo, measured at 0.77 in a frame showing no white at all. The e2e therefore checks the painting order as well as the opacity; a check of the opacity alone passed with the bug in place.
- **VHS Glitch is clip-path bands plus a jitter and skew.** A red/cyan fringe was the obvious touch, but a box-shadow fringe on a slide filling the window sits entirely off-screen. It must end at `transform: none` and `inset(0)`, and the e2e checks that it does rather than trusting the last keyframe.
- **Checked by looking, as well as by measuring.** A filmstrip of real frames per style, captured over CDP with `Page.captureScreenshot`, is what found the burn-out layer painting under the photo; every measurement had passed.

**Transition speed** (`transitionSpeed`, persisted; `TRANSITION_SPEEDS` in `transitions.ts`) is a multiplier applied to a style's timings rather than a second set of timings, so a new style states its natural pace once. `scaleSlideTransition` scales **every** duration and delay it finds, including the ones nested inside a variant: the star's outgoing slide hides itself on a `delay` that has to outlast the wipe covering it, and scaling the shared duration alone would uncover the slide underneath mid-wipe — the crossfade bug again, at speed. `normal` returns the base object by identity, so the default costs nothing and hands framer-motion the same `variants` it always had. App memoizes the result on `[activeTransition, transitionSpeed]`, since a playing video re-renders ~4x a second and framer-motion reads `variants` at mount. `tests/transitions.test.ts` pins the delay-outlasts-duration invariant across every speed (mutation-checked both ways), and `scripts/e2e.mjs` times a real star wipe through the actual `<select>` — 688ms at Normal against 111ms at the fastest — because a pure scaling function proves nothing about whether the setting reaches framer-motion.

- `components/GridView.tsx` — `G` thumbnail grid with filename/favorites/tag filters and a **select mode** for batch favorite/tag/move/delete (handlers live in App: `batchFavorite`/`batchTag`/`batchDelete`/`batchMove`). Rendering is **hand-rolled windowing**: fixed square cells, explicit `grid-template-columns`, spacer rows (`grid-column: 1/-1`) above/below the visible slice, range computed from scrollTop + ResizeObserver-measured viewport.
- **The grid has a size and a keyboard** (`src/gridNav.ts`). Small, Medium or Large thumbnails (`gridSize`, persisted; the minimum cell width the windowing maths already used). Arrow keys, Page Up/Down and Home/End move a highlight (`.cursor`, distinct from the slide showing and from a selection) by the pure `moveSelection`; Enter opens it, or toggles it in select mode. The grid takes those keys in the capture phase and stops them: App's handler is on the window too, and the slideshow behind the grid used to move. From the focused filter field Up, Down and Enter still work, while Left and Right stay its cursor keys once it has text. The e2e sends its key with nothing focused — sent to the filter field, the check passed with the capture switched off, because the slideshow already ignores keys typed into a field.
- **Keyboard help** (`?`, `components/ShortcutsOverlay.tsx`): the shortcut list lives in `src/shortcuts.ts` as data, and `tests/shortcuts.test.tsx` checks every documented key against the cases the App's keydown handler actually implements, so the two can't drift.
- **Photo-frame mode** (`P`, `components/FrameOverlay.tsx`): ambient clock/date overlay plus the photo's date-taken (fetched lazily per slide via `files:getDates`) and tags. `autoPlayOnOpen` setting makes ingest start playing immediately — together they make a login-item photo frame. **Ingest reads `autoPlayOnOpen` from the store, not from state.** The launch-time auto-open is set up on the first render, before settings hydrate, so the value it closed over was always the default `false`: Auto-Play On Open never worked for a folder opened at launch, which is exactly the login-item case. Every e2e seed had it off, so nothing saw it; it turned up while measuring a 50,000-file library, as a show that sat on slide 1. The e2e now launches with it on and presses nothing.
- **Phone remote & party mode** (`electron/remoteServer.ts` + `electron/remoteGuard.ts`): token-guarded HTTP server on an OS-assigned port, LAN interface. The token is **24 bytes** (was 4 — 32 bits is enumerable over a LAN), compared with `crypto.timingSafeEqual`, and wrong tokens cost the client a cooldown via `AuthThrottle` so it can't be guessed at request speed. `UploadBudget` caps total guest uploads per session (500 files / 5GB) — the 200MB per-file cap did nothing against a client that simply repeated the request. Filename sanitizing and collision-free naming live in `electron/guestUpload.ts`. Serves an inline mobile page with a live thumbnail (swipe = prev/next), transport buttons, emoji reactions, and guest uploads. `POST /api/action` forwards whitelisted actions through the SAME `menu:action` channel as the Actions menu; `GET /api/status` returns state the renderer pushes over `remote:status` (the status includes `path`/`root` for server-side use but those fields are STRIPPED from client responses); `GET /api/thumb` serves a 512px derive — of whatever slide is current, or of `?i=<index>` for the browse grid; `GET /api/library` returns a capped page of `{i, name, type}` (never a path) and `POST /api/queue` takes an integer index that the renderer plays next, so a client still cannot name a filesystem path; `POST /api/react` forwards a whitelisted emoji to the renderer (`remote:reaction` → floating overlay); `POST /api/upload` (raw body + `name` query param) is extension-whitelisted, 200MB-capped, filename-sanitized, never overwrites, writes only to `<root>/guests`, and announces the file over `remote:uploaded` — the renderer appends it to `allFiles` and uses `pendingPathRef` so the re-derived list keeps the current slide in place. Token rotates per server start.
- **A hook whose object feeds a dependency array must memoize it.** `useLibraryMeta`, `useSlidePosition`, `useShuffleCycle` and `usePlayableList` all return a `useMemo`'d object. For `useLibraryMeta` the cost was churn — every consumer callback unstable, so the effects owning the keydown handler and the `menu:action` IPC listeners tore down and re-registered ~4x/second while a video played (`timeupdate` is the app's highest-frequency render driver). For `useShuffleCycle` it was worse: the derive reads it, so a fresh object per render re-ran the derive, which set a new list, which rendered — a loop that never settles. The memo is not enough on its own, because `ready` and `progress` do change: a consumer naming the hook inside a dependency array lists the **callbacks it uses**, not the object. Extracting `useVideoElement` reintroduced exactly this — the keydown effect named `video`, whose `progress` changes several times a second, and the count went from 0 back to 21 — so App destructures what it needs and `tests/appDeps.test.ts` reads the two listener-owning effects to keep it that way. It checks the effect **bodies** too: a `video.seekBy(…)` inside one makes ESLint's `exhaustive-deps` demand the whole object, which is the door this came back through. Same reason `usePendingDeletes` and `useRemote` hold their caller's callbacks in refs. `scripts/e2e.mjs` measures the churn: it counts `keydown` registrations over 5s of real video playback (was 21, now 0) and asserts the clip actually played, so the check can't pass vacuously. `tests/useSlidePosition.test.tsx` and `tests/useShuffleCycle.test.tsx` pin the identities directly.
- **And a progress report must not change identity when nothing changed.** Extracting `useShuffleCycle` left App's record-a-view effect naming the whole `shuffle` object while calling `recordView`, which set a fresh `{ viewed, total }` every time: report, new object, effect, report — measured at ~10,000 passes a second. The image timer's effect depends on `nextSlide`, which depended on `shuffle` too, so the interval was cleared and recreated on every pass and **a shuffled show set to play never advanced**. Never released (introduced after v1.9.0, caught before v1.10.0). Two fixes, either sufficient alone: `setProgress` keeps the previous object when the numbers match, and App names `recordView`/`shuffleReady` and hands `useSlideNavigation` a memoized `shuffleOps` of stable callbacks. `tests/useShuffleCycle.test.tsx` pins the identity, and `tests/appDeps.test.ts` now reads **every** dependency array in App for a bare `shuffle`; both were mutation-checked.
- **Toasts carrying an action are not replaceable, and nothing is lost behind one.** The Undo affordance lives only in its toast, so a passing status message arriving inside the window is held back rather than taking Undo away — and shown once the protected toast ends or is dismissed (only the latest, not a queue of stale ones). It used to be dropped for good. Every notice also goes into a list of the last 20 (`notices`), shown under **Recent notices** in Options.
- **Viewed-history writes are debounced** (5s, flushed on `beforeunload`). Every slide appends one path, and writing on each meant serialising a library-sized list to electron-store every few seconds for data only read at startup.
- **Large-library performance**: name sorts use a module-level `Intl.Collator` (per-call `localeCompare(…, options)` is ~20x slower); `imageDeriver.ts` caps sharp concurrency (`DERIVE_CONCURRENCY`, 3 — see **Memory**) with a queue and coalesces identical in-flight requests (grid scrolls request hundreds of thumbs at once); the phash worker hashes 256px variants, not originals; `hammingDistance` early-exits above the threshold for the O(n²) grouping pass. Validated against a 5,000-file library: ~1s ingest-to-render, 35ms re-sort, grid opens in 25ms with ~50 DOM cells. **And against 50,000** (Dec 2026, the size of the library this app actually runs on; 500 folders, dev build, local SSD), with a main-thread stall monitor in the page (a `setTimeout` chain recording any gap over 50ms — the `longtask` PerformanceObserver reports nothing in this window, so it was checked against a deliberate 120ms block first): reload to first slide 450ms, next slide 15ms to the counter, a delete 20-42ms, grid open 32ms, a file copied in joins in 2.45s (the 1.5s debounce plus the 0.7s settle), the watcher's full re-scan after a delete about 1s of main CPU, renderer heap 25MB, and **no stall over 50ms anywhere**. Idle while playing: ~0.5s of main CPU per 15s.
- **Favorites & tags** (`H`/`T`, `components/TagEditor.tsx`): stored in `.photo-slap.json` sidecars WITH the library, managed by `electron/libraryMeta.ts` (`library:load`/`library:save` IPC). Each path is owned by the deepest sidecar dir containing it; loads merge with shallower-wins, saves write entries back to their owning file (so unfavorites don't resurrect). Favorites/tag *edits* deliberately don't re-derive the playable list (refs, not deps) — only the filter toggles do, or a heart press would reset the slide index. Session-only filters (favoritesOnly/tagFilter) are intentionally not persisted.
- **Sidecars are optional** (`metadataStorage`: `'sidecar'` by default, or `'memory'`). Some libraries are not yours to write into — a read-only share, a synced folder, someone else's drive — and the app should be able to run over one without leaving a file behind. In memory mode nothing is written; existing sidecars are still **read**, because reading costs the folder nothing and a library that has been tagged before should still show its tags. Two things make the setting mean what it says, and both are tested: a write queued before the switch is **cancelled** rather than allowed to land a moment later, and switching back to sidecars **writes immediately** instead of waiting for the next edit, since the obvious reading of turning saving on is "save what I have". There is exactly one `window.api.librarySave` call site in the renderer and a test keeps it that way — the guarantee is worth nothing if a second door opens. Presets deliberately do not set it: picking "Party" is not consent to start or stop writing to someone's folders. Related: a save queued inside the debounce of a quit used to be dropped on unmount, losing the last heart press; the saver flushes on the way out.
- **Sidecar writes are last-write-wins, and that is a deliberate non-problem here.** Two copies of photo-slap editing one synced library would clobber each other's `.photo-slap.json` with no merge. It is unreachable in this install: the app holds a single-instance lock and runs on one Mac, so a sidecar has exactly one writer. Worth knowing before anyone adds a second machine or lifts the lock — at which point it needs per-entry timestamps, not a bigger debounce.
- **Slide timer bar** (`showSlideTimer`): CSS width animation keyed by `currentIndex`, duration set inline from `slideDuration`.
- **Update check**: `checkForUpdates` in main hits the GitHub Releases API (unsigned builds can't Squirrel-update, so it opens the release page); quiet check 5s after launch in packaged builds, menu item for manual checks. Tag `v*` pushes trigger `.github/workflows/release.yml` (macOS runner → DMG → GitHub Release).
- **Quick-move** (`1`/`2`/`3`): target folders in settings (`quickMoveFolders`), moves via `file:move`, and the moved file leaves the slideshow the same way a deleted one does — the target often sits inside the library, and `acknowledge` in the watcher exists so the photo just filed away does not rejoin the show a second later. But **a move is not a delete, and it used to be treated as one.** Both move paths called `handleFilesDeleted`, which calls `meta.forget`: it prunes the file's favorite, tags, rating and culling decision *and persists it*. So filing a hearted, tagged photo into `Keep/` erased the heart and the tags, and the sidecar write that followed made it permanent — silent data loss, visible only on the next launch. They go through `handleFilesMoved` now, which calls `relocateMetadata` and carries every entry across to the new path. Four details:
  - **`file:move` returns where the file landed** (`dest`). The renderer could recompute `join(destDir, basename(source))`, but then two places would have to agree about collision handling forever.
  - **A stale entry at the destination is cleared.** Whatever is at that path now is the file that just arrived; a leftover entry for a path whose file is gone is exactly the orphan the library-health repair exists to clean up.
  - **A destination outside every open root keeps nothing.** `saveLibraryMeta` buckets entries by the root that owns them, so there is no sidecar to write to. The metadata follows the file as far as there is somewhere to keep it, and no further.
  - **A partial batch move reports in one sentence** (`moveReport` in `quickMove.ts`). It used to show two toasts back to back, and a plain toast replaces the one before it — so a batch where seven of eight files moved reported only the failure, within a frame of reporting the success.
- **Deleting** (`usePendingDeletes`): the file leaves the slideshow immediately but the actual `shell.trashItem` is held for 7s, which is the only window in which an undo is possible (trashing can't be reversed from the app). The toast carries an **Undo** action, and ⌘Z / Edit → Undo Delete do the same thing (`undoLastDelete`). After the window, ⌘Z says the file is already in the Trash and points at Finder's Put Back rather than a bare "nothing to undo". Anything still pending on unmount/`beforeunload` is flushed, so quitting never silently cancels a delete; a file that fails to trash is put back in the list. **The duplicate finder has its own undo window** (`src/heldAction.ts`): Apply on a bulk page or a grid group moves on at once and holds the trash for the same `UNDO_WINDOW_MS`, with an undo bar and ⌘Z bringing the page or group back exactly as it was left (`bulkRestoreRef` / `gridRestoreRef`, which the measure effects honour instead of re-picking). The re-check against the disk, the trash, the history and the slideshow update all run at commit — when the window ends, when the next Apply commits it, when the finder closes or a new scan starts, or on quit. A page of only keep-alls and skips commits at once: there is nothing to undo. The exact clear is not held; it has its own summary, button and Stop. `createHold` is a plain object tested against a fake clock, and the e2e checks the window on disk: nothing moves during it, ⌘Z restores the page with its edits, an undone page never reaches the Trash, and a second Apply does. Any file the Trash refuses is still reported on the final screen.
- **Deleting keeps your place.** Removal only touches `allFiles` — the derive effect is the single owner of `files` — and calls `pinSurvivorOf` first. The pin is consumed by `resolveFor` **inside `applyFiltersAndSort`**, in the same batch as `setFiles`: resolving it from a `[files]` effect instead ran a render later, so the derive's own reset always won and every delete threw the user back to slide 1.
- **And keeps it when removals arrive faster than the rebuilds.** The duplicate review trashes a group one file after another, a few milliseconds apart, and under shuffle that sent the show to slide 1 from the second file on — shipped in 1.12.0 with the grid review, which was the first thing to remove files that fast. Two races, both in how a request reaches the rebuild that should use it:
  - **The safety net spent the next removal's pin.** `useSlidePosition`'s `[files]` effect, for lists set outside the derive, ran for the first removal's list *after* the second removal had pinned — React had not yet run that render's effects — and took the pin. It now leaves alone any list `resolveFor` resolved (`resolvedListRef`), and `resolveFor` updates the index/list mirrors at once, so a removal landing in between pins against the list on screen.
  - **One request slot, two removals.** Two removals before either rebuild ran wrote the same slot; the first rebuild spent it and the second found nothing asked for. **Nothing asked for no longer means slide 1 for a change of contents** (`unasked` in `resolveFor`): `usePlayableList` remembers the settings it last derived under, and a rebuild under the same folder, sort, filter and shuffle stays on the file showing. A new folder, sort, filter or shuffle still starts at the beginning. This is the structural fix — no timing of deletes, watcher diffs or uploads can reach slide 1 through a content change.
  - Found only by watching the real app. Every test passed: the unit tests drove one removal at a time, and the e2e opened the duplicate finder from slide 1 under name sort — where "went to slide 1" and "stayed put" look identical — and read the position once, 1.5s after a Backspace. The e2e now runs the review from mid-show under shuffle and requires the same photo on screen after it, and watches a Backspace for 11 seconds, through the undo window, the trash and the folder watcher. Both hook fixes were mutation-checked against their tests, and the e2e was run against the unfixed hooks to show it fails there.
- **Only an undo may move the viewer.** `restoreToView` pinned the restored path whatever the reason, which is right for an undo — the user asked to see that photo again — and wrong for a trash that failed: seven seconds after pressing Backspace they have moved on, and the show was dragged back to the very photo they tried to delete. That is what "it reset the slideshow" turned out to mean, and the e2e reproduces it by making the fixture directory read-only so `shell.trashItem` fails for real rather than through a stub. A refusal now calls `hold()`; the file rejoins the list wherever it belongs and nothing moves.
- **The failure notice carries an action so its appearance is not a race.** `useToast` drops a plain message that arrives while an actionable toast is still protecting itself, and the delete's own Undo toast is given exactly `UNDO_WINDOW_MS` — the same duration as the timer that fires this notice. Whether the most important message in the app was shown therefore came down to which of two equal timers ran first. It now offers **Reveal**, which takes it out of that race and is also where the user has to go to delete the file by hand. Worth recording how this was nearly misdiagnosed: the first e2e probe read the toast once, after sleeping past the undo window, by which point a toast shown on time had already expired — so it reported an empty toast either way. It polls now. A late single read is a false negative dressed as evidence.
- **The app keeps a log** (`electron/appLog.ts`, `userData/photo-slap.log`, one JSON object per line, rotated at ~1MB with one older file; **photo-slap › Show Log File**). Main's console goes nowhere in a packaged app, so the cause behind a one-line toast was lost. Logged: startup (version, platform), every refused trash with `diagnoseTrashFailure` (`electron/trashDiagnosis.ts`) — the OS error and code, the drive's mount point, format, read-only flag and free space, whether `.Trashes` and `.Trashes/<uid>` (or `~/.Trash` on the startup disk) exist and who owns them, the file's owner, mode and flags, whether its folder is writable, the process uid — plus `render-process-gone`, `child-process-gone`, and main's uncaught exceptions through `uncaughtExceptionMonitor`, which observes without changing what a crash does. **Nothing personal goes in**: the file's extension is kept, its name and folders are not, and the OS's message is redacted because macOS quotes the name in it. `tests/appLog.test.ts` diagnoses a file named "Secret Holiday Name.jpg" and requires neither word nor its folder anywhere in the output; the e2e's read-only launch reads the log after a real refusal and requires the cause (`parentWritable: false`) and none of the fixture's names. Added after a user saw "deleted" then "couldn't move to the Trash" on an external drive with no way to see why.
- **What refuses a trash, measured** on an exFAT disk image (the user's drive is exFAT): a file held open by another process — for reading or for writing — **is** trashed, and so is a video mid-playback in the app; the app itself holds no file on the volume open at any point of a walk through photos and videos (`lsof` on the mount, every slide). What reproduced the user's exact message was a **locked** file (`uchg`, Finder's Get Info › Locked) — and on exFAT the Windows read-only attribute shows up as exactly that. `diagnoseTrashFailure` records `fileFlags`, which is the line that tells.
- **A delete asks first** (`file:checkTrash`, `electron/trashCheck.ts`; the wording in `src/trashBlock.ts`). The user's report was "Deleted", then seven seconds later "Couldn't move it to the Trash" with the photo back — the app appearing to contradict itself, because the refusal could only arrive when the undo window ended. The two causes measured above can be seen before anything moves, so `deleteFiles` checks first: a file that cannot go never leaves the show, and one toast says why at once. Five things it rests on:
  - **Flags come from `stat -f %f`**, because Node's `fs.Stats` has no flags. One process per 200 files; a chunk whose output does not line up (a file vanished mid-call) is re-asked one file at a time rather than mis-attributed.
  - **A refusal the check cannot see still works the old way** — the file comes back with the OS's reason and a Reveal. The e2e keeps that path alive by making the folder read-only *during* the undo window, after the check has passed.
  - **"Unlock and Trash"** clears `uchg` and then deletes through the same path, Undo and all. Only offered for Finder's lock: `schg` needs an administrator, so that case offers Reveal. An undone delete leaves the file unlocked.
  - **A batch keeps Undo first.** When some of it went and some stayed, the toast is "Deleted 3 files — 2 stayed in the show: they are locked", with Undo, because Undo lives only in that toast.
  - **A second press during the check is ignored for the same file** (`checkingRef`): the photo has not left the show yet, and would otherwise be deleted twice.
- **`file:delete` says why it failed.** It used to log the reason to main's console, invisible to anyone, and return a bare `false`. It returns `{ ok: false, reason }`, and `trashFailureMessage` (pure, so the wording is tested) puts it in the toast: "permission denied" is something the user can act on, and a bare "it didn't work" is not. `cleanTrashReason` keeps only the part the user does not already know: macOS answers with a whole sentence that repeats the filename back in curly quotes (`“t2.jpg” couldn’t be moved to the trash because you don’t have permission to access it`), which in a toast that already names the file reads as two sentences saying the same thing — so the clause after "because" is kept, the full path other platforms bake in is stripped, and the length is capped. The verbatim macOS string is in `tests/pendingDeletes.test.ts`, lifted out of an e2e run rather than guessed at.
- **Putting a file *back* has to keep your place too**, and under shuffle it did not. `onRestored` fires for an undo *and* for a trash that failed, and a restored path was treated as new media — see the `retainShuffleOrder` bullet above. No trash failure is needed to trigger it — an ordinary Undo is enough, which is how it reproduces. A refused trash reaches the same restore without the user asking for one (deleting again inside the undo window commits the previous delete early), and an exFAT volume with no `.Trashes` would refuse every file; that was the suspected cause of the report and was ruled out — trashing works on that drive. `onRestored` now carries a `RestoreReason`, and a `'trash-failed'` restore says so instead of looking like a bug.
- **Deleting forgets metadata.** `handleFilesDeleted` calls `meta.forget`, which prunes and *persists*. Without it the sidecar kept entries for paths that no longer existed — the app manufacturing exactly the orphans the library-health repair exists to clean up. (Health repair uses `forgetLocally`: it already rewrote the sidecars.)
- **Resume position**: `resumePositions` in electron-store maps a joined folder-set key to the last index; Resume sets `pendingIndexRef`, consumed once the file list lands.
- The window sets `backgroundThrottling: false` — the slideshow may be playing while the window is occluded (Send to Display), and throttled rAF also freezes framer-motion mid-transition (this broke E2E runs when the window opened behind others).

## Memory

A photo frame on a login item runs for weeks, so the resident set matters
more than a few milliseconds on a decode. `npm run test:memory -- --app
<path to .app>` measures it: the packaged app against 30 camera-resolution
photos, sampling the whole process tree by role as the slideshow walks and
again with the grid open; `MEM_FORMAT=heic` makes the photos HEICs, which take a different road through the derive pipeline. Dev mode is deliberately not measured — Vite, the
devtools and an unminified bundle put a floor under it that has nothing to
do with what ships. Measured on a 1200x800 @2x window, the work below took
the peak from 1045MB to 600-650MB and the settled figure from 927MB to
545-560MB. Read those as a range on purpose: the walk-and-grid figures
move ~50MB between runs on the same build, so a single sample cannot
attribute 10MB to a change. Main at rest is the stable one (+/-1MB across
runs) and is the number to compare when a change is a startup cost.

- **Nothing is fetched larger than the window can show** (`slideDisplayDim`
  in `utils.ts`). The slideshow used to ask for `?w=4096` whatever it was
  running on; a 1080p panel paid four times over for pixels it could not
  display, in the decoded bitmap and again in the GPU texture. The longest
  window side (times `devicePixelRatio`) is the most of a letterboxed photo
  that can ever be shown. Sizes are bucketed to 512 so a drag-resize does
  not re-derive on every frame, and the disk cache does not end up holding
  one entry per window width. Grid thumbnails do the same against their cell
  (`thumbDisplayDim`) rather than a fixed 512.
- **Zoom is the exception, and upgrades on demand** (`hooks/useSlideSource.ts`).
  Zooming is the one thing that can show more detail than the window holds,
  so it fetches the full-size variant, decodes it, and swaps it in only once
  it is ready — setting `src` on a visible `<img>` blanks it until the new
  bitmap arrives. The upgrade is dropped on the next slide, which is what
  releases the larger texture again.
- **Only the slides a transition can reach are decoded.** The preloader
  fetches six ahead but calls `decode()` on two: a decoded slide costs
  width x height x 4 bytes resident, and the rest are warm in the HTTP cache
  and decode in a frame or two when their turn comes. Evicted entries get
  `img.src = ''` — dropping the last reference leaves an in-flight load alive
  and frees the bitmap on the renderer's own schedule.
- **libvips is told not to cache and not to thread** (`sharp.cache(false)`,
  `sharp.concurrency(1)` in `electron/main.ts`). Every derived image is
  already cached on disk keyed by path+mtime+size, so libvips' own operation
  cache is a second copy of an answer we have; and each worker thread holds
  its own tile buffers for a photo that can be 48MP, multiplied again by the
  jobs running at once. `DERIVE_CONCURRENCY` still provides the
  parallelism, and capping libvips is where nearly all of the ~130MB this
  bullet was worth actually came from. **The job count is a speed/memory
  dial and was mis-set.** It went to 2 on the assumption that half as many
  jobs would still keep a grid scroll ahead of the eye; measured, two jobs
  derive at 54ms an image against 32ms at three and 25ms at four, for
  276 / 295 / 323MB of main at rest. It ships at 3 — 40% of the memory
  four costs for 80% of the speed — and the difference is what a dedupe
  scan, a health scan or a first grid open on a large library pays.
- **A photo already small enough is served as-is.** Asking for `?w=2560`
  against a 1600px JPEG used to decode it and re-encode it at quality 90 —
  often to a *bigger* file, always at the cost of a full-resolution bitmap in
  main. `imageShape` reads width/height/orientation from the header (memoised
  by path+mtime, bounded) and the request falls through to the original
  bytes. Only when EXIF orientation is a no-op too, since baking that in is
  the pipeline's other job.
- **Two full-size copies removed.** `Buffer.from(data)` on the RGBA that
  libheif returns copies every byte — a second 48MB buffer for a 12MP HEIC,
  since the runtime type is a `Uint8ClampedArray` and not an `ArrayBuffer`;
  it is a view now. So is the `Uint8Array` the derived response is built
  from, which was copying each derived image on its way out.
- **The HEIC decoder loads on first HEIC, not at launch**
  (`electron/lazyDeps.ts`). `heic-decode` instantiates a WASM build of
  libheif + libde265, measured at 12MB of RSS on import alone, and most
  libraries contain no HEIC at all. Both `main.ts` and `libraryHealth.ts`
  go through the memoised loader; `tests/lazyDeps.test.ts` fails if either
  one reintroduces a static import, which nothing else in the suite would
  notice. It is externalised in the bundler config, so the dynamic import
  stays a runtime import rather than becoming a code-split chunk.
- **And the decode is serialised, because concurrency buys nothing**
  (`decodeHeicImage`, the gate in `lazyDeps.ts`). `heic-decode` is a single
  WASM instance that runs on the JS thread, so callers queue behind each
  other whatever the limit says — but each one holds its own full-size RGBA
  buffer, 48MB for a 12MP photo. Measured over 24 camera HEICs: 1650ms at
  one in flight against 1572ms at eight, inside the noise, for 448MB
  against 821MB of peak RSS. The deep health scan ran 8 wide, which was a
  mess of my own making; it goes through the gate now, and the deep scan of
  those 24 files settled at **467MB / 1838ms** against 744-841MB before.
  `DERIVE_CONCURRENCY` is deliberately **not** lowered to match: the same
  cap genuinely buys 2.3x on the sharp path. `tests/lazyDeps.test.ts`
  asserts that `lazyDeps.ts` is the only door to the decoder and that the
  gate actually wraps the decode rather than sitting beside it unused.
- **EXIF is read from the head of the file, not all of it.** `file:getExif`
  used to `readFile` the whole photo so a few dozen tags could be parsed off
  the front. It reads the same 256KB window `fileDateTaken` has always used
  — measured as byte-identical tags on a 12MB JPEG and a 6.5MB HEIC — and
  falls back to the whole file if that yields nothing, so a format that
  trailed its metadata would still report it rather than appear to have none.
  **That fallback had no bound** (`electron/exifRead.ts`): it was `readFile`
  on whatever was asked for. Node refuses above 2GiB, so a 3.4GB video threw
  from inside the handler — found by pointing the app at a real Downloads
  folder, where two thirds of the files were over 500MB. The reachable cost
  was the file just under that ceiling, read whole into main. `shouldReadWholeFile`
  now declines above 64MB, which no photo's EXIF reaches, and declines a
  video by extension rather than by size, since `exifreader` will never find
  EXIF in one however much of it is read. `useSlideDecorations` is the only
  caller and already guards on `type === 'image'`, so the video case needed a
  direct IPC call to reach — the bound is for the large image, and for the
  handler not being a foot-gun.
  `files:getDates` reads the same way for the opposite reason: it is run
  across the **whole library** for a date sort, so the window is the entire
  cost — 256KB x 2,000 photos is 512MB of I/O, 770ms warm on a local SSD
  and far worse on a network volume. It tries 64KB first and widens to
  256KB only when that yields no date, so a camera writing a large
  embedded thumbnail ahead of `DateTimeOriginal` is not silently sorted by
  mtime.
- **The remote's library mirror does not outlive the server.** `remoteLibrary`
  in main is a copy of the playable list, kept so phones can browse by index
  without a path ever leaving the process. Turning the remote off now clears
  it; it used to stay resident for the rest of the session.

- **Decoding a HEIC once also lowered what main settles at.** The derive
  rewrite (`imageDeriver.ts`, see the media:// section) holds more at once by
  design — a HEIC's full-size pixels stay alive while other sizes wait on the
  same decode, and a finished variant is held until its cache write lands —
  so it was measured against the build before it, in one session,
  interleaved, with `MEM_FORMAT=heic` (`scripts/memory.mjs` makes JPEGs by
  default, and a JPEG never takes the road that changed). After GC: **main
  465 / 465MB before, 318 / 321MB after; the whole tree 755-765MB before,
  639-643MB after.** Fewer decodes means fewer 48MB RGBA buffers, and the
  allocator settles near its high-water mark. Peaks moved within the noise
  (776-823MB before, 770-877MB after); the 877 was the GPU and renderer
  processes, which receive the same JPEG variants either way, not main.
  JPEG runs were unchanged (peak 654 vs 657MB, settled 569 vs 563MB), and so
  was main at rest (298 vs 299MB), so the new caches cost nothing at
  startup.

What is left is mostly a floor: the Electron main process sits around 200MB
before any photo is touched (measured with a fixture small enough that no
derive runs at all), and sharp adds ~50MB of high-water on top of that.
Trimming the preloader further — one decoded slide instead of two, four
cached instead of eight — was measured at ~15MB and rejected, because it
puts decodes back inside the transition.

## Gotchas / conventions

- **`fileScanner.ts` owns the list of playable formats.** `SUPPORTED_EXTENSIONS` is exported and `guestUpload.ts` derives its whitelist from it, so the two cannot drift; `tests/guestUpload.test.ts` asserts they stay equal. They had drifted once, with uploads accepting a format `scanDirectory` did not recognise — a guest's video joined the running show and then vanished on the next launch with nothing to explain it. A format is listed either here or in `libraryHealth.ts`'s `UNSUPPORTED_MEDIA_EXTENSIONS`, never both.
- **`.mov` and `.mkv` play, and the thing that said otherwise was `canPlayType`.** They were excluded because `video.canPlayType('video/quicktime')` returns `"no"`. That is advisory, and here simply wrong: served over a privileged scheme with `Content-Type: video/quicktime` — the exact conditions `media://` serves under, tested against Electron 43 itself rather than a browser — H.264 `.mov`, **HEVC** `.mov` and H.264 `.mkv` all decoded and played. An iPhone shares `.mov`, so this was the exclusion that cost the most. `.mov` needed no new header check (it is ISO base media format with the brand `qt  `, so the `ftyp` test already covered it) and `.mkv` shares WebM's EBML magic. What these formats do bring is files some machines will refuse — HEVC decode is hardware-dependent, and a `.mkv` can hold any codec at all — which is already handled by the `<video>` `onError` skip, the stall watchdog and the health scan. Refusing to open a video that would have played is the worse of the two failures. `scripts/e2e.mjs` plays a real `.mov` through the app (H.264, not HEVC: the check should answer "is `.mov` wired up" on every machine, not "does this machine have an HEVC decoder").
- **Two kinds of path containment, and they must not be merged.** `pathAccess.isWithin` is case-SENSITIVE and decides which root *owns* a path; callers then take `path.relative()` against it, and a case-insensitive match between `/A/B` and `/a/b/c.jpg` would yield `../../a/b/c.jpg` and corrupt sidecar/quarantine entries. `isAllowedPath` is case-INSENSITIVE on macOS/Windows because the security check only needs a yes/no and the filesystem is. Both live in `pathAccess.ts`; `libraryMeta.ts` and `libraryHealth.ts` import `isWithin` rather than each keeping a copy.
- **An effect must not list state it also replaces.** `DedupeModal`'s compare-card fetch keyed off `fileInfos` while replacing it with a fresh object every run, so a path `files:getInfo` could not stat — a file deleted since the scan — re-triggered the effect forever, measured at ~2,700 IPC calls a second. Requested paths now live in a ref and `fileInfos` is out of the deps.
- **fast-glob is case-sensitive by default.** `dedupe.ts` passes `caseSensitiveMatch: false`; without it the lowercase `**/*.jpg` patterns missed every `IMG_0001.JPG` a camera produces, so the duplicate finder silently ignored files the slideshow was happily showing.
- `MediaFile`, `ExifData`, and `window.api` are ambient types in `src/vite-env.d.ts` — no imports needed in renderer code.
- **Keep setState updaters pure** (no setState inside another updater): StrictMode double-invokes updaters, which made arrow-key navigation skip a slide in dev until fixed.
- `blockhash-core` and `heic-decode` have no bundled types; minimal declarations live in `src/types/blockhash-core.d.ts` and `electron/heic-decode.d.ts`.
- `scanDirectory` skips dotfiles, collects per-directory errors (e.g. macOS `EPERM` on `Photos Library.photoslibrary`) into `errors`, and still returns the partial scan; the renderer surfaces the count in a toast.
- ESLint: flat config in `eslint.config.js`; `react-hooks/set-state-in-effect` is intentionally off (the slideshow resets per-slide state in effects), `no-explicit-any` off for the IPC boundary.
- `npm run build` requires the Electron binary; if `node_modules/electron/dist` is missing (npm `allow-scripts` blocking install scripts), run `node node_modules/electron/install.js`.

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Vite + Electron with hot reload |
| `npm run lint` | ESLint (flat config, `eslint.config.js`) |
| `npx tsc` | Type-check only |
| `npm test` | Unit tests (vitest) |
| `npm run test:smoke` | The built renderer over `file://` under the production CSP |
| `npm run test:e2e` | Launches the real app and drives it over CDP |
| `npm run test:folder -- <dir>` | The real app against a folder of your own photos |
| `npm run test:memory -- --app <path>` | Resident set of the packaged app (see **Memory**) |
| `npm run verify` | Type-check and bundle — no packaging (use this in a gate) |
| `npm run build:dir` | Type-check, bundle, and package to an `.app` with no DMG |
| `npm run build` | Type-check, bundle, and package with electron-builder |

**Don't run `npm run build` as a check.** Its last step builds a DMG, and
electron-builder has to *mount* that image to lay out its window — macOS then
auto-opens the mounted volume in a Finder window, on top of whatever the user
is doing. The test runs themselves are careful not to do this
(`PHOTO_SLAP_UNOBTRUSIVE=1`, below), so the packaging step was the one thing
still taking over the screen, and it is not what a gate is checking anyway:
`npm run verify` type-checks and bundles, `npm run build:dir` adds a packaged
`.app` without the DMG (what `test:smoke -- --app` needs), and `npm run build`
is for producing a release.

`test:smoke` and `test:e2e` launch the real app but set
`PHOTO_SLAP_UNOBTRUSIVE=1`, so no window appears and focus stays where it was
(see below). `test:memory` does take the screen, deliberately.
**No script touches the user's settings folder** (`scripts/testUserData.mjs`).
Every launch gets a throwaway folder through `PHOTO_SLAP_USER_DATA`, which
`electron/main.ts` applies before the settings store is created and before the
single-instance lock is taken — the lock lives in that folder, so a run also
no longer needs the user's own photo-slap closed, and cannot hand its fixture
to a window the user has open. Two earlier designs failed, in order. The
scripts restored the user's config from a `finally`, which a run killed
outright — or ended by Node for an unsettled top-level await, exit 13 — never
reaches; three hung e2e runs in a row erased a real config that way. Then the
backup moved to disk (`.test-run-backup`), restored by the next run: but a
session ended in the middle of an e2e, the run was killed, and the user's
photo-slap ran for a day on the shuffle launch's seed — shuffle on, 1.5s
slides — that nobody had chosen, while a backup days stale waited to be
restored over everything they had done since. Restoring is the wrong shape of
fix; not borrowing the folder is the right one. A packaged `.app` built
before the switch existed ignores it, so `test:smoke -- --app` and
`test:memory` must be pointed at a current build.
**A launch is shut down by signalling Electron's main process, not the whole
group** (`shutdownApp` in `scripts/e2e.mjs`), and the next launch waits for
every process to be gone rather than for the debug port to go quiet. A
quitting app stops answering the port well before it releases the port and
the single-instance lock, and on Electron 45 a group-wide SIGTERM also killed
the renderer and GPU helpers mid-quit — Electron then abandons the quit, and
a windowless app on macOS stays running by design. A stack sample of the
survivor showed an idle event loop and nothing stuck. ⌘Q, a logout and a
`kill` all signal the main process alone, so the installed app never sees it.
`test:smoke` takes an optional `-- --app <path>` to run against a packaged
`.app`, and CI runs it that way before publishing a release; `test:memory`
requires one, since dev-mode numbers mean nothing. Packaged
installers land in `release/<version>/` (macOS DMG, Windows NSIS — see
`electron-builder.json5`).

## Releasing

**"Push it" means cut a release, not just `git push`.** The app Eddy runs comes
from the Homebrew cask, so a commit that is pushed but not released never
reaches it. That happened: from v1.9.0 (Oct 27) to Nov 14, 24 commits sat
pushed and unreleased on `main` — including fixes he then went looking for in
the installed app, which was still exactly v1.9.0. A release is not done until
the tap serves it. Steps, in order:

1. **Gate green.** `npm run verify`, `npx vitest run`, then `npm run test:smoke`
   and `npm run test:e2e` in the background (they launch the app; it is
   single-instance). A change to the derive pipeline, or to anything else held
   in main, also gets `npm run test:memory` against a `build:dir` app, compared
   with the previous build in the same session — the figures move ~50MB
   between runs, so a lone number proves nothing.
2. **Bump the version.** `npm version minor --no-git-tag-version` for new
   features, `patch` for fixes only; it updates `package.json` and
   `package-lock.json` together. Skipping this is how the confusion above
   started: every local build since a tag reports the tag's version, so the
   version string alone cannot tell you what an app contains. Commit as
   `Release vX.Y.Z`, with the user-visible changes since the last tag
   (`git log vPREV..HEAD`) in the message.
3. **Tag and push both.** `git tag vX.Y.Z && git push origin main vX.Y.Z`. The
   tag runs `.github/workflows/release.yml`: unit tests, a build, the smoke
   test against the packaged app, then a GitHub Release carrying
   `photo-slap-Mac-X.Y.Z-Installer.dmg`.
4. **Watch it land.** `gh run watch` the Release run, then `gh release view
   vX.Y.Z` and check the DMG is attached. If the run fails, fix forward and
   tag a new patch version; never move a published tag.
5. **Update the tap.** [eddysant/homebrew-tap](https://github.com/eddysant/homebrew-tap)
   updates `Casks/photo-slap.rb` from the latest release on a daily schedule
   (06:27 UTC), so a release would otherwise wait up to a day. Dispatch it:
   `gh workflow run update-photo-slap-cask.yml -R eddysant/homebrew-tap`, and
   `gh run watch` that run. It refuses a release whose DMG asset is missing,
   which is why step 4 comes first. Then confirm on the tap's `main` that the
   cask's `version` is X.Y.Z and its `sha256` is the DMG's
   (`gh release download vX.Y.Z -p '*.dmg'` and `shasum -a 256`).
6. **Report** the version, the release URL and the tap commit. Upgrading the
   install on the Mac is the user's own step — `brew update && brew upgrade
   --cask photo-slap`, then clear the quarantine flag (the build is unsigned;
   see the README).

## Dependencies

**Kept current by Dependabot** (`.github/dependabot.yml`): every Monday, npm and GitHub Actions updates arrive as PRs. Minor and patch updates are grouped into one PR per ecosystem and merged by `.github/workflows/dependabot-merge.yml` once CI passes on that exact commit (`--match-head-commit`). It runs on `workflow_run` after CI rather than using GitHub's auto-merge, because `main` has no branch protection and auto-merge would have nothing to wait for. **Majors get a PR each and are not merged automatically:** CI on Linux runs type-check, lint, unit tests and the smoke test, but not the e2e, and a major is where the breaking change lives. Take one by checking out its branch and running the release gate (step 1 of **Releasing**), e2e included. A merged update does not reach the installed app until a release is cut.

Two majors have needed more than a version bump, and one is held back:

- **ESLint 10 no longer depends on `@eslint/js`**, which `eslint.config.js` imports, so it is a direct devDependency now. Its new recommended rule `no-useless-assignment` also flagged one initial value in `scripts/e2e.mjs`.
- **TypeScript is held at 6.0.x.** TypeScript 7 type-checks this project cleanly, but `typescript-eslint` declares support only below 6.1 and lint crashes outright under 7. Dependabot's TypeScript 7 PR will keep failing CI until `typescript-eslint` widens its range; that red PR is the reminder, so it is not ignored in the config.

**All settings persist through `electron-store` in the main process**, over the
`store:get` / `store:set` channels; the renderer never touches disk. The
no-repeat shuffle history, its seeds and the resume positions use the same
store, keyed by the sorted library roots plus the active media filter, and are
written on a debounce rather than on every slide.

**Test runs stay out of the way** (`PHOTO_SLAP_UNOBTRUSIVE=1`, read in
`electron/main.ts`). `test:smoke` and `test:e2e` launch the real app and take
minutes; a window seizing the screen and the keyboard in the middle of
someone's work is not a cost worth paying for a check they did not start. The
app claims no dock slot (on macOS that makes it an accessory, so it never
becomes the front application), the window is shown with `showInactive()`, and
it is parked at `-8000,-8000`.

It is **shown, not hidden**, and that distinction is the whole trick: a window
created with `show: false` gives Chromium no surface to composite, and the
star-wipe checks read interpolated `clip-path` values off real frames. Verified
rather than assumed — off-screen, the full e2e still reports "both slides
mounted during the wipe — 9/9 samples", "incoming clip-path interpolates — 9
distinct shapes", and a wipe timed at 677ms against 122ms, in line with the
688/111 measured on-screen. `test:memory` deliberately does not set it: its
figures are quoted against a 1200x800 @2x window, and changing what the
compositor is asked to do would make them incomparable to every number
already recorded.

## Testing

- `npm test` — Vitest unit tests in `tests/` (scanner, exact dedupe, similarity grouping, star polygon geometry, media URL encoding, path allowlist + traversal + symlink escapes, HEIF box-tree structure against synthetic files whose pixel data is deliberately garbage (so an `intact` verdict can only have been reached without a decode) including the one-byte truncation boundary, the grid-tile extent, and the health scan's fallback to the real decoder, and the deep scan finding the truncated JPEG and the rotten-payload HEIC that the shallow scan passes, remote token/throttle/upload budget, guest-upload filename sanitizing, playlist position maths including `resolvePosition`, shuffle order retention across a delete-and-restore, which files a failed trash reports, metadata pruning and metadata relocation (that a moved file keeps its favorite, tags, rating and culling decision, that a stale entry at the destination is cleared, and that it is demonstrably not the same thing as forgetting the file), what a quick-move reports when some of a batch would not move, how much of a file is worth reading for EXIF (the size bound, and a video excluded by kind rather than bulk), the sidecar write policy against a fake clock — debounce, coalescing, memory mode, the switch-away cancel and the switch-back flush — folder-watch diff/settle/stalled-copy recovery/acknowledge, the sidecar-directory cache (a sidecar it created, one deleted by hand, one that appeared from outside, and that a second open library is never a write target), the ISO-BMFF box walk for HEIC and for video (truncation, a missing index, the empty `free` box ffmpeg writes, the 64-bit size escape, and every "declines to judge" case), the EBML walk for `.webm`/`.mkv` (the variable-length size encoding including "unknown", an open-ended Segment and an open-ended Cluster, truncation at the top level and inside a Segment, a missing Tracks and a missing Cluster, and real `ffmpeg` output — ordinary, live-muxed and truncated — when ffmpeg is installed), that a derived-image cache entry is never readable half-written (and that a plain write really can be, so the guarantee is not vacuous), that a HEIC is decoded once across its sizes — a smaller variant cut from a larger, overlapping requests sharing a decode in either order, the window before a variant reaches the disk, a restart, an evicted source, an edited file, and the stated limit that a thumbnail made first does not spare the slide its decode — against an injected decoder that counts, since how often the expensive step runs is the whole claim, health-scan progress, cancellation and resuming (that a second pass skips the decode rather than merely counting it, that it still reports what the first pass found, that an edited file is decoded again, that a cancelled pass keeps what it managed, and that a shallow scan neither fills the cache nor reads it), the stamped cache the date and hash caches share (a value answered only for the file as it was, a hit that does not dirty a fresh entry, the cap, a version that retires everything, a corrupt file read as empty, many save requests making one write), date lookup against a reader that records what it was asked (a file read once, "no date" remembered and "could not read" not, an edited file read again, a video never read), which hashes are still good and that one cannot be stored for a path outside the opened folders or vouched for by a stamp taken after the fact, that the grouping sees the same list whatever was cached, which duplicate pairs a re-scan may skip and the stamp that makes an edited file a fresh question, the media/favourite/tag filters and the name-then-date sort the derive starts from, and thirteen drift guards that read source: shortcuts-vs-handler, menu-items-vs-handlers, the duplicate review consulting the history in both places a pair can come up and persisting every answer it records, no hook object in the keydown/`menu:action` dependency arrays, every `onRestored` call naming why it fired, the single `librarySave` call site, App handing the storage setting to the hook that owns it, the date lookup staying behind `needsDateLookup`, neither quick-move path going through the delete path that forgets metadata, the EXIF handler consulting its size guard before reading a file whole, the deriver being handed the gated HEIC decoder rather than one of its own, `files:getDates` going through the remembered dates, and the duplicate scan asking the hash cache before it hashes and storing from both places a hash is made). Config lives in `vitest.config.ts`, deliberately separate from `vite.config.ts` so the electron plugin doesn't launch during tests.
- **Hook tests run under jsdom**, opted into per file with `// @vitest-environment jsdom` so everything else stays in the fast node environment. The rest of the suite follows "extract the pure core and test that" (`resolvePosition`, `trashFiles`, `createSidecarSaver`), which cannot reach effects, cleanup, dependency arrays or StrictMode double-invocation — and that is exactly where this codebase's bugs have lived. `tests/useLibraryMeta.test.tsx`, `tests/useSlidePosition.test.tsx`, `tests/useToast.test.tsx`, `tests/useShuffleCycle.test.tsx`, `tests/usePlayableList.test.tsx`, `tests/useSlideNavigation.test.tsx`, `tests/useVideoElement.test.tsx` and `tests/useSlideDecorations.test.tsx` cover the wiring: that the storage mode reaches the saver before anything can edit, that roots travel with the edit, that quitting flushes, that a load does not eat an edit, that a pin survives from the caller that makes it to the derive that consumes it, what re-derives the playable list and what must not, that a slow date lookup landing after the settings moved on is discarded, that a guest's pick survives a re-order and takes precedence over a reshuffle, that culling stops a running show, that the blurred video is driven when it mounts rather than left behind, that a re-sort does not restart the clip on screen, that a re-derive leaving the same photo on screen does not restart its Ken Burns pan and a late EXIF read does not land on the next slide, and that the objects these hooks return keep their identity — the one that was not memoized had already turned the derive into a render loop, and nothing but a hook test could see it. Three of them fail if the two saver effects are split apart again, which no source-reading guard could catch.
- `npm run test:smoke` — `scripts/smoke-packaged.mjs` exercises the **shipped** configuration: the built renderer over `file://` with the production CSP, rather than the Vite dev server the e2e uses. Asserts the page loads from `file://`, React mounts, stylesheets apply, **both** bundled fonts resolve, media:// still serves and still 403s, and that the load produced no CSP violations, uncaught exceptions, or error-level console output. `-- --app <path>` points it at a real `.app` so asar packaging is covered too; CI runs it that way in `release.yml` (before publishing) and bare in `ci.yml` under `xvfb-run`. It found a blocked Google Fonts `@import` for Inter on its first run — a regression that had shipped in 1.6.0 and was invisible to every other test.
- `npm run test:e2e` — `scripts/e2e.mjs` generates an image fixture (deterministic mtimes; the HEIC sample is produced locally with `sips` on macOS and only falls back to a download — the remote one 404'd once and took the HEIC checks with it silently, which no failing test reported), seeds the star-wipe setting (in a throwaway settings folder — see above), launches the real app with `PHOTO_SLAP_DIR` + `PHOTO_SLAP_DEBUG_PORT`, and asserts over CDP: media:// serving + 403 allowlist (including a file and a directory symlinked out of the opened folder), HEIC transcode, star-wipe clip-path interpolation, date sorting, zoom/pan, and the full dedupe review flow. It then **relaunches** against a second fixture (the app is single-instance) containing a deliberately corrupt `2-broken.mp4`, to prove the slideshow advances past media it cannot decode, that deleting keeps your place rather than resetting to slide 1, that Undo restores the file without it ever reaching the Trash, and that `?` opens the shortcut list. A **third** launch, against eight healthy images with `isShuffle` seeded on, then deletes three times back to back inside the undo window and undoes the last one — the shuffle-plus-restore case the single name-sorted delete could never catch, and the one that was actually broken in 1.8.1. A **fifth** launch holds one healthy photo and one with 60% of its scan data cut off — a file that reports its full dimensions and looks perfectly healthy until something decodes it — and drives the deep-scan checkbox in the real health panel, because a unit test can call the scanner directly but only this shows the flag surviving the checkbox, the preload bridge and the IPC boundary. That launch runs two deep scans, so it also proves the **resume**: the second one reports that it reused the first one's decodes, and still lists the truncated photo from a remembered failure. Keyed on `Deep scan:` rather than a whole sentence — the first version matched the literal "every photo was decoded" and reported "the panel never reported a deep scan" for a panel that had just reported one, in the exact wording the resume introduced. Gate one also seeds a quick-move target inside the fixture, hearts the slide on screen and presses `1`, then reads the sidecar from disk: the moved photo's favorite has to be there under its new path. A promise about someone's metadata is worth no more than the filesystem check, and this is the one the bug would have failed — the move itself always worked. A **fourth** launch seeds `metadataStorage: 'memory'`, hearts a photo and reads the fixture directory to prove no `.photo-slap.json` appears, then flips the control in the real options panel and proves the file arrives carrying the favorite made while in memory — a promise about someone's folders is only worth the filesystem check. A **sixth** launch makes its fixture directory read-only *during the undo window* — after the delete's own check has passed — so `shell.trashItem` fails for real rather than through a stub, and proves a refused delete leaves the viewer where it was and says what happened. With the folder still read-only it then presses Delete again and requires the refusal within a second, the photo never leaving the show and no "Deleted" ever shown; and it deletes a photo locked with `chflags uchg`, requires "locked" and "Unlock and Trash", clicks it, and reads the directory until the file is gone; it reads the filename on screen rather than the counter, because the list is the same length again either way. It also waits for the list before reading either: the notice and the restored file are two separate updates, and reading the counter in the tick the toast first appeared lost that race once in a gate — the single-read mistake this same check had already made about the toast. Takes neither the screen nor the keyboard, and runs alongside an open photo-slap. The duplicate review in gate one also asks the hash cache about the files that survived it: the worker's batch message, the preload bridge, the handler and the allowlist are only ever together here. Like every script, it runs on a settings folder of its own and never touches the user's: a check the user did not start should leave nothing behind in their app directory. **Every seed states the settings its checks depend on**, rather than leaving
them to the default. Each seed replaces the whole config, so an absent key does
currently come out right — but the remote check *toggles* the phone-remote
checkbox, and from `remoteEnabled: true` the click would stop the server and
the check would wait for a URL that never arrives. A precondition that holds
only because a default happens to agree with it is not pinned. Gotcha: the very
first slide mounts before settings hydrate, so transition assertions need one
warm-up slide change.
- `npm run test:folder -- <dir>` — `scripts/check-folder.mjs` drives the real
  app against a folder of **your own** photos: the scan against a recursive
  walk of the directory, that every photo slide painted and did so through a
  `?w=` variant, real EXIF and date-taken, that a video is answered "no EXIF"
  without being read, `media://` serving and still 403ing, grid thumbnails,
  and a deep health scan over the lot. Deliberately **not** in `npm test` or
  the gate: it needs a folder only you have, and its numbers depend on what is
  in it. What it buys over a fixture is everything a fixture is not — real
  EXIF and real photos carrying none at all, camera-resolution files,
  multi-gigabyte videos, folders nested several deep, non-media alongside. Its
  first run found the unbounded EXIF fallback above. It edits no metadata and
  checks on the way out that it wrote nothing into the folder, and like the
  other scripts it never touches the user's own settings. Three traps it was written into,
  all of which it fell into first:
  - **A check must not depend on what the folder happens to hold.** The first
    version walked the first five slides and asserted each painted an `img`.
    It passed on a photo-heavy folder and failed on the *same* folder a day
    later, once videos outnumbered photos — a video slide has no
    `img.media-element` and is not a paint failure. It jumps to photo slides
    by name now, and says so when a folder holds none.
  - **The behaviour under test cannot also be evidence against it.** The
    allowlist check fetches a forbidden path on purpose, and Chromium logs
    that 403 as a failed resource load, which the console-cleanliness check
    then counted as dirt.
  - **`?w=` caps the longest side**, so a portrait photo correctly comes back
    192x256 for `?w=256`. Asserting the width was 256 called a right answer
    wrong.
  - **And three more, all found by pointing it at real camera files** rather
    than at a folder of downloads: a folder holding nothing but media made
    "non-media files were ignored" false for a correct scan; the `src` was
    sliced to 140 characters before being searched for `?w=`, so the verdict
    depended on how long the folder's path happened to be; and the range
    request was asked of whichever file came first, which for a HEIC is one
    that is always transcoded and so never served as its own bytes. The run
    also aborted outright on an unguarded `createImageBitmap`, taking every
    later check with it — the decode is the thing under test, so its failure
    has to be reported, not thrown.
  - **It was measuring a different photo from the one it named.** The grid is
    virtualized, so a cell for the wanted file is usually not rendered; the
    DOM hunt for one found nothing, fell back to Escape, and then measured
    whichever slide happened to be on screen — reporting those pixels under
    the wanted file's name. A camera HEIC that paints in 200ms was recorded as
    a 0x0 paint failure that way, and the giveaway was the dimensions
    belonging to a different file in the same folder. It narrows the grid by
    filename first so the cell exists, and a slide now only counts when the
    file on screen is the one asked for — which is what then exposed the
    second half of the same bug: polling for "an image with pixels" matched
    the **outgoing** slide, still mounted and already painted, so every
    measurement landed one slide behind and each file was reported with its
    predecessor's dimensions. It waits for the wanted file to be the one on
    screen before waiting for it to paint. And a fixed 1.6s sleep cannot tell
    "not yet" from "never", so it polls to a 25s budget and reports how long
    each slide took.
  - What that run bought, beyond the fixes above: the first real EXIF this
    app has ever been checked against (a Canon EOS 40D, an iPhone 11 Pro Max
    and an iPhone 13 Pro Max), the EXIF size bound demonstrated against two
    real 290MB and 453MB camera clips rather than an 8MB fixture, and — from
    reading the code while chasing those false alarms — the derived-image
    cache race above. Worth recording that three of this script's four
    findings were defects in the script: a real-folder check earns its keep,
    but its own verdicts need the same scepticism as the app's.

## Improvement ideas (not yet done)

1. **Code signing & notarization** — builds are unsigned; Gatekeeper blocks them on other Macs, and it's what blocks true self-installing auto-update (Squirrel requires a signature).
2. **What is left in `App.tsx` is the viewer, and extracting more of it would be moving code.** The engine is hooks and tested. Going through the small effects that had no coverage but e2e turned up two real bugs and they are fixed — the per-slide EXIF and Ken Burns pick (now `useSlideDecorations`) and quick-move throwing away the metadata of a file that still exists — but the rest genuinely is relocation:
   - **The photo-frame date fetch** is already keyed by path and guarded by a ref, so neither the staleness nor the re-fetch that the per-slide effect had is reachable. Its `frameDates` map grows by one entry per slide and is never reset when a folder is closed, which is bounded by the library size and so is not the leak it looks like.
   - **The auto-hiding controls** used to stay up for good if the pointer left them without moving again (the 3s timer declined to fire while over them and scheduled no replacement). Fixed: leaving restarts the countdown, and the e2e checks it with no further mouse movement.
   - **The rest is JSX, the modal flags and the settings fan-out.** A hook around those would have the same dependencies, the same effects and no new seam for a test to reach — which is what the earlier splits were for, and what these would not be.
3. **Conditional requests for derived images** — untested, and to be measured before anything is built on it: derived images are sent `no-cache` with no `ETag`, so each request for a variant is a full body from main. Whether Chromium sends conditional requests to a custom scheme at all is not known.
