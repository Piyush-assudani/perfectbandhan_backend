/**
 * Ashtakoota (36 guna) matching.
 *
 * Everything depends on the sidereal position of the Moon at birth. It is computed with the main
 * terms of Meeus, "Astronomical Algorithms" ch. 47 (within about 0.02 degrees) and the Lahiri ayanamsa.
 * Birth times are taken as Indian Standard Time. Schools differ slightly on the Vashya, Yoni and
 * Gana tables, so a pandit's total can be a point or two away from this one.
 */
const RAD = Math.PI / 180;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const NAKSHATRA_SPAN = 360 / 27;

const normalize = (degrees) => ((degrees % 360) + 360) % 360;

// [D, M, M', F, coefficient in 1e-6 degrees]
const MOON_TERMS = [
  [0, 0, 1, 0, 6288774], [2, 0, -1, 0, 1274027], [2, 0, 0, 0, 658314], [0, 0, 2, 0, 213618],
  [0, 1, 0, 0, -185116], [0, 0, 0, 2, -114332], [2, 0, -2, 0, 58793], [2, -1, -1, 0, 57066],
  [2, 0, 1, 0, 53322], [2, -1, 0, 0, 45758], [0, 1, -1, 0, -40923], [1, 0, 0, 0, -34720],
  [0, 1, 1, 0, -30383], [2, 0, 0, -2, 15327], [0, 0, 1, 2, -12528], [0, 0, 1, -2, 10980],
  [4, 0, -1, 0, 10675], [0, 0, 3, 0, 10034], [4, 0, -2, 0, 8548], [2, 1, -1, 0, -7888],
  [2, 1, 0, 0, -6766], [1, 0, -1, 0, -5163], [1, 1, 0, 0, 4987], [2, -1, 1, 0, 4036],
  [2, 0, 2, 0, 3994], [4, 0, 0, 0, 3861], [2, 0, -3, 0, 3665], [0, 1, -2, 0, -2689]
];

const julianCenturies = (date) => (date.getTime() / 86400000 + 2440587.5 - 2451545) / 36525;

/** Tropical longitude of the Moon in degrees. */
function moonLongitude(date) {
  const T = julianCenturies(date);
  const L = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T;
  const D = 297.8501921 + 445267.1114034 * T - 0.0018819 * T * T;
  const M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T * T;
  const Mp = 134.9633964 + 477198.8675055 * T + 0.0087414 * T * T;
  const F = 93.272095 + 483202.0175233 * T - 0.0036539 * T * T;
  const E = 1 - 0.002516 * T - 0.0000074 * T * T;

  let sum = 0;
  for (const [d, m, mp, f, coefficient] of MOON_TERMS) {
    sum += coefficient * E ** Math.abs(m) * Math.sin((d * D + m * M + mp * Mp + f * F) * RAD);
  }
  sum += 3958 * Math.sin((119.75 + 131.849 * T) * RAD);
  sum += 1962 * Math.sin((L - F) * RAD);
  sum += 318 * Math.sin((53.09 + 479264.29 * T) * RAD);
  return normalize(L + sum / 1e6);
}

const lahiriAyanamsa = (date) => 23.85306 + 1.39697 * julianCenturies(date);

const NAKSHATRAS = [
  'Ashwini', 'Bharani', 'Krittika', 'Rohini', 'Mrigashira', 'Ardra', 'Punarvasu', 'Pushya', 'Ashlesha',
  'Magha', 'Purva Phalguni', 'Uttara Phalguni', 'Hasta', 'Chitra', 'Swati', 'Vishakha', 'Anuradha', 'Jyeshtha',
  'Mula', 'Purva Ashadha', 'Uttara Ashadha', 'Shravana', 'Dhanishta', 'Shatabhisha',
  'Purva Bhadrapada', 'Uttara Bhadrapada', 'Revati'
];
const RASHIS = [
  'Mesh', 'Vrishabh', 'Mithun', 'Kark', 'Simha', 'Kanya', 'Tula', 'Vrishchik', 'Dhanu', 'Makar', 'Kumbh', 'Meen'
];

/** Accepts "10:30", "22:05" and "10:30 AM". Returns minutes after midnight, or null. */
function parseBirthTime(text) {
  const match = /^\s*(\d{1,2}):(\d{2})\s*([ap])?\.?m?\.?\s*$/i.exec(String(text || '').replace(/[\u202f\u00a0]/g, ' '));
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const half = match[3] && match[3].toLowerCase();
  if (minute > 59 || hour > 23 || (half && (hour < 1 || hour > 12))) return null;
  if (half) hour = (hour % 12) + (half === 'p' ? 12 : 0);
  return hour * 60 + minute;
}

/** Moon sign and nakshatra of a profile, or null when the birth details are incomplete. */
function birthMoon(profile) {
  const minutes = profile && parseBirthTime(profile.birthTime);
  const dob = profile && profile.dob ? new Date(profile.dob) : null;
  if (minutes === null || minutes === undefined || !dob || isNaN(dob.getTime())) return null;

  // The date is stored as midnight, in UTC or in IST depending on the server; both give the right day here
  const day = new Date(dob.getTime() + IST_OFFSET_MS);
  const midnightIst = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()) - IST_OFFSET_MS;
  const birth = new Date(midnightIst + minutes * 60000);

  const longitude = normalize(moonLongitude(birth) - lahiriAyanamsa(birth));
  const nakshatra = Math.floor(longitude / NAKSHATRA_SPAN);
  const rashi = Math.floor(longitude / 30);
  return { longitude, nakshatra, rashi, nakshatraName: NAKSHATRAS[nakshatra], rashiName: RASHIS[rashi] };
}

// ─── The eight kootas ───────────────────────────────────────────────────────

// By rashi: Brahmin 4, Kshatriya 3, Vaishya 2, Shudra 1
const VARNA = [3, 2, 1, 4, 3, 2, 1, 4, 3, 2, 1, 4];

// 0 Chatushpada, 1 Manav, 2 Jalachar, 3 Vanachar, 4 Keeta
function vashyaGroup({ rashi, longitude }) {
  const isSecondHalf = longitude % 30 >= 15;
  if (rashi === 8) return isSecondHalf ? 0 : 1;
  if (rashi === 9) return isSecondHalf ? 2 : 0;
  return [0, 0, 1, 2, 3, 1, 1, 4, 1, 0, 1, 2][rashi];
}
const VASHYA = [
  [2, 1, 1, 0.5, 1],
  [1, 2, 0.5, 0, 1],
  [1, 0.5, 2, 1, 1],
  [0.5, 0, 1, 2, 0],
  [1, 1, 1, 0, 2]
];

// Horse, Elephant, Sheep, Serpent, Dog, Cat, Rat, Cow, Buffalo, Tiger, Deer, Monkey, Mongoose, Lion
const YONI_OF = [0, 1, 2, 3, 3, 4, 5, 2, 5, 6, 6, 7, 8, 9, 8, 9, 10, 10, 4, 11, 12, 11, 13, 0, 13, 7, 1];
const YONI = [
  [4, 2, 2, 3, 2, 2, 2, 1, 0, 1, 3, 3, 2, 1],
  [2, 4, 3, 3, 2, 2, 2, 2, 3, 1, 2, 3, 2, 0],
  [2, 3, 4, 2, 1, 2, 1, 3, 3, 1, 2, 0, 3, 1],
  [3, 3, 2, 4, 2, 1, 1, 1, 1, 2, 2, 2, 0, 2],
  [2, 2, 1, 2, 4, 2, 1, 2, 2, 1, 0, 2, 1, 1],
  [2, 2, 2, 1, 2, 4, 0, 2, 2, 1, 3, 3, 2, 1],
  [2, 2, 1, 1, 1, 0, 4, 2, 2, 2, 2, 2, 1, 2],
  [1, 2, 3, 1, 2, 2, 2, 4, 3, 0, 3, 2, 2, 1],
  [0, 3, 3, 1, 2, 2, 2, 3, 4, 1, 2, 2, 2, 1],
  [1, 1, 1, 2, 1, 1, 2, 0, 1, 4, 1, 1, 2, 1],
  [3, 2, 2, 2, 0, 3, 2, 3, 2, 1, 4, 2, 2, 1],
  [3, 3, 0, 2, 2, 3, 2, 2, 2, 1, 2, 4, 3, 2],
  [2, 2, 3, 0, 1, 2, 1, 2, 2, 2, 2, 3, 4, 2],
  [1, 0, 1, 2, 1, 1, 2, 1, 1, 1, 1, 2, 2, 4]
];

const LORD_OF = ['Mars', 'Venus', 'Mercury', 'Moon', 'Sun', 'Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Saturn', 'Jupiter'];
const FRIENDS = {
  Sun: ['Moon', 'Mars', 'Jupiter'], Moon: ['Sun', 'Mercury'], Mars: ['Sun', 'Moon', 'Jupiter'],
  Mercury: ['Sun', 'Venus'], Jupiter: ['Sun', 'Moon', 'Mars'], Venus: ['Mercury', 'Saturn'], Saturn: ['Mercury', 'Venus']
};
const ENEMIES = {
  Sun: ['Venus', 'Saturn'], Moon: [], Mars: ['Mercury'], Mercury: ['Moon'],
  Jupiter: ['Mercury', 'Venus'], Venus: ['Sun', 'Moon'], Saturn: ['Sun', 'Moon', 'Mars']
};
function maitriPoints(a, b) {
  if (a === b) return 5;
  const view = (from, to) => (FRIENDS[from].includes(to) ? 'F' : ENEMIES[from].includes(to) ? 'E' : 'N');
  const pair = [view(a, b), view(b, a)].sort().join('');
  return { FF: 5, FN: 4, NN: 3, EF: 1, EN: 0.5, EE: 0 }[pair];
}

// 0 Deva, 1 Manushya, 2 Rakshasa
const GANA_OF = [0, 1, 2, 1, 0, 1, 0, 0, 2, 2, 1, 1, 0, 2, 0, 2, 0, 2, 2, 1, 1, 0, 2, 2, 1, 1, 0];
const GANA = [[6, 6, 0], [5, 6, 0], [1, 0, 6]]; // [groom][bride]

// 0 Adi, 1 Madhya, 2 Antya
const NADI_OF = [0, 1, 2, 2, 1, 0, 0, 1, 2, 2, 1, 0, 0, 1, 2, 2, 1, 0, 0, 1, 2, 2, 1, 0, 0, 1, 2];

/** One direction of Tara: counting from one nakshatra to the other, 3rd, 5th and 7th are inauspicious. */
const taraPoints = (from, to) => ([3, 5, 7].includes((((to - from + 27) % 27) + 1) % 9) ? 0 : 1.5);

function bhakootPoints(a, b) {
  const distance = ((b - a + 12) % 12) + 1;
  return [2, 12, 5, 9, 6, 8].includes(distance) ? 0 : 7;
}

/**
 * Full matching for two profiles. Returns null when either one has no usable birth date and time.
 * The order of the arguments does not matter; the gender decides who is groom and who is bride.
 */
function matchKundali(a, b) {
  const [groom, bride] = a && a.gender === 'Female' ? [b, a] : [a, b];
  const g = birthMoon(groom);
  const br = birthMoon(bride);
  if (!g || !br) return null;

  const kootas = [
    { name: 'Varna', meaning: 'Values and outlook', max: 1, points: VARNA[g.rashi] >= VARNA[br.rashi] ? 1 : 0 },
    { name: 'Vashya', meaning: 'Mutual attraction', max: 2, points: VASHYA[vashyaGroup(g)][vashyaGroup(br)] },
    {
      name: 'Tara', meaning: 'Health and fortune', max: 3,
      points: taraPoints(br.nakshatra, g.nakshatra) + taraPoints(g.nakshatra, br.nakshatra)
    },
    { name: 'Yoni', meaning: 'Closeness', max: 4, points: YONI[YONI_OF[g.nakshatra]][YONI_OF[br.nakshatra]] },
    { name: 'Graha Maitri', meaning: 'Friendship', max: 5, points: maitriPoints(LORD_OF[g.rashi], LORD_OF[br.rashi]) },
    { name: 'Gana', meaning: 'Temperament', max: 6, points: GANA[GANA_OF[g.nakshatra]][GANA_OF[br.nakshatra]] },
    { name: 'Bhakoot', meaning: 'Family and prosperity', max: 7, points: bhakootPoints(g.rashi, br.rashi) },
    { name: 'Nadi', meaning: 'Health of children', max: 8, points: NADI_OF[g.nakshatra] === NADI_OF[br.nakshatra] ? 0 : 8 }
  ];
  const describe = (moon) => ({ rashi: moon.rashiName, nakshatra: moon.nakshatraName });
  return {
    score: kootas.reduce((sum, koota) => sum + koota.points, 0),
    kootas,
    groom: describe(g),
    bride: describe(br)
  };
}

module.exports = { moonLongitude, lahiriAyanamsa, parseBirthTime, birthMoon, matchKundali, YONI, VASHYA };
