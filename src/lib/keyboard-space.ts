// The room a screen keeps for the keyboard, so its layout never slides when the keyboard comes and
// goes (on the review screen, opening Item Info hides it and closing it brings it back).
//
// iOS doesn't say how tall the keyboard will be before it opens, so it's learned: every time the
// keyboard shows for a screen, its height is noted against that screen and the window's size (each
// fold, orientation and device size is its own entry) and kept on the phone. The screen then
// reserves that from its first frame. It moves only the first time in a new window size, or when
// the keyboard itself changes height (switching to the Japanese keyboard and back, say), and then
// it follows the keyboard down as well as up: room kept for a taller keyboard that's gone is just a
// gap above the one that's there.
//
// Each screen learns only from its own keyboard, while it's the screen in front. The note editor's
// keyboard has a suggestion bar the answer field's doesn't, and it opens in a sheet over the review
// screen; that must not become the room the review screen keeps.

import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Dimensions, Keyboard, LayoutAnimation, useWindowDimensions, type KeyboardEvent } from 'react-native';

import { documentFile } from './document-file';

/** The fields that keep room for a keyboard: each has its own (a suggestion bar or not). */
export type KeyboardOwner = 'review' | 'synonyms' | 'note';

// v3: v2 kept the tallest keyboard any screen had seen for a window size, which never came back
// down, so its entries are dropped. v1 could learn a wrong height mid-rotation.
const file = documentFile('keyboard-heights-v3.json');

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
  const [learned, setLearned] = useState(heights);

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
            ` → ${docked && plausible ? `ok (known ${heights[k] ?? 'none'})` : 'ignored'}`,
        );
      }
      if (!docked || !plausible || height === heights[k]) return;
      if (e.duration) {
        LayoutAnimation.configureNext({
          duration: e.duration,
          update: { type: LayoutAnimation.Types.keyboard },
        });
      }
      heights = { ...heights, [k]: height };
      setLearned(heights);
      file.write(JSON.stringify(heights)).catch(() => {});
    }
    const subs = [Keyboard.addListener('keyboardWillShow', onShow), Keyboard.addListener('keyboardWillChangeFrame', onShow)];
    return () => subs.forEach((s) => s.remove());
  }, [owner]);

  // Never reserve more than the keyboard could take of this window, whatever was saved.
  return Math.min(learned[key] ?? 0, Math.round(window.height * 0.6));
}
