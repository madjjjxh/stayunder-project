// npm run setup: make our team's own, small copy of the listings and index it.
//
// Why a copy? The class login can only READ sample_airbnb, and it can WRITE only to APP_DB
// (info430_apps) in collections that start with our TEAM prefix. An index has to live on a
// collection we own, so we copy just the fields the app needs (never `reviews`) into
// <TEAM>_listings, with the prices already converted from Decimal128 to plain numbers.
//
// Then we add ONE index that our search uses:  { market: 1, price_num: 1 }
//   - market    : the search always filters on one exact city (equality first)
//   - price_num : the budget pre-filter is a range on the nightly price (range second)
require('dotenv').config();
const { MongoClient } = require('mongodb');
const { rateExpr, currencyExpr } = require('../rates');

(async () => {
  const TEAM = process.env.TEAM;
  if (!TEAM) throw new Error('Set TEAM in .env first (for example team01).');
  const APP_DB = process.env.APP_DB || 'info430_apps';
  const COPY = `${TEAM}_listings`;
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  try {
    const src = client.db(process.env.MONGODB_DB || 'sample_airbnb').collection('listingsAndReviews');
    console.log(`Copying listings into ${APP_DB}.${COPY} ...`);
    await src.aggregate([
      {
        $project: {
          _id: 1,
          name: 1,
          property_type: 1,
          room_type: 1,
          accommodates: 1,
          number_of_reviews: 1,
          market: '$address.market',
          suburb: '$address.suburb',
          image: '$images.picture_url',
          rating: '$review_scores.review_scores_rating',
          price_local: { $toDouble: '$price' },
          cleaning_fee_local: { $ifNull: [{ $toDouble: '$cleaning_fee' }, 0] },
          min_nights: { $convert: { input: '$minimum_nights', to: 'int', onError: 1, onNull: 1 } }
        }
      },
      // Prices are in local currency (HKD, BRL, ...): convert to USD so budgets compare fairly.
      { $addFields: { currency: currencyExpr('$market'), usd_rate: rateExpr('$market') } },
      {
        $addFields: {
          price_num: { $round: [{ $multiply: ['$price_local', '$usd_rate'] }, 2] },
          cleaning_fee_num: { $round: [{ $multiply: ['$cleaning_fee_local', '$usd_rate'] }, 2] }
        }
      },
      { $out: { db: APP_DB, coll: COPY } }
    ]).toArray();

    const copy = client.db(APP_DB).collection(COPY);
    const n = await copy.countDocuments();
    console.log(`  ${n} listings copied.`);

    // Before the index: how much work does a typical search do?
    const filter = { market: 'Porto', price_num: { $lte: 100 } };
    const before = (await copy.find(filter).hint({ $natural: 1 }).explain('executionStats')).executionStats;

    await copy.createIndex({ market: 1, price_num: 1 }, { name: 'market_price' });
    const after = (await copy.find(filter).explain('executionStats')).executionStats;

    console.log('\nSearch: Porto, nightly price <= $100');
    console.log(`  without index: examined ${before.totalDocsExamined} documents to return ${before.nReturned}`);
    console.log(`  with index:    examined ${after.totalDocsExamined} documents (${after.totalKeysExamined} index keys) to return ${after.nReturned}`);
    console.log('\nDone. Restart the app (npm start); the search now reads the indexed copy.');
  } finally {
    await client.close();
  }
})().catch(err => {
  console.error('Setup failed: ' + err.message);
  process.exitCode = 1;
});
