// The room a screen keeps for the keyboard, so its layout never slides when the keyboard comes and
// goes (on the review screen, opening Item Info hides it and closing it brings it back).
//
// iOS doesn't say how tall the keyboard will be before it opens, so it's learned: every time the
// keyboard shows for a field, its height is noted against that field and the window's size (each
// fold, orientation and device size is its own entry) and kept on the phone. The screen then
// reserves that from its first frame.
//
// A screen settles on its keyboard's height as it opens: the first keyboard it sees sets the room,
// up or down, while the screen is still arriving. After that the room only ever grows, and only
// when a taller keyboard turns up than there's room for (switching to the Japanese keyboard, say).
// It never shrinks under you: not when the keyboard hides, not when a shorter one comes back. So
// room once kept for a taller keyboard lasts until the screen closes, not for good.
//
// Each field learns only from its own keyboard, while its screen is the one in front. The note
// editor's keyboard has a suggestion bar the answer field's doesn't, and it opens in a sheet over
// the review screen; that must not become the room the review screen keeps.

import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Dimensions, Keyboard, LayoutAnimation, useWindowDimensions, type KeyboardEvent } from 'react-native';

import { documentFile } from './document-file';

/** The fields that keep room for a keyboard: each has its own (a suggestion bar or not). */
export type KeyboardOwner = 'review' | 'synonyms' | 'note';

// v3: v2 kept the tallest keyboard any screen had seen for a window size, which never came back
// down, so its entries are dropped. v1 could learn a wrong height mid-rotation.
const file = documentFile('keyboard-heights-v3.json');

/** The keyboard last seen for each field and window size: where a screen starts from. */
let heights: Record<string, number> = {};
try {
  const saved = file.read();
  if (saved) heights = JSON.parse(saved) as Record<string, number>;
} catch {
  heights = {};
}

function keyFor(owner: KeyboardOwner, width: number, height: number) {
  return `${owner}:${Math.round(width)}x${Math.round(height)}`;
}

/**
 * The keyboard height to keep clear at the bottom of the window for `owner`'s field, in points (0
 * until its keyboard has been seen in a window this size).
 */
export function useKeyboardSpace(owner: KeyboardOwner) {
  const window = useWindowDimensions();
  const key = keyFor(owner, window.width, window.height);
  // The room kept while this screen is open: what was saved when it opened, set right by the first
  // keyboard it sees, then only upwards.
  const [kept, setKept] = useState(heights);
  /** `kept`, for the listener (which outlives renders) to compare against. */
  const latestKept = useRef(kept);
  /** Whether this screen has seen its keyboard yet. */
  const settled = useRef(false);

  // Whether this screen is the one in front, and so the one the keyboard is for. True from the
  // start: a screen mounts in front, and its field's keyboard can open before the focus event.
  const inFront = useRef(true);
  useFocusEffect(
    useCallback(() => {
      inFront.current = true;
      return () => {
        inFront.current = false;
      };
    }, []),
  );

  useEffect(() => {
    function onShow(e: KeyboardEvent) {
      if (!inFront.current) return;
      const now = Dimensions.get('window');
      const k = keyFor(owner, now.width, now.height);
      const { screenY, height: frameHeight, width: frameWidth } = e.endCoordinates;
      const height = Math.round(frameHeight);
      // Only learn from a keyboard docked across the bottom of this window. Mid-rotation the
      // window and keyboard sizes briefly disagree; a floating or split keyboard, or a hardware
      // keyboard's bar, doesn't fill the bottom; a keyboard on its way out ends below the window.
      // None of those say anything about the docked one.
      const docked =
        Math.abs(screenY + frameHeight - now.height) <= 2 && frameWidth >= now.width - 2 && height >= 150;
      // And never more than 60% of the window: anything bigger is a bad reading, not a keyboard.
      const plausible = height <= now.height * 0.6;
      if (__DEV__) {
        console.log(
          `[keyboard] ${k}, frame y ${Math.round(screenY)} h ${height} w ${Math.round(frameWidth)}` +
            ` → ${docked && plausible ? `ok (saved ${heights[k] ?? 'none'}, kept ${latestKept.current[k] ?? 'none'})` : 'ignored'}`,
        );
      }
      if (!docked || !plausible) return;
      // Saved for next time, whichever way it went.
      if (height !== heights[k]) {
        heights = { ...heights, [k]: height };
        file.write(JSON.stringify(heights)).catch(() => {});
      }
      // Kept now if this is the screen's first sight of its keyboard; after that, only if there
      // isn't room for it already.
      const known = latestKept.current[k] ?? 0;
      const first = !settled.current;
      settled.current = true;
      if (height === known || (!first && height < known)) return;
      if (e.duration) {
        LayoutAnimation.configureNext({
          duration: e.duration,
          update: { type: LayoutAnimation.Types.keyboard },
        });
      }
      latestKept.current = { ...latestKept.current, [k]: height };
      setKept(latestKept.current);
    }
    // The "will" events make room before the keyboard arrives; "did" is its settled frame, so
    // that's the last word on what gets saved.
    const subs = [
      Keyboard.addListener('keyboardWillShow', onShow),
      Keyboard.addListener('keyboardWillChangeFrame', onShow),
      Keyboard.addListener('keyboardDidShow', onShow),
    ];
    return () => subs.forEach((s) => s.remove());
  }, [owner]);

  // Never reserve more than the keyboard could take of this window, whatever was saved.
  return Math.min(kept[key] ?? 0, Math.round(window.height * 0.6));
}
