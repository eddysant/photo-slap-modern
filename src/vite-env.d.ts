/// <reference types="vite/client" />

interface MediaFile {
    name: string;
    path: string;
    type: 'image' | 'video';
}

interface ExifData {
    make: string;
    model: string;
    lens: string;
    iso: string;
    aperture: string;
    shutter: string;
    focalLength: string;
    date: string;
}

/** Files that appeared in, vanished from, or were edited in the watched folders. */
interface WatchChange {
    added: MediaFile[];
    removed: string[];
    /** Shown already, and different now; `stamp` is its `size:mtime`. */
    edited: { path: string; stamp: string }[];
}

interface ScanResult {
    paths: string[];
    files: MediaFile[];
    errors: string[];
}

interface LibraryMeta {
    favorites: string[];
    tags: Record<string, string[]>;
    tagNames: string[];
    ratings: Record<string, number>;
    culling: Record<string, CullingDecision>;
}

type CullingDecision = 'keep' | 'reject';

type LibraryHealthCategory = 'corrupt' | 'tiny' | 'unsupported' | 'missing-date' | 'orphan-sidecar';
type LibraryHealthRepairAction = 'remove-orphans' | 'quarantine-corrupt';

/** Whether a file reached the Trash, and the OS's reason when it did not. */
type TrashOutcome = { ok: true } | { ok: false; reason?: string };

/** Why the Trash would refuse a file, seen before trying (electron/trashCheck.ts). */
type TrashBlock = 'locked' | 'locked-system' | 'folder-read-only';

interface LibraryHealthIssue {
    category: LibraryHealthCategory;
    path: string;
    detail: string;
}

/** Where a library's space goes (electron/spaceReport.ts). */
interface SpaceTally { files: number; bytes: number }
type SpaceKind = 'photo' | 'video' | 'other';
/** Whether mediate can be handed a library (electron/mediateCleanup.ts). */
type MediateStatus =
    | { state: 'missing' }
    | { state: 'old'; version: string }
    | { state: 'ready'; command: string; version: string; unplayable: string | null };

interface CleanupOptions {
    convert: boolean;
    rename: boolean;
    skipRejected: boolean;
}

interface SpaceReport {
    roots: string[];
    total: SpaceTally;
    kinds: Record<SpaceKind, SpaceTally>;
    hidden: SpaceTally;
    folders: { folder: string; files: number; bytes: number; photoBytes: number; videoBytes: number }[];
    extensions: { ext: string; kind: SpaceKind; files: number; bytes: number }[];
    largest: { path: string; size: number; kind: SpaceKind }[];
    volumes: { root: string; total: number; free: number; trash: SpaceTally | null }[];
    unreadable: number;
}

interface LibraryHealthReport {
    roots: string[];
    scannedFiles: number;
    deep: boolean;
    cancelled: boolean;
    /** Photos a previous deep scan had already decoded, so this one skipped them. */
    skippedVerified: number;
    /** Files not checked because their library could not be reached (a drive unplugged mid-scan). */
    unreachable: number;
    /** Part of the library could not be reached: the report covers less than was asked for. */
    incomplete: boolean;
    issues: LibraryHealthIssue[];
    summary: Record<LibraryHealthCategory, number>;
}

interface QuarantinedFile {
    source: string;
    destination: string;
}

interface QuarantineEntry {
    root: string;
    originalPath: string;
    quarantinePath: string;
    size: number;
    quarantinedAt: string | null;
}

/** A file a quarantine or restore could not move, and why (a clause, no paths). */
interface QuarantineFailure {
    path: string;
    reason: string;
}

interface RestoredQuarantineFile {
    quarantinePath: string;
    restoredPath: string;
}

interface Window {
    api: {
        openDirectory: () => Promise<ScanResult | null>;
        pickDirectory: () => Promise<string | null>;
        getAutoOpen: () => Promise<ScanResult | null>;
        getLaunchDir: () => Promise<string | null>;
        folderStates: (dirs: string[]) => Promise<Record<string, 'present' | 'missing' | 'unavailable'>>;
        scanPath: (path: string) => Promise<ScanResult | null>;
        watchDirs: (dirs: string[]) => Promise<void>;
        getPathForFile: (file: File) => string;
        getDates: (paths: string[]) => Promise<Record<string, number>>;
        /** Latitude and longitude; empty when the file does not say, null when it could not be read. */
        readPlace: (path: string) => Promise<readonly [number, number] | readonly [] | null>;
        deleteFile: (path: string) => Promise<TrashOutcome>;
        checkTrash: (paths: string[]) => Promise<{ path: string; block: TrashBlock | null }[]>;
        unlockFile: (path: string) => Promise<{ ok: boolean; reason?: string }>;
        getStore: (key: string) => Promise<any>;
        setStore: (key: string, value: any) => Promise<void>;
        showInFolder: (path: string) => Promise<void>;
        /** Why a slide that failed to load is not showing: see electron/libraryAvailability.ts. */
        fileAvailability: (path: string) => Promise<'present' | 'missing' | 'unavailable'>;
        getExif: (path: string) => Promise<ExifData | null>;
        /** Average colour of an image as #rrggbb, for the ambient letterbox. */
        getAmbientColor: (path: string) => Promise<string | null>;
        /** Whether a photo is small enough to enlarge for this window, and whether that has been done: see electron/upscaled.ts. */
        planUpscale: (path: string, box: { w: number; h: number }) => Promise<
            { state: 'no' } | { state: 'ready' | 'make'; key: string; dim: number } | null>;
        saveUpscaled: (path: string, key: string, dim: number, jpeg: Uint8Array) => Promise<boolean>;
        moveFile: (path: string, destDir: string) => Promise<{ ok: boolean; dest?: string; error?: string }>;
        libraryLoad: (roots: string[]) => Promise<LibraryMeta>;
        librarySave: (roots: string[], meta: LibraryMeta) => Promise<void>;
        scanLibraryHealth: (roots: string[], options?: { deep?: boolean }) => Promise<LibraryHealthReport>;
        cancelLibraryHealth: () => Promise<void>;
        onHealthProgress: (cb: (p: { done: number; total: number }) => void) => () => void;
        repairLibraryHealth: (
            roots: string[],
            action: 'remove-orphans' | 'quarantine-corrupt',
            paths?: string[],
        ) => Promise<{ removed: string[]; quarantined: QuarantinedFile[]; failed: QuarantineFailure[] }>;
        exportLibraryHealth: (report: LibraryHealthReport) => Promise<string | null>;
        listQuarantine: (roots: string[]) => Promise<QuarantineEntry[]>;
        restoreQuarantine: (roots: string[], paths: string[]) => Promise<{ restored: RestoredQuarantineFile[]; failed: QuarantineFailure[] }>;
        deleteQuarantine: (roots: string[], paths: string[]) => Promise<string[]>;
        exportQuarantine: (roots: string[]) => Promise<string | null>;
        setRemoteEnabled: (enabled: boolean) => Promise<string | null>;
        sendRemoteStatus: (status: {
            name: string | null; index: number | null; total: number;
            playing: boolean; favorite: boolean; queued: number;
            path: string | null; root: string | null;
        }) => void;
        /** Mirror the playable list to main so the remote can browse it. */
        sendRemoteLibrary: (files: MediaFile[]) => void;
        /** What moved the slideshow, when something looked wrong (slideTrace.ts) */
        logSlideTrace: (payload: unknown) => void;
        setPowerBlocked: (blocked: boolean) => Promise<void>;
        scanDedupeExact: (dirs: string[], includeVideos: boolean) => Promise<{ hash: string; files: string[] }[]>;
        scanDedupeFiles: (dirs: string[], kind: 'images' | 'videos') => Promise<string[]>;
        /** Hashes an earlier scan computed that are still good, plus each file's current stamp. */
        getCachedHashes: (paths: string[]) => Promise<{ known: Record<string, string>; stamps: Record<string, string> }>;
        /** What has been worked out about these photos before (`src/photoScan.ts`), and every file's stamp. */
        getPhotoNotes: (kind: string, paths: string[]) => Promise<{ known: Record<string, unknown>; stamps: Record<string, string> }>;
        putPhotoNotes: (kind: string, entries: { path: string; stamp: string; value: unknown }[]) => Promise<number>;
        putCachedHashes: (entries: { path: string; stamp: string; hash: string }[]) => Promise<number>;
        /** Fetches a model that does not come with the app, if it is not here yet (`electron/modelStore.ts`). */
        ensureModel: (name: string) => Promise<{ ok: boolean; reason?: string }>;
        onModelProgress: (cb: (p: { name: string; share: number }) => void) => () => void;
        /** Who has been named (`src/people.ts`). */
        getPeople: () => Promise<import('./people').Person[]>;
        putPeople: (people: import('./people').Person[]) => Promise<void>;
        /** Every face, every name, and the model. */
        forgetPeople: () => Promise<void>;
        /** The search that was playing when the app was last quit, if that is kept. */
        getPlayedSearch: () => Promise<import('./playedSearch').PlayedSearch | null>;
        /** Null forgets it. */
        putPlayedSearch: (search: import('./playedSearch').PlayedSearch | null) => Promise<void>;
        /** The duplicate review as it was last left, or null. */
        getDedupeSession: () => Promise<import('./dedupeSession').DedupeSession | null>;
        /** Open the saved review's folders, so that its photos can be shown. */
        openDedupeSession: () => Promise<void>;
        /** Null forgets it. */
        putDedupeSession: (session: import('./dedupeSession').DedupeSession | null) => Promise<void>;
        getFileInfo: (paths: string[]) => Promise<Record<string, { size: number; mtimeMs: number }>>;
        getFileDimensions: (paths: string[]) => Promise<Record<string, { w: number; h: number }>>;
        platform: string;
        mediateStatus: () => Promise<MediateStatus>;
        /** Opens Terminal and quits the app. Resolves to why it could not, or null. */
        cleanUpWithMediate: (roots: string[], options: CleanupOptions) => Promise<string | null>;
        spaceReport: (roots: string[]) => Promise<SpaceReport>;
        on: (channel: string, listener: (event: any, ...args: any[]) => void) => () => void;
    }
}
