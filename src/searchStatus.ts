import type { ModelState } from './hooks/useModels';

interface Search { model: ModelState; tryAgain: () => void }

const fetching = (what: string, { model, tryAgain }: Search) =>
    model.is === 'fetching' ? [{ text: `Downloading ${what}… ${Math.floor(model.share * 100)}%` }]
        : model.is === 'failed' ? [{ text: `Couldn't download ${what}${model.reason ? ` (${model.reason})` : ''}.`, tryAgain }]
            : [];

/** What the options say about the two searches: what turning one on takes, and how that is going. */
export function searchStatus(things: Search | null, people: Search | null, places: { located: number | null; of: number } | null = null): { text: string; tryAgain?: () => void }[] {
    const ask = !things && !people ? 'Searching by what is in photos takes a 35 MB download, once, and by who is in them 19 MB.'
        : !things ? 'Searching by what is in photos takes a 35 MB download, once.'
            : !people ? 'Searching by who is in photos takes a 19 MB download, once.' : null;
    return [
        ...(ask ? [{ text: `${ask} After that it all happens on this computer.` }] : []),
        ...(things ? fetching('the search by what is in photos', things) : []),
        ...(people ? fetching('the search by who is in them', people) : []),
        // Many photos do not: apps that send them take it out.
        ...(places && places.located !== null ? [{ text: `${places.located.toLocaleString()} of ${places.of.toLocaleString()} photos and videos say where they were taken.` }] : []),
        ...(people?.model.is === 'ready' ? [{ text: 'Give people names in People, under Library tools.' }] : []),
    ];
}
