// StayUnder: find the cheapest Airbnb stay by TOTAL trip cost, not nightly price.
// A small Express server. The browser never talks to the database; it calls /api/... routes here.
require('dotenv').config();
const path = require('path');
const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const { rateExpr, currencyExpr, rateFor } = require('./rates');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const TEAM = process.env.TEAM || 'team00';
const APP_DB = process.env.APP_DB || 'info430_apps';
const LISTINGS_COPY = `${TEAM}_listings`; // our own copy of the listings, made by `npm run setup`
const TRIPS = `${TEAM}_trips`;            // saved trips (feature 2)

// Search reliability threshold, shared by the page and the API.
const RULES = {
  minRating: 90,   // "reliable": review score at least 90 / 100 ...
  minReviews: 10   // ... from at least 10 reviews
};
const ROOM_TYPES = ['Entire home/apt', 'Private room', 'Shared room'];

let client, airbnb, appDb;

async function connect() {
  client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  airbnb = client.db(process.env.MONGODB_DB || 'sample_airbnb');
  appDb = client.db(APP_DB);
}

// Which collection the search reads: our indexed copy if `npm run setup` has made it,
// otherwise the original sample_airbnb listings (so the base app works from minute one).
async function listingsSource() {
  const found = await appDb.listCollections({ name: LISTINGS_COPY }).toArray();
  if (found.length) return { coll: appDb.collection(LISTINGS_COPY), copy: true };
  return { coll: airbnb.collection('listingsAndReviews'), copy: false };
}

const num = (v, def, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(n, min), max);
};
const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- Search (group planner: room types and total-cost comparisons) ----------
// Builds an aggregation pipeline. All filtering and the cost math run inside MongoDB.
function searchPipeline({ city, area, roomType, nights, guests, budget, reliableOnly, sort, copy }) {
  const match = {};
  // On our copy, "market" is a top-level field with an index; on the original it is address.market.
  const marketField = copy ? 'market' : 'address.market';
  if (city) match[marketField] = city;                      // exact city (uses the index on the copy)
  if (area) match[copy ? 'suburb' : 'address.suburb'] = { $regex: escapeRegex(area), $options: 'i' };
  if (guests) match.accommodates = { $gte: guests };
  if (ROOM_TYPES.includes(roomType)) match.room_type = roomType;
  if (copy && budget && nights) {
    // Cheap pre-filter on the nightly price so the index can do the work:
    // if price * nights alone is over budget, the stay can never fit.
    // (Only on our copy, where price_num is a plain number with an index.)
    match.price_num = { $lte: budget / nights };
  }

  const pipeline = [{ $match: match }];

  pipeline.push(
    {
      $addFields: {
        // All money in USD (sample_airbnb stores each city's local currency; see rates.js).
        p: copy ? '$price_num' : { $multiply: [{ $toDouble: '$price' }, rateExpr('$address.market')] },
        fee: copy ? '$cleaning_fee_num'
          : { $multiply: [{ $ifNull: [{ $toDouble: '$cleaning_fee' }, 0] }, rateExpr('$address.market')] },
        currency: copy ? '$currency' : currencyExpr('$address.market'),
        priceLocal: copy ? '$price_local' : { $toDouble: '$price' },
        rating: copy ? '$rating' : '$review_scores.review_scores_rating',
        roomType: '$room_type',
        minNights: copy ? '$min_nights' : { $convert: { input: '$minimum_nights', to: 'int', onError: 1, onNull: 1 } },
        image: copy ? '$image' : '$images.picture_url',
        marketName: copy ? '$market' : '$address.market',
        suburbName: copy ? '$suburb' : '$address.suburb'
      }
    },
    { $addFields: { totalCost: { $add: [{ $multiply: ['$p', nights] }, '$fee'] } } },
    {
      $addFields: {
        perPersonStay: { $divide: ['$totalCost', guests || 1] },
        perPersonNight: { $divide: ['$totalCost', { $multiply: [nights, guests || 1] }] }
      }
    },
    {
      $addFields: {
        // "Value" = rating points per dollar per person per night (higher is better).
        value: {
          $cond: [{ $gt: ['$perPersonNight', 0] },
            { $divide: [{ $ifNull: ['$rating', 0] }, '$perPersonNight'] }, 0]
        }
      }
    }
  );

  const after = { minNights: { $lte: nights } };            // rule 3: you can actually book this many nights
  if (budget) after.totalCost = { $lte: budget };            // rule 1: the whole stay fits the budget
  if (reliableOnly) {                                         // rule 2: reliable reviews
    after.rating = { $gte: RULES.minRating };
    after.number_of_reviews = { $gte: RULES.minReviews };
  }
  pipeline.push({ $match: after });

  const sorts = {
    total: { totalCost: 1, _id: 1 },
    value: { value: -1, _id: 1 },
    rating: { rating: -1, number_of_reviews: -1, _id: 1 }
  };
  pipeline.push({ $sort: sorts[sort] || sorts.total }, { $limit: 30 });
  pipeline.push({
    $project: {
      name: 1, image: 1, marketName: 1, suburbName: 1, property_type: 1, roomType: 1, accommodates: 1,
      number_of_reviews: 1, rating: 1, minNights: 1,
      price: { $round: ['$p', 2] }, cleaningFee: { $round: ['$fee', 2] }, currency: 1, priceLocal: 1,
      totalCost: { $round: ['$totalCost', 2] },
      perPersonStay: { $round: ['$perPersonStay', 2] },
      perPersonNight: { $round: ['$perPersonNight', 2] },
      value: { $round: ['$value', 2] }
    }
  });
  return pipeline;
}

function readSearchParams(q) {
  return {
    city: (q.city || '').trim(),
    area: (q.area || '').trim(),
    roomType: ROOM_TYPES.includes(q.roomType) ? q.roomType : '',
    nights: num(q.nights, 3, 1, 60),
    guests: num(q.guests, 1, 1, 16),
    budget: q.budget ? num(q.budget, 0, 0, 1e6) : 0,
    reliableOnly: q.reliable === '1' || q.reliable === 'true',
    sort: q.sort || 'total'
  };
}

// "porto" or " Porto " should still find "Porto": match the typed city to the real city name.
let cityCache = null;
async function canonicalCity(typed, coll, copy) {
  if (!typed) return '';
  if (!cityCache) cityCache = (await coll.distinct(copy ? 'market' : 'address.market')).filter(Boolean);
  return cityCache.find(c => c.toLowerCase() === typed.toLowerCase()) || null;
}

app.get('/api/search', async (req, res) => {
  try {
    const params = readSearchParams(req.query);
    const { coll, copy } = await listingsSource();
    const city = await canonicalCity(params.city, coll, copy);
    if (params.city && !city && !params.area) {
      // Not a city name: treat what they typed as a neighborhood (e.g. "Kowloon", "Copacabana").
      params.area = params.city;
      params.city = '';
    } else if (city) {
      params.city = city;
    }
    const results = await coll.aggregate(searchPipeline({ ...params, copy })).toArray();
    res.json({ source: copy ? `${APP_DB}.${LISTINGS_COPY}` : 'sample_airbnb.listingsAndReviews', results });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: 'Search failed: ' + err.message });
  }
});

// Cities for the search box (distinct markets).
app.get('/api/cities', async (req, res) => {
  try {
    const { coll, copy } = await listingsSource();
    const cities = (await coll.distinct(copy ? 'market' : 'address.market')).filter(Boolean).sort();
    res.json(cities);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/room-types', async (req, res) => {
  try {
    const { coll } = await listingsSource();
    const roomTypes = (await coll.distinct('room_type')).filter(type => ROOM_TYPES.includes(type)).sort();
    res.json(roomTypes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- Database challenge: fast search ----------
// Runs the same search twice with explain('executionStats'):
//  - "without index": forced collection scan ({ $natural: 1 }), what happened before we added the index
//  - "with index":    the planner's choice, which uses our { market: 1, price_num: 1 } index
app.get('/api/explain', async (req, res) => {
  try {
    const { coll, copy } = await listingsSource();
    if (!copy) return res.status(400).json({ error: 'Run `npm run setup` first to make the indexed copy.' });
    const params = readSearchParams({ city: 'Porto', nights: 3, guests: 2, budget: 300, ...req.query });
    const pipeline = searchPipeline({ ...params, copy });
    const filter = pipeline[0].$match;
    const stats = async (hint) => {
      const ex = await coll.find(filter).hint(hint).explain('executionStats');
      const s = ex.executionStats;
      const stage = JSON.stringify(ex.queryPlanner.winningPlan).includes('IXSCAN') ? 'IXSCAN (index)' : 'COLLSCAN (every document)';
      return {
        stage,
        nReturned: s.nReturned,
        totalDocsExamined: s.totalDocsExamined,
        totalKeysExamined: s.totalKeysExamined,
        executionTimeMillis: s.executionTimeMillis
      };
    };
    const total = await coll.estimatedDocumentCount();
    res.json({
      query: { filter, params },
      collectionSize: total,
      withoutIndex: await stats({ $natural: 1 }),
      withIndex: await stats({ market: 1, price_num: 1 }),
      indexes: (await coll.indexes()).map(i => i.key)
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---------- Saved group-trip shortlist ----------
// One document per trip, with the chosen listings embedded in it:
// { name, budget, nights, guests, items: [{ listing_id, name, totalCost, ... }], created_at }
const trips = () => appDb.collection(TRIPS);
const asId = s => (ObjectId.isValid(s) ? new ObjectId(s) : null);

app.get('/api/dashboard', async (_req, res) => {
  try {
    // One $facet pipeline: MongoDB runs five small groupings over team01_trips in a single pass.
    const pipeline = [
      {
        $facet: {
          overview: [
            {
              $group: {
                _id: null,
                groups: { $sum: 1 },
                travelers: {
                  $sum: { $max: [1, { $convert: { input: '$guests', to: 'int', onError: 1, onNull: 1 } }] }
                }
              }
            },
            { $project: { _id: 0, groups: 1, travelers: 1 } }
          ],
          savedStays: [
            { $unwind: '$items' },
            {
              $addFields: {
                stayCost: { $ifNull: ['$items.totalCost', 0] },
                guestCount: { $max: [1, { $convert: { input: '$guests', to: 'int', onError: 1, onNull: 1 } }] }
              }
            },
            {
              $group: {
                _id: null,
                count: { $sum: 1 },
                averageTotal: { $avg: '$stayCost' },
                averagePerPerson: { $avg: { $divide: ['$stayCost', '$guestCount'] } }
              }
            },
            {
              $project: {
                _id: 0, count: 1,
                averageTotal: { $round: ['$averageTotal', 2] },
                averagePerPerson: { $round: ['$averagePerPerson', 2] }
              }
            }
          ],
          destinations: [
            { $unwind: '$items' },
            {
              $group: {
                _id: { $ifNull: ['$items.city', 'Unspecified'] },
                count: { $sum: 1 },
                averageTotal: { $avg: { $ifNull: ['$items.totalCost', 0] } }
              }
            },
            { $sort: { count: -1, averageTotal: 1, _id: 1 } },
            { $limit: 6 },
            {
              $project: {
                _id: 0, city: '$_id', count: 1,
                averageTotal: { $round: ['$averageTotal', 2] }
              }
            }
          ],
          roomTypes: [
            { $unwind: '$items' },
            {
              $group: {
                _id: { $ifNull: ['$items.roomType', 'Not recorded'] },
                count: { $sum: 1 },
                averageTotal: { $avg: { $ifNull: ['$items.totalCost', 0] } }
              }
            },
            { $sort: { count: -1, _id: 1 } },
            {
              $project: {
                _id: 0, roomType: '$_id', count: 1,
                averageTotal: { $round: ['$averageTotal', 2] }
              }
            }
          ],
          recentTrips: [
            { $unwind: { path: '$items', preserveNullAndEmptyArrays: true } },
            {
              $group: {
                _id: '$_id',
                name: { $first: '$name' },
                guests: {
                  $first: { $max: [1, { $convert: { input: '$guests', to: 'int', onError: 1, onNull: 1 } }] }
                },
                nights: { $first: '$nights' },
                budget: { $first: { $ifNull: ['$budget', 0] } },
                createdAt: { $first: '$created_at' },
                stayCount: { $sum: { $cond: [{ $ne: ['$items', null] }, 1, 0] } },
                averageTotal: { $avg: { $ifNull: ['$items.totalCost', null] } }
              }
            },
            { $sort: { createdAt: -1, _id: 1 } },
            { $limit: 6 },
            {
              $project: {
                _id: 0, name: 1, guests: 1, nights: 1, budget: 1, stayCount: 1, createdAt: 1,
                averageTotal: { $round: [{ $ifNull: ['$averageTotal', 0] }, 2] },
                averagePerPerson: {
                  $round: [{ $divide: [{ $ifNull: ['$averageTotal', 0] }, '$guests'] }, 2]
                }
              }
            }
          ]
        }
      }
    ];
    const [data] = await trips().aggregate(pipeline).toArray();
    res.json({
      pipeline,   // sent to the page so the dashboard can show exactly what MongoDB ran
      overview: data?.overview[0] || { groups: 0, travelers: 0 },
      savedStays: data?.savedStays[0] || { count: 0, averageTotal: 0, averagePerPerson: 0 },
      destinations: data?.destinations || [],
      roomTypes: data?.roomTypes || [],
      recentTrips: data?.recentTrips || []
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: 'Dashboard aggregation failed: ' + err.message });
  }
});

app.get('/api/trips', async (req, res) => {
  try {
    res.json(await trips().find().sort({ created_at: -1 }).limit(50).toArray());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/trips', async (req, res) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 80);
    if (!name) return res.status(400).json({ error: 'Give your trip a name.' });
    const doc = {
      name,
      budget: num(req.body.budget, 0, 0, 1e6),
      nights: num(req.body.nights, 3, 1, 60),
      guests: num(req.body.guests, 1, 1, 16),
      items: [],
      created_at: new Date()
    };
    const r = await trips().insertOne(doc);
    res.json({ _id: r.insertedId, ...doc });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add a listing to a trip. The server looks the listing up itself and computes the cost for
// this trip's nights, so the browser cannot send a made-up price.
app.post('/api/trips/:id/items', async (req, res) => {
  try {
    const tripId = asId(req.params.id);
    if (!tripId) return res.status(400).json({ error: 'Bad trip id' });
    const trip = await trips().findOne({ _id: tripId });
    if (!trip) return res.status(404).json({ error: 'Trip not found' });

    const listingId = String(req.body.listing_id || '');
    const l = await airbnb.collection('listingsAndReviews').findOne(
      { _id: listingId },
      { projection: { name: 1, price: 1, cleaning_fee: 1, room_type: 1, 'images.picture_url': 1, 'address.market': 1, 'address.suburb': 1 } }
    );
    if (!l) return res.status(404).json({ error: 'Listing not found' });
    const rate = rateFor(l.address?.market);             // local currency -> USD
    const price = Math.round(Number(l.price?.toString() || 0) * rate * 100) / 100;
    const fee = Math.round(Number(l.cleaning_fee?.toString() || 0) * rate * 100) / 100;
    const item = {
      listing_id: l._id,
      name: l.name,
      image: l.images?.picture_url,
      city: l.address?.market,
      area: l.address?.suburb,
      roomType: l.room_type,
      price,
      cleaningFee: fee,
      totalCost: Math.round((price * trip.nights + fee) * 100) / 100,
      added_at: new Date()
    };
    // One atomic update: the filter refuses to add the same listing twice.
    const r = await trips().updateOne(
      { _id: tripId, 'items.listing_id': { $ne: item.listing_id } },
      { $push: { items: item } }
    );
    if (r.matchedCount === 0) return res.status(409).json({ error: 'That place is already in this trip.' });
    res.json(await trips().findOne({ _id: tripId }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/trips/:id/items/:listingId', async (req, res) => {
  try {
    const tripId = asId(req.params.id);
    if (!tripId) return res.status(400).json({ error: 'Bad trip id' });
    await trips().updateOne({ _id: tripId }, { $pull: { items: { listing_id: String(req.params.listingId) } } });
    res.json(await trips().findOne({ _id: tripId }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/trips/:id', async (req, res) => {
  try {
    const tripId = asId(req.params.id);
    if (!tripId) return res.status(400).json({ error: 'Bad trip id' });
    await trips().deleteOne({ _id: tripId });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/rules', (req, res) => res.json(RULES));

const PORT = process.env.PORT || 3000;
connect()
  .then(() => {
    app.listen(PORT, () => {
      const link = process.env.CODESPACE_NAME
        ? `https://${process.env.CODESPACE_NAME}-${PORT}.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`
        : `http://localhost:${PORT}`;
      console.log(`StayUnder is running. Open your app: ${link}`);
    });
  })
  .catch(err => {
    console.error('Could not connect to MongoDB: ' + err.message);
    console.error('Run `npm run check` and make sure .env has the class password.');
    process.exit(1);
  });
