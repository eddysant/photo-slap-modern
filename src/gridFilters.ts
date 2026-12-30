import { searchFor, type FoundThings } from './things';

export type GridHealthFilter = 'all' | 'healthy' | 'issues' | LibraryHealthCategory;
export type GridRatingFilter = 'all' | 'unrated' | '1' | '2' | '3' | '4' | '5';
export type GridCullingFilter = 'all' | 'unreviewed' | CullingDecision;

export interface GridFilterState {
    query: string;
    favoritesOnly: boolean;
    tag: string;
    health: GridHealthFilter;
    rating: GridRatingFilter;
    culling: GridCullingFilter;
}

export const NO_GRID_FILTERS: GridFilterState = { query: '', favoritesOnly: false, tag: '', health: 'all', rating: 'all', culling: 'all' };

/** What these filters look for, in words; null when they let everything through. */
export function searchLabel({ query, favoritesOnly, tag, health, rating, culling }: GridFilterState): string | null {
    const parts = [
        query.trim(),
        favoritesOnly && 'favorites',
        tag,
        rating !== 'all' && (rating === 'unrated' ? 'unrated' : `${rating} star${rating === '1' ? '' : 's'}`),
        culling !== 'all' && { unreviewed: 'unreviewed', keep: 'kept', reject: 'rejected' }[culling],
        health !== 'all' && (health === 'issues' ? 'any issue' : health.replace('-', ' ')),
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(', ') : null;
}

export interface GridFilterMetadata {
    favorites: Set<string>;
    tags: Record<string, string[]>;
    healthIssues: Record<string, LibraryHealthCategory[]> | null;
    ratings: Record<string, number>;
    culling: Record<string, CullingDecision>;
    /** What is in each photo; null when the search does not go by it. */
    things: FoundThings | null;
    /** What the search describes, likeliest first; null when it is not a description. */
    described: readonly string[] | null;
    /** Whether whoever the search names is in it; null when it names nobody. The query is then without the names. */
    isOfThem?: ((file: MediaFile) => boolean) | null;
}

export function filterGridFiles(
    files: MediaFile[],
    filters: GridFilterState,
    metadata: GridFilterMetadata,
): { file: MediaFile; index: number }[] {
    const isSearchedFor = searchFor(filters.query, metadata.things);
    const place = new Map(metadata.described?.map((path, i) => [path, i]));
    const shown = files
        .map((file, index) => ({ file, index, at: isSearchedFor(file) ? -1 : place.get(file.path) }))
        .filter(({ file, at }) => {
            if (at === undefined || (metadata.isOfThem && !metadata.isOfThem(file))) return false;
            if (filters.favoritesOnly && !metadata.favorites.has(file.path)) return false;
            if (filters.tag && !metadata.tags[file.path]?.includes(filters.tag)) return false;
            if (filters.rating === 'unrated' && metadata.ratings[file.path]) return false;
            if (/^[1-5]$/.test(filters.rating) && metadata.ratings[file.path] !== Number(filters.rating)) return false;
            if (filters.culling === 'unreviewed' && metadata.culling[file.path]) return false;
            if ((filters.culling === 'keep' || filters.culling === 'reject') && metadata.culling[file.path] !== filters.culling) return false;
            if (filters.health !== 'all') {
                if (!metadata.healthIssues) return false;
                const issues = metadata.healthIssues[file.path] ?? [];
                if (filters.health === 'healthy' && issues.length > 0) return false;
                if (filters.health === 'issues' && issues.length === 0) return false;
                if (!['healthy', 'issues'].includes(filters.health) && !issues.includes(filters.health as LibraryHealthCategory)) return false;
            }
            return true;
        });
    // What matches outright keeps the show's order, ahead of what is only likely.
    if (place.size > 0) shown.sort((a, b) => a.at! - b.at!);
    return shown.map(({ file, index }) => ({ file, index }));
}

export function healthIssuesByPath(report: LibraryHealthReport | null): Record<string, LibraryHealthCategory[]> | null {
    if (!report) return null;
    const result: Record<string, LibraryHealthCategory[]> = {};
    for (const issue of report.issues) {
        const categories = result[issue.path] ?? [];
        if (!categories.includes(issue.category)) result[issue.path] = [...categories, issue.category];
    }
    return result;
}
