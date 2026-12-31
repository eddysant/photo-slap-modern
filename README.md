# photo-slap

**A slideshow for the photos and videos on your Mac — and the tool that finally gets that folder under control.**

Point it at a folder and it plays a full-screen show with a retro pixel look. Then use it to tidy up: clear out duplicates, see what is filling your drive, check for damaged files, and tag and cull as you go.

![The slideshow](docs/screenshots/slideshow.jpg)

```bash
brew tap eddysant/tap
brew install --cask photo-slap
```

Then see [first launch](#first-launch) — the app is not signed, so macOS needs telling once that it is safe.

By [Eddy Sant](https://github.com/eddysant), built with AI assistance.

---

## Watch

Open a folder from the start screen, drag one onto the window, or run `photo-slap ~/Pictures/Holiday`. The show starts at once and keeps going: photos on a timer, videos played through.

- **Eleven transitions** — Fade, Slide, Zoom, Flip, Star Wipe, Iris, Venetian Blinds, CRT Power-On, CRT Power-Off and VHS Glitch, or **Surprise Me** for a different one every time. Each can run at four speeds.
- **Shuffle that never repeats** until you have seen everything, and remembers where it got to between launches.
- **Zoom to subject** finds the person, pet or thing a photo is of and slowly moves in on it. It runs entirely on your Mac. Turn it on in Options.
- **Upscale small photos** fills the window with a sharper copy of a low-resolution photo. It runs on your Mac's graphics processor and never changes your files. The extra detail is a guess, so very small faces can look slightly drawn. Turn it on in Options.
- **Upscale small videos** sharpens a low-resolution video as it plays, up to four times its size. It adds no detail that isn't there, and if your Mac can't keep up the video simply plays as it is. Turn it on in Options.
- **A small double arrow** in the top left corner means that the photo or video on screen is upscaled. **Show an icon when upscaled**, in Options, switches it off.
- **Ken Burns** pan and zoom, **zoom in** with the scroll wheel or a pinch, and a **camera details** overlay.
- **On This Day** plays the photos and videos from around today's date in past years, and says how long ago each one was. Turn it on in Options.
- **Fills the space** around a photo with a blurred copy of it, or its own colour, instead of black bars.
- **New photos join the show** as you copy or sync them into the folder — no need to reopen it.
- **An unplugged drive pauses the show** instead of emptying it. Plug it back in and the show picks up where it was.
- iPhone **HEIC** photos and **.mov** videos just work.

![Transitions: star wipe, iris and CRT](docs/screenshots/transitions.jpg)

## Find and clear duplicates

**Find Duplicates** looks for copies across everything you have open, from byte-for-byte identical files to photos that only look the same — a resized copy, a re-save from a messaging app, one that was cropped, straightened, turned or mirrored, a burst of near-identical shots.

- **Identical copies** are cleared in one step: keep one of each, trash the rest. Choose which folder's copies win.
- **Similar photos** come a page of groups at a time, with the best one in each group already kept — most pixels, then largest file. Click only where you disagree, then press Enter.
- **Choose how close a match has to be** with a slider, from identical files to shots of the same scene. Move it on the results and the groups change as you go, without another scan.
- **Undo for seven seconds** after every page, and a re-scan never asks about something you have already answered.
- **Stop whenever you like.** Close the window or quit, and **Continue Last Review** takes you back to the same page, with your picks, without scanning again.
- **Built for big libraries.** Photos already checked are remembered, so scanning 50,000 photos again takes about a minute, or a few on the loosest setting.
- Everything goes to the **Trash**, never deleted outright.

![Reviewing similar photos a page at a time](docs/screenshots/duplicates.jpg)

## Find the bad shots

**Find Bad Shots** looks for blurry photos, ones that came out black or empty, and screenshots, and shows them a page at a time, likeliest first. Soft focus can be on purpose, so nothing is marked for you: click what should go and press Enter. It goes to the Trash, with seven seconds to undo, and what you leave is not suggested again.

It is in **Options › Library tools**. Each photo is looked at once and remembered, so you can stop part-way and carry on another day.

## See where your space went

**Space Report** shows what is filling the drive: photos against videos, the biggest folders and file types, and the largest files, each with **Play** to look at it and **Reveal** to find it in Finder. It also says how much is sitting in the drive's Trash — deleted files take up space until the Trash is emptied. It only reads file sizes; nothing is opened or changed.

![Space report](docs/screenshots/space.jpg)

## Organize as you go

- **Favorite** with `H`, **tag** with `T`, rate from 1 to 5 stars.
- **Culling mode** for working through a shoot: `K` to keep, `X` to reject, nothing deleted.
- **Quick-move** a photo into one of three folders with `1`, `2` or `3` — seven seconds to **Undo** (`⌘Z`) if it went to the wrong one.
- **Grid view** (`G`) with filters for favorites, tags, ratings and decisions, batch actions on a selection, and **Jump to** any month in a large library.
- **Search by what's in a photo.** Turn it on in Options, then type what you are looking for in the grid: `dog`, `beach`, `birthday cake`, `kids in the snow`. It knows some 80 things people do (`sports`, `pool`, `cooking`, `kids playing soccer`), all listed in the menu beside the box. Descriptions come back likeliest first, with some wrong guesses further down. Turning it on downloads what it needs, 35 MB, once. Your Mac does the looking, in the background, and only once for each photo.
- **Search by who's in a photo.** Turn on **People** in Options, under Library tools (a 19 MB download, once). It finds the faces in your photos and puts the ones that are the same person together. Give each a name, and the grid's search takes `Dad`, `Dad and Zoe`, or `Dad swimming` if the search above is on too. If it finds somebody as two people, give both the same name. If it gets one wrong, open the person, click the photo and press **Not Dad**. Faces and names stay on your Mac, in the app's own folder and never beside your photos, and **Forget everyone** deletes them all. It can take relatives who look alike, or a child years apart, for the wrong person.
- **Search by where and when.** Turn on **Search by place and date** in Options, and the grid takes `Toronto`, `London Ontario`, `Mexico 2019`, `July 4`, `last summer`, `since 2020`, or all of it at once: `Dad beach Mexico 2019`. It knows 170,000 towns, their regions and countries, and the menu beside the box lists the ones your photos are from. A name that is also a word needs an "in": `in Orange`. Nothing is downloaded and no location leaves your Mac. It can only know what the file says: photos from a camera without GPS, or sent through most messaging apps, have no place in them, and Options says how many do. A video goes by the date of its file.
- **Search in videos too.** Turn it on in Options, under the first two of those. It looks at a moment every five seconds, up to twenty of them in a long video, so it can miss what is only there briefly. The grid then shows a picture of each video instead of a film icon. A short clip takes a second or two, and photos are looked at first.
- **Play what you found.** Press **Play these** in the grid and the slideshow holds to it: `Dad and Zoe`, `beach`, five stars, whatever the search and filters are showing. New photos that match join in while it runs. Its name shows with the controls; press that to go back to everything. It lasts until you quit or open another folder; with **Resume search at launch** on, it carries on the next time you open the app.
- **Delete** moves to the Trash with seven seconds to **Undo** (`⌘Z`). A locked file says so at once, with **Unlock and Trash**.

Favorites and tags are saved in a small hidden file beside your photos, so they travel with the folder. If you would rather nothing was written to your folders, choose **Options › Save tags & favorites › This session only**.

![Grid view](docs/screenshots/grid.jpg)

## Check your library's health

**Library Health** finds photos and videos that are damaged, unreadable, suspiciously tiny or missing a date, and moves the broken ones to a quarantine folder you can restore from. A **deep scan** reads every photo in full for damage a quick check would miss. If the library's drive is unplugged during a scan, it says so rather than calling your photos damaged.

## Convert and tidy with mediate

**Clean Up with mediate** hands the open folder to [mediate](https://github.com/eddysant/mediate), a separate command-line tool that converts photos to lossless WebP and videos to MP4 and tidies file names. Install it first:

```bash
brew install eddysant/tap/mediate
```

Then open **Options › Library tools › Clean Up with mediate** and choose what to do. photo-slap closes and Terminal opens, shows what would change, and asks before doing anything. Your favorites, tags and ratings stay with their files, and files you rejected can be left out of converting. Afterwards it offers to open photo-slap again. Photos that were only renamed do not have to be looked at again for search, people or duplicates; converted ones do.

If you ran mediate 0.26 or older on this library, run `mediate <folder> --repair-marks` first, with photo-slap closed. Those versions left favorites and tags on the old file names.

## Show it off

- **Photo frame** (`P`) adds a clock and the date the photo was taken. Turn on **Reopen last folder at launch** and **Auto-play on open**, add photo-slap to your login items, and a spare screen becomes a photo frame. **Resume search at launch** keeps it on one search, such as `Dad and Zoe`, through restarts. If your photos are on an external drive that mounts after login, it waits for the drive and starts the show when it appears.
- **Send to Display** puts the show full screen on a TV or second monitor. For AirPlay, mirror to the TV as a separate display first (Control Center › Screen Mirroring), then send the show to it.
- **Phone remote and party mode** — scan a QR code and your phone becomes a remote. Guests can send reactions, pick what plays next and add their own photos to the show.
- **Presets** set it all up in one click: Photo Frame, Party, Culling or TV.
- **Bigger controls** for a TV across the room, or smaller ones out of the way: **Options › Controls size**.

## Keyboard

Press `?` in the app for the full list.

| | |
|---|---|
| `←` `→` | Previous / next |
| `Space` | Play / pause |
| `G` · `P` · `T` | Grid · photo frame · tags |
| `H` | Favorite |
| `K` `Enter` · `X` | Keep · reject (culling) |
| `1`–`3` | Quick-move to folder |
| `Delete` | Move to Trash |
| `⌘Z` | Undo the last delete or quick-move |
| `F` | Show in Finder |
| `Esc` | Close |

## First launch

photo-slap is not signed with an Apple developer certificate, so macOS says it is *"damaged and can't be opened"*. It is not. After installing, run this once:

```bash
xattr -dr com.apple.quarantine /Applications/photo-slap.app
```

You will need to run it again after each upgrade.

To upgrade:

```bash
brew update && brew upgrade --cask photo-slap
```

Requires a Mac with Apple silicon.

## Questions

**Does it upload anything?** No. Everything stays on your Mac; the only thing it fetches is a check for new versions. The phone remote works over your own Wi-Fi.

**Will it change my photos?** Only when you ask it to — moving a photo to the Trash or into a folder. It never edits a photo, and never deletes anything outright.

**Something went wrong — where do I look?** **photo-slap › Show Log File** opens the app's log. It records why things failed (for example, why the Trash refused a file) without any of your file names or folders, so it is safe to share.

**Which files does it show?** Photos: JPEG, PNG, WebP, GIF, BMP, HEIC, AVIF, TIFF. Videos: MP4, M4V, MOV, MKV, WebM, OGG. Not camera RAW files.

## For developers

```bash
npm install
npm run dev
```

[AGENTS.md](AGENTS.md) covers the architecture, the design decisions behind it, and how it is tested.
