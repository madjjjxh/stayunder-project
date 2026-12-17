# StayUnder

**Plan a group stay by its full price and each traveler's share.** Search 5,555 real Airbnb listings with destination suggestions from supported listing markets, then narrow by room type, budget, reliability, or sort order before comparing total prices and the equal split per person.

![StayUnder search: Porto, 5 nights, 4 travelers, entire homes under $1,500, with the group's saved shortlist](screenshot.jpg)

- **Video:** https://youtu.be/yjrsOF8EnXU
- Team 1 (`team01`): Benson Vo (data & workload), Andrew Ngantung (relational), Dongjun Ma (NoSQL)
- **User:** a group planning a trip together.
- **Our three rules for that group**
  1. Compare the **whole-stay total**: `nightly price × nights + cleaning fee`.
  2. Show the **room type** (entire place, private room, or shared room) before saving a stay.
  3. Show the total and **equal per-person share** using the group's traveler count.
- **All money is in US dollars.** The listings store prices in each city's local currency (HKD, BRL, TRY, AUD, CAD, EUR), so StayUnder converts them with approximate fixed rates (see `rates.js`) before comparing to your budget. Each card also shows the listed local price.
- **Feature 1, room designation and cost split:** filter and label listings by their Airbnb room type; show each stay's total and equal share per traveler.
- **Feature 2, saved group shortlist:** create trips and save room types and stay totals in `team01_trips` (one document per trip, stays embedded). The trip workspace separates Plan details from the Shortlist tab, which updates as options are added or removed. A stay can't be saved twice: the server adds it with one atomic `updateOne` whose filter requires the listing not to be in the trip yet.
- **Database challenge, dashboard:** `dashboard.html` calls `/api/dashboard`, which runs **one MongoDB aggregation pipeline** on `team01_trips`: `$facet` splits it into five parts; `$unwind` makes one row per saved stay; `$group` with `$sum`/`$avg` counts stays and averages costs by city and by room type; `$sort`/`$limit` rank them. The server does no math in JavaScript. The page's **How MongoDB builds this page** panel explains each stage and shows the exact pipeline that ran.

![Group dashboard: saved options by city and room type, and each plan's budget check](docs/dashboard.jpg)
- **Additional, fast search:** our own copy `team01_listings` with an index on `{ market: 1, price_num: 1 }`. The **Why it's fast** page still compares documents examined with and without that index.

![Why it's fast: 5,555 documents examined without the index, 466 with it](docs/why-its-fast.jpg)
- **Built with:** AI coding agents (Claude Code and GitHub Copilot), Node + Express, MongoDB Atlas. Every prompt is in [PROMPTS.md](PROMPTS.md).

## Building with AI
- **A prompt that worked well:** *"Rank by total cost = price × nights + cleaning fee, show cost per person, and only show reliable places you can book for that many nights. Do the math in a MongoDB aggregation."* Naming the formula and saying *where* the math should run gave us a correct `$addFields` / `$match` pipeline on the first try.
- **Something the AI got wrong:** it treated every price as US dollars. The listings store prices in each city's **local currency** (Hong Kong in HKD, Rio in BRL, Istanbul in TRY).
- **How we caught it:** searching *Hong Kong, 5 nights, $500* returned nothing, which made no sense for a budget city. We opened one listing, saw 118 "dollars" a night was really HK$118 (about US$15), and asked the AI to convert with fixed rates (`rates.js`). Every card now shows the listed local price next to the USD price, so anyone can check it.

## Run it
1. Copy `.env.example` to `.env`, add the class password, set `TEAM=team01`.
2. `npm install`, then `npm run check` (should list `listingsAndReviews: 5555 documents`).
3. `npm run setup` once: copies the listings into `team01_listings` and creates the index (prints documents examined before and after).
4. Optional, before a demo: `npm run demo` saves four sample group trips (marked `demo: true`; your own trips are untouched) so the dashboard has data. Run it again to reset them.
5. `npm start` and open the link it prints. The home page links to stay search and the saved-group dashboard.

## Check a number by hand
Pick any card. Total = nightly price × nights + cleaning fee. Equal per-person share = total ÷ travelers.
Example from the video (Porto, 5 nights, 4 travelers): *Apartamento ao Sol JORVAJOR* is listed at 31 EUR ≈ $34.10/night with no cleaning fee, so $34.10 × 5 = **$170.50** total, ÷ 4 = **$42.62** per person.
