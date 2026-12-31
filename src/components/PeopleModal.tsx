import { useEffect, useRef, useState } from 'react';
import { FiArrowLeft, FiX } from 'react-icons/fi';
import type { PeopleSearch } from '../hooks/usePeople';
import { useVideoStill } from '../hooks/useVideoStill';
import { isVideo } from '../formats';
import {
    coverOf, forgetPerson, nameFaces, notThem, renamePerson, type FaceIn, type FoundPeople, type Person,
} from '../people';
import { getDisplayUrl } from '../utils';

/**
 * The people found in the photos, to put names to: whoever is in the most of
 * them first. One name given twice makes one person of the two groups, which
 * is also how to put together somebody it found as two.
 */

interface PeopleModalProps {
    isOpen: boolean;
    /** Null while the search by who is in photos is off. */
    search: PeopleSearch | null;
    onTurnOn: () => void;
    onClose: () => void;
    /** Shows the grid with this in its search box. */
    onSearch: (name: string) => void;
    /** Everything there is about faces goes, and the search is turned off. */
    onForgetEveryone: () => void;
}

const PAGE = 48;
const FACES_AT_ONCE = 120;
const FACE_PHOTO = 1024;
/** Of the face's own size, around it. */
const ROOM = 0.35;

/** "12 photos", or "10 photos, 2 videos". */
function howMany(faces: readonly FaceIn[]): string {
    const files = [...new Set(faces.map(f => f.path))];
    const videos = files.filter(isVideo).length;
    const count = (n: number, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? '' : 's'}`;
    return [videos < files.length || videos === 0 ? count(files.length - videos, 'photo') : '', videos > 0 ? count(videos, 'video') : ''].filter(Boolean).join(', ');
}

/** A square of the photo, or the frame, around the face. */
function FaceTile({ face }: { face: FaceIn }) {
    const [shape, setShape] = useState<{ w: number; h: number } | null>(null);
    const [x, y, w, h] = face.at;
    let view = '';
    if (shape) {
        const side = Math.min(shape.w, shape.h, Math.max(w * shape.w, h * shape.h) / 1000 * (1 + 2 * ROOM));
        const start = (at: number, long: number, all: number) => Math.min(all - side, Math.max(0, (at + long / 2) / 1000 * all - side / 2));
        const left = start(x, w, shape.w);
        const top = start(y, h, shape.h);
        const pc = (n: number, of: number) => `${(100 * n / of).toFixed(2)}%`;
        view = `inset(${pc(top, shape.h)} ${pc(shape.w - left - side, shape.w)} ${pc(shape.h - top - side, shape.h)} ${pc(left, shape.w)})`;
    }
    const still = useVideoStill(face.t === undefined ? null : face.path, FACE_PHOTO, face.t);
    return (
        <img
            src={face.t === undefined ? getDisplayUrl(face.path, FACE_PHOTO) : still ?? undefined} alt="" loading="lazy"
            style={{ objectViewBox: view, visibility: shape ? 'visible' : 'hidden' } as React.CSSProperties}
            onLoad={e => setShape({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        />
    );
}

interface NameBoxProps { value: string; names: string[]; placeholder: string; onName: (name: string) => void; onTyping: (isTyping: boolean) => void }

function NameBox({ value, names, placeholder, onName, onTyping }: NameBoxProps) {
    const [text, setText] = useState(value);
    useEffect(() => setText(value), [value]);
    const saidRef = useRef(value);
    const say = () => {
        const name = text.trim();
        if (!name || name === value || name === saidRef.current) return;
        saidRef.current = name;
        onName(name);
    };
    return (
        <form className="person-name" onSubmit={e => { e.preventDefault(); say(); e.currentTarget.querySelector('input')?.blur(); }}>
            <input
                value={text} placeholder={placeholder} list="people-names" maxLength={100}
                onChange={e => setText(e.target.value)} onFocus={() => onTyping(true)} onBlur={() => { say(); onTyping(false); }}
            />
            <datalist id="people-names">{names.map(n => <option key={n} value={n} />)}</datalist>
        </form>
    );
}

type Open = { person: string } | { group: string };
type Group = FoundPeople['groups'][number];
const keyOf = (group: Group) => group[0].look;

export function PeopleModal({ isOpen, search, onTurnOn, onClose, onSearch, onForgetEveryone }: PeopleModalProps) {
    const [open, setOpen] = useState<Open | null>(null);
    const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
    const [shown, setShown] = useState(PAGE);
    const [showsHidden, setShowsHidden] = useState(false);
    const [isAsking, setIsAsking] = useState(false);
    /** Named a moment ago: gone from the page at once, rather than when the faces have been sorted again. */
    const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
    /** While a name is being typed the page stays as it is: sorted again, the card could go from under it. */
    const [held, setHeld] = useState<FoundPeople | null>(null);
    const found = held ?? search?.found;
    const onTyping = (isTyping: boolean) => setHeld(isTyping && found ? found : null);

    useEffect(() => {
        if (!isOpen) return;
        setOpen(null);
        setMarked(new Set());
        setShown(PAGE);
        setShowsHidden(false);
        setIsAsking(false);
        setHeld(null);
    }, [isOpen]);
    useEffect(() => setSettled(new Set()), [search?.found]);

    // The window owns the keyboard while it is open, as the others do: App
    // listens too, and there Backspace trashes the slide behind this one.
    const escape = () => (open ? (setOpen(null), setMarked(new Set())) : onClose());
    const escapeRef = useRef(escape);
    useEffect(() => { escapeRef.current = escape; });
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey) return;
            e.stopPropagation();
            if (e.key === 'Escape') { e.preventDefault(); escapeRef.current(); }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [isOpen]);

    if (!isOpen) return null;

    const people = search?.people ?? [];
    const facesOf = new Map(found?.known.map(k => [k.id, k.faces]));
    const named = people.filter(p => p.name)
        .map(p => ({ person: p, faces: facesOf.get(p.id) ?? [] }))
        .sort((a, b) => b.faces.length - a.faces.length || a.person.name.localeCompare(b.person.name));
    const hidden = people.filter(p => !p.name).map(p => ({ person: p, faces: facesOf.get(p.id) ?? [] }));
    const names = named.map(n => n.person.name);
    const groups = (found?.groups ?? []).filter(g => !settled.has(keyOf(g)));

    const settle = (group: Group, name: string) => {
        setHeld(null);
        setSettled(prev => new Set(prev).add(keyOf(group)));
        search?.change(all => nameFaces(all, group, name, crypto.randomUUID()));
    };

    const openPerson = open && 'person' in open ? [...named, ...hidden].find(n => n.person.id === open.person) : undefined;
    const openGroup = open && 'group' in open ? groups.find(g => keyOf(g) === open.group) : undefined;
    const openFaces = openPerson?.faces ?? openGroup;

    const status = !search ? null
        : search.model.is === 'fetching' ? `Fetching what it needs to tell people apart… ${Math.floor(search.model.share * 100)}%`
            : search.model.is === 'failed' ? `It could not be fetched${search.model.reason ? ` (${search.model.reason})` : ''}.`
                : search.progress !== null ? `Looking for faces… ${Math.floor(search.progress * 100)}%. More people turn up as it goes, and you can close this.`
                    : null;

    const personCard = ({ person, faces }: { person: Person; faces: FaceIn[] }) => (
        <div key={person.id} className="person-card" data-person={person.name}>
            <button className="person-face" title="See every face" onClick={() => setOpen({ person: person.id })}>
                {faces.length > 0 && <FaceTile key={coverOf(faces).look} face={coverOf(faces)} />}
            </button>
            {person.name
                ? <NameBox value={person.name} names={names} placeholder="Name" onTyping={onTyping} onName={name => search?.change(all => renamePerson(all, person.id, name))} />
                : <button className="text-btn" onClick={() => search?.change(all => forgetPerson(all, person.id))}>Show again</button>}
            <div className="person-count">
                {howMany(faces)}
                {person.name && faces.length > 0 && <button className="text-btn" onClick={() => onSearch(person.name)}>Show</button>}
            </div>
        </div>
    );

    return (
        <div className="dedupe-modal-overlay" role="dialog" aria-modal="true" aria-label="People">
            <div className="dedupe-modal people-modal">
                <div className="dedupe-header">
                    <span>PEOPLE</span>
                    <button className="close-btn" onClick={onClose}><FiX /></button>
                </div>
                <div className="dedupe-content">
                    {!search && (
                        <div className="step-done">
                            <h3>Find photos of a person</h3>
                            <p className="dedupe-done-note">
                                It looks for faces in your photos and puts the ones that are the same person together. You give them names, and the
                                grid's search then takes "Dad", or "Dad swimming". A 19 MB download, once. After that everything happens on this
                                computer: no photo, face or name leaves it, and nothing is written beside your photos.
                            </p>
                            <button className="retro-button primary" onClick={onTurnOn}>TURN ON</button>
                        </div>
                    )}

                    {status && <p className="shot-note people-status">{status}{search?.model.is === 'failed' && <> <button className="text-btn" onClick={search.tryAgain}>Try again</button></>}</p>}

                    {search && openFaces && (
                        <>
                            <div className="people-open">
                                <button className="text-btn" onClick={escape}><FiArrowLeft /> Everyone</button>
                                {openPerson?.person.name && <h3>{openPerson.person.name}</h3>}
                                <span className="person-count">{howMany(openFaces)}, the least alike first</span>
                                {openPerson && (
                                    <button className="text-btn" onClick={() => { search.change(all => forgetPerson(all, openPerson.person.id)); escape(); }}>Forget this name</button>
                                )}
                            </div>
                            <p className="shot-note">{openPerson ? `Click any that are not ${openPerson.person.name || 'them'}.` : 'All one person?'}</p>
                            <div className="people-faces">
                                {[...openFaces].reverse().slice(0, FACES_AT_ONCE).map(face => (
                                    <button
                                        key={`${face.look}${face.t ?? ''}${face.path}`} title={face.path.split(/[/\\]/).pop()}
                                        className={`person-face ${marked.has(face.look) ? 'marked' : ''}`}
                                        disabled={!openPerson}
                                        onClick={() => setMarked(prev => {
                                            const next = new Set(prev);
                                            if (!next.delete(face.look)) next.add(face.look);
                                            return next;
                                        })}
                                    ><FaceTile face={face} /></button>
                                ))}
                            </div>
                            {openPerson && marked.size > 0 && (
                                <div className="group-actions">
                                    <button className="retro-button primary people-not" onClick={() => {
                                        search.change(all => notThem(all, openPerson.person.id, [...marked]));
                                        setMarked(new Set());
                                    }}>NOT {(openPerson.person.name || 'them').toUpperCase()} ({marked.size})</button>
                                </div>
                            )}
                        </>
                    )}

                    {search && !openFaces && (
                        <>
                            {named.length > 0 && <div className="people-grid">{named.map(personCard)}</div>}
                            {groups.length > 0 && (
                                <>
                                    <h3 className="people-title">Who is this?</h3>
                                    <div className="people-grid">
                                        {groups.slice(0, shown).map(group => (
                                            <div key={keyOf(group)} className="person-card">
                                                <button className="person-face" title="See every face" onClick={() => setOpen({ group: keyOf(group) })}>
                                                    <FaceTile face={coverOf(group)} />
                                                </button>
                                                <NameBox value="" names={names} placeholder="Name…" onTyping={onTyping} onName={name => settle(group, name)} />
                                                <div className="person-count">
                                                    {howMany(group)}
                                                    <button className="text-btn" title="Don't show this person here" onClick={() => settle(group, '')}>Hide</button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                    {groups.length > shown && <button className="text-btn" onClick={() => setShown(n => n + PAGE)}>Show more ({(groups.length - shown).toLocaleString()})</button>}
                                </>
                            )}
                            {search.model.is === 'ready' && search.progress === null && groups.length === 0 && named.length === 0 && (
                                <div className="step-done"><h3>Nobody yet.</h3><p className="dedupe-done-note">People show up here once they are in two or more photos of the folder that is open.</p></div>
                            )}
                            {showsHidden && <div className="people-grid">{hidden.map(personCard)}</div>}
                            <div className="people-foot">
                                {hidden.length > 0 && !showsHidden && <button className="text-btn" onClick={() => setShowsHidden(true)}>Show hidden ({hidden.length})</button>}
                                {isAsking
                                    ? <span>This deletes every face and name. <button className="text-btn people-forget" onClick={onForgetEveryone}>Delete them</button> <button className="text-btn" onClick={() => setIsAsking(false)}>Keep</button></span>
                                    : <button className="text-btn" onClick={() => setIsAsking(true)}>Forget everyone</button>}
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
