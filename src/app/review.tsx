import { useQueryClient } from '@tanstack/react-query';
import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  type TextInputInstance,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { toKana } from 'wanakana';

import { FitText } from '@/components/fit-text';
import { HeaderActions } from '@/components/header-actions';
import { AnswerField } from '@/components/review/answer-field';
import { confirmEndSession } from '@/components/review/end-session';
import { LiftAway, useArrive } from '@/components/review/done-effects';
import { HoldToUndo } from '@/components/review/hold-to-undo';
import { SessionSummary } from '@/components/review/session-summary';
import { SubjectCharacters } from '@/components/subject/subject-characters';
import { audioPlaysThrough, playAudio, pronunciations, stopAudio } from '@/lib/audio';
import { haptics } from '@/lib/haptics';
import { typingInField, useClickAway, useScreenHotkeys } from '@/lib/hotkeys';
import { correctAnswers, type CheckResult } from '@/lib/review/answer-checker';
import { sessionStats } from '@/lib/review/session';
import { nextStage, stageName } from '@/lib/srs';
import { useReviewSession } from '@/lib/review/use-review-session';
import { useKeyboardSpace } from '@/lib/keyboard-space';
import type { Subject, SubjectType } from '@/lib/wanikani/types';
import { blend, spacing, TYPE_COLORS, useTheme } from '@/theme';

const TYPE_NAMES: Record<SubjectType, string> = {
  radical: 'Radical',
  kanji: 'Kanji',
  vocabulary: 'Vocabulary',
  kana_vocabulary: 'Vocabulary',
};

export default function ReviewScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const session = useReviewSession();
  const { state, phase } = session;

  const inputRef = useRef<TextInputInstance>(null);
  // Coming back to a minimised session that was showing a result: show it again.
  const [input, setInput] = useState(() =>
    phase.kind === 'graded' ? displayedAnswer(phase.answer, state?.current?.type) : '',
  );
  const [message, setMessage] = useState<string | null>(() =>
    phase.kind === 'graded' ? closeEnough(phase.result) : null,
  );
  const shake = useRef(new Animated.Value(0)).current;
  const keyboardSpace = useKeyboardSpace('review');
  const arrive = useArrive();
  /** The item just finished, lifting away over the next one (see LiftAway). */
  const [lifting, setLifting] = useState<{ id: number; subject: Subject; box: number } | null>(null);
  /** How tall the hero is, which sets how big the characters can be (see `glyphBox` below). */
  const [heroHeight, setHeroHeight] = useState<number | null>(null);
  const glyphBoxRef = useRef(GLYPH_BOX);
  const endLift = useCallback(() => setLifting(null), []);
  const playArrive = arrive.play;
  const liftingId = lifting?.id;
  useLayoutEffect(() => {
    if (liftingId !== undefined) playArrive();
  }, [liftingId, playArrive]);
  const window = useWindowDimensions();
  // A folded phone's cover screen: the system keeps a bar down one side and puts the header's
  // buttons in it, which leaves the header's row holding the title alone, a tenth of a short
  // screen. There the header goes see-through, the screen runs up under it, and the title is drawn
  // here, tight to the top (`ownTitle` below), which also centres it over the content rather than
  // the window.
  const titleInContent = Platform.OS === 'ios' && window.height > window.width && insets.left + insets.right > 0;

  // Opening this screen starts a session, or picks up the one that's minimised.
  const { start } = session;
  useEffect(() => start(), [start]);

  // Coming back from an item's page (a sheet over this screen): the field lost focus to it.
  useFocusEffect(
    useCallback(() => {
      inputRef.current?.focus();
    }, []),
  );

  // The dashboard's counts are stale the moment this screen closes.
  useEffect(
    () => () => {
      stopAudio();
      queryClient.invalidateQueries();
    },
    [queryClient],
  );

  const question = state?.current ?? null;
  const item = question && state ? state.items[question.assignmentId] : null;
  const graded = phase.kind === 'graded' ? phase : null;
  const finished = !!state && !question;

  // A session with nothing left to resume (finished, empty, failed to load) ends when this screen
  // goes, not before, so the summary stays put while the screen slides away.
  // Ending from here works the same way: close first, end once gone.
  const spent = finished || session.empty || !!session.error;
  const spentRef = useRef(spent);
  const endOnLeave = useRef(false);
  useEffect(() => {
    spentRef.current = spent;
  }, [spent]);
  const { end } = session;
  useEffect(
    () => () => {
      if (spentRef.current || endOnLeave.current) end();
    },
    [end],
  );

  function runShake() {
    shake.setValue(0);
    Animated.sequence(
      [10, -10, 7, -7, 3, 0].map((toValue) => Animated.timing(shake, { toValue, duration: 45, useNativeDriver: true })),
    ).start();
  }

  function onChangeText(text: string) {
    if (graded) return; // Read-only while showing a result; the keyboard stays up.
    setMessage(null);
    // Romaji → kana as you type. A lone trailing "n" waits, since it may start "na", "ni", ….
    setInput(question?.type === 'reading' ? toKana(text, { IMEMode: true }) : text);
  }

  function onSubmit() {
    if (graded) return goNext();
    if (!item || !question) return;
    // Right, with the item's other part already right: this answer finishes the item.
    const finishes = question.type === 'meaning' ? item.readingDone : item.meaningDone;
    const result = session.submit(input);
    if (!result) return;
    if (result.kind === 'retry') {
      if (result.message) setMessage(result.message);
      runShake();
      haptics.retry();
      return;
    }
    setInput(displayedAnswer(input, question.type));
    setMessage(closeEnough(result));
    if (result.kind === 'correct') {
      if (finishes) haptics.itemDone();
      else haptics.correct();
      if (question.type === 'reading' && session.autoplayAudio) {
        const audio = pronunciations(item.subject)[0];
        if (audio) playAudio(audio.url);
      }
    } else {
      haptics.wrong();
      // Desktop: let go of the field, so the keys are free for F (Item Info) and Enter (Next). On a
      // phone that would take the keyboard, and its return key with it.
      if (Platform.OS === 'web') inputRef.current?.blur();
      AccessibilityInfo.announceForAccessibility(
        `Incorrect. ${correctAnswers(item.subject, question.type).join(', ')}`,
      );
    }
  }

  function undo() {
    const answer = session.undo();
    if (answer === null) return;
    setInput(answer);
    setMessage(null);
    stopAudio();
    inputRef.current?.focus();
  }

  function goNext() {
    // A finished item lifts away as the next one arrives.
    if (graded?.completedItem && item) {
      setLifting({ id: item.assignmentId, subject: item.subject, box: glyphBoxRef.current });
    }
    haptics.next();
    session.next();
    setInput('');
    setMessage(null);
    // A reading still playing finishes over the next item, unless Settings says to cut it off.
    if (!audioPlaysThrough()) stopAudio();
    inputRef.current?.focus();
  }

  /**
   * The item's page, as a sheet. What would give away the part still to be asked starts folded
   * (subject-detail.tsx).
   */
  function openInfo() {
    if (!item || !question) return;
    const pending =
      question.type === 'meaning' && !item.readingDone
        ? 'reading'
        : question.type === 'reading' && !item.meaningDone
          ? 'meaning'
          : 'none';
    router.push({ pathname: '/subject/[id]', params: { id: String(item.subject.id), pending } });
  }

  // Desktop: a click anywhere that isn't a button puts the keyboard back in the answer field. Hold
  // to undo still works: the hold finishes (and undoes) before the click comes, on release.
  useClickAway(() => inputRef.current?.focus());

  // Once the answer's graded (before that, letters are the answer's): F for Item Info, as on
  // WaniKani; C to hear the reading, once it's no secret (this was the reading, or the reading's
  // already been answered), and only vocabulary has any; and Enter for Next when the field has let
  // go of the keyboard (after a miss). While the field has it, Enter is the field's own submit,
  // which already goes Next.
  useScreenHotkeys((e) => {
    if (!graded || e.metaKey || e.ctrlKey || e.altKey) return;
    const letter = e.key.toLowerCase();
    if (letter === 'f') {
      e.preventDefault();
      openInfo();
    } else if (letter === 'c') {
      e.preventDefault();
      const audio = item && (question?.type === 'reading' || item.readingDone) ? pronunciations(item.subject)[0] : null;
      if (audio) playAudio(audio.url);
    } else if (e.key === 'Enter' && !e.repeat && !typingInField()) {
      e.preventDefault();
      goNext();
    }
  });

  /**
   * Closes the screen. Mid-session that's minimising: the session carries on from the home screen
   * or the tab bar. One with nothing left in it is ended once the screen has gone (below).
   */
  function dismiss() {
    router.back();
  }

  function endSession() {
    confirmEndSession(session, () => {
      endOnLeave.current = true;
      router.back();
    });
  }

  // --- Non-question states ----------------------------------------------------------------------

  const header = (
    title: string,
    {
      leading,
      wrapUp = false,
      background = theme.background,
      titleView,
      inContent = false,
    }: {
      leading?: 'minimize' | 'close';
      wrapUp?: boolean;
      background?: string;
      /** Drawn in place of `title`, which is still what's read out. */
      titleView?: ReactNode;
      /** The caller draws the title itself (`ownTitle`), under a see-through header with none. */
      inContent?: boolean;
    } = {},
  ) => (
    <>
      <Stack.Screen
        options={{
          title: inContent ? '' : title,
          headerTitle: titleView && !inContent ? () => titleView : undefined,
          headerTitleAlign: 'center',
          headerShadowVisible: false,
          // Changing this on a mounted screen is safe, unlike `headerShown`: it only changes how
          // far down react-native-screens pads the content.
          headerTransparent: inContent,
          headerStyle: { backgroundColor: inContent ? 'transparent' : background },
          headerTintColor: theme.text,
        }}
      />
      {leading ? (
        <HeaderActions
          placement="left"
          actions={[
            leading === 'minimize'
              ? { label: 'Minimize', icon: 'chevron.down', webIcon: 'keyboard_arrow_down', onPress: dismiss }
              : { label: 'Close', icon: 'xmark', webIcon: 'close', onPress: dismiss },
          ]}
        />
      ) : null}
      {wrapUp && state ? (
        <HeaderActions
          placement="right"
          actions={[
            // Wrap up: finish the items in play, then stop. The title says so while it's on.
            {
              label: state.wrappingUp ? 'Stop wrapping up' : 'Wrap up',
              icon: 'flag.checkered',
              webIcon: 'sports_score',
              selected: state.wrappingUp,
              onPress: session.toggleWrapUp,
            },
            // Ending, beside it: the chevron on the left only puts the session away.
            { label: 'End session', icon: 'xmark', webIcon: 'close', onPress: endSession },
          ]}
        />
      ) : null}
    </>
  );

  /** The title, drawn here instead of in the header (see `titleInContent`). */
  const ownTitle = (label: string, children: ReactNode) => (
    <Text
      style={[styles.progress, styles.ownTitle, { color: theme.text }]}
      numberOfLines={1}
      maxFontSizeMultiplier={1.2}
      accessibilityRole="header"
      accessibilityLabel={label}>
      {children}
    </Text>
  );

  if (session.loading || session.error || session.empty) {
    return (
      <View
        style={[
          styles.center,
          { backgroundColor: theme.background, paddingLeft: spacing.lg + insets.left, paddingRight: spacing.lg + insets.right },
        ]}>
        {header('Reviews', { leading: session.loading ? 'minimize' : 'close', inContent: titleInContent })}
        {titleInContent ? (
          // Where the question's title will be, so it doesn't move when the reviews arrive.
          <View style={[styles.ownTitleFloating, { top: insets.top + spacing.sm, left: insets.left, right: insets.right }]}>
            {ownTitle('Reviews', 'Reviews')}
          </View>
        ) : null}
        {session.loading ? (
          <>
            <ActivityIndicator color={theme.textSecondary} />
            <Text style={[styles.centerText, { color: theme.textSecondary }]}>Getting your reviews…</Text>
          </>
        ) : session.error ? (
          <>
            <Text style={[styles.centerText, { color: theme.text }]}>Couldn’t load your reviews.</Text>
            <Pressable onPress={() => session.retryLoad()} style={[styles.pill, { borderColor: theme.border }]}>
              <Text style={{ color: theme.text, fontSize: 16, fontWeight: '600' }}>Try Again</Text>
            </Pressable>
          </>
        ) : (
          <Text style={[styles.centerText, { color: theme.text }]}>No reviews right now. Nice.</Text>
        )}
      </View>
    );
  }

  if (finished && state) {
    return (
      <>
        {/* No way out but Done: the session is over, there's nothing to minimise. */}
        {header('Session Complete')}
        <SessionSummary
          state={state}
          endingStages={session.endingStages}
          unsent={session.unsent}
          onRetrySync={session.sync}
          onDone={dismiss}
        />
      </>
    );
  }

  if (!state || !item || !question) return null;

  // --- Question -------------------------------------------------------------------------------

  const stats = sessionStats(state);
  const isReading = question.type === 'reading';
  const typeName = TYPE_NAMES[item.subject.object];
  const partName = isReading ? 'Reading' : item.subject.object === 'radical' ? 'Name' : 'Meaning';

  // The header: what's left leads, since that's what you want to know mid-session; what's done is
  // the quiet part before it, and left out at the start, where "0 done" says nothing. Wrapping up
  // takes its place, since then nothing more is coming.
  const progressLead = state.wrappingUp ? 'Wrapping up' : stats.completed > 0 ? `${stats.completed} done` : null;

  // Finishing an item (its last part right) says where its SRS stage goes, as WaniKani does, unless
  // that's turned off in its preferences: up in green, down in red. A miss earlier on can leave it
  // where it was (Apprentice I goes no lower); that's red with no arrow.
  const doneItem = graded?.completedItem;
  const srsChange =
    doneItem && session.showSrsChange
      ? { from: doneItem.srsStage, to: nextStage(doneItem.srsStage, doneItem.incorrectMeaning, doneItem.incorrectReading) }
      : null;

  // The characters' box: full size where there's room, otherwise whatever the hero has left under
  // the SRS pill's lane, with a little air below. Sized here rather than left to shrink in the
  // layout, because an image-only radical is a fixed-size picture that wouldn't. The hero's height
  // only changes with the window or the keyboard's room, so neither does this.
  const lane = session.showSrsChange ? SRS_LANE : 0;
  const glyphBox =
    heroHeight === null ? GLYPH_BOX : Math.max(0, Math.min(GLYPH_BOX, Math.floor(heroHeight - lane - spacing.sm)));
  glyphBoxRef.current = glyphBox;

  const correction = graded && !graded.correct ? correctAnswers(item.subject, question.type).join(', ') : null;

  // The page wash: before Enter, the whole screen takes the item type's WaniKani colour with
  // WaniKani's light/dark cue for what to type, faint for a meaning (English) and stronger for a
  // reading (kana), so "what is it?" and "English or kana?" read at a glance. After Enter, green or
  // red, and the typed answer with it. The whole screen, header included, so solid colours rather
  // than see-through ones.
  const dark = theme.scheme === 'dark';
  const typeColor = TYPE_COLORS[item.subject.object];
  const gradeColor = graded ? (graded.correct ? theme.correct : theme.incorrect) : null;
  const inputFg = gradeColor ?? theme.text;
  const placeholderFg = theme.textSecondary;
  const screenBg = gradeColor
    ? blend(theme.background, gradeColor, dark ? 0.22 : 0.16)
    : blend(theme.background, typeColor, isReading ? (dark ? 0.24 : 0.16) : dark ? 0.1 : 0.06);

  const progressLabel = `${progressLead ? `${progressLead}, ` : ''}${stats.remaining} left`;
  const progress = (
    <>
      {progressLead ? <Text style={{ color: theme.textSecondary }}>{progressLead} · </Text> : null}
      {stats.remaining} left
    </>
  );

  return (
    // The keyboard's room is always kept (lib/keyboard-space.ts), whether it's up or not, so
    // nothing slides when it hides for Item Info and comes back.
    <View style={[styles.root, { backgroundColor: screenBg }]}>
      <View
        style={[
          styles.root,
          {
            paddingTop: titleInContent ? insets.top + spacing.sm : 0,
            paddingBottom: Math.max(insets.bottom, keyboardSpace),
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}>
        {header(progressLabel, {
          leading: 'minimize',
          wrapUp: true,
          background: screenBg,
          inContent: titleInContent,
          titleView: (
            <Text style={[styles.progress, { color: theme.text }]} numberOfLines={1}>
              {progress}
            </Text>
          ),
        })}
        {titleInContent ? ownTitle(progressLabel, progress) : null}

        <View
          style={styles.hero}
          onLayout={(e) => {
            const { height } = e.nativeEvent.layout;
            setHeroHeight((h) => (h !== null && Math.abs(h - height) < 1 ? h : height));
            if (__DEV__) logLayout('hero', e.nativeEvent.layout);
          }}>
          {srsChange && doneItem ? <SrsToast key={doneItem.assignmentId} {...srsChange} /> : null}
          {/* The SRS pill's lane: kept whether or not a pill is showing, so the pill never moves or
              resizes anything. See `styles.hero`. */}
          <View style={[styles.heroSpace, session.showSrsChange ? styles.srsLane : null]} />
          <View style={styles.heroStack}>
            {/* Hold the characters to take back an answer: slow on purpose, so it's never an accident. */}
            <HoldToUndo enabled={!!graded} onUndo={undo} ringColor={theme.surface}>
              <Animated.View style={[styles.glyph, { height: glyphBox }, arrive.style]}>
                <SubjectCharacters subject={item.subject} color={theme.text} size={glyphBox / GLYPH_LINE} />
              </Animated.View>
            </HoldToUndo>
            {lifting ? (
              <LiftAway key={lifting.id} onDone={endLift}>
                {/* As tall as it was when it was the item, so it lifts away at the size it had. */}
                <View style={[styles.glyph, { height: lifting.box }]}>
                  <SubjectCharacters subject={lifting.subject} color={theme.text} size={lifting.box / GLYPH_LINE} />
                </View>
              </LiftAway>
            ) : null}
            {/* After a miss, the right answer, big, right under the characters. Positioned out of
                the layout so the characters and the answer area don't move. */}
            {correction ? (
              <FitText
                containerStyle={styles.correction}
                style={[styles.correctionText, { color: theme.text }]}
                width={window.width - insets.left - insets.right - spacing.md * 2}
                // One line, shrinking as far as it takes and never cut short: several long
                // meanings get smaller rather than wrapping down over the answer field.
                accessibilityLanguage={isReading ? 'ja' : 'en'}>
                {correction}
              </FitText>
            ) : null}
          </View>
          <View style={[styles.heroSpace, session.showSrsChange ? styles.srsLaneMatch : null]} />
        </View>

        <View
          style={styles.answerArea}
          // Development only: logs to Metro whenever the answer area moves or resizes.
          onLayout={__DEV__ ? (e) => logLayout('answer area', e.nativeEvent.layout) : undefined}>
          {/* What's being asked, kept quiet: the type in grey, the part in the text colour. Hidden
              (but still taking its space, so nothing moves) while the right answer is showing,
              which can reach down over it. */}
          <Text
            style={[styles.label, { color: theme.textSecondary, opacity: correction ? 0 : 1 }]}
            accessibilityElementsHidden={!!correction}>
            {typeName} <Text style={[styles.labelPart, { color: theme.text }]}>{partName.toLowerCase()}</Text>
          </Text>

          <Animated.View style={{ transform: [{ translateX: shake }] }}>
            <AnswerField
              inputRef={inputRef}
              value={input}
              onChangeText={onChangeText}
              onSubmit={onSubmit}
              kana={isReading}
              readOnly={!!graded}
              textColor={inputFg}
              placeholderColor={placeholderFg}
              placeholder={isReading ? 'こたえ' : 'Your answer'}
              returnKeyType={graded ? 'next' : 'done'}
              accessibilityLabel={`${typeName} ${partName.toLowerCase()} answer`}
            />
          </Animated.View>

          <View style={styles.feedback}>
            {/* One line kept for it even when empty, shrinking to fit, so a message never moves anything. */}
            <Text
              style={[styles.message, { color: theme.textSecondary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}>
              {message ?? ' '}
            </Text>
            {/* Always there, so nothing moves on Enter; they only work once the answer is graded. */}
            <View style={styles.actions}>
              <ActionButton label="Item Info" onPress={openInfo} disabled={!graded} />
              <ActionButton label="Next" onPress={goNext} primary disabled={!graded} />
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}

function logLayout(what: string, { y, height }: { y: number; height: number }) {
  console.log(`[review layout] ${what}: y ${y.toFixed(1)}, height ${height.toFixed(1)}`);
}

/** Readings show as kana once graded, even if the last syllable was still romaji. */
function displayedAnswer(answer: string, type: 'meaning' | 'reading' | undefined) {
  return type === 'reading' ? toKana(answer.trim()) : answer;
}

function closeEnough(result: CheckResult) {
  return result.kind === 'correct' && !result.exact ? `Close enough — it’s “${result.matched}”.` : null;
}

/**
 * Before the answer is graded both are disabled: a faint outline and quiet text. Once they work,
 * Next fills in and Item Info's outline and text go to full strength.
 */
/**
 * Where a finished item's SRS stage went, floating at the top of the screen like a toast: over the
 * layout rather than in it, so its coming and going moves nothing. Up in green, down in red (red
 * with no arrow when an earlier miss left it where it was). Stays until Next.
 */
function SrsToast({ from, to }: { from: number; to: number }) {
  const theme = useTheme();
  const [t] = useState(() => new Animated.Value(0));
  const up = to > from;
  const down = to < from;
  useEffect(() => {
    Animated.timing(t, { toValue: 1, duration: 200, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    AccessibilityInfo.announceForAccessibility(`${up ? 'Up to' : down ? 'Down to' : 'Stays at'} ${stageName(to)}`);
  }, [t, up, down, to]);
  const color = up ? theme.correct : theme.incorrect;
  return (
    <View pointerEvents="none" style={styles.srsToastLayer}>
      <Animated.View
        style={[
          styles.srsToast,
          {
            borderColor: color,
            opacity: t,
            transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }],
          },
        ]}>
        {/* The pill is a fixed height (its lane is), so its text only grows so far. */}
        <Text style={[styles.srsToastText, { color }]} maxFontSizeMultiplier={1.5} numberOfLines={1}>
          {up ? '↑ ' : down ? '↓ ' : ''}
          {stageName(to)}
        </Text>
      </Animated.View>
    </View>
  );
}

function ActionButton({
  label,
  onPress,
  primary,
  disabled,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const fill = !disabled && primary ? theme.inverseBackground : 'transparent';
  const border = disabled ? theme.border : primary ? theme.inverseBackground : theme.text;
  const color = disabled ? theme.textSecondary : primary ? theme.inverseText : theme.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      // Not focusable from the keyboard either way, so Enter stays with the answer field.
      focusable={false}
      style={({ pressed }) => [
        styles.action,
        { backgroundColor: fill, borderColor: border, opacity: pressed ? 0.7 : 1 },
      ]}>
      <Text style={[styles.actionText, { color }]}>{label}</Text>
    </Pressable>
  );
}

/** The SRS pill: how far below the header it floats, and its height. */
const SRS_PILL_TOP = spacing.sm;
const SRS_PILL_HEIGHT = 34;
const SRS_LANE = SRS_PILL_TOP + SRS_PILL_HEIGHT;
/** The characters at full size: 112 points, in a box a line tall (`GLYPH_LINE` times that). */
const GLYPH_LINE = 1.2;
const GLYPH_BOX = Math.round(112 * GLYPH_LINE);

const styles = StyleSheet.create({
  root: { flex: 1 },
  progress: { fontSize: 17, fontWeight: '600' },
  // The title when it's drawn in the content: one line and no more room than that. The hero below
  // starts with the SRS pill's lane, which has its own space above it.
  ownTitle: { lineHeight: 22, textAlign: 'center', paddingHorizontal: spacing.md },
  ownTitleFloating: { position: 'absolute' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.lg },
  centerText: { fontSize: 17, textAlign: 'center' },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 10 },

  // The characters between two spacers that share what's left over, so they sit in the middle. Each
  // spacer starts as tall as the SRS pill's lane (`srsLane`), so with room to spare they stay equal
  // and the middle is where it would be with no lane. As room runs out the bottom one gives way
  // first; the top one never does, and the characters are sized to fit what's left (`glyphBox`), so
  // they never run under the pill.
  hero: { flex: 1, alignItems: 'center', paddingHorizontal: spacing.md },
  heroSpace: { flexGrow: 1, flexShrink: 0, flexBasis: 0 },
  // Centres the lifting characters (absolutely positioned) over the arriving ones.
  heroStack: { alignItems: 'center', justifyContent: 'center' },
  glyph: { alignItems: 'center', justifyContent: 'center' },
  correction: { position: 'absolute', top: '100%', marginTop: spacing.sm },
  correctionText: { fontSize: 28, fontWeight: '600', textAlign: 'center' },

  answerArea: { padding: spacing.md, paddingTop: 0, gap: spacing.sm },
  label: { fontSize: 14, textAlign: 'center', marginBottom: spacing.sm },
  labelPart: { fontWeight: '600' },
  feedback: { gap: spacing.sm },
  // A fixed height, not just a space when empty: on web a line of only a space collapses to
  // nothing, so the first message pushed everything above it up.
  message: { fontSize: 15, lineHeight: 20, height: 20, textAlign: 'center' },
  // Over the layout, not in it, so its coming and going moves nothing. Its lane at the top of the
  // hero (`srsLane`) is kept clear for it all the time.
  srsToastLayer: { position: 'absolute', top: SRS_PILL_TOP, left: 0, right: 0, alignItems: 'center' },
  srsToast: {
    height: SRS_PILL_HEIGHT,
    justifyContent: 'center',
    borderWidth: 1.5,
    borderRadius: 999,
    paddingHorizontal: 14,
  },
  srsToastText: { fontSize: 15, fontWeight: '600' },
  // The pill and the space above it. Nothing more below it: the characters' own line has headroom
  // over the ink.
  srsLane: { flexBasis: SRS_LANE },
  // Its match under the characters. It shrinks in proportion to `flexShrink`, so a big one empties
  // it before the characters lose anything to speak of.
  srsLaneMatch: { flexBasis: SRS_LANE, flexShrink: 1000 },
  actions: { flexDirection: 'row', gap: spacing.sm },
  action: { flex: 1, borderWidth: 1, borderRadius: 999, paddingVertical: 11, alignItems: 'center' },
  actionText: { fontSize: 15, fontWeight: '600' },
});
