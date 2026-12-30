import type { KnownLook } from './describe';

/**
 * Searching for people doing things: swimming, playing soccer, blowing out
 * candles.
 *
 * Any words can be searched for as a description, but how well that goes
 * depends on the words: "a sports game" found a quarter of the sports photos,
 * and "eating" one photo in six of everything. So what each of these looks
 * like was learned from labelled photos instead (`assets/activities.json`),
 * in the numbers every photo already has: nothing is looked at again.
 */

/** What the search knows, and other ways to ask for it. */
const ACTIVITIES: Readonly<Record<string, string>> = {
    'archery': 'bow and arrow',
    'barbecue': 'bbq|barbeque|grilling|cookout|barbecuing',
    'baseball': 'softball|baseball player',
    'basketball': 'shooting hoops|basketball player',
    'blowing out candles': 'blowing candles|blowing out birthday candles|blowing out the candles on a cake',
    'boating': 'on a boat|in a boat|boat ride|speedboat|motorboat|speedboating',
    'board games': 'chess|board game|card game|card games|playing cards|playing chess',
    'bowling': 'bowling alley',
    'boxing': 'kickboxing|boxer|boxing ring',
    'brushing teeth': 'brushing their teeth|brushing her teeth|brushing his teeth',
    'camping': 'camp|campsite|campground|camping trip',
    'carrying a baby': 'holding a baby|cradling a baby|holding a newborn',
    'climbing': 'rock climbing|mountain climbing|climbing wall|mountaineering|bouldering',
    'concert': 'band|playing music|gig|live music|on stage|playing drums|drummer|musicians',
    'cooking': 'cook|chef|baking|making dinner|making food|in the kitchen cooking',
    'cricket': '',
    'cycling': 'bike riding|bicycling|riding a bike|riding a bicycle|riding bikes|riding their bikes|biking|cyclist|bike ride|bike race|mountain biking|on a bike|on bikes',
    'dancing': 'dance|dancer|ballet|ballroom dancing',
    'drinking': 'drinks|having a drink|drinking wine|drinking beer',
    'eating': 'eat|having dinner|having lunch|having breakfast|having a meal|eating dinner|eating lunch|eating food',
    'feeding animals': 'feeding an animal|feeding ducks|feeding a giraffe|feeding a horse|feeding birds',
    'fishing': 'fisherman|fly fishing|holding a fish|caught a fish',
    'flying a kite': 'flying kites|kite flying',
    'football': 'american football',
    'frisbee': 'throwing a frisbee|catching a frisbee|ultimate frisbee',
    'gardening': 'planting|gardener',
    'golf': 'golfing|golfer|mini golf',
    'graduation': 'graduating|graduate|cap and gown',
    'group photo': 'team photo|class photo|family photo|group picture|group shot|family portrait|posing for a photo|posing for a picture',
    'gym': 'working out|workout|exercising|exercise|lifting weights|weightlifting|at the gym',
    'gymnastics': 'gymnast',
    'hiking': 'hike|hiker|backpacking|trekking',
    'hockey': 'ice hockey|hockey player',
    'horse riding': 'horseback riding|riding a horse|riding horses|on a horse|horseback|on horseback|equestrian',
    'hugging': 'hug|embracing|cuddling',
    'ice skating': 'figure skating|skating rink|ice rink',
    'jumping': 'jump|leaping|jumping in the air',
    'kayaking': 'kayak|canoeing|canoe|rafting|white water rafting|paddling',
    'kissing': 'kiss',
    'knitting': 'sewing|crochet|crocheting',
    'martial arts': 'karate|judo|taekwondo',
    'motorcycling': 'riding a motorcycle|riding motorcycles|on a motorcycle|motorbiking|riding a motorbike|motorcycle race|dirt biking',
    'on the phone': 'talking on the phone|texting|talking on a phone|looking at a phone|on a phone|using a phone',
    'parade': 'marching band|marching',
    'party': 'birthday party|partying|celebrating|celebration',
    'picnic': 'picnicking|having a picnic',
    'playground': 'on a swing|on the swings|swinging|swings|on a slide|jungle gym',
    'playing guitar': 'guitar|guitarist|playing the guitar',
    'playing piano': 'piano|pianist|playing the piano',
    'pool': 'swimming pool|poolside|pool party|by the pool',
    'pool table': 'billiards|playing pool|snooker|shooting pool',
    'reading': 'reading a book|reading books|reading a newspaper|reading a story',
    'roller skating': 'rollerblading|roller blading|rollerskating|roller derby|inline skating',
    'rowing': 'rowing a boat|rower|rowers',
    'rugby': 'rugby player',
    'running': 'run|jogging|runner|marathon|running a race|race',
    'sailing': 'sail|sailboat|sailboats',
    'scuba diving': 'scuba|snorkeling|snorkelling|scuba diver',
    'selfie': 'taking a selfie|selfies',
    'shopping': 'at the mall|grocery shopping|in a store',
    'singing': 'sing|singer|karaoke|choir',
    'skateboarding': 'skate park|skatepark|skateboarder|riding a skateboard',
    'skiing': 'skier|ski trip|cross country skiing|downhill skiing',
    'sledding': 'sled|sledging|tobogganing|toboggan',
    'sleeping': 'asleep|napping|nap|sleep|taking a nap',
    'snowboarding': 'snowboarder',
    'soccer': 'football soccer|soccer player',
    'speech': 'giving a speech|public speaking|giving a presentation|giving a talk',
    'sports': 'sport|athletes|athlete|team sports',
    'sunbathing': 'tanning|lying on the beach|laying on the beach|sun tanning',
    'surfing': 'surf|surfer|riding a wave|catching a wave',
    'swimming': 'swim|swimmer|going for a swim',
    'table tennis': 'ping pong|pingpong',
    'taking photos': 'taking a photo|taking pictures|taking a picture|photographer',
    'tennis': 'tennis player|tennis court',
    'trampoline': 'trampolining|jumping on a trampoline',
    'using a computer': 'using a laptop|on a computer|on a laptop|working on a computer|working on a laptop|at a computer',
    'video games': 'gaming|playing video games|playing nintendo|playing xbox|gamer',
    'volleyball': 'beach volleyball',
    'walking a dog': 'walking the dog|dog walking|walking dogs|walking the dogs',
    'water skiing': 'waterskiing|wakeboarding|kitesurfing|kiteboarding|parasailing|jet skiing',
    'wedding': 'getting married|bride|groom|bride and groom|marriage|wedding ceremony',
    'wrestling': 'wrestler',
    'yoga': 'doing yoga|yoga class',
};

/** For the grid's menu. */
export const ACTIVITY_NAMES: readonly string[] = Object.keys(ACTIVITIES);

/** Says nothing about which photos: "someone fishing" is "fishing". */
const ANYONE = new Set('a an the some my our their his her this that is are was were people person persons someone somebody everyone us we me i'.split(' '));
/** Says who, which only settles the order. */
const WHO = new Set(('kid kids child children boy boys girl girls baby babies toddler toddlers man men guy guys woman women lady ladies teenager teenagers teen teens '
    + 'dad mom mum father mother grandpa grandma grandfather grandmother son daughter brother sister family friend friends couple old young little two three group').split(' '));
/** Around the name of one: "playing in the pool", "a soccer game". */
const AROUND = new Set('playing play plays doing do does going go goes went having in on at of with and while together game games match practice player players photo photos picture pictures'.split(' '));

const without = (words: readonly string[], ...sets: ReadonlySet<string>[]) => words.filter(w => !sets.some(s => s.has(w)));
const plain = (text: string) => without(text.split(' '), ANYONE).join(' ');
const BY_WORDS = new Map(Object.entries(ACTIVITIES).flatMap(([name, others]) =>
    [name, ...others.split('|').filter(Boolean)].map((words): [string, string] => [plain(words), name])));

/**
 * The activity a search asks for, and whether it says more than that ("kids
 * playing soccer"). Null for one with anything else in it: a wedding cake is
 * not a wedding.
 */
export function activityIn(query: string): { name: string; saysWho: boolean } | null {
    const words = without(query.trim().toLowerCase().split(/[\s,.!?]+/), ANYONE);
    const what = without(words, WHO);
    // In this order: "family photo" is one of them, and "playing pool" is not "in the pool".
    const whole = BY_WORDS.get(words.join(' '));
    if (whole) return { name: whole, saysWho: false };
    const name = BY_WORDS.get(what.join(' ')) ?? BY_WORDS.get(without(what, AROUND).join(' '));
    return name ? { name, saysWho: what.length < words.length } : null;
}

/** What one looks like: how much each of a look's numbers counts, and what the sum has to reach. */
export interface LearnedActivity { counts: Int8Array; enough: number }

/** How far a photo is past what is enough; below nothing, it is not one. */
export function activityFit({ counts, enough }: LearnedActivity, { numbers, length }: Pick<KnownLook, 'numbers' | 'length'>): number {
    let sum = 0;
    for (let i = 0; i < counts.length; i++) sum += counts[i] * numbers[i];
    return sum / length - enough;
}
