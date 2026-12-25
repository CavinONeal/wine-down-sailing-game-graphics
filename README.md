# wine-down-sailing-game-graphics

A real-time 3D version of the Wine Down Sailing "Pensacola Bay sailing" browser game, built with WebGL2 and three.js. There is no build step.

## Run it

```
npm start        # or any static web server
```

Then open http://localhost:8000. Opening `index.html` directly from disk won't work, because browsers block JavaScript modules there.

## Layout

- `index.html`, `game.css`: menu, on-screen instruments, logbook
- `js/bay.js`: the chart: land, depths, buoys, the 21 stops and their text
- `js/game.js`: sailing rules, scoring, races, the captain's autopilot
- `js/main.js`: render loop, camera, input, menu
- `js/ocean.js`, `js/sky.js`, `js/world.js`, `js/boat.js`, `js/shapes.js`: graphics
- `js/audio.js`: synthesised sound
- `vendor/`: three.js 0.186.0 (MIT, see `vendor/LICENSE-three.txt`)
- `tests/logic.mjs`: `npm test` sails four captain's tours and a race without graphics, and prints the results
- `tests/screenshot.cjs`: takes screenshots with Playwright

Useful URL options: `?q=low|mid|high`, `&time=`, `&wind=`, `&scale=`.
