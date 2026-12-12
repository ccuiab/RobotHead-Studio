import { endpoint, validAddress, validRoute, type Profile } from "../shared/hardware";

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
