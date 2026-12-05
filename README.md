# Design Bazaar

Create, validate and export design systems. Start from a business brief or an image, refine colors, typography, spacing, radius, neutral or primary-tinted elevation shadows, motion, layout and 17 component specs, check them against WCAG 2.2 AA, and download a Markdown spec plus token files (CSS, SCSS, Tailwind, TypeScript, W3C DTCG JSON) for React, Angular or any modern UI stack.

No framework, no dependencies, no build step needed to run it: the whole app is one `index.html`.

## Run it

**Quickest:** double-click `index.html` to open it in Chrome, Edge, Firefox or Safari.

**Recommended (local web server):**

```bash
# Python (already on most machines)
python3 -m http.server 8080
# or Node
npx serve .
```

Then open http://localhost:8080.

## Where your work is saved

- Design systems are saved in the browser's `localStorage`, per browser and per address. `file://…/index.html` and `http://localhost:8080` count as different addresses, so pick one and stick with it.
- Use **Back up workspace** on the home page to download all systems as a JSON file, and **Import** to restore them in another browser or machine.
- When the page runs as a published Claude artifact, it saves to the viewer's Claude account instead; outside Claude this simply falls back to `localStorage`.

## Project structure

```
index.html          Built app: open this. Generated, do not edit by hand.
build.py            Joins the files in src/ into index.html.
src/core.js         Logic: color math (OKLCH, WCAG contrast), tokens, validation,
                    theme suggestions, image color extraction, exporters, ZIP writer.
src/ui.js           Screens, state, storage, events, animations.
src/shell.css       App shell (Carbon-inspired layout, dark/light themes, motion).
src/components.css  The generated design system's component styles (.dsb-*).
```

## Edit and rebuild

1. Change files in `src/`.
2. Run `python3 build.py` (Python 3.8+, no packages needed).
3. Refresh the browser.

`src/core.js` has no DOM code, so it can be tested in Node:

```bash
node -e "const C=require('./src/core.js'); const s=C.defaultSystem('Test'); const T=C.buildTokens(s); console.log(C.validate(s,T).counts)"
```

## Deploy

It is a static site: upload `index.html` to GitHub Pages, Netlify, Vercel, S3 or any web server.

For GitHub Pages: push the repo, then Settings → Pages → Deploy from branch → `main` / root.

## Notes

- Internet is only needed for Google Fonts (IBM Plex and the fonts you pick). Offline, it falls back to system fonts and everything else still works.
- Uploaded images are processed in the browser and never sent anywhere.
