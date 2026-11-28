import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { emptyProfile, type TasteProfile } from "./scoring.js";
import type { Session } from "./session.js";

/**
 * Taste profiles live next to the session file, one per account:
 *   ~/.zoodex-mcp/taste/<account-id>.json   (logged-in users; id = hash of the mobile number)
 *   ~/.zoodex-mcp/taste/guest.json          (preferences set while logged out)
 * Switching accounts never mixes tastes, and logging out keeps the profile for next time.
 */

/** Rebuild the learned part of the profile when it is older than this. */
export const TASTE_MAX_AGE_DAYS = 14;

export function tasteDir(session: Session): string {
  return process.env.ZOODEX_TASTE_DIR ?? path.join(path.dirname(session.file), "taste");
}

export function accountKey(session: Session): string {
  const mobile = session.state.user?.mobile;
  if (!session.isLoggedIn || !mobile) return "guest";
  return crypto.createHash("sha256").update(`zoodex:${mobile}`).digest("hex").slice(0, 16);
}

export function tasteFile(session: Session): string {
  return path.join(tasteDir(session), `${accountKey(session)}.json`);
}

function read(file: string): TasteProfile | undefined {
  try {
    return { ...emptyProfile(), ...(JSON.parse(fs.readFileSync(file, "utf8")) as TasteProfile) };
  } catch {
    return undefined;
  }
}

/**
 * Load the current account's profile. A new account starts from the guest preferences
 * (likes, dislikes, budget...) so nothing the user said before logging in is lost.
 */
export function loadTaste(session: Session): TasteProfile {
  const own = read(tasteFile(session));
  if (own) return own;
  if (accountKey(session) !== "guest") {
    const guest = read(path.join(tasteDir(session), "guest.json"));
    if (guest) {
      return { ...emptyProfile(), likes: guest.likes, dislikes: guest.dislikes, avoid_vendors: guest.avoid_vendors, budget_toman: guest.budget_toman, notes: guest.notes, weights: guest.weights };
    }
  }
  return emptyProfile();
}

export function saveTaste(session: Session, p: TasteProfile): void {
  const file = tasteFile(session);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...p, account: accountKey(session) }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Does the learned part need (re)building for this logged-in user? */
export function tasteIsStale(session: Session, p: TasteProfile): boolean {
  if (!session.isLoggedIn) return false;
  if (!p.built_at) return true;
  return Date.now() - new Date(p.built_at).getTime() > TASTE_MAX_AGE_DAYS * 86_400_000;
}
