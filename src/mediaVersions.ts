/**
 * Which photos and videos were edited while the app had them open, and what
 * they are now.
 *
 * Chromium paints a picture it still has in memory without asking for it
 * again, so an edited photo has to have another address. `getFileUrl` puts the
 * version in it, which makes that address the photo's identity too: anything
 * remembered about a photo's pixels is remembered under it.
 *
 * Not React state, because everything that builds a URL needs it. Whoever sets
 * a version re-renders what is on show (`applyWatchChange`).
 */
const versions = new Map<string, string>();

export function setMediaVersion(path: string, version: string): void {
    versions.set(path, version);
}

/** Empty for a file that has not changed since the app started. */
export function mediaVersion(path: string): string {
    return versions.get(path) ?? '';
}
