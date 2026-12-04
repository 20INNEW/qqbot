/**
 * When a question may use the picture the asker posted just before (bot: src/native-images.ts turnImages; cloud
 * groups: src/group-agent/recent-images.ts, #973). No Node imports: the group Worker bundles this file.
 */

/** An image counts as "just posted" for this long (src/vision.ts getRecentImagesFor). */
export const RECENT_IMAGE_MAX_AGE_MS = 10 * 60_000;

/**
 * A follow-up must explicitly refer to an image; don't attach an unrelated group member's picture.
 * 「这是什么」counts too (#973): it is the usual question right after posting a picture.
 */
export function refersToRecentImage(question: string): boolean {
  return /图|截图|照片|这张|那张|看这个|看看这个|这个?是(?:什么|啥)|image|picture|photo/i.test(question);
}
