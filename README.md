# Ui: image-to-video animation editor

A browser-based editor that turns a set of images into a short animated video. Arrange scenes, add captions, transitions and background music, preview the result, and export a video file. Everything runs locally in the browser; there is no backend.

Built with React 19, TypeScript and Vite.

## Features

- **Scenes:** add images by upload or drag-and-drop. Reorder them by dragging (or Alt+←/→), duplicate them, or delete them.
- **Captions:** each scene has its own caption, shown at the top, middle or bottom.
- **Transitions:** Cut, Crossfade, Slide, Zoom, Wipe or Dip to black, with an adjustable length. There is a project-wide default, and any scene can override it.
- **Motion styles:** Cinematic, Dynamic, Dreamy or Parallax movement applied to every scene.
- **Aspect ratios:** 16:9, 1:1 and 9:16.
- **Background music:** upload an audio track and set its volume. It plays with the preview and is mixed into the export.
- **Video export:** scenes are drawn to a canvas and recorded with `MediaRecorder`, then downloaded as MP4 or WebM depending on what the browser supports.
- **Undo / redo:** covers every project edit (Ctrl/⌘+Z, Ctrl/⌘+Shift+Z or Ctrl+Y).
- **Autosave:** the project, including its images and music, is saved in the browser (IndexedDB), so it survives a page refresh.

## Getting started

You need Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev
```

Then open http://localhost:5173/. To open it from another device on your network, run `npm run dev -- --host` and use the "Network" address it prints.

## Scripts

| Command           | What it does                                     |
| ----------------- | ------------------------------------------------ |
| `npm run dev`     | Start the dev server with hot reload             |
| `npm run build`   | Type-check and build for production into `dist/` |
| `npm run preview` | Serve the production build locally               |
| `npm run lint`    | Run ESLint                                       |

## Project structure

```
src/
  App.tsx           Editor UI and state: scenes, settings, preview, undo/redo, autosave
  exportVideo.ts    Canvas renderer and MediaRecorder export (transitions, captions, music)
  projectStore.ts   Saving and loading the project in IndexedDB, plus a localStorage draft
  index.css         Editor styles and preview transition animations
  main.tsx          App entry point
```

## Notes and limitations

- Projects are saved per browser and per address (for example, `localhost` and a network IP each keep their own project). Clearing site data deletes the project, and there is no sync between devices.
- Video export needs `MediaRecorder` and `canvas.captureStream`. It has been tested in Chromium; Firefox and Safari are untested.
- Drag-to-reorder uses native HTML drag and drop, which doesn't work on touch screens. Use Alt+←/→ instead.
