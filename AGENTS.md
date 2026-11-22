This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md

## This project

Hebiebi: an unofficial WaniKani client. iOS first; Android should keep working but isn't shipped.

- Toolchain: Bun 1.4.4 + Node 22 via `mise.toml`. Use `bunx expo install` for packages.
- `src/lib/wanikani/` holds the API v2 client (revision 20170710) and its types. Auth is a personal
  access token only (WaniKani forbids anything else for third-party apps). The app name must not
  include "WaniKani".
- `src/lib/review/` holds the review engine, as pure functions with unit tests (`bun test`).
  `answer-checker.ts` grades answers; `session.ts` is the queue; `submissions.ts` persists reviews
  until WaniKani accepts them. Post exactly one review per item, once all of its parts are right,
  with the incorrect counts added up. `use-review-session.tsx` holds the live session in a
  provider above the navigator, so closing the review screen minimises it rather than ending it.
- UI: native chrome (NativeTabs, the native Stack header and `Stack.Toolbar`) plus `@expo/ui`
  universal components for forms, which are SwiftUI on iOS and Compose on Android. The review
  screen is custom RN. The theme is monochrome (`src/theme`), light or dark by the phone or by the choice in Settings
  (`src/lib/appearance.ts`). Today and Levels share a practice-paper look (`src/components/paper.tsx`). The only hues are the
  correct/incorrect answer states and WaniKani's item-type colours (`TYPE_COLORS`): small dots and
  tints where you browse, and the review answer before grading (a faint tint for a meaning, a
  stronger one for a reading, WaniKani's light/dark cue), washed over the whole review screen.
  Tints, via `typeTint` or `blend`, never solid.
- Side margins come from `useGutters()` (`src/theme`): 16 plus the side safe-area inset (the nav
  bar down the side of a folded phone). Content stays inside them. Only things that scroll
  sideways, backgrounds, Today's big kanji, and list dividers (to the trailing edge, as native
  lists do) go past. With such a side bar the header's buttons sit in it, so the review
  screen makes its header see-through and draws the title itself, to get the header's row back.
- Not in the API, so read from the public item page (`document_url`) and cached on the phone by
  `src/lib/wanikani/subject-page-cache.ts`: radical illustrations and vocabulary Patterns of Use.
  Undocumented HTML, so any failure just means it's not shown.
- Work that must reach WaniKani (reviews, lesson starts) goes through `src/lib/outbox.ts`: saved on
  the phone, sent oldest first, 422s dropped. Synonyms and notes save directly (`useSaveStudyMaterial`;
  one study material per subject, updated in place).
- Lessons: groundwork only (`src/lib/lessons/`, `useLessons`, `startAssignment`); no screens yet.
- Widget: `src/widgets/reviews.tsx` (expo-widgets), fed a timeline by `src/lib/widget.ts`. A
  widget layout can't use anything from outside its own function. `patches/` makes expo-widgets
  use the app group AltStore renames at install, and CI signs the entitlements in so AltStore
  sets that group up; don't drop either.
- Desktop: `desktop/` is an Electron shell (its own package and lockfile) around the web export,
  Linux AppImage only, self-updating from the `desktop-nightly` Release via electron-updater. Web has
  no expo-file-system or SecureStore: use `documentFile()` (`src/lib/document-file.ts`) and
  `tokenStore`, whose `.web.ts` versions go through the shell's `window.hebiebiDesktop`, not those
  modules directly. Web also draws no `Stack.Toolbar` and its `Alert.alert` does nothing: use
  `HeaderActions` (`src/components/header-actions.tsx`) and `confirmDestructive` (`src/lib/confirm.ts`).
  Keyboard shortcuts live in `src/lib/hotkeys.ts`.
- Builds: no EAS. GitHub Actions runs `expo prebuild` and `xcodebuild` and publishes AltStore
  sources (see README). Never commit `ios/` or `android/`.
