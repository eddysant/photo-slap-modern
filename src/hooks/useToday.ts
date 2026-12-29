import { useEffect, useState } from 'react';
import { dayKey } from '../onThisDay';

/** Today's key, changing at midnight: a photo frame runs for weeks. Null while it is not wanted. */
export function useToday(isWanted: boolean): string | null {
    const [today, setToday] = useState(() => dayKey());
    useEffect(() => {
        if (!isWanted) return;
        // Asked every minute rather than timed to midnight: a Mac that sleeps through it wakes up right.
        const check = () => setToday(dayKey());
        check();
        const timer = setInterval(check, 60_000);
        return () => clearInterval(timer);
    }, [isWanted]);
    return isWanted ? today : null;
}
