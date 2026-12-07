# DAWble

DAWble is a digital audio workstation (DAW) that runs in the browser. Several people can edit the same project at the same time, and each of them hears it on their own speakers. There is nothing to install and no account to create.

You can try it at https://dawble.studio, or open the demo project at https://dawble.studio/demo.

![DAWble with the demo project open](public/home/studio.png)

## What you can do with it

- Build drum patterns in the Sequencer, then write melodies, chords and bass lines in the Piano Roll.
- Arrange patterns, audio clips and automation clips into a song in the Arrangement.
- Mix in a Mixer with a master and 16 insert tracks, sends, and effects on every track: EQ, compressor, reverb, delay, saturation and a clipper. Each effect shows a picture of what it is doing, and you can edit it by dragging the picture.
- Use the built-in instruments: drums (kick, snare, clap, hats, tom, rim, shaker, crash), an 808, keys, an organ, a subtractive synth, an FM synth, a pluck and a pad. There is also a sampler for your own sounds, and a starter kit.
- Invite someone with a private link and edit together. You see each other's pointers and selections, and notes or clips your partner is dragging are locked until they let go. Each person has their own undo, which never takes back someone else's work.
- Turn on Play together to share play, pause, stop and the playhead with your partner.
- Export the song or a pattern as a WAV file, as stems (one WAV per channel in a zip) or as MIDI. Save the whole project, samples included, as a `.dawble` file.

![Two people editing one project](public/home/together-side-by-side.png)

![Mixer](public/home/mixer.png)

## How it works

- **Front end:** React 19, TypeScript and Vite. The Piano Roll and Arrangement are drawn on canvas.
- **Collaboration:** the project is a Yjs document (a CRDT), so edits made at the same time, or made offline, merge without a server deciding the order. Each browser keeps a copy in IndexedDB.
- **Server:** a Cloudflare Worker, with one Durable Object per project. The Durable Object relays edits, checks and repairs anything invalid, saves to SQLite and keeps hourly backups. It hibernates between edits, so an idle project isn't kept running. The site itself is served by Cloudflare Pages.
- **Audio:** Web Audio. A look-ahead scheduler books notes slightly ahead of time, so playback stays steady while the project changes underneath it. The compressor, the master limiter and the level meters run in an AudioWorklet. Exports are rendered offline with the same mixer.

## Running it locally

You need Node.js (it is developed on version 22) and npm.

```sh
npm install
```

The Worker signs session tokens with a secret. For local development, create a file called `.dev.vars` in the project folder with any long random string:

```
TOKEN_SECRET=replace-with-a-long-random-string
```

Then start the app and the local Worker together:

```sh
npm run dev
```

It runs at http://127.0.0.1:5174.

### Tests

| Command | What it runs |
|---|---|
| `npm test` | Unit tests (Vitest), including a fuzz test of three peers editing at once |
| `npm run test:server` | Server tests inside the Workers runtime |
| `npm run test:e2e` | Browser tests (Playwright), including two-producer sessions |
| `npm run typecheck` | Type checks for the app and the Worker |
| `npm run lint` | ESLint |

The browser tests use your installed Chrome.

## Project structure

```
shared/   the project model, used by both the browser and the server: types, edit commands,
          validation and repair, per-person undo, presence
src/      the app: editors (app/), audio engine and effects (audio/), collaboration (collab/),
          samples, file import and export (io/), and shared UI controls (ui/)
worker/   the Cloudflare Worker and the Durable Object for each project
tests/    browser tests (e2e/) and checks on the UI's colours and wording (unit/)
scripts/  build and deploy helpers for Cloudflare Pages
```

## License

This repository has no license. You are welcome to read the code, but all rights are reserved.
