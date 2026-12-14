// npm run demo: fill the group dashboard with a few realistic sample trips, so the charts have
// something to show in the video. It only touches trips it made itself (demo: true); trips the
// team saved by hand stay as they are. Run it again any time to reset the samples.
//
// Each sample trip picks real listings from our indexed copy (npm run setup must have run),
// using the same rules as the search page: reliable (rating >= 90, >= 10 reviews), sleeps the group,
// bookable for that many nights, cheapest total first.
require('dotenv').config();
const { MongoClient } = require('mongodb');

const SAMPLES = [
  { name: 'Porto spring break', city: 'Porto', nights: 5, guests: 4, budget: 1500, picks: [['Entire home/apt', 2], ['Private room', 1]] },
  { name: 'Barcelona summer', city: 'Barcelona', nights: 4, guests: 3, budget: 1200, picks: [['Entire home/apt', 2]] },
  { name: 'Hong Kong on a budget', city: 'Hong Kong', nights: 5, guests: 2, budget: 500, picks: [['Private room', 2]] },
  { name: 'Rio long weekend', city: 'Rio De Janeiro', nights: 3, guests: 4, budget: 900, picks: [['Entire home/apt', 1], ['Private room', 1]] }
];

(async () => {
  const TEAM = process.env.TEAM;
  if (!TEAM) throw new Error('Set TEAM in .env first (for example team01).');
  const db = new MongoClient(process.env.MONGODB_URI);
  await db.connect();
  try {
    const appDb = db.db(process.env.APP_DB || 'info430_apps');
    const listings = appDb.collection(`${TEAM}_listings`);
    if ((await appDb.listCollections({ name: `${TEAM}_listings` }).toArray()).length === 0) {
      throw new Error('Run `npm run setup` first (it makes the listings copy this script reads).');
    }
    const trips = appDb.collection(`${TEAM}_trips`);
    const removed = await trips.deleteMany({ demo: true });
    console.log(`Removed ${removed.deletedCount} old sample trips.`);

    let day = 0;
    for (const s of SAMPLES) {
      const items = [];
      for (const [roomType, n] of s.picks) {
        const found = await listings.aggregate([
          { $match: { market: s.city, room_type: roomType, accommodates: { $gte: s.guests }, rating: { $gte: 90 }, number_of_reviews: { $gte: 10 }, min_nights: { $lte: s.nights } } },
          { $addFields: { totalCost: { $round: [{ $add: [{ $multiply: ['$price_num', s.nights] }, '$cleaning_fee_num'] }, 2] } } },
          { $match: { totalCost: { $lte: s.budget } } },
          { $sort: { totalCost: 1, _id: 1 } },
          { $limit: n }
        ]).toArray();
        for (const l of found) {
          items.push({
            listing_id: l._id, name: l.name, image: l.image, city: l.market, area: l.suburb,
            roomType: l.room_type, price: l.price_num, cleaningFee: l.cleaning_fee_num,
            totalCost: l.totalCost, added_at: new Date()
          });
        }
      }
      await trips.insertOne({
        name: s.name, budget: s.budget, nights: s.nights, guests: s.guests, items,
        demo: true, created_at: new Date(Date.now() - (SAMPLES.length - day++) * 3600e3)
      });
      console.log(`  ${s.name}: ${items.length} stays saved (${s.guests} travelers, ${s.nights} nights, $${s.budget} budget)`);
    }
    console.log('\nDone. Open the Group dashboard and click Refresh.');
  } finally {
    await db.close();
  }
})().catch(err => {
  console.error('Demo data failed: ' + err.message);
  process.exitCode = 1;
});
