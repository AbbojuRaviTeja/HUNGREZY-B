/**
 * Synthetic demo data for local development and the docs' query plans.
 *
 * Nothing here comes from Yelp: names, places and reviews are generated from
 * a fixed PRNG seed, so every run produces exactly the same rows and the same
 * ids (seeding twice is a no-op). Emails use the reserved example.com domain.
 */
import { createHash } from 'node:crypto';

/** Deterministic UUID (RFC 4122 layout, version nibble 4) from a key. */
export function seedId(key: string): string {
  const hex = createHash('sha256').update(`hungrezy-seed:${key}`).digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

/** mulberry32: tiny, fast, good enough for fake data. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const CUISINES = [
  'Thai',
  'Italian',
  'Mexican',
  'Japanese',
  'Sushi Bars',
  'Indian',
  'Chinese',
  'Pizza',
  'Burgers',
  'Vegan',
  'Mediterranean',
  'Korean',
] as const;

export const CATEGORIES = [
  'Restaurants',
  'Food',
  'Bars',
  'Cafes',
  'Breakfast & Brunch',
  'Desserts',
  'Fast Food',
] as const;

const CITIES = [
  { city: 'Philadelphia', state: 'PA', lat: 39.9526, lng: -75.1652 },
  { city: 'Tampa', state: 'FL', lat: 27.9506, lng: -82.4572 },
] as const;

const ADJECTIVES = [
  'Golden',
  'Little',
  'Corner',
  'Blue',
  'Old Town',
  'Lucky',
  'Green',
  'Harbor',
];
const NOUNS = [
  'Kitchen',
  'Table',
  'House',
  'Garden',
  'Spoon',
  'Bistro',
  'Grill',
  'Counter',
];

const MENU_ITEMS: Record<string, [string, number, string[]][]> = {
  Thai: [
    ['Pad Thai', 1450, []],
    ['Green Curry', 1550, ['gluten-free']],
    ['Tofu Larb', 1250, ['vegan']],
  ],
  Italian: [
    ['Margherita', 1300, ['vegetarian']],
    ['Cacio e Pepe', 1700, ['vegetarian']],
    ['Osso Buco', 2900, []],
  ],
  Mexican: [
    ['Tacos al Pastor', 1200, []],
    ['Bean Burrito', 1100, ['vegetarian']],
    ['Elote', 600, ['gluten-free']],
  ],
  Japanese: [
    ['Tonkotsu Ramen', 1600, []],
    ['Gyoza', 800, []],
    ['Edamame', 500, ['vegan']],
  ],
  'Sushi Bars': [
    ['Salmon Nigiri', 900, ['gluten-free']],
    ['Avocado Roll', 700, ['vegan']],
    ['Omakase', 6500, []],
  ],
  Indian: [
    ['Chana Masala', 1300, ['vegan']],
    ['Butter Chicken', 1700, []],
    ['Garlic Naan', 400, ['vegetarian']],
  ],
  Chinese: [
    ['Mapo Tofu', 1400, []],
    ['Dan Dan Noodles', 1300, []],
    ['Bok Choy', 900, ['vegan']],
  ],
  Pizza: [
    ['Pepperoni Slice', 450, []],
    ['White Pie', 2100, ['vegetarian']],
    ['Garlic Knots', 600, ['vegetarian']],
  ],
  Burgers: [
    ['Classic Burger', 1300, []],
    ['Veggie Burger', 1250, ['vegetarian']],
    ['Fries', 500, ['vegan']],
  ],
  Vegan: [
    ['Grain Bowl', 1400, ['vegan']],
    ['Jackfruit Tacos', 1300, ['vegan']],
    ['Cashew Cheesecake', 900, ['vegan']],
  ],
  Mediterranean: [
    ['Falafel Plate', 1350, ['vegan']],
    ['Chicken Shawarma', 1500, []],
    ['Hummus', 700, ['vegan']],
  ],
  Korean: [
    ['Bibimbap', 1500, []],
    ['Kimchi Pancake', 1100, ['vegetarian']],
    ['Bulgogi', 1900, []],
  ],
};

const REVIEW_TEXT: Record<number, string[]> = {
  1: ['Cold food and a long wait.', 'Would not come back.'],
  2: ['Okay, but overpriced for what it is.', 'Service was slow tonight.'],
  3: ['Decent, nothing special.', 'Fine for a quick bite.'],
  4: ['Really good, will be back.', 'Friendly staff and solid food.'],
  5: ['Best meal I have had in months.', 'Outstanding, book ahead.'],
};

export interface SeedRestaurant {
  id: string;
  name: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  latitude: number;
  longitude: number;
  priceLevel: number;
  isOpen: boolean;
  deleted: boolean;
  categories: string[];
  cuisines: string[];
  menus: {
    id: string;
    name: string;
    position: number;
    items: {
      id: string;
      name: string;
      priceCents: number;
      dietaryTags: string[];
      position: number;
    }[];
  }[];
}

export interface SeedUser {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  displayName: string;
  homeCity: string;
  preference: {
    cuisines: string[];
    priceLevels: number[];
    dietary: string[];
    homeLatitude: number;
    homeLongitude: number;
    maxDistanceKm: number;
  } | null;
}

export interface SeedData {
  restaurants: SeedRestaurant[];
  users: SeedUser[];
  reviews: {
    id: string;
    userId: string;
    restaurantId: string;
    rating: number;
    text: string;
    createdAt: Date;
  }[];
  saved: { userId: string; restaurantId: string; createdAt: Date }[];
  modelVersion: string;
  request: {
    id: string;
    userId: string;
    k: number;
    radiusKm: number;
    createdAt: Date;
    impressions: {
      position: number;
      restaurantId: string;
      score: number;
      source: 'CONTENT' | 'COLLABORATIVE' | 'POPULARITY' | 'GEOGRAPHIC';
      exposedAt: Date | null;
    }[];
    feedback: { restaurantId: string; type: 'LIKE' | 'NOT_INTERESTED' }[];
  };
  interactions: {
    clientEventId: string;
    userId: string;
    restaurantId: string;
    type:
      | 'IMPRESSION'
      | 'CLICK'
      | 'VIEW'
      | 'SAVE'
      | 'VISIT'
      | 'RATING'
      | 'REVIEW'
      | 'DISMISS'
      | 'SHARE';
    surface: 'RECOMMENDATION' | 'SEARCH' | 'NEARBY' | 'DETAIL' | null;
    requestId: string | null;
    position: number | null;
    value: number | null;
    occurredAt: Date;
  }[];
}

const pick = <T>(rand: () => number, items: readonly T[]): T =>
  items[Math.floor(rand() * items.length)];

/** Everything the seed writes, as plain data. `now` anchors all timestamps. */
export function buildSeedData(now: Date, restaurantsPerCity = 20): SeedData {
  const rand = prng(20261230);
  const day = 86_400_000;
  const ago = (days: number) => new Date(now.getTime() - days * day);

  const restaurants: SeedRestaurant[] = [];
  for (const place of CITIES) {
    for (let i = 0; i < restaurantsPerCity; i++) {
      const key = `${place.city}-${i}`;
      const cuisine =
        CUISINES[(i + (place.city === 'Tampa' ? 5 : 0)) % CUISINES.length];
      const second = rand() < 0.3 ? pick(rand, CUISINES) : undefined;
      const cuisines = [...new Set([cuisine, ...(second ? [second] : [])])];
      // Within ~6 km of the centre: a usable spread for radius queries.
      const lat = place.lat + (rand() - 0.5) * 0.11;
      const lng = place.lng + (rand() - 0.5) * 0.13;
      const items = MENU_ITEMS[cuisine];
      restaurants.push({
        id: seedId(`restaurant:${key}`),
        name: `${pick(rand, ADJECTIVES)} ${pick(rand, NOUNS)} ${cuisine}`.replace(
          / (\w+) \1$/,
          ' $1',
        ),
        address: `${100 + Math.floor(rand() * 900)} Demo St`,
        city: place.city,
        state: place.state,
        postalCode: place.city === 'Tampa' ? '33602' : '19107',
        latitude: Number(lat.toFixed(6)),
        longitude: Number(lng.toFixed(6)),
        priceLevel: 1 + Math.floor(rand() * 4),
        isOpen: i % 13 !== 7,
        deleted: i === restaurantsPerCity - 1, // one soft-deleted row per city
        categories: [
          'Restaurants',
          ...(rand() < 0.4 ? [pick(rand, CATEGORIES.slice(1))] : []),
        ],
        cuisines,
        menus: [
          {
            id: seedId(`menu:${key}:main`),
            name: 'Main',
            position: 0,
            items: items.map(([name, priceCents, dietaryTags], position) => ({
              id: seedId(`item:${key}:${position}`),
              name,
              priceCents,
              dietaryTags,
              position,
            })),
          },
        ],
      });
    }
  }

  const users: SeedUser[] = [
    {
      id: seedId('user:admin'),
      email: 'admin@example.com',
      role: 'ADMIN',
      displayName: 'Demo Admin',
      homeCity: 'Philadelphia',
      preference: null,
    },
  ];
  for (let i = 1; i <= 8; i++) {
    const place = CITIES[i % 2];
    users.push({
      id: seedId(`user:demo${i}`),
      email: `demo${i}@example.com`,
      role: 'USER',
      displayName: `Demo User ${i}`,
      homeCity: place.city,
      preference: {
        cuisines: [
          CUISINES[i % CUISINES.length],
          CUISINES[(i * 5) % CUISINES.length],
        ],
        priceLevels: i % 3 === 0 ? [] : [1, 2],
        dietary: i % 4 === 0 ? ['vegetarian'] : [],
        homeLatitude: place.lat,
        homeLongitude: place.lng,
        maxDistanceKm: 5 + i,
      },
    });
  }

  const live = restaurants.filter((r) => !r.deleted);
  const demoUsers = users.filter((u) => u.role === 'USER');
  const reviews: SeedData['reviews'] = [];
  const saved: SeedData['saved'] = [];
  const interactions: SeedData['interactions'] = [];
  let event = 0;
  const nextEventId = () => seedId(`event:${event++}`);

  for (const user of demoUsers) {
    const local = live.filter((r) => r.city === user.homeCity);
    const visited = new Set<string>();
    while (visited.size < 5) visited.add(pick(rand, local).id);
    let n = 0;
    for (const restaurantId of visited) {
      const rating = 1 + Math.floor(rand() * 5);
      const when = ago(30 - n * 4);
      reviews.push({
        id: seedId(`review:${user.id}:${restaurantId}`),
        userId: user.id,
        restaurantId,
        rating,
        text: pick(rand, REVIEW_TEXT[rating]),
        createdAt: when,
      });
      for (const type of ['VIEW', 'VISIT', 'RATING', 'REVIEW'] as const) {
        interactions.push({
          clientEventId: nextEventId(),
          userId: user.id,
          restaurantId,
          type,
          surface: type === 'VIEW' ? 'SEARCH' : 'DETAIL',
          requestId: null,
          position: null,
          value: type === 'RATING' ? rating : null,
          occurredAt: when,
        });
      }
      if (rating >= 4) {
        saved.push({ userId: user.id, restaurantId, createdAt: when });
        interactions.push({
          clientEventId: nextEventId(),
          userId: user.id,
          restaurantId,
          type: 'SAVE',
          surface: 'DETAIL',
          requestId: null,
          position: null,
          value: null,
          occurredAt: when,
        });
      }
      n++;
    }
  }

  // One logged recommendation list for demo1, with what the client reported.
  const viewer = demoUsers[0];
  const requestId = seedId('request:demo1:1');
  const servedAt = ago(1);
  const shown = live.filter((r) => r.city === viewer.homeCity).slice(0, 5);
  const sources = [
    'CONTENT',
    'COLLABORATIVE',
    'GEOGRAPHIC',
    'CONTENT',
    'POPULARITY',
  ] as const;
  const request: SeedData['request'] = {
    id: requestId,
    userId: viewer.id,
    k: shown.length,
    radiusKm: 6,
    createdAt: servedAt,
    impressions: shown.map((r, i) => ({
      position: i + 1,
      restaurantId: r.id,
      score: Number((0.92 - i * 0.08).toFixed(4)),
      source: sources[i],
      // The client only rendered the first three before the user left.
      exposedAt: i < 3 ? new Date(servedAt.getTime() + 1500) : null,
    })),
    feedback: [
      { restaurantId: shown[0].id, type: 'LIKE' },
      { restaurantId: shown[2].id, type: 'NOT_INTERESTED' },
    ],
  };
  const listEvent = (
    i: number,
    type: SeedData['interactions'][number]['type'],
    offsetMs: number,
  ) =>
    interactions.push({
      clientEventId: nextEventId(),
      userId: viewer.id,
      restaurantId: shown[i].id,
      type,
      surface: 'RECOMMENDATION',
      requestId,
      position: i + 1,
      value: null,
      occurredAt: new Date(servedAt.getTime() + offsetMs),
    });
  for (let i = 0; i < 3; i++) listEvent(i, 'IMPRESSION', 1500);
  listEvent(0, 'CLICK', 4000);
  listEvent(0, 'SHARE', 9000);
  listEvent(2, 'DISMISS', 12000);

  return {
    restaurants,
    users,
    reviews,
    saved,
    modelVersion: 'seed-demo-v1',
    request,
    interactions,
  };
}
