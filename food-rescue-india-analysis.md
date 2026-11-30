# Surplus-Food Rescue Platform (India): Critical Analysis and Build Framework

Date: 2026-11-30. Scope: India only (cities and towns). Status: pre-build analysis, no code yet.
This is research, not legal advice. Get an Indian food-law and labour-law lawyer to review section 13 before launch.

## 0. How this was produced, and how far to trust it

Four research streams ran (legal, food safety, landscape, economics). The run hit a usage limit part-way:

- Food safety, landscape and economics finished. Their independent fact-check pass did NOT run.
- Legal did not finish. I salvaged its 84 web results and rebuilt that stream by hand.
- I read the 2019 Surplus Food Regulations Gazette text myself (primary source). I re-searched the two fatal incidents and the Solid Waste Management Rules 2026 and they held up (details below).

Confidence tags used below:
- **P** = primary source read (statute/gazette text).
- **S** = reputable secondary source.
- **E** = estimate (my arithmetic or a researcher's, not a published figure).
- **D** = design choice (my proposal, not a legal or scientific number).
- **U** = unverified, check before relying.

## 1. Verdict

The problem is real and worth building for. The raw idea, as written, is not safe or legal enough to ship, and large parts of it already exist for free (Robin Hood Army, Swiggy Serves). The four proposed fixes point the right way, but:

- Fix 1 is built on a misreading of FSSAI law (there is no handover liability shield).
- Fix 4 has no real funding base as stated.

Recommended shape: a **B2B-first, scheduled (not instant) cooked-surplus rescue service**. Licensed institutional kitchens donate. Food moves in sealed returnable containers, on a paid fleet backbone, to verified hubs that can reheat or hold. The platform operates as, or with, one registered surplus food distribution organisation per city. The product businesses pay for is **reliability plus auto-generated compliance records**, not "AI safety approval".

## 2. What breaks in the raw idea

| # | Raw-idea element | Why it fails | Evidence |
|---|---|---|---|
| 1 | Household / small-firm cooked food | A distribution organisation must get food "from reliable sources having valid registration or license" (Reg 5(1)). Households have none. No temperature history. Questionnaires and photos cannot detect pathogens or toxins. | Gazette text (P). Cereulide in rice survives reheating (S, PMC9956921). Bihar 2013 school meal: 23 children killed by monocrotophos, invisible on inspection (S). |
| 2 | Volunteer "poison check" | No field test exists for cooked mixed dishes. FSSAI kits cover raw ingredients or need a lab. FoSTaC trains hygiene, not detection. FSSAI's own training says contaminants "can't be seen, smelled or tasted". | FoSTaC manual (P, per safety researcher). FSSAI rapid-kit release (P). |
| 3 | Carrier faces legal trouble for a bad screen | Punishes people for a test nobody can perform. Good volunteers leave; the rest accept doubtful food silently. | Same as #2. |
| 4 | Threatening donor agreement | Donors already face FSS Act liability. India has no Good Samaritan law for food. A private contract cannot waive criminal or statutory liability, so the clause adds fear without protection and drives off licensed donors. | Harvard/GFN India legal guide (S). FSS Act ss. 59, 65 (S). Contract Act s.23 / unconscionable-terms doctrine (analysis, U). |
| 5 | Filming recipients, AI-verified | Dignity harm. Does not prove food was safe. Children in care cannot be identified (JJ Act s.74: up to 6 months and/or Rs 2 lakh fine). NCPCR (Dec 2022) told NGOs to stop using images of vulnerable children. DPDP duties bite May 2027. | S. |
| 6 | Recipient QR scan | Assumes smartphones at fixed spots. Creates personal data the platform does not need. | Design reasoning. |
| 7 | Individual carriers bring packaging | Risks newspaper (banned), banned single-use plastic, non-food-grade or mixed veg/non-veg containers. Adds a stocking step before every trip. | FSS Packaging Regs 2018, plastic rules (S). |
| 8 | "Blinkit-style" instant dispatch | Speed is not the binding constraint. The food-safety clock and hub opening hours are. Quick-commerce speed needs a dense pool of paid riders. | Safety and economics research (S). |
| 9 | Sequential queue auto-reassign | 5 carriers x 3-5 min timeouts burns 15-25 min of a roughly 2-4 hour window. Even 412 Food Rescue left about 15% of rescues unclaimed with 7,000+ volunteers. | AAAI paper (P, par.nsf.gov 10215658). |
| 10 | "AI approves the food" | Image models see surface cues only. Users over-trust an "approved" badge (automation bias). | JMIR 2024, arXiv 2603.00368 (P); automation-bias studies (S). |
| 11 | No revenue model | Payouts undecided; dispatcher staff, insurance, containers, messaging unbudgeted. | Economics (S, E). |
| 12 | Restaurant-first, volunteer-only | Already free and national (Robin Hood Army, 406 cities self-reported; Swiggy Serves since 9 Jan 2025). Per-restaurant volumes are tiny (about 6,000 meals from 300+ restaurants in about 3 months). | Swiggy and RHA pages (P, landscape researcher). |

Two documented fatal cases follow the raw idea's core flow (event leftovers donated to children's hostels):
- Anakapalli, Andhra Pradesh, Aug 2024: leftovers from a death ceremony donated to an unpermitted hostel. 3 children died (early reports said 4), 31-37 hospitalised. The pastor running the hostel was arrested. (S, re-checked)
- Malavalli, Karnataka, Mar 2025: Holi-feast leftovers sent to an unauthorised hostel. 1, later 2, deaths reported; 28 hospitalised at first, later reports say about 120 affected. Arrests reported for the hotel owner and hostel officials; reports differ on exactly who. (S, re-checked)

## 3. Scorecard of the four proposed fixes

**Fix 1: "Timestamped handover shield" (keep the mechanics, drop the legal claim).**
- "FSSAI Schedule-II" is mislabelled. Schedule-II is a **12-item record list** kept by BOTH donor and distributor: names/addresses, donation date, item, batch no., manufacturing date, best-before/expiry, quantity donated, temperature of food, quantity distributed, area of distribution, distribution date (P, read myself).
- Preparation date, last date of consumption, source and veg/non-veg tag are **Reg 6(3) label** requirements. "Storage state" appears in neither.
- There is **no split-responsibility framework and no liability transfer at handover**. Reg 4(3): the donor must not distribute unsafe food. Reg 5: separate duties on the distribution organisation. Both stay exposed (P).
- OTP/QR custody scans still have value as an evidence trail and a clock. Never market them as a liability transfer.
- The clock must start when hot or cold holding ended, not at listing. Use probe-thermometer readings, not declared cook times.

**Fix 2: verified drop-off hubs (right direction; hub choice matters).**
- Night shelters: best fit. The revised Shelters for Urban Homeless guidelines invite charity food tie-ups. DAY-NULM listed 1,994 shelters, about 71 residents each (P/S). Funding is in transition (successor scheme piloted since Oct 2024).
- Children's homes: closing to outside cooked food (Mysuru district order Mar 2025 covering 31 institutions; JJ Model Rules r.33 diet scales). Send sealed or dry goods only (S).
- Unstaffed community fridges decay. Hyderabad: 7 of 35 working by Dec 2022 (S). Count them as hubs only inside a staffed institution.
- Hospital kitchens accepting outside cooked food: unverified (U).
- Hubs need: signed agreements, capacity calendars, right to reject, handling/disposal fees. California food banks reported more spoiled donations after a donation mandate (S).
- Proof of delivery: a rotating code generated on the **hub's own device**, geofence, fake-GPS and Play Integrity checks, weigh-in on arrival, crate photo with no faces. Static QR codes can be photographed and reused.

**Fix 3: returnable insulated containers; individuals carry dry/packaged only (sound).**
- Matches Schedule-I (clean, covered, food-grade, date-marked containers).
- Needs: container IDs, a wash-and-sanitise log, deposits or tracking, empties collected on the next pickup.
- Insulated boxes keep hot food hot. They do not cool lukewarm food (E/S).
- Packaged goods must be in date: no distribution after expiry (Reg 5(3), P). Individuals should not carry paneer, khoya or milk sweets (FSSAI advisory dated 15 Oct 2026, single secondary source, U).

**Fix 4: paid logistics (right), CSR and ESG funding (weak), resale (defer).**
- CSR for hunger: Rs 1,233.93 crore of Rs 34,908.75 crore in FY2023-24 (about 3.5%), down from Rs 1,903.78 crore in FY2021-22 (S, search excerpt).
- A new nonprofit cannot be a CSR implementing agency until it has 12A/12AB and 80G plus 3 years' track record (Rule 4(1), S). Fund the first years from grants and business fees; take CSR through an established partner NGO.
- CSR excludes a company's normal-course business and its statutory obligations (Rule 2(1)(d), S). A company cannot pay for its own waste-rule compliance out of CSR.
- Solid Waste Management Rules 2026 (in force 1 Apr 2026): bulk waste generator = 20,000 m2 floor area, or 40,000 L/day water, or 100 kg/day waste. They need an EBWGR certificate or on-site wet-waste processing, plus CPCB-portal reporting. No credit for food donation found (S, re-checked). So sell "documented diversion plus disposal savings", never "this satisfies the rules".
- BRSR/ESG pull is limited to listed companies (S). Standalone hotels and banquet halls need a cost/reliability pitch.
- Near-expiry resale: sales must stop at use-by or expiry. FSSAI's e-commerce advisory (Nov-Dec 2024) wants at least 30% shelf life or 45 days at delivery (S, scan unreadable, U). Indian examples are tiny (Replate: about 60 bags/day). Resale turns donation into an ordinary food sale and competes with Zomato Food Rescue. If done at all, use a separate entity with a donate-first rule.

## 4. Pros and cons

**Pros**
1. Real need. NFHS-6 (provisional, May 2026): stunting 29.3%, wasting 19.0%. Global Hunger Index 2026: India 100 of 122 (the government disputes the index) (S).
2. Real supply, but not household supply. Weddings and banquets waste 15-20% (2012 Delhi NCR study, old, S). Institutional kitchens (hostel messes, corporate cafeterias) give steady, schedulable surplus.
3. Regulatory tailwind. A legal channel exists (FSSAI 2019 regulations). The SWM Rules 2026 create a fresh compliance burden for large generators. Eat Right Campus audits ask whether safe surplus is shared (S, weight unconfirmed).
4. Genuine white space: time-and-temperature-controlled recovery with auto-generated FSSAI records, tier-2/3 cities, caterers and banquet halls, and a verified NGO/hub network. Incumbents are volunteer-run and publish no safety protocol.
5. Software is a proven pattern. Food Rescue Hero, Second Harvest and MealConnect all send food to agencies, not individuals, and Food Rescue Hero and Second Harvest license their software (S).
6. Cheap capital. Steel GN pans Rs 330-600; foil trays Rs 1.5-5 wholesale; insulated carriers Rs 4,500-25,800 (S).
7. Fixes 2 and 3 plus paid logistics together are a coherent, defensible operating model.

**Cons and risks**
1. No statutory shield for donors or rescuers (no Good Samaritan law). The platform cannot create one by contract.
2. Platform exposure is real. A platform that screens, dispatches and sets rules is unlikely to be a passive intermediary under IT Act s.79. The Delhi HC Louboutin line (e-commerce, 2018) is an analogy, not a food case (U). Public/product liability cover for this was not verified (U).
3. Supply is volatile and arrives late at night; recipients' capacity and meal times are the real limit. Feeding India (best-funded, Zomato-backed) moved to planned cooked meals. Roti Bank and No Food Waste built their own kitchens to smooth supply.
4. Economics: a paid pickup of a 3-5 meal household lot costs about Rs 15-50 per meal (E), versus about Rs 25 full cost of a subsidised fresh thali. Only large lots pay.
5. Funding: hunger CSR is small and shrinking; the 3-year CSR rule blocks a new nonprofit.
6. Paying individual carriers probably makes the platform an "aggregator" under the Code on Social Security (see section 5).
7. DPDP obligations from about May 2027 apply to any personal data collected (donors, carriers, any recipient data).
8. Indian heat: night air in an Indian summer stays in the bacterial growth band; a shorter clock is needed.
9. Hub reliability late at night is unproven; hubs may not have reheating or cold storage.
10. Incumbents with distribution (Swiggy/RHA, Zomato).

## 5. India legal map (what applies, and where it comes from)

| Topic | What it says | Implication | Conf. |
|---|---|---|---|
| FSS (Recovery and Distribution of Surplus Food) Regs 2019 | Notified 26 Jul 2019, comply by 1 Jul 2020. "Surplus food" = leftover unused portions of safe food not served to customers. SFDO = any person/organisation that collects surplus food and distributes free without profit. Regs 4-10, Schedules I-II. | Plate waste is out of scope. Buffet trays are unclear. Anyone who collects and hands out food free fits the SFDO definition. | P |
| Reg 5(1) | SFDO "serving food to needy person" is regulated under the 2011 Licensing Regs; food must come from sources with valid registration or licence. | Household cooked food is not a compliant source. Whether a pure transporter needs its own registration is unsettled. Get a legal opinion. | P (reading U) |
| Reg 6(3) labels | Name, source, preparation date, last date of consumption, veg/non-veg. | Auto-print these. | P |
| Reg 7 + Schedule-II | Donor and SFDO both keep the 12-item record. | The custody log should generate these records. | P |
| Reg 8 | State Monitoring Committee (includes an NGO and an SFDO representative). | A formal channel for guidance and legitimacy. Whether committees exist in target states: U. | P |
| Amendments 2023-26 | None found in a single search. | Check FSSAI notifications for "surplus". | U |
| FSS Act 2006 ss. 3, 27, 31 | "Food business" = any undertaking, whether for profit or not. Distributors are liable for expired, unsafe or badly stored food. Licence or registration required. | A charity or donor can be an FBO. Free distribution is not an escape. | S |
| FSS Act s.59 | Unsafe food: up to 6 months/Rs 1 lakh (no injury); 1 year/Rs 3 lakh (non-grievous); 6 years/Rs 5 lakh (grievous); death: at least 7 years up to life and at least Rs 10 lakh. | Applies to anyone who handles unsafe food, including "distributes". | S |
| FSS Act s.65 | Compensation: at least Rs 5 lakh on death; up to Rs 3 lakh grievous; up to Rs 1 lakh other. FSS Act "consumer" includes persons "receiving" food. | Free recipients are covered. A waiver cannot remove this. | S |
| s.89 and Ram Nath v State of UP (SC, 21 Feb 2024) | FSS Act overrides IPC 272/273; no simultaneous prosecution under both. | Reporting does not address negligence-death provisions. U | S |
| BNS | s.106(1): death by negligence, up to 5 years. s.275: sale of noxious food needs sale/offer/exposure for sale plus knowledge. s.125: endangering life. | Free donation may sit outside s.275, but s.106 and the FSS Act remain. | S |
| Private waiver/indemnity | Cannot remove statutory or criminal liability; unconscionable standard-form terms are vulnerable. | Use e-signed donor declaration (Reg 4(3) duty), not a threat clause. | analysis, U |
| IT Act s.79 | Safe harbour for passive intermediaries. | Platform that dispatches and screens should assume it is exposed. | analysis, U |
| DPDP Act 2023 / Rules 2025 | Rules notified 13-14 Nov 2025; most duties (Rules 3, 5-16, 22, 23) from 18 months, about 13-14 May 2027. Verifiable parental consent for children's data (Rule 10). | Do not collect recipient videos or IDs. Design to the 2027 standard now. | S |
| Aadhaar | Private entities limited; offline verification needs UIDAI registration and bars storing the Aadhaar number. | Prefer DigiLocker, PAN, UPI-name checks and selfie liveness. | S |
| Labour Codes | In force 21 Nov 2025. Social Security (Central) Rules notified 8 May 2026 (G.S.R. 344(E)). Gig workers eligible after 90 days (one aggregator) or 120 days (several). Aggregators share worker data within 45 days and update daily. Aggregator contribution (1-2% of turnover, capped at 5% of worker payouts) not notified as of Sep 2026. | Paid per-delivery individual carriers likely make you an aggregator. Hiring through Porter/Borzo leaves duties with them. | S |
| State gig laws | Karnataka: 1% fee on payouts, capped Rs 0.50 (2W) / 0.75 (3W) / 1.00 (LCV), from 13 Feb 2026. Telangana Act 2026, Rajasthan 2023, Bihar 2025. | Per-state registration and filings. | S |
| Income-tax | Income-tax Act 2025 in force from 1 Apr 2026; contractor TDS moved to s.393(1) (1% individuals, thresholds apply). | Cite the new Act in payout and 80G paperwork. | S |
| CSR | Companies Act s.135, Schedule VII (hunger); Rule 4(1) implementing-agency conditions; Form CSR-1; Rule 2(1)(d) exclusions. | See Fix 4. | S |
| FCRA | s.7 bars passing on foreign contributions; admin cap 20%; SBI New Delhi account. | Relevant only if foreign funds are taken. | S |
| FSS Licensing and Registration (Amendment) Regs 2026 | In force 11 Mar 2026. Licences valid until suspended; automatic suspension if fees or returns lapse; third-party audits can be ordered. "Petty food business" now covers distribution at religious/social gatherings. | Check donor licence status; do not accept a lapsed licence. | S |
| Jan Vishwas (Amendment) Act 2026 | Act 8 of 2026; FSS Act changes effective 1 Oct 2026 per one source; unsafe-food, licensing and labelling duties said to be unchanged. | One source only. U | S/U |
| FSSAI hot/cold chain guidance | "Save Food Share Food" guidance (portal unreachable): cooked food donated only if hot (60C) or cold (5C) chain unbroken; hot food eaten within 4 hours; reheat to 74C. | Basis for the clock. Confirm the current text. | S/U |

## 6. Food-safety rule set (risk engine v0)

These are inputs to the software. Numbers marked D are design choices, not regulations.

Thresholds (FoSTaC manual, P): danger zone 5-60C; hot holding at or above 60C; cold holding at or below 5C; cook to a core of at least 75C; reheat for hot holding to 74C within 2 h; separate fridges and equipment for veg and non-veg. WHO and FSANZ: 2 h/4 h cumulative rule (S).

**Inputs per listing:** dish category (donor-declared, AI-checked), cook-end time, holding state and log, buffet display time, probe core temperature at pickup and at hub, air temperature, donor class and licence, package condition. Compute **T_dz** = cumulative minutes the food spent between 5 and 60C.

**Always reject (D, built on Reg 2(1)(d), Reg 6(3) and the safety research):** plate or customer-returned leftovers; self-service buffet trays; raw-egg mayo or dips and items dressed with them (banned in Kerala 2023, Telangana from 30 Oct 2024, Tamil Nadu from 8 Apr 2025); home-cooked perishables; food reheated once already; prepared food missing a Reg 6(3) label field; swollen, dented or leaking packs; anything past use-by; broken seals; off-odour, slime, mould; high-risk food with unknown T_dz.

**Tiers (D):**
- Low risk (individual carriers allowed): sealed packaged food with original label, at least 24 h before use-by; dry bakery within date; grains and pulses; whole uncut fruit.
- Medium risk (licensed donors, within 6 h of cooking, covered and dry): plain rotis/parathas/puris, dry fried snacks without chutney or dairy, plain cake without cream.
- High risk (licensed donors only, paid or trained carriers, hub-bound): rice dishes, noodles, dal, curries, cooked vegetables, paneer/khoya/chhena and milk sweets, egg, meat, fish, poultry, curd/raita/kadhi, cut fruit, salads.
  - Hot path: probe at or above 60C with logged hot-holding. Accept. Re-probe at hub. Consume within 2 h of pickup.
  - Warm path, air below 30C: T_dz up to 2 h accept; 2-4 h accept only for immediate serving; otherwise reject.
  - Warm path, air at or above 30C: T_dz up to 1 h accept for immediate serving; otherwise reject. Rice, noodle and pasta dishes always use this stricter rule.
  - Curd, raita, kadhi, cut fruit, salad: accept only at or below 5C.
  - Chilled path: probe at or below 5C plus a cooling log (60 to 21C in 2 h, 21 to 5C in the next 4 h). Hub cold room at or below 5C (Schedule I says below 7C). Consume within 24 h of cooking (D). Reheat once to 74C; never re-chill.

**Clock-aware dispatch:** every reassignment recomputes projected T_dz at eating time. If remaining time is less than ETA plus 30 minutes, auto-cancel and tell the donor to chill or discard. Show carriers and hubs a live consume-by countdown.

**Carrier checks:** calibrated probe thermometer (plus 1C accuracy, ice-point check each shift), separate veg and non-veg probes and bags, label/seal/container check. Carriers may reject; they never certify food as safe. Photos are live in-app capture only (server timestamp and location, no gallery uploads), because AI-image detectors are unreliable (best 75% accuracy in a 2026 benchmark, S).

**AI scope:** dish recognition (sets the tier), quantity estimate, declaration-versus-photo mismatch flags, visible mould or spoilage as reject-only signals, capture-time and location checks. AI can only reject or downgrade, never approve. Replace "AI approved" with "Passed listing checks, not a food-safety test".

**Donor ranking by evidence of control, not business type:** licence/registration category, an FSS-certified Food Safety Supervisor on staff, FSSAI Hygiene Rating, hot-holding or blast-chill capability, past rejection rate. Temporary wedding/event kitchens are a known outbreak setting.

**Religious and cultural fields:** veg/non-veg (eggs count as non-veg), meat type, halal/jhatka, Jain/no-onion-garlic as a self-declared tag. Never mix veg and non-veg in one crate. Route beef dishes away from states that ban them (Assam, Dec 2024, S).

**Hub minimum spec (D):** registered/licensed as an SFDO; a FoSTaC-certified Catering Food Safety Supervisor on each shift; calibrated probes; hot-holding at or above 60C; reheating to 74C; cold room at or below 5C with a logger; blast chiller or ice-bath shallow pans for overnight holding; retained 100-150 g sample per batch for 72 h (good practice, not a verified Indian rule); Schedule-II records plus probe logs.

**Training (FoSTaC fee caps, Jan/Feb 2024 notices, P):** Basic 4 h Rs 700-1,200 + GST (about Rs 826-1,416 with 18% GST); Advanced 8 h Rs 1,500-2,000 + GST. It certifies hygiene knowledge, not inspection skill. Add a 60-minute platform module on the clock, probing and rejection.

## 7. Landscape

- **Robin Hood Army:** volunteer-only, self-reports 406 cities and 18 crore+ meals; publishes no food-safety protocol. **Swiggy Serves** (launched 9 Jan 2025, RHA inaugural partner): about 6,000 meals from 300+ restaurants in 65 cities by 1 Apr 2025; target 50M meals by 2030 (P).
- **Zomato Food Rescue** (Nov 2024): sells cancelled orders within 3 km at a discount; about 4 lakh cancellations a month (S).
- **Feeding India:** site now shows only planned meal programmes (daily feeding, anganwadis, relief kits). No public explanation for dropping surplus redistribution (P/S).
- **Roti Bank, No Food Waste:** moved toward their own kitchens. No Food Waste trains volunteers with the Tamil Nadu Food Safety Department and holds late collections in cold storage overnight (S).
- **FSSAI's Indian Food Sharing Alliance (IFSA):** the regulator-backed network; the sharefood portals were unreachable during research. Whether IFSA membership is still required to register: U.
- **Global analogues:** Food Rescue Hero / 412 Food Rescue, MealConnect, Second Harvest (Canada), OLIO, Too Good To Go, Copia, Leket. What enables them and India lacks: US Good Samaritan law (strengthened by the Food Donation Improvement Act, 5 Jan 2023), tax incentives, donation mandates (California SB 1383, France's Garot law, EU 2025/1892), and public funding.
- **Failure and pivot pattern:** unreliable supply, recipient capacity, verification cost and liability fear push groups toward planned kitchens and agency-to-agency models.

## 8. Economics

- Courier (Porter, Bengaluru, starting fares): 2-wheeler from Rs 48 (1 km, 20 kg cap), 3-wheeler from Rs 205, Tata Ace from Rs 230 (P). A 5-10 km trip: about Rs 80-150 (2W) and Rs 250-600 (3W / light truck) (E).
- Per meal (E): about Rs 2-4 for a full 2W load (20 kg is roughly 35-45 meals); about Rs 0.5-2 for a full 3W or Tata Ace; **Rs 15-50 for a 3-5 meal household lot**.
- Benchmark: a subsidised thali costs about Rs 25 all-in (Rajasthan Indira Rasoi: Rs 8 price plus about Rs 17 subsidy, S). Rescue logistics above roughly Rs 10-15 per meal is hard to justify.
- Dispatch: 412 Food Rescue: 672 of 4,574 rescues unclaimed (about 15%); notify nearby volunteers, then everyone after 15 min; a dispatcher phones regulars in the last hour. OLIO: about 20% of slots unclaimed; graduated penalties (7 skips in a rolling 4 weeks gives a warning; repeated warnings give suspensions; volunteers must keep a rating of 4 or above).
- Messaging: WhatsApp utility message about Rs 0.115, marketing about Rs 0.863 (from 1 Jul 2025); extra charges for service messages from 1 Oct 2026 (S). Budget about Rs 1-3 per rescue (E). SMS OTPs need TRAI DLT registration; links in SMS are blocked unless whitelisted (S).
- Maps: Google Maps Platform India prices cut up to 70% (1 Aug 2024); free monthly calls per product (P). Rank by straight-line distance first, request road distance for the top few only.

## 9. Target framework (the model to build)

**Principles**
1. Safety is time, temperature, source and seal, not a "poison check".
2. AI can only reject or downgrade, never approve.
3. The platform is, or partners with, one registered surplus food distribution organisation per city. Carriers act under it.
4. No recipient-level personal data. Proof is at hub level.
5. Scheduled pickups first; on-demand second.
6. A paid fallback always exists. Volunteers handle overflow and low-risk goods.
7. The records are the product for businesses.

**Donor tiers**
- **A (cooked eligible):** FSSAI-licensed institutional kitchens: hostel and college messes, corporate cafeterias, hospital kitchens, banquet halls, caterers, BHOG-certified temples.
- **B:** restaurants, cafes, bakeries, retail. Packaged and low-risk goods; cooked food under the tier rules above.
- **C:** households and small unlicensed donors. Sealed packaged or dry goods only, at staffed drop points. Decide in the next prompt whether to include at launch.

**Carriers:** (1) paid fleet through aggregator APIs is the backbone; (2) partner NGO teams operating under the SFDO; (3) individual volunteers: sealed or dry goods only, short radius.

**Hubs:** night shelters, NGO kitchens that can reheat, hospital or institutional kitchens if willing. Children's homes: sealed or dry only.

**Core flow:** listing (dish category, cook-end time, holding state, quantity, label fields, container, live photos) → risk engine (accept / accept with conditions / reject, plus eat-by time) → hub match by capacity and ETA inside the window → dispatch waves → pickup (probe reading, seal number, custody code) → hub receipt (probe reading, weigh-in, hub-device code, geofence) → auto-generated Reg 6(3) labels and Schedule-II records → incident hotline, batch freeze, retained sample.

**Dispatch (E/D):** compute eat-by time at listing. Offer to the top 3-5 carriers with a 3-minute acceptance window, widening the radius each wave. Book the paid fleet by 15-20 minutes after listing, or immediately if a model says the job is unlikely to be claimed. Auto-cancel if no hub is reachable in time. A carrier more than 10 minutes late is a no-show. Batch up to 3 pickups only if the whole route fits the window.

**Reliability:** OLIO-style graduated penalties; no-show after accept weighs more than early cancel; ID re-verification after a suspension. Release payouts or credits only after 24-48 h reconciliation; random audits; flag weigh-in mismatches over 15%.

**Modules for the build prompt:** onboarding and verification (FSSAI via FoSCoS; NGO Darpan plus 12A/80G plus a site visit; Darpan IDs are self-declared, so a weak signal), listing, risk engine, dispatch, custody and proof, hub portal, records and reporting (diversion data), reliability scoring, incident management, payments (subscriptions, fleet booking), WhatsApp-first comms with DLT SMS fallback, light multilingual PWA for cheap Android phones (English, Hindi and one regional language), DPDP-by-design.

**Data to record per rescue:** cooked-at, holding state and temperatures, food type, allergens, veg/non-veg, quantity, label dates, container ID, custody events (listed, accepted, picked up with temperature photo, received at hub with weight).

## 10. Business-model options (all estimates, E)

- **Model A: nonprofit service on grants, then CSR.** About 30 rescues a day at about 80 meals each gives about 72,000 meals a month. Logistics at Rs 3-6 per meal plus staff, tech and containers at Rs 1-2 comes to about Rs 5-8 per meal, or Rs 4-6 lakh a month per city. Needs 20-30 repeat donors averaging 50+ meals a day, hubs taking food 9 pm-1 am, 90%+ completion, audited meal counts, and a CSR-eligible partner until year 3.
- **Model B: paid subscription for businesses, free NGO side.** Large waste producers pay about Rs 8,000-15,000 a month per site for guaranteed scheduled pickups, returnable containers, custody records and monthly diversion reports. Needs disposal savings plus brand value above the fee, 95%+ reliability, and city bodies accepting the data.
- **Model C: hybrid with separate resale arm.** Covering Model A's cost needs 300-600 bags a day, 5-10 times Replate's volume. Treat as optional upside.

**Funding order:** years 0-3 on philanthropy, business fees and CSR through a partner NGO that already has CSR-1 and a 3-year record. From year 3, seek your own CSR eligibility. Pursue Model A and B together: B pays for the operations, A carries the mission.

**Carrier payout order of preference:** (1) aggregator fleets for time-critical jobs; (2) unpaid volunteers or partner-NGO teams with receipted expenses and recognition (NSS, college or corporate volunteering credits, only for reconciled deliveries); (3) per-delivery pay only after a legal opinion and compliance set-up. Every payout style invites a fraud pattern: per-delivery pay invites fake or split listings, per-km pay invites padded routes, credits invite certificate farming.

## 11. Pilot plan

8-12 weeks in one city. 20-30 donors, 5-10 hubs, every lot weighed. Track: claim rate, completion rate, cost per meal, hub acceptance rate, peak hours, rejection rate and reasons, time from cook-end to eaten, incidents (target zero), donor retention.

## 12. Open decisions for the build prompt (my defaults in brackets)

1. Legal vehicle: Section 8 company or trust for the rescue arm, with any software business separate. [Partner with an existing registered NGO in the pilot city.]
2. Pilot city and first donor segment. [One tier-2 city; hostel messes, corporate cafeterias, banquet halls.]
3. Carrier model. [Paid fleet via aggregator APIs plus NGO teams; volunteers sealed/dry only.]
4. Households at launch. [No cooked food from households in v1; sealed packaged only.]
5. Payout model for individuals. [Not in v1.]
6. Who funds the pilot, and for how long.
7. Which hubs are already willing (names, hours, capacity).
8. Brand and compliance stance: "records and reliability", never "AI approved" or "liability transferred".

## 13. Not verified, or needs a lawyer or a field check

- Whether pure transporters need their own SFDO registration; whether Reg 5(1) applies to a platform that never serves food (lawyer).
- Platform liability and IT Act s.79 position (lawyer). Liability insurance availability and price (insurer/broker).
- Whether a nonprofit paying per-delivery stipends is an "aggregator"; when the central contribution rate will be notified (lawyer).
- Whether city bodies will count donation toward bulk-generator duties under the SWM Rules 2026.
- Exact FSSAI Schedule 4 cooling and reheating clauses; whether the March 2026 licensing amendment changed Schedule 4; current text of the "Save Food Share Food" guidance.
- Whether self-service buffet food counts as "served to customers" under Reg 2(1)(d) (ask FSSAI or a state Food Safety Commissioner).
- Hospital kitchens, dharamshalas and old-age homes accepting outside cooked food.
- Whether FSSAI's 30%/45-day e-commerce advisory applies to pickup-only surplus marketplaces.
- Insulated-carrier hold times for Indian dishes in 35-45C air; safe chilled-hold time for cooked Indian dishes (24 h vs 48-72 h).
- Eat Right Campus weighting for the surplus-sharing item.
- Why Feeding India stopped surplus redistribution.
- Swiggy Serves current volumes (the April 2025 figures are old).

## 14. Key sources (read by researchers; links as given)

- FSS (Recovery and Distribution of Surplus Food) Regulations 2019, Gazette 30 Jul 2019: https://www.fssai.gov.in/upload/uploadfiles/files/Gazette_Notification_Surplus_Food_06_08_2019.pdf and https://faolex.fao.org/docs/pdf/ind194992.pdf
- FSSAI press release on the regulations: https://www.fssai.gov.in/upload/uploadfiles/files/Press_Release_Gazette_Notification_Surplus_Food_06_08_2019.pdf
- Harvard FLPC / GFN India legal guide: https://www.foodbanking.org/wp-content/uploads/2023/01/india-legal-guide.pdf
- FoSTaC Basic Catering manual: https://fostac.fssai.gov.in/doc/Basic%20Catering%20English.pdf
- FSS Act sections (secondary summaries): https://www.advocatekhoj.com/library/bareacts/foodsafety/59.php (and /65, /31, /27, /3)
- Ram Nath v State of UP: https://www.scconline.com/blog/post/2024/02/26/food-safety-and-standards-act-overrides-ipc-provisions-supreme-court/
- SWM Rules 2026 explainers: https://www.policyedge.in/p/new-solid-waste-management-rules, https://www.legal500.com/intelligence/india/environment/what%27s-new-under-the-solid-waste-management-rules-2026
- Social Security (Central) Rules 2026: https://prsindia.org/billtrack/the-social-security-central-rules-2026
- Karnataka gig fee: https://www.scconline.com/blog/post/2026/02/18/karnataka-government-notifies-gig-workers-welfare-fee-mandatory/
- 412 Food Rescue dispatch paper: https://par.nsf.gov/servlets/purl/10215658
- OLIO policies: https://help.olioapp.com/en/articles/12302644-food-waste-hero-general-policies
- Swiggy Serves: https://www.swiggy.com/corporate/press-release/swiggy-launches-swiggy-serves-to-address-food-wastage-and-hunger/
- Shelters for Urban Homeless guidelines: https://nulm.gov.in/PDF/NULM_Mission/NULM-SUH-Guidelines.pdf
- Food Donation Improvement Act (US): https://www.congress.gov/117/plaws/publ362/PLAW-117publ362.htm
- Incident coverage: https://www.thenewsminute.com/andhra-pradesh/andhra-three-st-children-residing-in-shelter-home-die-of-food-poisoning and https://www.thenewsminute.com/karnataka/holi-feast-tragedy-13-year-old-dies-dozens-fall-ill-in-karnataka-school
