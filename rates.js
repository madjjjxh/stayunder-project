// Prices in sample_airbnb are in each city's LOCAL currency (Hong Kong in HKD, Rio in BRL, ...),
// not US dollars. We caught this when "Hong Kong, 5 nights, $500" returned nothing.
// To compare stays across cities, StayUnder converts every price to USD with these
// approximate, fixed exchange rates (good enough for planning, not for paying).
const CURRENCY = {
  'Barcelona': 'EUR',
  'Porto': 'EUR',
  'Hong Kong': 'HKD',
  'Istanbul': 'TRY',
  'Montreal': 'CAD',
  'Rio De Janeiro': 'BRL',
  'Sydney': 'AUD',
  'New York': 'USD',
  'Oahu': 'USD',
  'Maui': 'USD',
  'Kauai': 'USD',
  'The Big Island': 'USD'
};

const USD_PER = { USD: 1, EUR: 1.1, HKD: 0.128, TRY: 0.03, CAD: 0.73, BRL: 0.18, AUD: 0.66 };

// A MongoDB expression that gives the USD rate for a document's market field.
function rateExpr(marketField) {
  return {
    $switch: {
      branches: Object.entries(CURRENCY).map(([market, cur]) => ({
        case: { $eq: [marketField, market] },
        then: USD_PER[cur]
      })),
      default: 1
    }
  };
}

function currencyExpr(marketField) {
  return {
    $switch: {
      branches: Object.entries(CURRENCY).map(([market, cur]) => ({ case: { $eq: [marketField, market] }, then: cur })),
      default: 'USD'
    }
  };
}

const rateFor = market => USD_PER[CURRENCY[market] || 'USD'];

module.exports = { CURRENCY, USD_PER, rateExpr, currencyExpr, rateFor };
