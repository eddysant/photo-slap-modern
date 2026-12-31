#!/usr/bin/env python3
"""Makes src/assets/places.json, the towns, regions and countries the search by place knows.

It is run by hand, when the names should be brought up to date:

    pip download geonamescache==3.0.2 --no-deps     (unzip it)
    npm pack cities.json@1.1.67 wordlist-english@1.2.1     (unpack both)
    python3 scripts/build-places.py <geonamescache/data> <cities.json/package> <wordlist-english/package>

The places are GeoNames' (CC BY 4.0, public/licenses/geonames.txt): every town
of a thousand people or more. The word list only says which of their names are
ordinary words, so that "sunset" is not taken for Sunset, Florida.
"""
import base64
import json
import math
import re
import struct
import sys
from pathlib import Path

gc, regions_dir, words_dir = map(Path, sys.argv[1:4])
root = Path(__file__).resolve().parent.parent
read = lambda p: json.loads(p.read_text('utf8'))

COUNTRY_NAMES = {
    'NL': 'Netherlands', 'BQ': 'Bonaire', 'CD': 'DR Congo', 'CG': 'Congo', 'PS': 'Palestine', 'MO': 'Macau',
    'BL': 'Saint Barthélemy', 'CW': 'Curaçao', 'RE': 'Réunion', 'VI': 'US Virgin Islands', 'SJ': 'Svalbard',
    'TC': 'Turks and Caicos', 'BS': 'Bahamas', 'CV': 'Cape Verde', 'TL': 'East Timor', 'ST': 'São Tomé',
}
COUNTRY_ALSO = {
    'US': ['USA', 'America', 'United States of America', 'the States'], 'GB': ['UK', 'Britain', 'Great Britain'],
    'AE': ['UAE', 'Emirates'], 'KR': ['Korea'], 'CZ': ['Czech Republic'], 'NL': ['Holland'], 'TR': ['Türkiye'], 'MM': ['Burma'],
    'VA': ['Vatican City'], 'CV': ['Cabo Verde'], 'CI': ["Côte d'Ivoire"], 'SZ': ['Swaziland'], 'MK': ['Macedonia'],
    'BA': ['Bosnia'], 'DO': ['the Dominican'], 'TT': ['Trinidad', 'Tobago'], 'AG': ['Antigua'], 'KN': ['Saint Kitts'], 'VC': ['Saint Vincent'],
}
# What people call them. The names are GeoNames' own, with the country.
TOWN_ALSO = {
    ('New York City', 'US'): ['New York', 'NYC'], ('Los Angeles', 'US'): ['LA'], ('San Francisco', 'US'): ['SF'],
    ('Washington', 'US'): ['Washington DC', 'DC'], ('Québec', 'CA'): ['Quebec City'], ('Ho Chi Minh City', 'VN'): ['Saigon'],
    ('Mumbai', 'IN'): ['Bombay'], ('Kolkata', 'IN'): ['Calcutta'], ('Kyiv', 'UA'): ['Kiev'], ('Mexico City', 'MX'): ['CDMX'],
    ('Rome', 'IT'): ['Roma'], ('Florence', 'IT'): ['Firenze'], ('Venice', 'IT'): ['Venezia'], ('Milan', 'IT'): ['Milano'],
    ('Naples', 'IT'): ['Napoli'], ('Turin', 'IT'): ['Torino'], ('Munich', 'DE'): ['München'], ('Köln', 'DE'): ['Cologne'],
    ('Vienna', 'AT'): ['Wien'], ('Prague', 'CZ'): ['Praha'], ('Lisbon', 'PT'): ['Lisboa'], ('Copenhagen', 'DK'): ['København'],
    ('Bengaluru', 'IN'): ['Bangalore'], ('Geneva', 'CH'): ['Genève'], ('Zürich', 'CH'): ['Zurich'], ('Sevilla', 'ES'): ['Seville'],
    ('Brussels', 'BE'): ['Bruxelles', 'Brussel'], ('Gent', 'BE'): ['Ghent'], ('Beijing', 'CN'): ['Peking'], ('The Hague', 'NL'): ['Den Haag'],
}
KIND = 'Province|Region|Department|District|Governorate|Oblast|Prefecture|Parish|County|Municipality|State|Krai|Division|Voivodeship|Canton'
KIND_FIRST = re.compile(rf'^(?:{KIND}|City|Commune|Republic|Autonomous Region|Union Territory) of (?:the )?', re.I)
KIND_LAST = re.compile(rf'(?: (?:{KIND})|-do|-si)$', re.I)
short = lambda name: KIND_LAST.sub('', KIND_FIRST.sub('', name)) or name

level = {}
for n in (50, 40, 35, 20, 10):
    level.update(dict.fromkeys(read(words_dir / f'english-words-{n}.json'), n))
activities = {word for name in read(root / 'src/assets/activities.json') for word in [name.lower()]}


def is_word(name, population):
    """Whether it has to be asked for as "in Sunset". A place that large is what the word means."""
    if len(name) < 3 or name.lower() in activities:
        return True
    n = level.get(name.lower())
    return n is not None and population < {10: 300_000, 20: 300_000, 35: 100_000, 40: 100_000, 50: 10_000}[n]


u16 = lambda values: base64.b64encode(struct.pack(f'<{len(values)}H', *values)).decode()
u8 = lambda values: base64.b64encode(bytes(values)).decode()

continents = {c: read(gc / 'continents.json')[c]['asciiName'] for c in ('AF', 'AN', 'AS', 'EU', 'NA', 'OC', 'SA')}
continent_at = list(continents)
raw = {c: v for c, v in read(gc / 'countries.json').items() if c not in ('CS', 'AN')}
country_at = {code: i for i, code in enumerate(raw)}
countries = [
    [COUNTRY_NAMES.get(code, c['name'].strip()), continent_at.index(c['continentcode']), *COUNTRY_ALSO.get(code, [])]
    for code, c in raw.items()
]

towns = sorted(read(gc / 'cities1000.json').values(), key=lambda t: t['latitude'])
named = {r['code']: r['name'] for r in read(regions_dir / 'admin1.json')}
region_at, regions = {}, []
for t in towns:
    code = f"{t['countrycode']}.{t['admin1code']}"
    if code not in region_at:
        region_at[code] = len(regions)
        name = short(named[code]) if code in named else ''
        regions.append([name, country_at[t['countrycode']], int(is_word(name, 0))])

also = {}
for i, t in enumerate(towns):
    names = TOWN_ALSO.get((t['name'], t['countrycode']))
    # The one people mean, not the Washington of a thousand people.
    if names and t['population'] == max(o['population'] for o in towns if (o['name'], o['countrycode']) == (t['name'], t['countrycode'])):
        also[i] = names
missing = set(TOWN_ALSO) - {(towns[i]['name'], towns[i]['countrycode']) for i in also}
assert not missing, missing

names = [re.sub(r'-shi$', '', t['name']) if t['countrycode'] == 'JP' else t['name'] for t in towns]
assert not any('\n' in n for n in names)
out = {
    'continents': list(continents.values()),
    # name, continent, other names
    'countries': countries,
    # name, country, whether it is an ordinary word
    'regions': regions,
    'towns': {
        'names': '\n'.join(names),
        'also': also,
        'words': [i for i, t in enumerate(towns) if is_word(names[i], t['population'])],
        # By latitude, south first. A 65,535th of the way around each, so within 300m.
        'lat': u16([round((t['latitude'] + 90) / 180 * 65535) for t in towns]),
        'lon': u16([round((t['longitude'] + 180) / 360 * 65535) for t in towns]),
        'region': u16([region_at[f"{t['countrycode']}.{t['admin1code']}"] for t in towns]),
        # Thirty times the logarithm of how many live there.
        'size': u8([round(30 * math.log10(max(t['population'], 1))) for t in towns]),
    },
}
to = root / 'src/assets/places.json'
to.write_text(json.dumps(out, ensure_ascii=False, separators=(',', ':')), 'utf8')
print(f'{len(towns)} towns, {len(regions)} regions, {len(countries)} countries, {len(out["towns"]["words"])} words; {to.stat().st_size / 1e6:.1f} MB')
