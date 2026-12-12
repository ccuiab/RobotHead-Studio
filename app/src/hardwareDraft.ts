import { endpoint, mappingChanged, validAddress, validCalibration, validProfile, validRoute, type Profile } from "../shared/hardware";

// A recorded stop can temporarily cross the previous default. Preview valid
// rows, but keep the complete applied calibration for each unfinished row.
// Neither this fallback nor the route projection may be persisted.
export function validateDraft(draft: Profile, profile: Profile, connected: boolean) {
  let invalid = "", valid: Profile;
  try {
    valid = validProfile(draft);
  } catch (error) {
    invalid = (error as Error).message;
    if (mappingChanged(profile, draft)) return { preview: profile, invalid, blocked: true };
    try {
      valid = validProfile({ ...draft, servos: draft.servos.map(row => validCalibration(row)
        ? row : profile.servos.find(s => s.id === row.id)!) });
    } catch {
      return { preview: profile, invalid, blocked: true };
    }
  }
  if (!mappingChanged(profile, valid)) return { preview: valid, invalid, blocked: false };
  if (connected) return { preview: profile, invalid, blocked: true };
  // Keep each offline command associated with its motor while swapping routes.
  const preview = { ...profile, servos: profile.servos.map(({ id, board, ch }) =>
    ({ ...valid.servos.find(s => s.id === id)!, board, ch })) };
  return { preview, invalid, blocked: false };
}

export function offlineTargets(profile: Profile, angles: Record<string, number>, expandedId?: string) {
  let next = angles;
  for (const servo of profile.servos) {
    const key = endpoint(servo), degrees = angles[key];
    if (servo.id === expandedId || degrees === undefined || (degrees >= servo.min && degrees <= servo.max)) continue;
    if (next === angles) next = { ...angles };
    delete next[key];
  }
  return next;
}

export function parseAddress(value: string): number {
  const hex = value.trim();
  if (!/^(?:0x)?[a-f\d]{1,2}$/i.test(hex)) return NaN;
  const address = parseInt(hex, 16);
  return validAddress(address) ? address : NaN;
}

// Move the one displaced motor into the selected motor's previous free slot.
// Keep other draft fields intact while the user completes and validates the profile.
export function swapRoute(before: Profile, draft: Profile, id: string): Profile | null {
  const previous = before.servos.find(servo => servo.id === id);
  const selected = draft.servos.find(servo => servo.id === id);
  if (!previous || !selected || !validRoute(previous) || !validRoute(selected) ||
      endpoint(previous) === endpoint(selected)) return null;
  const target = draft.servos.filter(servo => endpoint(servo) === endpoint(selected));
  if (target.length !== 2 || draft.servos.some(servo => endpoint(servo) === endpoint(previous))) return null;
  const displaced = target.find(servo => servo.id !== selected.id)!;
  return {
    ...draft,
    servos: draft.servos.map(servo =>
      servo === displaced ? { ...servo, board: previous.board, ch: previous.ch } : servo),
  };
}
