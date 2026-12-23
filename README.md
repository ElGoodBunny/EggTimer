# Retro Egg Timer

A small pixel-style egg timer for fun. Pick your egg, watch the clip, get a ding when it is done.

| Egg         | Time  |
|-------------|-------|
| Soft boiled | 3 min |
| Hard boiled | 8 min |
| Fried       | 5 min |
| Scrambled   | 7 min |

## Run it

Plain HTML, CSS and JavaScript, nothing to install. Open `index.html` in a browser, or serve the folder:

```sh
python3 -m http.server
```

and go to <http://localhost:8000>.

## Good to know

- A running or paused timer survives a reload.
- The timer keeps correct time in a background tab. While it runs, the screen is kept on so the ding comes on time (in browsers that support the Screen Wake Lock API, over HTTPS or on localhost). If the device goes to sleep anyway, the ding comes when it wakes up.
- A finished timer still rings after a reload, but not if it ended more than 30 minutes ago.
- `Esc` goes back one step (and cancels a running timer).
- The times are set in the `EGGS` list at the top of `script.js`.

### Test hook

`index.html?seconds=4` makes every egg take 4 seconds, and snooze takes the same (at most 60 seconds). Handy for clicking through the whole flow.

## Credits

- Font: [Pixelify Sans](https://github.com/eifetx/Pixelify-Sans), Copyright 2021 The Pixelify Sans Project Authors, SIL Open Font License 1.1 (see `assets/fonts/OFL.txt`).
- Digits: [Jersey 10](https://github.com/scfried/soft-type-jersey), Copyright 2023 The Soft Type Project Authors, SIL Open Font License 1.1 (see `assets/fonts/OFL-Jersey10.txt`). The file contains only the digits 0-9.
- The animated clips (including SpongeBob) are third-party clips used just for fun. They belong to their respective owners and are not covered by any license here.
