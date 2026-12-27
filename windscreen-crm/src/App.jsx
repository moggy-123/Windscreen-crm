import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { pullFromCloud, pushOne, deleteRecord, supabase, uploadPhoto, deletePhoto, signIn, signOut, getSession, onAuthChange } from "./supabase";

const DB_KEY = "wscrm_data";
// Home base for mileage estimates — round trips are calculated from here and back.
const HOME_POSTCODE = "BS27 3FY";

// Looks up a UK location's coordinates via postcodes.io — free, no API key needed.
// Tries it as a postcode first; if that's not recognised, falls back to searching it
// as a place/area name instead (e.g. "Kingswood"), so an imprecise or missing postcode
// doesn't stop the whole estimate.
async function geocodePostcode(location) {
  const raw = (location || "").trim();
  if (!raw) return null;
  const clean = raw.replace(/\s+/g, "");
  try {
    const res = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(clean)}`);
    const json = await res.json();
    if (json.status === 200 && json.result) return { lat: json.result.latitude, lng: json.result.longitude };
  } catch {}
  // Fallback: search as a place name
  try {
    const res2 = await fetch(`https://api.postcodes.io/places?q=${encodeURIComponent(raw)}&limit=1`);
    const json2 = await res2.json();
    if (json2.status === 200 && json2.result?.length > 0) return { lat: json2.result[0].latitude, lng: json2.result[0].longitude };
  } catch {}
  return null;
}

// Straight-line (as-the-crow-flies) distance in miles between two lat/lng points.
function haversineMiles(a, b) {
  const R = 3958.8; // Earth radius in miles
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat/2)**2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1-s));
}

// Estimates round-trip driving mileage from home to a postcode and back. Actual roads
// are never a straight line, so this applies a standard rule-of-thumb multiplier
// (~1.3x) to approximate real driving distance — a reasonable estimate, not a
// guarantee of the exact figure a mapping app would show.
async function estimateRoundTripMiles(postcode) {
  const home = await geocodePostcode(HOME_POSTCODE);
  const dest = await geocodePostcode(postcode);
  if (!home || !dest) return null;
  const straightLine = haversineMiles(home, dest);
  const roadEstimate = straightLine * 1.3;
  return Math.round(roadEstimate * 2); // round trip
}

// Estimates mileage for a whole day's route: Cheddar -> stop 1 -> stop 2 -> ... ->
// stop N -> Cheddar, in the order given — not a separate round trip per stop. Returns
// { legs: [{from, to, miles}], total } or null if any postcode couldn't be found.
async function estimateRouteMiles(postcodesInOrder) {
  const home = await geocodePostcode(HOME_POSTCODE);
  if (!home) return { legs: [], total: 0, failed: postcodesInOrder };

  const points = [];
  const failed = [];
  for (const pc of postcodesInOrder) {
    const coords = await geocodePostcode(pc);
    if (!coords) { failed.push(pc); continue; }
    points.push({ postcode: pc, coords });
  }
  if (points.length === 0) return { legs: [], total: 0, failed };

  const stops = [{ postcode: "Cheddar (home)", coords: home }, ...points, { postcode: "Cheddar (home)", coords: home }];
  const legs = [];
  let total = 0;
  for (let i = 0; i < stops.length - 1; i++) {
    const miles = Math.round(haversineMiles(stops[i].coords, stops[i+1].coords) * 1.3);
    legs.push({ from: stops[i].postcode, to: stops[i+1].postcode, miles });
    total += miles;
  }
  return { legs, total, failed };
}

const RETURN_VIEW_KEY = "wscrm_return_view";

// Bump this every time a new version is shipped, so it's obvious from the app
// itself (Home screen footer + Settings) whether a deploy actually landed.
const BUILD_NUMBER = "B215 · 27 Dec 2026";
// Not VAT registered, so the "Apply 20% VAT" tickbox is hidden on invoices.
// If you become VAT registered, change false to true and the tickbox comes back.
const VAT_REGISTERED = false;
// Your business address on printed / emailed documents — can be switched off in Settings
const MY_ADDRESS = "3 Goosander Grove, Cheddar, BS27 3FY";
const SHOW_ADDRESS_KEY = "wscrm_show_address";
function showMyAddress() { try { return localStorage.getItem(SHOW_ADDRESS_KEY) !== "off"; } catch { return true; } }
function addrPrefix() { return showMyAddress() ? MY_ADDRESS + " · " : ""; }
// Embedded directly (not a URL) so nothing in any emailed/printed report ever
// reveals or links back to the actual live app address.
const LOGO_DATA_URI = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAMgAAACHCAYAAABTVhYnAAAdS0lEQVR42u2de7QcVZ3vP79dVV3nleQkkMhLIYEkJCcRvaDik2SJMzij3uvoOSKOLtQ14Hj1DqjDCJL06QTEx6hXx3sVGMd7UUc9Z66j4mN8TQIqzmBkEHPyBE1AwiOQ13l1d1Xtff/Yu09X93kkQQIZen/XqtV9uutUVVf9vvv33L8NHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHk8fxN8C/0BaF8YIfYOK5fPtfe9ZZRjqN5RKetJzKRqhB2Foo913y17DQK9GxPgb6fFMYYQwYAKKG0IwckQEOhyKRUVxQ0jvQHBEx/TwGuS4Q+9AQG8v9EnW8Pl1j56MGV1KVlmG6DMxPBujnwXShTExQgCkoMoYDqLkYUR2Y2QnYbiVINzJ1afvbyTMhhBWaUqi/Y33BDnOtQWKPtGANYNufLCDh8dfjDKvIktejjbLCaNuwhhEwGjQKWht3xtjPxcFKrCbKPt5Mg4624uoe1DBbSh+xJLFv5wgYdEotgwKg32ZfxaeIMcXBkzQoC0+vPPFpOZSdPZ6OufNJ2qDtALVMSvoWWpANBiFCoUgBBXWSZMldn9DFdBAAIQEkRDGEIT2WLCZIPgGYr7Oh5ZsmTDB6MdrFE+Qpx9FoyYEsXcg4LnPexua99PW1UMyDkllJ5i7QW0hULsw5hEIDqCTCoU4JcsCFDGZzMHokzB6IaKXYlgGnEWhvRMVQFKGpKIRyTC1Z2YCojYhaoPqWBUVfAfkf7HmrH+duB7v1HuCPG3mVBGZIMf6ey8H3ofR8zD6xxB8A63+ndKZ9z/hU3zkgdNIy+eS6VdhsgsJoqUEBaiOQpZmTt0AaERC4i5rrsH3QX2YNWf+bErt5uEJcmy5YWRiVF6/448wXImKqqBvIVHfpbSw3EikoQg6FfMSw9AhzcnnZpPMn2JR8dBrA+LZirOAfQ9mlFanOU1VQN37UtCXgPkzCu3zqI5BWs0QUSBgjDXZ2mYJWQKoL6L0Gq5d+qDXJp4gT+X9MhTvXUCg3w5mAciXWbvkPyb2uNFElHcqTl6cTjtyF3/XBh0hHUrormbsOaVKSdLJ+xUV+94SMe8ryUSu5KO7T6FavRSd/SWFjtMoD4POMkQCR+AMULTPEdLKI4j8NWsWf2mSSejhCXJMzKrCriWIPhfDb/jQmfdMmDFDQwH0pA0C+LFHTmL84ErIzsHIMtBnYMx8DLNQErrjphjGQfYBexC1EyW/oVD4NYvO2NFAsvfuiPm7JRUbCNhyAmn4Hoy5kiiew/ghSwwRcURJCaKQQgcklVvQ+95L6fxD3uTyBDmGTvl/dEN0IqUV99q/N4ScMku4/Lyk7jvs7qFaeQ1aXwTmeYRRN0GhHp3STjZVYCNXKoSg9t6FdXUG5UOQVHYj6icE4TdI1E8mzLeiKVCSqouYnUXGDajwjS5CltcmBtB0dAck5XuoVi7mupVbKW4IG0w4D0+QYxDBCifMouLv2giz12P0OzHZBRQ6Q7LERp90loAxqLBA1GYJYD/fj6g9iDyE1gcIZBhRCVoXwMwGWYAxCwmjU4lnwfjBg4h8FdRnWbt4aJJGWbfzbWA+hQrmURlNkZqGArRJaesM0fpxTLmX4soNniSeIMeKGIqeQaGvL+PGTRGPdL8do68gKixDaxtlMiSgDSoo2OhSBknlQZT8DC23E6m7SNRv4czHZvQJiiYk2j2fbPxsUBcg5iIkOAPkZ0j2Ma5deqf1ezZFXH5eQnHLEoLwFqL4RYwdbCSJMRlhIUCCCkn1Tazv+ZYniSfIk4vegWAiU71u+59g1HUUCs8nqUBSrtn1hiAKiTuhOnoI1LcJwq+RZD+ltOTQlI74lh6htxeGNgo9qwyDg0wbdbpu+6lI9EYwf0yWbifTn6a0bNeEsF95RzvdJ/w9hY5LGDuQIuQ0idaEkSKIUtLKGyit+LYniSfIk6Q5nCAVN89DxR8nUO/AaKiOZaAEjEEkoH02VMuPIOpGJPgH1iza3UCw5fMlV5lrCTVjYKBf6OkRhubLpJqr0rZXI+plEPyCbNG/0E82Qap12z9B1P4+xg+lYPKaRBOEQhBVSdOLKC3b6B13T5AnixwvIyz8A2HbYsYOWEEVURiTEneGZEkFFXyGNPwkpYUPT0S4APrQ8CTkIYwRBlENx7vud+eTldvRB38FLxqhB6FPMvq3XU/ccY01t5o0SRQrkP2IfjFrl233IWBPkCd2fwaMcsL2TpT6HBCRlK19b7RBlKF9jiKpbkRlV3Lt0rsnSNW/KjumybmiUZQwIIb37ojpLHfwkefuxxihf2NAaXVK/9ZP0dZ1BaP7J/skcWdAmgxx4tzz2btgjH6MTyY2IvS3YCbzZmNAn6Ss27aGsG0d5RGDyTQShOhMExZssWFaLrJ28XoQkyNGSukYX2JtxLejfwWoOK1mwGT2WpZdSf/WU2if08d4znEXCSiPpnR297D3sc9Tetafw4YQ8P6I1yBHYVb1b7metlnWTDE6QJRgdEbUFgAHgLeydsl37Kidq896+p6naQgA0A+zH4gZHvs5Yfh8KmP1PIn1gFI6ZoeUx99K6ewvMzAQ0OdL5j1BjsjnGLqW9tnrGT2QIiYAEYzJKHQEGH0/mNexdumvXU4km9nhfpojb8X7lhBkm9BpJ1kq9Yw7mjAEZD9B20qSLz5itVPJ+yOA8regCQMmcA75pcRd662DmydHe4DWu8nklTlypMclOQBLjg0hpTN3kCVXUOhU2DkmtSFSkSaaQvsJVEc+Rqmk6enxA6fXIDONtttfSKh+SpoE6NTWNxljfQ5Rj1LNXsF1y7YfZQ5BmrYGh2cagsk0z8k0bUehFTd/j0LnqykPN5paSEZYUBh5KcXFv/CmltcgTSJnhOW9huKO2Sj9FQwFdIojh0GFBhVUyapvOEJyCLWZgPY+GzdyZ84Rzm+Z+655yw6zv3HnCA7/A1dpQIjj/0FWHUMCm7uZ+P0aglDIKtcDMNTro1leg+RNKzdiFoduon32XzCyP52ouDWktM8OqY5eRv/ymxvqsKa+p8oJcR4F4GTgOW47BZgPnAjMAdrdPjUyJUAZGAYOum0v8CjwAHA/8PvcedRhNUo98PBR4q6rJuVHjNHEHQpjVrNmsU8g4sO8ddOqry9j/c5ViPoLxg5kdXKYjPY5IZWRr1LquZnLNkWUJDlMFClzwv8i4ALghUAPcMIRXI1uMsmmDVIBu4ANwJfc65Q71bFRY4zwiT0fZ+TQOwmCeejUdYpwQ4EEkIx9ANjIEC2vRbwGqc3zAAVDdxK2PZ9kPAMCDJooAm0epTBrBZWb988Q4akJ5rOADwN/7jQCwONOmH8L7HYa4GH3+QFgBBjH5jESdxwBIiAm6pxNMtrtSLcIWAycA6wAutw5vga8y2ma6UmSD1/HXZOz7GBQUYqSc1i7dGurZ9i9Bim6jPO6HZcQzXo+YwdzzqsxhO0BldG/4ZrTHp/B76iN9gXgVuAFwE+B64FfOyIkRz98CXZEH7XvwxjSKsRdUBkB03kCDL8IWANc7Mh5EfVkn5naFzFC8ODnqQz/FUp1YLK6FjFkxB0RleG3AVfDxsaol9cgLeic30TIg1vuJiosozpu7DxvbL6jOnYnpRXn0zeoZug5FTiz6nLg88AvgZcB1Sl8E2mKRk31ChSFy04JOOHcMylECxg+8DtmzX8DRs9i9PEv84kLfpc7TjvwI+ClwH8H/nfumqaP1q0d+iptnRczPlzXIsZoojZFWt2JsILSimR6svko1jNce2wIETHs2f6nxB3LqY5rR466TAdRPyKG3l4O43d0A2vd6P0eR45CTruYKSJSWVMEKxe6LWluujzhhvO2oeKIead9iCBaC/IuTnzO6RQ3v5D3373AnWPcaRGAa4G5OTNtCoL0WtMyCG5Ba8ConNZSJGVDWFhMGJ8HGAYGWlZOWjzMu8qaDia7vGmEzIjaA6rjm9BLf0CxqOgT40zS/Ba4e6iB97nI1NeBO933VY4mVzEliY3iUPnf0EmCqDJK/TtJ2g3RY3SFY+4cCrgd2OQiZe9316Soh5rrW1+/LXDUs26jOvZ7m//Im1GS2WZ3yZ8A2FJ7T5AW0x7O+SxuX4SS1VRHJTeXG4IIwuhz1kFdVSPBVPkIA5wBXOn2+WyTk9ycIFRTbMEUm+KCC0JKInQVlpJVBklH30aq17P3e9+ntPS3lFaM0BhW/ow753uB06fRWimUtK0YOHUMpX5M1A6N2XXbOki4AID+VS0b6m1hJ905n6JfS9wVT0RzjDEEYUBl5HGY9U1A6F+VUWIR8BagZtZo4DvAd4HrXDTpHuCunFaZynY/cm1y220aFcLSZQ9ziexBBZClEdKT2L5xhhwJAuCbLlK2CCgBlwJ/CrzGBQkqLmr2FRdJE4z8CMyltlP8RLRX2daneiXX75iPyN6GfmCeIK1kXplX246ENQGRjEJHSGX8h5Ses49iMUQkBf4eWN10kLcDHwTe6AT1/ibHHGqhWkuq/BbnzB6V0wSQz6brNOUSGadQWEy1WkakArMyzHDFnauaI8kwsA1YCPQCdwMfc9fQ8ON5U/AqZ03eaVuXqoLrgiIgQpZqCu1zSM1y4Db6BtW0Tr8nyDMwciWiuWH3XMYOvYCkYov27Jd2GBVzq32/0Q3GnOz+e5x61joGPpU78quAH+Sc9nagE+jIESPKEePIg43Vauq0QArDNWKMA2Pu9YC7rpc5snXkrq2c017twGkYbQ/8UHk3J7XtIiwsISmbiSpfRBMUFOloD3DbxKI/niAtgNpomJZXUmibV49eGYNSAeWRMlHHHSCGjRfU/mu98y/mTmEy1YQnBv7oiVB2hghZ7evwCTyvmqPelvtsj4t4CedeFnLTeQn9W7YRRJYgDWcXEFncymGc1iRIbTTM9DnE7VAtW0EyGKJYSKo7SBc+AEa4TVInqP+ILed4MXCaG8HfgU0K6px5lE0W8CnDrTLN+6MhkJnifdBEji3OeW/HZvNvB/YBwmvebPjVTQA7UAGNc+aN2CZ35gzALgHnCdJyptayRhmrmRXJb2yEa0NIidpcDwU8BHwj9w9/kyOFyUWknmzIUXxucj6MAmYBN04Rvcxnx3dNPrJbqwSzAHBtiFpPRFo0zLuqJhxnuESZNJkVW6cxVyTnXL8RG941zq8I3Pe1cPBTNcMwH8qtmXuBuyYDPBtbfhJST1za39+zyrgjPOS0hTT4aToDbebmIljiCdIKKDlTwuhnuV65MmFWWOd11xEI4yr3dxn4J2y491F3T8MpCPNk1jNluWPm552I03K3Av+PWhMHeHlu/8mkLbTvb7wPtbcGRNr4TK3osvWsrBY0sYyAGG7cFPGQzMZkebkQdAqBeqRhhJ0snADPc/+4BviE+2wucB5woRPK57oolprCoT8awpic6WaazLhHsbmX24CfY4sjax0crwI+Cpw75TkHB+1rOl52h5QmE9TKSPpAyyaUW9cH2XNyBAfi/KQ6QMhS0HqkQYAmDat0OvMK57hH7rv92KLBH7nvnu2IdD7wSuz8kBpJnojQ1f73F9hw8s8cOfY36wT3+kNHkEXuGhOmKoXXOkOpKQwoAdPac0JalyBde4XhUDU5puKmnlrTZPmkaac14ZrrnF9cROsuJ4BRbhTOsNnqB5zJc60zxf7Mff9/sJW/BaZPwIn7bjZ2UtQCYAB40xTPUTU56Sk2YQg2JzMHeGxqQ1sFjgyTY2tCQtezU0+QVsOJ52SMbE2n9Duz9HDOaJwbpW/A5hY2zbB/bfTeljN1ljtHP5zB3Kr5MO3Ucxlbc8esOeZTCfBFwMfd+063PdagQXp7YRAIoza0NJmAprYE9QiX12ZQ+lKTFoB7/ruoYvQ4EtblwhiDCgSjYgC2DMoRBDiWA//mTK0NwG+wc8UPAKPUiwRfgM2b1ITshW47WhPrMmc63eOuocNpiPnYue7nAH/szpd/ztM/61R3ExYavXARO/1WqccB24SuBXtltaIGMROlJmuH9tlVnaQ+YUmFQqZnN4ywk1FxQl8zjwLnmF/YtE8Zm1DMgJNq4uju+6ewMw5jpm/3WTOxup0DvgBb8vJzp7Uq2CLJ2e44zWSqrbFuptRSQxvtAKCzkyclCg0GFdgQMEBPv3DMe6l6ghwfGHTl4cpVyJra6uOiUYEiTU9qEKBGoasJf8WN3vmWPrVkoXICG88QjXqLi3QpZi41qeVZTmhy1E+ZhhD5a6hpuYTJRZR5nDH12QUkuG+ae+EJ8ozFxMOWe5GmYJIoEL3wMEcoUy8ArAlyMA2ZphJ4sOUev82N8DOZVTGwlHpuxTSRZbprqGEM2xii8brq5SNL6onCiZL3Wk5om49itSqUDLlyirpgGA2Z7mkSoGZUqSfhpsswTzfi1sye252ZFR9BFGsO8BK3bzMpDuezCLbTyeikYw/2ZRRNiGxZatdWJ19RoKiOaYyy6yHWqw88QZ75qD1s82uqYzrXxUSRVgGzMtccbqoWOtUpBO5IURvlL3PbE4wyHLFTD7bhXONvKRqxFQU7noNmEaZKY0PrSJFlDzBn304Auw5JC46hLcmP2sPOsu1ovYuwYLt5iAhpBUQtgt8umhCkySOymdJkObyJ1fz9kW76CIkw3ecPTn7eG9377IW0dRbQOldSYIxdkVd+yftfMk7vQNCKId7WJQhi7JzsFVWUup2wzYDYuiZDSltnBMkr3IQpNc0IfjgNIk3Oc77X7tFueoq/83VVh9MqD07ar1ZGI7zKZQRNw/2xRZu2ImC5b9rQupDg2xgt9UpWI7bCN3udFZpJtndNWA7NcNRaMWFt/6maM4RHuTU2dGjssVVl5umwY02Kxa5h+In729HZhSTlvCwYlIRURsvEbT9w2sZ3Vmw59DmzRctPqIw9TBCdRJZqBEV1DERWU9x9CiXZ05QkqwnlwSnMm1pO5CfAu7H5iwI2Cx5jM+K18G/UJPRTz0mva43aNNsy9TalZfd6EDvn48LcNUyPARR9RjOy7RUUOp5DZTTfD0xT6FAk43dw9cJdvvVo66oOu55gackh+rf+E3Hnexg7qEFCtE7pmNNFdeRi4JO27c+kLPKhw4zY9z3FP2hkhu+arn0Q6DPoLW8lCnDmpaq5H0ggqPBLOV+lZQnS2iZWLYxrzI1Ux9xKUi6alZQh05dT3FywfaGMTGO25Dsk5ictKac9gj/QtJrJ1AqoL5lQ0zjN1wP5nE3RKPp6NdfdfyrCf6UyaiZ+dy16VR5+lML8f7YBjVUtvfxBaxNksC+jdyCgtHwzOr2VttnWSbftNzPaZi2BsA8RQ3Fj0GRS/at7bcsJa+zI8d0ZnPL0D9yyaRz2H1PP4Neup1bg+NP6tW9UIIZk+HLiri4bvZJ6EqjQKYh8kQ/OO0hxQ9iq0StvYjUjKKwnqbzO5gJcf6i0YiC7lk+bQfaRuIRibUT9ITZ5d5YT1JqG2YWtlYKnpo9UTUt8HrgXW/NVI08Bm63/OSAUi4b+VRrun4eMvIvKqAETuMi1IQgVldERiD7rNGbLL+Tpu7tDfXWptVu+QHvXOxg7YNcTNyajozugMnwV/T0fb1r+YIaFao7L52wmVozq33w98exrGDuQ5dqtpnR0h4wf+lvWrfhrv7qUJ0gdxaIzNXsXIMFmROaSJtgO6KFB1BgqeR5rVt7XFNUJmHqBzadLsKa/nqJRlDAUdyxEmXswWTs6s10Ure8BRj+OUcvpX2pL3EVafoUpnwcBJpY+Lq14GKOvoNDh+vaKkKWGsNBFFtxsZW+jyjns0y2w+XRhhutxvgfp/yRq6yTLLZqDsaFdI9dSOvsxBlGeHJ4gjeirrSfe82XGR75MR3eINimiAsojKXHXaoqb11FanXLZr/5z+W4103Dt0FuJO1/L+KG8aZXRNiukfOg2+s++2a7X6E0rb2JNBWOEfgSGOpDwDsJoJZWRDFEBSEqhI6Q6ejHrVn6dyzZF3HRecvyTw5mE63eciTa/Aj2LNLW9iA2aIAAVjBGq53PN4ntbPTHoNciMw4UzK0orRgjU69Hpo0TtAVprjA5Iy5qw7f9S3LqKm85LuGxTdNwTHuDTO2Ky7KsE4RzSxNQbdaMpdCp0+m6uWXyvrU/z5PAEmdEfEU3vQMCaJfeRpK9D1CGi2PokWQo6jQnDb1EaevnxTRIj9G+0An8g/QJx5wuojKZ104qEzrkhlZG/o7/nSxQ3hN608ibW0dvta4ZeTqHwbYzptstDixBGCglGydKLKS3/DgMmoBd9/Di2RiZW7+3f+lHirqts6Lq2UCcJHXMiKqPfw5z9WnoQW5vmHXOvQY5Yk6xOKW4IWd/zU0x6IfAAbbMDQJMkGp12Eobfon/7e+mTDHEl9MeDWTWAsuTYViTuvKphLXRtUtpnRyTjv8DMexP9GIbcmoUeXoM8YU3yoV+dTjzrKxTaX8rofg3GIErRNlvIKrcQxldw9en76R0IWN5rnhZbvpbrQAz922+g0P5BygczaqXxhoT22RFp5U6i+CKuPn2/d8o9Qf5w9JqAQckobi4QRB9FBVegNVTHU0SgfU5IUr4PUR9g7eJv2v95iolSI3JxcwFVuJFC26WTNEfX3JDK6O2MV/8bH3muJ4cnyJM9OjthKm17NRL8LVHbcirDkCUVwjgmiEBn/4yS67h28V0N/gCr9DERxmJR0dNvJ0Ct37YQo24hantZblFSDQKd3YrK+Nc48Ng7+NRLxj05PEGOjfM7gKJPMt5/dyfd7Vdi5K+I2k6kPAw6S4g7I7IkQQWDoD7HmjN/NmmkB2CVpn+iH9cUPYANFPsF+p1P1CzMOUccYN32i4HPoKL5VEZqtWQpYRyiAtC6SHHJuglStWCXRE+Qp8zkGggY7LMh0eu2n4oJ/hKtLyWKTyWtQlaBqB3SCiA/h2AQFf4Laxdtn9G57u8XStM4zEWj2Pf9iM+8umrDt44Yxa1nEIbXo4JLSCqQJfXK4o5uRVLZhcneTfHs71M0ypLSO+SeIE+lNgEo3j+PMHk9JnszOnsJUdwOAsopjPLBChLeheg7MOqXRNFWqskeWLpvkna4bFPEyd1zKchJhPF8siSmMnKAaryTG5bsBeAj982hqt8N+gOE8TzKw9nEUg5xR4AxYPgC48NXc8N/2dtUiezhCfJU8cQIgzmiAKy7dzGK1aTpatDnoPXpFNo7iGdBFIPWkIzB+CHQ+gBwCGEUpIxIAjKKBA8RyA4INwF3ce0Ztkfuxx9awNjI28C8m0K8kPIIZGkVCIk7FEEEafUXBGoNHzrrJwC+dN0T5PghSnPC8EYTsWfrQpQsxMhpIAsw6QnYptMF21FejQD7UOEDBNxHNdtJadmehuOX7n0pot+MTvsodM6nOmqDAyIxsVuqJKvehcgnWbP4H0EMvQOBXXzTm1SeIMdNtGtzAfRpUCgQd+3lmtMef0LHuf6+Z5FlLwDzSrR5JZiVhDFUR22Tu0K7cn9XIfgxEt3Mb35564RvlPeTPDxBjivfpLhzFlHhLJReSaZPB6MwZj9aP4xhLzoZJgptI4WMGBXOwiQnYTgdWIKYZWiWEBXmEcagU9AZbokCqI5VkOAuVHArhN9k7cL6qrzenPIE+U+FD//+BLLyOWDOR2fngizB6FPBdBO1CUEMYQQqAqXsdPgsgaQMyTik1QTU4yizCxXejVZ30FG4g6tOv68hwtWD0CdTr2Lr4Qly/JlaM4RUr98xH2NOJctORXMCmG6UKoAojMlAxkAOELAXJXsITnyQD847OOnZFTccuwSkhyfIU2dyYXv89qwyT9z8qWXkwZPCE+QZzhk3c7EHmXHlpp5VhiGMT+55eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHgcPf4/03zU3+ouaP4AAAAASUVORK5CYII=";

const STATUS_META = {
  Booked:        { color: "#2563EB", bg: "#EFF6FF" },
  Complete:      { color: "#059669", bg: "#ECFDF5" },
  Invoiced:      { color: "#7C3AED", bg: "#F5F3FF" },
  Paid:          { color: "#374151", bg: "#F9FAFB" },
};

const DAMAGE_TYPES    = ["Chip", "Crack", "Pit Fill", "Scratch"];
const JOB_TYPES       = ["Repair", "Replace"];
const PAYMENT_TYPES   = ["Private", "Insurance"];

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function todayISO() { return new Date().toISOString().split("T")[0]; }

// Format ISO date (YYYY-MM-DD) → DD/MM/YYYY for display
function fmtDate(iso) {
  if (!iso) return "";
  const datePart = iso.split("T")[0]; // strip any time/timezone suffix (e.g. from a timestamptz column)
  const [y, m, d] = datePart.split("-");
  return `${d}/${m}/${y}`;
}

// A reminder is overdue if its date is in the past, OR it's due today but its
// specific time (if one was set) has already passed. No time set = only goes
// overdue once the whole day has passed.
function isReminderOverdue(r) {
  if (!r || !r.dueDate) return false;
  const todayStr = todayISO();
  if (r.dueDate < todayStr) return true;
  if (r.dueDate > todayStr) return false;
  if (!r.dueTime) return false;
  const nowStr = new Date().toTimeString().slice(0, 5); // "HH:MM"
  return r.dueTime <= nowStr;
}

// Pricing is tiered: for each repair type (Chip/Crack/Pit Fill), a price for the 1st,
// 2nd, and 3rd-or-later repair of that type on the same vehicle/job. Trade customers can
// override any of these; anything they haven't set falls back to the Trade default.
// Private customers always use the separate Private default (no per-customer override).
function getDefaultPricing(data) {
  const table = data.settings?.find(s => s.id === "app")?.defaultPricing || {};
  const out = {};
  DAMAGE_TYPES.forEach(t => { out[t] = { 1: "", 2: "", 3: "", ...(table[t] || {}) }; });
  return out;
}
function getPrivatePricing(data) {
  const table = data.settings?.find(s => s.id === "app")?.privatePricing || {};
  const out = {};
  DAMAGE_TYPES.forEach(t => { out[t] = { 1: "", 2: "", 3: "", ...(table[t] || {}) }; });
  return out;
}
// The effective pricing table for a customer: Private customers use the Private default;
// Trade customers get their own prices layered over the Trade default.
function getRepairPricing(data, customer) {
  if (customer?.custType === "Private") return getPrivatePricing(data);
  const def = getDefaultPricing(data);
  const custom = (customer?.custType === "Trade" && customer.pricing) ? customer.pricing : {};
  const out = {};
  DAMAGE_TYPES.forEach(t => { out[t] = { ...def[t], ...(custom[t] || {}) }; });
  return out;
}
// Simplified trade pricing from 1 Dec 2026: every Trade customer pays a flat price per
// repair, charged for at most 3 of each type per vehicle (any more on that vehicle are free).
// Overrides individual customer prices for these types. Other types (e.g. Crack) unchanged.
const TRADE_FLAT_PRICING = { from: "2026-12-01", cap: 3, prices: { "Chip": 35, "Pit Fill": 15 } };
function tradeFlatPricingFor(customer, date) {
  if (customer?.custType !== "Trade") return null;
  return (date || todayISO()) >= TRADE_FLAT_PRICING.from ? TRADE_FLAT_PRICING : null;
}
// Price for the Nth repair of a given type (1-indexed within that type, for that job/vehicle).
// 3rd-or-later repairs all use the "3" tier.
function priceForRepair(pricingTable, type, countForType) {
  const tiers = pricingTable[type] || {};
  const key = countForType >= 3 ? "3" : String(countForType || 1);
  const val = tiers[key] || tiers["3"] || tiers["2"] || tiers["1"];
  return parseFloat(val) || 0;
}
// Given a job's repairs array, work out the price for each repair (in order, counting
// per-type) and the total. Returns { lines: [{repair, count, price}], total }.
function calcRepairPricing(data, customer, repairs, jobDate) {
  const table = getRepairPricing(data, customer);
  const flat = tradeFlatPricingFor(customer, jobDate);
  const counts = {};
  const lines = (repairs || []).map(r => {
    const type = r.type || "Chip";
    counts[type] = (counts[type] || 0) + 1;
    if (flat && flat.prices[type] != null) {
      return { repair: r, count: counts[type], price: counts[type] <= flat.cap ? flat.prices[type] : 0, capped: counts[type] > flat.cap };
    }
    return { repair: r, count: counts[type], price: priceForRepair(table, type, counts[type]) };
  });
  const total = lines.reduce((s, l) => s + l.price, 0);
  return { lines, total };
}

// Finds a job's invoice, whether it's a standalone single-job invoice (the Private
// customer flow) or one line among several in a Trade customer's combined invoice.
function findInvoiceForJob(data, jobId) {
  return data.invoices.find(i => i.jobId === jobId || (i.lineItems || []).some(li => li.jobId === jobId));
}
// Every job id an invoice actually covers — its primary jobId plus any line items.
function jobIdsForInvoice(invoice) {
  const ids = new Set();
  if (invoice.jobId) ids.add(invoice.jobId);
  (invoice.lineItems || []).forEach(li => ids.add(li.jobId));
  return [...ids];
}

function loadData() {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      // Keep uploaded photos (have a url) AND pending photos (waiting to upload offline).
      // Only drop malformed entries that have neither.
      if (data.jobs) {
        data.jobs = data.jobs.map(j => {
          const strip = arr => (arr || []).filter(p => p && (p.url || p.pending)); // keep uploaded OR pending
          return { ...j, photosBefore: strip(j.photosBefore), photosAfter: strip(j.photosAfter) };
        });
      }
      return data;
    }
  } catch {}
  return { customers: [], vehicles: [], jobs: [], invoices: [], mileage: [], inspections: [], communications: [], settings: [], timeOff: [], leads: [], reminders: [], emailEvents: [], technicians: [] };
}

// One-time cleanup: remove the old duplicate lastsync copy
function clearStorageBloat() {
  try {
    localStorage.removeItem("wscrm_lastsync");
  } catch {}
}
// Writes the app's data to the phone. Safari only allows about 5MB, and photos taken
// with no signal are held here until they upload — so if it's full, warn clearly
// instead of failing silently. Returns true if saved, false if storage is full.
function writeLocalData(stamped) {
  try {
    localStorage.setItem(DB_KEY, JSON.stringify(stamped));
    return true;
  } catch (e) {
    alert("⚠️ Phone storage for the app is full — this change has NOT been saved.\n\nThis is usually photos waiting to upload. Get on wifi or good signal, give the photos a minute to upload, then try saving again.");
    return false;
  }
}
function saveData(data) {
  const stamped = stampData(data);
  if (!writeLocalData(stamped)) return Promise.resolve();
  return pushChangedOnly(stamped).catch(() => {/* offline — will sync later */});
}

// Add/refresh an updatedAt timestamp so the newest edit wins when merging
function stampData(data) {
  const now = Date.now();
  const prev = loadData();
  const stamp = (arr, prevArr) => (arr || []).map(rec => {
    const old = (prevArr || []).find(p => p.id === rec.id);
    const oldComparable = old ? { ...old } : null;
    if (oldComparable) delete oldComparable.updatedAt;
    const recComparable = { ...rec };
    delete recComparable.updatedAt;
    const changed = !old || JSON.stringify(oldComparable) !== JSON.stringify(recComparable);
    return { ...rec, updatedAt: changed ? now : (old.updatedAt || now) };
  });
  return {
    ...data,
    customers: stamp(data.customers, prev.customers),
    vehicles:  stamp(data.vehicles,  prev.vehicles),
    jobs:      stamp(data.jobs,      prev.jobs),
    invoices:  stamp(data.invoices,  prev.invoices),
    inspections: stamp(data.inspections, prev.inspections),
    communications: stamp(data.communications, prev.communications),
    settings: stamp(data.settings, prev.settings),
    timeOff: stamp(data.timeOff, prev.timeOff),
    leads: stamp(data.leads, prev.leads),
    reminders: stamp(data.reminders, prev.reminders),
  };
}

// Global flag so the realtime listener doesn't interfere mid-save
let SAVING_IN_PROGRESS = false;

// Save then reload, but wait for cloud push first (important on mobile)
// Defensive cleanup: drop any record that references a customer (or job) which no
// longer exists. This can happen if a customer was ever deleted without its related
// records being cleaned up too — those orphans would otherwise fail to sync forever
// (the database correctly refuses them) and block every future save with an error.
function cleanupOrphans(data) {
  const custIds = new Set((data.customers||[]).map(c => c.id));
  const vehicles = (data.vehicles||[]).filter(v => !v.customerId || custIds.has(v.customerId));
  const jobs = (data.jobs||[]).filter(j => !j.customerId || custIds.has(j.customerId));
  const jobIds = new Set(jobs.map(j => j.id));
  const invoices = (data.invoices||[]).filter(inv => !inv.jobId || jobIds.has(inv.jobId));
  const communications = (data.communications||[]).filter(c => !c.customerId || custIds.has(c.customerId));
  const inspections = (data.inspections||[]).filter(i => !i.customerId || custIds.has(i.customerId));
  // Tombstone anything dropped so it can't resurrect from another device's stale cache
  [...data.vehicles].filter(v => !vehicles.includes(v)).forEach(v => { addTombstone(v.id); removeSig(v.id); });
  [...data.jobs].filter(j => !jobs.includes(j)).forEach(j => { addTombstone(j.id); removeSig(j.id); });
  [...data.invoices].filter(inv => !invoices.includes(inv)).forEach(inv => { addTombstone(inv.id); removeSig(inv.id); });
  return { ...data, vehicles, jobs, invoices, communications, inspections };
}

// Quietly persists a small patch to Supabase in the background — no "Saving…" overlay,
// no forced reload. Safe to fire alongside opening a new tab or native app (mailto/tel/
// window.open), unlike saveAndReload, which can appear to hang if the tab gets
// backgrounded/throttled right after. The change is saved locally immediately either
// way, and will show on screen next time the app naturally reloads.
async function silentSave(patchFn) {
  try {
    const current = loadData();
    const patch = typeof patchFn === "function" ? patchFn(current) : patchFn;
    const merged = stampData({ ...current, ...patch });
    localStorage.setItem(DB_KEY, JSON.stringify(merged));
    await pushChangedOnly(merged);
  } catch (e) {
    console.warn("Background save will retry next time:", e?.message);
  }
}

async function saveAndReload(data, returnView) {
  data = cleanupOrphans(data);
  showSavingOverlay();
  SAVING_IN_PROGRESS = true;
  const stamped = stampData(data);
  if (!writeLocalData(stamped)) {
    // Storage full: don't reload, so whatever's on screen stays put and can be saved again.
    hideSavingOverlay();
    SAVING_IN_PROGRESS = false;
    return;
  }
  if (returnView) { try { localStorage.setItem(RETURN_VIEW_KEY, JSON.stringify(returnView)); } catch {} }
  // Push only changed records, with a safety timeout so it never hangs forever
  try {
    await Promise.race([
      pushChangedOnly(stamped),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout after 12s")), 12000)),
    ]);
  } catch (e) {
    hideSavingOverlay();
    SAVING_IN_PROGRESS = false;
    // Only warn if genuinely online — offline saves are normal and sync later
    const msg = e?.message || "";
    const isOffline = !navigator.onLine || msg.includes("Load failed") || msg.includes("timeout") || msg.includes("Failed to fetch") || msg.includes("NetworkError");
    if (!isOffline) alert("Sync problem: " + (msg || JSON.stringify(e)));
    window.location.reload();
    return;
  }
  SAVING_IN_PROGRESS = false;
  window.location.reload();
}

// Simple full-screen "Saving…" overlay to prevent double-taps during save
function showSavingOverlay() {
  if (document.getElementById("crm-saving-overlay")) return;
  const el = document.createElement("div");
  el.id = "crm-saving-overlay";
  el.style.cssText = "position:fixed;inset:0;background:rgba(30,58,95,.55);z-index:9999;display:flex;align-items:center;justify-content:center;";
  el.innerHTML = '<div style="background:#fff;border-radius:14px;padding:20px 28px;font-family:Inter,sans-serif;font-weight:700;color:#1E3A5F;font-size:15px;box-shadow:0 4px 20px rgba(0,0,0,.2);">💾 Saving…</div>';
  document.body.appendChild(el);
}
function hideSavingOverlay() {
  const el = document.getElementById("crm-saving-overlay");
  if (el) el.remove();
}

// Remove a record's signature so a deleted item isn't re-synced
function removeSig(id) {
  try {
    const sigs = JSON.parse(localStorage.getItem("wscrm_sigs") || "{}");
    delete sigs[id];
    localStorage.setItem("wscrm_sigs", JSON.stringify(sigs));
  } catch {}
}

// Check if an id was previously uploaded to the cloud (exists in signatures)
function wasUploaded(id) {
  try {
    const sigs = JSON.parse(localStorage.getItem("wscrm_sigs") || "{}");
    return Object.prototype.hasOwnProperty.call(sigs, id);
  } catch { return false; }
}

// Tombstones: remember deleted IDs so they can never be re-added by a merge
// `inferred` = the app guessed it was deleted elsewhere (not deleted by you on this device).
// Those are hidden here but never re-deleted from the cloud by the background retry.
function addTombstone(id, inferred = false) {
  try {
    const t = JSON.parse(localStorage.getItem("wscrm_deleted") || "[]");
    if (!t.includes(id)) { t.push(id); localStorage.setItem("wscrm_deleted", JSON.stringify(t)); }
    if (inferred) {
      const inf = JSON.parse(localStorage.getItem("wscrm_deleted_inferred") || "[]");
      if (!inf.includes(id)) { inf.push(id); localStorage.setItem("wscrm_deleted_inferred", JSON.stringify(inf)); }
    }
  } catch {}
}
function getInferredTombstones() {
  try { return new Set(JSON.parse(localStorage.getItem("wscrm_deleted_inferred") || "[]")); } catch { return new Set(); }
}
// Deleted-list entries from before B190 don't say whether YOU deleted them or the app
// guessed, so the background retry leaves them alone — Settings → Clean Up Deleted Items
// lets you review any that are still in the cloud and remove them yourself.
function getLegacyTombstones() {
  try {
    if (!localStorage.getItem("wscrm_tomb_migrated")) {
      localStorage.setItem("wscrm_deleted_legacy", localStorage.getItem("wscrm_deleted") || "[]");
      localStorage.setItem("wscrm_tomb_migrated", "1");
    }
    return new Set(JSON.parse(localStorage.getItem("wscrm_deleted_legacy") || "[]"));
  } catch { return new Set(); }
}
getLegacyTombstones();   // snapshot the old list once, as soon as this version first loads
function getTombstones() {
  try { return JSON.parse(localStorage.getItem("wscrm_deleted") || "[]"); } catch { return []; }
}

// Anything this device deleted (tombstoned) that is STILL in the cloud gets deleted again,
// quietly, after each sync — e.g. a delete that failed offline, or one the database
// blocked. Children go before parents (invoices → jobs → vehicles → … → customers) so a
// customer is never refused because its jobs still exist. At most 25 per sync, and an id
// that keeps failing is only retried every 10 minutes, so it never floods the connection.
const TOMBSTONE_DELETE_ORDER = [
  ["invoices", "invoices"], ["jobs", "jobs"], ["vehicles", "vehicles"], ["communications", "communications"],
  ["inspections", "inspections"], ["reminders", "reminders"], ["mileage", "mileage"], ["timeOff", "time_off"],
  ["leads", "leads"], ["emailEvents", "email_events"], ["customers", "customers"],
];
let RETRYING_DELETES = false;
const deleteRetryAt = {};
async function retryTombstonedDeletes(cloud) {
  if (RETRYING_DELETES || !cloud || !navigator.onLine) return;
  const inferred = getInferredTombstones(), legacy = getLegacyTombstones();
  const dead = new Set(getTombstones().filter(id => !inferred.has(id) && !legacy.has(id)));   // only things YOU deleted (since B190)
  if (!dead.size) return;
  RETRYING_DELETES = true;
  let tries = 0, done = 0, failed = 0;
  try {
    for (const [key, table] of TOMBSTONE_DELETE_ORDER) {
      for (const rec of cloud[key] || []) {
        if (!dead.has(rec.id) || tries >= 25) continue;
        if (deleteRetryAt[rec.id] && Date.now() < deleteRetryAt[rec.id]) continue;
        tries++;
        try { await deleteRecord(table, rec.id); done++; delete deleteRetryAt[rec.id]; }
        catch (e) { failed++; deleteRetryAt[rec.id] = Date.now() + 10 * 60 * 1000; console.warn(`Retry delete failed: ${table} ${rec.id}`, e?.message || e); }
      }
    }
    if (done || failed) console.info(`Background delete retry: ${done} removed from the cloud, ${failed} still blocked`);
  } finally { RETRYING_DELETES = false; }
}

// Merge a cloud array with a local array for one table.
// - Present in both: newest updatedAt wins (protects an edit made while offline).
// - Local-only AND previously confirmed synced (wasUploaded): it was deleted on another
//   device — drop it here too, and tombstone it so it can't resurrect from a stale cache.
// - Local-only AND never uploaded before: genuinely new/offline-created — keep it.
function mergeRecords(cloudArr, localArr) {
  const deleted = getTombstones();
  const byId = {};
  (cloudArr || []).forEach(x => { if (!deleted.includes(x.id)) byId[x.id] = x; });
  // Safety guard: if the cloud came back empty (or near-empty) while we have a real
  // amount of local data, that's almost certainly a fetch glitch, not a genuine mass
  // deletion — never let that wipe local records. Just keep everything local as-is.
  const suspiciousEmpty = (cloudArr || []).length === 0 && (localArr || []).length >= 3;
  (localArr || []).forEach(x => {
    if (deleted.includes(x.id)) return;
    if (byId[x.id]) {
      const localTime = x.updatedAt || 0;
      const cloudTime = byId[x.id].updatedAt || 0;
      byId[x.id] = localTime >= cloudTime ? x : byId[x.id];
    } else if (wasUploaded(x.id) && !suspiciousEmpty) {
      addTombstone(x.id, true);
      removeSig(x.id);
    } else {
      byId[x.id] = x;
    }
  });
  return Object.values(byId);
}

// Compare against last-synced signatures and push only changed/new records
async function pushChangedOnly(data) {
  let sigs = {};
  try { sigs = JSON.parse(localStorage.getItem("wscrm_sigs") || "{}"); } catch {}

  const tables = [
    { name: "customers", key: "customers" },
    { name: "vehicles",  key: "vehicles"  },
    { name: "jobs",      key: "jobs"      },
    { name: "invoices",  key: "invoices"  },
    { name: "mileage",   key: "mileage"   },
    { name: "inspections", key: "inspections" },
    { name: "communications", key: "communications" },
    { name: "settings", key: "settings" },
    { name: "time_off", key: "timeOff" },
    { name: "leads", key: "leads" },
    { name: "reminders", key: "reminders" },
  ];

  let failed = 0;
  let firstError = "";
  const newSigs = {};
  const failedVehicleIds = new Set();
  const failedCustomerIds = new Set();
  const failedJobIds = new Set();

  for (const t of tables) {
    const current = data[t.key] || [];
    for (const rec of current) {
      // If this record depends on something that already failed to save this run, skip it
      // rather than attempting a save that's guaranteed to fail on a foreign key — that
      // just produces a second, confusing error that hides the real one.
      if (t.name === "vehicles" && failedCustomerIds.has(rec.customerId)) continue;
      if (t.name === "jobs" && (failedCustomerIds.has(rec.customerId) || failedVehicleIds.has(rec.vehicleId))) continue;
      if (t.name === "invoices" && failedJobIds.has(rec.jobId)) continue;

      const photoRefs = arr => (arr || []).map(p => p.url || p.id);
      const clean = { ...rec, photosBefore: photoRefs(rec.photosBefore), photosAfter: photoRefs(rec.photosAfter) };
      const sig = JSON.stringify(clean);
      if (sigs[rec.id] !== sig) {
        try {
          await pushOne(t.name, rec);
          newSigs[rec.id] = sig; // only record signature AFTER a successful upload
        } catch (e) {
          failed++;
          if (!firstError) firstError = `[${t.name}:${rec.id}] ${e?.message || JSON.stringify(e)}`;
          if (t.name === "customers") failedCustomerIds.add(rec.id);
          if (t.name === "vehicles") failedVehicleIds.add(rec.id);
          if (t.name === "jobs") failedJobIds.add(rec.id);
          // Keep the OLD signature (if any) so we retry next time; do NOT mark as uploaded
          if (sigs[rec.id]) newSigs[rec.id] = sigs[rec.id];
          console.warn("Sync skipped for", t.name, rec.id, e?.message);
        }
      } else {
        newSigs[rec.id] = sig; // unchanged and already uploaded
      }
    }
  }
  // Store only the compact signatures (tiny — no photo data)
  try { localStorage.setItem("wscrm_sigs", JSON.stringify(newSigs)); } catch {}

  if (failed > 0) {
    throw new Error(`${failed} record(s) failed to sync. First error: ${firstError}`);
  }
}

// Export all data as a downloadable JSON backup file
function exportBackup() {
  const data = loadData();
  const stamp = new Date().toISOString().split("T")[0];
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `windscreen-crm-backup-${stamp}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Restores from an exported backup file — a full replace, not a merge. Deletes anything
// in the cloud that isn't in the backup, then pushes everything the backup contains, on
// every table. Destructive and deliberately hard to trigger by accident.
async function restoreBackup(file) {
  const sure = window.confirm("Restore from this backup?\n\nThis will REPLACE ALL current data — customers, vehicles, jobs, invoices, everything — with what's saved in this backup file, on every device.\n\nAnything created or changed since this backup was made will be lost. This cannot be undone.");
  if (!sure) return;
  const typed = window.prompt('To confirm, type RESTORE (in capitals) below:');
  if (typed !== "RESTORE") { alert("Restore cancelled — nothing was changed."); return; }

  if (!navigator.onLine) {
    alert("You're offline — Restore needs a working connection throughout. Nothing has been changed. Please get back on wifi or signal and try again.");
    return;
  }

  showSavingOverlay();
  let failCount = 0;
  const failedTables = new Set();
  try {
    const text = await file.text();
    const backup = JSON.parse(text);
    const tables = [
      { app: "customers", db: "customers" },
      { app: "vehicles", db: "vehicles" },
      { app: "jobs", db: "jobs" },
      { app: "invoices", db: "invoices" },
      { app: "mileage", db: "mileage" },
      { app: "inspections", db: "inspections" },
      { app: "communications", db: "communications" },
      { app: "settings", db: "settings" },
      { app: "timeOff", db: "time_off" },
      { app: "leads", db: "leads" },
      { app: "reminders", db: "reminders" },
    ];
    const cloud = await pullFromCloud();
    for (const t of tables) {
      const backupIds = new Set((backup[t.app]||[]).map(r => r.id));
      for (const rec of (cloud[t.app]||[])) {
        if (!backupIds.has(rec.id)) {
          try { await deleteRecord(t.db, rec.id); } catch { failCount++; failedTables.add(t.db); }
        }
      }
      for (const rec of (backup[t.app]||[])) {
        try { await pushOne(t.db, rec); } catch (e) { failCount++; failedTables.add(t.db); console.warn(`Restore: failed on ${t.db}`, rec.id, e); }
      }
    }
    localStorage.setItem(DB_KEY, JSON.stringify(backup));
    localStorage.removeItem("wscrm_deleted");
    localStorage.removeItem("wscrm_deleted_inferred");
    localStorage.removeItem("wscrm_deleted_legacy");
    localStorage.removeItem("wscrm_sigs");
    hideSavingOverlay();
    if (failCount > 0) {
      alert(`Restore mostly finished, but ${failCount} record(s) didn't go through (in: ${[...failedTables].join(", ")}) — likely a connection hiccup partway through.\n\nThis is safe to fix: once you're back on a strong connection, just run Restore Backup again with this exact same file. It always matches the database to whatever's in the file, so running it again will pick up anything that was missed — nothing will be duplicated or made worse.`);
    } else {
      alert("Restore complete — the app will now reload.");
    }
    window.location.reload();
  } catch (e) {
    hideSavingOverlay();
    alert("Restore failed: " + (e?.message || e) + "\n\nNothing has been changed — your current data is untouched.");
  }
}

// Targeted recovery for the photo-loss issue: unlike Restore Backup (a full, destructive
// replace of everything), this ONLY looks at before/after job photos. For each job, if the
// live database currently has no photos on a side (before/after) but the backup file does,
// it patches just that photo array in. It never removes or replaces a photo that's already
// there live, and it never touches status, invoices, customers, or anything else — so it's
// safe to run even if other data has changed since the backup was taken.
async function restorePhotosOnly(file) {
  const sure = window.confirm("Restore missing photos from this backup?\n\nThis only fills in before/after photos on jobs where the live app currently has none but this backup file does. It will NOT change job status, invoices, customers, or anything else, and it will never remove or replace a photo that's already there.\n\nContinue?");
  if (!sure) return;

  if (!navigator.onLine) {
    alert("You're offline — this needs a working connection throughout. Please get back on wifi or signal and try again.");
    return;
  }

  showSavingOverlay();
  try {
    const text = await file.text();
    const backup = JSON.parse(text);
    const cloud = await pullFromCloud();
    const cloudJobsById = new Map(cloud.jobs.map(j => [j.id, j]));

    let patched = 0;
    let checked = 0;
    for (const bj of (backup.jobs || [])) {
      const liveJob = cloudJobsById.get(bj.id);
      if (!liveJob) continue; // job no longer exists live (e.g. since deleted) — nothing to patch
      checked++;
      const liveBefore = liveJob.photosBefore || [];
      const liveAfter = liveJob.photosAfter || [];
      const backupBefore = bj.photosBefore || [];
      const backupAfter = bj.photosAfter || [];
      const needsBefore = liveBefore.length === 0 && backupBefore.length > 0;
      const needsAfter = liveAfter.length === 0 && backupAfter.length > 0;
      if (!needsBefore && !needsAfter) continue;

      const patchedJob = {
        ...liveJob,
        photosBefore: needsBefore ? backupBefore : liveBefore,
        photosAfter: needsAfter ? backupAfter : liveAfter,
        // Bump this explicitly: without it, a device's stale cached copy of this job
        // (same old timestamp) would win the next merge-on-load and silently undo
        // this exact patch, making it look like the tool did nothing.
        updatedAt: Date.now(),
      };
      try {
        await pushOne("jobs", patchedJob);
        patched++;
      } catch (e) {
        console.warn("Photo restore failed for job", bj.id, e?.message || e);
      }
    }
    hideSavingOverlay();
    if (checked === 0) {
      alert("None of the jobs in this backup file matched a job currently in the live database — nothing to restore.");
    } else if (patched === 0) {
      alert(`Checked ${checked} job(s) from the backup that still exist live — none needed patching. Every job that has photos in the backup already has photos live.`);
    } else {
      alert(`Restored photos on ${patched} of ${checked} checked job(s). Nothing else was changed — statuses, invoices, and everything else are untouched. The app will now reload.`);
      window.location.reload();
    }
  } catch (e) {
    hideSavingOverlay();
    alert("Photo restore failed: " + (e?.message || e) + "\n\nNothing has been changed.");
  }
}

// One-time cleanup for the now-fixed job-status bug: before the fix, saving a Trade
// invoice always forced its jobs to "Invoiced", even if the invoice was already marked
// "Paid" — so some jobs are stuck showing the wrong status even though their invoice is
// correct. This scans every invoice, works out what its jobs' status SHOULD be from the
// invoice's own paid state, and corrects any job that's out of sync. It only ever changes
// a job's status field, and only for jobs already in the "Invoiced"/"Paid" pair — nothing
// else is touched.
async function fixJobInvoiceStatusMismatches() {
  const sure = window.confirm("Check every invoice against its job(s) and fix any job whose status doesn't match — for example a job stuck showing \"Invoiced\" when its invoice is actually marked Paid?\n\nThis only changes job status. Nothing else is touched.");
  if (!sure) return;

  if (!navigator.onLine) {
    alert("You're offline — this needs a working connection throughout. Please get back on wifi or signal and try again.");
    return;
  }

  showSavingOverlay();
  try {
    const cloud = await pullFromCloud();
    const jobsById = new Map(cloud.jobs.map(j => [j.id, j]));
    let fixed = 0;
    for (const inv of cloud.invoices) {
      const desiredStatus = inv.paid ? "Paid" : "Invoiced";
      for (const jid of jobIdsForInvoice(inv)) {
        const job = jobsById.get(jid);
        if (!job) continue; // job since deleted — nothing to fix
        if ((job.status === "Invoiced" || job.status === "Paid") && job.status !== desiredStatus) {
          // Bump updatedAt explicitly: without it, a device's stale cached copy of this
          // job (same old timestamp) would win the next merge-on-load and silently undo
          // this exact fix, which is exactly what happened the first time round.
          const patched = { ...job, status: desiredStatus, updatedAt: Date.now() };
          jobsById.set(jid, patched);
          try {
            await pushOne("jobs", patched);
            fixed++;
          } catch (e) {
            console.warn("Status fix failed for job", jid, e?.message || e);
          }
        }
      }
    }
    hideSavingOverlay();
    if (fixed === 0) {
      alert("Checked every invoice — no mismatches found. Every job's status already matches its invoice.");
    } else {
      alert(`Fixed ${fixed} job(s) whose status didn't match their invoice's paid state. The app will now reload.`);
      window.location.reload();
    }
  } catch (e) {
    hideSavingOverlay();
    alert("Status check failed: " + (e?.message || e) + "\n\nNothing has been changed.");
  }
}

// One-time migration from the old single "Call back on" field (one per customer) to
// the new Reminders table (any number, per customer, per contact, or for someone who
// isn't a customer at all). Runs once ever, guarded by a localStorage flag, and clears
// the old fields off the customer once migrated so the two systems never show the same
// reminder twice.
function migrateFollowUpsToReminders(data) {
  try {
    if (localStorage.getItem("wscrm_reminders_migrated")) return data;
  } catch {}
  const toMigrate = (data.customers || []).filter(c => c.followUpDate);
  try { localStorage.setItem("wscrm_reminders_migrated", "1"); } catch {}
  if (toMigrate.length === 0) return data;
  const newReminders = toMigrate.map(c => ({
    id: uid(),
    customerId: c.id,
    contactName: c.company || c.companyContact || "",
    phone: c.phone || "",
    note: c.followUpNote || "",
    dueDate: c.followUpDate,
    done: false,
    createdAt: new Date().toISOString(),
  }));
  const customers = data.customers.map(c => c.followUpDate ? { ...c, followUpDate:"", followUpNote:"" } : c);
  return { ...data, customers, reminders: [...(data.reminders||[]), ...newReminders] };
}

// Delete photos from jobs older than one year (keeps the job records)
function cleanupOldPhotos() {
  const data = loadData();
  const oneYearAgo = new Date();
  oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
  let cleaned = 0;
  const jobs = data.jobs.map(j => {
    if (j.date && new Date(j.date) < oneYearAgo) {
      const had = (j.photosBefore?.length || 0) + (j.photosAfter?.length || 0);
      if (had > 0) { cleaned += had; return { ...j, photosBefore: [], photosAfter: [] }; }
    }
    return j;
  });
  if (cleaned === 0) { alert("No photos older than a year to remove."); return; }
  if (!window.confirm(`Remove ${cleaned} photo(s) from jobs older than a year? Job records are kept.`)) return;
  saveData({ ...data, jobs });
  alert(`Removed ${cleaned} old photo(s).`);
}

// ── Icons ─────────────────────────────────────────────────────────────────────
const Icon = ({ name, size = 18, color = "currentColor" }) => {
  const paths = {
    dashboard: "M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6",
    customers: "M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z",
    jobs:      "M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2",
    invoices:  "M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2z",
    plus:      "M12 4v16m8-8H4",
    back:      "M15 19l-7-7 7-7",
    edit:      "M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z",
    trash:     "M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16",
    check:     "M5 13l4 4L19 7",
    calendar:  "M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z",
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name] || ""} />
    </svg>
  );
};

// ── Shared UI ─────────────────────────────────────────────────────────────────
function StatusBadge({ status }) {
  const m = STATUS_META[status] || STATUS_META["Booked"];
  return (
    <span style={{ display:"inline-flex", alignItems:"center", padding:"2px 10px", borderRadius:99, fontSize:12, fontWeight:600, color:m.color, background:m.bg, border:`1px solid ${m.color}33` }}>
      {status}
    </span>
  );
}

function Field({ label, children, required }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <label style={{ display:"block", fontSize:12, fontWeight:600, color:"#6B7280", marginBottom:4, textTransform:"uppercase", letterSpacing:"0.05em" }}>
        {label}{required && <span style={{ color:"#EF4444" }}> *</span>}
      </label>
      {children}
    </div>
  );
}

const inputStyle = { width:"100%", padding:"9px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:15, background:"#FAFAFA", boxSizing:"border-box", outline:"none", fontFamily:"inherit", color:"#111827" };

function Input({ value, onChange, type="text", placeholder, required }) {
  return (
    <div>
      <input style={inputStyle} type={type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} required={required} />
      {type === "date" && value && <div style={{ fontSize:12, color:"#6B7280", marginTop:3 }}>{fmtDate(value)}</div>}
    </div>
  );
}
function Select({ value, onChange, options, placeholder }) {
  return (
    <select style={{ ...inputStyle, appearance:"none", cursor:"pointer" }} value={value} onChange={e => onChange(e.target.value)}>
      {placeholder && <option value="">{placeholder}</option>}
      {options.map(o => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}
function Btn({ children, onClick, variant="primary", size="md", disabled, style: extra }) {
  const base = { display:"inline-flex", alignItems:"center", gap:6, borderRadius:8, fontWeight:600, cursor:disabled?"not-allowed":"pointer", border:"none", fontFamily:"inherit", transition:"opacity .15s" };
  const v = { primary:{background:"#1E3A5F",color:"#fff"}, amber:{background:"#F59E0B",color:"#fff"}, ghost:{background:"transparent",color:"#1E3A5F",border:"1.5px solid #1E3A5F"}, danger:{background:"#FEE2E2",color:"#DC2626"} };
  const p = size==="sm" ? { padding:"6px 12px", fontSize:13 } : { padding:"10px 18px", fontSize:14 };
  return <button className={size==="sm" ? "crm-btn-sm" : "crm-btn"} style={{ ...base, ...v[variant], ...p, opacity:disabled?.5:1, ...extra }} onClick={onClick} disabled={disabled}>{children}</button>;
}
function Card({ children, onClick, style: extra }) {
  return <div onClick={onClick} style={{ background:"#fff", borderRadius:12, padding:"14px 16px", boxShadow:"0 1px 3px rgba(0,0,0,.07)", marginBottom:10, cursor:onClick?"pointer":"default", border:"1px solid #F3F4F6", ...extra }}>{children}</div>;
}
// Drawn straight onto the page body (a "portal") so it always sits above the
// bottom nav bar — otherwise the nav can cover the Send/Save buttons on iPhone.
function Modal({ title, onClose, children }) {
  return createPortal(
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.45)", zIndex:1000, display:"flex", alignItems:"flex-end", justifyContent:"center" }}>
      <div className="crm-shell" style={{ background:"#fff", borderRadius:"20px 20px 0 0", width:"100%", maxHeight:"85dvh", display:"flex", flexDirection:"column" }}>
        <div style={{ padding:"20px 20px 0", flexShrink:0 }}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:18 }}>
            <h3 style={{ margin:0, fontSize:18, fontWeight:700, color:"#111827" }}>{title}</h3>
            <button onClick={onClose} style={{ background:"#F3F4F6", border:"none", borderRadius:99, width:32, height:32, cursor:"pointer", fontSize:18, color:"#6B7280" }}>×</button>
          </div>
        </div>
        <div style={{ overflowY:"auto", WebkitOverflowScrolling:"touch", padding:"0 20px calc(env(safe-area-inset-bottom, 0px) + 24px)", flex:1 }}>
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}

// ── Set Reminder ──────────────────────────────────────────────────────────────
// One shared modal for creating a call-back reminder, wherever it's opened from:
// a Trade or Private customer, one specific contact at a Trade account, a driver
// who isn't a customer at all (a "customer of a trader"), or a blank one from Home.
// `contactOptions` (optional) pre-populates a picker of likely people to call —
// the name/phone fields stay editable either way, so anyone can be typed in.
function ReminderModal({ data, onClose, customerId: fixedCustomerId, contactOptions: fixedOptions, initialContactName = "", initialPhone = "", initialNote = "", returnView }) {
  // Opened from the Reminders screen (no customer yet) → you can search for one
  const [pickedCustId, setPickedCustId] = useState(null);
  const [custSearch, setCustSearch] = useState("");
  const pickedCust = pickedCustId ? data.customers.find(c => c.id === pickedCustId) : null;
  const customerId = fixedCustomerId || pickedCustId || null;
  // Private customers keep their name/phone on the customer itself; trade customers usually
  // have named contacts. Blank contact entries are ignored, and a contact with no phone of
  // its own falls back to the customer's main number.
  const optionsFor = c => {
    const main = { name: c.companyContact || c.company || "", phone: c.phone || "" };
    if (c.custType === "Private") return [{ name: c.company || c.companyContact || "", phone: c.phone || "" }];
    const cts = (c.contacts || []).filter(ct => (ct.name || "").trim() || (ct.phone || "").trim())
      .map(ct => ({ name: ct.name || main.name, phone: ct.phone || c.phone || "" }));
    return cts.length ? cts : [main];
  };
  const contactOptions = fixedOptions || (pickedCust ? optionsFor(pickedCust) : null);
  const custMatches = custSearch.trim().length < 2 ? [] : data.customers.filter(c => {
    const q = custSearch.toLowerCase();
    return [c.company, c.companyContact, c.phone, c.town, ...(c.contacts || []).map(ct => ct.name)].some(v => (v || "").toLowerCase().includes(q));
  }).slice(0, 8);
  const [pickedIdx, setPickedIdx] = useState(fixedOptions?.length ? "0" : "");
  const [contactName, setContactName] = useState(contactOptions?.length ? (contactOptions[0].name || "") : initialContactName);
  const [phone, setPhone] = useState(contactOptions?.length ? (contactOptions[0].phone || "") : initialPhone);
  const [note, setNote] = useState(initialNote);
  const [dueDate, setDueDate] = useState(() => todayISO());
  const [dueTime, setDueTime] = useState("");
  const [saving, setSaving] = useState(false);

  function pickContact(idx, opts = contactOptions) {
    setPickedIdx(idx);
    if (idx === "") return;
    const c = opts[parseInt(idx)];
    setContactName(c.name || "");
    setPhone(c.phone || "");
  }
  function chooseCustomer(c) {
    setPickedCustId(c.id); setCustSearch("");
    const opts = optionsFor(c);
    pickContact("0", opts);
  }

  async function save() {
    if (!contactName.trim() || !dueDate) return;
    setSaving(true);
    const rec = { id: uid(), customerId: customerId || null, contactName: contactName.trim(), phone: phone.trim(), note: note.trim(), dueDate, dueTime, done: false, createdAt: new Date().toISOString() };
    setCalendarPending(rec.id);   // after the save, a bar offers "Add to iPhone Calendar"
    try {
      await saveAndReload({ ...data, reminders: [...(data.reminders || []), rec] }, returnView);
    } catch (e) {
      setSaving(false);
      alert("Save failed: " + (e?.message || e));
    }
  }

  return (
    <Modal title="Set Reminder" onClose={onClose}>
      {!fixedCustomerId && (
        <Field label="Customer (optional)">
          {pickedCust ? (
            <div style={{ display:"flex", alignItems:"center", gap:8, padding:"10px 12px", border:"1.5px solid #BFDBFE", background:"#EFF6FF", borderRadius:8 }}>
              <span style={{ flex:1, fontWeight:700, fontSize:14, color:"#1E3A5F" }}>{pickedCust.company || pickedCust.companyContact}</span>
              <button onClick={() => { setPickedCustId(null); setPickedIdx(""); }} style={{ background:"#1E3A5F", color:"#fff", border:"none", borderRadius:6, padding:"6px 10px", fontSize:12, fontWeight:700, cursor:"pointer" }}>Change</button>
            </div>
          ) : (
            <>
              <Input value={custSearch} onChange={setCustSearch} placeholder="Search name, contact, phone or town…" />
              {custMatches.length > 0 && (
                <div style={{ border:"1px solid #E5E7EB", borderRadius:8, marginTop:6, maxHeight:220, overflowY:"auto" }}>
                  {custMatches.map(c => (
                    <div key={c.id} onClick={() => chooseCustomer(c)} style={{ padding:"10px 12px", borderBottom:"1px solid #F3F4F6", cursor:"pointer" }}>
                      <div style={{ fontWeight:600, fontSize:14 }}>{c.company || c.companyContact || "Unnamed"}</div>
                      {(c.town || c.phone) && <div style={{ fontSize:12, color:"#9CA3AF" }}>{[c.town, c.phone].filter(Boolean).join(" · ")}</div>}
                    </div>
                  ))}
                </div>
              )}
              {custSearch.trim().length >= 2 && custMatches.length === 0 && <div style={{ fontSize:12, color:"#9CA3AF", marginTop:6 }}>No customer found — just type the name below.</div>}
            </>
          )}
        </Field>
      )}
      {contactOptions?.length > 1 && (
        <Field label="Who to call">
          <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
            {contactOptions.map((c,i) => (
              <button key={i} onClick={() => pickContact(String(i))} style={{ background: pickedIdx===String(i) ? "#1E3A5F" : "#F3F4F6", color: pickedIdx===String(i) ? "#fff" : "#374151", border:"none", borderRadius:8, padding:"8px 12px", fontSize:13, fontWeight:600, cursor:"pointer" }}>{c.name || "Unnamed"}</button>
            ))}
          </div>
        </Field>
      )}
      <Field label="Contact Name" required><Input value={contactName} onChange={setContactName} placeholder="Who are you calling?" required /></Field>
      <Field label="Phone (optional)"><Input value={phone} onChange={setPhone} type="tel" placeholder="e.g. 07946 222246" /></Field>
      <div style={{ display:"flex", gap:10 }}>
        <div style={{ flex:1 }}><Field label="Call back on" required><Input type="date" value={dueDate} onChange={setDueDate} /></Field></div>
        <div style={{ flex:1 }}><Field label="Time (optional)"><Input type="time" value={dueTime} onChange={setDueTime} /></Field></div>
      </div>
      <Field label="About (optional)"><Input value={note} onChange={setNote} placeholder="e.g. quote for new fleet van" /></Field>
      <Btn onClick={save} disabled={saving || !contactName.trim() || !dueDate} style={{ width:"100%", justifyContent:"center" }}>
        {saving ? "Saving…" : "📞 Save Reminder"}
      </Btn>
      <p style={{ fontSize:12, color:"#6B7280", margin:"8px 0 0", textAlign:"center" }}>After saving, tap <b>Add to iPhone Calendar</b> so your phone alerts you{dueTime ? ` at ${dueTime}` : " at 9am"} — even with the app closed.</p>
    </Modal>
  );
}

// ── Reminders ────────────────────────────────────────────────────────────────
// Every open reminder in one place: Overdue, Today and Upcoming, plus recently done.
function RemindersView({ data, setView }) {
  const todayStr = todayISO();
  const [showNew, setShowNew] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const back = { screen:"reminders" };
  const sortKey = r => (r.dueDate || "") + (r.dueTime || "");
  const open = (data.reminders || []).filter(r => !r.done && r.dueDate).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const overdue = open.filter(r => isReminderOverdue(r));
  const today = open.filter(r => !isReminderOverdue(r) && r.dueDate === todayStr);
  const upcoming = open.filter(r => r.dueDate > todayStr);
  const done = (data.reminders || []).filter(r => r.done).sort((a, b) => sortKey(b).localeCompare(sortKey(a))).slice(0, 20);

  async function complete(id) {
    const reminders = (data.reminders || []).map(r => r.id === id ? { ...r, done:true } : r);
    await saveAndReload({ ...data, reminders }, back);
  }
  async function reopen(id) {
    const reminders = (data.reminders || []).map(r => r.id === id ? { ...r, done:false } : r);
    await saveAndReload({ ...data, reminders }, back);
  }
  async function snooze(id, newDate) {
    if (!newDate) return;
    const reminders = (data.reminders || []).map(r => r.id === id ? { ...r, dueDate:newDate } : r);
    setCalendarPending(id);   // new date → offer to put the new date in the Calendar
    await saveAndReload({ ...data, reminders }, back);
  }
  const custName = r => {
    const c = r.customerId ? data.customers.find(x => x.id === r.customerId) : null;
    return c ? (c.company || c.companyContact || "") : "";
  };

  const ReminderRow = ({ r, colour }) => (
    <Card>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", gap:8 }}>
        <div onClick={() => r.customerId && setView({ screen:"customerDetail", id:r.customerId })} style={{ cursor: r.customerId ? "pointer" : "default", flex:1, minWidth:0 }}>
          <div style={{ fontWeight:700, fontSize:15, color:"#1E3A5F" }}>{r.contactName || "Reminder"}</div>
          {custName(r) && custName(r) !== r.contactName && <div style={{ fontSize:12, color:"#6B7280" }}>{custName(r)}</div>}
          {r.note && <div style={{ fontSize:13, color:"#6B7280", marginTop:2 }}>{r.note}</div>}
          <div style={{ fontSize:12, color:colour, fontWeight:700, marginTop:2 }}>{fmtDate(r.dueDate)}{r.dueTime ? ` at ${r.dueTime}` : ""}</div>
        </div>
        <div style={{ display:"flex", gap:6 }}>
          {r.phone && <a href={`tel:${r.phone}`} onClick={e => e.stopPropagation()} style={{ background:"#1E3A5F", color:"#fff", borderRadius:8, padding:"10px 14px", textDecoration:"none", fontSize:14, fontWeight:600, whiteSpace:"nowrap" }}>📞 Call</a>}
          {r.phone && <a href={`sms:${r.phone}`} onClick={e => e.stopPropagation()} style={{ background:"#F3F4F6", color:"#374151", borderRadius:8, padding:"10px 12px", textDecoration:"none", fontSize:14, fontWeight:600 }}>💬</a>}
        </div>
      </div>
      <div style={{ display:"flex", gap:8, marginTop:10, flexWrap:"wrap", alignItems:"center" }}>
        <button onClick={() => complete(r.id)} style={{ background:"#DCFCE7", color:"#15803D", border:"none", borderRadius:8, padding:"8px 14px", fontSize:13, fontWeight:700, cursor:"pointer", fontFamily:"inherit" }}>✓ Done</button>
        <ReminderCalButton r={r} data={data} />
        <div style={{ display:"inline-flex", alignItems:"center", gap:6, background:"#F3F4F6", borderRadius:8, padding:"6px 10px" }}>
          <span style={{ fontSize:13, fontWeight:600, color:"#374151" }}>📅 New date:</span>
          <input type="date" defaultValue={r.dueDate} onChange={e => snooze(r.id, e.target.value)}
            style={{ border:"none", background:"transparent", fontSize:13, fontFamily:"inherit", color:"#1E3A5F", fontWeight:600 }} />
        </div>
      </div>
    </Card>
  );
  const Section = ({ title, colour, list }) => list.length === 0 ? null : (
    <div style={{ marginBottom:18 }}>
      <h3 style={{ fontSize:13, fontWeight:800, color:colour, textTransform:"uppercase", letterSpacing:"0.05em", margin:"0 0 8px" }}>{title} ({list.length})</h3>
      {list.map(r => <ReminderRow key={r.id} r={r} colour={colour} />)}
    </div>
  );

  return (
    <div>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:16 }}>
        <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:0 }}>📞 Reminders</h2>
        <Btn size="sm" onClick={() => setShowNew(true)}><Icon name="plus" size={13} /> New</Btn>
      </div>
      {open.length === 0 && <Card><p style={{ margin:0, color:"#9CA3AF", fontSize:14, textAlign:"center" }}>No reminders — tap New to add one</p></Card>}
      <Section title="⚠️ Overdue" colour="#DC2626" list={overdue} />
      <Section title="Today" colour="#D97706" list={today} />
      <Section title="Upcoming" colour="#1E3A5F" list={upcoming} />
      {done.length > 0 && (
        <div style={{ marginTop:10 }}>
          <button onClick={() => setShowDone(v => !v)} style={{ background:"none", border:"none", padding:0, cursor:"pointer", fontFamily:"inherit", fontSize:14, fontWeight:700, color:"#6B7280" }}>
            {showDone ? "▲" : "▼"} Recently done ({done.length})
          </button>
          {showDone && done.map(r => (
            <Card key={r.id}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", gap:8 }}>
                <div style={{ minWidth:0 }}>
                  <div style={{ fontWeight:600, fontSize:14, color:"#6B7280", textDecoration:"line-through" }}>{r.contactName || "Reminder"}{r.note ? ` — ${r.note}` : ""}</div>
                  <div style={{ fontSize:12, color:"#9CA3AF" }}>{fmtDate(r.dueDate)}{r.dueTime ? ` at ${r.dueTime}` : ""}</div>
                </div>
                <button onClick={() => reopen(r.id)} style={{ background:"#F3F4F6", color:"#374151", border:"none", borderRadius:8, padding:"6px 12px", fontSize:12, fontWeight:600, cursor:"pointer", fontFamily:"inherit", whiteSpace:"nowrap" }}>Undo</button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {showNew && <ReminderModal data={data} onClose={() => setShowNew(false)} returnView={back} />}
    </div>
  );
}

// ── Site inspections in the job lists ────────────────────────────────────────
// An inspection is "due" until you've been and logged vehicles on it. Due ones show in
// Open; any not-archived inspection dated today shows in Today — so you can see them
// when booking other jobs in.
function inspectionIsDue(data, i) {
  return !!i.date && (i.vehicles || []).length === 0 && !inspectionProgress(data, i).archived;
}
function todaysInspections(data, todayStr) {
  return (data.inspections || []).filter(i => i.date === todayStr && !inspectionProgress(data, i).archived);
}
// Mix jobs and inspections into one list, soonest first (date, then time; no time sinks)
function mixJobsAndInspections(jobs, inspections, newestFirst) {
  const items = [
    ...jobs.map(j => ({ kind:"job", id:j.id, date:j.date || "", time:j.jobTime || "", job:j })),
    ...inspections.map(i => ({ kind:"insp", id:i.id, date:i.date || "", time:i.time || "", insp:i })),
  ];
  return items.sort((a, b) => {
    const dc = newestFirst ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date);
    if (dc !== 0) return dc;
    if (!a.time && !b.time) return 0;
    if (!a.time) return 1;
    if (!b.time) return -1;
    return a.time.localeCompare(b.time);
  });
}
function InspectionJobCard({ data, insp, showDate, onOpen }) {
  const cust = insp.customerId ? data.customers.find(c => c.id === insp.customerId) : null;
  const name = cust ? (cust.company || cust.companyContact || "Unnamed") : (insp.siteName || "Site inspection");
  const where = cust ? [cust.address1, cust.town, cust.postcode].filter(Boolean).join(", ") : (insp.address || "");
  const n = (insp.vehicles || []).length;
  const todayStr = todayISO();
  const overdue = insp.date < todayStr && n === 0;
  return (
    <Card onClick={onOpen} style={{ borderLeft:"4px solid #2563EB" }}>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:8 }}>
        <div style={{ flex:1, minWidth:0 }}>
          {!showDate && insp.time && <div style={{ fontSize:13, fontWeight:700, color:"#F59E0B", marginBottom:2 }}>🕐 {insp.time}</div>}
          <div style={{ fontWeight:700, fontSize:15, color:"#111827" }}>{name}</div>
          {showDate && <div style={{ fontSize:13, color:"#6B7280" }}>{fmtDate(insp.date)}{insp.time ? ` · ${insp.time}` : ""}</div>}
          <div style={{ fontSize:13, color:"#6B7280" }}>Site Inspection{n ? ` · ${n} vehicle${n === 1 ? "" : "s"} logged` : ""}</div>
          {where && <div style={{ fontSize:12, color:"#9CA3AF", marginTop:2 }}>📍 {where}</div>}
        </div>
        <span style={{ fontSize:10, fontWeight:700, color:"#fff", background: overdue ? "#DC2626" : "#2563EB", padding:"3px 8px", borderRadius:6, whiteSpace:"nowrap" }}>{overdue ? "🔍 OVERDUE" : "🔍 INSPECTION"}</span>
      </div>
    </Card>
  );
}

// ── Dashboard ─────────────────────────────────────────────────────────────────
function Dashboard({ data, setView, notifStatus, requestNotifications }) {
  const todayStr = todayISO();
  const todayJobs = data.jobs
    .filter(j => j.date === todayStr)
    .sort((a, b) => {
      if (!a.jobTime && !b.jobTime) return 0;
      if (!a.jobTime) return 1;
      if (!b.jobTime) return -1;
      return a.jobTime.localeCompare(b.jobTime);
    });
  // "Open" = work still to carry out (Booked). Money owed is shown separately as Outstanding.
  const openJobs = data.jobs.filter(j => j.status === "Booked");
  const todayInsp = todaysInspections(data, todayStr);
  const openInsp  = (data.inspections || []).filter(i => inspectionIsDue(data, i));
  const todayItems = mixJobsAndInspections(todayJobs, todayInsp);
  const unpaidInvoices = data.invoices.filter(i => !i.paid);
  const unpaidTotal = unpaidInvoices.reduce((s,i) => s + (parseFloat(i.total)||0), 0);
  // Reminders due today or overdue — a reminder can be for a customer, a specific
  // contact at one, or someone who isn't a customer at all (e.g. a Trade driver)
  const dueReminders = (data.reminders || [])
    .filter(r => !r.done && r.dueDate && r.dueDate <= todayStr)
    .sort((a,b) => a.dueDate.localeCompare(b.dueDate));
  // Site inspections booked for today or in the future
  const upcomingInspections = (data.inspections || [])
    .filter(i => i.date && i.date > todayStr && !inspectionProgress(data, i).archived)
    .sort((a,b) => (a.date + (a.time || "99")).localeCompare(b.date + (b.time || "99")));
  // Trade customers with at least one invoice more than 30 days old, still unpaid
  const oneMonthAgo = (() => { const d = new Date(); d.setMonth(d.getMonth()-1); return d.toISOString().split("T")[0]; })();
  const overdueTradeCustomers = data.customers.filter(c => c.custType === "Trade").filter(c => {
    const theirJobIds = new Set(data.jobs.filter(j => j.customerId === c.id).map(j => j.id));
    return data.invoices.some(inv => !inv.paid && theirJobIds.has(inv.jobId) && (data.jobs.find(j=>j.id===inv.jobId)?.date || inv.createdAt || "") < oneMonthAgo);
  });

  const StatCard = ({ label, value, color, sub, onClick }) => (
    <div onClick={onClick} style={{ background:"#fff", borderRadius:12, padding:16, border:"1px solid #F3F4F6", boxShadow:"0 1px 3px rgba(0,0,0,.07)", flex:1, minWidth:100, cursor: onClick ? "pointer" : "default" }}>
      <div style={{ fontSize:26, fontWeight:800, color }}>{value}</div>
      <div style={{ fontSize:12, color:"#6B7280", fontWeight:600, marginTop:2 }}>{label}</div>
      {sub && <div style={{ fontSize:11, color:"#9CA3AF", marginTop:2 }}>{sub}</div>}
    </div>
  );

  const [showNewReminder, setShowNewReminder] = useState(false);

  return (
    <div>

      <div style={{ marginBottom:20 }}>
        <h2 style={{ margin:0, fontSize:22, fontWeight:800, color:"#1E3A5F" }}>Good day 👋</h2>
        <p style={{ margin:"4px 0 0", color:"#6B7280", fontSize:14 }}>{new Date().toLocaleDateString("en-GB",{weekday:"long",day:"numeric",month:"long"})}</p>
      </div>
      <div style={{ display:"flex", gap:10, marginBottom:20, flexWrap:"wrap" }}>
        <StatCard label="Today's Jobs" value={todayJobs.length + todayInsp.length} color="#1E3A5F" onClick={() => setView({ screen:"jobs", filter:"Today" })} />
        <StatCard label="Open Jobs" value={openJobs.length + openInsp.length} color="#D97706" onClick={() => setView({ screen:"jobs", filter:"Open" })} />
        <StatCard label="Outstanding" value={`£${unpaidTotal.toFixed(0)}`} color="#059669" sub={`${unpaidInvoices.length} invoices`} onClick={() => setView({ screen:"invoices", filter:"Unpaid" })} />
      </div>
      {overdueTradeCustomers.length > 0 && (
        <div onClick={() => setView({ screen:"settingsBalances" })} style={{ background:"#DC2626", color:"#fff", borderRadius:10, padding:"12px 14px", marginBottom:20, cursor:"pointer", display:"flex", alignItems:"center", gap:10 }}>
          <span style={{ fontSize:20 }}>⚠️</span>
          <div>
            <div style={{ fontSize:14, fontWeight:700 }}>{overdueTradeCustomers.length} Trade customer{overdueTradeCustomers.length===1?"":"s"} overdue (30+ days)</div>
            <div style={{ fontSize:12, opacity:0.9 }}>{overdueTradeCustomers.map(c => c.company || c.companyContact || "Unnamed").join(", ")} — tap to send statements</div>
          </div>
        </div>
      )}
      {(data.emailEvents || []).length > 0 && (
        <div onClick={() => setView({ screen:"emailIssues" })} style={{ background:"#DC2626", color:"#fff", borderRadius:10, padding:"12px 14px", marginBottom:20, cursor:"pointer", display:"flex", alignItems:"center", gap:10 }}>
          <span style={{ fontSize:20 }}>📧</span>
          <div>
            <div style={{ fontSize:14, fontWeight:700 }}>{data.emailEvents.length} Email Delivery Issue{data.emailEvents.length===1?"":"s"}</div>
            <div style={{ fontSize:12, opacity:0.9 }}>A bounce, spam complaint, or delay was reported — tap to see details</div>
          </div>
        </div>
      )}
      {/* Reminders: one bar — red if any are overdue, amber if due today, blue if only upcoming */}
      {(() => {
        const open = (data.reminders || []).filter(r => !r.done && r.dueDate);
        const overdue = open.filter(r => isReminderOverdue(r));
        const due = open.filter(r => r.dueDate <= todayStr);
        const upcoming = open.filter(r => r.dueDate > todayStr).sort((a, b) => (a.dueDate + (a.dueTime || "")).localeCompare(b.dueDate + (b.dueTime || "")));
        const names = list => list.slice(0, 4).map(r => r.contactName || "Reminder").join(", ") + (list.length > 4 ? ` +${list.length - 4} more` : "");
        let bg, title, sub;
        if (due.length) {
          bg = overdue.length ? "#DC2626" : "#D97706";
          title = `${due.length} reminder${due.length === 1 ? "" : "s"} due${overdue.length ? ` · ${overdue.length} overdue` : " today"}`;
          sub = `${names(due)} — tap to see them`;
        } else if (upcoming.length) {
          bg = "#1E3A5F";
          title = `${upcoming.length} upcoming reminder${upcoming.length === 1 ? "" : "s"}`;
          sub = `Next: ${upcoming[0].contactName || "Reminder"} · ${fmtDate(upcoming[0].dueDate)}${upcoming[0].dueTime ? ` at ${upcoming[0].dueTime}` : ""} — tap to see all`;
        } else {
          bg = "#F3F4F6";
        }
        return bg === "#F3F4F6" ? (
          <div onClick={() => setView({ screen:"reminders" })} style={{ background:bg, color:"#374151", borderRadius:10, padding:"12px 14px", marginBottom:20, cursor:"pointer", display:"flex", alignItems:"center", gap:10 }}>
            <span style={{ fontSize:20 }}>📞</span>
            <div style={{ flex:1 }}>
              <div style={{ fontSize:14, fontWeight:700 }}>No reminders due</div>
              <div style={{ fontSize:12, color:"#6B7280" }}>Tap to see reminders or add a new one</div>
            </div>
          </div>
        ) : (
          <div onClick={() => setView({ screen:"reminders" })} style={{ background:bg, color:"#fff", borderRadius:10, padding:"12px 14px", marginBottom:20, cursor:"pointer", display:"flex", alignItems:"center", gap:10 }}>
            <span style={{ fontSize:20 }}>📞</span>
            <div style={{ flex:1, minWidth:0 }}>
              <div style={{ fontSize:14, fontWeight:700 }}>{title}</div>
              <div style={{ fontSize:12, opacity:0.9 }}>{sub}</div>
            </div>
            <span style={{ fontSize:20, opacity:0.8 }}>›</span>
          </div>
        );
      })()}
      {showNewReminder && <ReminderModal data={data} onClose={() => setShowNewReminder(false)} />}
      {upcomingInspections.length > 0 && (
        <div style={{ marginBottom:20 }}>
          <h3 style={{ fontSize:14, fontWeight:700, color:"#374151", margin:"0 0 10px", textTransform:"uppercase", letterSpacing:"0.05em" }}>🔍 Site Inspections Booked</h3>
          {upcomingInspections.map(insp => {
            const cust = insp.customerId ? data.customers.find(c => c.id === insp.customerId) : null;
            const name = cust ? (cust.company || cust.companyContact) : (insp.siteName || "Unnamed site");
            return (
              <Card key={insp.id} onClick={() => setView({ screen:"inspectionDetail", id:insp.id })}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                  <div>
                    <div style={{ fontWeight:700, fontSize:15, color:"#111827" }}>{name}</div>
                    <div style={{ fontSize:13, color:"#6B7280", marginTop:2 }}>{insp.date === todayStr ? "Today" : fmtDate(insp.date)}{insp.time ? ` · ${insp.time}` : ""} · {(insp.vehicles||[]).length} vehicle{(insp.vehicles||[]).length===1?"":"s"} logged so far</div>
                  </div>
                  <span style={{ fontSize:11, fontWeight:700, color:"#1E3A5F", background:"#EFF6FF", padding:"3px 8px", borderRadius:6 }}>{insp.date === todayStr ? "TODAY" : "BOOKED"}</span>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      <h3 style={{ fontSize:14, fontWeight:700, color:"#374151", margin:"0 0 10px", textTransform:"uppercase", letterSpacing:"0.05em" }}>Today's Jobs</h3>
      {todayItems.length === 0 && <Card><p style={{ margin:0, color:"#9CA3AF", fontSize:14, textAlign:"center" }}>No jobs scheduled today</p></Card>}
      {todayItems.map(it => {
        if (it.kind === "insp") return <InspectionJobCard key={it.id} data={data} insp={it.insp} onOpen={() => setView({ screen:"inspectionDetail", id: it.id })} />;
        const job = it.job;
        const cust = data.customers.find(c => c.id === job.customerId);
        const veh  = data.vehicles.find(v => v.id === job.vehicleId);
        return (
          <Card key={job.id} onClick={() => setView({ screen:"jobDetail", id:job.id })}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start" }}>
              <div>
                {job.jobTime && <div style={{ fontSize:13, fontWeight:700, color:"#F59E0B", marginBottom:2 }}>🕐 {job.jobTime}</div>}
                <div style={{ fontWeight:700, fontSize:15, color:"#111827" }}>{cust?.company || cust?.companyContact || job.driverName || "No Company"}</div>
                {job.driverName && <div style={{ fontSize:13, color:"#374151", fontWeight:600 }}>Driver: {job.driverName}</div>}
                <div style={{ fontSize:13, color:"#6B7280", marginTop:2 }}>{veh ? `${veh.make} ${veh.model} · ${veh.reg}` : "No vehicle"}</div>
                <div style={{ fontSize:13, color:"#6B7280" }}>{job.jobType}</div>
                {job.locAddress1 && <div style={{ fontSize:12, color:"#9CA3AF", marginTop:2 }}>📍 {[job.locAddress1, job.locTown, job.locPostcode].filter(Boolean).join(", ")}</div>}
              </div>
              <StatusBadge status={job.status} />
            </div>
          </Card>
        );
      })}
      <div style={{ marginTop:16 }}>
        <Btn onClick={() => setView({ screen:"newJob" })} variant="amber" style={{ width:"100%", justifyContent:"center" }}>
          <Icon name="plus" size={16} /> New Job
        </Btn>
        <Btn onClick={() => setView({ screen:"newInspection" })} variant="ghost" style={{ width:"100%", justifyContent:"center", marginTop:10 }}>
          🔍 Book Site Inspection
        </Btn>
      </div>

      <div style={{ marginTop:20, display:"flex", gap:10 }}>
        <Btn onClick={() => setView({ screen:"reports" })} style={{ flex:1, justifyContent:"center" }}>📊 Reports</Btn>
        <Btn onClick={() => setView({ screen:"mileage" })} variant="ghost" style={{ flex:1, justifyContent:"center" }}>🚗 Mileage</Btn>
      </div>
      <div style={{ marginTop:10 }}>
        <Btn onClick={() => setView({ screen:"inspections" })} variant="ghost" style={{ width:"100%", justifyContent:"center" }}>🔍 Site Inspections</Btn>
      </div>
      <div style={{ marginTop:10 }}>
        <Btn onClick={() => setView({ screen:"photoShowcase" })} variant="ghost" style={{ width:"100%", justifyContent:"center" }}>📸 Photo Showcase</Btn>
      </div>
      <div style={{ marginTop:10 }}>
        <Btn onClick={() => setView({ screen:"settings" })} variant="ghost" style={{ width:"100%", justifyContent:"center" }}>⚙️ Settings</Btn>
      </div>

      <div style={{ marginTop:24, paddingTop:16, borderTop:"1px solid #E5E7EB" }}>
        <h3 style={{ fontSize:13, fontWeight:700, color:"#6B7280", margin:"0 0 10px", textTransform:"uppercase", letterSpacing:"0.05em" }}>Tools</h3>
        <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
          <Btn variant="ghost" onClick={exportBackup} style={{ width:"100%", justifyContent:"center" }}>💾 Download Backup</Btn>
        </div>
      </div>
    </div>
  );
}

// ── Customers List ────────────────────────────────────────────────────────────
function CustomersList({ data, setView }) {
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [hidePrivate, setHidePrivate] = useState(true);
  const filtered = data.customers.filter(c => {
    if (hidePrivate && c.custType === "Private") return false;
    return (
      c.company?.toLowerCase().includes(search.toLowerCase()) ||
      c.companyContact?.toLowerCase().includes(search.toLowerCase()) ||
      c.phone?.includes(search) ||
      c.postcode?.toLowerCase().includes(search.toLowerCase()) ||
      c.town?.toLowerCase().includes(search.toLowerCase())
    );
  }).sort((a,b) => (a.company || a.companyContact || "").localeCompare(b.company || b.companyContact || "", undefined, { sensitivity:"base" }));
  return (
    <div>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
        <h2 style={{ margin:0, fontSize:20, fontWeight:800, color:"#1E3A5F" }}>Customers</h2>
        <Btn size="sm" onClick={() => setShowForm(true)}><Icon name="plus" size={14} /> Add</Btn>
      </div>
      <input style={{ ...inputStyle, marginBottom:10 }} placeholder="Search name, phone, town, postcode…" value={search} onChange={e => setSearch(e.target.value)} />
      <button onClick={() => setHidePrivate(v => !v)}
        style={{ marginBottom:12, padding:"10px 16px", borderRadius:99, fontSize:14, fontWeight:600, cursor:"pointer", border:"none", background: hidePrivate ? "#1E3A5F" : "#F3F4F6", color: hidePrivate ? "#fff" : "#6B7280", fontFamily:"inherit" }}>
        {hidePrivate ? "✓ Hiding private (showing trade only)" : "Hide private customers"}
      </button>
      {filtered.length === 0 && <p style={{ color:"#9CA3AF", textAlign:"center", fontSize:14 }}>No customers found</p>}
      {filtered.map(c => (
        <Card key={c.id} onClick={() => setView({ screen:"customerDetail", id:c.id })}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:8 }}>
            <div style={{ fontWeight:700, fontSize:15, color:"#111827" }}>{c.company || c.companyContact || "No name"}</div>
            {c.onStop && <span style={{ background:"#DC2626", color:"#fff", fontSize:10, fontWeight:700, padding:"3px 8px", borderRadius:6, whiteSpace:"nowrap", letterSpacing:"0.03em" }}>ON STOP</span>}
            {c.custType === "Private" && !c.onStop && <span style={{ background:"#E5E7EB", color:"#6B7280", fontSize:10, fontWeight:700, padding:"3px 8px", borderRadius:6, whiteSpace:"nowrap" }}>PRIVATE</span>}
          </div>
          {c.companyContact && <div style={{ fontSize:13, color:"#1E3A5F", fontWeight:600 }}>{c.companyContact}</div>}
          <div style={{ fontSize:13, color:"#6B7280", marginTop:2 }}>{c.phone}{c.town ? ` · ${c.town}` : ""}{c.postcode ? ` · ${c.postcode}` : ""}</div>
          {c.email && <div style={{ fontSize:12, color:"#9CA3AF" }}>{c.email}</div>}
          {c.termsSentAt && c.termsSentVersion === TERMS_VERSION && <div style={{ fontSize:11, color:"#059669", fontWeight:600, marginTop:3 }}>✅ Terms sent</div>}
          {c.termsSentAt && c.termsSentVersion !== TERMS_VERSION && <div style={{ fontSize:11, color:"#B45309", fontWeight:600, marginTop:3 }}>⚠️ Terms outdated</div>}
        </Card>
      ))}
      {showForm && <CustomerForm data={data} onClose={() => setShowForm(false)} setView={setView} />}
    </div>
  );
}

// Editable grid: rows = repair types, columns = 1st/2nd/3rd-or-later repair on the same
// vehicle. `value` is a partial override table; `placeholderTable` shows what would be
// used if a cell is left blank (the default, or — inside Settings itself — a hardcoded hint).
function PricingGrid({ value, onChange, placeholderTable }) {
  const setCell = (type, tier, v) => onChange({ ...value, [type]: { ...(value[type]||{}), [tier]: v } });
  return (
    <div>
      <div style={{ display:"flex", fontSize:11, fontWeight:700, color:"#9CA3AF", textTransform:"uppercase", padding:"0 0 6px" }}>
        <div style={{ flex:1.3 }}></div>
        <div style={{ flex:1, textAlign:"center" }}>1st</div>
        <div style={{ flex:1, textAlign:"center" }}>2nd</div>
        <div style={{ flex:1, textAlign:"center" }}>3rd+</div>
      </div>
      {DAMAGE_TYPES.map(type => (
        <div key={type} style={{ display:"flex", alignItems:"center", gap:4, marginBottom:6 }}>
          <div style={{ flex:1.3, fontSize:13, fontWeight:600, color:"#374151" }}>{type}</div>
          {["1","2","3"].map(tier => (
            <div key={tier} style={{ flex:1, padding:"0 2px" }}>
              <input type="number" value={value[type]?.[tier] ?? ""} onChange={e => setCell(type, tier, e.target.value)}
                placeholder={placeholderTable?.[type]?.[tier] || "—"}
                style={{ width:"100%", padding:"7px 4px", borderRadius:6, border:"1.5px solid #E5E7EB", fontSize:13, textAlign:"center", boxSizing:"border-box", fontFamily:"inherit" }} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ── Customer Form ─────────────────────────────────────────────────────────────
function CustomerForm({ data, onClose, setView, editCustomer }) {
  const [company,        setCompany]        = useState(editCustomer?.company        || "");
  const [companyContact, setCompanyContact] = useState(editCustomer?.companyContact || "");
  const [phone,          setPhone]          = useState(editCustomer?.phone          || "");
  const [email,    setEmail]    = useState(editCustomer?.email    || "");
  const [address1, setAddress1] = useState(editCustomer?.address1 || "");
  const [address2, setAddress2] = useState(editCustomer?.address2 || "");
  const [town,     setTown]     = useState(editCustomer?.town     || "");
  const [county,   setCounty]   = useState(editCustomer?.county   || "");
  const [postcode, setPostcode] = useState(editCustomer?.postcode || "");
  const [notes,    setNotes]    = useState(editCustomer?.notes    || "");
  const [onStop,   setOnStop]   = useState(editCustomer?.onStop   || false);
  const [custType, setCustType] = useState(editCustomer?.custType || "Trade");
  const [pricing,  setPricing]  = useState(editCustomer?.pricing  || {});
  // Unified contacts list. One contact is flagged main:true. For existing customers
  // without a contacts list yet, seed it from their old single company-contact fields.
  const [contacts, setContacts] = useState(() => {
    if (editCustomer?.contacts?.length) return editCustomer.contacts;
    if (editCustomer) return [{ id: uid(), name: editCustomer.companyContact || "", role: "Main Contact", phone: editCustomer.phone || "", email: editCustomer.email || "", main: true }];
    return [{ id: uid(), name:"", role:"Main Contact", phone:"", email:"", main:true }];
  });
  const addContact    = () => setContacts(cs => [...cs, { id: uid(), name:"", role:"Director", phone:"", email:"", main: cs.length===0 }]);
  const updateContact = (id, field, value) => setContacts(cs => cs.map(c => c.id === id ? { ...c, [field]: value } : c));
  const removeContact = (id) => setContacts(cs => {
    const filtered = cs.filter(c => c.id !== id);
    // If we removed the main contact, make the first remaining one main
    if (!filtered.some(c => c.main) && filtered.length) filtered[0].main = true;
    return filtered;
  });
  const setMainContact = (id) => setContacts(cs => cs.map(c => ({ ...c, main: c.id === id })));

  // Inline vehicle (private customers, new only) — optional
  const [vehMake, setVehMake] = useState("");
  const [vehModel, setVehModel] = useState("");
  const [vehReg, setVehReg] = useState("");

  async function save() {
    if (!company) return;
    const customers = [...data.customers];
    // Keep the legacy single fields in sync with whoever is the main contact,
    // so customer cards, dropdowns and call buttons keep working.
    const main = contacts.find(c => c.main) || contacts[0] || {};
    const rec = { company, companyContact: main.name || companyContact, phone: main.phone || phone, email: main.email || email, address1, address2, town, county, postcode, notes, onStop, custType, pricing, contacts };
    let newData = { ...data };
    let savedCustomerId;
    if (editCustomer) {
      const idx = customers.findIndex(c => c.id === editCustomer.id);
      customers[idx] = { ...editCustomer, ...rec };
      savedCustomerId = editCustomer.id;
    } else {
      savedCustomerId = uid();
      customers.push({ id:savedCustomerId, ...rec, createdAt:todayISO() });
    }
    newData.customers = customers;
    // If an inline vehicle was entered (new private customer), add it too
    if (!editCustomer && (vehMake || vehModel || vehReg)) {
      const vehicles = [...(data.vehicles || []), { id: uid(), customerId: savedCustomerId, make: vehMake, model: vehModel, reg: vehReg, createdAt: todayISO() }];
      newData.vehicles = vehicles;
    }
    await saveAndReload(newData, { screen:"customerDetail", id:savedCustomerId });
  }

  return (
    <Modal title={editCustomer ? "Edit Customer" : "New Customer"} onClose={onClose}>
      <div style={{ marginTop:8 }} />
      <Field label="Customer Type"><Select value={custType} onChange={setCustType} options={["Trade","Private"]} /></Field>
      <Field label={custType === "Private" ? "Customer Name" : "Company Name"} required>
        <Input value={company} onChange={setCompany} placeholder={custType === "Private" ? "John Smith" : "Acme Ltd"} />
      </Field>
      {custType === "Private" && (
        <>
          <Field label="Phone"><Input value={phone} onChange={setPhone} placeholder="07700 900000" type="tel" /></Field>
          <Field label="Email"><Input value={email} onChange={setEmail} placeholder="jane@email.com" type="email" /></Field>
          {!editCustomer && (
            <div style={{ background:"#F8FAFC", border:"1px solid #E5E7EB", borderRadius:10, padding:12, marginBottom:14 }}>
              <div style={{ fontSize:12, fontWeight:700, color:"#1E3A5F", marginBottom:8, textTransform:"uppercase", letterSpacing:"0.05em" }}>Vehicle (optional)</div>
              <PlateSnap onFound={v => { if (v.reg) setVehReg(v.reg); if (v.make) setVehMake(v.make); if (v.model) setVehModel(v.model); }} />
              <div style={{ marginBottom:6 }}><Input value={vehMake} onChange={setVehMake} placeholder="Make (e.g. Ford)" /></div>
              <div style={{ marginBottom:6 }}><Input value={vehModel} onChange={setVehModel} placeholder="Model (e.g. Focus)" /></div>
              <Input value={vehReg} onChange={setVehReg} placeholder="Reg (e.g. AB12 CDE)" />
              <div style={{ height:12 }} />
              <RegLookup reg={vehReg} onFound={v => { setVehMake(v.make || vehMake); setVehModel(v.model || vehModel); }} />
            </div>
          )}
        </>
      )}
      {custType === "Trade" && (
        <div style={{ background:"#F8FAFC", border:"1px solid #E5E7EB", borderRadius:10, padding:12, marginBottom:14 }}>
          <div style={{ fontSize:12, fontWeight:700, color:"#1E3A5F", marginBottom:2, textTransform:"uppercase", letterSpacing:"0.05em" }}>Repair Prices (£)</div>
          <div style={{ fontSize:12, color:"#9CA3AF", marginBottom:10 }}>Leave a cell blank to use the default price for that type/tier.</div>
          <PricingGrid value={pricing} onChange={setPricing} placeholderTable={getDefaultPricing(data)} />
        </div>
      )}
      {custType === "Trade" && (
        <div style={{ background:"#F8FAFC", border:"1px solid #E5E7EB", borderRadius:10, padding:12, marginBottom:14 }}>
          <div style={{ fontSize:12, fontWeight:700, color:"#1E3A5F", marginBottom:8, textTransform:"uppercase", letterSpacing:"0.05em" }}>Contacts</div>
          {contacts.map((ct, idx) => (
            <div key={ct.id} style={{ background:"#fff", border: ct.main ? "1.5px solid #F59E0B" : "1px solid #F3F4F6", borderRadius:8, padding:10, marginBottom:8 }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
                <button onClick={() => setMainContact(ct.id)} style={{ background: ct.main ? "#FEF3C7" : "#F3F4F6", color: ct.main ? "#92400E" : "#6B7280", border:"none", borderRadius:6, padding:"3px 10px", fontSize:11, fontWeight:700, cursor:"pointer" }}>
                  {ct.main ? "★ Main contact" : "☆ Set as main"}
                </button>
                {contacts.length > 1 && <button onClick={() => removeContact(ct.id)} style={{ background:"#FEE2E2", color:"#DC2626", border:"none", borderRadius:6, padding:"3px 8px", fontSize:12, fontWeight:600, cursor:"pointer" }}>Remove</button>}
              </div>
              <div style={{ marginBottom:6 }}><Input value={ct.name} onChange={v => updateContact(ct.id, "name", v)} placeholder="Contact name" /></div>
              <div style={{ marginBottom:6 }}><Select value={ct.role} onChange={v => updateContact(ct.id, "role", v)} options={["Main Contact","Director","Owner","Manager","Salesman","Mechanic","Accounts","Other"]} /></div>
              <div style={{ marginBottom:6 }}><Input value={ct.phone} onChange={v => updateContact(ct.id, "phone", v)} placeholder="Phone" type="tel" /></div>
              <div style={{ marginBottom:8 }}><Input value={ct.email} onChange={v => updateContact(ct.id, "email", v)} placeholder="Email" type="email" /></div>
              <div style={{ fontSize:11, fontWeight:700, color:"#9CA3AF", marginBottom:4, textTransform:"uppercase", letterSpacing:"0.05em" }}>Receives</div>
              <div style={{ display:"flex", flexWrap:"wrap", gap:10 }}>
                {[["receivesInvoices","Invoices"],["receivesStatements","Statements"],["receivesJobReports","Job Reports"],["receivesOffers","Offers"]].map(([field,label]) => (
                  <label key={field} style={{ display:"flex", alignItems:"center", gap:5, fontSize:12, color:"#374151", cursor:"pointer" }}>
                    <input type="checkbox" checked={!!ct[field]} onChange={e => updateContact(ct.id, field, e.target.checked)} style={{ width:14, height:14 }} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          ))}
          <Btn size="sm" variant="ghost" onClick={addContact} style={{ width:"100%", justifyContent:"center" }}>+ Add contact</Btn>
        </div>
      )}
      <Field label="Address Line 1"><Input value={address1} onChange={setAddress1} placeholder="12 High Street" /></Field>
      <Field label="Address Line 2"><Input value={address2} onChange={setAddress2} placeholder="Clifton" /></Field>
      <Field label="Town / City"><Input value={town} onChange={setTown} placeholder="Bristol" /></Field>
      <Field label="County"><Input value={county} onChange={setCounty} placeholder="Avon" /></Field>
      <Field label="Postcode"><Input value={postcode} onChange={setPostcode} placeholder="BS1 1AA" /></Field>
      <Field label="Notes"><Input value={notes} onChange={setNotes} placeholder="Any notes…" /></Field>
      <div style={{ marginBottom:14 }}>
        <label style={{ display:"flex", alignItems:"center", gap:10, cursor:"pointer", padding:"12px 14px", borderRadius:8, border:`1.5px solid ${onStop ? "#FCA5A5" : "#E5E7EB"}`, background: onStop ? "#FEF2F2" : "#fff" }}>
          <input type="checkbox" checked={onStop} onChange={e => setOnStop(e.target.checked)} style={{ width:18, height:18 }} />
          <span style={{ fontSize:14, fontWeight:600, color: onStop ? "#DC2626" : "#374151" }}>🛑 Put account on stop (non-payment)</span>
        </label>
      </div>
      <Btn onClick={save} style={{ width:"100%", justifyContent:"center" }} disabled={!company}>Save Customer</Btn>
    </Modal>
  );
}

// ── Repair Terms message (Text / WhatsApp) ────────────────────────────────────
// ── Terms & Conditions ──────────────────────────────────────────────────────
// Bump this whenever the wording below changes, so the app can tell who's been
// sent an out-of-date version and flag them for a resend.
const TERMS_VERSION = "2026-07-24";
const TERMS_INTRO = "Please read these Terms and Conditions carefully. By booking a repair service with Windscreen Repairs Bristol (\"the Company\", \"we\", \"us\") verbally, over the phone, via text, or in writing, you (\"the Customer\", \"you\") agree to be bound by these terms.";
const TERMS_SECTIONS = [
  { title: "1. General & Bookings", items: [
    { h: "Contract Formation", t: "A binding contract is formed when a booking is confirmed either verbally (during a phone call or in person) or in writing (via text message, email, or website booking)." },
    { h: "Mobile Service Area", t: "We reserve the right to cancel or reschedule bookings if your vehicle is located outside our designated operating radius." },
    { h: "Safe Working Environment", t: "You must provide a safe, off-road working space (such as a private driveway, workshop, or secure commercial yard) with adequate clearance around the vehicle. You must provide access to a covered area (garage, carport, or similar) if rain is forecast, and a shaded area if the vehicle will be in direct sunlight, as both rain and direct sunlight can compromise the repair resin. Where suitable cover or shade isn't available, or heavy rain, extreme temperatures, or unsafe location conditions make a quality repair impossible, we reserve the right to cancel or reschedule the appointment." },
  ]},
  { title: "2. Windscreen Repair & The \"Spreading Crack\" Disclaimer", items: [
    { h: "Inherent Repair Risks", t: "You acknowledge that a stone chip repair involves applying localized mechanical pressure and heat to damaged, weakened glass. There is an inherent, unavoidable risk that the chip may spread into a larger, unrepairable crack during the standard repair process." },
    { h: "Limitation of Liability", t: "If the glass cracks or worsens during a professional repair attempt, the Company is not liable for the cost of a replacement windscreen, fleet downtime, or any alternative transport." },
    { h: "Failed Repair Fee Policy", t: "If a chip cracks further or fails during our technician's repair attempt, we will abort the process immediately and waive our repair fee for that specific glass unit." },
  ]},
  { title: "3. Visual and Aesthetic Outcomes", items: [
    { h: "Structural Integrity Only", t: "The primary, legal purpose of a resin repair is to restore the structural strength of the windscreen and prevent further cracking." },
    { h: "Aesthetic Appearance", t: "A repair will significantly improve the clarity of the glass, but it will not make the original chip invisible. A minor blemish, scar, or refraction spot will usually remain visible within the glass structure." },
    { h: "Repair Failure After Completion", t: "If a completed repair breaks down or begins to spread within 12 months of the repair date, our liability is strictly limited to a refund or credit of the original repair fee paid to us. This does not apply to damage caused by a new impact, or to further deterioration reported after the 12-month period." },
  ]},
  { title: "4. MOT Compliance, ADAS & Vision Zones", items: [
    { h: "The 10mm MOT Rule vs. 20mm Repair Standard", t: "Under UK British Standards (BS AU 242b), technicians are permitted to structurally repair chips up to 20mm in diameter within the driver's line of vision (Zone A). However, the DVSA MOT inspection rules state that any visible damage over 10mm in Zone A constitutes an MOT failure." },
    { h: "Customer Risk Acceptance", t: "If you request that we repair a chip in Zone A that measures between 11mm and 20mm, you accept that while the repair will restore structural integrity, the vehicle may still fail its MOT due to the size and location of the blemish. The Company accepts zero liability for MOT failures, re-test fees, or subsequent replacement costs under these circumstances." },
    { h: "Absolute Refusals", t: "If a chip in Zone A exceeds 20mm, or if it is located directly in front of a vital Advanced Driver Assistance Systems (ADAS) camera lens, we will refuse the repair entirely for safety and road-legality reasons." },
  ]},
  { title: "5. Payment Terms (Retail vs. Trade)", items: [
    { h: "No Insurance Billing", t: "The Company operates on a direct billing basis only. We do not deal directly with motor insurance providers, nor do we process third-party insurance claims on your behalf." },
    { h: "Retail Customers (Private Individuals)", t: "Payment is due in full immediately upon completion of the repair work. We accept payment via cash, debit/credit card, or instant bank transfer. The vehicle will not be handed back until valid payment has been confirmed." },
    { h: "Trade Customers (Commercial Accounts/Fleets)", t: "Payment is strictly due within 30 days from the date of the invoice. Invoices will be issued upon completion of the booked work or on an agreed monthly schedule. We reserve the right to charge interest and statutory compensation on late payments in accordance with the Late Payment of Commercial Debts (Interest) Act 1998 if invoices are not cleared within the 30-day term." },
  ]},
  { title: "6. Data Protection", items: [
    { h: "What We Collect", t: "To provide our repair service we collect and hold your name, address, phone number, email address, and vehicle details (registration, make, model), along with photos of the damage and a record of the work carried out." },
    { h: "Why We Hold It", t: "This information is used to carry out the booked repair, keep accurate job and payment records, and to contact you about bookings, follow-ups, or outstanding invoices. We do not use your details for marketing without your consent." },
    { h: "How It's Stored", t: "Your details are stored securely and are not sold or shared with third parties, except where required by law (for example, HMRC for tax purposes)." },
    { h: "Your Rights", t: "You can ask us at any time what information we hold about you, ask us to correct it, or ask us to delete it, subject to our own legal obligation to retain certain records (such as invoices) for tax purposes. To do so, contact us using the details above." },
  ]},
  { title: "7. Governing Law", items: [
    { h: "", t: "These Terms and Conditions are governed by and construed in accordance with the laws of England & Wales, and any disputes will be subject to the exclusive jurisdiction of these courts." },
  ]},
];

// Emails the real Terms & Conditions PDF (built server-side) to one customer. Throws on
// failure, so callers can decide how to handle/report it.
async function sendTermsToCustomer(customer, message) {
  const res = await fetch("/api/send-terms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      to: customer.email,
      customerId: customer.id,
      customerName: customer.company || customer.companyContact || "",
      sections: TERMS_SECTIONS,
      intro: TERMS_INTRO,
      message,
    }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Send failed");
}

// Opens the real Terms & Conditions PDF for viewing, without sending anything.
async function previewTermsPdf() {
  const res = await fetch("/api/send-terms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ previewOnly: true, sections: TERMS_SECTIONS, intro: TERMS_INTRO }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Preview failed");
  const byteChars = atob(json.pdfBase64);
  const bytes = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, "_blank");
  if (!win) alert("Please allow pop-ups for this site, then try again.");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// A customer's unpaid invoices, each enriched with its job/vehicle for display, oldest first
// Finds who a document should actually go to: the first contact tagged for that type
// (e.g. "receivesInvoices"), falling back to the customer's own email if nobody's tagged
// — so customers without contact-level routing set up keep working exactly as before.
function getRecipientEmail(customer, field) {
  const tagged = (customer.contacts || []).find(ct => ct[field] && ct.email);
  return tagged ? tagged.email : (customer.email || "");
}

// An invoice can be made out to a different company from the customer the work was for
// (invoice.billTo = { company, email, address }). These work out who it's addressed to.
function invoiceBillName(customer, invoice) {
  return invoice?.billTo?.company || customer?.company || customer?.companyContact || "";
}
function invoiceBillEmail(customer, invoice) {
  return invoice?.billTo ? (invoice.billTo.email || "") : (customer ? getRecipientEmail(customer, "receivesInvoices") : "");
}
// Companies used this way before, so they can be picked again without retyping.
// Most recently used first, one entry per company name.
function previousBillTos(data) {
  const seen = new Set();
  return (data.invoices || []).filter(i => i.billTo?.company)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map(i => i.billTo)
    .filter(b => { const k = b.company.trim().toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

function BillToModal({ data, customer, invoice, onSave, onClose }) {
  const [company, setCompany] = useState(invoice.billTo?.company || "");
  const [email, setEmail] = useState(invoice.billTo?.email || "");
  const [address, setAddress] = useState(invoice.billTo?.address || "");
  const previous = previousBillTos(data);
  const customerName = customer?.company || customer?.companyContact || "the customer";
  function save() {
    const b = { company: company.trim(), email: email.trim(), address: address.trim() };
    if (!b.company) { alert("Enter the company name."); return; }
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(b.email)) { alert("Enter one valid email address for the invoice to go to."); return; }
    onSave(b);
  }
  return (
    <Modal title="Invoice a Different Company" onClose={onClose}>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 14px" }}>This invoice will be made out to, and emailed to, the company below instead of <b>{customerName}</b>. The job stays under {customerName}.</p>
      {previous.length > 0 && (
        <Field label="Used before — tap to fill in">
          <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
            {previous.slice(0, 8).map(b => (
              <button key={b.company} onClick={() => { setCompany(b.company); setEmail(b.email || ""); setAddress(b.address || ""); }}
                style={{ background:"#EFF6FF", color:"#1D4ED8", border:"1px solid #BFDBFE", borderRadius:8, padding:"8px 12px", fontSize:13, fontWeight:600, cursor:"pointer", fontFamily:"inherit" }}>{b.company}</button>
            ))}
          </div>
        </Field>
      )}
      <Field label="Company name" required><Input value={company} onChange={setCompany} placeholder="e.g. ABC Fleet Ltd" /></Field>
      <Field label="Email" required><Input type="email" value={email} onChange={setEmail} placeholder="accounts@company.co.uk" /></Field>
      <Field label="Address">
        <textarea value={address} onChange={e => setAddress(e.target.value)} rows={5} placeholder={"Street\nTown\nCounty\nPostcode"}
          style={{ ...inputStyle, resize:"vertical" }} />
      </Field>
      <Btn onClick={save} style={{ width:"100%", justifyContent:"center" }}>Save</Btn>
      {invoice.billTo && (
        <Btn variant="ghost" onClick={() => onSave(null)} style={{ width:"100%", justifyContent:"center", marginTop:8 }}>Go back to invoicing {customerName}</Btn>
      )}
    </Modal>
  );
}

function getUnpaidInvoices(data, customerId) {
  const jobIds = new Set(data.jobs.filter(j => j.customerId === customerId).map(j => j.id));
  return data.invoices
    .filter(inv => !inv.paid && jobIds.has(inv.jobId))
    .map(inv => {
      const job = data.jobs.find(j => j.id === inv.jobId);
      const vehicle = job?.vehicleId ? data.vehicles.find(v => v.id === job.vehicleId) : null;
      return { ...inv, job, vehicle };
    })
    .sort((a,b) => (a.job?.date||a.createdAt||"").localeCompare(b.job?.date||b.createdAt||""));
}

// Builds the row data for a customer's statement — one row per vehicle for a combined
// invoice, matching how the on-screen Outstanding/Overdue lists already work.
function buildStatementRows(data, customer) {
  const unpaid = getUnpaidInvoices(data, customer.id);
  const totalOwed = unpaid.reduce((s,inv) => s + (parseFloat(inv.total)||0), 0);
  const oneMonthAgo = (() => { const d = new Date(); d.setMonth(d.getMonth()-1); return d.toISOString().split("T")[0]; })();

  const rows = unpaid.flatMap((inv) => {
    const dateStr = inv.job?.date || inv.createdAt;
    const overdue = !!(dateStr && dateStr < oneMonthAgo);

    if (inv.lineItems?.length > 1) {
      return inv.lineItems.map((li, idx) => {
        const j2 = data.jobs.find(x => x.id === li.jobId);
        const v2 = j2?.vehicleId ? data.vehicles.find(v => v.id === j2.vehicleId) : null;
        const desc = [v2?.reg, idx === 0 && inv.sageInvoiceNo ? `Inv ${inv.sageInvoiceNo}` : ""].filter(Boolean).join(" · ");
        return { date: fmtDate(dateStr), description: desc || "—", amount: li.price, overdue: idx === 0 && overdue };
      });
    }
    const desc = [inv.job?.jobType, inv.vehicle ? inv.vehicle.reg : "", inv.sageInvoiceNo ? `Inv ${inv.sageInvoiceNo}` : ""].filter(Boolean).join(" · ");
    return [{ date: fmtDate(dateStr), description: desc || "—", amount: inv.total, overdue }];
  });

  return { rows, totalOwed };
}

async function emailStatementToCustomer(data, customer, message) {
  const { rows, totalOwed } = buildStatementRows(data, customer);
  const res = await fetch("/api/send-statement", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hideAddress: !showMyAddress(), to: getRecipientEmail(customer, "receivesStatements"), customerId: customer.id, customerName: customer.company || customer.companyContact || "", rows, totalOwed, message }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Send failed");
}

async function previewStatementPdf(data, customer) {
  const { rows, totalOwed } = buildStatementRows(data, customer);
  const res = await fetch("/api/send-statement", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hideAddress: !showMyAddress(), previewOnly: true, customerName: customer.company || customer.companyContact || "", rows, totalOwed }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Preview failed");
  const byteChars = atob(json.pdfBase64);
  const bytes = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, "_blank");
  if (!win) alert("Please allow pop-ups for this site, then try again.");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// Builds a full Account Statement for a date period — unlike buildStatementRows (which
// only ever shows the CURRENT outstanding balance), this shows every charge (invoice) and
// every payment received within the chosen period, in date order, with a running balance —
// like a bank statement. Charges before the period roll up into an opening balance; any
// invoice paid before the period reduces that opening balance too.
function buildAccountStatementRows(data, customer, fromDate, toDate) {
  const jobIds = new Set(data.jobs.filter(j => j.customerId === customer.id).map(j => j.id));
  const invoices = data.invoices.filter(inv => jobIds.has(inv.jobId));
  const chargeDateOf = (inv) => { const job = data.jobs.find(j => j.id === inv.jobId); return job?.date || inv.createdAt || ""; };

  const chargeLines = (inv, dateStr) => {
    if (inv.lineItems?.length > 1) {
      return inv.lineItems.map((li, idx) => {
        const j2 = data.jobs.find(x => x.id === li.jobId);
        const v2 = j2?.vehicleId ? data.vehicles.find(v => v.id === j2.vehicleId) : null;
        const desc = [v2?.reg, idx === 0 && inv.sageInvoiceNo ? `Inv ${inv.sageInvoiceNo}` : ""].filter(Boolean).join(" · ");
        return { date: dateStr, description: desc || "Invoice", amount: parseFloat(li.price) || 0 };
      });
    }
    const job = data.jobs.find(j => j.id === inv.jobId);
    const vehicle = job?.vehicleId ? data.vehicles.find(v => v.id === job.vehicleId) : null;
    const desc = [job?.jobType, vehicle?.reg, inv.sageInvoiceNo ? `Inv ${inv.sageInvoiceNo}` : ""].filter(Boolean).join(" · ");
    return [{ date: dateStr, description: desc || "Invoice", amount: parseFloat(inv.total) || 0 }];
  };

  let opening = 0;
  const txns = [];
  for (const inv of invoices) {
    const invTotal = parseFloat(inv.total) || 0;
    // Every invoice must have both its charge and (if paid) its payment on the statement,
    // or the balance goes wrong — e.g. a paid invoice with no date used to take its payment
    // off without ever adding the charge, making money owed show as £0.
    const d10 = v => String(v || "").slice(0, 10);
    let cd = d10(chargeDateOf(inv)) || d10(inv.paidDate) || "0000-00-00";
    let pd = inv.paid ? (d10(inv.paidDate) || cd) : "";
    if (pd && pd < cd) pd = cd;   // a payment can't come before the invoice it pays
    if (cd < fromDate) {
      opening += invTotal;
    } else if (cd <= toDate) {
      chargeLines(inv, cd).forEach(l => txns.push({ date: l.date, type: "charge", description: l.description, amount: l.amount }));
    }
    if (pd) {
      if (pd < fromDate) {
        opening -= invTotal;
      } else if (pd <= toDate) {
        txns.push({ date: pd, type: "payment", description: `Payment received${inv.sageInvoiceNo ? ` — Inv ${inv.sageInvoiceNo}` : ""}`, amount: -invTotal });
      }
    }
  }
  // Charges before payments on the same day reads more naturally on a statement.
  txns.sort((a, b) => a.date.localeCompare(b.date) || (a.type === b.type ? 0 : a.type === "charge" ? -1 : 1));

  let running = opening;
  const rows = txns.map(t => { running += t.amount; return { ...t, balance: running }; });
  return { opening, rows, closing: running };
}

async function previewAccountStatementPdf(data, customer, fromDate, toDate) {
  const { opening, rows, closing } = buildAccountStatementRows(data, customer, fromDate, toDate);
  const res = await fetch("/api/send-statement", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hideAddress: !showMyAddress(), previewOnly: true, mode: "account", customerName: customer.company || customer.companyContact || "", periodFrom: fmtDate(fromDate), periodTo: fmtDate(toDate), opening, rows, closing }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Preview failed");
  const byteChars = atob(json.pdfBase64);
  const bytes = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, "_blank");
  if (!win) alert("Please allow pop-ups for this site, then try again.");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function emailAccountStatementToCustomer(data, customer, fromDate, toDate, message) {
  const { opening, rows, closing } = buildAccountStatementRows(data, customer, fromDate, toDate);
  const res = await fetch("/api/send-statement", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hideAddress: !showMyAddress(),
      to: getRecipientEmail(customer, "receivesStatements"), customerId: customer.id,
      customerName: customer.company || customer.companyContact || "",
      mode: "account", periodFrom: fmtDate(fromDate), periodTo: fmtDate(toDate),
      opening, rows, closing, message,
    }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Send failed");
}

// Pure, synchronous — opens a printable/emailable statement of everything a customer owes
// Shared "review before sending" modal — shows the recipient and subject, and lets the
// body text be edited before the send actually happens. Used for every individual send
// (Invoice, Terms, Statement); bulk sends stay instant by design, since a per-recipient
// review step doesn't scale to a chase-everyone-quickly workflow.
function ComposeEmailModal({ to, subject, defaultBody, sending, onSend, onClose, includeJobCard, setIncludeJobCard, jobCardLabel }) {
  const [body, setBody] = useState(defaultBody);
  const showJobCardToggle = typeof setIncludeJobCard === "function";
  return (
    <Modal title="Review Email" onClose={onClose}>
      <Field label="To"><div style={{ fontSize:14, color:"#111827", padding:"8px 0" }}>{to}</div></Field>
      <Field label="Subject"><div style={{ fontSize:14, color:"#111827", padding:"8px 0" }}>{subject}</div></Field>
      {showJobCardToggle && (
        <div style={{ background:"#F9FAFB", border:"1px solid #F3F4F6", borderRadius:10, padding:"12px 14px", marginBottom:14 }}>
          <div style={{ fontSize:12, fontWeight:700, color:"#6B7280", marginBottom:8, textTransform:"uppercase", letterSpacing:"0.04em" }}>Attachments</div>
          <label style={{ display:"flex", alignItems:"center", gap:10, fontSize:14, color:"#374151", cursor:"default" }}>
            <input type="checkbox" checked disabled style={{ width:18, height:18, flexShrink:0 }} />
            Invoice PDF
          </label>
          <label style={{ display:"flex", alignItems:"center", gap:10, fontSize:14, color:"#374151", cursor:"pointer", marginTop:10 }}>
            <input type="checkbox" checked={!!includeJobCard} onChange={e => setIncludeJobCard(e.target.checked)} style={{ width:18, height:18, flexShrink:0 }} />
            {jobCardLabel || "Job Card"}
          </label>
        </div>
      )}
      <Field label="Message">
        <textarea value={body} onChange={e => setBody(e.target.value)} rows={6}
          style={{ width:"100%", padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontFamily:"inherit", fontSize:14, resize:"vertical", boxSizing:"border-box" }} />
      </Field>
      <Btn onClick={() => onSend(body)} disabled={sending} style={{ width:"100%", justifyContent:"center" }}>
        {sending ? "Sending…" : "✉️ Send"}
      </Btn>
    </Modal>
  );
}

function RepairTermsModal({ customer, data, onClose }) {
  const [price, setPrice] = useState(String(tradeFlatPricingFor(customer)?.prices["Chip"] ?? (priceForRepair(getRepairPricing(data, customer), "Chip", 1) || "")));

  const message =
`The cost of the repair is £${price}. Please bear in mind it's not a cosmetic repair, the main purpose is to restore strength and integrity to the screen. There is also a slight chance during the repair that the screen can crack due to various conditions, we can NOT be held liable if a crack developed during or after the repair.

Please reply if you are happy for me to carry out the repair knowing the points above.

Full Terms and Conditions: https://www.windscreenrepairsbristol.co.uk/terms`;

  // Normalise UK number for WhatsApp (needs international format, no leading 0)
  const waNumber = (customer.phone || "").replace(/[^0-9]/g, "").replace(/^0/, "44");
  const smsLink = `sms:${customer.phone}${/iphone|ipad|mac/i.test(navigator.userAgent) ? "&" : "?"}body=${encodeURIComponent(message)}`;
  const waLink  = `https://wa.me/${waNumber}?text=${encodeURIComponent(message)}`;

  function logSend(type) {
    const entry = { id: uid(), customerId: customer.id, contactId: "", contactName: "", type, direction: "out", note: message, timestamp: Date.now(), createdAt: todayISO() };
    silentSave(current => ({
      customers: current.customers.map(c => c.id === customer.id ? { ...c, termsSentAt: Date.now(), termsSentVersion: TERMS_VERSION } : c),
      communications: [...(current.communications || []), entry],
    }));
  }

  return (
    <Modal title="Send Repair Terms" onClose={onClose}>
      <Field label="Repair Price (£)"><Input type="number" value={price} onChange={setPrice} placeholder="40.00" /></Field>
      <div style={{ background:"#F9FAFB", borderRadius:8, padding:"12px 14px", marginBottom:16, fontSize:13, color:"#374151", whiteSpace:"pre-wrap", lineHeight:1.5, maxHeight:200, overflowY:"auto" }}>
        {message}
      </div>
      <div style={{ display:"flex", gap:8 }}>
        <a href={waLink} target="_blank" rel="noreferrer" style={{ textDecoration:"none", flex:1 }} onClick={() => logSend("WhatsApp")}>
          <Btn style={{ width:"100%", justifyContent:"center", background:"#25D366" }}>💬 WhatsApp</Btn>
        </a>
        <a href={smsLink} style={{ textDecoration:"none", flex:1 }} onClick={() => logSend("Text")}>
          <Btn variant="primary" style={{ width:"100%", justifyContent:"center" }}>✉️ Text</Btn>
        </a>
      </div>
      <p style={{ fontSize:11, color:"#9CA3AF", marginTop:10, textAlign:"center" }}>Opens your messaging app with the text ready to send</p>
    </Modal>
  );
}

// ── Customer Detail ───────────────────────────────────────────────────────────
// ── Communications Log ──────────────────────────────────────────────────────
const COMM_ICONS = { Call: "📞", Text: "💬", WhatsApp: "💬", Email: "✉️", Note: "📝" };

function CommLogModal({ customer, contact, onSave, onClose, editEntry }) {
  const [type, setType]           = useState(editEntry?.type || "Call");
  const [direction, setDirection] = useState(editEntry?.direction || "out");
  const [note, setNote]           = useState(editEntry?.note || "");
  const [photos, setPhotos]       = useState(editEntry?.photos || []);

  const phone = contact?.phone || customer.phone;
  const email = contact?.email || customer.email;
  const waNumber = (phone || "").replace(/[^0-9]/g, "").replace(/^0/, "44");
  const telLink  = phone ? `tel:${phone}` : "";
  const smsLink  = phone ? `sms:${phone}${/iphone|ipad|mac/i.test(navigator.userAgent) ? "&" : "?"}body=${encodeURIComponent(note)}` : "";
  const waLink   = phone ? `https://wa.me/${waNumber}?text=${encodeURIComponent(note)}` : "";
  const mailLink = email ? `mailto:${email}${note ? `?body=${encodeURIComponent(note)}` : ""}` : "";

  function save() {
    onSave({
      id: editEntry?.id || uid(),
      customerId: customer.id,
      contactId: contact?.id || editEntry?.contactId || "",
      contactName: contact?.name || editEntry?.contactName || "",
      type, direction, note, photos,
      timestamp: editEntry?.timestamp || Date.now(),
      createdAt: editEntry?.createdAt || todayISO(),
    });
    onClose();
  }

  return (
    <Modal title={editEntry ? "Edit Log Entry" : (contact ? `Log / Message — ${contact.name || "Contact"}` : "Log Communication")} onClose={onClose}>
      {!phone && !email && <p style={{ fontSize:13, color:"#DC2626", margin:"0 0 12px" }}>No phone or email on file for {contact ? "this contact" : "this customer"} — you can still add a note.</p>}
      <Field label="Type"><Select value={type} onChange={setType} options={["Call","Text","WhatsApp","Email","Note"]} /></Field>
      <Field label="Direction">
        <div style={{ display:"flex", gap:8 }}>
          <button onClick={() => setDirection("out")} style={{ flex:1, padding:"9px", borderRadius:8, border: direction==="out" ? "2px solid #1E3A5F" : "1.5px solid #E5E7EB", background: direction==="out" ? "#EFF6FF" : "#fff", fontWeight:700, fontSize:13, cursor:"pointer", color:"#1E3A5F" }}>Outgoing</button>
          <button onClick={() => setDirection("in")} style={{ flex:1, padding:"9px", borderRadius:8, border: direction==="in" ? "2px solid #1E3A5F" : "1.5px solid #E5E7EB", background: direction==="in" ? "#EFF6FF" : "#fff", fontWeight:700, fontSize:13, cursor:"pointer", color:"#1E3A5F" }}>Incoming</button>
        </div>
      </Field>
      <Field label={type === "Call" || type === "Note" ? "Note" : "Message"}>
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={4}
          placeholder={type === "Call" ? "What was discussed…" : type === "Note" ? "Note…" : "Message content…"}
          style={{ width:"100%", padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontFamily:"inherit", fontSize:14, resize:"vertical", boxSizing:"border-box" }} />
      </Field>

      <PhotoUploader label={direction === "in" ? "Screenshot of message received" : "Attachment"} photos={photos} onChange={setPhotos} jobId={`comm-${customer.id}`} />

      {type === "Call" && telLink && (
        <a href={telLink} style={{ textDecoration:"none" }}><Btn variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:12 }}>📞 Call Now</Btn></a>
      )}
      {type === "Text" && phone && (
        <div style={{ display:"flex", gap:8, marginBottom:12 }}>
          <a href={waLink} target="_blank" rel="noreferrer" style={{ textDecoration:"none", flex:1 }}><Btn style={{ width:"100%", justifyContent:"center", background:"#25D366" }}>💬 WhatsApp</Btn></a>
          <a href={smsLink} style={{ textDecoration:"none", flex:1 }}><Btn variant="ghost" style={{ width:"100%", justifyContent:"center" }}>Text (SMS)</Btn></a>
        </div>
      )}
      {type === "WhatsApp" && waLink && (
        <a href={waLink} target="_blank" rel="noreferrer" style={{ textDecoration:"none" }}><Btn style={{ width:"100%", justifyContent:"center", background:"#25D366", marginBottom:12 }}>💬 Open WhatsApp</Btn></a>
      )}
      {type === "Email" && mailLink && (
        <a href={mailLink} style={{ textDecoration:"none" }}><Btn variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:12 }}>✉️ Open Email</Btn></a>
      )}
      <p style={{ fontSize:11, color:"#9CA3AF", margin:"0 0 12px", textAlign:"center" }}>{(type==="Call"||type==="Note") ? "" : "Opens your messaging/mail app with this ready to send. "}Tap Save to add it to the log.</p>

      <Btn onClick={save} style={{ width:"100%", justifyContent:"center" }}>💾 Save to Log</Btn>
    </Modal>
  );
}

function CustomerDetail({ data, id, setView }) {
  const customer = data.customers.find(c => c.id === id);
  const vehicles = data.vehicles.filter(v => v.customerId === id).sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0) || (b.id > a.id ? 1 : -1));
  const jobs     = data.jobs.filter(j => j.customerId === id).sort((a,b) => b.date.localeCompare(a.date));
  const customerReminders = (data.reminders || []).filter(r => !r.done && r.customerId === id).sort((a,b) => a.dueDate.localeCompare(b.dueDate));
  const [showEdit, setShowEdit]       = useState(false);
  const [showVehicle, setShowVehicle] = useState(false);
  const [showTerms, setShowTerms]     = useState(false);
  const [showDaySheet, setShowDaySheet] = useState(false);
  const [showRecordPayment, setShowRecordPayment] = useState(false);
  const [showInvoiceCopies, setShowInvoiceCopies] = useState(false);
  const [showComposeStatement, setShowComposeStatement] = useState(false);
  const [showAccountStatement, setShowAccountStatement] = useState(false);
  const [showComposeTerms, setShowComposeTerms] = useState(false);
  const [showCommLog, setShowCommLog] = useState(false);
  const [editingComm, setEditingComm] = useState(null);
  const [logContact, setLogContact]   = useState(null);
  const [showMoreActions, setShowMoreActions] = useState(false);
  const [showReminder, setShowReminder] = useState(false);
  const [pushingSage, setPushingSage] = useState(false);
  const [showAllInvoices, setShowAllInvoices] = useState(false);
  const [tab, setTab] = useState("jobs");
  const [vehFilter, setVehFilter] = useState("todo");
  // Sends this customer to Sage as a new contact (manual button, never automatic).
  // The server does the real work — it refreshes the Sage login if needed, creates the
  // contact, and saves the returned Sage ID onto this customer in the database.
  async function pushToSage(force = false) {
    if (!force && !window.confirm(`Create "${customer.company || customer.companyContact}" as a new customer in Sage?`)) return;
    setPushingSage(true);
    try {
      const session = await getSession();
      const res = await fetch("/api/sage?action=push-customer", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token || ""}` },
        body: JSON.stringify({ customerId: customer.id, force }),
      });
      const json = await readSageReply(res);
      if (res.status === 409 && json.possibleDuplicates) {
        setPushingSage(false);
        const names = json.possibleDuplicates.join("\n• ");
        if (window.confirm(`Sage already has a customer with a matching name:\n\n• ${names}\n\nThis customer may already be in Sage — creating it again would make a duplicate.\n\nTap OK only if you're sure this is a DIFFERENT customer and you want a new one created anyway.`)) {
          return pushToSage(true);
        }
        return;
      }
      if (!res.ok) throw new Error(json.error || `Server error (${res.status})`);
      const customers = data.customers.map(c => c.id === customer.id ? { ...c, sageId: json.sageId } : c);
      alert(`✅ Created in Sage as "${json.sageName}".`);
      await saveAndReload({ ...data, customers }, { screen:"customerDetail", id: customer.id });
    } catch (e) {
      setPushingSage(false);
      alert("Couldn't push to Sage: " + (e?.message || e));
    }
  }
  const comms = data.communications ? data.communications.filter(c => c.customerId === id).sort((a,b) => (b.timestamp||0)-(a.timestamp||0)) : [];
  if (!customer) return <p>Not found</p>;

  const addrParts = [customer.address1, customer.address2, customer.town, customer.county, customer.postcode].filter(Boolean);

  async function deleteCustomer() {
    if (!window.confirm("Delete this customer? This will also delete their vehicles, jobs and invoices.")) return;
    const theirVehicles = data.vehicles.filter(v => v.customerId === id).map(v => v.id);
    const theirJobs = data.jobs.filter(j => j.customerId === id).map(j => j.id);
    const theirInvoices = data.invoices.filter(inv => theirJobs.includes(inv.jobId)).map(inv => inv.id);
    const theirComms = (data.communications||[]).filter(c => c.customerId === id).map(c => c.id);
    const theirInspections = (data.inspections||[]).filter(i => i.customerId === id).map(i => i.id);
    // Children first, customer last — the database won't delete a customer that still has jobs
    const allIds = [...theirInvoices.map(iid => ({table:"invoices",id:iid})), ...theirJobs.map(jid => ({table:"jobs",id:jid})), ...theirVehicles.map(vid => ({table:"vehicles",id:vid})), ...theirComms.map(cid => ({table:"communications",id:cid})), ...theirInspections.map(iid => ({table:"inspections",id:iid})), { table:"customers", id }];
    let notDeleted = 0;
    for (const { table, id: recId } of allIds) {
      try { await deleteRecord(table, recId); } catch (e) { notDeleted++; console.warn("Delete didn't go through yet:", table, recId, e?.message || e); }
      addTombstone(recId);   // tombstoned either way — anything left in the cloud is retried on each sync
      removeSig(recId);
    }
    if (notDeleted) alert(`Removed from the app. ${notDeleted} record${notDeleted === 1 ? "" : "s"} couldn't be deleted from the cloud just now — the app will keep retrying in the background.`);
    // Remove locally and save WITHOUT re-pushing everything
    const d = loadData();
    const updated = {
      ...d,
      customers: d.customers.filter(c => c.id !== id),
      vehicles: d.vehicles.filter(v => v.customerId !== id),
      jobs: d.jobs.filter(j => j.customerId !== id),
      invoices: d.invoices.filter(inv => !theirJobs.includes(inv.jobId)),
      communications: (d.communications||[]).filter(c => c.customerId !== id),
      inspections: (d.inspections||[]).filter(i => i.customerId !== id),
    };
    localStorage.setItem(DB_KEY, JSON.stringify(updated));
    window.location.reload();
  }

  async function saveComm(entry) {
    const existing = data.communications || [];
    const communications = existing.some(c => c.id === entry.id)
      ? existing.map(c => c.id === entry.id ? entry : c)
      : [...existing, entry];
    try {
      await saveAndReload({ ...data, communications }, { screen:"customerDetail", id });
    } catch (e) {
      alert("Save failed: " + (e?.message || e));
    }
  }
  // Silent background logging for quick send buttons (Call/Email/Terms) — never shows
  // the "Saving…" overlay or reloads the page, so it can't appear stuck if the tab gets
  // backgrounded (e.g. after opening a report in a new tab, or switching to Mail/Phone).
  function quickLog(type, note, extra = {}, markTermsSent = false) {
    const entry = { id: uid(), customerId: customer.id, contactId: "", contactName: "", type, direction: "out", note, timestamp: Date.now(), createdAt: todayISO(), ...extra };
    silentSave(current => ({
      communications: [...(current.communications || []), entry],
      customers: markTermsSent ? current.customers.map(c => c.id === customer.id ? { ...c, termsSentAt: Date.now(), termsSentVersion: TERMS_VERSION } : c) : current.customers,
    }));
  }
  async function deleteComm(commId) {
    if (!window.confirm("Delete this log entry?")) return;
    try { await deleteRecord("communications", commId); } catch (e) { alert("Delete failed: " + (e?.message||e)); return; }
    addTombstone(commId);
    removeSig(commId);
    const d = loadData();
    localStorage.setItem(DB_KEY, JSON.stringify({ ...d, communications: (d.communications||[]).filter(c => c.id !== commId) }));
    try { localStorage.setItem(RETURN_VIEW_KEY, JSON.stringify({ screen:"customerDetail", id })); } catch {}
    window.location.reload();
  }

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"customers" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      {customer.onStop && (
        <div style={{ background:"#DC2626", color:"#fff", borderRadius:10, padding:"12px 16px", marginBottom:14, fontWeight:700, fontSize:15, display:"flex", alignItems:"center", gap:8 }}>
          🛑 ACCOUNT ON STOP — do not carry out work until paid
        </div>
      )}
      {customerReminders.map(r => {
        const overdue = isReminderOverdue(r);
        return (
        <div key={r.id} style={{ background: overdue ? "#FEF2F2" : "#FFF7ED", border: overdue ? "1px solid #FECACA" : "1px solid #FED7AA", borderRadius:10, padding:"12px 16px", marginBottom:14, fontSize:14, display:"flex", justifyContent:"space-between", alignItems:"center", gap:10 }}>
          <div>
            <span style={{ fontWeight:700, color: overdue ? "#DC2626" : "#92400E" }}>{overdue ? "⚠️ " : ""}📞 Call {r.contactName} {fmtDate(r.dueDate)}{r.dueTime ? ` at ${r.dueTime}` : ""}</span>
            {r.note && <span style={{ color: overdue ? "#B91C1C" : "#B45309" }}> — {r.note}</span>}
          </div>
          <div style={{ display:"flex", gap:6, flexWrap:"wrap", justifyContent:"flex-end" }}>
          <ReminderCalButton r={r} data={data} />
          <button onClick={async () => {
            const reminders = (data.reminders || []).map(x => x.id === r.id ? { ...x, done:true } : x);
            await saveAndReload({ ...data, reminders });
          }} style={{ background:"#DCFCE7", color:"#15803D", border:"none", borderRadius:6, padding:"6px 12px", fontSize:13, fontWeight:600, cursor:"pointer", whiteSpace:"nowrap" }}>✓ Done</button>
          </div>
        </div>
        );
      })}
      <Card>
        <div style={{ fontWeight:800, fontSize:20, color:"#1E3A5F" }}>{customer.company || "No company name"}</div>
        {customer.companyContact && <div style={{ fontSize:14, color:"#374151", marginTop:4 }}>Contact: {customer.companyContact}</div>}
        <div style={{ fontSize:14, color:"#6B7280", marginTop:4 }}>{customer.phone}</div>
        {customer.email && <div style={{ fontSize:14, color:"#6B7280" }}>{customer.email}</div>}
        {addrParts.length > 0 && (
          <div style={{ fontSize:13, color:"#6B7280", marginTop:6, lineHeight:1.6 }}>
            {addrParts.map((p,i) => <span key={i}>{p}{i < addrParts.length-1 ? ", " : ""}</span>)}
          </div>
        )}
        {customer.notes && <div style={{ fontSize:13, color:"#9CA3AF", marginTop:6 }}>{customer.notes}</div>}
        {customer.sageId && <div style={{ fontSize:12, color:"#059669", fontWeight:700, marginTop:6 }}>🔗 Linked to Sage</div>}
        <button onClick={async () => {
          const customers = data.customers.map(c => c.id === customer.id ? { ...c, termsSentAt: c.termsSentAt ? "" : Date.now(), termsSentVersion: c.termsSentAt ? "" : TERMS_VERSION } : c);
          try { await saveAndReload({ ...data, customers }, { screen:"customerDetail", id:customer.id }); } catch (e) { alert("Save failed: " + (e?.message||e)); }
        }} style={{ display:"flex", alignItems:"center", gap:8, marginTop:10, padding:"8px 12px", borderRadius:8, border: customer.termsSentAt ? (customer.termsSentVersion===TERMS_VERSION ? "1.5px solid #A7F3D0" : "1.5px solid #FDE68A") : "1.5px solid #E5E7EB", background: customer.termsSentAt ? (customer.termsSentVersion===TERMS_VERSION ? "#ECFDF5" : "#FFFBEB") : "#F9FAFB", cursor:"pointer", width:"100%", textAlign:"left" }}>
          <span style={{ fontSize:16 }}>{customer.termsSentAt ? (customer.termsSentVersion===TERMS_VERSION ? "✅" : "⚠️") : "⬜"}</span>
          <span style={{ fontSize:13, fontWeight:600, color: customer.termsSentAt ? (customer.termsSentVersion===TERMS_VERSION ? "#059669" : "#B45309") : "#6B7280" }}>
            {customer.termsSentAt
              ? (customer.termsSentVersion===TERMS_VERSION
                  ? `Terms sent ${new Date(customer.termsSentAt).toLocaleDateString("en-GB")} (current version) — tap to unmark`
                  : `Terms sent ${new Date(customer.termsSentAt).toLocaleDateString("en-GB")} — an older version, terms have since been updated`)
              : "Terms & Conditions not yet marked as sent — tap once sent"}
          </span>
        </button>
        {/* Primary actions — the ones used on nearly every visit stay right here;
            everything else is one tap away under "More actions" below, so the
            card doesn't turn into a wall of buttons. */}
        <div style={{ display:"flex", gap:8, marginTop:12, flexWrap:"wrap" }}>
          {customer.phone && (
            <a href={`tel:${customer.phone}`} style={{ textDecoration:"none", flex:1, minWidth:120 }} onClick={() => quickLog("Call", "")}>
              <Btn size="sm" variant="primary" style={{ width:"100%", justifyContent:"center" }}>📞 Call</Btn>
            </a>
          )}
          <Btn size="sm" variant="ghost" style={{ flex:1, minWidth:120, justifyContent:"center" }} onClick={() => { setEditingComm(null); setLogContact(null); setShowCommLog(true); }}>💬 Log / Message</Btn>
        </div>
        {customer.custType === "Trade" && getUnpaidInvoices(data, customer.id).length > 0 && (
          <div style={{ marginTop:8 }}>
            <Btn size="sm" style={{ width:"100%", justifyContent:"center" }} onClick={() => setShowRecordPayment(true)}>💷 Record Payment</Btn>
          </div>
        )}

        <button onClick={() => setShowMoreActions(v => !v)} style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:6, width:"100%", marginTop:10, padding:"10px 8px", borderRadius:8, border:"1.5px dashed #D1D5DB", background:"#F9FAFB", color:"#6B7280", fontSize:13, fontWeight:700, fontFamily:"inherit", cursor:"pointer" }}>
          {showMoreActions ? "▲ Hide more actions" : "▼ More actions"}
        </button>

        {showMoreActions && (
          <div style={{ display:"flex", gap:8, marginTop:10, flexWrap:"wrap" }}>
            {customer.phone && customer.custType === "Private" && <Btn size="sm" variant="ghost" onClick={() => setShowTerms(true)}>💬 Send Terms</Btn>}
            {customer.email && customer.custType === "Trade" && (
              <Btn size="sm" variant="ghost" onClick={() => setShowComposeTerms(true)}>📜 Email T&Cs</Btn>
            )}
            {data.jobs.some(j => j.customerId === customer.id) && <Btn size="sm" variant="ghost" onClick={() => setShowDaySheet(true)}>📋 Day Sheet</Btn>}
            {customer.custType === "Trade" && getUnpaidInvoices(data, customer.id).length > 0 && (
              <>
                <Btn size="sm" variant="ghost" onClick={async () => { try { await previewStatementPdf(data, customer); } catch (e) { alert("Couldn't build the preview: " + (e?.message || e)); } }}>👁️ Preview Statement</Btn>
                {getRecipientEmail(customer, "receivesStatements") && (
                  <Btn size="sm" variant="ghost" onClick={() => setShowComposeStatement(true)}>✉️ Statement</Btn>
                )}
              </>
            )}
            {customer.custType === "Trade" && <Btn size="sm" variant="ghost" onClick={() => setShowAccountStatement(true)}>📅 Account Statement</Btn>}
            {data.invoices.some(i => i.sageInvoiceNo && data.jobs.some(j => j.id === i.jobId && j.customerId === customer.id)) && <Btn size="sm" variant="ghost" onClick={() => setShowInvoiceCopies(true)}>📎 Invoice Copies</Btn>}
            {customer.custType === "Trade" && <Btn size="sm" variant="ghost" onClick={() => setView({ screen:"newInspection", prefillCustomerId:id })}>🔍 New Inspection</Btn>}
            {!customer.sageId && <Btn size="sm" variant="ghost" onClick={() => pushToSage(false)} disabled={pushingSage}>{pushingSage ? "Sending to Sage…" : "🔗 Push to Sage"}</Btn>}
            <Btn size="sm" variant="ghost" onClick={() => setShowReminder(true)}>📞 Set Reminder</Btn>
            <Btn size="sm" variant="ghost" onClick={() => setShowEdit(true)}><Icon name="edit" size={13} /> Edit</Btn>
            <Btn size="sm" variant="danger" onClick={deleteCustomer}><Icon name="trash" size={13} /> Delete</Btn>
          </div>
        )}
      </Card>
      {showTerms && <RepairTermsModal customer={customer} data={data} onClose={() => setShowTerms(false)} />}
      {showDaySheet && <DaySheetModal customer={customer} data={data} onClose={() => setShowDaySheet(false)} />}
      {showRecordPayment && <RecordPaymentModal customer={customer} data={data} onClose={() => setShowRecordPayment(false)} />}
      {showAccountStatement && <AccountStatementModal customer={customer} data={data} onClose={() => setShowAccountStatement(false)} />}
      {showInvoiceCopies && <InvoiceCopiesModal customer={customer} data={data} onClose={() => setShowInvoiceCopies(false)} />}
      {showReminder && (
        <ReminderModal
          data={data}
          customerId={customer.id}
          contactOptions={customer.contacts?.length ? customer.contacts.map(ct => ({ name: ct.name, phone: ct.phone })) : [{ name: customer.company || customer.companyContact || "", phone: customer.phone || "" }]}
          onClose={() => setShowReminder(false)}
        />
      )}
      {showComposeStatement && (
        <ComposeEmailModal
          to={getRecipientEmail(customer, "receivesStatements")}
          subject={`Statement of Account — ${customer.company || customer.companyContact || "Windscreen Repairs Bristol"}`}
          defaultBody={`Please find our statement attached, showing a total outstanding balance of £${buildStatementRows(data, customer).totalOwed.toFixed(2)}.\n\nWindscreen Repairs (Bristol)\n07946 222246`}
          onSend={async (message) => {
            try { await emailStatementToCustomer(data, customer, message); setShowComposeStatement(false); alert("Statement sent."); }
            catch (e) { alert("Couldn't send the statement: " + (e?.message || e)); }
          }}
          onClose={() => setShowComposeStatement(false)}
        />
      )}
      {showComposeTerms && (
        <ComposeEmailModal
          to={customer.email}
          subject="Terms and Conditions — Windscreen Repairs Bristol"
          defaultBody={`Please find our current Terms and Conditions attached.\n\nWindscreen Repairs (Bristol)\n07946 222246`}
          onSend={async (message) => {
            try {
              await sendTermsToCustomer(customer, message);
              quickLog("Email", "Terms & Conditions emailed", {}, true);
              setShowComposeTerms(false);
            } catch (e) { alert("Couldn't send the terms: " + (e?.message || e)); }
          }}
          onClose={() => setShowComposeTerms(false)}
        />
      )}
      {showCommLog && <CommLogModal customer={customer} contact={logContact} editEntry={editingComm} onSave={saveComm} onClose={() => setShowCommLog(false)} />}


      {customer.custType === "Trade" && customer.contacts?.length > 0 && (
        <div style={{ marginTop:16 }}>
          <h3 style={{ margin:"0 0 8px", fontSize:14, fontWeight:700, color:"#374151", textTransform:"uppercase", letterSpacing:"0.05em" }}>Contacts</h3>
          {[...customer.contacts].sort((a,b) => (b.main?1:0)-(a.main?1:0)).map(ct => (
            <Card key={ct.id}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:8 }}>
                <div>
                  <div style={{ fontWeight:700, fontSize:15, color:"#1E3A5F" }}>{ct.name || "Unnamed"} {ct.main && <span style={{ fontSize:11, color:"#92400E", background:"#FEF3C7", padding:"2px 7px", borderRadius:6, fontWeight:700 }}>★ Main</span>}</div>
                  {ct.role && <div style={{ fontSize:12, color:"#6B7280", fontWeight:600 }}>{ct.role}</div>}
                  {ct.phone && <div style={{ fontSize:13, color:"#6B7280", marginTop:2 }}>{ct.phone}</div>}
                  {ct.email && <div style={{ fontSize:12, color:"#9CA3AF" }}>{ct.email}</div>}
                </div>
              </div>
              <div style={{ display:"flex", gap:8, marginTop:10, flexWrap:"wrap" }}>
                {ct.phone && <a href={`tel:${ct.phone}`} style={{ textDecoration:"none" }} onClick={() => quickLog("Call", "", { contactId: ct.id, contactName: ct.name })}><Btn size="sm" variant="primary">📞 Call</Btn></a>}
                {ct.email && <a href={`mailto:${ct.email}`} style={{ textDecoration:"none" }} onClick={() => quickLog("Email", "", { contactId: ct.id, contactName: ct.name })}><Btn size="sm" variant="ghost">✉️ Email</Btn></a>}
                <Btn size="sm" variant="ghost" onClick={() => { setEditingComm(null); setLogContact(ct); setShowCommLog(true); }}>💬 Log / Message</Btn>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* ── Tabs: Jobs · Invoices · Vehicles · Comms · Inspections ── */}
      {(() => {
        const myJobIds = new Set(data.jobs.filter(j => j.customerId === id).map(j => j.id));
        const invCount = data.invoices.filter(inv => jobIdsForInvoice(inv).some(jid => myJobIds.has(jid))).length;
        const inspCount = (data.inspections || []).filter(i => i.customerId === id).length;
        const tabs = [["jobs", "Jobs", jobs.length], ["invoices", "Invoices", invCount], ["vehicles", "Vehicles", vehicles.length], ["comms", "Comms", comms.length], ["inspections", "Inspections", inspCount]];
        return (
          <div style={{ display:"flex", gap:6, overflowX:"auto", margin:"18px 0 10px", paddingBottom:2, WebkitOverflowScrolling:"touch" }}>
            {tabs.map(([k, label, n]) => (
              <button key={k} onClick={() => setTab(k)} style={{ flexShrink:0, padding:"9px 14px", borderRadius:99, border:"none", cursor:"pointer", fontFamily:"inherit", fontSize:14, fontWeight:700, whiteSpace:"nowrap", background: tab === k ? "#1E3A5F" : "#F1F3F5", color: tab === k ? "#fff" : "#6B7280" }}>
                {label} <span style={{ fontWeight:600, opacity:.75 }}>{n}</span>
              </button>
            ))}
          </div>
        );
      })()}

      {tab==="comms" && comms.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No communications logged yet</p>}
      {tab==="comms" && comms.length > 0 && (
        <div style={{ background:"#F8FAFC", border:"1px solid #E5E7EB", borderRadius:12, padding:"14px 14px 4px" }}>
          <h3 style={{ margin:"0 0 10px", fontSize:14, fontWeight:700, color:"#374151", textTransform:"uppercase", letterSpacing:"0.05em" }}>Communications Log ({comms.length})</h3>
          {comms.map(c => (
            <Card key={c.id}>
              <div onClick={() => {
                setEditingComm(c);
                setLogContact(c.contactId ? (customer.contacts||[]).find(ct => ct.id === c.contactId) || null : null);
                setShowCommLog(true);
              }} style={{ cursor:"pointer" }}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:8 }}>
                  <div style={{ fontWeight:700, fontSize:14, color:"#111827" }}>
                    {COMM_ICONS[c.type] || "📝"} {c.type} <span style={{ fontWeight:500, color:"#9CA3AF", fontSize:12 }}>· {c.direction === "in" ? "Incoming" : "Outgoing"}</span>
                  </div>
                  <div style={{ fontSize:12, color:"#9CA3AF", whiteSpace:"nowrap" }}>{new Date(c.timestamp || Date.now()).toLocaleString("en-GB", { day:"2-digit", month:"short", hour:"2-digit", minute:"2-digit" })}</div>
                </div>
                {c.contactName && <span style={{ display:"inline-block", marginTop:4, fontSize:11, fontWeight:700, color:"#1E3A5F", background:"#EFF6FF", padding:"2px 8px", borderRadius:6 }}>{c.contactName}</span>}
                {c.note && <div style={{ fontSize:13, color:"#6B7280", marginTop:4, whiteSpace:"pre-wrap" }}>{c.note}</div>}
                {c.photos?.length > 0 && (
                  <div style={{ display:"flex", gap:6, flexWrap:"wrap", marginTop:8 }}>
                    {c.photos.map(p => (
                      <img key={p.id} src={p.url || p.pending} alt="attachment" style={{ width:56, height:56, objectFit:"cover", borderRadius:6, border:"1.5px solid #E5E7EB" }} />
                    ))}
                  </div>
                )}
              </div>
              <div style={{ marginTop:8 }}>
                <Btn size="sm" variant="danger" onClick={() => deleteComm(c.id)}><Icon name="trash" size={12} /> Delete</Btn>
              </div>
            </Card>
          ))}
        </div>
      )}

      {tab==="vehicles" && (<>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", margin:"0 0 8px" }}>
        <h3 style={{ margin:0, fontSize:14, fontWeight:700, color:"#374151", textTransform:"uppercase", letterSpacing:"0.05em" }}>Vehicles</h3>
        <Btn size="sm" onClick={() => setShowVehicle(true)}><Icon name="plus" size={13} /> Add</Btn>
      </div>
      {(() => {
        // Latest finished repair for each vehicle (Complete / Invoiced / Paid), if any
        const lastRepair = (vehId) => data.jobs
          .filter(j => j.vehicleId === vehId && ["Complete","Invoiced","Paid"].includes(j.status))
          .sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];
        const repairedVehicles = vehicles.filter(v => lastRepair(v.id));
        const unrepairedVehicles = vehicles.filter(v => !lastRepair(v.id));
        const list = vehFilter === "done" ? repairedVehicles : unrepairedVehicles;
        const pill = (k, label) => (
          <button onClick={() => setVehFilter(k)} style={{ flex:1, padding:"8px 10px", borderRadius:9, border:"none", cursor:"pointer", fontFamily:"inherit", fontSize:13, fontWeight:700, background: vehFilter === k ? "#fff" : "transparent", color: vehFilter === k ? "#1E3A5F" : "#6B7280", boxShadow: vehFilter === k ? "0 1px 3px rgba(0,0,0,.12)" : "none" }}>{label}</button>
        );
        return (
          <>
            {vehicles.length > 0 && (
              <div style={{ display:"flex", background:"#F1F3F5", borderRadius:12, padding:4, marginBottom:10 }}>
                {pill("todo", `Not repaired (${unrepairedVehicles.length})`)}
                {pill("done", `Repaired (${repairedVehicles.length})`)}
              </div>
            )}
            {list.map(v => {
              const lr = lastRepair(v.id);
              return (
                <Card key={v.id}>
                  <div onClick={() => setView({ screen:"vehicleDetail", id:v.id, customerId:id })} style={{ cursor:"pointer", display:"flex", justifyContent:"space-between", gap:8 }}>
                    <div>
                      <div style={{ fontWeight:600, fontSize:14 }}>{v.make} {v.model}</div>
                      <div style={{ fontSize:13, color:"#6B7280" }}>{v.reg}</div>
                    </div>
                    {lr && <div style={{ fontSize:12, fontWeight:700, color:"#059669", textAlign:"right" }}>✓ Repaired<br /><span style={{ fontWeight:500, color:"#6B7280" }}>{fmtDate(lr.date)}</span></div>}
                  </div>
                  <div style={{ marginTop:8 }}>
                    <Btn size="sm" variant={lr ? "ghost" : "primary"} onClick={() => setView({ screen:"newJob", prefill:{ customerId:id, vehicleId:v.id } })}><Icon name="plus" size={12} /> {lr ? "New Job" : "Add Job"}</Btn>
                  </div>
                </Card>
              );
            })}
            {vehicles.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No vehicles added</p>}
            {vehicles.length > 0 && list.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>{vehFilter === "done" ? "No vehicles repaired yet" : "No outstanding vehicles — everything's been repaired"}</p>}
          </>
        );
      })()}
      </>)}

      {/* ── Invoices for this customer ── */}
      {tab==="invoices" && (() => {
        const myJobIds = new Set(data.jobs.filter(j => j.customerId === id).map(j => j.id));
        const custInvoices = data.invoices
          .filter(inv => jobIdsForInvoice(inv).some(jid => myJobIds.has(jid)))
          .map(inv => {
            const ids = jobIdsForInvoice(inv);
            const firstJob = data.jobs.find(j => j.id === (inv.jobId || ids[0]));
            return { inv, ids, firstJob, date: firstJob?.date || inv.createdAt || "" };
          })
          .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
        // A vehicle/job on more than one invoice = a leftover or duplicate to sort out
        const seen = {};
        custInvoices.forEach(r => r.ids.forEach(jid => { seen[jid] = (seen[jid] || 0) + 1; }));
        const unpaid = custInvoices.filter(r => !r.inv.paid);
        const owed = unpaid.reduce((t, r) => t + (parseFloat(r.inv.total) || 0), 0);
        const shown = showAllInvoices ? custInvoices : custInvoices.slice(0, 10);
        return (
          <>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"baseline", margin:"0 0 8px" }}>
              <h3 style={{ fontSize:14, fontWeight:700, color:"#374151", textTransform:"uppercase", letterSpacing:"0.05em", margin:0 }}>Invoices ({custInvoices.length})</h3>
              {unpaid.length > 0 && <span style={{ fontSize:12, fontWeight:700, color:"#DC2626" }}>{unpaid.length} unpaid · £{owed.toFixed(2)}</span>}
            </div>
            {shown.map(({ inv, ids, firstJob, date }) => {
              const doubled = ids.some(jid => seen[jid] > 1);
              const regs = ids.map(jid => {
                const j2 = data.jobs.find(x => x.id === jid);
                return j2?.vehicleId ? data.vehicles.find(v => v.id === j2.vehicleId)?.reg : null;
              }).filter(Boolean);
              return (
                <Card key={inv.id} onClick={() => firstJob && setView({ screen:"jobDetail", id:firstJob.id, from:{ screen:"customerDetail", id } })}>
                  <div style={{ display:"flex", justifyContent:"space-between", gap:8 }}>
                    <div style={{ minWidth:0 }}>
                      <div style={{ fontWeight:700, fontSize:14, color: inv.sageInvoiceNo ? "#1E3A5F" : "#B45309" }}>
                        {inv.sageInvoiceNo || "No Sage number"}
                        {inv.sageInvoiceId && <span title="Linked to Sage" style={{ marginLeft:6 }}>🔗</span>}
                        {inv.sagePaymentId && <span title="Payment in Sage" style={{ marginLeft:4 }}>💷</span>}
                      </div>
                      <div style={{ fontSize:12, color:"#6B7280" }}>
                        {fmtDate(date)} · {ids.length} vehicle{ids.length === 1 ? "" : "s"}{regs.length ? ` · ${regs.slice(0, 3).join(", ")}${regs.length > 3 ? "…" : ""}` : ""}
                      </div>
                      {doubled && <div style={{ fontSize:11, color:"#DC2626", fontWeight:700, marginTop:2 }}>⚠️ A vehicle on this is also on another invoice</div>}
                    </div>
                    <div style={{ textAlign:"right", flexShrink:0 }}>
                      <div style={{ fontWeight:800, fontSize:15, color:"#111827" }}>£{(parseFloat(inv.total) || 0).toFixed(2)}</div>
                      <span style={{ fontSize:10, fontWeight:700, padding:"2px 6px", borderRadius:5, color: inv.paid ? "#059669" : "#DC2626", background: inv.paid ? "#ECFDF5" : "#FEF2F2" }}>{inv.paid ? "PAID" : "UNPAID"}</span>
                    </div>
                  </div>
                </Card>
              );
            })}
            {custInvoices.length > 10 && (
              <button onClick={() => setShowAllInvoices(v => !v)} style={{ background:"none", border:"none", color:"#1E3A5F", fontSize:13, fontWeight:700, cursor:"pointer", padding:"4px 0", fontFamily:"inherit" }}>
                {showAllInvoices ? "▲ Show fewer" : `▼ Show all ${custInvoices.length} invoices`}
              </button>
            )}
            {custInvoices.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No invoices yet</p>}
          </>
        );
      })()}

      {tab==="jobs" && (<>
      <h3 style={{ fontSize:14, fontWeight:700, color:"#374151", textTransform:"uppercase", letterSpacing:"0.05em", margin:"0 0 8px" }}>Job History</h3>
      {jobs.map(j => {
        const jVeh = data.vehicles.find(v => v.id === j.vehicleId);
        return (
          <Card key={j.id} onClick={() => setView({ screen:"jobDetail", id:j.id })}>
            <div style={{ display:"flex", justifyContent:"space-between" }}>
              <div>
                <div style={{ fontWeight:600, fontSize:14 }}>{j.jobType}</div>
                {jVeh && <div style={{ fontSize:12, color:"#6B7280" }}>{jVeh.make} {jVeh.model} · {jVeh.reg}</div>}
                <div style={{ fontSize:12, color:"#9CA3AF" }}>{fmtDate(j.date)}</div>
              </div>
              <div style={{ display:"flex", gap:6, alignItems:"center" }}>
                {j.noCharge && <span style={{ fontSize:10, fontWeight:700, color:"#92400E", background:"#FFFBEB", padding:"2px 6px", borderRadius:5 }}>NO CHARGE</span>}
                <StatusBadge status={j.status} />
              </div>
            </div>
          </Card>
        );
      })}
      {jobs.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No jobs yet</p>}
      </>)}

      {/* ── Site inspections for this customer — open ones first, archived (all repaired) below ── */}
      {tab==="inspections" && (() => {
        const mine = (data.inspections || []).filter(i => i.customerId === id).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
        const open = mine.filter(i => !inspectionProgress(data, i).archived);
        const done = mine.filter(i => inspectionProgress(data, i).archived);
        const name = customer.company || customer.companyContact || "Inspection";
        const from = { screen:"customerDetail", id };
        return (
          <>
            {mine.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No site inspections for this customer</p>}
            {open.map(i => <InspectionCard key={i.id} data={data} insp={i} name={name} setView={setView} from={from} />)}
            {done.length > 0 && <h3 style={{ fontSize:13, fontWeight:700, color:"#6B7280", textTransform:"uppercase", letterSpacing:"0.05em", margin:"14px 0 8px" }}>Archived — all repaired ({done.length})</h3>}
            {done.map(i => <InspectionCard key={i.id} data={data} insp={i} name={name} setView={setView} from={from} />)}
          </>
        );
      })()}

      {showEdit    && <CustomerForm data={data} onClose={() => setShowEdit(false)}    setView={setView} editCustomer={customer} />}
      {showVehicle && <VehicleForm  data={data} onClose={() => setShowVehicle(false)} customerId={id} />}
    </div>
  );
}

// ── "Already on file?" check for registrations ───────────────────────────────
// As a reg is typed, looks for the same reg (ignoring spaces/case) on any customer's
// vehicles and on any site inspection, and says where it is and when it was last repaired.
const normReg = r => String(r || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
function findRegMatches(data, reg, excludeId) {
  const n = normReg(reg);
  if (n.length < 4 || !data) return { vehicles: [], inspections: [] };
  const vehicles = (data.vehicles || []).filter(v => v.id !== excludeId && normReg(v.reg) === n).map(v => {
    const cust = (data.customers || []).find(c => c.id === v.customerId);
    const jobs = (data.jobs || []).filter(j => j.vehicleId === v.id).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    return { v, cust, jobs };
  });
  const inspections = [];
  (data.inspections || []).forEach(insp => (insp.vehicles || []).forEach(iv => {
    if (iv.id !== excludeId && normReg(iv.reg) === n) {
      const cust = insp.customerId ? (data.customers || []).find(c => c.id === insp.customerId) : null;
      inspections.push({ insp, iv, name: cust ? (cust.company || cust.companyContact) : (insp.siteName || "Site inspection") });
    }
  }));
  return { vehicles, inspections };
}
// ── Plate photos waiting for signal ─────────────────────────────────────────────
// With no signal, a Snap plate photo is kept on the phone (IndexedDB — roomier than the
// app's normal storage) and the vehicle is saved with a placeholder reg. When signal
// returns, PlateLaterReader reads each photo and fills in the inspection vehicle.
const PLATE_DB = "wscrm_plates", PLATE_STORE = "pending";
function plateDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(PLATE_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(PLATE_STORE, { keyPath: "id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function plateTx(mode, fn) {
  const db = await plateDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PLATE_STORE, mode);
    const out = fn(tx.objectStore(PLATE_STORE));
    tx.oncomplete = () => resolve(out?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const platePut = rec => plateTx("readwrite", st => st.put(rec));
const plateDel = id => plateTx("readwrite", st => st.delete(id));
const plateAll = () => plateTx("readonly", st => st.getAll()).then(x => x || []).catch(() => []);
const isNetErr = e => !navigator.onLine || /load failed|failed to fetch|networkerror|timed out|network/i.test(e?.message || String(e));
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("Timed out — weak signal")), ms))]);
const isPendingReg = r => /^PENDING-/.test(r || "");

function PlateLaterReader() {
  const [waiting, setWaiting] = useState(0);
  const [done, setDone] = useState([]);
  const running = useRef(false);

  async function run() {
    if (running.current) return;
    running.current = true;
    try {
      const entries = await plateAll();
      const findVeh = id => { for (const insp of (loadData().inspections || [])) { const v = (insp.vehicles || []).find(x => x.id === id); if (v) return v; } return null; };
      let left = 0;
      for (const e of entries) {
        const v = findVeh(e.id);
        // Not in any saved inspection: either the vehicle was deleted, or its inspection is
        // still being filled in. Don't count it as waiting; tidy it away after a day.
        if (!v) { if (Date.now() - (e.createdAt || 0) > 86400000) await plateDel(e.id); continue; }
        if (!v.platePending) { await plateDel(e.id); continue; }
        if (!navigator.onLine) { left++; continue; }
        let r = e.result, failed = "";
        if (!r) {
          try { r = await withTimeout(sageApi("/api/sage?action=plate-read", { image: e.image, mediaType: "image/jpeg" }), 30000); await platePut({ ...e, result: r }); }
          catch (err) { if (isNetErr(err)) { left++; break; } failed = err?.message || "Couldn't read the plate"; }
        }
        await silentSave(cur => ({
          inspections: (cur.inspections || []).map(insp => !(insp.vehicles || []).some(x => x.id === e.id) ? insp : { ...insp,
            vehicles: insp.vehicles.map(x => x.id !== e.id ? x : failed
              ? { ...x, platePending: false, plateReadNote: "Couldn't read plate from photo — please type it in" }
              : { ...x, platePending: false, plateReadNote: "",
                  reg: isPendingReg(x.reg) ? (r.reg || x.reg) : x.reg,
                  make: x.make || r.make || "", model: x.model || r.model || "", colour: x.colour || r.colour || "" }) }),
        }));
        setDone(d => [...d, failed ? `⚠️ ${v.reg}: ${failed}` : `✓ ${r.reg || v.reg} · ${[r.make, r.model, r.colour].filter(Boolean).join(" ")}`]);
      }
      setWaiting(left);
    } finally { running.current = false; }
  }

  useEffect(() => {
    run();
    const onOnline = () => run();
    window.addEventListener("online", onOnline);
    const t = setInterval(run, 60000);
    return () => { window.removeEventListener("online", onOnline); clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!waiting && !done.length) return null;
  return (
    <div style={{ background: done.length ? "#ECFDF5" : "#EFF6FF", border:`1px solid ${done.length ? "#A7F3D0" : "#BFDBFE"}`, borderRadius:12, padding:"10px 12px", marginBottom:14 }}>
      {waiting > 0 && (
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", gap:8 }}>
          <div style={{ fontSize:13, fontWeight:700, color:"#1D4ED8" }}>📶 {waiting} plate photo{waiting === 1 ? "" : "s"} waiting — will be read automatically when you have signal</div>
          <button onClick={async () => {
            if (!window.confirm("Stop waiting for these plate photos? Their vehicles stay on the inspection — you'd type the reg in yourself.")) return;
            for (const e of await plateAll()) await plateDel(e.id);
            setWaiting(0);
          }} style={{ background:"none", border:"none", fontSize:12, fontWeight:700, color:"#6B7280", textDecoration:"underline", cursor:"pointer", fontFamily:"inherit", whiteSpace:"nowrap" }}>Clear</button>
        </div>
      )}
      {done.length > 0 && (
        <>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginTop: waiting ? 8 : 0 }}>
            <div style={{ fontSize:13, fontWeight:800, color:"#065F46" }}>📷 Plates read from your photos</div>
            <button onClick={() => setDone([])} style={{ background:"none", border:"none", fontSize:13, fontWeight:700, color:"#065F46", cursor:"pointer", fontFamily:"inherit" }}>OK</button>
          </div>
          {done.map((d, i) => <div key={i} style={{ fontSize:12, color:"#374151", marginTop:3 }}>{d}</div>)}
          <div style={{ fontSize:11, color:"#6B7280", marginTop:6 }}>Open the inspection to check them.</div>
        </>
      )}
    </div>
  );
}

// "📷 Snap plate" — take a photo of the vehicle; the server reads the plate and works
// out make / model / colour, and the form boxes fill in for you to check before saving.
// The photo is shrunk on the phone first so it uploads quickly (and fits Vercel's limit).
function shrinkPhoto(file, maxSide = 1600) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", 0.85).split(",")[1]);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't open that photo.")); };
    img.src = url;
  });
}
function PlateSnap({ onFound, onLater }) {
  const [state, setState] = useState("");   // "" | "busy" | error message
  const [found, setFound] = useState(null);
  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setState("busy"); setFound(null);
    let image;
    try { image = await shrinkPhoto(file); } catch (err) { setState(err?.message || String(err)); return; }
    if (onLater) {
      // Site inspections: never make you wait. The photo is kept straight away so you can
      // carry on with the damage; the plate is read in the background and fills in if it
      // comes back before you save — otherwise it's read once the vehicle is saved.
      onLater(image);
      setState("later");
      if (!navigator.onLine) return;
      withTimeout(sageApi("/api/sage?action=plate-read", { image, mediaType: "image/jpeg" }), 30000)
        .then(v => { onFound(v); setFound(v); setState(""); })
        .catch(() => {});   // no signal / slow — the background reader will do it later
      return;
    }
    try {
      const v = await withTimeout(sageApi("/api/sage?action=plate-read", { image, mediaType: "image/jpeg" }), 25000);
      onFound(v); setFound(v); setState("");
    } catch (err) {
      if (onLater && isNetErr(err)) { onLater(image); setState("later"); }
      else setState(err?.message || String(err));
    }
  }
  return (
    <div style={{ marginBottom:14 }}>
      <label style={{ display:"flex", justifyContent:"center", alignItems:"center", gap:8, width:"100%", padding:"11px 14px", borderRadius:10, border:"1.5px dashed #93C5FD", background:"#EFF6FF", color:"#1D4ED8", fontSize:14, fontWeight:700, cursor:"pointer", boxSizing:"border-box" }}>
        {state === "busy" ? "Reading photo…" : "📷 Snap plate — fill in from a photo"}
        <input type="file" accept="image/*" capture="environment" onChange={pick} disabled={state === "busy"} style={{ display:"none" }} />
      </label>
      {found && (
        <div style={{ fontSize:12, color: found.plateClear ? "#059669" : "#B45309", marginTop:6 }}>
          {found.plateClear ? "✓" : "⚠️ Plate not fully clear — check it:"} {[found.reg, found.make, found.model, found.colour, found.year].filter(Boolean).join(" · ")}
          {found.source === "dvsa" ? " (confirmed by DVSA)" : found.make ? " (make/model from the photo — please check)" : ""}
        </div>
      )}
      {state === "later" && <div style={{ fontSize:12, color:"#1D4ED8", marginTop:6 }}>📷 Photo kept — carry on with the damage and save. The plate, make and model fill in by themselves{navigator.onLine ? " (reading now…)" : " once you're back in signal"}.</div>}
      {state && state !== "busy" && state !== "later" && <div style={{ fontSize:12, color:"#DC2626", marginTop:6 }}>{state}</div>}
    </div>
  );
}

// "🔍 Look up" button under a reg box — fills in make / model (and colour) from the
// DVSA MOT database. You can still type over anything it fills in.
function RegLookup({ reg, onFound }) {
  const [state, setState] = useState("");   // "" | "busy" | message
  const [found, setFound] = useState(null);
  const clean = String(reg || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  async function look() {
    setState("busy");
    try {
      const v = await sageApi(`/api/sage?action=vehicle-lookup&reg=${encodeURIComponent(clean)}`);
      onFound(v);
      setFound(v);
      setState("");
    } catch (e) { setFound(null); setState(e?.message || String(e)); }
  }
  if (clean.length < 2) return null;
  return (
    <div style={{ margin:"-6px 0 12px" }}>
      <button type="button" onClick={look} disabled={state === "busy"} style={{ background:"#EFF6FF", color:"#1D4ED8", border:"1px solid #BFDBFE", borderRadius:8, padding:"7px 12px", fontSize:13, fontWeight:700, cursor:"pointer", fontFamily:"inherit" }}>
        {state === "busy" ? "Looking up…" : `🔍 Look up ${clean}`}
      </button>
      {found && <div style={{ fontSize:12, color:"#059669", marginTop:6 }}>✓ {[found.make, found.model, found.colour, found.year, found.fuel].filter(Boolean).join(" · ")}</div>}
      {state && state !== "busy" && <div style={{ fontSize:12, color:"#DC2626", marginTop:6 }}>{state}</div>}
    </div>
  );
}

function RegAlreadyOnFile({ data, reg, excludeId, customerId, onUseExisting }) {
  const { vehicles, inspections } = findRegMatches(data, reg, excludeId);
  if (!vehicles.length && !inspections.length) return null;
  const custName = c => c ? (c.company || c.companyContact || "a customer") : "no customer";
  return (
    <div style={{ background:"#FFFBEB", border:"1.5px solid #F59E0B", borderRadius:8, padding:"10px 12px", margin:"-6px 0 14px", fontSize:13, color:"#92400E" }}>
      <div style={{ fontWeight:800, marginBottom:4 }}>⚠️ {String(reg).toUpperCase()} has been added before</div>
      {vehicles.map(({ v, cust, jobs }) => (
        <div key={v.id} style={{ marginTop:4 }}>
          • {custName(cust)}{v.customerId === customerId ? " (this customer)" : ""} — {[v.make, v.model].filter(Boolean).join(" ") || "vehicle"}
          {jobs.length ? ` · ${jobs.length} job${jobs.length === 1 ? "" : "s"}, last ${fmtDate(jobs[0].date)} (${jobs[0].status})` : " · no jobs yet"}
          {onUseExisting && v.customerId === customerId && (
            <button onClick={() => onUseExisting(v)} style={{ marginLeft:8, background:"#1E3A5F", color:"#fff", border:"none", borderRadius:6, padding:"4px 10px", fontSize:12, fontWeight:700, cursor:"pointer", fontFamily:"inherit" }}>Use this one</button>
          )}
        </div>
      ))}
      {inspections.map(({ insp, iv, name }) => (
        <div key={insp.id + iv.id} style={{ marginTop:4 }}>• Site inspection — {name}, {fmtDate(insp.date)}{iv.bookedJobId ? " (booked)" : ""}</div>
      ))}
    </div>
  );
}

// ── Vehicle Form ──────────────────────────────────────────────────────────────
function VehicleForm({ data, customerId, onClose, editVehicle }) {
  const [make,  setMake]  = useState(editVehicle?.make  || "");
  const [model, setModel] = useState(editVehicle?.model || "");
  const [reg,   setReg]   = useState(editVehicle?.reg   || "");
  const [colour, setColour] = useState(editVehicle?.colour || "");

  async function save() {
    if (!reg) return;
    const ownerId = editVehicle?.customerId || customerId;
    const dupe = findRegMatches(data, reg, editVehicle?.id).vehicles.find(m => m.v.customerId === ownerId);
    if (dupe && !window.confirm(`${reg.toUpperCase()} is already on this customer. Add it again anyway?`)) return;
    const vehicles = [...data.vehicles];
    if (editVehicle) {
      const idx = vehicles.findIndex(v => v.id === editVehicle.id);
      vehicles[idx] = { ...editVehicle, make, model, colour, reg: reg.toUpperCase() };
    } else {
      vehicles.push({ id:uid(), customerId, make, model, colour, reg:reg.toUpperCase() });
    }
    await saveAndReload({ ...data, vehicles }, { screen:"customerDetail", id:customerId });
  }
  return (
    <Modal title={editVehicle ? "Edit Vehicle" : "Add Vehicle"} onClose={onClose}>
      <PlateSnap onFound={v => { if (v.reg) setReg(v.reg); if (v.make) setMake(v.make); if (v.model) setModel(v.model); if (v.colour) setColour(v.colour); }} />
      <Field label="Registration" required><Input value={reg} onChange={setReg} placeholder="AB12 CDE" /></Field>
      <RegAlreadyOnFile data={data} reg={reg} excludeId={editVehicle?.id} customerId={editVehicle?.customerId || customerId} />
      <RegLookup reg={reg} onFound={v => { setMake(v.make || make); setModel(v.model || model); setColour(v.colour || colour); }} />
      <Field label="Make"><Input value={make} onChange={setMake} placeholder="Ford" /></Field>
      <Field label="Model"><Input value={model} onChange={setModel} placeholder="Focus" /></Field>
      <Field label="Colour"><Input value={colour} onChange={setColour} placeholder="Silver" /></Field>
      <Btn onClick={save} style={{ width:"100%", justifyContent:"center" }} disabled={!reg}>Save Vehicle</Btn>
    </Modal>
  );
}

// ── Vehicle Detail ────────────────────────────────────────────────────────────
function VehicleDetail({ data, id, customerId, setView }) {
  const vehicle = data.vehicles.find(v => v.id === id);
  const [showEdit, setShowEdit] = useState(false);
  if (!vehicle) return <p>Not found</p>;

  const customer = data.customers.find(c => c.id === vehicle.customerId);
  const jobs = data.jobs.filter(j => j.vehicleId === id).sort((a,b) => b.date.localeCompare(a.date));

  async function deleteVehicle() {
    if (!window.confirm("Delete this vehicle?")) return;
    try { await deleteRecord("vehicles", id); } catch (e) { alert("Delete failed: " + (e?.message||e)); return; }
    addTombstone(id);
    removeSig(id);
    const d = loadData();
    localStorage.setItem(DB_KEY, JSON.stringify({ ...d, vehicles: d.vehicles.filter(v => v.id !== id) }));
    try { localStorage.setItem(RETURN_VIEW_KEY, JSON.stringify({ screen:"customerDetail", id: customerId || vehicle.customerId })); } catch {}
    window.location.reload();
  }

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"customerDetail", id: customerId || vehicle.customerId })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <Card>
        <div style={{ fontWeight:800, fontSize:20, color:"#1E3A5F" }}>{vehicle.make} {vehicle.model}</div>
        <div style={{ fontSize:15, color:"#6B7280", marginTop:4 }}>{vehicle.reg}</div>
        {customer && <div style={{ fontSize:13, color:"#9CA3AF", marginTop:6 }}>Owner: {customer.company || customer.companyContact || "—"}</div>}
        <div style={{ display:"flex", gap:8, marginTop:12, flexWrap:"wrap" }}>
          <Btn size="sm" onClick={() => setView({ screen:"newJob", prefill:{ customerId: vehicle.customerId, vehicleId: vehicle.id } })}><Icon name="plus" size={13} /> Add Job</Btn>
          <Btn size="sm" variant="ghost" onClick={() => setShowEdit(true)}><Icon name="edit" size={13} /> Edit</Btn>
          <Btn size="sm" variant="danger" onClick={deleteVehicle}><Icon name="trash" size={13} /> Delete</Btn>
        </div>
      </Card>

      <h3 style={{ fontSize:14, fontWeight:700, color:"#374151", textTransform:"uppercase", letterSpacing:"0.05em", margin:"16px 0 8px" }}>Job History</h3>
      {jobs.map(j => (
        <Card key={j.id} onClick={() => setView({ screen:"jobDetail", id:j.id })}>
          <div style={{ display:"flex", justifyContent:"space-between" }}>
            <div>
              <div style={{ fontWeight:600, fontSize:14 }}>{j.jobType}</div>
              <div style={{ fontSize:12, color:"#9CA3AF" }}>{fmtDate(j.date)}</div>
            </div>
            <StatusBadge status={j.status} />
          </div>
        </Card>
      ))}
      {jobs.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No jobs for this vehicle yet</p>}

      {showEdit && <VehicleForm data={data} onClose={() => setShowEdit(false)} editVehicle={vehicle} />}
    </div>
  );
}

// ── Site Inspections ─────────────────────────────────────────────────────────
// Caption for the nth before/after photo on a job — photo 1 goes with Repair 1, and so on
// (so take them in the same order as the repairs). Photos beyond the number of repairs are "Extra photo".
function photoCaption(job, i) {
  const reps = job?.repairs?.length ? job.repairs : (job?.damageType ? [{ type: job.damageType, side: job.damageSide, position: job.damagePosition }] : []);
  const r = reps[i];
  if (!r) return reps.length ? "Extra photo" : `Photo ${i + 1}`;
  const d = describeRepair(r) || r.type || "";
  return `Repair ${i + 1}${d ? " · " + d : ""}`;
}
function describeRepair(r) {
  const base = [r.type, r.side, r.position].filter(Boolean).join(" · ");
  const flags = [];
  if (r.previouslyRepaired) flags.push("Previously Repaired");
  if (r.unrepairable) flags.push(r.unrepairableReason ? `Unrepairable — ${r.unrepairableReason}` : "Unrepairable");
  return flags.length ? `${base} (${flags.join("; ")})` : base;
}

// Small popup for recording one vehicle found during a walkaround
function InspectionVehicleForm({ data, onSave, onClose, editVehicle }) {
  // Fixed from the start so photos taken before saving are filed under the right vehicle
  const [vehicleId] = useState(() => editVehicle?.id || uid());
  const [reg,    setReg]    = useState(editVehicle?.reg    || "");
  const [make,   setMake]   = useState(editVehicle?.make   || "");
  const [model,  setModel]  = useState(editVehicle?.model  || "");
  const [colour, setColour] = useState(editVehicle?.colour || "");
  const [laterPhoto, setLaterPhoto] = useState(null);   // plate photo to read once there's signal
  const [repairs, setRepairs] = useState(() =>
    editVehicle?.repairs?.length ? editVehicle.repairs : [{ id: uid(), type: "Chip", side: "", position: "" }]
  );
  const updateRepair = (id, field, value) => setRepairs(rs => rs.map(r => r.id === id ? { ...r, [field]: value } : r));
  const addRepair = () => setRepairs(rs => [...rs, { id: uid(), type: "Chip", side: "", position: "" }]);
  const removeRepair = (id) => setRepairs(rs => rs.length > 1 ? rs.filter(r => r.id !== id) : rs);

  function save() {
    if (!reg) return;
    if (laterPhoto) platePut({ id: vehicleId, image: laterPhoto, createdAt: Date.now() }).catch(() => alert("Couldn't keep the plate photo on this phone — please type the reg in."));
    onSave({
      id: vehicleId,
      reg: reg.toUpperCase(), make, model, colour,
      platePending: laterPhoto ? true : (editVehicle?.platePending || false),
      repairs: repairs.filter(r => r.type),
      bookedJobId: editVehicle?.bookedJobId || null,
      bookedVehicleId: editVehicle?.bookedVehicleId || null,
    });
    onClose();
  }

  return (
    <Modal title={editVehicle ? "Edit Vehicle" : "Add Vehicle"} onClose={onClose}>
      <PlateSnap
        onFound={v => {
          setLaterPhoto(null);
          if (v.reg) setReg(r => (!r || isPendingReg(r)) ? v.reg : r);
          if (v.make) setMake(m => m || v.make);
          if (v.model) setModel(m => m || v.model);
          if (v.colour) setColour(c => c || v.colour);
        }}
        onLater={img => { setLaterPhoto(img); if (!reg || isPendingReg(reg)) setReg(`PENDING-${vehicleId.slice(-4).toUpperCase()}`); }} />
      {editVehicle?.plateReadNote && <p style={{ fontSize:12, color:"#B45309", margin:"-6px 0 12px" }}>⚠️ {editVehicle.plateReadNote}</p>}
      <Field label="Registration" required><Input value={reg} onChange={setReg} placeholder="AB12 CDE" /></Field>
      <RegAlreadyOnFile data={data} reg={reg} excludeId={editVehicle?.id} />
      <RegLookup reg={reg} onFound={v => { setMake(v.make || make); setModel(v.model || model); setColour(v.colour || colour); }} />
      <div style={{ display:"flex", gap:10 }}>
        <div style={{ flex:1 }}><Field label="Make"><Input value={make} onChange={setMake} placeholder="Ford" /></Field></div>
        <div style={{ flex:1 }}><Field label="Model"><Input value={model} onChange={setModel} placeholder="Focus" /></Field></div>
      </div>
      <Field label="Colour"><Input value={colour} onChange={setColour} placeholder="Silver" /></Field>

      <div style={{ marginBottom:14 }}>
        <label style={{ display:"block", fontSize:12, fontWeight:600, color:"#6B7280", marginBottom:6, textTransform:"uppercase", letterSpacing:"0.05em" }}>Damage</label>
        {repairs.map((r, idx) => (
          <div key={r.id} style={{ background:"#F8FAFC", border:"1px solid #F3F4F6", borderRadius:10, padding:12, marginBottom:8 }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:8 }}>
              <span style={{ fontSize:12, fontWeight:700, color:"#1E3A5F" }}>Damage {idx + 1}</span>
              {repairs.length > 1 && (
                <button onClick={() => removeRepair(r.id)} style={{ background:"#FEE2E2", color:"#DC2626", border:"none", borderRadius:6, padding:"2px 8px", fontSize:12, fontWeight:600, cursor:"pointer" }}>Remove</button>
              )}
            </div>
            <div style={{ marginBottom:8 }}>
              <Select value={r.type} onChange={v => updateRepair(r.id, "type", v)} options={DAMAGE_TYPES} />
            </div>
            <div style={{ display:"flex", gap:8 }}>
              <div style={{ flex:1 }}>
                <Select value={r.side} onChange={v => updateRepair(r.id, "side", v)} options={["Drivers Side","Passenger Side","Middle"]} placeholder="Side…" />
              </div>
              <div style={{ flex:1 }}>
                <Select value={r.position} onChange={v => updateRepair(r.id, "position", v)} options={["Top","Top Right","Top Left","Top Centre","Centre","Centre Left","Centre Right","Bottom","Bottom Right","Bottom Left","Bottom Centre"]} placeholder="Position…" />
              </div>
            </div>
            <label style={{ display:"flex", alignItems:"center", gap:8, marginTop:10, cursor:"pointer" }}>
              <input type="checkbox" checked={!!r.previouslyRepaired} onChange={e => updateRepair(r.id, "previouslyRepaired", e.target.checked)} style={{ width:16, height:16 }} />
              <span style={{ fontSize:13, color:"#374151" }}>Previously repaired</span>
            </label>
            <label style={{ display:"flex", alignItems:"center", gap:8, marginTop:6, cursor:"pointer" }}>
              <input type="checkbox" checked={!!r.unrepairable} onChange={e => updateRepair(r.id, "unrepairable", e.target.checked)} style={{ width:16, height:16 }} />
              <span style={{ fontSize:13, color:"#374151" }}>Unrepairable (size / location)</span>
            </label>
            {r.unrepairable && (
              <div style={{ marginTop:8 }}>
                <Select value={r.unrepairableReason||""} onChange={v => updateRepair(r.id, "unrepairableReason", v)} options={["Too large — Zone A","Too large — Zone B","In driver's vision (Zone A)","In ADAS camera zone","Edge crack / spreading"]} placeholder="Reason…" />
              </div>
            )}
            <textarea value={r.notes||""} onChange={e => updateRepair(r.id, "notes", e.target.value)} rows={2} placeholder="Notes (optional)…"
              style={{ width:"100%", marginTop:8, padding:"8px 10px", borderRadius:6, border:"1.5px solid #E5E7EB", fontFamily:"inherit", fontSize:13, resize:"vertical", boxSizing:"border-box" }} />
            <div style={{ marginTop:10 }}>
              <PhotoUploader label="Photo of this damage" photos={r.photos || []} onChange={ph => updateRepair(r.id, "photos", ph)} jobId={`insp-${vehicleId}`} />
            </div>
          </div>
        ))}
        <Btn size="sm" variant="ghost" onClick={addRepair} style={{ width:"100%", justifyContent:"center" }}>+ Add another chip/crack</Btn>
      </div>

      <Btn onClick={save} style={{ width:"100%", justifyContent:"center" }} disabled={!reg}>
        {editVehicle ? "Save Changes" : "Add to Inspection"}
      </Btn>
    </Modal>
  );
}

// New Inspection — builds the vehicle list locally while walking round, saves once at the end
function InspectionForm({ data, setView, prefillCustomerId, prefillDate }) {
  const [mode, setMode]             = useState("existing");
  const [customerId, setCustomerId] = useState(prefillCustomerId || "");
  const [custSearch, setCustSearch] = useState("");
  const [siteName, setSiteName]         = useState("");
  const [contactName, setContactName]   = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [address, setAddress]           = useState("");
  const [date, setDate]                 = useState(prefillDate || todayISO());
  const [time, setTime]                 = useState("");
  const [notes, setNotes]               = useState("");
  const [vehicles, setVehicles]         = useState([]);
  const [showVehicleForm, setShowVehicleForm] = useState(false);
  const [editingVehicle, setEditingVehicle]   = useState(null);

  const sortedCusts = data.customers.filter(c => c.custType === "Trade").sort((a,b) => (a.company || a.companyContact || "").localeCompare(b.company || b.companyContact || "", undefined, { sensitivity:"base" }));
  const matches = custSearch.trim()
    ? sortedCusts.filter(c => (c.company||"").toLowerCase().includes(custSearch.toLowerCase()) || (c.companyContact||"").toLowerCase().includes(custSearch.toLowerCase()) || (c.town||"").toLowerCase().includes(custSearch.toLowerCase()))
    : sortedCusts;
  const selectedCust = data.customers.find(c => c.id === customerId);

  function addVehicle(v) { setVehicles(vs => [...vs, v]); }
  function updateVehicle(v) { setVehicles(vs => vs.map(x => x.id === v.id ? v : x)); }
  function removeVehicle(id) { if (!window.confirm("Remove this vehicle from the inspection?")) return; plateDel(id).catch(() => {}); setVehicles(vs => vs.filter(x => x.id !== id)); }

  const canSave = mode === "existing" ? !!customerId : !!siteName.trim();
  // A future date (or nothing logged yet on a later day) reads as a booking
  const isBooking = date > todayISO();

  async function save() {
    if (!canSave) return;
    const inspection = {
      id: uid(),
      customerId: mode === "existing" ? customerId : "",
      siteName: mode === "existing" ? "" : siteName,
      contactName: mode === "existing" ? "" : contactName,
      contactPhone: mode === "existing" ? "" : contactPhone,
      contactEmail: mode === "existing" ? "" : contactEmail,
      address: mode === "existing" ? "" : address,
      date, time, notes, vehicles,
      createdAt: todayISO(),
    };
    try {
      await saveAndReload({ ...data, inspections: [...(data.inspections||[]), inspection] }, { screen:"inspectionDetail", id: inspection.id });
    } catch (e) {
      alert("Save failed: " + (e?.message || e));
    }
  }

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"inspections" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 4px" }}>{isBooking ? "Book Site Inspection" : "New Site Inspection"}</h2>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 12px" }}>Booking one for later? Pick the date and time and save — add the vehicles when you're there.</p>

      <div style={{ display:"flex", gap:8, marginBottom:14 }}>
        <button onClick={() => setMode("existing")} style={{ flex:1, padding:"10px", borderRadius:8, border: mode==="existing" ? "2px solid #1E3A5F" : "1.5px solid #E5E7EB", background: mode==="existing" ? "#EFF6FF" : "#fff", fontWeight:700, fontSize:13, cursor:"pointer", color:"#1E3A5F" }}>Existing Customer</button>
        <button onClick={() => setMode("new")} style={{ flex:1, padding:"10px", borderRadius:8, border: mode==="new" ? "2px solid #1E3A5F" : "1.5px solid #E5E7EB", background: mode==="new" ? "#EFF6FF" : "#fff", fontWeight:700, fontSize:13, cursor:"pointer", color:"#1E3A5F" }}>New Site</button>
      </div>

      {mode === "existing" ? (
        <Field label="Customer" required>
          {customerId ? (
            <div style={{ display:"flex", alignItems:"center", gap:8, ...inputStyle, cursor:"default" }}>
              <span style={{ flex:1, fontWeight:600 }}>{selectedCust ? (selectedCust.company || selectedCust.companyContact || "Unnamed") : "Select customer…"}</span>
              <button onClick={() => setCustomerId("")} style={{ background:"#1E3A5F", color:"#fff", border:"none", borderRadius:6, padding:"6px 12px", fontSize:13, fontWeight:600, cursor:"pointer" }}>Change</button>
            </div>
          ) : (
            <div>
              <input autoFocus style={{ ...inputStyle, marginBottom:6 }} placeholder="Search customer…" value={custSearch} onChange={e => setCustSearch(e.target.value)} />
              <div style={{ maxHeight:220, overflowY:"auto", border:"1px solid #E5E7EB", borderRadius:8 }}>
                {matches.length === 0 && <div style={{ padding:12, fontSize:13, color:"#9CA3AF" }}>No customers found</div>}
                {matches.map(c => (
                  <div key={c.id} onClick={() => { setCustomerId(c.id); setCustSearch(""); }}
                    style={{ padding:"10px 12px", borderBottom:"1px solid #F3F4F6", cursor:"pointer", fontSize:14 }}>
                    <div style={{ fontWeight:600 }}>{c.company || c.companyContact || "Unnamed"}</div>
                    {(c.town || c.phone) && <div style={{ fontSize:12, color:"#9CA3AF" }}>{[c.town, c.phone].filter(Boolean).join(" · ")}</div>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </Field>
      ) : (
        <>
          <Field label="Site / Company Name" required><Input value={siteName} onChange={setSiteName} placeholder="e.g. ABC Fleet Depot" /></Field>
          <Field label="Contact Name"><Input value={contactName} onChange={setContactName} placeholder="On-site contact" /></Field>
          <div style={{ display:"flex", gap:10 }}>
            <div style={{ flex:1 }}><Field label="Contact Phone"><Input value={contactPhone} onChange={setContactPhone} placeholder="07…" /></Field></div>
            <div style={{ flex:1 }}><Field label="Contact Email"><Input value={contactEmail} onChange={setContactEmail} placeholder="name@company.com" /></Field></div>
          </div>
          <Field label="Site Address"><Input value={address} onChange={setAddress} placeholder="Address / postcode" /></Field>
        </>
      )}

      <div style={{ display:"flex", gap:10 }}>
        <div style={{ flex:1 }}><Field label="Inspection Date"><Input type="date" value={date} onChange={setDate} /></Field></div>
        <div style={{ flex:1 }}><Field label="Time"><Input type="time" value={time} onChange={setTime} /></Field></div>
      </div>
      {(() => {
        const blocked = getTimeOffFor(date, data.timeOff, time);
        return blocked ? <p style={{ fontSize:12, color:"#B45309", background:"#FFFBEB", border:"1px solid #FDE68A", borderRadius:8, padding:"8px 10px", margin:"-4px 0 10px" }}>🏖️ You've marked yourself unavailable then{blocked.reason ? ` — ${blocked.reason}` : ""}</p> : null;
      })()}
      <Field label="Notes"><Input value={notes} onChange={setNotes} placeholder="Any notes…" /></Field>

      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", margin:"18px 0 8px" }}>
        <h3 style={{ margin:0, fontSize:14, fontWeight:700, color:"#374151", textTransform:"uppercase", letterSpacing:"0.05em" }}>Vehicles Found ({vehicles.length})</h3>
        <Btn size="sm" onClick={() => { setEditingVehicle(null); setShowVehicleForm(true); }}><Icon name="plus" size={13} /> Add</Btn>
      </div>
      {vehicles.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>{isBooking ? "Nothing to add yet — on the day, open the inspection and tap \"Add\" for each damaged vehicle." : "Walk around and tap \"Add\" for each damaged vehicle you find."}</p>}
      {vehicles.map(v => (
        <Card key={v.id}>
          <div onClick={() => { setEditingVehicle(v); setShowVehicleForm(true); }} style={{ cursor:"pointer" }}>
            <div style={{ fontWeight:700, fontSize:14, color:"#111827" }}>{v.platePending && isPendingReg(v.reg) ? "📷 Plate to be read" : v.reg}</div>
            <div style={{ fontSize:13, color:"#6B7280" }}>{[v.make, v.model, v.colour].filter(Boolean).join(" · ") || (v.platePending ? "Fills in when you have signal" : "—")}</div>
            <div style={{ display:"flex", gap:6, flexWrap:"wrap", marginTop:8 }}>
              {(v.repairs||[]).map(r => (
                <span key={r.id} style={{ fontSize:11, fontWeight:600, color:"#92400E", background:"#FEF3C7", padding:"3px 8px", borderRadius:6 }}>{describeRepair(r) || r.type}{r.photos?.length ? ` · 📷${r.photos.length}` : ""}</span>
              ))}
            </div>
            {(v.repairs||[]).some(r => r.photos?.length) && (
              <div style={{ display:"flex", gap:6, flexWrap:"wrap", marginTop:8 }}>
                {(v.repairs||[]).flatMap(r => (r.photos || []).map(ph => (
                  <img key={ph.id} src={ph.url || ph.pending} alt="damage" style={{ width:64, height:64, objectFit:"cover", borderRadius:6, border:"1.5px solid #E5E7EB" }} />
                )))}
              </div>
            )}
          </div>
          <div style={{ marginTop:8 }}>
            <Btn size="sm" variant="danger" onClick={() => removeVehicle(v.id)}><Icon name="trash" size={12} /> Remove</Btn>
          </div>
        </Card>
      ))}

      <Btn onClick={save} disabled={!canSave} style={{ width:"100%", justifyContent:"center", marginTop:18 }}>{isBooking ? "📅 Book Inspection" : "💾 Save Inspection"}</Btn>

      {showVehicleForm && (
        <InspectionVehicleForm
          data={data}
          editVehicle={editingVehicle}
          onSave={(v) => editingVehicle ? updateVehicle(v) : addVehicle(v)}
          onClose={() => setShowVehicleForm(false)}
        />
      )}
    </div>
  );
}

// List of saved inspections
// How far through an inspection we are. A vehicle counts as "done" once its booked job is
// Complete/Invoiced/Paid — or if every bit of damage on it was marked unrepairable (nothing
// to do). When every vehicle is done, the inspection is archived automatically.
const DONE_STATUSES = ["Complete","Invoiced","Paid"];
function inspectionVehicleStatus(data, v) {
  const job = v.bookedJobId ? data.jobs.find(j => j.id === v.bookedJobId) : null;
  if (job && DONE_STATUSES.includes(job.status)) return { state: "repaired", date: job.date };
  const reps = v.repairs || [];
  if (reps.length > 0 && reps.every(r => r.unrepairable)) return { state: "unrepairable" };
  if (job) return { state: "booked", date: job.date };
  return { state: "todo" };
}
function inspectionProgress(data, insp) {
  const vehicles = insp.vehicles || [];
  const st = vehicles.map(v => inspectionVehicleStatus(data, v).state);
  const repaired = st.filter(x => x === "repaired").length;
  const unrepairable = st.filter(x => x === "unrepairable").length;
  const booked = st.filter(x => x === "booked").length;
  const todo = st.filter(x => x === "todo").length;
  return { total: vehicles.length, repaired, unrepairable, booked, todo, archived: vehicles.length > 0 && repaired + unrepairable === vehicles.length };
}

function InspectionsList({ data, setView }) {
  const [showArchived, setShowArchived] = useState(false);
  const all = [...(data.inspections||[])].sort((a,b) => (b.date||"").localeCompare(a.date||""));
  const inspections = all.filter(i => !inspectionProgress(data, i).archived);
  const archived = all.filter(i => inspectionProgress(data, i).archived);
  const nameFor = (insp) => {
    if (insp.customerId) {
      const c = data.customers.find(c => c.id === insp.customerId);
      return c ? (c.company || c.companyContact || "Unnamed") : "Unnamed";
    }
    return insp.siteName || "Unnamed site";
  };
  return (
    <div>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:16 }}>
        <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:0 }}>Site Inspections</h2>
        <Btn size="sm" onClick={() => setView({ screen:"newInspection" })}><Icon name="plus" size={13} /> New</Btn>
      </div>
      {inspections.length === 0 && <Card><p style={{ margin:0, color:"#9CA3AF", fontSize:14, textAlign:"center" }}>{archived.length ? "No open inspections — all done ✅" : "No inspections yet"}</p></Card>}
      {inspections.map(insp => <InspectionCard key={insp.id} data={data} insp={insp} name={nameFor(insp)} setView={setView} />)}
      {archived.length > 0 && (
        <div style={{ marginTop:18 }}>
          <button onClick={() => setShowArchived(v => !v)} style={{ background:"none", border:"none", padding:0, cursor:"pointer", fontFamily:"inherit", fontSize:14, fontWeight:700, color:"#6B7280" }}>
            {showArchived ? "▲" : "▼"} Archived — all repaired ({archived.length})
          </button>
          {showArchived && archived.map(insp => <InspectionCard key={insp.id} data={data} insp={insp} name={nameFor(insp)} setView={setView} />)}
        </div>
      )}
    </div>
  );
}

// One inspection in a list — shows progress, or "All repaired" once archived
function InspectionCard({ data, insp, name, setView, from }) {
  const p = inspectionProgress(data, insp);
  return (
    <Card onClick={() => setView({ screen:"inspectionDetail", id:insp.id, ...(from ? { from } : {}) })}>
      <div style={{ display:"flex", justifyContent:"space-between", gap:8 }}>
        <div style={{ fontWeight:700, fontSize:15, color:"#111827" }}>{name}</div>
        {p.archived && <span style={{ fontSize:10, fontWeight:700, color:"#6B7280", background:"#F3F4F6", padding:"2px 7px", borderRadius:5, alignSelf:"flex-start" }}>ARCHIVED</span>}
      </div>
      <div style={{ fontSize:13, color:"#6B7280", marginTop:2 }}>{fmtDate(insp.date)} · {p.total} vehicle(s)</div>
      {p.total > 0 && (
        <div style={{ fontSize:12, fontWeight:600, marginTop:4, color: p.archived ? "#059669" : p.booked + p.repaired > 0 ? "#D97706" : "#9CA3AF" }}>
          {p.archived
            ? `✅ All repaired${p.unrepairable ? ` (${p.unrepairable} not repairable)` : ""}`
            : `${p.repaired} repaired · ${p.booked} booked · ${p.todo} not yet booked${p.unrepairable ? ` · ${p.unrepairable} not repairable` : ""}`}
        </div>
      )}
    </Card>
  );
}

// Report modal — pure report generation, no booking. Send this whenever, as many times as you like.
function SendReportModal({ data, inspection, onClose }) {
  const [note, setNote] = useState("The following vehicles were found to have windscreen damage during our site inspection. Please let us know which you would like us to repair.");
  // Which vehicles go on the report: "both" sections, only those still to repair, or only repaired
  const [show, setShow] = useState("both");
  const prog = inspectionProgress(data, inspection);
  const jobPhotoCount = (inspection.vehicles || []).reduce((t, v) => {
    const j = v.bookedJobId ? data.jobs.find(x => x.id === v.bookedJobId) : null;
    return t + (j?.photosBefore?.length || 0) + (j?.photosAfter?.length || 0);
  }, 0);
  const photoCount = (inspection.vehicles || []).reduce((t, v) => t + (v.repairs || []).reduce((u, r) => u + (r.photos?.length || 0), 0), 0) + jobPhotoCount;
  const [includePhotos, setIncludePhotos] = useState(true);

  // Pure, synchronous — mirrors the existing (working) Damage Report/Job Card pattern.
  // Never combined with a save or reload, so mobile browsers never block the popup.
  // Opens the window straight away (so phones don't block it), then fetches the latest
  // before/after photos for the repaired vehicles' jobs from the cloud — this device's
  // copy of a job may not have them yet — and writes the finished report in.
  function openReportWindow() {
    const win = window.open("about:blank", "_blank");
    if (!win) { alert("Please allow pop-ups for this site, then try again."); return; }
    win.document.open();
    win.document.write('<p style="font-family:Arial,sans-serif;padding:24px;color:#374151;">Loading report…</p>');
    const jobIds = (inspection.vehicles || []).map(v => v.bookedJobId).filter(Boolean);
    const local = {};
    jobIds.forEach(id => { const j = data.jobs.find(x => x.id === id); if (j) local[id] = { before: j.photosBefore || [], after: j.photosAfter || [] }; });
    const finish = (photos) => { win.document.open(); win.document.write(buildReportHtml(photos)); win.document.close(); };
    if (!includePhotos || jobIds.length === 0) { finish(local); return; }
    supabase.from("jobs").select("id, photos_before, photos_after").in("id", jobIds).then(({ data: rows, error }) => {
      if (error || !rows) return finish(local);
      const merged = { ...local };
      rows.forEach(r => {
        const cb = (r.photos_before || []).filter(p => p && p.url), ca = (r.photos_after || []).filter(p => p && p.url);
        const l = local[r.id] || { before: [], after: [] };
        merged[r.id] = { before: cb.length > l.before.length ? cb : l.before, after: ca.length > l.after.length ? ca : l.after };
      });
      finish(merged);
    }, () => finish(local));
  }

  function buildReportHtml(jobPhotos) {
    const cust = inspection.customerId ? data.customers.find(c => c.id === inspection.customerId) : null;
    const logoUrl = LOGO_DATA_URI;
    const fmtD = new Date().toLocaleDateString("en-GB");
    const toEmail = cust?.email || inspection.contactEmail || "";
    const subject = encodeURIComponent(`Windscreen Inspection Report — ${cust?.company || inspection.siteName || ""}`);
    const bodyText = encodeURIComponent(`Please find our site inspection report attached.\n\nWindscreen Repairs (Bristol)\n07946 222246\nwww.windscreenrepairsbristol.co.uk`);
    const mailtoLink = `mailto:${toEmail}?subject=${subject}&body=${bodyText}`;

    const vehicles = inspection.vehicles || [];
    const repairedVs = vehicles.filter(v => inspectionVehicleStatus(data, v).state === "repaired");
    const outstandingVs = vehicles.filter(v => inspectionVehicleStatus(data, v).state !== "repaired");
    const buildRows = (list, repairedSection) => {
      const rows = [];
      let num = 0;
      const jobPhotoRow = (v) => {
        const p = includePhotos && v.bookedJobId ? jobPhotos[v.bookedJobId] : null;
        if (!p || !(p.before.length || p.after.length)) return "";
        const col = (arr, label) => `<div style="flex:1;min-width:0;"><div style="font-size:10px;font-weight:700;color:#374151;text-transform:uppercase;margin-bottom:4px;">${label}</div>${arr.length ? arr.map(ph => `<img src="${ph.url || ph.pending}" style="display:block;width:100%;max-width:260px;height:160px;object-fit:contain;background:#F3F4F6;border-radius:6px;border:1px solid #D1D5DB;margin-bottom:4px;" />`).join("") : '<div style="font-size:11px;color:#9CA3AF;">No photo</div>'}</div>`;
        return `
      <tr><td style="border-bottom:1px solid #E5E7EB;"></td><td colspan="3" style="padding:4px 12px 12px;border-bottom:1px solid #E5E7EB;"><div style="display:flex;gap:10px;">${col(p.before, "Before")}${col(p.after, "After")}</div></td></tr>`;
      };
      list.forEach(v => {
        const vs = inspectionVehicleStatus(data, v);
        const reps = v.repairs?.length ? v.repairs : [{ type: "—" }];
        reps.forEach((r, idx) => {
          const isNewVehicle = idx === 0;
          const carCell = isNewVehicle ? `<b>${v.reg || "—"}</b> · ${[v.make, v.model].filter(Boolean).join(" ") || "—"}${v.colour ? " · " + v.colour : ""}` : "";
          const sep = isNewVehicle && rows.length > 0 ? "border-top:2px solid #9CA3AF;" : "";
          num++;
          let last;
          if (repairedSection) last = isNewVehicle ? `<span style="font-size:11px;font-weight:700;color:#059669;">✓ Repaired${vs.date ? "<br>" + fmtDate(vs.date) : ""}</span>` : "";
          else if (r.unrepairable) last = '<span style="font-size:11px;font-weight:700;color:#DC2626;">Not repairable</span>';
          else if (vs.state === "booked") last = isNewVehicle ? `<span style="font-size:11px;font-weight:700;color:#D97706;">Booked${vs.date ? "<br>" + fmtDate(vs.date) : ""}</span>` : "";
          else last = '<span style="display:inline-block;width:16px;height:16px;border:2px solid #374151;border-radius:3px;"></span>';
          rows.push(`
      <tr>
        <td style="padding:10px 12px;${sep}border-bottom:1px solid #E5E7EB;font-size:13px;color:#6B7280;">${num}</td>
        <td style="padding:10px 12px;${sep}border-bottom:1px solid #E5E7EB;font-size:13px;color:#111827;">${carCell}</td>
        <td style="padding:10px 12px;${sep}border-bottom:1px solid #E5E7EB;font-size:12px;color:#374151;">${describeRepair(r) || r.type || "—"}${r.notes ? `<br><span style="color:#6B7280;font-style:italic;">${r.notes}</span>` : ""}${includePhotos && r.photos?.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">${r.photos.map(ph => `<img src="${ph.url || ph.pending}" style="width:150px;height:112px;object-fit:cover;border-radius:6px;border:1px solid #D1D5DB;" />`).join("")}</div>` : ""}</td>
        <td style="padding:10px 12px;${sep}border-bottom:1px solid #E5E7EB;text-align:center;">${last}</td>
      </tr>`);
        });
        if (repairedSection) { const pr = jobPhotoRow(v); if (pr) rows.push(pr); }
      });
      return rows.join("");
    };
    const table = (title, colour, list, repairedSection, emptyText) => `
  <div style="font-size:14px;font-weight:800;color:${colour};margin:18px 0 8px;">${title} (${list.length} vehicle${list.length === 1 ? "" : "s"})</div>
  <table style="width:100%;border-collapse:collapse;border:1px solid #E5E7EB;">
    <thead><tr style="background:#F9FAFB;">
      <th style="padding:10px 12px;text-align:left;font-size:11px;color:#6B7280;text-transform:uppercase;">#</th>
      <th style="padding:10px 12px;text-align:left;font-size:11px;color:#6B7280;text-transform:uppercase;">Car</th>
      <th style="padding:10px 12px;text-align:left;font-size:11px;color:#6B7280;text-transform:uppercase;">Damage</th>
      <th style="padding:10px 12px;text-align:center;font-size:11px;color:#6B7280;text-transform:uppercase;">${repairedSection ? "Status" : "Please Repair"}</th>
    </tr></thead>
    <tbody>${list.length ? buildRows(list, repairedSection) : `<tr><td colspan="4" style="padding:14px;color:#9CA3AF;font-size:13px;">${emptyText}</td></tr>`}</tbody>
  </table>`;
    const tablesHtml =
      (show !== "repaired" ? table("Still to be repaired", "#B45309", outstandingVs, false, "Nothing outstanding — every vehicle has been repaired.") : "") +
      (show !== "outstanding" ? table("Repaired", "#059669", repairedVs, true, "No vehicles repaired yet.") : "");
    const showSignOff = show !== "repaired" && outstandingVs.length > 0;

    const html = `<!DOCTYPE html>
<html><head><script>try{window.opener=null;}catch(e){}</script><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Site Inspection Report</title>
<style>
  body { margin:0; padding:0; background:#F8FAFC; font-family:Arial,sans-serif; }
  @media print { .no-print { display:none !important; } body { background:#fff; } tr { page-break-inside:avoid; } }
</style></head><body>
<div class="no-print" style="position:sticky;top:0;z-index:100;background:#1E3A5F;padding:12px 16px;display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;">
  <div style="font-size:13px;color:#93C5FD;font-weight:600;width:100%;text-align:center;">Tap Save as PDF, then attach to an email</div>
  <div style="font-size:11px;color:#FCA5A5;font-weight:700;width:100%;text-align:center;margin-top:2px;">⚠️ On a computer: in the print dialog, turn OFF "Headers and Footers" first, or your private app address gets printed at the bottom</div>
  ${PDF_SAVE_SCRIPT}<button onclick="wsSavePdf(this)" style="background:#F59E0B;color:#fff;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">💾 Save as PDF</button>
  <button onclick="window.close()" style="background:rgba(255,255,255,.15);color:#fff;border:1.5px solid rgba(255,255,255,.4);border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">✕ Close</button>
  <a href="${mailtoLink}" style="background:#fff;color:#1E3A5F;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;text-decoration:none;">✉️ Open Mail App</a>
</div>
<div style="max-width:760px;margin:0 auto;padding:24px;background:#fff;">
  <div style="display:flex;align-items:center;gap:14px;border-bottom:3px solid #F59E0B;padding-bottom:14px;margin-bottom:18px;">
    <img src="${logoUrl}" style="width:56px;height:56px;object-fit:contain;" />
    <div>
      <div style="font-size:20px;font-weight:800;color:#1E3A5F;">Windscreen Repairs (Bristol)</div>
      <div style="font-size:12px;color:#6B7280;">${addrPrefix()}07946 222246</div>
      <div style="font-size:12px;color:#6B7280;">info@windscreenrepairsbristol.co.uk</div>
    </div>
  </div>
  <div style="font-size:16px;font-weight:800;color:#1E3A5F;margin-bottom:4px;">Site Inspection Report</div>
  <div style="font-size:13px;color:#6B7280;margin-bottom:2px;">Site: <b style="color:#111827;">${cust?.company || inspection.siteName || ""}</b></div>
  <div style="font-size:13px;color:#6B7280;margin-bottom:14px;">Inspection date: ${fmtDate(inspection.date)} · Report date: ${fmtD}</div>
  <div style="font-size:13px;color:#374151;line-height:1.5;margin-bottom:16px;">${note.replace(/</g,"&lt;")}</div>
  <div style="font-size:13px;font-weight:700;color:#374151;margin-bottom:4px;">${repairedVs.length} of ${vehicles.length} vehicle(s) repaired · ${outstandingVs.length} still to repair</div>
  ${tablesHtml}
  <div style="font-size:12px;color:#9CA3AF;margin:20px 0 24px;">${vehicles.length} vehicle(s) inspected · Windscreen Repairs (Bristol)</div>
  ${showSignOff ? `<div style="border-top:1px solid #E5E7EB;padding-top:16px;">
    <div style="font-size:12px;color:#6B7280;margin-bottom:14px;">Please tick above the damage you'd like us to repair, then complete below to authorise the work.</div>
    <div style="display:flex;gap:24px;flex-wrap:wrap;margin-bottom:4px;">
      <div style="flex:1;min-width:180px;">
        <div style="font-size:11px;color:#9CA3AF;text-transform:uppercase;letter-spacing:.04em;margin-bottom:16px;">Authorised by (name)</div>
        <div style="border-bottom:1px solid #9CA3AF;height:6px;"></div>
      </div>
      <div style="flex:1;min-width:180px;">
        <div style="font-size:11px;color:#9CA3AF;text-transform:uppercase;letter-spacing:.04em;margin-bottom:16px;">Signature</div>
        <div style="border-bottom:1px solid #9CA3AF;height:6px;"></div>
      </div>
      <div style="min-width:120px;">
        <div style="font-size:11px;color:#9CA3AF;text-transform:uppercase;letter-spacing:.04em;margin-bottom:16px;">Date</div>
        <div style="border-bottom:1px solid #9CA3AF;height:6px;"></div>
      </div>
    </div>
  </div>` : ""}
</div>
</body></html>`;
    // Opens a blank tab and writes the content directly in, rather than navigating
    // to a blob: URL — a blob URL's address bar reveals the real app domain (which a
    // browser's print footer can then expose); about:blank never does.
    return html;
  }

  return (
    <Modal title="Send Report" onClose={onClose}>
      <Field label="Covering note">
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={3}
          style={{ width:"100%", padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontFamily:"inherit", fontSize:14, resize:"vertical", boxSizing:"border-box" }} />
      </Field>
      <Field label="Show on report">
        <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>
          {[["both", `Both (${prog.total})`], ["outstanding", `Still to repair (${prog.total - prog.repaired})`], ["repaired", `Repaired (${prog.repaired})`]].map(([k, label]) => (
            <button key={k} onClick={() => setShow(k)} style={{ padding:"8px 12px", borderRadius:99, border:"none", cursor:"pointer", fontFamily:"inherit", fontSize:13, fontWeight:600, background: show === k ? "#1E3A5F" : "#F3F4F6", color: show === k ? "#fff" : "#374151" }}>{label}</button>
          ))}
        </div>
      </Field>
      {photoCount > 0 && (
        <label style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", background:"#F8FAFC", border:"1px solid #E5E7EB", borderRadius:8, marginBottom:12, cursor:"pointer" }}>
          <input type="checkbox" checked={includePhotos} onChange={e => setIncludePhotos(e.target.checked)} style={{ width:18, height:18 }} />
          <span style={{ fontSize:14, fontWeight:600, color:"#111827" }}>📷 Include photos ({photoCount})</span>
        </label>
      )}
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 14px" }}>Vehicles still to repair get a blank tick box (or "Booked" if a job's already in), and repaired ones show the date they were done. Nothing gets booked from here.</p>
      <Btn onClick={openReportWindow} style={{ width:"100%", justifyContent:"center" }}>
        📄 View / Email Report
      </Btn>
      <p style={{ fontSize:11, color:"#9CA3AF", marginTop:8, textAlign:"center" }}>Opens in a new tab — tap "Save as PDF" then attach it to an email. You can send this as many times as you need.</p>
    </Modal>
  );
}

// Damage photos taken on a site inspection, copied for the job it gets booked into. Photos
// already in the cloud share the same file (marked fromInspection so deleting the job's copy
// never deletes the inspection's photo); ones still waiting for signal get their own upload.
function inspectionPhotosFor(v) {
  return (v?.repairs || []).flatMap(r => r.photos || []).map(p =>
    p.url ? { id: uid(), url: p.url, path: p.path, fromInspection: true, inspPhotoId: p.id } : p.pending ? { id: uid(), pending: p.pending, inspPhotoId: p.id } : null
  ).filter(Boolean);
}
function inspectionVehicleForJob(data, jobId) {
  for (const insp of data.inspections || []) {
    const v = (insp.vehicles || []).find(x => x.bookedJobId === jobId);
    if (v) return v;
  }
  return null;
}

// Any job still waiting to be done ("Booked") for this reg — used to stop the same vehicle
// being booked in twice by accident.
function openJobsForReg(data, reg, excludeJobId) {
  const n = normReg(reg);
  if (n.length < 2 || /^PENDING/.test(n)) return [];
  const vehIds = new Set((data.vehicles || []).filter(v => normReg(v.reg) === n).map(v => v.id));
  return (data.jobs || []).filter(j => j.id !== excludeJobId && j.status === "Booked" && vehIds.has(j.vehicleId));
}
const describeOpenJob = (data, j) => { const c = data.customers.find(x => x.id === j.customerId); return `${fmtDate(j.date)}${c ? " for " + (c.company || c.companyContact) : ""}`; };

// Booking modal — once the customer has told you which vehicles to repair, use this to create the jobs
function BookVehiclesModal({ data, inspection, onClose }) {
  const [selected, setSelected] = useState(() => {
    const s = {}; (inspection.vehicles||[]).forEach(v => { s[v.id] = !v.bookedJobId; }); return s;
  });
  const liveBooking = v => v.bookedJobId && data.jobs.some(j => j.id === v.bookedJobId);
  const [bookDate, setBookDate] = useState(todayISO());
  const toggle = (id) => setSelected(s => ({ ...s, [id]: !s[id] }));
  const count = (inspection.vehicles||[]).filter(v => selected[v.id] && !liveBooking(v)).length;

  // Saves records only — deliberately never opens a popup, so it's never blocked
  // and the page reload it triggers can't interfere with a report tab.
  async function bookSelected() {
    // Never book a vehicle that's already booked from this inspection, or the same reg twice
    const seen = new Set();
    const chosen = (inspection.vehicles||[]).filter(v => {
      if (!selected[v.id] || liveBooking(v)) return false;
      const n = normReg(v.reg);
      if (n && seen.has(n)) return false;
      seen.add(n); return true;
    });
    if (chosen.length === 0) return;
    const clashes = chosen.map(v => ({ v, open: openJobsForReg(data, v.reg) })).filter(x => x.open.length);
    if (clashes.length && !window.confirm(
      `Already booked in:\n\n${clashes.map(x => `• ${x.v.reg} — ${x.open.map(j => describeOpenJob(data, j)).join(", ")}`).join("\n")}\n\nBook ${clashes.length === 1 ? "it" : "them"} again anyway?\n(Cancel to go back and untick ${clashes.length === 1 ? "it" : "them"}.)`)) return;

    let customers = [...data.customers];
    let vehicles  = [...data.vehicles];
    let jobs      = [...data.jobs];
    let custId = inspection.customerId;

    // Create the customer record if this was a "new site" inspection with no existing customer yet
    if (!custId) {
      custId = uid();
      customers.push({
        id: custId,
        company: inspection.siteName || "",
        companyContact: inspection.contactName || "",
        phone: inspection.contactPhone || "",
        email: inspection.contactEmail || "",
        address1: inspection.address || "",
        custType: "Trade",
        contacts: [],
      });
    }

    const updatedInspVehicles = (inspection.vehicles||[]).map(v => ({ ...v }));

    chosen.forEach(v => {
      let vehRec = vehicles.find(x => x.customerId === custId && (x.reg||"").toUpperCase() === (v.reg||"").toUpperCase());
      if (!vehRec) {
        vehRec = { id: uid(), customerId: custId, make: v.make || "", model: v.model || "", reg: (v.reg||"").toUpperCase() };
        vehicles.push(vehRec);
      }
      const job = {
        id: uid(),
        customerId: custId,
        vehicleId: vehRec.id,
        driverName: inspection.contactName || "",
        date: bookDate,
        jobType: "Repair",
        repairs: v.repairs || [],
        damageType: v.repairs?.[0]?.type || "",
        damageSide: v.repairs?.[0]?.side || "",
        damagePosition: v.repairs?.[0]?.position || "",
        status: "Booked",
        notes: [v.colour ? `Colour: ${v.colour}` : "", `Booked from site inspection${inspection.date ? " on " + fmtDate(inspection.date) : ""}.`].filter(Boolean).join(" — "),
        paymentType: "Private",
        photosBefore: inspectionPhotosFor(v), photosAfter: [],
        createdAt: todayISO(),
      };
      jobs.push(job);

      const idx = updatedInspVehicles.findIndex(x => x.id === v.id);
      if (idx > -1) updatedInspVehicles[idx] = { ...updatedInspVehicles[idx], bookedJobId: job.id, bookedVehicleId: vehRec.id };
    });

    const inspections = data.inspections.map(i => i.id === inspection.id ? { ...i, customerId: custId, vehicles: updatedInspVehicles } : i);

    try {
      await saveAndReload({ ...data, customers, vehicles, jobs, inspections });
    } catch (e) {
      alert("Save failed: " + (e?.message || e));
    }
  }

  const blocked = getTimeOffFor(bookDate, data.timeOff);

  return (
    <Modal title="Book Vehicles In" onClose={onClose}>
      <Field label="Date to book the job for"><Input type="date" value={bookDate} onChange={setBookDate} /></Field>
      {blocked && (
        <p style={{ fontSize:13, color:"#B45309", background:"#FFFBEB", border:"1px solid #FDE68A", borderRadius:8, padding:"10px 12px", margin:"0 0 14px" }}>
          ⚠️ You've marked yourself unavailable on this date{blocked.reason ? ` — ${blocked.reason}` : ""} ({fmtDate(blocked.startDate)}{blocked.startDate !== blocked.endDate ? ` – ${fmtDate(blocked.endDate)}` : ""}). You can still book this job if needed.
        </p>
      )}
      <div style={{ fontSize:12, fontWeight:700, color:"#6B7280", margin:"0 0 8px", textTransform:"uppercase", letterSpacing:"0.05em" }}>Tick the vehicles the customer has confirmed</div>
      {(inspection.vehicles||[]).map(v => (
        <label key={v.id} style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:6, cursor:"pointer", background: selected[v.id] ? "#EFF6FF" : "#fff" }}>
          <input type="checkbox" checked={!!selected[v.id] && !liveBooking(v)} disabled={liveBooking(v)} onChange={() => toggle(v.id)} style={{ width:18, height:18 }} />
          <div style={{ flex:1 }}>
            <div style={{ fontWeight:700, fontSize:14, color:"#111827" }}>{v.reg || "No reg"}</div>
            <div style={{ fontSize:13, color:"#6B7280" }}>{[v.make, v.model, v.colour].filter(Boolean).join(" · ") || "—"}</div>
            <div style={{ fontSize:12, color:"#9CA3AF" }}>{(v.repairs||[]).map(describeRepair).filter(Boolean).join("; ")}</div>
          </div>
          {v.bookedJobId && <span style={{ fontSize:10, fontWeight:700, color:"#059669", background:"#ECFDF5", padding:"3px 8px", borderRadius:6 }}>ALREADY BOOKED</span>}
        </label>
      ))}
      <Btn onClick={bookSelected} disabled={count===0} style={{ width:"100%", justifyContent:"center", marginTop:10 }}>
        ✅ Book {count} Vehicle{count===1?"":"s"} In
      </Btn>
      <p style={{ fontSize:11, color:"#9CA3AF", marginTop:8, textAlign:"center" }}>Creates a job for each ticked vehicle on the date above.</p>
    </Modal>
  );
}

// Detail screen for one inspection — add more vehicles later, generate the report, book vehicles in
function InspectionDetail({ data, id, setView, from }) {
  const inspection = (data.inspections||[]).find(i => i.id === id);
  const [showVehicleForm, setShowVehicleForm] = useState(false);
  const [editingVehicle, setEditingVehicle]   = useState(null);
  const [showReport, setShowReport]           = useState(false);
  const [showBooking, setShowBooking]         = useState(false);
  const [showEditBooking, setShowEditBooking] = useState(false);
  if (!inspection) return <p>Not found</p>;

  const customer = inspection.customerId ? data.customers.find(c => c.id === inspection.customerId) : null;
  const displayName = customer ? (customer.company || customer.companyContact) : inspection.siteName;

  async function saveVehicleList(vehicles) {
    const inspections = data.inspections.map(i => i.id === id ? { ...i, vehicles } : i);
    try {
      await saveAndReload({ ...data, inspections });
    } catch (e) {
      alert("Save failed: " + (e?.message || e));
    }
  }
  function addVehicle(v) { saveVehicleList([...(inspection.vehicles||[]), v]); }
  function updateVehicle(v) { saveVehicleList((inspection.vehicles||[]).map(x => x.id === v.id ? v : x)); }
  function removeVehicle(vid) {
    if (!window.confirm("Remove this vehicle from the inspection?")) return;
    saveVehicleList((inspection.vehicles||[]).filter(x => x.id !== vid));
  }

  async function deleteInspection() {
    if (!window.confirm("Delete this inspection? This won't delete any jobs already booked from it.")) return;
    try { await deleteRecord("inspections", id); } catch (e) { alert("Delete failed: " + (e?.message||e)); return; }
    addTombstone(id);
    removeSig(id);
    const d = loadData();
    localStorage.setItem(DB_KEY, JSON.stringify({ ...d, inspections: (d.inspections||[]).filter(i => i.id !== id) }));
    window.location.reload();
  }

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView(from || { screen:"inspections" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <Card>
        <div style={{ fontWeight:800, fontSize:20, color:"#1E3A5F" }}>{displayName || "Site Inspection"}</div>
        <div style={{ display:"flex", alignItems:"center", gap:8, marginTop:4, flexWrap:"wrap" }}>
          <div style={{ fontSize:14, color:"#374151", fontWeight:600 }}>📅 {fmtDate(inspection.date)}{inspection.time ? ` · ${inspection.time}` : ""}</div>
          {inspection.date >= todayISO() && (inspection.vehicles||[]).length === 0 && <span style={{ fontSize:10, fontWeight:700, color:"#1E3A5F", background:"#EFF6FF", padding:"3px 8px", borderRadius:6 }}>{inspection.date === todayISO() ? "TODAY" : "BOOKED"}</span>}
        </div>
        {customer && (customer.phone || customer.town) && <div style={{ fontSize:13, color:"#6B7280", marginTop:4 }}>{[customer.town, customer.phone].filter(Boolean).join(" · ")}</div>}
        {!customer && inspection.contactName && <div style={{ fontSize:13, color:"#6B7280", marginTop:4 }}>Contact: {inspection.contactName}</div>}
        {!customer && inspection.contactPhone && <div style={{ fontSize:13, color:"#6B7280" }}>{inspection.contactPhone}</div>}
        {!customer && inspection.contactEmail && <div style={{ fontSize:13, color:"#6B7280" }}>{inspection.contactEmail}</div>}
        {!customer && inspection.address && <div style={{ fontSize:13, color:"#6B7280" }}>{inspection.address}</div>}
        {inspection.notes && <div style={{ fontSize:13, color:"#9CA3AF", marginTop:6 }}>{inspection.notes}</div>}
        {(inspection.vehicles||[]).length > 0 && (() => {
          const vehicles = inspection.vehicles;
          const bookedCount = vehicles.filter(v => v.bookedJobId).length;
          const repairedCount = vehicles.filter(v => v.bookedJobId && ["Complete","Invoiced","Paid"].includes(data.jobs.find(j => j.id === v.bookedJobId)?.status)).length;
          return (
            <div style={{ fontSize:13, fontWeight:600, marginTop:8, color: repairedCount===vehicles.length ? "#059669" : bookedCount>0 ? "#D97706" : "#9CA3AF" }}>
              {repairedCount===vehicles.length ? "✅ All vehicles repaired" : `${repairedCount} repaired · ${bookedCount-repairedCount} booked, not yet done · ${vehicles.length-bookedCount} not yet booked`}
            </div>
          );
        })()}
        <div style={{ display:"flex", gap:8, marginTop:12, flexWrap:"wrap" }}>
          <Btn size="sm" variant="ghost" onClick={() => setShowEditBooking(true)}>✏️ Date / Time</Btn>
          <Btn size="sm" variant="ghost" onClick={() => addInspectionToCalendar(inspection, customer)}>📅 Add to Calendar</Btn>
          <Btn size="sm" onClick={() => setShowReport(true)} disabled={(inspection.vehicles||[]).length===0}>📄 Send Report</Btn>
          <Btn size="sm" variant="ghost" onClick={() => setShowBooking(true)} disabled={(inspection.vehicles||[]).length===0}>✅ Book Vehicles In</Btn>
          <Btn size="sm" variant="danger" onClick={deleteInspection}><Icon name="trash" size={13} /> Delete</Btn>
        </div>
      </Card>

      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", margin:"16px 0 8px" }}>
        <h3 style={{ margin:0, fontSize:14, fontWeight:700, color:"#374151", textTransform:"uppercase", letterSpacing:"0.05em" }}>Vehicles ({(inspection.vehicles||[]).length})</h3>
        <Btn size="sm" onClick={() => { setEditingVehicle(null); setShowVehicleForm(true); }}><Icon name="plus" size={13} /> Add</Btn>
      </div>
      {(inspection.vehicles||[]).length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No vehicles added yet</p>}
      {(inspection.vehicles||[]).map(v => {
        const linkedJob = v.bookedJobId ? data.jobs.find(j => j.id === v.bookedJobId) : null;
        return (
        <Card key={v.id}>
          <div onClick={() => { setEditingVehicle(v); setShowVehicleForm(true); }} style={{ cursor:"pointer" }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start" }}>
              <div>
                <div style={{ fontWeight:700, fontSize:14, color:"#111827" }}>{v.reg}</div>
                <div style={{ fontSize:13, color:"#6B7280" }}>{[v.make, v.model, v.colour].filter(Boolean).join(" · ") || "—"}</div>
              </div>
              {linkedJob ? <StatusBadge status={linkedJob.status} /> : v.bookedJobId ? <span style={{ fontSize:10, fontWeight:700, color:"#9CA3AF", background:"#F3F4F6", padding:"3px 8px", borderRadius:6 }}>JOB DELETED</span> : <span style={{ fontSize:10, fontWeight:700, color:"#9CA3AF", background:"#F3F4F6", padding:"3px 8px", borderRadius:6 }}>NOT BOOKED</span>}
            </div>
            <div style={{ display:"flex", gap:6, flexWrap:"wrap", marginTop:8 }}>
              {(v.repairs||[]).map(r => (
                <span key={r.id} style={{ fontSize:11, fontWeight:600, color:"#92400E", background:"#FEF3C7", padding:"3px 8px", borderRadius:6 }}>{describeRepair(r) || r.type}{r.photos?.length ? ` · 📷${r.photos.length}` : ""}</span>
              ))}
            </div>
            {(v.repairs||[]).some(r => r.photos?.length) && (
              <div style={{ display:"flex", gap:6, flexWrap:"wrap", marginTop:8 }}>
                {(v.repairs||[]).flatMap(r => (r.photos || []).map(ph => (
                  <img key={ph.id} src={ph.url || ph.pending} alt="damage" style={{ width:64, height:64, objectFit:"cover", borderRadius:6, border:"1.5px solid #E5E7EB" }} />
                )))}
              </div>
            )}
          </div>
          <div style={{ display:"flex", gap:8, marginTop:8 }}>
            {linkedJob && <Btn size="sm" variant="ghost" onClick={() => setView({ screen:"jobDetail", id:linkedJob.id })}>View Job</Btn>}
            <Btn size="sm" variant="danger" onClick={() => removeVehicle(v.id)}><Icon name="trash" size={12} /> Remove</Btn>
          </div>
        </Card>
        );
      })}

      {showVehicleForm && (
        <InspectionVehicleForm
          data={data}
          editVehicle={editingVehicle}
          onSave={(v) => editingVehicle ? updateVehicle(v) : addVehicle(v)}
          onClose={() => setShowVehicleForm(false)}
        />
      )}
      {showReport && <SendReportModal data={data} inspection={inspection} onClose={() => setShowReport(false)} />}
      {showBooking && <BookVehiclesModal data={data} inspection={inspection} onClose={() => setShowBooking(false)} />}
      {showEditBooking && <EditInspectionBookingModal data={data} inspection={inspection} onClose={() => setShowEditBooking(false)} />}
    </div>
  );
}

// Change when a site inspection is booked for (date, time, notes)
function EditInspectionBookingModal({ data, inspection, onClose }) {
  const [date, setDate]   = useState(inspection.date || todayISO());
  const [time, setTime]   = useState(inspection.time || "");
  const [notes, setNotes] = useState(inspection.notes || "");
  async function save() {
    const inspections = (data.inspections || []).map(i => i.id === inspection.id ? { ...i, date, time, notes } : i);
    try { await saveAndReload({ ...data, inspections }, { screen:"inspectionDetail", id: inspection.id }); }
    catch (e) { alert("Save failed: " + (e?.message || e)); }
  }
  const blocked = getTimeOffFor(date, data.timeOff, time);
  return (
    <Modal title="Inspection Date & Time" onClose={onClose}>
      <div style={{ display:"flex", gap:10 }}>
        <div style={{ flex:1 }}><Field label="Date"><Input type="date" value={date} onChange={setDate} /></Field></div>
        <div style={{ flex:1 }}><Field label="Time"><Input type="time" value={time} onChange={setTime} /></Field></div>
      </div>
      {blocked && <p style={{ fontSize:12, color:"#B45309", background:"#FFFBEB", border:"1px solid #FDE68A", borderRadius:8, padding:"8px 10px", margin:"-4px 0 10px" }}>🏖️ You've marked yourself unavailable then{blocked.reason ? ` — ${blocked.reason}` : ""}</p>}
      <Field label="Notes"><Input value={notes} onChange={setNotes} placeholder="Any notes…" /></Field>
      <Btn onClick={save} disabled={!date} style={{ width:"100%", justifyContent:"center", marginTop:8 }}>💾 Save</Btn>
    </Modal>
  );
}

// Add a booked site inspection to the phone's own calendar (.ics), like jobs
function addInspectionToCalendar(insp, customer) {
  if (!insp.date) { alert("Inspection has no date set."); return; }
  const [y, m, d] = insp.date.split("-").map(Number);
  const [h, min]  = insp.time ? insp.time.split(":").map(Number) : [9, 0];
  const start = new Date(y, m - 1, d, h, min, 0);
  const end   = new Date(start.getTime() + 60 * 60 * 1000);
  const pad = n => String(n).padStart(2, "0");
  const icsDate = dt => `${dt.getFullYear()}${pad(dt.getMonth()+1)}${pad(dt.getDate())}T${pad(dt.getHours())}${pad(dt.getMinutes())}00`;
  const name = customer ? (customer.company || customer.companyContact || "Customer") : (insp.siteName || "Site");
  const address = customer
    ? [customer.address1, customer.address2, customer.town, customer.postcode].filter(Boolean).join(", ")
    : (insp.address || "");
  const postcode = customer ? (customer.postcode || "").trim().toUpperCase() : "";
  const contact = customer ? "" : [insp.contactName, insp.contactPhone].filter(Boolean).join(" · ");
  const notes = [
    contact ? `Contact: ${contact}` : "",
    address ? `Address: ${address}` : "",
    insp.notes ? `Notes: ${insp.notes}` : "",
  ].filter(Boolean).join("\\n");
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Windscreen Repairs Bristol//CRM//EN",
    "BEGIN:VEVENT",
    `UID:${insp.id}@windscreen-crm`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:Site Inspection — ${name}`,
    (postcode || address) ? `LOCATION:${postcode || address}` : "",
    notes ? `DESCRIPTION:${notes}` : "",
    "BEGIN:VALARM", "TRIGGER:-PT1H", "ACTION:DISPLAY", `DESCRIPTION:Site Inspection — ${name}`, "END:VALARM",
    "END:VEVENT", "END:VCALENDAR",
  ].filter(Boolean).join("\r\n");
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  a.href     = url;
  a.download = `inspection-${insp.date}-${name.replace(/\s+/g, "-")}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── Jobs List ─────────────────────────────────────────────────────────────────
function JobsList({ data, setView, initialFilter }) {
  const [filter, setFilter] = useState(initialFilter || "Open");

  // Find which job ids have an invoice, and which are unpaid/overdue
  const invoiceByJob = {};
  (data.invoices || []).forEach(inv => { jobIdsForInvoice(inv).forEach(jid => { invoiceByJob[jid] = inv; }); });
  const oneMonthAgo = (() => { const d = new Date(); d.setMonth(d.getMonth()-1); return d.toISOString().split("T")[0]; })();
  const isUnpaid = (j) => { const inv = invoiceByJob[j.id]; return inv && !inv.paid; };
  const isOverdue = (j) => {
    const inv = invoiceByJob[j.id];
    if (!inv || inv.paid) return false;
    const dateRef = (j.date || inv.createdAt || "");
    return dateRef && dateRef < oneMonthAgo;
  };
  const anyOverdue = data.jobs.some(isOverdue);
  const toInvoiceCount = data.jobs.filter(j => j.status === "Complete" && !invoiceByJob[j.id] && !j.noCharge).length;

  const filtered = data.jobs.filter(j => {
    if (filter==="Today")    return j.date === todayISO();
    if (filter==="Open")     return j.status === "Booked";        // still to do
    if (filter==="Unpaid")   return isUnpaid(j);                  // invoiced but not paid
    if (filter==="To Invoice") return j.status === "Complete" && !invoiceByJob[j.id] && !j.noCharge;
    return true;
  }).sort((a,b) => {
    // Open/Today are "what's coming up" lists — soonest first. Unpaid/To Invoice/All
    // read more like a history log, so those stay most-recent-first as before.
    const soonestFirst = filter === "Open" || filter === "Today";
    const dateCompare = soonestFirst ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date);
    if (dateCompare !== 0) return dateCompare;
    // Same date — earliest job time first; jobs with no time set sink to the bottom
    if (!a.jobTime && !b.jobTime) return 0;
    if (!a.jobTime) return 1;
    if (!b.jobTime) return -1;
    return a.jobTime.localeCompare(b.jobTime);
  });
  // Site inspections join the Today and Open lists, mixed in by date and time
  const listInsps = filter === "Today" ? todaysInspections(data, todayISO())
                  : filter === "Open"  ? (data.inspections || []).filter(i => inspectionIsDue(data, i))
                  : [];
  const soonestFirst = filter === "Open" || filter === "Today";
  const jobItems = listInsps.length ? mixJobsAndInspections(filtered, listInsps, !soonestFirst) : filtered.map(j => ({ kind:"job", id:j.id, job:j }));

  return (
    <div>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
        <h2 style={{ margin:0, fontSize:20, fontWeight:800, color:"#1E3A5F" }}>Jobs</h2>
        <div style={{ display:"flex", gap:8 }}>
          <Btn size="sm" variant="ghost" onClick={() => setView({ screen:"newInspection" })}>🔍 Inspection</Btn>
          <Btn size="sm" onClick={() => setView({ screen:"newJob" })}><Icon name="plus" size={14} /> New</Btn>
        </div>
      </div>
      {anyOverdue && (
        <div style={{ background:"#DC2626", color:"#fff", borderRadius:10, padding:"10px 14px", marginBottom:12, fontSize:14, fontWeight:700 }}>
          ⚠️ You have unpaid invoices over 1 month overdue
        </div>
      )}
      <div style={{ display:"flex", background:"#F1F3F5", borderRadius:12, padding:4, marginBottom:16, overflowX:"auto" }}>
        {["Today","Open","To Invoice","Unpaid","All"].map(f => {
          const active = filter===f;
          const red = f==="Unpaid" && anyOverdue;
          return (
            <button key={f} onClick={() => setFilter(f)}
              style={{
                flex:1, minWidth:"fit-content", whiteSpace:"nowrap",
                padding:"9px 14px", borderRadius:9, border:"none", cursor:"pointer",
                fontSize:14, fontWeight:active?700:600, fontFamily:"inherit",
                background: active ? (red ? "#DC2626" : "#1E3A5F") : "transparent",
                color: active ? "#fff" : (red ? "#DC2626" : "#6B7280"),
                boxShadow: active ? "0 1px 3px rgba(0,0,0,.15)" : "none",
                transition:"background .12s",
              }}>
              {f}{f==="To Invoice" && toInvoiceCount > 0 ? ` (${toInvoiceCount})` : ""}
            </button>
          );
        })}
      </div>
      {jobItems.length === 0 && <p style={{ color:"#9CA3AF", textAlign:"center", fontSize:14 }}>No jobs found</p>}
      {jobItems.map(it => {
        if (it.kind === "insp") return <InspectionJobCard key={it.id} data={data} insp={it.insp} showDate={filter !== "Today"} onOpen={() => setView({ screen:"inspectionDetail", id: it.id, from:{ screen:"jobs", filter } })} />;
        const job = it.job;
        const cust = data.customers.find(c => c.id === job.customerId);
        const veh  = data.vehicles.find(v => v.id === job.vehicleId);
        const repCount = job.repairs?.length ? job.repairs.length : (job.damageType ? 1 : 0);
        return (
          <Card key={job.id} onClick={() => setView({ screen:"jobDetail", id:job.id })}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start" }}>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
                  <div style={{ fontWeight:700, fontSize:15, color:"#111827" }}>{cust?.company || cust?.companyContact || job.driverName || "No Company"}</div>
                  {cust?.onStop && <span style={{ background:"#DC2626", color:"#fff", fontSize:10, fontWeight:700, padding:"2px 7px", borderRadius:6, letterSpacing:"0.03em" }}>ON STOP</span>}
                  {isOverdue(job) ? <span style={{ background:"#DC2626", color:"#fff", fontSize:10, fontWeight:700, padding:"2px 7px", borderRadius:6 }}>OVERDUE</span> : isUnpaid(job) ? <span style={{ background:"#FEF3C7", color:"#92400E", fontSize:10, fontWeight:700, padding:"2px 7px", borderRadius:6 }}>UNPAID</span> : null}
                </div>
                {job.driverName && cust?.company && <div style={{ fontSize:13, color:"#374151", fontWeight:600 }}>Driver: {job.driverName}</div>}
                <div style={{ fontSize:13, color:"#6B7280", marginTop:2 }}>{veh ? `${veh.make} ${veh.model} · ${veh.reg}` : "No vehicle"}{repCount > 0 ? ` · ${repCount} repair${repCount === 1 ? "" : "s"}` : ""}</div>
                <div style={{ fontSize:13, color:"#6B7280" }}>{fmtDate(job.date)}{job.jobTime ? ` · ${job.jobTime}` : ""}</div>
                {job.locAddress1 && <div style={{ fontSize:12, color:"#9CA3AF", marginTop:2 }}>📍 {[job.locAddress1, job.locTown, job.locPostcode].filter(Boolean).join(", ")}</div>}
                {(job.photosBefore?.length > 0 || job.photosAfter?.length > 0) && <div style={{ fontSize:11, color:"#6B7280", marginTop:3 }}>📷 {(job.photosBefore?.length||0)} before · {(job.photosAfter?.length||0)} after</div>}
              </div>
              <div style={{ display:"flex", flexDirection:"column", alignItems:"flex-end", gap:4 }}>
                {job.noCharge && <span style={{ background:"#FFFBEB", color:"#92400E", border:"1px solid #FDE68A", fontSize:10, fontWeight:700, padding:"2px 7px", borderRadius:6, letterSpacing:"0.03em" }}>NO CHARGE</span>}
                <StatusBadge status={job.status} />
              </div>
            </div>
          </Card>
        );
      })}
    </div>
  );
}

// ── Photo Uploader ────────────────────────────────────────────────────────────
// stamp (optional): text burned into the bottom-left of the photo, e.g. "AB12 CDE · 18/11/2026",
// so the picture still shows which car and when if it's forwarded on.
function resizeImage(file, maxW = 800, stamp = "") {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width);
        const canvas = document.createElement("canvas");
        canvas.width  = img.width  * scale;
        canvas.height = img.height * scale;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        if (stamp) {
          const size = Math.max(16, Math.round(Math.min(canvas.width, canvas.height) * 0.055));
          ctx.font = `bold ${size}px Arial, Helvetica, sans-serif`;
          const pad = Math.round(size * 0.45);
          const textW = ctx.measureText(stamp).width;
          const boxH = size + pad * 2;
          const x = Math.round(size * 0.5), y = canvas.height - boxH - Math.round(size * 0.5);
          ctx.fillStyle = "rgba(0,0,0,0.55)";
          ctx.fillRect(x, y, textW + pad * 2, boxH);
          ctx.fillStyle = "#FFFFFF";
          ctx.textBaseline = "middle";
          ctx.fillText(stamp, x + pad, y + boxH / 2);
        }
        resolve(canvas.toDataURL("image/jpeg", 0.6));
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function PhotoUploader({ label, photos = [], onChange, jobId, stampReg }) {
  const [loading, setLoading] = useState(false);

  async function handleFiles(e) {
    const files = Array.from(e.target.files);
    if (!files.length) return;
    setLoading(true);
    try {
      const newPhotos = [];
      for (const file of files) {
        const stamp = [stampReg ? String(stampReg).toUpperCase() : "", new Date().toLocaleDateString("en-GB")].filter(Boolean).join(" · ");
        const dataUrl = await resizeImage(file, 800, stamp);
        const photoId = uid();
        // If clearly offline, save as pending immediately — no waiting, no risk of loss
        if (!navigator.onLine) {
          newPhotos.push({ id: photoId, pending: dataUrl, jobId: jobId || "unassigned" });
          continue;
        }
        // Otherwise try to upload to cloud storage immediately
        try {
          const { url, path } = await uploadPhoto(dataUrl, jobId || "unassigned");
          newPhotos.push({ id: photoId, url, path });
        } catch (err) {
          // No signal / upload failed — keep locally, mark pending for later upload
          newPhotos.push({ id: photoId, pending: dataUrl, jobId: jobId || "unassigned" });
        }
      }
      onChange([...photos, ...newPhotos]);
    } finally {
      setLoading(false);
      e.target.value = "";
    }
  }

  async function remove(photo) {
    if (!window.confirm("Delete this photo?\n\nIt will be removed permanently and can't be got back.")) return;
    // A photo copied from a site inspection shares its file with the inspection — only
    // remove it from this job, never delete the file itself.
    if (photo.path && !photo.fromInspection) { deletePhoto(photo.path).catch(() => {}); }
    onChange(photos.filter(p => p.id !== photo.id));
  }

  const photoSrc = p => p.url || p.pending; // show uploaded URL or local pending image

  return (
    <div style={{ marginBottom: 14 }}>
      <label style={{ display:"block", fontSize:12, fontWeight:600, color:"#6B7280", marginBottom:6, textTransform:"uppercase", letterSpacing:"0.05em" }}>{label}</label>
      <div style={{ display:"flex", flexWrap:"wrap", gap:8, marginBottom:8 }}>
        {photos.map(p => (
          <div key={p.id} style={{ position:"relative", width:80, height:80 }}>
            <img src={photoSrc(p)} alt="job" style={{ width:80, height:80, objectFit:"cover", borderRadius:8, border:"1.5px solid #E5E7EB" }} />
            {p.pending && <div style={{ position:"absolute", bottom:2, left:2, background:"rgba(245,158,11,.9)", color:"#fff", fontSize:8, fontWeight:700, padding:"1px 4px", borderRadius:4 }}>PENDING</div>}
            <button onClick={() => remove(p)} style={{ position:"absolute", top:-6, right:-6, background:"#EF4444", border:"none", borderRadius:"50%", width:20, height:20, color:"#fff", fontSize:12, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", lineHeight:1 }}>×</button>
          </div>
        ))}
        <label style={{ width:80, height:80, border:`2px dashed ${loading ? "#93C5FD" : "#D1D5DB"}`, borderRadius:8, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", cursor:"pointer", color: loading ? "#3B82F6" : "#9CA3AF", fontSize:11, fontWeight:600, gap:4, background: loading ? "#EFF6FF" : "transparent" }}>
          <span style={{ fontSize:24, lineHeight:1 }}>{loading ? "⏳" : "📷"}</span>
          {loading ? "Uploading…" : "Add"}
          <input type="file" accept="image/*" capture="environment" multiple onChange={handleFiles} style={{ display:"none" }} disabled={loading} />
        </label>
      </div>
    </div>
  );
}

// ── Photo Viewer ──────────────────────────────────────────────────────────────
function PhotoViewer({ label, photos = [] }) {
  const [lightbox, setLightbox] = useState(null);
  if (photos.length === 0) return null;
  const src = p => p.url || p.pending;
  return (
    <div style={{ marginBottom:14 }}>
      <div style={{ fontSize:12, fontWeight:600, color:"#6B7280", marginBottom:6, textTransform:"uppercase", letterSpacing:"0.05em" }}>{label} ({photos.length})</div>
      <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
        {photos.map(p => (
          <img key={p.id} src={src(p)} alt="job" onClick={() => setLightbox(src(p))}
            style={{ width:80, height:80, objectFit:"cover", borderRadius:8, border:"1.5px solid #E5E7EB", cursor:"pointer" }} />
        ))}
      </div>
      {lightbox && (
        <div onClick={() => setLightbox(null)} style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.9)", zIndex:300, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <img src={lightbox} alt="full" style={{ maxWidth:"100%", maxHeight:"100%", borderRadius:8 }} />
        </div>
      )}
    </div>
  );
}
function LocationPopup({ customerId, data, initial, onSave, onClose }) {
  const [addr1,     setAddr1]     = useState(initial?.locAddress1  || "");
  const [addr2,     setAddr2]     = useState(initial?.locAddress2  || "");
  const [town,      setTown]      = useState(initial?.locTown      || "");
  const [county,    setCounty]    = useState(initial?.locCounty    || "");
  const [postcode,  setPostcode]  = useState(initial?.locPostcode  || "");

  function useCustomer() {
    const cust = data.customers.find(c => c.id === customerId);
    if (!cust) return;
    setAddr1(cust.address1 || "");
    setAddr2(cust.address2 || "");
    setTown(cust.town || "");
    setCounty(cust.county || "");
    setPostcode(cust.postcode || "");
  }

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.6)", zIndex:200, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
      <div style={{ background:"#fff", borderRadius:16, width:"100%", maxWidth:400, padding:20 }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
          <h3 style={{ margin:0, fontSize:16, fontWeight:700, color:"#111827" }}>Job Location</h3>
          <button onClick={onClose} style={{ background:"#F3F4F6", border:"none", borderRadius:99, width:30, height:30, cursor:"pointer", fontSize:16, color:"#6B7280" }}>×</button>
        </div>
        {customerId && (
          <button onClick={useCustomer} style={{ width:"100%", marginBottom:14, fontSize:13, color:"#2563EB", background:"#EFF6FF", border:"1px solid #BFDBFE", borderRadius:8, padding:"8px 12px", cursor:"pointer", fontFamily:"inherit", fontWeight:600, textAlign:"left" }}>
            📍 Use customer's address
          </button>
        )}
        <Field label="Address Line 1"><Input value={addr1} onChange={setAddr1} placeholder="12 High Street" /></Field>
        <Field label="Address Line 2"><Input value={addr2} onChange={setAddr2} placeholder="Clifton" /></Field>
        <Field label="Town / City"><Input value={town} onChange={setTown} placeholder="Bristol" /></Field>
        <Field label="County"><Input value={county} onChange={setCounty} placeholder="Avon" /></Field>
        <Field label="Postcode"><Input value={postcode} onChange={setPostcode} placeholder="BS1 1AA" /></Field>
        <Btn onClick={() => onSave({ locAddress1:addr1, locAddress2:addr2, locTown:town, locCounty:county, locPostcode:postcode })} style={{ width:"100%", justifyContent:"center", marginTop:4 }}>
          Save Location
        </Btn>
      </div>
    </div>
  );
}

// ── Job Form ──────────────────────────────────────────────────────────────────
function JobForm({ data, onClose, editJob, prefill }) {
  const [customerId,    setCustomerId]    = useState(editJob?.customerId    || prefill?.customerId || "");
  const [custSearch,    setCustSearch]    = useState("");
  const [custDropOpen,  setCustDropOpen]  = useState(false);
  const [driverName,    setDriverName]    = useState(editJob?.driverName    || "");
  const [driverPhone,   setDriverPhone]   = useState(editJob?.driverPhone   || "");
  const [contactName,   setContactName]   = useState(editJob?.contactName   || "");
  const [vehicleId,     setVehicleId]     = useState(editJob?.vehicleId     || prefill?.vehicleId || "");
  const [date,          setDate]          = useState(editJob?.date          || todayISO());
  const [jobTime,       setJobTime]       = useState(editJob?.jobTime       || "");
  const [locAddress1,   setLocAddress1]   = useState(editJob?.locAddress1   || "");
  const [locAddress2,   setLocAddress2]   = useState(editJob?.locAddress2   || "");
  const [locTown,       setLocTown]       = useState(editJob?.locTown       || "");
  const [locCounty,     setLocCounty]     = useState(editJob?.locCounty     || "");
  const [locPostcode,   setLocPostcode]   = useState(editJob?.locPostcode   || "");
  const [showLocPopup,  setShowLocPopup]  = useState(false);
  const [jobType,       setJobType]       = useState(editJob?.jobType       || "Repair");
  const [damageType,    setDamageType]    = useState(editJob?.damageType    || "Chip");
  const [damageSide,    setDamageSide]    = useState(editJob?.damageSide    || "");
  const [damagePosition,setDamagePosition]= useState(editJob?.damagePosition|| "");
  // Repairs list — supports multiple repairs per windscreen. Falls back to the old
  // single damage fields for jobs created before this feature.
  const [repairs, setRepairs] = useState(() => {
    if (editJob?.repairs?.length) return editJob.repairs;
    if (editJob?.damageType) return [{ id: uid(), type: editJob.damageType, side: editJob.damageSide || "", position: editJob.damagePosition || "" }];
    return [{ id: uid(), type: "Chip", side: "", position: "" }];
  });
  const updateRepair = (id, field, value) => setRepairs(rs => rs.map(r => r.id === id ? { ...r, [field]: value } : r));
  const addRepair = () => setRepairs(rs => [...rs, { id: uid(), type: "Chip", side: "", position: "" }]);
  const removeRepair = (id) => setRepairs(rs => rs.length > 1 ? rs.filter(r => r.id !== id) : rs);
  const [adasRequired,  setAdasRequired]  = useState(editJob?.adasRequired  || false);
  const [status,        setStatus]        = useState(editJob?.status        || "Booked");
  const [technicianId,  setTechnicianId]  = useState(editJob?.technicianId  || "");
  const [notes,         setNotes]         = useState(editJob?.notes         || "");
  const [paymentType,   setPaymentType]   = useState(editJob?.paymentType   || "Private");
  const [noCharge,      setNoCharge]      = useState(editJob?.noCharge      || false);
  const [noChargeReason, setNoChargeReason] = useState(editJob?.noChargeReason || "Unrepairable");
  const [insuranceCo,   setInsuranceCo]   = useState(editJob?.insuranceCo   || "");
  const [claimNo,       setClaimNo]       = useState(editJob?.claimNo       || "");
  const [photosBefore,  setPhotosBefore]  = useState(editJob?.photosBefore  || []);
  const [newVehicles,   setNewVehicles]   = useState([]); // added inline, saved together with the job
  const [showAddVehicle, setShowAddVehicle] = useState(false);
  const [photosAfter,   setPhotosAfter]   = useState(editJob?.photosAfter   || []);

  const custVehicles = [...data.vehicles.filter(v => v.customerId === customerId), ...newVehicles.filter(v => v.customerId === customerId)]
    .sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0) || (b.id > a.id ? 1 : -1));
  const locSummary = [locAddress1, locTown, locPostcode].filter(Boolean).join(", ");

  async function save() {
    if (!customerId) return;
    if (["Complete","Invoiced","Paid"].includes(status) && date >= todayISO()) {
      const proceed = window.confirm(
        `This job is dated ${fmtDate(date)} (today or in the future) but its status is still "${status}" from before.\n\n` +
        `If you're rescheduling this job, you probably want to change its Status back to "Booked" too — otherwise it'll show as already done.\n\n` +
        `Save anyway with status "${status}"?`
      );
      if (!proceed) return;
    }
    if (!editJob && vehicleId && status === "Booked") {
      const allVeh = [...data.vehicles, ...newVehicles];
      const veh = allVeh.find(v => v.id === vehicleId);
      const open = veh ? openJobsForReg({ ...data, vehicles: allVeh }, veh.reg) : [];
      if (open.length && !window.confirm(`${veh.reg} is already booked in — ${open.map(j => describeOpenJob(data, j)).join(", ")}.\n\nBook it again anyway?`)) return;
    }
    const jobs = [...data.jobs];
    const vehicles = [...data.vehicles, ...newVehicles];
    const first = repairs[0] || {};
    const rec = { customerId, driverName, driverPhone, contactName, vehicleId, date, jobTime, locAddress1, locAddress2, locTown, locCounty, locPostcode, jobType, repairs, damageType: first.type || "", damageSide: first.side || "", damagePosition: first.position || "", adasRequired, status, technicianId, notes, paymentType, noCharge, noChargeReason: noCharge ? noChargeReason : "", insuranceCo, claimNo, photosBefore, photosAfter };
    if (editJob) {
      const idx = jobs.findIndex(j => j.id === editJob.id);
      jobs[idx] = { ...editJob, ...rec };
    } else {
      jobs.push({ id:uid(), ...rec, createdAt:todayISO() });
    }
    try {
      await saveAndReload({ ...data, jobs, vehicles });
    } catch(e) {
      alert("Storage full — try using fewer or smaller photos.");
      return;
    }
    onClose();
  }

  async function deleteJobRecord() {
    if (!editJob) return;
    if (!window.confirm("Delete this job? This cannot be undone.")) return;
    try { await deleteRecord("jobs", editJob.id); } catch (e) { alert("Delete failed: " + (e?.message||e)); return; }
    addTombstone(editJob.id);
    removeSig(editJob.id);
    const d = loadData();
    localStorage.setItem(DB_KEY, JSON.stringify({ ...d, jobs: d.jobs.filter(j => j.id !== editJob.id) }));
    window.location.reload();
  }

  return (
    <>
    <Modal title={editJob ? "Edit Job" : "New Job"} onClose={onClose}>
      <Field label="Customer" required>
        {(() => {
          const selected = data.customers.find(c => c.id === customerId);
          const sortedCusts = [...data.customers].sort((a,b) => (a.company || a.companyContact || "").localeCompare(b.company || b.companyContact || "", undefined, { sensitivity:"base" }));
          const matches = custSearch.trim()
            ? sortedCusts.filter(c => (c.company || "").toLowerCase().includes(custSearch.toLowerCase()) || (c.companyContact || "").toLowerCase().includes(custSearch.toLowerCase()) || (c.phone || "").includes(custSearch) || (c.town || "").toLowerCase().includes(custSearch.toLowerCase()))
            : sortedCusts;
          if (customerId && !custDropOpen) {
            // Show the selected customer with a change button
            return (
              <div style={{ display:"flex", alignItems:"center", gap:8, ...inputStyle, cursor:"default" }}>
                <span style={{ flex:1, fontWeight:600 }}>{selected ? (selected.company || selected.companyContact || "Unnamed") : "Select customer…"}{selected?.onStop ? " 🛑" : ""}</span>
                <button onClick={() => { setCustDropOpen(true); setCustSearch(""); }} style={{ background:"#1E3A5F", color:"#fff", border:"none", borderRadius:6, padding:"6px 12px", fontSize:13, fontWeight:600, cursor:"pointer" }}>Change</button>
              </div>
            );
          }
          return (
            <div>
              <input autoFocus style={{ ...inputStyle, marginBottom:6 }} placeholder="Search customer by name, phone, town…" value={custSearch} onChange={e => setCustSearch(e.target.value)} />
              <div style={{ maxHeight:220, overflowY:"auto", border:"1px solid #E5E7EB", borderRadius:8 }}>
                {matches.length === 0 && <div style={{ padding:12, fontSize:13, color:"#9CA3AF" }}>No customers found</div>}
                {matches.map(c => (
                  <div key={c.id} onClick={() => { setCustomerId(c.id); setVehicleId(""); setCustDropOpen(false); setCustSearch(""); }}
                    style={{ padding:"10px 12px", borderBottom:"1px solid #F3F4F6", cursor:"pointer", fontSize:14, background: c.id===customerId ? "#EFF6FF" : "#fff" }}>
                    <div style={{ fontWeight:600 }}>{c.company || c.companyContact || "Unnamed"}{c.onStop ? " 🛑" : ""}</div>
                    {(c.town || c.phone) && <div style={{ fontSize:12, color:"#9CA3AF" }}>{[c.town, c.phone].filter(Boolean).join(" · ")}</div>}
                  </div>
                ))}
              </div>
            </div>
          );
        })()}
      </Field>
      {(() => {
        const cust = data.customers.find(c => c.id === customerId);
        return cust?.onStop ? (
          <div style={{ background:"#FEF2F2", border:"1.5px solid #FCA5A5", color:"#DC2626", borderRadius:8, padding:"10px 14px", marginBottom:14, fontWeight:600, fontSize:13 }}>
            🛑 This customer is ON STOP for non-payment. You can still book the job, but check before carrying out work.
          </div>
        ) : null;
      })()}
      {(() => {
        const selCust = data.customers.find(c => c.id === customerId);
        // Private customers are the driver themselves, so no separate driver field needed
        if (selCust?.custType === "Private") return null;
        const contacts = selCust?.contacts || [];
        return (
          <>
            {contacts.length > 0 && (
              <Field label="Company Contact (optional)">
                <select style={{ ...inputStyle, appearance:"none" }} value={contactName} onChange={e => {
                  setContactName(e.target.value);
                  // Convenience only — pre-fills the phone from a saved contact so it doesn't
                  // need typing again, but never overwrites something already typed in.
                  const ct = contacts.find(c => c.name === e.target.value);
                  if (ct?.phone && !driverPhone) setDriverPhone(ct.phone);
                }}>
                  <option value="">Select a contact…</option>
                  {contacts.map(ct => <option key={ct.id} value={ct.name}>{ct.name}{ct.role ? ` (${ct.role})` : ""}</option>)}
                </select>
              </Field>
            )}
            <Field label="Driver / Customer Name (optional)"><Input value={driverName} onChange={setDriverName} placeholder="Name of the driver or car owner" /></Field>
            <Field label="Driver / Site Contact Phone (optional)"><Input value={driverPhone} onChange={setDriverPhone} placeholder="07… — for calling/texting them directly on the day" /></Field>
          </>
        );
      })()}
      {customerId && (
        <Field label="Vehicle">
          <div style={{ display:"flex", gap:8 }}>
            <select style={{ ...inputStyle, appearance:"none", flex:1 }} value={vehicleId} onChange={e => setVehicleId(e.target.value)}>
              <option value="">No vehicle / select…</option>
              {custVehicles.map(v => <option key={v.id} value={v.id}>{v.make} {v.model} · {v.reg}</option>)}
            </select>
            <button type="button" onClick={() => setShowAddVehicle(true)} style={{ background:"#1E3A5F", color:"#fff", border:"none", borderRadius:8, padding:"0 16px", fontSize:14, fontWeight:700, cursor:"pointer", whiteSpace:"nowrap" }}>+ Add</button>
          </div>
        </Field>
      )}
      <div style={{ display:"flex", gap:10 }}>
        <div style={{ flex:1 }}><Field label="Date"><Input type="date" value={date} onChange={setDate} /></Field></div>
        <div style={{ flex:1 }}><Field label="Time"><Input type="time" value={jobTime} onChange={setJobTime} /></Field></div>
      </div>
      {(() => {
        const blocked = getTimeOffFor(date, data.timeOff, jobTime);
        if (!blocked) return null;
        return (
          <p style={{ fontSize:13, color:"#B45309", background:"#FFFBEB", border:"1px solid #FDE68A", borderRadius:8, padding:"10px 12px", margin:"0 0 14px" }}>
            ⚠️ You've marked yourself unavailable{blocked.startTime ? ` from ${blocked.startTime} to ${blocked.endTime}` : ""} on this date{blocked.reason ? ` — ${blocked.reason}` : ""} ({fmtDate(blocked.startDate)}{blocked.startDate !== blocked.endDate ? ` – ${fmtDate(blocked.endDate)}` : ""}). You can still book this job if needed.
          </p>
        );
      })()}
      <Field label="Job Location">
        <div onClick={() => setShowLocPopup(true)} style={{ ...inputStyle, cursor:"pointer", color: locSummary ? "#111827" : "#9CA3AF", display:"flex", alignItems:"center", gap:6 }}>
          📍 {locSummary || "Tap to enter address…"}
        </div>
      </Field>
      <div style={{ display:"flex", gap:10 }}>
        <div style={{ flex:1 }}><Field label="Status"><Select value={status} onChange={setStatus} options={Object.keys(STATUS_META).filter(s => s !== "Paid" || status === "Paid")} /></Field></div>
      </div>

      <div style={{ marginBottom:14 }}>
        <label style={{ display:"block", fontSize:12, fontWeight:600, color:"#6B7280", marginBottom:6, textTransform:"uppercase", letterSpacing:"0.05em" }}>Repairs</label>
        {repairs.map((r, idx) => (
          <div key={r.id} style={{ background:"#F8FAFC", border:"1px solid #F3F4F6", borderRadius:10, padding:12, marginBottom:8 }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:8 }}>
              <span style={{ fontSize:12, fontWeight:700, color:"#1E3A5F" }}>Repair {idx + 1}</span>
              {repairs.length > 1 && (
                <button onClick={() => removeRepair(r.id)} style={{ background:"#FEE2E2", color:"#DC2626", border:"none", borderRadius:6, padding:"2px 8px", fontSize:12, fontWeight:600, cursor:"pointer" }}>Remove</button>
              )}
            </div>
            <div style={{ marginBottom:8 }}>
              <Select value={r.type} onChange={v => updateRepair(r.id, "type", v)} options={DAMAGE_TYPES} />
            </div>
            <div style={{ display:"flex", gap:8 }}>
              <div style={{ flex:1 }}>
                <Select value={r.side} onChange={v => updateRepair(r.id, "side", v)} options={["Drivers Side","Passenger Side","Middle"]} placeholder="Side…" />
              </div>
              <div style={{ flex:1 }}>
                <Select value={r.position} onChange={v => updateRepair(r.id, "position", v)} options={["Top","Top Right","Top Left","Top Centre","Centre","Centre Left","Centre Right","Bottom","Bottom Right","Bottom Left","Bottom Centre"]} placeholder="Position…" />
              </div>
            </div>
          </div>
        ))}
        <Btn size="sm" variant="ghost" onClick={addRepair} style={{ width:"100%", justifyContent:"center" }}>+ Add repair</Btn>
      </div>
      <Field label="Payment Type"><Select value={paymentType} onChange={setPaymentType} options={PAYMENT_TYPES} /></Field>
      <label style={{ display:"flex", alignItems:"center", gap:8, marginBottom: noCharge ? 8 : 16, cursor:"pointer", background: noCharge ? "#FFFBEB" : "#F9FAFB", border: noCharge ? "1.5px solid #FDE68A" : "1.5px solid #E5E7EB", borderRadius:8, padding:"10px 12px" }}>
        <input type="checkbox" checked={noCharge} onChange={e => setNoCharge(e.target.checked)} style={{ width:18, height:18 }} />
        <span style={{ fontSize:14, color:"#92400E", fontWeight:600 }}>No Charge</span>
      </label>
      {noCharge && (
        <div style={{ marginBottom:16 }}>
          <Field label="Reason"><Select value={noChargeReason} onChange={setNoChargeReason} options={["Unrepairable","Already Repaired","Goodwill","Warranty","Other"]} /></Field>
        </div>
      )}
      {paymentType==="Insurance" && (
        <>
          <Field label="Insurance Company"><Input value={insuranceCo} onChange={setInsuranceCo} placeholder="e.g. Admiral" /></Field>
          <Field label="Claim Number"><Input value={claimNo} onChange={setClaimNo} placeholder="Claim ref…" /></Field>
        </>
      )}
      {data.technicians.length > 0 && (
        <Field label="Technician">
          <select style={{ ...inputStyle, appearance:"none" }} value={technicianId} onChange={e => setTechnicianId(e.target.value)}>
            <option value="">Unassigned</option>
            {data.technicians.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Notes"><Input value={notes} onChange={setNotes} placeholder="Any notes…" /></Field>
      {editJob ? (
        <>
          <PhotoUploader label="Before Photos" photos={photosBefore} onChange={setPhotosBefore} jobId={editJob.id} stampReg={custVehicles.find(v => v.id === vehicleId)?.reg} />
          <PhotoUploader label="After Photos"  photos={photosAfter}  onChange={setPhotosAfter}  jobId={editJob.id} stampReg={custVehicles.find(v => v.id === vehicleId)?.reg} />
        </>
      ) : (
        <div style={{ fontSize:12, color:"#9CA3AF", textAlign:"center", margin:"4px 0 12px" }}>📷 You can add before/after photos once the job is saved</div>
      )}
      <Btn onClick={save} style={{ width:"100%", justifyContent:"center" }} disabled={!customerId}>Save Job</Btn>
      {editJob && (
        <Btn variant="danger" onClick={deleteJobRecord} style={{ width:"100%", justifyContent:"center", marginTop:8 }}><Icon name="trash" size={13}/> Delete Job</Btn>
      )}
    </Modal>
    {showLocPopup && (
      <LocationPopup
        customerId={customerId}
        data={data}
        initial={{ locAddress1, locAddress2, locTown, locCounty, locPostcode }}
        onSave={(loc) => { setLocAddress1(loc.locAddress1); setLocAddress2(loc.locAddress2); setLocTown(loc.locTown); setLocCounty(loc.locCounty); setLocPostcode(loc.locPostcode); setShowLocPopup(false); }}
        onClose={() => setShowLocPopup(false)}
      />
    )}
    {showAddVehicle && (
      <InlineNewVehicleModal
        data={data}
        customerId={customerId}
        onUseExisting={(v) => { setVehicleId(v.id); setShowAddVehicle(false); }}
        onSave={(v) => { setNewVehicles(nv => [...nv, { ...v, customerId }]); setVehicleId(v.id); setShowAddVehicle(false); }}
        onClose={() => setShowAddVehicle(false)}
      />
    )}
    </>
  );
}

// Adds a vehicle without saving immediately — kept in the parent form's state and
// saved together with the job in one go, so nothing typed elsewhere gets lost.
function InlineNewVehicleModal({ data, customerId, onUseExisting, onSave, onClose }) {
  const [make,  setMake]  = useState("");
  const [model, setModel] = useState("");
  const [reg,   setReg]   = useState("");
  const [colour, setColour] = useState("");

  function save() {
    if (!reg) return;
    onSave({ id: uid(), make, model, colour, reg: reg.toUpperCase(), createdAt: Date.now() });
  }

  return (
    <Modal title="Add Vehicle" onClose={onClose}>
      <PlateSnap onFound={v => { if (v.reg) setReg(v.reg); if (v.make) setMake(v.make); if (v.model) setModel(v.model); if (v.colour) setColour(v.colour); }} />
      <Field label="Registration" required><Input value={reg} onChange={setReg} placeholder="AB12 CDE" /></Field>
      <RegAlreadyOnFile data={data} reg={reg} customerId={customerId} onUseExisting={onUseExisting} />
      <RegLookup reg={reg} onFound={v => { setMake(v.make || make); setModel(v.model || model); setColour(v.colour || colour); }} />
      <Field label="Make"><Input value={make} onChange={setMake} placeholder="Ford" /></Field>
      <Field label="Model"><Input value={model} onChange={setModel} placeholder="Focus" /></Field>
      <Field label="Colour"><Input value={colour} onChange={setColour} placeholder="Silver" /></Field>
      <Btn onClick={save} style={{ width:"100%", justifyContent:"center" }} disabled={!reg}>Add Vehicle</Btn>
      <p style={{ fontSize:11, color:"#9CA3AF", marginTop:8, textAlign:"center" }}>Saved together with the job when you tap Save below — nothing else on this form will be lost.</p>
    </Modal>
  );
}

// ── Job Card Email ────────────────────────────────────────────────────────────
function sendJobCard(job, customer, vehicle, invoice) {
  const company  = customer?.company        || "";
  const contact  = customer?.companyContact || "";
  const driver   = job.driverName           || "";
  const car      = vehicle ? `${vehicle.make} ${vehicle.model} · ${vehicle.reg}` : "";
  const location = [job.locAddress1, job.locAddress2, job.locTown, job.locPostcode].filter(Boolean).join(", ");
  const toEmail  = customer?.email          || "";
  const subject  = encodeURIComponent(`Job Report — ${company || driver} · ${car}`);
  const body     = encodeURIComponent(`Please find your job completion report attached.\n\nWindscreen Repairs (Bristol)\n07946 222246\nwww.windscreenrepairsbristol.co.uk`);
  const mailtoLink = `mailto:${toEmail}?subject=${subject}&body=${body}`;

  const photoSection = (photos, label) => {
    if (!photos || photos.length === 0) return "";
    return `
      <h3 style="color:#1E3A5F;font-size:15px;margin:20px 0 10px;border-bottom:2px solid #F3F4F6;padding-bottom:6px;">${label}</h3>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        ${photos.map((p, i) => `<div class="pdf-keep" style="width:160px;page-break-inside:avoid;"><img src="${p.url || p.pending}" style="display:block;width:160px;height:120px;object-fit:contain;background:#F3F4F6;border-radius:8px;border:1px solid #E5E7EB;" /><div style="font-size:11px;font-weight:700;color:#1E3A5F;margin-top:3px;line-height:1.3;">${photoCaption(job, i)}</div></div>`).join("")}
      </div>`;
  };

  const row = (label, value) => value ? `
    <tr>
      <td style="padding:7px 0;font-size:13px;color:#6B7280;width:40%;vertical-align:top;">${label}</td>
      <td style="padding:7px 0;font-size:13px;color:#111827;font-weight:600;">${value}</td>
    </tr>` : "";

  const fmtD = iso => { if (!iso) return ""; const [y,m,d] = iso.split("-"); return `${d}/${m}/${y}`; };

  const html = `<!DOCTYPE html>
<html><head><script>try{window.opener=null;}catch(e){}</script>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Job Report</title>
<style>
  body { margin:0; padding:0; background:#F8FAFC; font-family:Arial,sans-serif; }
  @media print {
    .no-print { display:none !important; }
    body { background:#fff; }
    .card { box-shadow:none !important; border-radius:0 !important; }
  }
</style>
</head>
<body>

<!-- Action Bar (hidden when printing) -->
<div class="no-print" style="position:sticky;top:0;z-index:100;background:#1E3A5F;padding:12px 16px;display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;">
  <div style="font-size:13px;color:#93C5FD;font-weight:600;width:100%;text-align:center;">Tap Save as PDF first, then attach to email</div>
  <div style="font-size:11px;color:#FCA5A5;font-weight:700;width:100%;text-align:center;margin-top:2px;">⚠️ On a computer: in the print dialog, turn OFF "Headers and Footers" first, or your private app address gets printed at the bottom</div>
  ${PDF_SAVE_SCRIPT}<button onclick="wsSavePdf(this)" style="background:#F59E0B;color:#fff;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;display:flex;align-items:center;gap:6px;">
    💾 Save as PDF
  </button>
  <a href="${mailtoLink}" style="background:#fff;color:#1E3A5F;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;text-decoration:none;display:flex;align-items:center;gap:6px;">
    ✉️ Open Mail App
  </a>
  <button onclick="window.close()" style="background:rgba(255,255,255,.15);color:#fff;border:1.5px solid rgba(255,255,255,.4);border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">✕ Close</button>
</div>

<!-- Job Card -->
<div class="card" style="max-width:600px;margin:16px auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08);">
  <div style="background:#1E3A5F;padding:24px 28px;">
    <div style="font-size:20px;font-weight:800;color:#fff;">Windscreen Repairs (Bristol)</div>
    ${showMyAddress() ? `<div style="font-size:12px;color:#93C5FD;margin-top:4px;">${MY_ADDRESS}</div>` : ""}
    <div style="font-size:12px;color:#93C5FD;">07946 222246 · info@windscreenrepairsbristol.co.uk</div>
  </div>
  <div style="background:#F59E0B;padding:12px 28px;">
    <div style="font-size:16px;font-weight:700;color:#fff;">Job Completion Report</div>
    <div style="font-size:12px;color:#FEF3C7;">${fmtD(job.date)}${job.jobTime ? " · " + job.jobTime : ""}</div>
  </div>
  <div style="padding:24px 28px;">
    <h3 style="color:#1E3A5F;font-size:15px;margin:0 0 10px;border-bottom:2px solid #F3F4F6;padding-bottom:6px;">Job Details</h3>
    <table style="width:100%;border-collapse:collapse;">
      ${row("Company", company)}
      ${row("Contact", contact)}
      ${row("Driver", driver)}
      ${row("Vehicle", car)}
      ${row("Location", location)}
      ${(job.repairs?.length ? job.repairs : [{type:job.damageType,side:job.damageSide,position:job.damagePosition}]).map((r,i) => row(job.repairs?.length>1?`Repair ${i+1}`:"Damage", [r.type, r.side, r.position].filter(Boolean).join(" · "))).join("")}
      ${row("Payment", job.paymentType)}
      ${job.paymentType === "Insurance" ? row("Insurance", [job.insuranceCo, job.claimNo].filter(Boolean).join(" · ")) : ""}
      ${row("Notes", job.notes)}
    </table>

    ${invoice ? (() => {
      const thisLine = invoice.lineItems?.find(li => li.jobId === job.id);
      const displayTotal = thisLine ? parseFloat(thisLine.price||0) : parseFloat(invoice.total||0);
      const breakdown = thisLine
        ? `This vehicle's share of a combined invoice`
        : `Labour: £${parseFloat(invoice.labour||0).toFixed(2)} · Parts: £${parseFloat(invoice.parts||0).toFixed(2)}`;
      return `
    <div style="background:#F0FDF4;border:1px solid #BBF7D0;border-radius:8px;padding:14px 16px;margin:20px 0;display:flex;justify-content:space-between;align-items:center;">
      <div>
        <div style="font-size:13px;color:#065F46;font-weight:600;">Total${invoice.vat ? " (inc. 20% VAT)" : ""}</div>
        <div style="font-size:11px;color:#059669;">${breakdown}</div>
        <div style="font-size:12px;color:${invoice.paid?"#059669":"#D97706"};font-weight:600;margin-top:4px;">${invoice.paid ? "✓ Paid" : "⏳ Payment Awaited"}</div>
      </div>
      <div style="font-size:28px;font-weight:800;color:#065F46;">£${displayTotal.toFixed(2)}</div>
    </div>`;
    })() : ""}

    ${photoSection(job.photosBefore, "📷 Before")}
    ${photoSection(job.photosAfter,  "✅ After")}

    <div style="margin-top:28px;padding-top:16px;border-top:1px solid #F3F4F6;text-align:center;font-size:12px;color:#9CA3AF;">
      Thank you for choosing Windscreen Repairs (Bristol)
    </div>
  </div>
</div>

<!-- How to attach instructions -->
<div class="no-print" style="max-width:600px;margin:0 auto 32px;padding:16px;background:#FFF7ED;border-radius:12px;border:1px solid #FED7AA;">
  <div style="font-size:13px;font-weight:700;color:#92400E;margin-bottom:8px;">📎 How to attach to email on iPhone:</div>
  <ol style="margin:0;padding-left:18px;font-size:12px;color:#B45309;line-height:1.8;">
    <li>Tap <strong>💾 Save as PDF</strong> above and wait a few seconds</li>
    <li>If the share menu doesn't open by itself, tap <strong>📤 Share / Save PDF</strong></li>
    <li>Pick <strong>Mail</strong> to email it straight away, or <strong>Save to Files</strong> to keep a copy</li>
  </ol>
</div>

</body></html>`;

  // Opens a blank tab and writes the content directly in, rather than navigating
  // to a blob: URL — a blob URL's address bar reveals the real app domain (which a
  // browser's print footer can then expose); about:blank never does.
  const win = window.open("about:blank", "_blank");
  if (win) { win.document.open(); win.document.write(html); win.document.close(); }
  else { alert("Please allow pop-ups for this site, then try again."); }
}

// Combines every job for one customer on one date into a single printable/emailable
// document — one section per vehicle/job, useful when several vehicles were done on
// the same visit and you want one sheet to hand over rather than several.
// "Save as PDF" for the printable report pages (day sheet, job report, etc).
// The iPhone print screen doesn't work from the home-screen app, so instead the page
// makes a real PDF file itself (html2pdf, loaded when first needed) and then opens the
// share menu — Mail, WhatsApp, Save to Files. On a computer it just downloads the PDF.
const PDF_SAVE_SCRIPT = String.raw`<script>
function wsSavePdf(btn){
  if (btn.dataset.ready) { wsSharePdf(); return; }
  if (btn.dataset.busy) return;
  btn.dataset.busy = "1"; btn.dataset.label = btn.innerHTML; btn.innerHTML = "⏳ Making PDF…";
  var fail = function(msg){ btn.dataset.busy = ""; btn.innerHTML = btn.dataset.label; alert("Couldn't make the PDF" + (msg ? " (" + msg + ")" : "") + ".\n\nCheck you have signal and try again."); };
  var go = function(){
    var imgs = Array.prototype.slice.call(document.images).filter(function(i){ return i.src && i.src.indexOf("data:") !== 0; });
    Promise.all(imgs.map(function(img){
      return fetch(img.src, { mode:"cors", cache:"no-store" })
        .then(function(r){ if (!r.ok) throw new Error("photo"); return r.blob(); })
        .then(function(b){ return new Promise(function(res){ var fr = new FileReader(); fr.onload = function(){ img.onload = res; img.onerror = res; img.src = fr.result; }; fr.onerror = res; fr.readAsDataURL(b); }); })
        .catch(function(){});
    })).then(function(){
      var hidden = Array.prototype.slice.call(document.querySelectorAll(".no-print"));
      hidden.forEach(function(el){ el.setAttribute("data-disp", el.style.display || ""); el.style.display = "none"; });
      var bg = document.body.style.background; document.body.style.background = "#fff";
      var restore = function(){ hidden.forEach(function(el){ el.style.display = el.getAttribute("data-disp"); }); document.body.style.background = bg; };
      var name = ((document.title || "Document").replace(/[^A-Za-z0-9 \-]/g, "").trim().replace(/\s+/g, "-") || "Document") + ".pdf";
      return html2pdf().set({
        margin: [8, 8, 8, 8], filename: name,
        image: { type: "jpeg", quality: 0.92 },
        html2canvas: { scale: 2, useCORS: true, backgroundColor: "#ffffff" },
        jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
        pagebreak: { mode: ["avoid-all", "css", "legacy"], avoid: ["tr", "img", ".pdf-keep"] }
      }).from(document.body).outputPdf("blob").then(function(blob){
        restore();
        window.__wsPdf = { blob: blob, name: name };
        btn.dataset.busy = ""; btn.dataset.ready = "1"; btn.innerHTML = "📤 Share / Save PDF";
        wsSharePdf(true);
      }, function(e){ restore(); throw e; });
    }).catch(function(e){ fail(e && e.message); });
  };
  if (window.html2pdf) go();
  else { var s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/npm/html2pdf.js@0.10.2/dist/html2pdf.bundle.min.js"; s.onload = go; s.onerror = function(){ fail("no internet connection"); }; document.head.appendChild(s); }
}
function wsSharePdf(auto){
  var p = window.__wsPdf; if (!p) return;
  var file = null; try { file = new File([p.blob], p.name, { type:"application/pdf" }); } catch (e) {}
  if (file && navigator.canShare && navigator.canShare({ files:[file] })) {
    // On iPhone the share menu may need a second tap (the button now says Share / Save PDF)
    navigator.share({ files:[file], title:p.name }).catch(function(){});
    return;
  }
  var url = URL.createObjectURL(p.blob);
  var a = document.createElement("a"); a.href = url; a.download = p.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function(){ URL.revokeObjectURL(url); }, 60000);
}
</script>`;

// Day sheet. The window is opened straight away (so phones don't block it as a pop-up),
// then — if photos are wanted — the latest photos for that day's jobs are fetched from the
// cloud, because this device's copy of a job may not have them yet (e.g. they were taken on
// another device, or were still uploading when this device last synced).
function openDaySheet(data, customer, dateISO, includePhotos = true) {
  const win = window.open("about:blank", "_blank");
  if (!win) { alert("Please allow pop-ups for this site, then try again."); return; }
  win.document.open();
  win.document.write('<p style="font-family:Arial,sans-serif;padding:24px;color:#374151;">Loading day sheet…</p>');
  const localJobs = data.jobs.filter(j => j.customerId === customer.id && j.date === dateISO);
  const finish = (jobs) => { const html = buildDaySheetHtml(data, customer, dateISO, includePhotos, jobs); win.document.open(); win.document.write(html); win.document.close(); };
  if (!includePhotos || localJobs.length === 0) { finish(localJobs); return; }
  supabase.from("jobs").select("id, photos_before, photos_after").in("id", localJobs.map(j => j.id))
    .then(({ data: rows, error }) => {
      if (error || !rows) return finish(localJobs);
      const byId = Object.fromEntries(rows.map(r => [r.id, r]));
      const merged = localJobs.map(j => {
        const r = byId[j.id];
        if (!r) return j;
        const pick = (local, cloud) => {
          const c = (cloud || []).filter(p => p && p.url);
          return c.length > (local || []).length ? c : (local || []);
        };
        return { ...j, photosBefore: pick(j.photosBefore, r.photos_before), photosAfter: pick(j.photosAfter, r.photos_after) };
      });
      finish(merged);
    }, () => finish(localJobs));
}

function buildDaySheetHtml(data, customer, dateISO, includePhotos, jobs) {
  const fmtD = iso => { if (!iso) return ""; const [y,m,d] = iso.split("-"); return `${d}/${m}/${y}`; };
  const toEmail = customer.email || "";
  const subject = encodeURIComponent(`Job Sheet — ${customer.company || customer.companyContact || ""} · ${fmtD(dateISO)}`);
  const bodyText = encodeURIComponent(`Please find attached the job sheet for ${fmtD(dateISO)}.\n\nWindscreen Repairs (Bristol)\n07946 222246`);
  const mailtoLink = `mailto:${toEmail}?subject=${subject}&body=${bodyText}`;

  const row = (label, value) => value ? `
    <tr>
      <td style="padding:5px 0;font-size:12px;color:#6B7280;width:35%;vertical-align:top;">${label}</td>
      <td style="padding:5px 0;font-size:12px;color:#111827;font-weight:600;">${value}</td>
    </tr>` : "";

  // Photos: Before and After side by side, big enough to see the repair when printed.
  // Left out entirely when "Include photos" is switched off.
  const photoCol = (photos, label, job) => `
      <div style="flex:1;min-width:0;">
        <div style="font-size:11px;font-weight:700;color:#374151;text-transform:uppercase;margin:0 0 6px;">${label}</div>
        ${photos && photos.length
          ? photos.map((p, i) => `<div class="pdf-keep" style="page-break-inside:avoid;margin-bottom:8px;"><img src="${p.url || p.pending}" style="display:block;width:100%;height:190px;object-fit:contain;background:#F3F4F6;border-radius:6px;border:1px solid #D1D5DB;" /><div style="font-size:11px;font-weight:700;color:#1E3A5F;margin-top:3px;line-height:1.3;">${photoCaption(job, i)}</div></div>`).join("")
          : '<div style="font-size:12px;color:#9CA3AF;padding:8px 0;">No photo</div>'}
      </div>`;
  const photoBlock = (job) => {
    if (!includePhotos) return "";
    if (!(job.photosBefore?.length || job.photosAfter?.length)) return "";
    return `<div style="display:flex;gap:10px;margin-top:12px;page-break-inside:avoid;">${photoCol(job.photosBefore, "Before", job)}${photoCol(job.photosAfter, "After", job)}</div>`;
  };

  const isTrade = customer.custType === "Trade";

  const sections = jobs.map((job, i) => {
    const vehicle = job.vehicleId ? data.vehicles.find(v => v.id === job.vehicleId) : null;
    const car = vehicle ? `${vehicle.make} ${vehicle.model} · ${vehicle.reg}` : "";
    const invoice = data.invoices.find(inv => inv.jobId === job.id);
    return `
    <div style="border:1px solid #E5E7EB;border-radius:10px;padding:16px 18px;margin-bottom:14px;${i>0 ? 'page-break-inside:avoid;' : ''}">
      <div style="font-size:14px;font-weight:800;color:#1E3A5F;margin-bottom:8px;">${i+1}. ${car || job.jobType}</div>
      <table style="width:100%;border-collapse:collapse;">
        ${row("Job Type", job.jobType)}
        ${row("Driver", job.driverName)}
        ${(job.repairs?.length ? job.repairs : [{type:job.damageType,side:job.damageSide,position:job.damagePosition}]).map((r,ri) => row(job.repairs?.length>1?`Repair ${ri+1}`:"Damage", [r.type, r.side, r.position].filter(Boolean).join(" · "))).join("")}
        ${!isTrade ? row("Payment", job.noCharge ? `No Charge${job.noChargeReason ? " — " + job.noChargeReason : ""}` : job.paymentType) : ""}
        ${row("Notes", job.notes)}
      </table>
      ${!isTrade && invoice ? `<div style="margin-top:10px;font-size:13px;font-weight:700;color:${invoice.paid?"#059669":"#D97706"};">£${parseFloat(invoice.total).toFixed(2)} — ${invoice.paid?"Paid":"Payment Awaited"}</div>` : ""}
      ${photoBlock(job)}
    </div>`;
  }).join("");

  const html = `<!DOCTYPE html>
<html><head><script>try{window.opener=null;}catch(e){}</script><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Job Sheet</title>
<style>
  body { margin:0; padding:0; background:#F8FAFC; font-family:Arial,sans-serif; }
  @media print { .no-print { display:none !important; } body { background:#fff; } img { -webkit-print-color-adjust:exact; print-color-adjust:exact; } }
</style></head><body>
<div class="no-print" style="position:sticky;top:0;z-index:100;background:#1E3A5F;padding:12px 16px;display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;">
  <div style="font-size:13px;color:#93C5FD;font-weight:600;width:100%;text-align:center;">Tap Save as PDF, then attach to an email</div>
  <div style="font-size:11px;color:#FCA5A5;font-weight:700;width:100%;text-align:center;margin-top:2px;">⚠️ On a computer: in the print dialog, turn OFF "Headers and Footers" first, or your private app address gets printed at the bottom</div>
  ${PDF_SAVE_SCRIPT}<button onclick="wsSavePdf(this)" style="background:#F59E0B;color:#fff;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">💾 Save as PDF</button>
  <button onclick="window.close()" style="background:rgba(255,255,255,.15);color:#fff;border:1.5px solid rgba(255,255,255,.4);border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">✕ Close</button>
  ${toEmail ? `<a href="${mailtoLink}" style="background:#fff;color:#1E3A5F;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;text-decoration:none;">✉️ Open Mail App</a>` : ""}
</div>
<div style="max-width:700px;margin:0 auto;padding:24px;background:#fff;">
  <div style="display:flex;align-items:center;gap:14px;border-bottom:3px solid #F59E0B;padding-bottom:14px;margin-bottom:18px;">
    <img src="${LOGO_DATA_URI}" style="width:56px;height:56px;object-fit:contain;" />
    <div>
      <div style="font-size:20px;font-weight:800;color:#1E3A5F;">Windscreen Repairs (Bristol)</div>
      <div style="font-size:12px;color:#6B7280;">${addrPrefix()}07946 222246</div>
    </div>
  </div>
  <div style="font-size:16px;font-weight:800;color:#1E3A5F;margin-bottom:4px;">Job Sheet — ${jobs.length} vehicle${jobs.length===1?"":"s"}</div>
  <div style="font-size:13px;color:#6B7280;margin-bottom:18px;">${customer.company || customer.companyContact || ""} · ${fmtD(dateISO)}</div>
  ${sections || '<p style="color:#9CA3AF;font-size:13px;">No jobs found for this date.</p>'}
</div>
</body></html>`;
  // Opens a blank tab and writes the content directly in, rather than navigating
  // to a blob: URL — a blob URL's address bar reveals the real app domain (which a
  // browser's print footer can then expose); about:blank never does.
  return html;
}

// Email copies of several invoices to a customer in ONE email — each invoice is built as
// its own PDF (exactly as when emailed from the job) and attached.
function invoicePdfPayload(data, customer, invoice) {
  const job = data.jobs.find(j => j.id === invoice.jobId);
  return {
    customerId: customer.id,
    customerName: invoiceBillName(customer, invoice),
    customerAddress: invoice.billTo?.address || "",
    invoiceDate: fmtDate(invoice.createdAt || job?.date),
    lineItems: invoice.lineItems || null,
    details: invoice.details || "", labour: invoice.labour || "", parts: invoice.parts || "",
    vat: !!invoice.vat, total: invoice.total, sageInvoiceNo: invoice.sageInvoiceNo || "",
    custType: customer.custType, paid: !!invoice.paid, paidDate: invoice.paidDate ? fmtDate(invoice.paidDate) : "",
    includeJobCard: false, jobCards: null,
  };
}
function InvoiceCopiesModal({ customer, data, onClose }) {
  const jobIds = new Set(data.jobs.filter(j => j.customerId === customer.id).map(j => j.id));
  const all = data.invoices.filter(i => jobIds.has(i.jobId) && i.sageInvoiceNo)
    .map(i => ({ ...i, date: String(i.createdAt || data.jobs.find(j => j.id === i.jobId)?.date || "").slice(0, 10) }))
    .sort((a, b) => b.date.localeCompare(a.date));
  const [showPaid, setShowPaid] = useState(false);
  const list = all.filter(i => showPaid || !i.paid);
  const [selected, setSelected] = useState(() => Object.fromEntries(all.filter(i => !i.paid).map(i => [i.id, true])));
  const [compose, setCompose] = useState(false);
  const [sending, setSending] = useState(false);
  const chosen = all.filter(i => selected[i.id]);
  const total = chosen.reduce((t, i) => t + (parseFloat(i.total) || 0), 0);
  const to = getRecipientEmail(customer, "receivesInvoices") || getRecipientEmail(customer, "receivesStatements");

  async function send(message) {
    setSending(true);
    try {
      const attachments = [];
      for (const inv of chosen) {
        const res = await fetch("/api/send-invoice", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...invoicePdfPayload(data, customer, inv), previewOnly: true, hideAddress: !showMyAddress() }) });
        const j = await res.json();
        if (!res.ok || !j.pdfBase64) throw new Error(`Couldn't build ${inv.sageInvoiceNo}: ${j.error || res.status}`);
        attachments.push({ filename: `Invoice ${inv.sageInvoiceNo}.pdf`, content: j.pdfBase64 });
      }
      const res = await fetch("/api/send-statement", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hideAddress: !showMyAddress(), mode: "bundle", to, customerId: customer.id, customerName: customer.company || customer.companyContact || "",
          subject: `Invoice copies — ${customer.company || customer.companyContact || ""}`, message, attachments }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Send failed (${res.status})`);
      await silentSave(cur => ({ communications: [...(cur.communications || []), { id: uid(), customerId: customer.id, contactId: "", contactName: "", type: "Email", direction: "out", note: `Invoice copies emailed: ${chosen.map(i => i.sageInvoiceNo).join(", ")} (£${total.toFixed(2)})`, timestamp: Date.now(), createdAt: todayISO() }] }));
      alert(`Sent ${chosen.length} invoice${chosen.length === 1 ? "" : "s"} to ${to}.`);
      onClose();
    } catch (e) {
      alert("Couldn't send: " + (e?.message || e));
    }
    setSending(false);
  }

  return (
    <Modal title="Email Invoice Copies" onClose={onClose}>
      {!to && <p style={{ fontSize:13, color:"#DC2626" }}>This customer has no email address for invoices — add one first.</p>}
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 10px" }}>Tick the invoices to send. They all go in <b>one email</b>, each as its own PDF{to ? <> to <b>{to}</b></> : ""}.</p>
      <label style={{ display:"flex", alignItems:"center", gap:8, fontSize:13, color:"#374151", marginBottom:10, cursor:"pointer" }}>
        <input type="checkbox" checked={showPaid} onChange={e => setShowPaid(e.target.checked)} style={{ width:16, height:16 }} /> Show paid invoices too
      </label>
      {list.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No invoices with a Sage number to send.</p>}
      <div style={{ maxHeight:300, overflowY:"auto" }}>
        {list.map(inv => (
          <label key={inv.id} style={{ display:"flex", alignItems:"center", gap:10, padding:"9px 12px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:6, cursor:"pointer", background: selected[inv.id] ? "#EFF6FF" : "#fff" }}>
            <input type="checkbox" checked={!!selected[inv.id]} onChange={() => setSelected(s => ({ ...s, [inv.id]: !s[inv.id] }))} style={{ width:18, height:18 }} />
            <div style={{ flex:1 }}>
              <div style={{ fontWeight:700, fontSize:14, color:"#111827" }}>{inv.sageInvoiceNo}</div>
              <div style={{ fontSize:12, color:"#9CA3AF" }}>{fmtDate(inv.date)}{inv.paid ? " · Paid" : ""}{inv.billTo?.company ? ` · made out to ${inv.billTo.company}` : ""}</div>
            </div>
            <div style={{ fontWeight:700, fontSize:14 }}>£{(parseFloat(inv.total) || 0).toFixed(2)}</div>
          </label>
        ))}
      </div>
      <Btn onClick={() => setCompose(true)} disabled={!to || !chosen.length || sending} style={{ width:"100%", justifyContent:"center", marginTop:10 }}>
        {sending ? "Sending…" : `✉️ Email ${chosen.length} Invoice${chosen.length === 1 ? "" : "s"} (£${total.toFixed(2)})`}
      </Btn>
      {compose && (
        <ComposeEmailModal
          to={to}
          subject={`Invoice copies — ${customer.company || customer.companyContact || "Windscreen Repairs Bristol"}`}
          defaultBody={`Please find attached copies of the following invoice${chosen.length === 1 ? "" : "s"}:\n\n${chosen.map(i => `${i.sageInvoiceNo} — ${fmtDate(i.date)} — £${(parseFloat(i.total) || 0).toFixed(2)}${i.paid ? " (paid)" : ""}`).join("\n")}\n\nTotal: £${total.toFixed(2)}\n\nWindscreen Repairs (Bristol)\n07946 222246`}
          sending={sending}
          onSend={async (message) => { setCompose(false); await send(message); }}
          onClose={() => setCompose(false)}
        />
      )}
    </Modal>
  );
}

// Lets a single payment be applied across several of a customer's separate unpaid
// invoices at once — e.g. one bank transfer that clears three different invoices.
function RecordPaymentModal({ customer, data, onClose }) {
  const unpaid = getUnpaidInvoices(data, customer.id);
  const [selected, setSelected] = useState(() => {
    const s = {}; unpaid.forEach(inv => { s[inv.id] = true; }); return s;
  });
  const [paidDate, setPaidDate] = useState(todayISO());
  const [payMethod, setPayMethod] = useState("Bank Transfer");
  const [payRef, setPayRef] = useState("");
  const toggle = (id) => setSelected(s => ({ ...s, [id]: !s[id] }));
  const selectedInvoices = unpaid.filter(inv => selected[inv.id]);
  const total = selectedInvoices.reduce((s, inv) => s + (parseFloat(inv.total)||0), 0);

  function describeInvoice(inv) {
    if (inv.lineItems?.length > 1) {
      const regs = inv.lineItems.map(li => {
        const j2 = data.jobs.find(x => x.id === li.jobId);
        const v2 = j2?.vehicleId ? data.vehicles.find(v => v.id === j2.vehicleId) : null;
        return v2?.reg;
      }).filter(Boolean);
      return regs.join(", ") || "Combined invoice";
    }
    return [inv.job?.jobType, inv.vehicle?.reg].filter(Boolean).join(" · ") || "—";
  }

  async function confirm() {
    if (selectedInvoices.length === 0) return;
    const selectedIds = new Set(selectedInvoices.map(inv => inv.id));
    const invoices = data.invoices.map(inv => selectedIds.has(inv.id) ? { ...inv, paid: true, paidDate, paymentMethod: payMethod, paymentRef: payRef } : inv);
    const coveredJobIds = new Set(selectedInvoices.flatMap(inv => jobIdsForInvoice(inv)));
    const jobs = data.jobs.map(j => coveredJobIds.has(j.id) ? { ...j, status: "Paid" } : j);
    queueSageGroupPayment(selectedInvoices.filter(inv => !inv.sagePaymentId).map(inv => inv.id));
    try {
      await saveAndReload({ ...data, invoices, jobs });
    } catch (e) {
      alert("Save failed: " + (e?.message || e));
    }
  }

  return (
    <Modal title="Record Payment" onClose={onClose}>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 14px" }}>Tick whichever invoices this payment covers — untick any that aren't included. In Sage it's recorded against each ticked invoice with the same date and reference.</p>
      {unpaid.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>Nothing outstanding for this customer</p>}
      {unpaid.map(inv => (
        <label key={inv.id} style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:6, cursor:"pointer", background: selected[inv.id] ? "#EFF6FF" : "#fff" }}>
          <input type="checkbox" checked={!!selected[inv.id]} onChange={() => toggle(inv.id)} style={{ width:18, height:18 }} />
          <div style={{ flex:1 }}>
            <div style={{ fontWeight:600, fontSize:14, color:"#111827" }}>{describeInvoice(inv)}</div>
            <div style={{ fontSize:12, color:"#9CA3AF" }}>{fmtDate(inv.job?.date || inv.createdAt)}{inv.sageInvoiceNo ? ` · Inv ${inv.sageInvoiceNo}` : ""}</div>
          </div>
          <div style={{ fontWeight:700, fontSize:14, color:"#111827" }}>£{(parseFloat(inv.total)||0).toFixed(2)}</div>
        </label>
      ))}
      {unpaid.length > 0 && (
        <>
          <Field label="Payment Date"><Input type="date" value={paidDate} onChange={setPaidDate} /></Field>
          <Field label="Payment Method">
            <select value={payMethod} onChange={e => setPayMethod(e.target.value)} style={{ width:"100%", padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:14, color:"#374151", fontFamily:"inherit" }}>
              {["Bank Transfer","Card","Cash","Cheque"].map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
          <Field label="Reference (optional)"><Input value={payRef} onChange={setPayRef} placeholder="e.g. bank ref, receipt no." /></Field>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", background:"#F0FDF4", border:"1px solid #BBF7D0", borderRadius:8, padding:"12px 14px", margin:"14px 0" }}>
            <span style={{ fontSize:14, fontWeight:700, color:"#065F46" }}>Total for this payment</span>
            <span style={{ fontSize:18, fontWeight:800, color:"#065F46" }}>£{total.toFixed(2)}</span>
          </div>
          <Btn onClick={confirm} disabled={selectedInvoices.length===0} style={{ width:"100%", justifyContent:"center" }}>
            ✅ Mark {selectedInvoices.length} Invoice{selectedInvoices.length===1?"":"s"} as Paid
          </Btn>
        </>
      )}
    </Modal>
  );
}

// Full Account Statement for a chosen date period — shows charges AND payments received
// in that window with a running balance, unlike the quick "current balance owed" statement.
function AccountStatementModal({ customer, data, onClose }) {
  const startOfMonth = (() => { const d = new Date(); d.setDate(1); return d.toISOString().split("T")[0]; })();
  const [fromDate, setFromDate] = useState(startOfMonth);
  const [toDate, setToDate] = useState(todayISO());
  const [status, setStatus] = useState(null); // null | "previewing" | "sending" | "sent" | "error"
  const [showCompose, setShowCompose] = useState(false);

  const { opening, rows, closing } = buildAccountStatementRows(data, customer, fromDate, toDate);
  const totalCharges = rows.filter(r => r.type === "charge").reduce((s, r) => s + r.amount, 0);
  const totalPayments = rows.filter(r => r.type === "payment").reduce((s, r) => s - r.amount, 0);

  async function preview() {
    setStatus("previewing");
    try { await previewAccountStatementPdf(data, customer, fromDate, toDate); }
    catch (e) { alert("Couldn't build the preview: " + (e?.message || e)); }
    setStatus(null);
  }

  return (
    <Modal title="Account Statement" onClose={onClose}>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 14px" }}>Choose a date range to include both charges and payments received, with a running balance — not just what's currently outstanding.</p>
      <div style={{ display:"flex", gap:10 }}>
        <div style={{ flex:1 }}><Field label="From"><Input type="date" value={fromDate} onChange={setFromDate} /></Field></div>
        <div style={{ flex:1 }}><Field label="To"><Input type="date" value={toDate} onChange={setToDate} /></Field></div>
      </div>

      <div style={{ background:"#F9FAFB", border:"1px solid #F3F4F6", borderRadius:8, padding:"10px 12px", margin:"6px 0 14px", fontSize:13 }}>
        <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}><span style={{ color:"#6B7280" }}>Opening balance</span><span style={{ fontWeight:700 }}>£{opening.toFixed(2)}</span></div>
        <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}><span style={{ color:"#6B7280" }}>Charges in period</span><span style={{ fontWeight:700, color:"#1E3A5F" }}>£{totalCharges.toFixed(2)}</span></div>
        <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}><span style={{ color:"#6B7280" }}>Payments received</span><span style={{ fontWeight:700, color:"#059669" }}>−£{totalPayments.toFixed(2)}</span></div>
        <div style={{ display:"flex", justifyContent:"space-between", borderTop:"1px solid #E5E7EB", marginTop:6, paddingTop:6 }}><span style={{ fontWeight:700 }}>Closing balance</span><span style={{ fontWeight:800 }}>£{closing.toFixed(2)}</span></div>
      </div>
      {(() => {
        const owedNow = getUnpaidInvoices(data, customer.id).reduce((t, i) => t + (parseFloat(i.total) || 0), 0);
        return toDate >= todayISO() && Math.abs(owedNow - closing) > 0.01 ? (
          <p style={{ fontSize:12, color:"#B45309", background:"#FFFBEB", border:"1px solid #FDE68A", borderRadius:8, padding:"8px 10px", margin:"-6px 0 14px" }}>
            ⚠️ Unpaid invoices in the app add up to £{owedNow.toFixed(2)}, but this statement closes at £{closing.toFixed(2)} — usually an invoice dated after today or a payment date that needs checking.
          </p>
        ) : null;
      })()}

      {rows.length === 0 ? (
        <p style={{ fontSize:13, color:"#9CA3AF", textAlign:"center", margin:"0 0 14px" }}>No charges or payments in this period.</p>
      ) : (
        <div style={{ maxHeight:220, overflowY:"auto", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:14 }}>
          {rows.map((r, i) => (
            <div key={i} style={{ display:"flex", justifyContent:"space-between", gap:8, padding:"8px 12px", borderBottom: i < rows.length-1 ? "1px solid #F3F4F6" : "none", fontSize:13 }}>
              <span style={{ color:"#9CA3AF", width:80, flexShrink:0 }}>{fmtDate(r.date)}</span>
              <span style={{ flex:1, color:"#374151" }}>{r.description}</span>
              <span style={{ fontWeight:700, color: r.type === "payment" ? "#059669" : "#111827" }}>{r.type === "payment" ? "−" : ""}£{Math.abs(r.amount).toFixed(2)}</span>
            </div>
          ))}
        </div>
      )}

      <div style={{ display:"flex", gap:8, flexWrap:"wrap" }}>
        <Btn variant="ghost" onClick={preview} disabled={status==="previewing"} style={{ flex:1, justifyContent:"center" }}>
          {status==="previewing" ? "Building…" : "👁️ Preview PDF"}
        </Btn>
        {getRecipientEmail(customer, "receivesStatements") && (
          <Btn onClick={() => setShowCompose(true)} style={{ flex:1, justifyContent:"center" }}>✉️ Email Statement</Btn>
        )}
      </div>

      {showCompose && (
        <ComposeEmailModal
          to={getRecipientEmail(customer, "receivesStatements")}
          subject={`Statement of Account — ${customer.company || customer.companyContact || "Windscreen Repairs Bristol"} (${fmtDate(fromDate)} to ${fmtDate(toDate)})`}
          defaultBody={`Please find our statement attached for ${fmtDate(fromDate)} to ${fmtDate(toDate)}, showing a closing balance of £${closing.toFixed(2)}.\n\nWindscreen Repairs (Bristol)\n07946 222246`}
          onSend={async (message) => {
            try { await emailAccountStatementToCustomer(data, customer, fromDate, toDate, message); setShowCompose(false); alert("Statement sent."); }
            catch (e) { alert("Couldn't send the statement: " + (e?.message || e)); }
          }}
          onClose={() => setShowCompose(false)}
        />
      )}
    </Modal>
  );
}

// Picker for openDaySheet — lists every date this customer has at least one job on,
// most recent first, flagging days with more than one vehicle since that's the
// main use case (several vehicles done on the same visit).
function DaySheetModal({ customer, data, onClose }) {
  const byDate = {};
  data.jobs.filter(j => j.customerId === customer.id).forEach(j => {
    if (!j.date) return;
    byDate[j.date] = (byDate[j.date] || 0) + 1;
  });
  const dates = Object.keys(byDate).sort((a,b) => b.localeCompare(a));
  const [includePhotos, setIncludePhotos] = useState(true);

  return (
    <Modal title="Day Sheet" onClose={onClose}>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 12px" }}>Pick a date to generate one combined sheet for every job done for {customer.company || customer.companyContact || "this customer"} that day.</p>
      <label style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", background:"#F8FAFC", border:"1px solid #E5E7EB", borderRadius:8, marginBottom:12, cursor:"pointer" }}>
        <input type="checkbox" checked={includePhotos} onChange={e => setIncludePhotos(e.target.checked)} style={{ width:18, height:18 }} />
        <span style={{ fontSize:14, fontWeight:600, color:"#111827" }}>📷 Include before &amp; after photos</span>
      </label>
      {dates.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No jobs found for this customer.</p>}
      {dates.map(d => (
        <button key={d} onClick={() => { openDaySheet(data, customer, d, includePhotos); onClose(); }}
          style={{ display:"flex", justifyContent:"space-between", alignItems:"center", width:"100%", textAlign:"left", padding:"10px 12px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:6, background: byDate[d]>1 ? "#EFF6FF" : "#fff", cursor:"pointer", fontFamily:"inherit" }}>
          <span style={{ fontSize:14, fontWeight:600, color:"#111827" }}>{fmtDate(d)}</span>
          <span style={{ fontSize:12, fontWeight:700, color: byDate[d]>1 ? "#1E3A5F" : "#9CA3AF" }}>{byDate[d]} vehicle{byDate[d]===1?"":"s"}</span>
        </button>
      ))}
    </Modal>
  );
}

// ── iCal Export ──────────────────────────────────────────────────────────────
function addToCalendar(job, customer, vehicle) {
  if (!job.date) { alert("Job has no date set."); return; }

  // Build start datetime
  const [y, m, d] = job.date.split("-").map(Number);
  const [h, min]  = job.jobTime ? job.jobTime.split(":").map(Number) : [9, 0];
  const start = new Date(y, m - 1, d, h, min, 0);
  const end   = new Date(start.getTime() + 60 * 60 * 1000); // 1hr duration

  function icsDate(dt) {
    const pad = n => String(n).padStart(2, "0");
    return `${dt.getFullYear()}${pad(dt.getMonth()+1)}${pad(dt.getDate())}T${pad(dt.getHours())}${pad(dt.getMinutes())}00`;
  }

  const company  = customer?.company  || "Unknown Company";
  const driver   = job.driverName     || "";
  const reg      = vehicle?.reg       || "";
  const car      = vehicle ? `${vehicle.make} ${vehicle.model} ${reg}`.trim() : "";
  const location = [job.locAddress1, job.locAddress2, job.locTown, job.locPostcode].filter(Boolean).join(", ");
  // Calendar "Location" is just the postcode — Maps finds it reliably and it fits the
  // calendar line. The full address still goes in the notes. (No postcode → full address.)
  const calLocation = (job.locPostcode || "").trim().toUpperCase() || location;

  const title    = `Windscreen Repair — ${company}${driver ? ` (${driver})` : ""}${car ? ` · ${car}` : ""}`;
  const notes    = [
    driver   ? `Driver: ${driver}`   : "",
    car      ? `Vehicle: ${car}`     : "",
    location ? `Location: ${location}` : "",
    job.damageType ? `Damage: ${job.damageType}${job.damageSide ? ` · ${job.damageSide}` : ""}${job.damagePosition ? ` · ${job.damagePosition}` : ""}` : "",
    job.paymentType === "Insurance" && job.insuranceCo ? `Insurance: ${job.insuranceCo} · ${job.claimNo || ""}` : "",
    job.notes ? `Notes: ${job.notes}` : "",
  ].filter(Boolean).join("\\n");

  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Windscreen Repairs Bristol//CRM//EN",
    "BEGIN:VEVENT",
    `UID:${job.id}@windscreen-crm`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${title}`,
    calLocation ? `LOCATION:${calLocation}` : "",
    notes    ? `DESCRIPTION:${notes}` : "",
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter(Boolean).join("\r\n");

  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  a.href     = url;
  a.download = `job-${job.date}-${company.replace(/\s+/g, "-")}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── Reminders → iPhone Calendar ──────────────────────────────────────────────
// A web app can't wake itself up to alert you, so each reminder is added to the phone's
// own Calendar as an event with an alert at the reminder time. The phone then alerts
// you on time, even with the app closed. (No time set → alert at 9am that day.)
const CAL_PENDING_KEY = "wscrm_cal_pending";   // reminder waiting to be added (shown as a bar)
const CAL_ADDED_KEY   = "wscrm_cal_added";     // reminder id → "date time" it was added for
function calAddedMap() { try { return JSON.parse(localStorage.getItem(CAL_ADDED_KEY) || "{}"); } catch { return {}; } }
function reminderCalKey(r) { return `${r.dueDate || ""} ${r.dueTime || ""}`; }
function isReminderInCalendar(r) { return calAddedMap()[r.id] === reminderCalKey(r); }
function setCalendarPending(id) { try { localStorage.setItem(CAL_PENDING_KEY, id); } catch {} }

// Time off → iPhone Calendar (.ics). Whole days become an all-day event; set hours become
// a timed event. Opening the file on the iPhone offers "Add to Calendar".
function addTimeOffToCalendar(t) {
  if (!t?.startDate) return;
  const pad = n => String(n).padStart(2, "0");
  const ymd = iso => iso.replace(/-/g, "");
  const nextDay = iso => { const [y, m, d] = iso.split("-").map(Number); const dt = new Date(y, m - 1, d + 1); return `${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}`; };
  const esc = x => String(x || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const end = t.endDate || t.startDate;
  const timed = t.startTime && t.endTime;
  const title = `🏖️ Time off${t.reason ? ` — ${t.reason}` : ""}`;
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Windscreen Repairs Bristol//CRM//EN",
    "BEGIN:VEVENT",
    `UID:timeoff-${t.id}@windscreen-crm`,
    `DTSTAMP:${ymd(todayISO())}T000000`,
    ...(timed
      ? [`DTSTART:${ymd(t.startDate)}T${t.startTime.replace(":", "")}00`, `DTEND:${ymd(end)}T${t.endTime.replace(":", "")}00`]
      : [`DTSTART;VALUE=DATE:${ymd(t.startDate)}`, `DTEND;VALUE=DATE:${nextDay(end)}`]),
    `SUMMARY:${esc(title)}`,
    "TRANSP:OPAQUE",
    "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
  const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = `time-off-${t.startDate}.ics`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function addReminderToCalendar(r, data) {
  if (!r?.dueDate) return;
  const [y, m, d] = r.dueDate.split("-").map(Number);
  const [h, min] = r.dueTime ? r.dueTime.split(":").map(Number) : [9, 0];
  const start = new Date(y, m - 1, d, h, min, 0);
  const end = new Date(start.getTime() + 15 * 60 * 1000);
  const pad = n => String(n).padStart(2, "0");
  const icsDate = dt => `${dt.getFullYear()}${pad(dt.getMonth()+1)}${pad(dt.getDate())}T${pad(dt.getHours())}${pad(dt.getMinutes())}00`;
  const esc = t => String(t || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const cust = r.customerId ? (data?.customers || []).find(c => c.id === r.customerId) : null;
  const company = cust ? (cust.company || cust.companyContact || "") : "";
  const who = r.contactName || company || "contact";
  const title = `📞 Call ${who}${company && company !== who ? ` (${company})` : ""}`;
  const notes = [
    r.phone ? `Phone: ${r.phone}` : "",
    r.note ? `About: ${r.note}` : "",
    "Mark it done in the Windscreen Repairs app afterwards.",
  ].filter(Boolean).join("\n");
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Windscreen Repairs Bristol//CRM//EN",
    "BEGIN:VEVENT",
    `UID:reminder-${r.id}@windscreen-crm`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${esc(title)}`,
    `DESCRIPTION:${esc(notes)}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${esc(title)}`,
    "TRIGGER:-PT0M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `reminder-${r.dueDate}-${who.replace(/[^a-z0-9]+/gi, "-")}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  try {
    const map = calAddedMap(); map[r.id] = reminderCalKey(r);
    localStorage.setItem(CAL_ADDED_KEY, JSON.stringify(map));
    if (localStorage.getItem(CAL_PENDING_KEY) === r.id) localStorage.removeItem(CAL_PENDING_KEY);
  } catch {}
}

// Small button used on reminder cards: "📅 Calendar", or "✓ In Calendar" once added
function ReminderCalButton({ r, data }) {
  const [added, setAdded] = useState(() => isReminderInCalendar(r));
  return (
    <button onClick={e => { e.stopPropagation(); addReminderToCalendar(r, data); setAdded(true); }}
      style={{ background: added ? "#ECFDF5" : "#EFF6FF", color: added ? "#059669" : "#1D4ED8", border:"none", borderRadius:8, padding:"8px 12px", fontSize:13, fontWeight:700, cursor:"pointer", whiteSpace:"nowrap", fontFamily:"inherit" }}>
      {added ? "✓ In Calendar" : "📅 Add to Calendar"}
    </button>
  );
}

// ── Auto-send to Sage ──────────────────────────────────────────────────────────
// After an invoice is saved (created, edited or marked paid), its id is put in a small
// queue on this device. Once the page has reloaded — by which time the save has reached
// the cloud — the bar below sends each one to Sage (customer → invoice → payment) and
// shows what happened. Anything that fails stays in the queue with a Retry button.
const SAGE_QUEUE_KEY = "wscrm_sage_queue";
const SAGE_RESULTS_KEY = "wscrm_sage_results";
const SAGE_AUTO_KEY = "wscrm_sage_auto";
const sageAutoOn = () => { try { return localStorage.getItem(SAGE_AUTO_KEY) !== "off"; } catch { return true; } };
const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || "") || d; } catch { return d; } };
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
function queueSageSync(invoiceId, update = false) {
  if (!invoiceId || !sageAutoOn()) return;
  const q = readJSON(SAGE_QUEUE_KEY, []);
  const old = q.find(x => x.invoiceId === invoiceId);
  const rest = q.filter(x => x.invoiceId !== invoiceId);
  writeJSON(SAGE_QUEUE_KEY, [...rest, { invoiceId, update: !!(update || old?.update), state: "new" }]);
}
// One bank payment covering several invoices → one payment in Sage split across them
function queueSageGroupPayment(invoiceIds) {
  if (!sageAutoOn() || !invoiceIds?.length) return;
  if (invoiceIds.length === 1) return queueSageSync(invoiceIds[0]);
  const q = readJSON(SAGE_QUEUE_KEY, []).filter(x => !invoiceIds.includes(x.invoiceId));
  writeJSON(SAGE_QUEUE_KEY, [...q, { invoiceId: "group-" + invoiceIds.join("-").slice(0, 60), groupIds: invoiceIds, state: "new" }]);
}
// What changed on an edited invoice, as far as Sage cares (lines and amounts)
const sageFieldsOf = inv => JSON.stringify([inv?.details || "", money2(inv?.labour), money2(inv?.parts), money2(inv?.total), (inv?.lineItems || []).map(li => [li.description || "", money2(li.price)])]);
function money2(v) { return (Math.round((parseFloat(v) || 0) * 100) / 100).toFixed(2); }
// Decide what to queue after an invoice save. Asks before changing an existing Sage invoice.
function queueAfterInvoiceSave(before, after) {
  if (!sageAutoOn() || !after) return;
  if (!after.sageInvoiceId) return queueSageSync(after.id);
  const changed = before && sageFieldsOf(before) !== sageFieldsOf(after);
  const update = changed && window.confirm(`Also update ${after.sageInvoiceNo || "the invoice"} in Sage with these changes?\n\n(Sage's lines will be replaced with the app's. Not possible if it's already been paid in Sage.)`);
  if (update || (after.paid && !after.sagePaymentId)) queueSageSync(after.id, update);
}

function SageAutoSync({ data }) {
  const [queue, setQueue] = useState(() => readJSON(SAGE_QUEUE_KEY, []));
  const [results, setResults] = useState(() => readJSON(SAGE_RESULTS_KEY, []));
  const running = useRef(false);
  const save = q => { writeJSON(SAGE_QUEUE_KEY, q); setQueue(q); };
  const groupLabel = x => { const ids = x.groupIds || []; const tot = ids.reduce((t, id) => t + (parseFloat(data.invoices.find(i => i.id === id)?.total) || 0), 0); return `One payment for ${ids.length} invoices · ${invLabel(ids[0]).split(" · ").slice(-2, -1)[0] || ""} · £${tot.toFixed(2)}`; };
  const invLabel = id => { const i = data.invoices.find(x => x.id === id); const j = i && data.jobs.find(x => x.id === i.jobId); const c = j && data.customers.find(x => x.id === j.customerId); return `${i?.sageInvoiceNo ? i.sageInvoiceNo + " · " : ""}${c ? (c.company || c.companyContact) : "Invoice"}${i ? ` · £${parseFloat(i.total || 0).toFixed(2)}` : ""}`; };

  async function process(items, extra = {}) {
    if (running.current) return;
    running.current = true;
    let q = readJSON(SAGE_QUEUE_KEY, []);
    let changedLocal = false;
    for (const item of items) {
      if (!navigator.onLine) { q = q.map(x => x.invoiceId === item.invoiceId ? { ...x, state: "error", message: "You're offline — tap Retry once you have signal." } : x); continue; }
      q = q.map(x => x.invoiceId === item.invoiceId ? { ...x, state: "working" } : x); save(q);
      if (item.groupIds) {
        // 1) make sure every invoice is in Sage (without paying them one by one)
        let err = "";
        for (const id of item.groupIds) {
          const inv = loadData().invoices.find(i => i.id === id);
          if (!inv || inv.sageInvoiceId) continue;
          let c;
          try { c = await sageApi("/api/sage?action=sync-invoice", { invoiceId: id, skipPayment: true }); } catch (e) { c = { error: e?.message || String(e) }; }
          if (c.needs || c.error) { err = `${inv.sageInvoiceNo || "One invoice"} isn't in Sage yet — open it and push it first. (${c.message || c.error})`; break; }
          if (c.sageInvoiceId || c.sageCustomerId) {
            changedLocal = true;
            await silentSave(cur => ({
              invoices: cur.invoices.map(i => i.id === id && c.sageInvoiceId ? { ...i, sageInvoiceId: c.sageInvoiceId, sageInvoiceNo: c.sageInvoiceNo } : i),
              customers: c.sageCustomerId ? cur.customers.map(cu => cu.id === c.customerId ? { ...cu, sageId: c.sageCustomerId } : cu) : cur.customers,
            }));
          }
        }
        // 2) one payment across all of them
        let r = {};
        if (!err) {
          try { r = await sageApi("/api/sage?action=push-payment", { invoiceIds: item.groupIds }); } catch (e) { r = { error: e?.message || String(e) }; }
          if (r.error) err = r.error;
        }
        if (err) { q = q.map(x => x.invoiceId === item.invoiceId ? { ...x, state: "error", message: err } : x); save(q); continue; }
        if ((r.paidIds || []).length || (r.alreadyPaidIds || []).length) {
          changedLocal = true;
          const paid = new Set(r.paidIds || []), already = new Set(r.alreadyPaidIds || []);
          const pid = id => (r.paymentIdByInvoice || {})[id] || r.sagePaymentId;
          await silentSave(cur => ({ invoices: cur.invoices.map(i => paid.has(i.id) ? { ...i, sagePaymentId: pid(i.id) } : already.has(i.id) ? { ...i, sagePaymentId: "PAID_IN_SAGE" } : i) }));
        }
        const steps = [];
        if (r.sagePaymentId) steps.push(`Recorded one £${(parseFloat(r.amount) || 0).toFixed(2)} payment in Sage across ${r.invoices.join(", ")}`);
        if (r.separate && (r.invoices || []).length) steps.push(`Recorded ${r.invoices.length} payments in Sage (one per invoice — your Sage plan can't split one payment), £${(parseFloat(r.amount) || 0).toFixed(2)} in total: ${r.invoices.join(", ")}`);
        if ((r.alreadyPaid || []).length) steps.push(`Already paid in Sage: ${r.alreadyPaid.join(", ")}`);
        const res = { id: item.groupIds[0], at: Date.now(), steps, warnings: r.skipped || [] };
        const rs = [...readJSON(SAGE_RESULTS_KEY, []), res].slice(-10); writeJSON(SAGE_RESULTS_KEY, rs); setResults(rs);
        q = q.filter(x => x.invoiceId !== item.invoiceId); save(q);
        continue;
      }
      let r;
      try { r = await sageApi("/api/sage?action=sync-invoice", { invoiceId: item.invoiceId, update: item.update, ...(extra[item.invoiceId] || {}) }); }
      catch (e) { r = { error: e?.message || String(e) }; }
      if (r.needs) { q = q.map(x => x.invoiceId === item.invoiceId ? { ...x, state: "needs", needs: r.needs, message: r.message } : x); save(q); continue; }
      if (r.sageInvoiceId || r.sagePaymentId || r.sageCustomerId) {
        changedLocal = true;
        await silentSave(cur => ({
          invoices: cur.invoices.map(i => i.id !== item.invoiceId ? i : { ...i,
            ...(r.sageInvoiceId ? { sageInvoiceId: r.sageInvoiceId, sageInvoiceNo: r.sageInvoiceNo } : {}),
            ...(r.sagePaymentId ? { sagePaymentId: r.sagePaymentId } : {}) }),
          customers: r.sageCustomerId ? cur.customers.map(c => c.id === r.customerId ? { ...c, sageId: r.sageCustomerId } : c) : cur.customers,
        }));
      }
      if (r.error) { q = q.map(x => x.invoiceId === item.invoiceId ? { ...x, state: "error", message: r.error, steps: r.steps } : x); save(q); continue; }
      const res = { id: item.invoiceId, at: Date.now(), steps: r.steps || [], warnings: r.warnings || [] };
      if (res.steps.length || res.warnings.length) { const rs = [...readJSON(SAGE_RESULTS_KEY, []), res].slice(-10); writeJSON(SAGE_RESULTS_KEY, rs); setResults(rs); }
      q = q.filter(x => x.invoiceId !== item.invoiceId); save(q);
    }
    save(q);
    running.current = false;
    // Reload once so every screen shows the new Sage numbers / payment ticks
    if (changedLocal && !q.some(x => x.state === "working")) window.location.reload();
  }

  useEffect(() => {
    const fresh = readJSON(SAGE_QUEUE_KEY, []).filter(x => x.state === "new" || x.state === "working");
    if (fresh.length) process(fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismissResults = () => { writeJSON(SAGE_RESULTS_KEY, []); setResults([]); };
  if (!queue.length && !results.length) return null;
  const btn = (bg, fg) => ({ background:bg, color:fg, border:"none", borderRadius:8, padding:"8px 12px", fontSize:13, fontWeight:700, cursor:"pointer", fontFamily:"inherit" });

  return (
    <div style={{ marginBottom:14 }}>
      {queue.map(x => (
        <div key={x.invoiceId} style={{ background: x.state === "error" ? "#FEF2F2" : x.state === "needs" ? "#FFFBEB" : "#EFF6FF", border:`1px solid ${x.state === "error" ? "#FECACA" : x.state === "needs" ? "#FDE68A" : "#BFDBFE"}`, borderRadius:12, padding:"10px 12px", marginBottom:8 }}>
          <div style={{ fontSize:13, fontWeight:800, color:"#1E3A5F" }}>{x.state === "error" ? "⚠️ Not sent to Sage" : x.state === "needs" ? "❓ Sage needs a decision" : "⏳ Sending to Sage…"}</div>
          <div style={{ fontSize:12, color:"#374151", marginTop:2 }}>{x.groupIds ? groupLabel(x) : invLabel(x.invoiceId)}</div>
          {x.message && <div style={{ fontSize:12, color:"#374151", marginTop:6, whiteSpace:"pre-wrap" }}>{x.message}</div>}
          {(x.steps || []).map((st, i) => <div key={i} style={{ fontSize:12, color:"#059669", marginTop:4 }}>✓ {st}</div>)}
          {(x.state === "error" || x.state === "needs") && (
            <div style={{ display:"flex", gap:8, marginTop:8, flexWrap:"wrap" }}>
              {x.state === "error" && <button style={btn("#1E3A5F", "#fff")} onClick={() => process([x])}>Retry</button>}
              {x.needs === "customer" && <button style={btn("#1E3A5F", "#fff")} onClick={() => process([x], { [x.invoiceId]: { confirmCustomer: true } })}>Create new customer in Sage</button>}
              {x.needs === "invoice" && <button style={btn("#1E3A5F", "#fff")} onClick={() => process([x], { [x.invoiceId]: { confirmInvoice: true } })}>It's not in Sage — create it</button>}
              <button style={btn("#fff", "#374151")} onClick={() => save(readJSON(SAGE_QUEUE_KEY, []).filter(y => y.invoiceId !== x.invoiceId))}>Not now</button>
            </div>
          )}
        </div>
      ))}
      {results.length > 0 && (
        <div style={{ background:"#ECFDF5", border:"1px solid #A7F3D0", borderRadius:12, padding:"10px 12px" }}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
            <div style={{ fontSize:13, fontWeight:800, color:"#065F46" }}>✅ Sent to Sage</div>
            <button onClick={dismissResults} style={{ background:"none", border:"none", fontSize:13, fontWeight:700, color:"#065F46", cursor:"pointer", fontFamily:"inherit" }}>OK</button>
          </div>
          {results.map((r, i) => (
            <div key={i} style={{ marginTop:6 }}>
              <div style={{ fontSize:12, fontWeight:700, color:"#374151" }}>{invLabel(r.id)}</div>
              {r.steps.map((st, k) => <div key={k} style={{ fontSize:12, color:"#059669" }}>✓ {st}</div>)}
              {r.warnings.map((w, k) => <div key={k} style={{ fontSize:12, color:"#B45309" }}>⚠️ {w}</div>)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Bar shown straight after a reminder is saved (or moved to a new date), so it can be
// put in the phone's Calendar with one tap.
function CalendarPrompt({ data }) {
  const [pendingId, setPendingId] = useState(() => { try { return localStorage.getItem(CAL_PENDING_KEY); } catch { return null; } });
  const r = pendingId ? (data.reminders || []).find(x => x.id === pendingId && !x.done) : null;
  if (!r) return null;
  const dismiss = () => { try { localStorage.removeItem(CAL_PENDING_KEY); } catch {} setPendingId(null); };
  return (
    <div style={{ background:"#1D4ED8", color:"#fff", borderRadius:12, padding:"12px 14px", marginBottom:14, boxShadow:"0 2px 8px rgba(29,78,216,.3)" }}>
      <div style={{ fontSize:14, fontWeight:700 }}>📅 Put this reminder in your iPhone Calendar</div>
      <div style={{ fontSize:13, opacity:.9, marginTop:2 }}>Call {r.contactName || "contact"} · {fmtDate(r.dueDate)}{r.dueTime ? ` at ${r.dueTime}` : " (alert at 9am)"} — your phone will alert you even with the app closed.</div>
      <div style={{ display:"flex", gap:8, marginTop:10 }}>
        <button onClick={() => { addReminderToCalendar(r, data); setPendingId(null); }} style={{ flex:1, background:"#fff", color:"#1D4ED8", border:"none", borderRadius:8, padding:"10px 12px", fontSize:14, fontWeight:800, cursor:"pointer", fontFamily:"inherit" }}>📅 Add to iPhone Calendar</button>
        <button onClick={dismiss} style={{ background:"rgba(255,255,255,.15)", color:"#fff", border:"1.5px solid rgba(255,255,255,.4)", borderRadius:8, padding:"10px 12px", fontSize:14, fontWeight:700, cursor:"pointer", fontFamily:"inherit" }}>Not now</button>
      </div>
    </div>
  );
}

// ── Job Detail ────────────────────────────────────────────────────────────────
function JobDetail({ data, id, from, setView }) {
  const job = data.jobs.find(j => j.id === id);
  const [showEdit,    setShowEdit]    = useState(false);
  const [showInvoice, setShowInvoice] = useState(false);
  const [showEditInvoice, setShowEditInvoice] = useState(false);
  const [emailStatus, setEmailStatus] = useState(null); // null | "previewing" | "previewed" | "sending" | "sent" | "error"
  const [showComposeInvoice, setShowComposeInvoice] = useState(false);
  const [showBillTo, setShowBillTo] = useState(false);
  const [includeJobCard, setIncludeJobCard] = useState(false);
  const [showReminder, setShowReminder] = useState(false);
  const [payDate, setPayDate] = useState(todayISO());
  const [payMethod, setPayMethod] = useState("Bank Transfer");
  const [payRef, setPayRef] = useState("");
  const [showPayForm, setShowPayForm] = useState(false);
  const [pushingInvoice, setPushingInvoice] = useState(false);
  const [pushingPayment, setPushingPayment] = useState(false);
  if (!job) return <p>Not found</p>;

  const customer   = data.customers.find(c => c.id === job.customerId);
  const vehicle    = data.vehicles.find(v => v.id === job.vehicleId);
  const technician = data.technicians.find(t => t.id === job.technicianId);
  const invoice    = findInvoiceForJob(data, id);

  // Creates this invoice in Sage (manual button). The server builds the Sage invoice from
  // the saved invoice, posts it to sales account 4000 with no VAT, and saves the Sage
  // invoice number straight back onto the invoice.
  // Records this invoice's payment in Sage (bank 1200), against the linked Sage invoice.
  // The server checks Sage first — if it's already paid there, nothing is added.
  async function pushPaymentToSage() {
    if (!invoice) return;
    if (!window.confirm(`Record the £${parseFloat(invoice.total).toFixed(2)} payment in Sage against ${invoice.sageInvoiceNo}?`)) return;
    setPushingPayment(true);
    try {
      const j = await sageApi("/api/sage?action=push-payment", { invoiceId: invoice.id });
      const marker = j.alreadyPaid ? "PAID_IN_SAGE" : j.sagePaymentId;
      const invoices = data.invoices.map(i => i.id === invoice.id ? { ...i, sagePaymentId: marker } : i);
      alert(j.alreadyPaid ? `☑️ ${j.sageInvoiceNo} is already paid in Sage — nothing added.` : `✅ Payment recorded in Sage against ${j.sageInvoiceNo}.`);
      await saveAndReload({ ...data, invoices }, { screen:"jobDetail", id, from });
    } catch (e) {
      setPushingPayment(false);
      alert("Couldn't push payment to Sage: " + (e?.message || e));
    }
  }

  async function pushInvoiceToSage(force = false) {
    if (!invoice || !customer) return;
    if (!force) {
      const paidNote = invoice.paid ? "\n\nNote: this is marked Paid in the app — Sage will show it as unpaid until payments are added in the next stage." : "";
      if (!window.confirm(`Create this invoice (£${parseFloat(invoice.total).toFixed(2)}) in Sage for ${customer.company || customer.companyContact}?${paidNote}`)) return;
    }
    setPushingInvoice(true);
    try {
      const session = await getSession();
      const res = await fetch("/api/sage?action=push-invoice", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token || ""}` },
        body: JSON.stringify({ invoiceId: invoice.id, force }),
      });
      const json = await readSageReply(res);
      if (res.status === 409 && json.needsConfirm) {
        setPushingInvoice(false);
        if (window.confirm(json.error + "\n\nTap OK only if you're sure it is NOT already in Sage and you want it created.")) return pushInvoiceToSage(true);
        return;
      }
      if (!res.ok) throw new Error(json.error || `Server error (${res.status})`);
      const invoices = data.invoices.map(i => i.id === invoice.id ? { ...i, sageInvoiceId: json.sageInvoiceId, sageInvoiceNo: json.sageInvoiceNo } : i);
      alert(`✅ Created in Sage as invoice ${json.sageInvoiceNo}.` + (json.warning ? "\n\n⚠️ " + json.warning : ""));
      await saveAndReload({ ...data, invoices }, { screen:"jobDetail", id, from });
    } catch (e) {
      setPushingInvoice(false);
      alert("Couldn't push to Sage: " + (e?.message || e));
    }
  }

  function invoicePayload() {
    // A combined Trade invoice covers more than one job (one line item per vehicle) —
    // when the Job Card is included, build one card per covered job, not just the job
    // this detail screen happens to be showing, so every vehicle's sheet gets attached.
    const coveredJobIds = jobIdsForInvoice(invoice);
    const coveredJobs = (coveredJobIds.length ? coveredJobIds.map(jid => data.jobs.find(j => j.id === jid)).filter(Boolean) : [job]);
    return {
      to: invoiceBillEmail(customer, invoice),
      customerId: customer.id,
      customerName: invoiceBillName(customer, invoice),
      customerAddress: invoice.billTo?.address || "",
      invoiceDate: fmtDate(invoice.createdAt || job.date),
      lineItems: invoice.lineItems || null,
      details: invoice.details || "",
      labour: invoice.labour || "",
      parts: invoice.parts || "",
      vat: !!invoice.vat,
      total: invoice.total,
      sageInvoiceNo: invoice.sageInvoiceNo || "",
      custType: customer.custType,
      paid: !!invoice.paid,
      paidDate: invoice.paidDate ? fmtDate(invoice.paidDate) : "",
      includeJobCard,
      jobCards: includeJobCard ? coveredJobs.map(j => {
        const jVehicle = data.vehicles.find(v => v.id === j.vehicleId);
        const jReps = j.repairs?.length ? j.repairs : (j.damageType ? [{ type: j.damageType, side: j.damageSide, position: j.damagePosition }] : []);
        return {
          vehicleText: jVehicle ? [jVehicle.make, jVehicle.model, jVehicle.reg].filter(Boolean).join(" · ") : "",
          driverName: j.driverName || "",
          date: fmtDate(j.date),
          repairCount: jReps.length,
          damageLines: jReps.map(r => describeRepair(r) || r.type).join(", "),
          notes: j.notes || "",
          photosBefore: (j.photosBefore || []).map((p, i) => ({ url: p.url, caption: photoCaption(j, i) })).filter(p => p.url),
          photosAfter: (j.photosAfter || []).map((p, i) => ({ url: p.url, caption: photoCaption(j, i) })).filter(p => p.url),
        };
      }) : null,
    };
  }

  // Opens the exact PDF that would be sent, so it can be checked before it actually goes
  // out. Opens it directly for viewing (Safari's own PDF viewer) rather than forcing a
  // download — forcing a download was causing a layout glitch in the installed app.
  async function previewInvoice() {
    if (!invoice) return;
    setEmailStatus("previewing");
    try {
      const res = await fetch("/api/send-invoice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...invoicePayload(), previewOnly: true, hideAddress: !showMyAddress() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Preview failed");
      const byteChars = atob(json.pdfBase64);
      const bytes = new Uint8Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const win = window.open(url, "_blank");
      if (!win) alert("Please allow pop-ups for this site, then try again.");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setEmailStatus("previewed");
    } catch (e) {
      setEmailStatus("error");
      alert("Couldn't build the preview: " + (e?.message || e));
    }
  }

  async function emailInvoiceNow(message) {
    if (!invoice || !customer || !invoiceBillEmail(customer, invoice)) return;
    setEmailStatus("sending");
    try {
      const res = await fetch("/api/send-invoice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...invoicePayload(), message, hideAddress: !showMyAddress() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Send failed");
      setEmailStatus("sent");
      silentSave(current => ({
        communications: [...(current.communications || []), { id: uid(), customerId: customer.id, contactId: "", contactName: "", type: "Email", direction: "out", note: `Invoice emailed${invoice.billTo?.company ? ` to ${invoice.billTo.company}` : ""} (£${invoice.total})${invoice.sageInvoiceNo ? ` · ${invoice.sageInvoiceNo}` : ""}`, timestamp: Date.now(), createdAt: todayISO() }],
      }));
    } catch (e) {
      setEmailStatus("error");
      alert("Couldn't send the invoice: " + (e?.message || e));
    }
  }

  const nextStatuses = { "Booked":["Complete"], "Complete":[], "Invoiced":[], "Paid":[] };

  async function updateStatus(s) {
    await saveAndReload({ ...data, jobs: data.jobs.map(j => j.id===id ? {...j,status:s} : j) });
  }
  async function deleteJob() {
    if (!window.confirm("Delete this job?")) return;
    try { await deleteRecord("jobs", id); } catch (e) { alert("Delete failed: " + (e?.message||e)); return; }
    addTombstone(id);
    removeSig(id);
    const d = loadData();
    localStorage.setItem(DB_KEY, JSON.stringify({ ...d, jobs: d.jobs.filter(j => j.id !== id) }));
    window.location.reload();
  }

  const Row = ({ label, value }) => value ? (
    <div style={{ display:"flex", justifyContent:"space-between", padding:"8px 0", borderBottom:"1px solid #F3F4F6" }}>
      <span style={{ fontSize:13, color:"#6B7280", fontWeight:500 }}>{label}</span>
      <span style={{ fontSize:13, color:"#111827", fontWeight:600, textAlign:"right", maxWidth:"60%" }}>{value}</span>
    </div>
  ) : null;

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView(from || { screen:"jobs" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
        <h2 style={{ margin:0, fontSize:18, fontWeight:800, color:"#1E3A5F" }}>Job Detail</h2>
        <div style={{ display:"flex", gap:6, alignItems:"center" }}>
          {job.noCharge && <span style={{ fontSize:11, fontWeight:700, color:"#92400E", background:"#FFFBEB", border:"1px solid #FDE68A", padding:"3px 8px", borderRadius:6 }}>NO CHARGE{job.noChargeReason ? ` · ${job.noChargeReason}` : ""}</span>}
          <StatusBadge status={job.status} />
        </div>
      </div>
      <Card>
        <Row label="Company"      value={customer?.company || null} />
        <Row label="Contact"      value={customer?.companyContact || null} />
        <Row label="Job Contact"  value={(job.contactName && job.contactName !== customer?.companyContact) ? job.contactName : null} />
        <Row label="Driver"       value={job.driverName || null} />
        <Row label="Driver Phone" value={job.driverPhone || null} />
        <Row label="Phone"        value={customer?.phone} />
        <Row label="Address"      value={[customer?.address1, customer?.town, customer?.postcode].filter(Boolean).join(", ")} />
        <Row label="Vehicle"      value={vehicle ? `${vehicle.make} ${vehicle.model} · ${vehicle.reg}` : null} />
        <Row label="Date"         value={fmtDate(job.date)} />
        <Row label="Time"         value={job.jobTime || null} />
        <Row label="Location"     value={[job.locAddress1, job.locAddress2, job.locTown, job.locCounty, job.locPostcode].filter(Boolean).join(", ") || null} />
        {(job.repairs?.length ? job.repairs : [{ id:"x", type:job.damageType, side:job.damageSide, position:job.damagePosition }]).map((r, i) => (
          <Row key={r.id || i} label={job.repairs?.length > 1 ? `Repair ${i+1}` : "Damage"} value={[r.type, r.side, r.position].filter(Boolean).join(" · ") || null} />
        ))}
        <Row label="Payment"      value={job.paymentType} />
        <Row label="Insurance Co" value={job.insuranceCo} />
        <Row label="Claim No."    value={job.claimNo} />
        <Row label="Technician"   value={technician?.name} />
        <Row label="Notes"        value={job.notes} />
      </Card>
      {job.driverPhone && (
        <div style={{ display:"flex", gap:8, marginBottom:14 }}>
          <a href={`tel:${job.driverPhone}`} style={{ flex:1, textDecoration:"none" }}>
            <Btn style={{ width:"100%", justifyContent:"center" }}>📞 Call {job.driverName || "Driver"}</Btn>
          </a>
          <a href={`sms:${job.driverPhone}`} style={{ flex:1, textDecoration:"none" }}>
            <Btn variant="ghost" style={{ width:"100%", justifyContent:"center" }}>💬 Message</Btn>
          </a>
        </div>
      )}
      {(() => {
        const iv = inspectionVehicleForJob(data, job.id);
        const have = new Set((job.photosBefore || []).flatMap(p => [p.inspPhotoId, p.url]).filter(Boolean));
        const missing = iv ? inspectionPhotosFor(iv).filter(p => !have.has(p.inspPhotoId) && !(p.url && have.has(p.url))) : [];
        if (!missing.length) return null;
        return (
          <Btn variant="ghost" onClick={async () => {
            const jobs = data.jobs.map(j => j.id === job.id ? { ...j, photosBefore: [...(j.photosBefore || []), ...missing] } : j);
            await saveAndReload({ ...data, jobs }, { screen:"jobDetail", id, from });
          }} style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>
            📷 Add {missing.length} photo{missing.length === 1 ? "" : "s"} from the site inspection
          </Btn>
        );
      })()}
      {(job.photosBefore?.length > 0 || job.photosAfter?.length > 0) && (
        <Card>
          <PhotoViewer label="Before Photos" photos={job.photosBefore} />
          <PhotoViewer label="After Photos"  photos={job.photosAfter}  />
        </Card>
      )}

      {nextStatuses[job.status]?.length > 0 && (
        <Btn variant="amber" onClick={() => updateStatus(nextStatuses[job.status][0])} style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>
          <Icon name="check" size={15} /> Mark as {nextStatuses[job.status][0]}
        </Btn>
      )}
      {job.noCharge && !invoice ? (
        <p style={{ fontSize:13, color:"#92400E", background:"#FFFBEB", border:"1px solid #FDE68A", borderRadius:8, padding:"10px 12px", marginBottom:10, textAlign:"center" }}>
          💷 Marked No Charge{job.noChargeReason ? ` — ${job.noChargeReason}` : ""} — no invoice needed for this job.
        </p>
      ) : (
        job.status!=="Booked" && !invoice && (
          <>
            {job.status!=="Complete" && (
              <p style={{ fontSize:12, color:"#B45309", background:"#FFFBEB", border:"1px solid #FDE68A", borderRadius:8, padding:"8px 10px", marginBottom:8 }}>
                ⚠️ This job's status says "{job.status}" but no invoice was ever created — create one below to fix it.
              </p>
            )}
            <Btn onClick={() => setShowInvoice(true)} style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>
              Create Invoice
            </Btn>
          </>
        )
      )}
      {invoice && (
        <Card style={{ background:"#F0FDF4", borderColor:"#BBF7D0" }}>
          {/* Header row: amount left, status right */}
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:10, marginBottom:12 }}>
            <div>
              <div style={{ fontWeight:800, fontSize:18, color:"#065F46" }}>£{invoice.total}</div>
              <div style={{ fontSize:12, color:"#6B7280" }}>Invoice{invoice.sageInvoiceNo ? ` · Sage ${invoice.sageInvoiceNo}` : ""}</div>
              {invoice.lineItems?.length > 1 && <div style={{ fontSize:12, color:"#6B7280" }}>Covers {invoice.lineItems.length} vehicles</div>}
            </div>
            <span style={{ fontSize:12, fontWeight:700, color: invoice.paid ? "#059669" : "#D97706", background: invoice.paid ? "#ECFDF5" : "#FFFBEB", border:`1px solid ${invoice.paid ? "#A7F3D0" : "#FDE68A"}`, borderRadius:99, padding:"4px 10px", whiteSpace:"nowrap" }}>
              {invoice.paid ? "✓ Paid" : "Awaiting payment"}
            </span>
          </div>

          {/* Paid detail line (only once paid) */}
          {invoice.paid && (invoice.paidDate || invoice.paymentMethod || invoice.paymentRef) && (
            <div style={{ fontSize:12, color:"#059669", marginBottom:12 }}>
              {invoice.paidDate ? fmtDate(invoice.paidDate) : ""}{invoice.paymentMethod ? ` · ${invoice.paymentMethod}` : ""}{invoice.paymentRef ? ` · ref: ${invoice.paymentRef}` : ""}
            </div>
          )}

          {/* Sage */}
          {invoice.sageInvoiceId ? (
            <div style={{ fontSize:12, color:"#059669", fontWeight:700, margin:"0 0 12px" }}>
              🔗 In Sage as {invoice.sageInvoiceNo || "an invoice"}{sageAutoOn() ? " — edits here update Sage (while unpaid)" : " — any later changes need making in Sage too"}
              <button onClick={async () => {
                if (!window.confirm("Unlink this invoice from Sage? Nothing is changed or deleted in Sage — it just stops the app treating them as the same invoice.")) return;
                try {
                  await sageApi("/api/sage?action=link-invoice", { invoiceId: invoice.id, unlink: true });
                  const invoices = data.invoices.map(i => i.id === invoice.id ? { ...i, sageInvoiceId: "" } : i);
                  await saveAndReload({ ...data, invoices }, { screen:"jobDetail", id, from });
                } catch (e) { alert("Couldn't unlink: " + (e?.message || e)); }
              }} style={{ marginLeft:8, background:"none", border:"none", color:"#9CA3AF", fontSize:12, textDecoration:"underline", cursor:"pointer", padding:0, fontFamily:"inherit" }}>Unlink</button>
              {invoice.paid && invoice.sagePaymentId && (
                <div style={{ marginTop:4 }}>{invoice.sagePaymentId === "PAID_IN_SAGE" ? "☑️ Already paid in Sage" : "💷 Payment recorded in Sage"}</div>
              )}
              {invoice.paid && !invoice.sagePaymentId && (
                <Btn size="sm" onClick={pushPaymentToSage} disabled={pushingPayment} style={{ width:"100%", justifyContent:"center", marginTop:8 }}>
                  {pushingPayment ? "Sending to Sage…" : "💷 Push Payment to Sage"}
                </Btn>
              )}
            </div>
          ) : (
            <div style={{ background:"#EFF6FF", border:"1px solid #BFDBFE", borderRadius:8, padding:"10px 12px", margin:"0 0 12px" }}>
              {customer?.sageId ? (
                <Btn onClick={() => pushInvoiceToSage(false)} disabled={pushingInvoice} style={{ width:"100%", justifyContent:"center" }}>
                  {pushingInvoice ? "Sending to Sage…" : "🧾 Push Invoice to Sage"}
                </Btn>
              ) : (
                <div style={{ fontSize:12, color:"#1D4ED8" }}>To send this to Sage, first link this customer (Settings → 🧩 Link Customers to Sage).</div>
              )}
              {!invoice.sageInvoiceNo && (
                <div style={{ fontSize:12, color:"#B45309", marginTop:8 }}>⚠️ Needs a Sage invoice number before it can be emailed — pushing to Sage fills it in automatically.</div>
              )}
            </div>
          )}

          {/* Primary action: Mark Paid (full width, most common action) */}
          {!invoice.paid && (
            <Btn onClick={() => setShowPayForm(true)} style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>💷 Mark Paid</Btn>
          )}
          {invoice.paid && (
            <Btn variant="ghost" onClick={async () => {
              if (invoice.sagePaymentId && invoice.sagePaymentId !== "PAID_IN_SAGE") {
                if (!window.confirm("This payment has already been recorded in Sage.\n\nUnmarking it here does NOT remove it from Sage — you'll need to delete the payment in Sage yourself.\n\nUnmark it as paid in the app?")) return;
              } else if (!window.confirm("Unmark this invoice as paid?")) return;
              if (invoice.sagePaymentId) {
                try { await sageApi("/api/sage?action=push-payment", { invoiceId: invoice.id, clear: true }); } catch {}
              }
              const invoices = data.invoices.map(i => i.id===invoice.id ? {...i,paid:false,paidDate:"",paymentMethod:"",paymentRef:"",sagePaymentId:""} : i);
              const coveredIds = jobIdsForInvoice(invoice);
              const jobs = data.jobs.map(j => coveredIds.includes(j.id) ? {...j,status:"Invoiced"} : j);
              await saveAndReload({ ...data, invoices, jobs });
            }} style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>Unmark Paid</Btn>
          )}

          {/* Who the invoice is made out to — the customer, or a different company */}
          {customer && (
            <div style={{ display:"flex", alignItems:"center", gap:10, background:"#fff", border:"1px solid #BBF7D0", borderRadius:8, padding:"10px 12px", marginBottom:10 }}>
              <div style={{ flex:1, minWidth:0, overflowWrap:"anywhere" }}>
                <div style={{ fontSize:11, fontWeight:700, color:"#6B7280", textTransform:"uppercase" }}>Invoice to</div>
                <div style={{ fontSize:14, fontWeight:700, color:"#111827" }}>{invoiceBillName(customer, invoice) || "Customer"}</div>
                <div style={{ fontSize:12, color:"#6B7280" }}>{invoiceBillEmail(customer, invoice) || "No email address"}</div>
                {invoice.billTo?.address && <div style={{ fontSize:12, color:"#6B7280", whiteSpace:"pre-line" }}>{invoice.billTo.address}</div>}
              </div>
              <Btn size="sm" variant="ghost" onClick={() => setShowBillTo(true)} style={{ flexShrink:0 }}>{invoice.billTo ? "Change" : "Different company"}</Btn>
            </div>
          )}

          {/* Secondary actions: three equal buttons in a row */}
          <div style={{ display:"flex", gap:8 }}>
            <Btn size="sm" variant="ghost" onClick={previewInvoice} disabled={emailStatus==="previewing"} style={{ flex:1, justifyContent:"center" }}>
              {emailStatus==="previewing" ? "…" : "👁️ Preview"}
            </Btn>
            {customer && invoiceBillEmail(customer, invoice) && (
              <Btn size="sm" onClick={() => setShowComposeInvoice(true)} disabled={emailStatus==="sending" || !invoice.sageInvoiceNo} style={{ flex:1, justifyContent:"center" }}>
                {emailStatus==="sending" ? "…" : emailStatus==="sent" ? "✓ Sent" : "✉️ Email"}
              </Btn>
            )}
            <Btn size="sm" variant="ghost" onClick={() => setShowEditInvoice(true)} style={{ flex:1, justifyContent:"center" }}>Edit</Btn>
          </div>
          <InvoiceEmailBadge status={getInvoiceEmailStatus(data)[invoice.id]} data={data} invoice={invoice} returnView={{ screen:"jobDetail", id, from }} />
        </Card>
      )}
      <div style={{ display:"flex", gap:8, marginTop:8, flexWrap:"wrap" }}>
        {customer && (
          <Btn size="sm" variant="primary" style={{ width:"100%", justifyContent:"center" }} onClick={() => setView({ screen:"customerDetail", id:customer.id })}>
            👤 Go to Contact
          </Btn>
        )}
      </div>
      <div style={{ display:"flex", gap:8, marginTop:8 }}>
        <Btn size="sm" variant="ghost" onClick={() => setShowEdit(true)} style={{ flex:1, justifyContent:"center" }}><Icon name="edit"  size={13}/> Edit Job</Btn>
      </div>
      <Btn variant="ghost" onClick={() => addToCalendar(job, customer, vehicle)} style={{ width:"100%", justifyContent:"center", marginTop:8 }}>
        📅 Add to iPhone Calendar
      </Btn>
      <Btn variant="amber" onClick={() => sendJobCard(job, customer, vehicle, invoice)} style={{ width:"100%", justifyContent:"center", marginTop:8 }}>
        📧 Email Job Card to Customer
      </Btn>
      <Btn variant="ghost" onClick={() => setShowReminder(true)} style={{ width:"100%", justifyContent:"center", marginTop:8 }}>
        📞 Set Reminder{job.driverName ? ` to Call ${job.driverName}` : ""}
      </Btn>
      {showReminder && (
        <ReminderModal
          data={data}
          customerId={customer?.id || null}
          initialContactName={job.driverName || customer?.company || customer?.companyContact || ""}
          initialPhone={job.driverPhone || customer?.phone || ""}
          onClose={() => setShowReminder(false)}
        />
      )}
      {showEdit    && <JobForm     data={data} editJob={job} onClose={() => setShowEdit(false)}    />}
      {showInvoice && <InvoiceForm data={data} jobId={id}   returnView={from} onClose={() => setShowInvoice(false)} />}
      {showEditInvoice && invoice && <InvoiceForm data={data} jobId={id} editInvoice={invoice} returnView={from} onClose={() => setShowEditInvoice(false)} />}
      {showBillTo && invoice && (
        <BillToModal data={data} customer={customer} invoice={invoice} onClose={() => setShowBillTo(false)}
          onSave={async (billTo) => {
            setShowBillTo(false);
            const invoices = data.invoices.map(i => i.id === invoice.id ? { ...i, billTo } : i);
            await saveAndReload({ ...data, invoices }, { screen:"jobDetail", id, from });
          }} />
      )}
      {showComposeInvoice && invoice && customer && (
        <ComposeEmailModal
          to={invoiceBillEmail(customer, invoice)}
          subject={`Invoice — ${invoiceBillName(customer, invoice) || "Windscreen Repairs Bristol"}`}
          defaultBody={`Please find your invoice${includeJobCard ? " and job card" : ""} attached, totalling £${parseFloat(invoice.total).toFixed(2)}.\n\nWindscreen Repairs (Bristol)\n07946 222246`}
          sending={emailStatus==="sending"}
          includeJobCard={includeJobCard}
          setIncludeJobCard={setIncludeJobCard}
          jobCardLabel={`Job Card${invoice.lineItems?.length > 1 ? ` (all ${invoice.lineItems.length} vehicles)` : (job.photosBefore?.length || job.photosAfter?.length) ? " (with photos)" : ""}`}
          onSend={async (message) => { await emailInvoiceNow(message); setShowComposeInvoice(false); }}
          onClose={() => setShowComposeInvoice(false)}
        />
      )}
      {showPayForm && invoice && (
        <Modal title="Record Payment" onClose={() => setShowPayForm(false)}>
          <div style={{ background:"#F0FDF4", border:"1px solid #BBF7D0", borderRadius:10, padding:"12px 14px", marginBottom:16, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
            <span style={{ fontSize:14, fontWeight:700, color:"#065F46" }}>Amount</span>
            <span style={{ fontSize:20, fontWeight:800, color:"#065F46" }}>£{parseFloat(invoice.total).toFixed(2)}</span>
          </div>
          <Field label="Date received"><Input type="date" value={payDate} onChange={setPayDate} /></Field>
          <Field label="Payment method">
            <select value={payMethod} onChange={e => setPayMethod(e.target.value)} style={{ width:"100%", padding:"12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:16, color:"#374151", fontFamily:"inherit", boxSizing:"border-box" }}>
              {["Bank Transfer","Card","Cash","Cheque"].map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
          <Field label="Reference (optional)"><Input value={payRef} onChange={setPayRef} placeholder="e.g. bank ref, receipt no." /></Field>
          <Btn onClick={async () => {
            const invoices = data.invoices.map(i => i.id===invoice.id ? {...i,paid:true,paidDate:payDate||todayISO(),paymentMethod:payMethod,paymentRef:payRef} : i);
            const coveredIds = jobIdsForInvoice(invoice);
            const jobs = data.jobs.map(j => coveredIds.includes(j.id) ? {...j,status:"Paid"} : j);
            if (!invoice.sagePaymentId) queueSageSync(invoice.id);
            setShowPayForm(false);
            await saveAndReload({ ...data, invoices, jobs });
          }} style={{ width:"100%", justifyContent:"center", marginTop:4 }}>✅ Confirm Paid</Btn>
        </Modal>
      )}
    </div>
  );
}

// ── Invoice Form ──────────────────────────────────────────────────────────────
function InvoiceForm({ data, jobId, editInvoice, returnView, onClose }) {
  const job = data.jobs.find(j => j.id === jobId);
  const customer = data.customers.find(c => c.id === job?.customerId);
  const isTrade = customer?.custType === "Trade";

  if (isTrade) return <TradeInvoiceForm data={data} job={job} customer={customer} editInvoice={editInvoice} returnView={returnView} onClose={onClose} />;
  return <PrivateInvoiceForm data={data} job={job} jobId={jobId} customer={customer} editInvoice={editInvoice} returnView={returnView} onClose={onClose} />;
}

// ── Private customers: simple single-job invoice ──
// Kept as its own component so React's hooks always run in the same order (B195 fix).
function PrivateInvoiceForm({ data, job, jobId, customer, editInvoice, returnView, onClose }) {
  const reps = job?.repairs?.length ? job.repairs : (job?.damageType ? [{ type: job.damageType, side: job.damageSide, position: job.damagePosition }] : []);
  const autoDetails = (reps.length > 1 ? `${reps.length} repairs:\n` : "") + reps.map(r => `${r.type || "Repair"}${r.side ? " – " + r.side : ""}${r.position ? " " + r.position : ""}`).join("\n");
  const pricing = calcRepairPricing(data, customer, reps, job?.date);
  const [details, setDetails] = useState(editInvoice?.details ?? autoDetails);
  const [labour, setLabour] = useState(editInvoice?.labour ?? (pricing.total ? pricing.total.toFixed(2) : ""));
  const [parts,  setParts]  = useState(editInvoice?.parts ?? "");
  const [vat,    setVat]    = useState(editInvoice?.vat ?? false);
  const [sageInvoiceNo, setSageInvoiceNo] = useState(editInvoice?.sageInvoiceNo ?? "");
  const [paid, setPaid] = useState(editInvoice?.paid ?? false);
  // Defaults to today (the day you're entering the payment) but is editable, so a
  // payment recorded after the fact — e.g. while catching up on old invoices — can be
  // backdated to when it was actually received rather than always being today's date.
  const [paidDate, setPaidDate] = useState(editInvoice?.paidDate || todayISO());
  const [paymentMethod, setPaymentMethod] = useState(editInvoice?.paymentMethod || "Bank Transfer");
  const [paymentRef, setPaymentRef] = useState(editInvoice?.paymentRef || "");
  const subtotal = (parseFloat(labour)||0) + (parseFloat(parts)||0);
  const total    = vat ? subtotal * 1.2 : subtotal;

  async function save() {
    const paidFields = { paid, paidDate: paid ? (paidDate || todayISO()) : "", paymentMethod: paid ? paymentMethod : "", paymentRef: paid ? paymentRef : "" };
    const newStatus = paid ? "Paid" : "Invoiced";
    let invoices;
    if (editInvoice) {
      invoices = data.invoices.map(i => i.id === editInvoice.id ? { ...i, details, labour, parts, vat, sageInvoiceNo, total: total.toFixed(2), ...paidFields } : i);
      const jobs = data.jobs.map(j => j.id===jobId ? {...j,status:newStatus} : j);
      queueAfterInvoiceSave(editInvoice, invoices.find(i => i.id === editInvoice.id));
      await saveAndReload({ ...data, invoices, jobs }, returnView);
    } else {
      const newInv = { id:uid(), jobId, details, labour, parts, vat, sageInvoiceNo, total:total.toFixed(2), ...paidFields, createdAt:todayISO() };
      invoices = [...data.invoices, newInv];
      const jobs = data.jobs.map(j => j.id===jobId ? {...j,status:newStatus} : j);
      queueAfterInvoiceSave(null, newInv);
      await saveAndReload({ ...data, invoices, jobs }, returnView);
    }
  }

  // Deleting a job does NOT delete its invoice on its own — this is the explicit way
  // to remove one. Also puts the job's status back to "Complete" so it reappears in
  // the "To Invoice" list rather than being stuck showing as already invoiced.
  async function deleteInvoiceRecord() {
    if (!editInvoice) return;
    if (!window.confirm("Delete this invoice? This can't be undone.")) return;
    try { await deleteRecord("invoices", editInvoice.id); } catch (e) { alert("Delete failed: " + (e?.message||e)); return; }
    addTombstone(editInvoice.id);
    removeSig(editInvoice.id);
    const d = loadData();
    const invoices = d.invoices.filter(i => i.id !== editInvoice.id);
    const jobs = d.jobs.map(j => j.id === jobId ? { ...j, status: "Complete" } : j);
    if (returnView) { try { localStorage.setItem(RETURN_VIEW_KEY, JSON.stringify(returnView)); } catch {} }
    localStorage.setItem(DB_KEY, JSON.stringify({ ...d, invoices, jobs }));
    window.location.reload();
  }

  return (
    <Modal title={editInvoice ? "Edit Invoice" : "Create Invoice"} onClose={onClose}>
      <Field label="Details / Work Done">
        <textarea value={details} onChange={e => setDetails(e.target.value)} rows={3}
          style={{ width:"100%", padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontFamily:"inherit", fontSize:14, resize:"vertical", boxSizing:"border-box" }}
          placeholder="e.g. Chip repair – Driver Side Top" />
      </Field>
      {pricing.lines.length > 0 && !editInvoice && (
        <div style={{ background:"#F8FAFC", border:"1px solid #E5E7EB", borderRadius:8, padding:"10px 12px", marginBottom:14 }}>
          <div style={{ fontSize:11, fontWeight:700, color:"#6B7280", textTransform:"uppercase", marginBottom:6 }}>Suggested Price (default pricing)</div>
          {pricing.lines.map((l, idx) => (
            <div key={idx} style={{ display:"flex", justifyContent:"space-between", fontSize:13, color:"#374151", marginBottom:2 }}>
              <span>{l.repair.type || "Repair"} ({l.count === 1 ? "1st" : l.count === 2 ? "2nd" : "3rd+"})</span>
              <span>£{l.price.toFixed(2)}</span>
            </div>
          ))}
          <div style={{ display:"flex", justifyContent:"space-between", fontSize:13, fontWeight:700, color:"#1E3A5F", borderTop:"1px solid #E5E7EB", marginTop:4, paddingTop:4 }}>
            <span>Total</span><span>£{pricing.total.toFixed(2)}</span>
          </div>
        </div>
      )}
      <Field label="Sage Invoice Number">
        <Input value={sageInvoiceNo} onChange={setSageInvoiceNo} placeholder="e.g. INV-00123" />
      </Field>
      <Field label="Labour (£)"><Input type="number" value={labour} onChange={setLabour} placeholder="0.00" /></Field>
      <Field label="Parts (£)"><Input type="number" value={parts} onChange={setParts} placeholder="0.00" /></Field>
      {VAT_REGISTERED && (
      <Field label="VAT">
        <label style={{ display:"flex", alignItems:"center", gap:8, cursor:"pointer", fontSize:14, color:"#374151" }}>
          <input type="checkbox" checked={vat} onChange={e => setVat(e.target.checked)} style={{ width:16, height:16 }} />
          Apply 20% VAT
        </label>
      </Field>
      )}
      <div style={{ background:"#F9FAFB", borderRadius:8, padding:"12px 14px", marginBottom:16 }}>
        <div style={{ display:"flex", justifyContent:"space-between", fontSize:13, color:"#6B7280", marginBottom:4 }}><span>Subtotal</span><span>£{subtotal.toFixed(2)}</span></div>
        {vat && <div style={{ display:"flex", justifyContent:"space-between", fontSize:13, color:"#6B7280", marginBottom:4 }}><span>VAT (20%)</span><span>£{(subtotal*0.2).toFixed(2)}</span></div>}
        <div style={{ display:"flex", justifyContent:"space-between", fontSize:16, fontWeight:800, color:"#111827", borderTop:"1px solid #E5E7EB", paddingTop:8, marginTop:4 }}><span>Total</span><span>£{total.toFixed(2)}</span></div>
      </div>
      <Field label="Payment">
        <label style={{ display:"flex", alignItems:"center", gap:8, cursor:"pointer", fontSize:14, color:"#374151", marginBottom: paid ? 8 : 0 }}>
          <input type="checkbox" checked={paid} onChange={e => setPaid(e.target.checked)} style={{ width:16, height:16 }} />
          Paid
        </label>
        {paid && (
          <>
            <Input type="date" value={paidDate} onChange={setPaidDate} />
            <div style={{ display:"flex", gap:8, marginTop:8 }}>
              <select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)} style={{ flex:1, padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:14, color:"#374151", fontFamily:"inherit" }}>
                {["Bank Transfer","Card","Cash","Cheque"].map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            <div style={{ marginTop:8 }}>
              <Input value={paymentRef} onChange={setPaymentRef} placeholder="Payment reference (optional)" />
            </div>
          </>
        )}
      </Field>
      <Btn onClick={save} style={{ width:"100%", justifyContent:"center" }}>Save Invoice</Btn>
      {editInvoice && (
        <Btn variant="danger" onClick={deleteInvoiceRecord} style={{ width:"100%", justifyContent:"center", marginTop:8 }}><Icon name="trash" size={13}/> Delete Invoice</Btn>
      )}
    </Modal>
  );
}

// Trade customers: rather than one invoice per job, every job for the same customer on
// the same day is automatically combined into a single invoice. Opening "Create Invoice"
// from any job on that day either starts a new combined invoice, or adds to whichever one
// already exists for that customer + date.
function TradeInvoiceForm({ data, job, customer, editInvoice, returnView, onClose }) {
  const buildLine = (j) => {
    const vehicle = j.vehicleId ? data.vehicles.find(v => v.id === j.vehicleId) : null;
    const reps = j.repairs?.length ? j.repairs : (j.damageType ? [{ type: j.damageType, side: j.damageSide, position: j.damagePosition }] : []);
    const repCountText = reps.length > 1 ? `${reps.length} repairs: ` : "";
    const calc = calcRepairPricing(data, customer, reps, j.date);
    const freeCount = calc.lines.filter(l => l.capped).length;
    const capNote = freeCount ? ` (max ${TRADE_FLAT_PRICING.cap} charged per type — ${freeCount} free)` : "";
    const desc = [vehicle ? `${vehicle.make} ${vehicle.model} · ${vehicle.reg}` : "", repCountText + reps.map(r => `${r.type||"Repair"}${r.side?" – "+r.side:""}${r.position?" "+r.position:""}`).join(", ") + capNote].filter(Boolean).join(" — ");
    const price = calc.total;
    return { id: uid(), jobId: j.id, description: desc, price: price ? price.toFixed(2) : "0.00" };
  };

  // If not already editing a specific invoice, look for one already covering this
  // customer + date (started from a sibling job) — offered as a choice, not forced.
  const existingCombined = !editInvoice && job
    ? data.invoices.find(inv => (inv.lineItems||[]).some(li => {
        const j2 = data.jobs.find(x => x.id === li.jobId);
        return j2 && j2.customerId === customer.id && j2.date === job.date;
      }))
    : null;

  // null = not yet decided (only relevant when existingCombined was found); "combine" or "separate" once chosen.
  const [choice, setChoice] = useState(existingCombined ? null : "separate");
  const baseInvoice = editInvoice || (choice === "combine" ? existingCombined : null);

  const [lineItems, setLineItems] = useState(() => {
    let items = baseInvoice?.lineItems ? [...baseInvoice.lineItems] : [];
    if (job && !items.some(li => li.jobId === job.id)) items = [...items, buildLine(job)];
    return items;
  });
  const [parts, setParts] = useState(baseInvoice?.parts ?? "");
  const [vat, setVat] = useState(baseInvoice?.vat ?? false);
  const [sageInvoiceNo, setSageInvoiceNo] = useState(baseInvoice?.sageInvoiceNo ?? "");
  const [paid, setPaid] = useState(baseInvoice?.paid ?? false);
  // Defaults to today (the day you're entering the payment) but is editable, so a
  // payment recorded after the fact — e.g. while catching up on old invoices — can be
  // backdated to when it was actually received rather than always being today's date.
  const [paidDate, setPaidDate] = useState(baseInvoice?.paidDate || todayISO());
  const [paymentMethod, setPaymentMethod] = useState(baseInvoice?.paymentMethod || "Bank Transfer");
  const [paymentRef, setPaymentRef] = useState(baseInvoice?.paymentRef || "");
  const [copied, setCopied] = useState(false);

  // Copies the line items as plain text (description, tab, price per line) so they can
  // be pasted straight into Sage — a stop-gap until the two are properly linked. Not
  // shown anywhere on the printed/emailed invoice, just this on-screen editing view.
  async function copyLineItemsForSage() {
    const lines = lineItems.map(li => `${li.description}\t${li.price}`);
    if (parseFloat(parts) > 0) lines.push(`Parts\t${parts}`);
    const text = lines.join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback for browsers/webviews without clipboard API access
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch {}
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  // The useState initialisers above only ran once, before "combine" was chosen (since
  // that choice happens after this component first mounts) — this catches the state up
  // to actually include the existing invoice's line items once that choice is made.
  useEffect(() => {
    if (choice === "combine" && existingCombined) {
      let items = existingCombined.lineItems ? [...existingCombined.lineItems] : [];
      if (job && !items.some(li => li.jobId === job.id)) items = [...items, buildLine(job)];
      setLineItems(items);
      setParts(existingCombined.parts ?? "");
      setVat(existingCombined.vat ?? false);
      setSageInvoiceNo(existingCombined.sageInvoiceNo ?? "");
      setPaid(existingCombined.paid ?? false);
      setPaidDate(existingCombined.paidDate || todayISO());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choice]);

  // Every hook above this point must always run, on every render — so this early return
  // for the choice screen has to come after all of them, never in between.
  if (existingCombined && choice === null) {
    const vehicleCount = existingCombined.lineItems?.length || 0;
    return (
      <Modal title="Create Invoice" onClose={onClose}>
        <p style={{ fontSize:13, color:"#1D4ED8", background:"#EFF6FF", border:"1px solid #BFDBFE", borderRadius:8, padding:"10px 12px", marginBottom:16 }}>
          📋 {customer.company || customer.companyContact} already has an invoice started for {fmtDate(job.date)}, covering {vehicleCount} vehicle{vehicleCount===1?"":"s"} totalling £{parseFloat(existingCombined.total||0).toFixed(2)}.
        </p>
        <Btn onClick={() => setChoice("combine")} style={{ width:"100%", justifyContent:"center", marginBottom:8 }}>Add this vehicle to that invoice</Btn>
        <Btn variant="ghost" onClick={() => setChoice("separate")} style={{ width:"100%", justifyContent:"center" }}>Keep this as a separate invoice</Btn>
      </Modal>
    );
  }

  // Other jobs for this same customer + date, not yet on the invoice — offered as an
  // easy way to pull in a sibling job that wasn't auto-detected (e.g. added afterwards).
  const otherSameDayJobs = job
    ? data.jobs.filter(j2 => j2.customerId === customer.id && j2.date === job.date && j2.id !== job.id && !j2.noCharge && !lineItems.some(li => li.jobId === j2.id)
        && !data.invoices.some(inv => inv.id !== baseInvoice?.id && jobIdsForInvoice(inv).includes(j2.id)))
    : [];

  const updateLine = (id, field, value) => setLineItems(items => items.map(li => li.id === id ? { ...li, [field]: value } : li));
  const removeLine = (id) => setLineItems(items => items.length > 1 ? items.filter(li => li.id !== id) : items);
  const addJob = (jobId) => { const j2 = data.jobs.find(x => x.id === jobId); if (j2) setLineItems(items => [...items, buildLine(j2)]); };

  const linesTotal = lineItems.reduce((s, li) => s + (parseFloat(li.price)||0), 0);
  const subtotal = linesTotal + (parseFloat(parts)||0);
  const total = vat ? subtotal * 1.2 : subtotal;

  async function save() {
    // Safety lock: a job can only ever be on ONE invoice. Stops copies of the same
    // invoice being made (which older versions of the app could do).
    const clash = lineItems.map(li => li.jobId).filter(Boolean).find(jid =>
      data.invoices.some(inv => inv.id !== baseInvoice?.id && jobIdsForInvoice(inv).includes(jid)));
    if (clash) {
      const other = data.invoices.find(inv => inv.id !== baseInvoice?.id && jobIdsForInvoice(inv).includes(clash));
      const cj = data.jobs.find(x => x.id === clash);
      const reg = cj?.vehicleId ? data.vehicles.find(v => v.id === cj.vehicleId)?.reg : "";
      alert(`${reg || "One of these vehicles"} is already on another invoice${other?.sageInvoiceNo ? ` (${other.sageInvoiceNo})` : ""}. A vehicle can only be on one invoice — open that invoice to change it instead.`);
      return;
    }
    const rec = { lineItems, parts, vat, sageInvoiceNo, total: total.toFixed(2), jobId: lineItems[0]?.jobId, paid, paidDate: paid ? (paidDate || todayISO()) : "", paymentMethod: paid ? paymentMethod : "", paymentRef: paid ? paymentRef : "" };
    const coveredIds = lineItems.map(li => li.jobId);
    let invoices;
    let resultInvoice;
    if (baseInvoice) {
      invoices = data.invoices.map(i => i.id === baseInvoice.id ? { ...i, ...rec } : i);
      resultInvoice = invoices.find(i => i.id === baseInvoice.id);
    } else {
      resultInvoice = { id: uid(), ...rec, createdAt: todayISO() };
      invoices = [...data.invoices, resultInvoice];
    }
    // Derive job status from the invoice's actual paid state, rather than always
    // forcing "Invoiced" — otherwise re-saving an already-paid invoice (e.g. just to
    // add a Sage number) silently regresses its jobs back to "Invoiced".
    const newStatus = resultInvoice.paid ? "Paid" : "Invoiced";
    const jobs = data.jobs.map(j2 => coveredIds.includes(j2.id) ? { ...j2, status: newStatus } : j2);
    queueAfterInvoiceSave(baseInvoice, resultInvoice);
    try {
      await saveAndReload({ ...data, invoices, jobs }, returnView);
    } catch (e) {
      alert("Save failed: " + (e?.message || e));
    }
  }

  // Deleting a job does NOT delete its invoice on its own — this is the explicit way
  // to remove one. Puts every covered job's status back to "Complete" so they reappear
  // in the "To Invoice" list rather than being stuck showing as already invoiced.
  async function deleteInvoiceRecord() {
    if (!baseInvoice) return;
    if (!window.confirm(`Delete this invoice${baseInvoice.lineItems?.length > 1 ? ` (covers ${baseInvoice.lineItems.length} vehicles)` : ""}? This can't be undone.`)) return;
    try { await deleteRecord("invoices", baseInvoice.id); } catch (e) { alert("Delete failed: " + (e?.message||e)); return; }
    addTombstone(baseInvoice.id);
    removeSig(baseInvoice.id);
    const d = loadData();
    const coveredJobIds = (baseInvoice.lineItems || []).map(li => li.jobId);
    const invoices = d.invoices.filter(i => i.id !== baseInvoice.id);
    const jobs = d.jobs.map(j2 => coveredJobIds.includes(j2.id) ? { ...j2, status: "Complete" } : j2);
    if (returnView) { try { localStorage.setItem(RETURN_VIEW_KEY, JSON.stringify(returnView)); } catch {} }
    localStorage.setItem(DB_KEY, JSON.stringify({ ...d, invoices, jobs }));
    window.location.reload();
  }

  return (
    <Modal title={baseInvoice ? "Edit Invoice" : "Create Invoice"} onClose={onClose}>
      {lineItems.length > 1 && (
        <p style={{ fontSize:12, color:"#1D4ED8", background:"#EFF6FF", border:"1px solid #BFDBFE", borderRadius:8, padding:"8px 10px", marginBottom:12 }}>
          📋 Combined invoice — covers {lineItems.length} vehicles done for {customer.company || customer.companyContact} on {fmtDate(job?.date)}.
        </p>
      )}
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", margin:"0 0 8px" }}>
        <div style={{ fontSize:12, fontWeight:700, color:"#6B7280", textTransform:"uppercase", letterSpacing:"0.05em" }}>Line Items</div>
        <button onClick={copyLineItemsForSage} style={{ background: copied ? "#DCFCE7" : "#F3F4F6", color: copied ? "#15803D" : "#374151", border:"none", borderRadius:6, padding:"4px 10px", fontSize:12, fontWeight:600, cursor:"pointer", fontFamily:"inherit" }}>
          {copied ? "✓ Copied" : "📋 Copy for Sage"}
        </button>
      </div>
      {lineItems.map((li, idx) => (
        <div key={li.id} style={{ background:"#F8FAFC", border:"1px solid #F3F4F6", borderRadius:10, padding:12, marginBottom:8 }}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
            <span style={{ fontSize:12, fontWeight:700, color:"#1E3A5F" }}>Line {idx+1}</span>
            {lineItems.length > 1 && <button onClick={() => removeLine(li.id)} style={{ background:"#FEE2E2", color:"#DC2626", border:"none", borderRadius:6, padding:"2px 8px", fontSize:12, fontWeight:600, cursor:"pointer" }}>Remove</button>}
          </div>
          <textarea value={li.description} onChange={e => updateLine(li.id, "description", e.target.value)} rows={2}
            style={{ width:"100%", padding:"8px 10px", borderRadius:6, border:"1.5px solid #E5E7EB", fontFamily:"inherit", fontSize:13, resize:"vertical", boxSizing:"border-box", marginBottom:6 }} />
          <Input type="number" value={li.price} onChange={v => updateLine(li.id, "price", v)} placeholder="0.00" />
        </div>
      ))}
      {otherSameDayJobs.length > 0 && (
        <div style={{ marginBottom:14 }}>
          <div style={{ fontSize:12, fontWeight:700, color:"#6B7280", marginBottom:6 }}>Other vehicles for {customer.company || customer.companyContact} that day:</div>
          {otherSameDayJobs.map(j2 => {
            const v2 = j2.vehicleId ? data.vehicles.find(v => v.id === j2.vehicleId) : null;
            const repCount = j2.repairs?.length ? j2.repairs.length : (j2.damageType ? 1 : 0);
            return (
              <button key={j2.id} onClick={() => addJob(j2.id)} style={{ display:"block", width:"100%", textAlign:"left", background:"#F3F4F6", border:"1px dashed #D1D5DB", borderRadius:8, padding:"8px 10px", fontSize:13, color:"#374151", cursor:"pointer", marginBottom:5, fontFamily:"inherit" }}>
                + Add {v2 ? `${v2.make} ${v2.model} · ${v2.reg}` : j2.jobType}{repCount > 0 ? ` (${repCount} repair${repCount === 1 ? "" : "s"})` : ""}
              </button>
            );
          })}
        </div>
      )}
      <Field label="Sage Invoice Number">
        <Input value={sageInvoiceNo} onChange={setSageInvoiceNo} placeholder="e.g. INV-00123" />
      </Field>
      <Field label="Parts (£)"><Input type="number" value={parts} onChange={setParts} placeholder="0.00" /></Field>
      {VAT_REGISTERED && (
      <Field label="VAT">
        <label style={{ display:"flex", alignItems:"center", gap:8, cursor:"pointer", fontSize:14, color:"#374151" }}>
          <input type="checkbox" checked={vat} onChange={e => setVat(e.target.checked)} style={{ width:16, height:16 }} />
          Apply 20% VAT
        </label>
      </Field>
      )}
      <div style={{ background:"#F9FAFB", borderRadius:8, padding:"12px 14px", marginBottom:16 }}>
        <div style={{ display:"flex", justifyContent:"space-between", fontSize:13, color:"#6B7280", marginBottom:4 }}><span>Subtotal</span><span>£{subtotal.toFixed(2)}</span></div>
        {vat && <div style={{ display:"flex", justifyContent:"space-between", fontSize:13, color:"#6B7280", marginBottom:4 }}><span>VAT (20%)</span><span>£{(subtotal*0.2).toFixed(2)}</span></div>}
        <div style={{ display:"flex", justifyContent:"space-between", fontSize:16, fontWeight:800, color:"#111827", borderTop:"1px solid #E5E7EB", paddingTop:8, marginTop:4 }}><span>Total</span><span>£{total.toFixed(2)}</span></div>
      </div>
      <Field label="Payment">
        <label style={{ display:"flex", alignItems:"center", gap:8, cursor:"pointer", fontSize:14, color:"#374151", marginBottom: paid ? 8 : 0 }}>
          <input type="checkbox" checked={paid} onChange={e => setPaid(e.target.checked)} style={{ width:16, height:16 }} />
          Paid
        </label>
        {paid && (
          <>
            <Input type="date" value={paidDate} onChange={setPaidDate} />
            <div style={{ display:"flex", gap:8, marginTop:8 }}>
              <select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)} style={{ flex:1, padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:14, color:"#374151", fontFamily:"inherit" }}>
                {["Bank Transfer","Card","Cash","Cheque"].map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            <div style={{ marginTop:8 }}>
              <Input value={paymentRef} onChange={setPaymentRef} placeholder="Payment reference (optional)" />
            </div>
          </>
        )}
      </Field>
      <Btn onClick={save} style={{ width:"100%", justifyContent:"center" }}>Save Invoice</Btn>
      {baseInvoice && (
        <Btn variant="danger" onClick={deleteInvoiceRecord} style={{ width:"100%", justifyContent:"center", marginTop:8 }}><Icon name="trash" size={13}/> Delete Invoice</Btn>
      )}
    </Modal>
  );
}

// ── Invoices List ─────────────────────────────────────────────────────────────
// Printable "paid by date" list — one row per invoice with a tick box, grouped by the
// day the money came in, with day totals and a grand total. Opens in a new tab and
// brings up the print dialog (choose "Save as PDF" there to keep a copy).
function printPaidList(rows, from, to, paidOn) {
  const esc = t => String(t ?? "").replace(/[&<>"]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
  const fmtD = iso => { if (!iso) return ""; const [y,m,d] = iso.split("-"); return `${d}/${m}/${y}`; };
  const money = n => `£${(parseFloat(n) || 0).toFixed(2)}`;
  const days = [];
  rows.forEach(inv => {
    const d = paidOn(inv);
    let g = days.find(x => x.date === d);
    if (!g) { g = { date: d, items: [], total: 0 }; days.push(g); }
    g.items.push(inv);
    g.total += parseFloat(inv.total) || 0;
  });
  days.sort((a, b) => (a.date || "").localeCompare(b.date || ""));   // oldest first, like a bank statement
  const grand = rows.reduce((t, i) => t + (parseFloat(i.total) || 0), 0);
  const range = from || to ? `${from ? fmtD(from) : "start"} – ${to ? fmtD(to) : "today"}` : "All dates";
  const body = days.map(g => `
    <tr class="day"><td colspan="7">${g.date ? fmtD(g.date) : "No paid date"}</td><td class="amt">${money(g.total)}</td><td></td></tr>
    ${g.items.map(inv => `<tr>
      <td>${esc(inv.sageInvoiceNo || "—")}</td>
      <td class="dt">${fmtD(String(inv.createdAt || inv.job?.date || "").slice(0, 10))}</td>
      <td class="dt">${fmtD(paidOn(inv))}</td>
      <td>${esc(inv.customer?.company || inv.customer?.companyContact || "Unknown")}</td>
      <td>${esc(inv.paymentMethod || "")}</td>
      <td>${esc(inv.paymentRef || "")}</td>
      <td>${inv.sagePaymentId ? "✓" : ""}</td>
      <td class="amt">${money(inv.total)}</td>
      <td class="tick"><span></span></td>
    </tr>`).join("")}`).join("");
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Payments received ${esc(range)}</title>
<style>
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  body{font-family:Arial,Helvetica,sans-serif;color:#000;margin:24px;font-size:12px}
  h1{font-size:18px;margin:0 0 2px;color:#000} .sub{color:#000;margin:0 0 14px}
  table{width:100%;border-collapse:collapse}
  th{text-align:left;font-size:12px;font-weight:bold;color:#000;border-bottom:2px solid #000;padding:6px 4px}
  td{padding:7px 4px;border-bottom:1px solid #999;vertical-align:top;color:#000}
  tr.day td{background:#E5E7EB;font-weight:bold;color:#000;border-bottom:1.5px solid #000}
  .amt{text-align:right;white-space:nowrap} .dt{white-space:nowrap} .tick{width:22px;text-align:center}
  .tick span{display:inline-block;width:13px;height:13px;border:1.5px solid #000}
  tfoot td{font-weight:bold;font-size:14px;border-top:2px solid #000;border-bottom:none}
  @media print{body{margin:10mm} tr{page-break-inside:avoid}}
</style></head><body>
<h1>Payments received — Windscreen Repairs (Bristol)</h1>
<p class="sub">${esc(range)} · ${rows.length} payment${rows.length === 1 ? "" : "s"} · printed ${fmtD(new Date().toISOString().slice(0,10))}</p>
<table>
  <thead><tr><th>Sage no.</th><th>Invoice date</th><th>Paid date</th><th>Customer</th><th>Method</th><th>Reference</th><th>In Sage</th><th class="amt">Amount</th><th class="tick">✓</th></tr></thead>
  <tbody>${body}</tbody>
  <tfoot><tr><td colspan="7">Total received</td><td class="amt">${money(grand)}</td><td></td></tr></tfoot>
</table>
<script>window.onload = () => setTimeout(() => window.print(), 300);</script>
</body></html>`;
  const win = window.open("about:blank", "_blank");
  if (win) { win.document.open(); win.document.write(html); win.document.close(); }
  else { alert("Please allow pop-ups for this site, then try again."); }
}

// ── Invoice email status ──────────────────────────────────────────────────────
// Works out, for every invoice, whether it's actually been emailed and whether Resend
// later reported that email as bounced / marked as spam. Uses the "Invoice emailed"
// entries the app already logs on each customer whenever an invoice goes out, plus the
// delivery problems the Resend webhook records — so no database changes are needed.
// Older entries didn't include the invoice number, so those are matched by customer +
// amount + sent on/after the invoice date (each old entry only counts once).
function parseCopiesNumbers(note) {
  const m = /^Invoice copies emailed:\s*(.*?)\s*\(£/.exec(note || "");
  return m ? m[1].split(",").map(s => s.trim()).filter(Boolean) : [];
}
function getInvoiceEmailStatus(data) {
  const result = {};
  const sentAt = c => c.timestamp || Date.parse(c.createdAt) || 0;
  const comms = (data.communications || []).filter(c =>
    c.type === "Email" && c.direction === "out" && /^Invoice (emailed|copies emailed|marked as sent)/.test(c.note || ""));
  const used = new Set();
  const rows = data.invoices.map(inv => {
    const job = data.jobs.find(j => j.id === inv.jobId);
    return { inv, customerId: job?.customerId || null, date: String(job?.date || inv.createdAt || "").slice(0, 10) };
  }).sort((a, b) => a.date.localeCompare(b.date));

  rows.forEach(({ inv, customerId, date }) => {
    if (!customerId) { result[inv.id] = { sent: false }; return; }
    const mine = comms.filter(c => c.customerId === customerId);
    const no = inv.sageInvoiceNo;
    // 1) Entries that name this invoice number — use the most recent send
    let hits = mine.filter(c => (c.note || "").endsWith(`· ref ${inv.id}`) ||
      (no && ((c.note || "").endsWith(`· ${no}`) || parseCopiesNumbers(c.note).includes(no))));
    let hit = hits.sort((a, b) => sentAt(b) - sentAt(a))[0] || null;
    // 2) Older entries with no number — match by amount, sent on/after the invoice date
    if (!hit) {
      const total = parseFloat(inv.total) || 0;
      hit = mine.filter(c => {
        if (used.has(c.id)) return false;
        const m = /^Invoice emailed \(£([\d.]+)\)$/.exec(c.note || "");
        if (!m || Math.abs(parseFloat(m[1]) - total) > 0.005) return false;
        return String(c.createdAt || "").slice(0, 10) >= date;
      }).sort((a, b) => sentAt(a) - sentAt(b))[0] || null;
      if (hit) used.add(hit.id);
    }
    if (!hit) { result[inv.id] = { sent: false }; return; }
    const t = sentAt(hit);
    // A bounce / spam report for this customer's invoice email within 3 days of the send
    const problem = (data.emailEvents || []).find(e =>
      e.customerId === customerId &&
      (e.docType === "invoice" || e.docType === "invoice_copies") &&
      (e.eventType === "email.bounced" || e.eventType === "email.complained") &&
      Date.parse(e.createdAt) >= t - 60000 && Date.parse(e.createdAt) <= t + 3 * 86400000 &&
      // …and only if this was the customer's latest invoice email before the bounce
      !mine.some(c => c.id !== hit.id && sentAt(c) > t && sentAt(c) <= Date.parse(e.createdAt) + 60000));
    const manual = (hit.note || "").startsWith("Invoice marked as sent");
    result[inv.id] = { sent: true, sentAt: t, problem: problem || null, manual, commId: hit.id };
  });
  return result;
}
// "Mark as sent" — for invoices handed over / posted / emailed outside the app, or
// customers with no email address. Logs an entry on the customer (like a real send does)
// so the invoice stops showing as "Not emailed". Undo removes that entry again.
async function markInvoiceSent(data, inv, returnView) {
  const job = data.jobs.find(j => j.id === inv.jobId);
  if (!job?.customerId) { alert("This invoice isn't linked to a customer."); return; }
  const tag = inv.sageInvoiceNo ? `· ${inv.sageInvoiceNo}` : `· ref ${inv.id}`;
  const entry = { id: uid(), customerId: job.customerId, contactId: "", contactName: "", type: "Email", direction: "out",
    note: `Invoice marked as sent (£${inv.total}) ${tag}`, timestamp: Date.now(), createdAt: todayISO() };
  await saveAndReload({ ...data, communications: [...(data.communications || []), entry] }, returnView);
}
async function undoInvoiceSent(commId, returnView) {
  if (!window.confirm("Undo 'marked as sent' for this invoice?")) return;
  try { await deleteRecord("communications", commId); } catch (e) { alert("Undo failed: " + (e?.message || e)); return; }
  addTombstone(commId);
  removeSig(commId);
  const d = loadData();
  localStorage.setItem(DB_KEY, JSON.stringify({ ...d, communications: (d.communications || []).filter(c => c.id !== commId) }));
  try { localStorage.setItem(RETURN_VIEW_KEY, JSON.stringify(returnView)); } catch {}
  window.location.reload();
}
function InvoiceEmailBadge({ status, data, invoice, returnView }) {
  if (!status) return null;
  const base = { display:"inline-block", fontSize:11, fontWeight:700, padding:"2px 7px", borderRadius:6 };
  const linkBtn = { fontSize:12, fontWeight:700, padding:"5px 10px", borderRadius:6, cursor:"pointer", fontFamily:"inherit" };
  const stop = fn => e => { e.stopPropagation(); fn(); };
  let badge;
  if (!status.sent) badge = <span style={{ ...base, color:"#DC2626", background:"#FEF2F2" }}>✉️ Not emailed</span>;
  else if (status.problem) badge = <span style={{ ...base, color:"#DC2626", background:"#FEF2F2" }}>⚠️ {status.problem.eventType === "email.complained" ? "Marked as spam" : "Bounced"}</span>;
  else if (status.manual) badge = <span style={{ ...base, color:"#374151", background:"#F3F4F6" }}>✓ Marked as sent {new Date(status.sentAt).toLocaleDateString("en-GB", { day:"numeric", month:"short" })}</span>;
  else badge = <span style={{ ...base, color:"#059669", background:"#ECFDF5" }}>✓ Emailed {new Date(status.sentAt).toLocaleDateString("en-GB", { day:"numeric", month:"short" })}</span>;
  const needs = !status.sent || !!status.problem;
  return (
    <div style={{ display:"flex", alignItems:"center", gap:8, marginTop:4, flexWrap:"wrap" }}>
      {badge}
      {needs && data && invoice && (
        <button onClick={stop(() => markInvoiceSent(data, invoice, returnView))}
          style={{ ...linkBtn, border:"1.5px solid #1E3A5F", background:"#fff", color:"#1E3A5F" }}>Mark as sent</button>
      )}
      {status.manual && !status.problem && (
        <button onClick={stop(() => undoInvoiceSent(status.commId, returnView))}
          style={{ ...linkBtn, border:"none", background:"transparent", color:"#6B7280", textDecoration:"underline", padding:"5px 2px" }}>Undo</button>
      )}
    </div>
  );
}

function InvoicesList({ data, setView, initialFilter }) {
  const [filter, setFilter] = useState(initialFilter || "Unpaid");
  const [search, setSearch] = useState("");
  // Paid tab: date range for checking against Sage (defaults to this month so far)
  const [paidFrom, setPaidFrom] = useState(() => todayISO().slice(0, 8) + "01");
  const [paidTo, setPaidTo] = useState(() => todayISO());
  const paidOn = inv => String(inv.paidDate || inv.job?.date || inv.createdAt || "").slice(0, 10);
  const oneMonthAgo = (() => { const d = new Date(); d.setMonth(d.getMonth()-1); return d.toISOString().split("T")[0]; })();
  const invOverdue = (inv, jobDate) => !inv.paid && ((jobDate || inv.createdAt || "") < oneMonthAgo) && (jobDate || inv.createdAt);
  const emailStatus = useMemo(() => getInvoiceEmailStatus(data), [data]);
  const needsEmail = s => !s || !s.sent || !!s.problem;
  // Invoices from the last 30 days that never went out, or bounced
  const thirtyDaysAgo = (() => { const d = new Date(); d.setDate(d.getDate()-30); return d.toISOString().split("T")[0]; })();
  const notSentRecent = data.invoices.filter(inv => {
    const job = data.jobs.find(j => j.id === inv.jobId);
    return String(job?.date || inv.createdAt || "").slice(0, 10) >= thirtyDaysAgo && needsEmail(emailStatus[inv.id]);
  });
  const anyOverdue = data.invoices.some(inv => {
    const job = data.jobs.find(j => j.id === inv.jobId);
    return invOverdue(inv, job?.date);
  });
  const enriched = data.invoices.map(inv => {
    const job      = data.jobs.find(j => j.id === inv.jobId);
    const customer = job ? data.customers.find(c => c.id === job.customerId) : null;
    const vehicle  = job?.vehicleId ? data.vehicles.find(v => v.id === job.vehicleId) : null;
    return { ...inv, job, customer, vehicle, overdue: invOverdue(inv, job?.date) };
  }).filter(inv => {
    if (search.trim()) return (inv.sageInvoiceNo||"").toLowerCase().includes(search.trim().toLowerCase());
    if (filter==="Unpaid") return !inv.paid;
    if (filter==="NotSent") return notSentRecent.some(n => n.id === inv.id);
    if (filter==="Paid")   return  inv.paid && (!paidFrom || paidOn(inv) >= paidFrom) && (!paidTo || paidOn(inv) <= paidTo);
    return true;
  }).sort((a,b) => {
    const byDate = (b.job?.date||b.createdAt||"").localeCompare(a.job?.date||a.createdAt||"");
    if (filter==="Paid") return (b.paidDate||b.job?.date||b.createdAt||"").localeCompare(a.paidDate||a.job?.date||a.createdAt||"");
    if (filter==="All") {
      // Highest invoice number first (SI-170, SI-169 …). Invoices with no number yet are
      // the newest, so they go at the very top, newest date first.
      const num = i => parseInt(String(i.sageInvoiceNo || "").replace(/\D/g, ""), 10) || 0;
      return (num(b) === 0) - (num(a) === 0) || num(b) - num(a) || byDate;
    }
    return byDate;
  });

  const total = enriched.reduce((s,i) => s+(parseFloat(i.total)||0), 0);
  const pill  = (active, red) => ({ padding:"12px 22px", borderRadius:99, fontSize:15, fontWeight:600, cursor:"pointer", border: red && !active ? "2px solid #DC2626" : "none", background:active?(red?"#DC2626":"#1E3A5F"):"#F3F4F6", color:active?"#fff":(red?"#DC2626":"#6B7280"), fontFamily:"inherit", whiteSpace:"nowrap" });

  return (
    <div>
      <h2 style={{ margin:"0 0 14px", fontSize:20, fontWeight:800, color:"#1E3A5F" }}>Invoices</h2>
      {anyOverdue && (
        <div style={{ background:"#DC2626", color:"#fff", borderRadius:10, padding:"10px 14px", marginBottom:12, fontSize:14, fontWeight:700 }}>
          ⚠️ You have unpaid invoices over 1 month overdue
        </div>
      )}
      {notSentRecent.length > 0 && filter !== "NotSent" && (
        <div onClick={() => { setSearch(""); setFilter("NotSent"); }}
          style={{ background:"#FEF2F2", color:"#DC2626", border:"1.5px solid #FCA5A5", borderRadius:10, padding:"10px 14px", marginBottom:12, fontSize:14, fontWeight:700, cursor:"pointer" }}>
          ✉️ {notSentRecent.length} invoice{notSentRecent.length===1?"":"s"} from the last 30 days not emailed (or bounced) — tap to see
        </div>
      )}
      {filter === "NotSent" && (
        <div style={{ background:"#FEF2F2", borderRadius:10, padding:"10px 14px", marginBottom:12, fontSize:13, color:"#7F1D1D" }}>
          <b>Not emailed or bounced — last 30 days.</b> Tap one to open the job and email it. Tap a tab below to go back.
        </div>
      )}
      <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by Sage invoice number…"
        style={{ ...inputStyle, marginBottom:12 }} />
      <div style={{ display:"flex", background:"#F1F3F5", borderRadius:12, padding:4, marginBottom:16 }}>
        {["Unpaid","Paid","All"].map(f => {
          const active = filter===f;
          const red = f==="Unpaid" && anyOverdue;
          return (
            <button key={f} onClick={() => setFilter(f)}
              style={{
                flex:1, whiteSpace:"nowrap",
                padding:"9px 14px", borderRadius:9, border:"none", cursor:"pointer",
                fontSize:14, fontWeight:active?700:600, fontFamily:"inherit",
                background: active ? (red ? "#DC2626" : "#1E3A5F") : "transparent",
                color: active ? "#fff" : (red ? "#DC2626" : "#6B7280"),
                boxShadow: active ? "0 1px 3px rgba(0,0,0,.15)" : "none",
              }}>
              {f}
            </button>
          );
        })}
      </div>
      {enriched.length > 0 && (
        <Card style={{ background:"#EFF6FF", borderColor:"#BFDBFE" }}>
          <div style={{ display:"flex", justifyContent:"space-between" }}>
            <span style={{ fontSize:13, color:"#1D4ED8", fontWeight:600 }}>{filter==="Unpaid"?"Outstanding":filter==="Paid"?"Total Received":"Total"}</span>
            <span style={{ fontSize:18, fontWeight:800, color:"#1D4ED8" }}>£{total.toFixed(2)}</span>
          </div>
        </Card>
      )}
      {filter==="Paid" && !search.trim() && (
        <div style={{ marginBottom:12 }}>
          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8 }}>
            <label style={{ minWidth:0, fontSize:12, color:"#6B7280", fontWeight:600 }}>Paid from
              <input type="date" value={paidFrom} onChange={e => setPaidFrom(e.target.value)}
                style={{ ...inputStyle, marginTop:4, minWidth:0, display:"block", WebkitAppearance:"none", fontSize:14, padding:"9px 8px" }} />
            </label>
            <label style={{ minWidth:0, fontSize:12, color:"#6B7280", fontWeight:600 }}>to
              <input type="date" value={paidTo} onChange={e => setPaidTo(e.target.value)}
                style={{ ...inputStyle, marginTop:4, minWidth:0, display:"block", WebkitAppearance:"none", fontSize:14, padding:"9px 8px" }} />
            </label>
          </div>
          <div style={{ display:"flex", gap:8, marginTop:8 }}>
            <button onClick={() => { setPaidFrom(""); setPaidTo(""); }} style={{ flex:1, padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", background:"#fff", fontSize:14, fontWeight:600, color:"#374151", cursor:"pointer", fontFamily:"inherit" }}>All dates</button>
            <button onClick={() => printPaidList(enriched, paidFrom, paidTo, paidOn)} disabled={enriched.length === 0} style={{ flex:1, padding:"10px 12px", borderRadius:8, border:"none", background:"#1E3A5F", fontSize:14, fontWeight:700, color:"#fff", cursor:"pointer", fontFamily:"inherit" }}>🖨️ Print / PDF</button>
          </div>
        </div>
      )}
      {enriched.length === 0 && <p style={{ color:"#9CA3AF", textAlign:"center", fontSize:14 }}>No invoices found</p>}
      {/* Paid tab: grouped by the day the money came in, with a total per day — easy to tick off against Sage */}
      {filter==="Paid" && !search.trim() && (() => {
        const days = [];
        enriched.forEach(inv => {
          const d = paidOn(inv);
          let g = days.find(x => x.date === d);
          if (!g) { g = { date: d, items: [], total: 0 }; days.push(g); }
          g.items.push(inv);
          g.total += parseFloat(inv.total) || 0;
        });
        return days.map(g => (
          <div key={g.date || "none"} style={{ marginBottom:14 }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"baseline", padding:"4px 2px", borderBottom:"2px solid #1E3A5F", marginBottom:6 }}>
              <span style={{ fontSize:14, fontWeight:800, color:"#1E3A5F" }}>{g.date ? fmtDate(g.date) : "No paid date"}</span>
              <span style={{ fontSize:14, fontWeight:800, color:"#1E3A5F" }}>£{g.total.toFixed(2)}</span>
            </div>
            {g.items.map(inv => (
              <div key={inv.id} onClick={() => inv.job && setView({ screen:"jobDetail", id:inv.job.id, from:{ screen:"invoices", filter } })}
                style={{ display:"flex", justifyContent:"space-between", gap:8, padding:"8px 4px", borderBottom:"1px solid #F3F4F6", cursor:"pointer" }}>
                <div style={{ minWidth:0, flex:1, overflowWrap:"anywhere" }}>
                  <div style={{ fontSize:14, fontWeight:700, color:"#111827" }}>
                    {inv.sageInvoiceNo || <span style={{ color:"#B45309" }}>No Sage no.</span>}
                    <span style={{ fontWeight:500, color:"#374151" }}> · {inv.customer?.company || inv.customer?.companyContact || "Unknown"}</span>
                  </div>
                  <div style={{ fontSize:12, color:"#6B7280" }}>
                    {inv.paymentMethod || "—"}{inv.paymentRef ? ` · ref ${inv.paymentRef}` : ""}
                    {inv.sagePaymentId ? " · ☑️ in Sage" : inv.sageInvoiceId ? " · not checked in Sage" : " · not linked to Sage"}
                  </div>
                </div>
                <div style={{ fontSize:15, fontWeight:800, color:"#059669", flexShrink:0 }}>£{(parseFloat(inv.total) || 0).toFixed(2)}</div>
              </div>
            ))}
          </div>
        ));
      })()}
      {!(filter==="Paid" && !search.trim()) && enriched.map(inv => (
        <Card key={inv.id} onClick={() => inv.job && setView({ screen:"jobDetail", id:inv.job.id, from:{ screen:"invoices", filter } })}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
            <div>
              <div style={{ fontWeight:700, fontSize:15 }}>{inv.customer?.company||"Unknown"}</div>
              <div style={{ fontSize:12, color:"#9CA3AF" }}>{fmtDate(inv.job?.date || inv.createdAt)}{inv.job?.jobType ? " · " + inv.job.jobType : ""}</div>
              {inv.billTo?.company && <div style={{ fontSize:12, color:"#1D4ED8", fontWeight:600, marginTop:1 }}>🏢 Invoice to: {inv.billTo.company}</div>}
              {inv.lineItems?.length > 1 && <div style={{ fontSize:12, color:"#1E3A5F", fontWeight:600, marginTop:1 }}>📋 Combined — {inv.lineItems.length} vehicles</div>}
              {inv.vehicle && <div style={{ fontSize:12, color:"#6B7280", marginTop:1 }}>🚗 {[inv.vehicle.make, inv.vehicle.model, inv.vehicle.reg].filter(Boolean).join(" · ")}</div>}
              {inv.sageInvoiceNo && <div style={{ fontSize:12, color:"#1E3A5F", fontWeight:600, marginTop:1 }}>Sage: {inv.sageInvoiceNo}</div>}
              <InvoiceEmailBadge status={emailStatus[inv.id]} data={data} invoice={inv} returnView={{ screen:"invoices", filter }} />
            </div>
            <div style={{ textAlign:"right" }}>
              <div style={{ fontWeight:800, fontSize:16, color:inv.paid?"#059669":"#1E3A5F" }}>£{parseFloat(inv.total).toFixed(2)}</div>
              <div style={{ fontSize:11, color:inv.paid?"#059669":inv.overdue?"#DC2626":"#D97706", fontWeight:600 }}>{inv.paid?"Paid":inv.overdue?"OVERDUE":"Unpaid"}</div>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

// ── Root App ──────────────────────────────────────────────────────────────────
// ── Notification & Sound System ───────────────────────────────────────────────
function playAlertSound() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const times = [0, 0.2, 0.4];
    times.forEach(t => {
      const osc  = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 880;
      osc.type = "sine";
      gain.gain.setValueAtTime(0, ctx.currentTime + t);
      gain.gain.linearRampToValueAtTime(0.4, ctx.currentTime + t + 0.05);
      gain.gain.linearRampToValueAtTime(0, ctx.currentTime + t + 0.18);
      osc.start(ctx.currentTime + t);
      osc.stop(ctx.currentTime + t + 0.2);
    });
  } catch(e) {}
}

function sendNotification(title, body) {
  playAlertSound();
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification(title, { body, icon: "/logo.png", badge: "/logo.png" });
  }
}

function scheduleNotifications(data) {
  // Clear any existing scheduled timers stored on window
  if (window._crmTimers) window._crmTimers.forEach(clearTimeout);
  window._crmTimers = [];

  const now  = new Date();
  const today = now.toISOString().split("T")[0];
  const todayJobs = data.jobs.filter(j =>
    j.date === today && ["Booked"].includes(j.status)
  );

  // 9am daily summary
  const nineAm = new Date();
  nineAm.setHours(9, 0, 0, 0);
  const msTo9am = nineAm - now;
  if (msTo9am > 0 && todayJobs.length > 0) {
    window._crmTimers.push(setTimeout(() => {
      sendNotification(
        "📋 Windscreen Repairs Bristol",
        `You have ${todayJobs.length} job${todayJobs.length > 1 ? "s" : ""} booked today`
      );
    }, msTo9am));
  }

  // 1 hour before each job
  todayJobs.forEach(job => {
    if (!job.jobTime) return;
    const [h, m] = job.jobTime.split(":").map(Number);
    const jobDate = new Date();
    jobDate.setHours(h, m, 0, 0);
    const alertTime = new Date(jobDate - 60 * 60 * 1000); // 1hr before
    const msToAlert = alertTime - now;
    if (msToAlert > 0) {
      const cust = data.customers.find(c => c.id === job.customerId);
      const veh  = data.vehicles.find(v => v.id === job.vehicleId);
      const name = cust?.company || job.driverName || "Customer";
      const car  = veh ? `${veh.make} ${veh.model} · ${veh.reg}` : "";
      window._crmTimers.push(setTimeout(() => {
        sendNotification(
          `🔧 Job in 1 hour — ${job.jobTime}`,
          `${name}${car ? ` · ${car}` : ""}${job.locAddress1 ? ` · ${job.locAddress1}` : ""}`
        );
      }, msToAlert));
    }
  });

  // 1 hour before each site inspection booked today
  (data.inspections || []).filter(i => i.date === today && i.time).forEach(insp => {
    const [h, m] = insp.time.split(":").map(Number);
    const at = new Date(); at.setHours(h, m, 0, 0);
    const msToAlert = at - 60 * 60 * 1000 - now;
    if (msToAlert > 0) {
      const cust = insp.customerId ? data.customers.find(c => c.id === insp.customerId) : null;
      const name = cust ? (cust.company || cust.companyContact) : (insp.siteName || "Site");
      window._crmTimers.push(setTimeout(() => {
        sendNotification(`🔍 Site inspection in 1 hour — ${insp.time}`, name || "Site inspection");
      }, msToAlert));
    }
  });

  // (Reminder alerts now come from the phone's Calendar — see addReminderToCalendar.)
}

// ── Calendar ──────────────────────────────────────────────────────────────────
function CalendarView({ data, setView, device }) {
  const [mode, setMode] = useState("month"); // "month" | "agenda" | "day"
  const [selectedDay, setSelectedDay] = useState(null);
  const [selectedDate, setSelectedDate] = useState(null);
  const today = new Date();
  const [cursor, setCursor] = useState(new Date(today.getFullYear(), today.getMonth(), 1));

  const monthNames = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  const dayNames = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];

  const jobsByDate = {};
  (data.jobs || []).forEach(j => {
    if (!j.date) return;
    (jobsByDate[j.date] = jobsByDate[j.date] || []).push(j);
  });
  Object.values(jobsByDate).forEach(arr => arr.sort((a,b) => (a.jobTime||"").localeCompare(b.jobTime||"")));
  // Site inspections on the calendar too (archived ones — all repaired — are left off)
  const inspByDate = {};
  (data.inspections || []).forEach(i => {
    if (!i.date || inspectionProgress(data, i).archived) return;
    (inspByDate[i.date] = inspByDate[i.date] || []).push(i);
  });
  Object.values(inspByDate).forEach(arr => arr.sort((a,b) => (a.time||"").localeCompare(b.time||"")));
  const inspName = i => {
    const c = i.customerId ? data.customers.find(x => x.id === i.customerId) : null;
    return c ? (c.company || c.companyContact || "Inspection") : (i.siteName || "Site inspection");
  };
  const InspCard = ({ i, big }) => (
    <Card onClick={() => setView({ screen:"inspectionDetail", id:i.id, from:{ screen:"calendar" } })} style={{ borderLeft:"4px solid #2563EB" }}>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
        <div>
          {big ? <div style={{ fontWeight:700, fontSize:16, color:"#1E3A5F" }}>{i.time || "—"}</div> : null}
          <div style={{ fontWeight:600, fontSize:14, marginTop: big ? 2 : 0 }}>{!big && i.time ? i.time + " · " : ""}{inspName(i)}</div>
          <div style={{ fontSize:12, color:"#9CA3AF", marginTop:1 }}>Site inspection{(i.vehicles||[]).length ? ` · ${(i.vehicles||[]).length} vehicle(s) logged` : ""}</div>
        </div>
        <span style={{ fontSize:10, fontWeight:700, color:"#fff", background:"#2563EB", padding:"3px 8px", borderRadius:6 }}>🔍 INSPECTION</span>
      </div>
    </Card>
  );

  const toISO = (y, m, d) => `${y}-${String(m+1).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
  const todayISO = toISO(today.getFullYear(), today.getMonth(), today.getDate());

  function custName(j) {
    const c = data.customers.find(x => x.id === j.customerId);
    return j.driverName || c?.company || c?.companyContact || "Job";
  }

  function MonthGrid() {
    const year = cursor.getFullYear(), month = cursor.getMonth();
    const firstDay = new Date(year, month, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < startOffset; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(d);
    const cellMinH = device === "phone" ? 52 : device === "tablet" ? 92 : 110;
    const maxEntries = device === "phone" ? 2 : 4;
    return (
      <div>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
          <Btn size="sm" variant="ghost" onClick={() => setCursor(new Date(year, month-1, 1))}>‹</Btn>
          <div style={{ fontWeight:800, fontSize:18, color:"#1E3A5F" }}>{monthNames[month]} {year}</div>
          <Btn size="sm" variant="ghost" onClick={() => setCursor(new Date(year, month+1, 1))}>›</Btn>
        </div>
        <div style={{ display:"grid", gridTemplateColumns:"repeat(7,1fr)", gap:5 }}>
          {dayNames.map(d => <div key={d} style={{ textAlign:"center", fontSize:12, fontWeight:700, color:"#9CA3AF", padding:"6px 0" }}>{device==="phone" ? d[0] : d}</div>)}
          {cells.map((d, i) => {
            if (d === null) return <div key={"e"+i} />;
            const iso = toISO(year, month, d);
            const dayJobs = jobsByDate[iso] || [];
            const dayInsp = inspByDate[iso] || [];
            const isToday = iso === todayISO;
            const dayOff = getTimeOffFor(iso, data.timeOff);
            return (
              <div key={iso} onClick={() => { setSelectedDate(iso); setMode("day"); }}
                style={{ minHeight:cellMinH, borderRadius:10, padding:device==="phone"?4:6, background: dayOff ? "#FFFBEB" : isToday ? "#EFF6FF" : "#fff", border: dayOff ? "1.5px solid #FDE68A" : isToday ? "2px solid #2563EB" : "1px solid #F3F4F6", cursor:"pointer", display:"flex", flexDirection:"column", position:"relative" }}>
                {dayOff && <div style={{ position:"absolute", top:4, right:4, fontSize:device==="phone"?9:11 }} title={dayOff.reason || "Time off"}>🏖️</div>}
                <div style={{ fontSize:device==="phone"?13:15, fontWeight:700, color: isToday ? "#2563EB" : "#374151" }}>{d}</div>
                {device === "phone" ? (
                  // Compact on phone: number of jobs that day (jobs, not repairs) in a bright badge
                  (dayJobs.length > 0 || dayInsp.length > 0) && (
                    <div style={{ flex:1, display:"flex", alignItems:"center", justifyContent:"center", gap:2, flexWrap:"wrap" }}>
                      {dayJobs.length > 0 && <div style={{ minWidth:24, height:24, padding:"0 6px", borderRadius:12, background:"#F97316", color:"#fff", fontSize:14, fontWeight:800, display:"flex", alignItems:"center", justifyContent:"center", boxShadow:"0 1px 3px rgba(249,115,22,.45)", boxSizing:"border-box" }}>
                        {dayJobs.length}
                      </div>}
                      {dayInsp.length > 0 && <div title="Site inspection" style={{ width:10, height:10, borderRadius:5, background:"#2563EB" }} />}
                    </div>
                  )
                ) : (
                  // Roomy: job labels on tablet/desktop
                  <>
                    {dayInsp.map(i => (
                      <div key={i.id} style={{ fontSize:9, fontWeight:600, color:"#fff", background:"#2563EB", borderRadius:3, padding:"1px 3px", marginTop:2, overflow:"hidden", whiteSpace:"nowrap", textOverflow:"ellipsis" }}>
                        🔍 {i.time ? i.time + " " : ""}{inspName(i)}
                      </div>
                    ))}
                    {dayJobs.slice(0,maxEntries).map(j => (
                      <div key={j.id} style={{ fontSize:9, fontWeight:600, color:"#fff", background:(STATUS_META[j.status]||STATUS_META.Booked).color, borderRadius:3, padding:"1px 3px", marginTop:2, overflow:"hidden", whiteSpace:"nowrap", textOverflow:"ellipsis" }}>
                        {j.jobTime ? j.jobTime + " " : ""}{custName(j)}
                      </div>
                    ))}
                    {dayJobs.length > maxEntries && <div style={{ fontSize:10, color:"#9CA3AF", marginTop:1 }}>+{dayJobs.length-maxEntries} more</div>}
                  </>
                )}
              </div>
            );
          })}
        </div>
        {(() => {
          // Month totals: jobs, and repairs (each chip/crack on a job counts as one)
          const prefix = `${year}-${String(month + 1).padStart(2, "0")}-`;
          const monthJobs = (data.jobs || []).filter(j => (j.date || "").startsWith(prefix));
          const repairsOf = j => j.repairs?.length || (j.damageType ? 1 : 0);
          const isDone = j => ["Complete", "Invoiced", "Paid"].includes(j.status);
          const done = monthJobs.filter(isDone), todo = monthJobs.filter(j => !isDone(j));
          const sum = list => list.reduce((t, j) => t + repairsOf(j), 0);
          const Box = ({ label, total, d, t }) => (
            <div style={{ flex:1, background:"#fff", border:"1px solid #F3F4F6", borderRadius:12, padding:"12px 14px" }}>
              <div style={{ fontSize:12, fontWeight:700, color:"#6B7280", textTransform:"uppercase", letterSpacing:"0.05em" }}>{label}</div>
              <div style={{ fontSize:26, fontWeight:800, color:"#F97316", lineHeight:1.2, marginTop:2 }}>{total}</div>
              <div style={{ fontSize:12, color:"#374151", marginTop:2 }}><b style={{ color:"#059669" }}>{d}</b> done · <b style={{ color:"#1E3A5F" }}>{t}</b> to do</div>
            </div>
          );
          return (
            <div style={{ marginTop:14 }}>
              <div style={{ fontSize:13, fontWeight:700, color:"#1E3A5F", marginBottom:8 }}>{monthNames[month]} totals</div>
              <div style={{ display:"flex", gap:10 }}>
                <Box label="Jobs" total={monthJobs.length} d={done.length} t={todo.length} />
                <Box label="Repairs" total={sum(monthJobs)} d={sum(done)} t={sum(todo)} />
              </div>
            </div>
          );
        })()}
      </div>
    );
  }

  // ── Day view ──
  function DayView() {
    const d = selectedDate || todayISO;
    const dayJobs = jobsByDate[d] || [];
    const dt = new Date(d + "T00:00:00");
    const prevDay = () => { const x = new Date(dt); x.setDate(x.getDate()-1); setSelectedDate(toISO(x.getFullYear(), x.getMonth(), x.getDate())); };
    const nextDay = () => { const x = new Date(dt); x.setDate(x.getDate()+1); setSelectedDate(toISO(x.getFullYear(), x.getMonth(), x.getDate())); };
    const weekday = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][dt.getDay()];
    return (
      <div>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
          <Btn size="sm" variant="ghost" onClick={prevDay}>‹</Btn>
          <div style={{ textAlign:"center" }}>
            <div style={{ fontWeight:800, fontSize:17, color:"#1E3A5F" }}>{weekday}</div>
            <div style={{ fontSize:13, color:"#6B7280" }}>{fmtDate(d)}</div>
          </div>
          <Btn size="sm" variant="ghost" onClick={nextDay}>›</Btn>
        </div>
        {d >= todayISO && <Btn size="sm" variant="ghost" onClick={() => setView({ screen:"newInspection", prefillDate:d })} style={{ width:"100%", justifyContent:"center", marginBottom:12 }}>🔍 Book Site Inspection this day</Btn>}
        {(() => {
          const dayOff = getTimeOffFor(d, data.timeOff);
          if (!dayOff) return null;
          return (
            <p style={{ fontSize:13, color:"#B45309", background:"#FFFBEB", border:"1px solid #FDE68A", borderRadius:8, padding:"10px 12px", margin:"0 0 14px", textAlign:"center" }}>
              🏖️ You've marked yourself unavailable{dayOff.startTime ? ` from ${dayOff.startTime} to ${dayOff.endTime}` : " all day"}{dayOff.reason ? ` — ${dayOff.reason}` : ""}
            </p>
          );
        })()}
        {dayJobs.length === 0 && !(inspByDate[d] || []).length && <p style={{ fontSize:14, color:"#9CA3AF", textAlign:"center", marginTop:30 }}>No jobs on this day</p>}
        {(inspByDate[d] || []).map(i => <InspCard key={i.id} i={i} big />)}
        {dayJobs.map(j => (
          <Card key={j.id} onClick={() => setView({ screen:"jobDetail", id:j.id })}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
              <div>
                <div style={{ fontWeight:700, fontSize:16, color:"#1E3A5F" }}>{j.jobTime || "—"}</div>
                <div style={{ fontWeight:600, fontSize:14, marginTop:2 }}>{custName(j)}</div>
                <div style={{ fontSize:12, color:"#9CA3AF", marginTop:1 }}>{j.jobType}{j.damageType ? " · " + j.damageType : ""}</div>
                {(j.locTown || j.locAddress1) && <div style={{ fontSize:12, color:"#9CA3AF", marginTop:1 }}>📍 {[j.locAddress1, j.locTown].filter(Boolean).join(", ")}</div>}
              </div>
              <StatusBadge status={j.status} />
            </div>
          </Card>
        ))}
      </div>
    );
  }

  function Agenda() {
    // Ongoing/upcoming time off — shown on today's date if already underway, so it
    // doesn't disappear from view partway through a multi-day period.
    const timeOffByDate = {};
    (data.timeOff || []).forEach(t => {
      if (!t.startDate || !t.endDate || t.endDate < todayISO) return;
      const showOn = t.startDate < todayISO ? todayISO : t.startDate;
      (timeOffByDate[showOn] = timeOffByDate[showOn] || []).push(t);
    });

    const upcoming = [...new Set([...Object.keys(jobsByDate), ...Object.keys(timeOffByDate), ...Object.keys(inspByDate)])].filter(d => d >= todayISO).sort();
    if (upcoming.length === 0) return <p style={{ fontSize:13, color:"#9CA3AF", textAlign:"center", marginTop:30 }}>Nothing scheduled</p>;
    return (
      <div>
        {upcoming.map(date => (
          <div key={date} style={{ marginBottom:16 }}>
            <div style={{ fontSize:13, fontWeight:700, color: date===todayISO ? "#2563EB" : "#374151", marginBottom:6 }}>
              {date===todayISO ? "Today · " : ""}{fmtDate(date)}
            </div>
            {(timeOffByDate[date] || []).map(t => (
              <Card key={t.id} style={{ background:"#FFFBEB", borderColor:"#FDE68A" }}>
                <div style={{ fontWeight:600, fontSize:14, color:"#B45309" }}>
                  🏖️ {t.startDate < todayISO ? "Ongoing" : "Time off"}{t.startDate !== t.endDate ? ` until ${fmtDate(t.endDate)}` : ""}{t.startTime ? ` · ${t.startTime}–${t.endTime}` : ""}
                </div>
                {t.reason && <div style={{ fontSize:12, color:"#92400E" }}>{t.reason}</div>}
              </Card>
            ))}
            {(inspByDate[date] || []).map(i => <InspCard key={i.id} i={i} />)}
            {(jobsByDate[date] || []).map(j => (
              <Card key={j.id} onClick={() => setView({ screen:"jobDetail", id:j.id })}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                  <div>
                    <div style={{ fontWeight:600, fontSize:14 }}>{j.jobTime ? j.jobTime + " · " : ""}{custName(j)}</div>
                    <div style={{ fontSize:12, color:"#9CA3AF" }}>{j.jobType}{j.damageType ? " · " + j.damageType : ""}</div>
                  </div>
                  <StatusBadge status={j.status} />
                </div>
              </Card>
            ))}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div>
      <div style={{ display:"flex", gap:8, marginBottom:16 }}>
        <Btn variant={mode==="month"?"primary":"ghost"} size="sm" onClick={() => setMode("month")} style={{ flex:1, justifyContent:"center" }}>Month</Btn>
        <Btn variant={mode==="day"?"primary":"ghost"} size="sm" onClick={() => { if (!selectedDate) setSelectedDate(todayISO); setMode("day"); }} style={{ flex:1, justifyContent:"center" }}>Day</Btn>
        <Btn variant={mode==="agenda"?"primary":"ghost"} size="sm" onClick={() => setMode("agenda")} style={{ flex:1, justifyContent:"center" }}>Agenda</Btn>
      </div>

      {mode === "month" && <MonthGrid />}
      {mode === "day" && <DayView />}
      {mode === "agenda" && <Agenda />}
    </div>
  );
}

// ── Responsive sizing ─────────────────────────────────────────────────────────
// One app that adapts: phone (chunkier touch targets), tablet & desktop (roomier).
function useDeviceType() {
  const get = () => {
    const w = typeof window !== "undefined" ? window.innerWidth : 520;
    if (w >= 1024) return "desktop";
    if (w >= 700)  return "tablet";
    return "phone";
  };
  const [device, setDevice] = useState(get);
  useEffect(() => {
    const onResize = () => setDevice(get());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return device;
}

// Global CSS tuned per device — bigger inputs/buttons on phone, wider layout on tablet/desktop
function ResponsiveStyles({ device }) {
  const css = {
    phone: `
      .crm-shell { max-width: 100%; }
      input, select, textarea { font-size: 16px !important; padding: 14px 14px !important; }
      .crm-btn { padding: 14px 20px !important; font-size: 16px !important; }
      .crm-btn-sm { padding: 10px 14px !important; font-size: 14px !important; }
    `,
    tablet: `
      .crm-shell { max-width: 960px; }
      input, select, textarea { font-size: 15px !important; padding: 12px 14px !important; }
    `,
    desktop: `
      .crm-shell { max-width: 1100px; }
      input, select, textarea { font-size: 15px !important; padding: 11px 14px !important; }
    `,
  };
  // Stop the iPhone "rubber band" bounce that pulls the whole app down and shows a blank
  // gap above the header. If an older iPhone still bounces, the gap is navy at the top
  // (matching the header) and light at the bottom, so it doesn't show.
  const shared = `
    html, body { overscroll-behavior: none; height: 100%; overflow: hidden; }
    html { background: linear-gradient(#1E3A5F 50%, #F8FAFC 50%) 0 50% / 100% 200%; }
    body { background: #F8FAFC; }
    #root { height: 100%; }
    .crm-frame { height: 100%; display: flex; flex-direction: column; background: #F8FAFC; }
    .crm-scroll { flex: 1 1 0; min-height: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
  `;
  return <style>{shared + (css[device] || "")}</style>;
}

// ── Reports ───────────────────────────────────────────────────────────────────
// ── Settings ─────────────────────────────────────────────────────────────────
// ── Settings (landing) — clean navigation buttons, like Home ────────────────
// Finds records you deleted on this phone that are still sitting in the cloud (from before
// deletes were double-checked) and lets you remove them — after showing you what they are.
function CleanupDeletedButton() {
  const [busy, setBusy] = useState(false);
  async function run() {
    if (!navigator.onLine) { alert("You're offline — try again with signal."); return; }
    setBusy(true);
    try {
      const cloud = await pullFromCloud();
      const dead = new Set(getTombstones());
      const inferred = getInferredTombstones();
      const label = (key, r) => key === "customers" ? (r.company || r.companyContact) : key === "vehicles" ? r.reg : key === "jobs" ? `job ${r.date || ""}` : key === "invoices" ? `invoice ${r.sageInvoiceNo || ""} £${r.total || ""}` : (r.note || r.reason || r.contactName || r.id);
      const found = [];
      for (const [key, table] of TOMBSTONE_DELETE_ORDER) for (const r of cloud[key] || []) if (dead.has(r.id) && !inferred.has(r.id)) found.push({ key, table, r });
      if (!found.length) { alert("✅ Nothing to clean up — everything you've deleted is gone from the cloud."); setBusy(false); return; }
      const list = found.slice(0, 15).map(f => `• ${f.table}: ${label(f.key, f.r) || f.r.id}`).join("\n") + (found.length > 15 ? `\n…and ${found.length - 15} more` : "");
      if (!window.confirm(`These ${found.length} record(s) were deleted on this phone but are still in the cloud:\n\n${list}\n\nDelete them from the cloud now?`)) { setBusy(false); return; }
      let ok = 0, bad = 0, firstErr = "";
      for (const f of found) { try { await deleteRecord(f.table, f.r.id); ok++; } catch (e) { bad++; if (!firstErr) firstErr = e?.message || String(e); } }
      alert(bad ? `Deleted ${ok}. ${bad} couldn't be deleted:\n\n${firstErr}` : `✅ Deleted ${ok} record(s) from the cloud.`);
    } catch (e) { alert("Couldn't check: " + (e?.message || e)); }
    setBusy(false);
  }
  return (
    <button onClick={run} disabled={busy} style={{ width:"100%", padding:"10px 16px", borderRadius:10, border:"1.5px solid #E5E7EB", background:"#fff", color:"#374151", fontSize:14, fontWeight:600, cursor:"pointer", boxSizing:"border-box", fontFamily:"inherit" }}>
      {busy ? "Checking…" : "🧹 Clean Up Deleted Items"}
    </button>
  );
}

function AddressToggle() {
  const [on, setOn] = useState(showMyAddress());
  const flip = () => { const v = !on; try { localStorage.setItem(SHOW_ADDRESS_KEY, v ? "on" : "off"); } catch {} setOn(v); };
  return (
    <button onClick={flip} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", width:"100%", padding:"10px 16px", borderRadius:10, border:"1.5px solid #E5E7EB", background:"#fff", color:"#374151", fontSize:14, fontWeight:600, cursor:"pointer", boxSizing:"border-box", marginBottom:10, fontFamily:"inherit" }}>
      <span style={{ textAlign:"left" }}>🏠 Show my address on documents<br/><span style={{ fontSize:11, fontWeight:500, color:"#6B7280" }}>Day sheets, invoices, statements, reports, job cards</span></span>
      <span style={{ fontSize:12, fontWeight:800, color: on ? "#059669" : "#9CA3AF", background: on ? "#ECFDF5" : "#F3F4F6", padding:"4px 10px", borderRadius:99 }}>{on ? "ON" : "OFF"}</span>
    </button>
  );
}

function SageAutoToggle() {
  const [on, setOn] = useState(sageAutoOn());
  const flip = () => { const v = !on; try { localStorage.setItem(SAGE_AUTO_KEY, v ? "on" : "off"); } catch {} setOn(v); };
  return (
    <button onClick={flip} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", width:"100%", padding:"10px 16px", borderRadius:10, border:"1.5px solid #E5E7EB", background:"#fff", color:"#374151", fontSize:14, fontWeight:600, cursor:"pointer", boxSizing:"border-box", marginBottom:10, fontFamily:"inherit" }}>
      <span style={{ textAlign:"left" }}>🔁 Auto-send to Sage<br/><span style={{ fontSize:11, fontWeight:500, color:"#6B7280" }}>New customers, invoices, edits & payments</span></span>
      <span style={{ fontSize:12, fontWeight:800, color: on ? "#059669" : "#9CA3AF", background: on ? "#ECFDF5" : "#F3F4F6", padding:"4px 10px", borderRadius:99 }}>{on ? "ON" : "OFF"}</span>
    </button>
  );
}

// ── Email all trade customers ───────────────────────────────────────────────────
// One message (e.g. a price change) sent to every ticked trade customer — each gets their
// own email with their name filled in where the message says [Name]. A note is added to
// each customer's Communication tab.
const TRADE_PRICE_EMAIL = {
  subject: "Simplified trade pricing from 1 December",
  body: `Hi [Name],

Thank you for your continued business. From 1 December 2026 I'm moving all of my trade accounts onto one simple price, so everyone pays the same and invoices are easy to check:

• £35 per chip repair
• Capped at £105 per vehicle – however many chips I repair on the same vehicle in one visit, you'll never pay more than three

So 1 chip is £35, 2 chips are £70, and 3 or more chips are £105 in total.

Nothing else changes – I'll still come to you, and you'll still get before and after photos for every vehicle, clear invoices and statements. Payment terms stay at 30 days from the invoice date.

This rate will be fixed for at least 12 months.

If you have any questions, just give me a call on 07946 222246.

Many thanks,
Dave
Windscreen Repairs (Bristol)`,
};
function tradeGreetingName(c) {
  const ct = (c.contacts || []).find(x => x.receivesInvoices && x.name) || (c.contacts || []).find(x => x.name);
  const n = (ct?.name || c.companyContact || "").trim();
  return n ? n.split(/\s+/)[0] : "there";
}
function TradeEmailView({ data, setView }) {
  const trade = data.customers
    .filter(c => c.custType === "Trade")
    .map(c => ({ c, to: getRecipientEmail(c, "receivesInvoices") || getRecipientEmail(c, "receivesStatements") }))
    .sort((a, b) => (a.c.company || "").localeCompare(b.c.company || ""));
  const [selected, setSelected] = useState(() => Object.fromEntries(trade.map(({ c, to }) => [c.id, !!to && !/\bsmc\b/i.test(c.company || "")])));
  const [subject, setSubject] = useState(TRADE_PRICE_EMAIL.subject);
  const [body, setBody] = useState(TRADE_PRICE_EMAIL.body);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState(null);   // { done, total, failed: [] }
  const chosen = trade.filter(t => selected[t.c.id] && t.to);

  async function sendAll() {
    if (!chosen.length) return;
    if (!window.confirm(`Send this email to ${chosen.length} trade customer${chosen.length === 1 ? "" : "s"}?\n\nEach gets their own copy with their name filled in. You'll get a blind copy of each.`)) return;
    setSending(true);
    const failed = [], sentTo = [];
    for (let i = 0; i < chosen.length; i++) {
      const { c, to } = chosen[i];
      setProgress({ done: i, total: chosen.length, failed });
      try {
        const res = await fetch("/api/send-statement", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "message", to, customerId: c.id, subject, message: body.replace(/\[Name\]/g, tradeGreetingName(c)) }) });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || `Send failed (${res.status})`);
        sentTo.push(c);
      } catch (e) { failed.push(`${c.company || c.companyContact}: ${e?.message || e}`); }
      await new Promise(r => setTimeout(r, 600));   // gentle pace for the email service
    }
    if (sentTo.length) {
      await silentSave(cur => ({ communications: [...(cur.communications || []), ...sentTo.map(c => ({
        id: uid(), customerId: c.id, contactId: "", contactName: "", type: "Email", direction: "out",
        note: `Emailed: ${subject}`, timestamp: Date.now(), createdAt: todayISO() }))] }));
    }
    setProgress({ done: chosen.length, total: chosen.length, failed });
    setSending(false);
    alert(failed.length ? `Sent to ${sentTo.length}. ${failed.length} failed:\n\n${failed.join("\n")}` : `✅ Sent to all ${sentTo.length} customers.`);
  }

  const lbl = { fontSize:12, fontWeight:700, color:"#6B7280", textTransform:"uppercase", letterSpacing:"0.05em", margin:"16px 0 6px" };
  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 4px" }}>📣 Email All Trade Customers</h2>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 8px" }}>Each customer gets their own email. <b>[Name]</b> is replaced with their contact's first name. SMC is unticked as you've already told them.</p>

      <div style={lbl}>Send to ({chosen.length})</div>
      <div style={{ display:"flex", gap:8, marginBottom:8 }}>
        <Btn size="sm" variant="ghost" onClick={() => setSelected(Object.fromEntries(trade.map(({ c, to }) => [c.id, !!to])))}>Tick all</Btn>
        <Btn size="sm" variant="ghost" onClick={() => setSelected({})}>Untick all</Btn>
      </div>
      <div style={{ maxHeight:280, overflowY:"auto", border:"1px solid #F3F4F6", borderRadius:10 }}>
        {trade.map(({ c, to }) => (
          <label key={c.id} style={{ display:"flex", alignItems:"center", gap:10, padding:"9px 12px", borderBottom:"1px solid #F3F4F6", cursor: to ? "pointer" : "default", opacity: to ? 1 : 0.5, background: selected[c.id] && to ? "#EFF6FF" : "#fff" }}>
            <input type="checkbox" disabled={!to} checked={!!selected[c.id] && !!to} onChange={() => setSelected(s => ({ ...s, [c.id]: !s[c.id] }))} style={{ width:18, height:18 }} />
            <div style={{ flex:1, minWidth:0 }}>
              <div style={{ fontWeight:700, fontSize:14, color:"#111827" }}>{c.company || c.companyContact}</div>
              <div style={{ fontSize:12, color:"#9CA3AF", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{to ? `Hi ${tradeGreetingName(c)} · ${to}` : "No email address"}</div>
            </div>
          </label>
        ))}
      </div>

      <div style={lbl}>Subject</div>
      <Input value={subject} onChange={setSubject} />
      <div style={lbl}>Message</div>
      <textarea value={body} onChange={e => setBody(e.target.value)} rows={18}
        style={{ width:"100%", boxSizing:"border-box", padding:"10px 12px", borderRadius:10, border:"1.5px solid #E5E7EB", fontSize:14, fontFamily:"inherit", lineHeight:1.45 }} />

      {progress && sending && <p style={{ fontSize:13, color:"#1E3A5F", fontWeight:700 }}>Sending {progress.done + 1} of {progress.total}…</p>}
      <Btn onClick={sendAll} disabled={sending || !chosen.length || !subject.trim() || !body.trim()} style={{ width:"100%", justifyContent:"center", marginTop:12 }}>
        {sending ? "Sending…" : `✉️ Send to ${chosen.length} customer${chosen.length === 1 ? "" : "s"}`}
      </Btn>
    </div>
  );
}

function SettingsView({ data, setView }) {
  const tradeCustomers = (data.customers || []).filter(c => c.custType === "Trade");
  const oneMonthAgo = (() => { const d = new Date(); d.setMonth(d.getMonth()-1); return d.toISOString().split("T")[0]; })();
  const overdueCount = tradeCustomers.filter(c => getUnpaidInvoices(data, c.id).some(inv => (inv.job?.date || inv.createdAt || "") < oneMonthAgo)).length;
  const outdatedTermsCount = tradeCustomers.filter(c => c.email && (!c.termsSentAt || c.termsSentVersion !== TERMS_VERSION)).length;

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"dashboard" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 16px" }}>Settings</h2>

      <Btn onClick={() => setView({ screen:"settingsTerms" })} variant="ghost" style={{ width:"100%", justifyContent:"space-between", marginBottom:10 }}>
        <span>📜 Terms & Conditions</span>
        {outdatedTermsCount > 0 && <span style={{ fontSize:11, fontWeight:700, color:"#B45309", background:"#FFFBEB", padding:"3px 8px", borderRadius:6 }}>{outdatedTermsCount} to send</span>}
      </Btn>
      <Btn onClick={() => setView({ screen:"settingsOffers" })} variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>💷 Trade Offers</Btn>
      <Btn onClick={() => setView({ screen:"settingsBalances" })} variant="ghost" style={{ width:"100%", justifyContent:"space-between", marginBottom:10 }}>
        <span>⚠️ Outstanding & Overdue</span>
        {overdueCount > 0 && <span style={{ fontSize:11, fontWeight:700, color:"#DC2626", background:"#FEF2F2", padding:"3px 8px", borderRadius:6 }}>{overdueCount} overdue</span>}
      </Btn>
      <Btn onClick={() => setView({ screen:"settingsPricing" })} variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>💰 Pricing</Btn>
      <Btn onClick={() => setView({ screen:"tradeEmail" })} variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>📣 Email All Trade Customers</Btn>
      <Btn onClick={() => setView({ screen:"settingsTimeOff" })} variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>🏖️ Time Off</Btn>
      <Btn onClick={() => setView({ screen:"emailIssues" })} variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:10, gap:8 }}>
        <span>📧 Email Delivery Issues</span>
        {(data.emailEvents || []).length > 0 && <span style={{ fontSize:11, fontWeight:700, color:"#DC2626", background:"#FEF2F2", padding:"3px 8px", borderRadius:6 }}>{data.emailEvents.length}</span>}
      </Btn>
      <a href="/api/sage-connect" style={{ display:"flex", justifyContent:"center", alignItems:"center", width:"100%", padding:"10px 16px", borderRadius:10, border:"1.5px solid #E5E7EB", background:"#fff", color:"#374151", fontSize:14, fontWeight:600, cursor:"pointer", boxSizing:"border-box", textDecoration:"none", marginBottom:10 }}>🔗 Connect to Sage</a>
      <Btn onClick={() => setView({ screen:"sageLink" })} variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>🧩 Link Customers to Sage</Btn>
      <Btn onClick={() => setView({ screen:"sageInvoiceMatch" })} variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>🧾 Match Invoices to Sage</Btn>
      <Btn onClick={() => setView({ screen:"sagePayments" })} variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>💷 Payments to Sage</Btn>
      <Btn onClick={() => setView({ screen:"sageDates" })} variant="ghost" style={{ width:"100%", justifyContent:"center", marginBottom:10 }}>📅 Check Dates Against Sage</Btn>
      <SageAutoToggle />
      <AddressToggle />

      <div style={{ marginTop:20 }}>
        <h3 style={{ fontSize:13, fontWeight:700, color:"#6B7280", margin:"0 0 10px", textTransform:"uppercase", letterSpacing:"0.05em" }}>Data Tools</h3>
        <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
          <CleanupDeletedButton />
          <label style={{ width:"100%", display:"flex", justifyContent:"center", alignItems:"center", gap:8, padding:"10px 16px", borderRadius:10, border:"1.5px solid #E5E7EB", background:"#fff", color:"#374151", fontSize:14, fontWeight:600, cursor:"pointer", boxSizing:"border-box" }}>
            🖼️ Restore Missing Photos From Backup
            <input type="file" accept="application/json,.json" style={{ display:"none" }} onChange={e => { const f = e.target.files?.[0]; if (f) restorePhotosOnly(f); e.target.value = ""; }} />
          </label>
          <Btn variant="ghost" onClick={fixJobInvoiceStatusMismatches} style={{ width:"100%", justifyContent:"center" }}>🔧 Fix Job/Invoice Status Mismatches</Btn>
          <label style={{ width:"100%", display:"flex", justifyContent:"center", alignItems:"center", gap:8, padding:"10px 16px", borderRadius:10, border:"1.5px solid #FECACA", background:"#FEF2F2", color:"#DC2626", fontSize:14, fontWeight:600, cursor:"pointer", boxSizing:"border-box" }}>
            📤 Restore Backup (replaces all data)
            <input type="file" accept="application/json,.json" style={{ display:"none" }} onChange={e => { const f = e.target.files?.[0]; if (f) restoreBackup(f); e.target.value = ""; }} />
          </label>
        </div>
        <p style={{ fontSize:11, color:"#9CA3AF", margin:"8px 2px 0" }}>Restore Backup replaces everything with a saved backup file — only use it to recover lost data.</p>
      </div>

      <div style={{ background:"#fff", border:"1px solid #F3F4F6", borderRadius:12, padding:16, marginTop:16 }}>
        <Btn variant="ghost" onClick={async () => { if (window.confirm("Sign out?")) await signOut(); }} style={{ width:"100%", justifyContent:"center", color:"#DC2626" }}>🚪 Log Out</Btn>
      </div>
    </div>
  );
}

// ── Settings → Terms & Conditions ────────────────────────────────────────────
function SettingsTermsView({ data, setView }) {
  const tradeCustomers = (data.customers || []).filter(c => c.custType === "Trade").sort((a,b) => (a.company||"").localeCompare(b.company||"", undefined, { sensitivity:"base" }));
  const withEmail = tradeCustomers.filter(c => c.email);
  const noEmailWithPhone = tradeCustomers.filter(c => !c.email && c.phone);
  const noContact = tradeCustomers.filter(c => !c.email && !c.phone);
  const isCurrent = c => c.termsSentAt && c.termsSentVersion === TERMS_VERSION;

  const [selected, setSelected] = useState(() => {
    const s = {}; withEmail.forEach(c => { s[c.id] = !isCurrent(c); }); return s;
  });
  const toggle = (id) => setSelected(s => ({ ...s, [id]: !s[id] }));
  const selectedCount = Object.values(selected).filter(Boolean).length;

  function statusFor(c) {
    if (!c.termsSentAt) return { label: "Not sent", color: "#9CA3AF", bg: "#F3F4F6" };
    if (c.termsSentVersion === TERMS_VERSION) return { label: `Sent ${new Date(c.termsSentAt).toLocaleDateString("en-GB")}`, color: "#059669", bg: "#ECFDF5" };
    return { label: `Outdated — sent ${new Date(c.termsSentAt).toLocaleDateString("en-GB")}`, color: "#B45309", bg: "#FFFBEB" };
  }

  const [sendStatus, setSendStatus] = useState(null); // null | "sending" | { sentCount, failed: [{name, error}] }
  const [previewStatus, setPreviewStatus] = useState(null); // null | "loading"

  async function emailSelectedTrade() {
    const targets = withEmail.filter(c => selected[c.id]);
    if (targets.length === 0) return;
    setSendStatus("sending");

    const sentIds = [];
    const failed = [];
    for (const c of targets) {
      try {
        await sendTermsToCustomer(c);
        sentIds.push(c.id);
      } catch (e) {
        failed.push({ name: c.company || c.companyContact || "Unknown", error: e?.message || "Unknown error" });
      }
    }

    if (sentIds.length > 0) {
      const newEntries = sentIds.map(cid => ({ id: uid(), customerId: cid, contactId: "", contactName: "", type: "Email", direction: "out", note: `Terms & Conditions emailed (v${TERMS_VERSION})`, timestamp: Date.now(), createdAt: todayISO() }));
      await silentSave(current => ({
        customers: current.customers.map(c => sentIds.includes(c.id) ? { ...c, termsSentAt: Date.now(), termsSentVersion: TERMS_VERSION } : c),
        communications: [...(current.communications || []), ...newEntries],
      }));
    }
    setSendStatus({ sentCount: sentIds.length, failed });
  }

  async function handlePreview() {
    setPreviewStatus("loading");
    try {
      await previewTermsPdf();
    } catch (e) {
      alert("Couldn't build the preview: " + (e?.message || e));
    }
    setPreviewStatus(null);
  }

  function textOne(c) {
    const body = `Hi, please see our current Terms and Conditions for windscreen repair services here: https://www.windscreenrepairsbristol.co.uk/terms\n\nWindscreen Repairs (Bristol)\n07946 222246`;
    window.location.href = `sms:${c.phone}${/iphone|ipad|mac/i.test(navigator.userAgent) ? "&" : "?"}body=${encodeURIComponent(body)}`;
    silentSave(current => ({
      customers: current.customers.map(x => x.id === c.id ? { ...x, termsSentAt: Date.now(), termsSentVersion: TERMS_VERSION } : x),
      communications: [...(current.communications || []), { id: uid(), customerId: c.id, contactId: "", contactName: "", type: "Text", direction: "out", note: "Terms & Conditions link sent (text)", timestamp: Date.now(), createdAt: todayISO() }],
    }));
  }

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 12px" }}>Terms & Conditions</h2>

      <div style={{ background:"#fff", border:"1px solid #F3F4F6", borderRadius:12, padding:16, marginBottom:16 }}>
        <p style={{ margin:"0 0 12px", fontSize:13, color:"#6B7280" }}>Current version: <b>{TERMS_VERSION}</b>. Ticked below are Trade customers who haven't been sent this version yet.</p>
        <Btn variant="ghost" onClick={handlePreview} disabled={previewStatus==="loading"} style={{ width:"100%", justifyContent:"center", marginBottom:12 }}>
          {previewStatus==="loading" ? "Building…" : "👁️ Preview PDF"}
        </Btn>

        {withEmail.length > 0 && (
          <>
            <div style={{ fontSize:11, fontWeight:700, color:"#6B7280", textTransform:"uppercase", marginBottom:6 }}>Email ({withEmail.length})</div>
            {withEmail.map(c => {
              const st = statusFor(c);
              return (
                <label key={c.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 10px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:5, cursor:"pointer" }}>
                  <input type="checkbox" checked={!!selected[c.id]} onChange={() => toggle(c.id)} style={{ width:16, height:16 }} />
                  <span style={{ flex:1, fontSize:13, color:"#111827" }}>{c.company || c.companyContact || "Unnamed"}</span>
                  <span style={{ fontSize:10, fontWeight:700, color: st.color, background: st.bg, padding:"2px 7px", borderRadius:6, whiteSpace:"nowrap" }}>{st.label}</span>
                </label>
              );
            })}
            <Btn onClick={emailSelectedTrade} disabled={selectedCount===0 || sendStatus==="sending"} style={{ width:"100%", justifyContent:"center", marginTop:6 }}>
              {sendStatus==="sending" ? "Sending…" : `✉️ Email Selected (${selectedCount})`}
            </Btn>
            {sendStatus && sendStatus !== "sending" && (
              <div style={{ marginTop:8, fontSize:12, textAlign:"center" }}>
                {sendStatus.sentCount > 0 && <div style={{ color:"#059669", fontWeight:600 }}>✓ Sent to {sendStatus.sentCount} customer{sendStatus.sentCount===1?"":"s"}</div>}
                {sendStatus.failed.length > 0 && (
                  <div style={{ color:"#DC2626", marginTop:4 }}>
                    ⚠️ Failed for: {sendStatus.failed.map(f => f.name).join(", ")}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {noEmailWithPhone.length > 0 && (
          <>
            <div style={{ fontSize:11, fontWeight:700, color:"#6B7280", textTransform:"uppercase", margin:"16px 0 6px" }}>No email on file — text instead ({noEmailWithPhone.length})</div>
            {noEmailWithPhone.map(c => {
              const st = statusFor(c);
              return (
                <div key={c.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 10px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:5 }}>
                  <span style={{ flex:1, fontSize:13, color:"#111827" }}>{c.company || c.companyContact || "Unnamed"}</span>
                  <span style={{ fontSize:10, fontWeight:700, color: st.color, background: st.bg, padding:"2px 7px", borderRadius:6, whiteSpace:"nowrap" }}>{st.label}</span>
                  <button onClick={() => textOne(c)} style={{ background:"#1E3A5F", color:"#fff", border:"none", borderRadius:6, padding:"6px 10px", fontSize:12, fontWeight:700, cursor:"pointer" }}>📱 Text</button>
                </div>
              );
            })}
            <p style={{ fontSize:11, color:"#9CA3AF", margin:"8px 0 0", textAlign:"center" }}>Each opens Messages with a link to your terms page, ready to send — texted one at a time since there's no bulk-text option.</p>
          </>
        )}

        {noContact.length > 0 && (
          <p style={{ fontSize:12, color:"#DC2626", marginTop:12 }}>{noContact.length} Trade customer(s) have no email or phone on file: {noContact.map(c => c.company || c.companyContact || "Unnamed").join(", ")}</p>
        )}
      </div>
    </div>
  );
}

// ── Settings → Trade Offers ───────────────────────────────────────────────────
function SettingsOffersView({ data, setView }) {
  const tradeCustomers = (data.customers || []).filter(c => c.custType === "Trade").sort((a,b) => (a.company||"").localeCompare(b.company||"", undefined, { sensitivity:"base" }));
  const withEmail = tradeCustomers.filter(c => c.email);
  const noEmailWithPhone = tradeCustomers.filter(c => !c.email && c.phone);

  const [offerMessage, setOfferMessage] = useState(
`Hi,

Thanks for continuing to use us for your windscreen repairs — we appreciate the business.

To make things simpler going forward, we're introducing a flat rate of £30 per chip or stone-pit repair — however many you need doing on a vehicle, it's £30 each, no working out a sliding scale.

If you'd like to make use of this, just get in touch or reply to this email.

Thanks again,
Windscreen Repairs (Bristol)
07946 222246`
  );
  const [offerSelected, setOfferSelected] = useState(() => {
    const s = {}; withEmail.forEach(c => { s[c.id] = true; }); return s;
  });
  const toggleOffer = (id) => setOfferSelected(s => ({ ...s, [id]: !s[id] }));
  const offerSelectedCount = Object.values(offerSelected).filter(Boolean).length;

  function emailSelectedOffer() {
    const targets = withEmail.filter(c => offerSelected[c.id]);
    if (targets.length === 0) return;
    const subject = encodeURIComponent("New: £30 Flat Rate Chip Repairs — Windscreen Repairs Bristol");
    window.location.href = `mailto:?bcc=${targets.map(c => c.email).join(",")}&subject=${subject}&body=${encodeURIComponent(offerMessage)}`;

    const ids = targets.map(c => c.id);
    const newEntries = ids.map(cid => ({ id: uid(), customerId: cid, contactId: "", contactName: "", type: "Email", direction: "out", note: "£30 flat rate offer sent", timestamp: Date.now(), createdAt: todayISO() }));
    silentSave(current => ({
      customers: current.customers.map(c => ids.includes(c.id) ? { ...c, offerSentAt: Date.now() } : c),
      communications: [...(current.communications || []), ...newEntries],
    }));
  }

  function textOneOffer(c) {
    window.location.href = `sms:${c.phone}${/iphone|ipad|mac/i.test(navigator.userAgent) ? "&" : "?"}body=${encodeURIComponent(offerMessage)}`;
    silentSave(current => ({
      customers: current.customers.map(x => x.id === c.id ? { ...x, offerSentAt: Date.now() } : x),
      communications: [...(current.communications || []), { id: uid(), customerId: c.id, contactId: "", contactName: "", type: "Text", direction: "out", note: "£30 flat rate offer sent (text)", timestamp: Date.now(), createdAt: todayISO() }],
    }));
  }

  const [inspectionOfferMessage, setInspectionOfferMessage] = useState(
`Hi,

We're offering a free site inspection for trade accounts — we'll walk round your vehicles and check every windscreen for damage, no obligation.

You'll get back a detailed checklist showing exactly how much damage there is and where it is on each vehicle, with a tick box next to each one so you can simply mark which ones you'd like us to repair.

If you'd like to arrange a time, just get in touch or reply to this email.

Windscreen Repairs (Bristol)
07946 222246`
  );
  const [inspectionOfferSelected, setInspectionOfferSelected] = useState(() => {
    const s = {}; withEmail.forEach(c => { s[c.id] = true; }); return s;
  });
  const toggleInspectionOffer = (id) => setInspectionOfferSelected(s => ({ ...s, [id]: !s[id] }));
  const inspectionOfferSelectedCount = Object.values(inspectionOfferSelected).filter(Boolean).length;

  function emailSelectedInspectionOffer() {
    const targets = withEmail.filter(c => inspectionOfferSelected[c.id]);
    if (targets.length === 0) return;
    const subject = encodeURIComponent("Free Site Inspection — Windscreen Repairs Bristol");
    window.location.href = `mailto:?bcc=${targets.map(c => c.email).join(",")}&subject=${subject}&body=${encodeURIComponent(inspectionOfferMessage)}`;

    const ids = targets.map(c => c.id);
    const newEntries = ids.map(cid => ({ id: uid(), customerId: cid, contactId: "", contactName: "", type: "Email", direction: "out", note: "Free site inspection offer sent", timestamp: Date.now(), createdAt: todayISO() }));
    silentSave(current => ({
      customers: current.customers.map(c => ids.includes(c.id) ? { ...c, inspectionOfferSentAt: Date.now() } : c),
      communications: [...(current.communications || []), ...newEntries],
    }));
  }

  function textOneInspectionOffer(c) {
    window.location.href = `sms:${c.phone}${/iphone|ipad|mac/i.test(navigator.userAgent) ? "&" : "?"}body=${encodeURIComponent(inspectionOfferMessage)}`;
    silentSave(current => ({
      customers: current.customers.map(x => x.id === c.id ? { ...x, inspectionOfferSentAt: Date.now() } : x),
      communications: [...(current.communications || []), { id: uid(), customerId: c.id, contactId: "", contactName: "", type: "Text", direction: "out", note: "Free site inspection offer sent (text)", timestamp: Date.now(), createdAt: todayISO() }],
    }));
  }

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 12px" }}>Trade Offers</h2>

      <div style={{ background:"#fff", border:"1px solid #F3F4F6", borderRadius:12, padding:16, marginBottom:16 }}>
        <h3 style={{ margin:"0 0 4px", fontSize:14, fontWeight:700, color:"#374151" }}>£30 Flat Rate Offer</h3>
        <p style={{ margin:"0 0 12px", fontSize:13, color:"#6B7280" }}>A one-off promotional message to Trade customers about the new flat rate. This doesn't change any prices in the app — set those under Pricing once customers take you up on it.</p>
        <Field label="Message">
          <textarea value={offerMessage} onChange={e => setOfferMessage(e.target.value)} rows={8}
            style={{ width:"100%", padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontFamily:"inherit", fontSize:13, resize:"vertical", boxSizing:"border-box" }} />
        </Field>

        {withEmail.length > 0 && (
          <>
            <div style={{ fontSize:11, fontWeight:700, color:"#6B7280", textTransform:"uppercase", marginBottom:6 }}>Email ({withEmail.length})</div>
            {withEmail.map(c => (
              <label key={c.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 10px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:5, cursor:"pointer" }}>
                <input type="checkbox" checked={!!offerSelected[c.id]} onChange={() => toggleOffer(c.id)} style={{ width:16, height:16 }} />
                <span style={{ flex:1, fontSize:13, color:"#111827" }}>{c.company || c.companyContact || "Unnamed"}</span>
                {c.offerSentAt && <span style={{ fontSize:10, fontWeight:700, color:"#059669", background:"#ECFDF5", padding:"2px 7px", borderRadius:6, whiteSpace:"nowrap" }}>Sent {new Date(c.offerSentAt).toLocaleDateString("en-GB")}</span>}
              </label>
            ))}
            <Btn onClick={emailSelectedOffer} disabled={offerSelectedCount===0} style={{ width:"100%", justifyContent:"center", marginTop:6 }}>✉️ Email Selected ({offerSelectedCount})</Btn>
          </>
        )}

        {noEmailWithPhone.length > 0 && (
          <>
            <div style={{ fontSize:11, fontWeight:700, color:"#6B7280", textTransform:"uppercase", margin:"16px 0 6px" }}>No email on file — text instead ({noEmailWithPhone.length})</div>
            {noEmailWithPhone.map(c => (
              <div key={c.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 10px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:5 }}>
                <span style={{ flex:1, fontSize:13, color:"#111827" }}>{c.company || c.companyContact || "Unnamed"}</span>
                {c.offerSentAt && <span style={{ fontSize:10, fontWeight:700, color:"#059669", background:"#ECFDF5", padding:"2px 7px", borderRadius:6, whiteSpace:"nowrap" }}>Sent {new Date(c.offerSentAt).toLocaleDateString("en-GB")}</span>}
                <button onClick={() => textOneOffer(c)} style={{ background:"#1E3A5F", color:"#fff", border:"none", borderRadius:6, padding:"6px 10px", fontSize:12, fontWeight:700, cursor:"pointer" }}>📱 Text</button>
              </div>
            ))}
          </>
        )}
      </div>

      <div style={{ background:"#fff", border:"1px solid #F3F4F6", borderRadius:12, padding:16, marginBottom:16 }}>
        <h3 style={{ margin:"0 0 4px", fontSize:14, fontWeight:700, color:"#374151" }}>Free Site Inspection Offer</h3>
        <p style={{ margin:"0 0 12px", fontSize:13, color:"#6B7280" }}>A one-off promotional message offering a free site inspection — a low-commitment way to get in front of Trade customers before talking price.</p>
        <Field label="Message">
          <textarea value={inspectionOfferMessage} onChange={e => setInspectionOfferMessage(e.target.value)} rows={8}
            style={{ width:"100%", padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontFamily:"inherit", fontSize:13, resize:"vertical", boxSizing:"border-box" }} />
        </Field>

        {withEmail.length > 0 && (
          <>
            <div style={{ fontSize:11, fontWeight:700, color:"#6B7280", textTransform:"uppercase", marginBottom:6 }}>Email ({withEmail.length})</div>
            {withEmail.map(c => (
              <label key={c.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 10px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:5, cursor:"pointer" }}>
                <input type="checkbox" checked={!!inspectionOfferSelected[c.id]} onChange={() => toggleInspectionOffer(c.id)} style={{ width:16, height:16 }} />
                <span style={{ flex:1, fontSize:13, color:"#111827" }}>{c.company || c.companyContact || "Unnamed"}</span>
                {c.inspectionOfferSentAt && <span style={{ fontSize:10, fontWeight:700, color:"#059669", background:"#ECFDF5", padding:"2px 7px", borderRadius:6, whiteSpace:"nowrap" }}>Sent {new Date(c.inspectionOfferSentAt).toLocaleDateString("en-GB")}</span>}
              </label>
            ))}
            <Btn onClick={emailSelectedInspectionOffer} disabled={inspectionOfferSelectedCount===0} style={{ width:"100%", justifyContent:"center", marginTop:6 }}>✉️ Email Selected ({inspectionOfferSelectedCount})</Btn>
          </>
        )}

        {noEmailWithPhone.length > 0 && (
          <>
            <div style={{ fontSize:11, fontWeight:700, color:"#6B7280", textTransform:"uppercase", margin:"16px 0 6px" }}>No email on file — text instead ({noEmailWithPhone.length})</div>
            {noEmailWithPhone.map(c => (
              <div key={c.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 10px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:5 }}>
                <span style={{ flex:1, fontSize:13, color:"#111827" }}>{c.company || c.companyContact || "Unnamed"}</span>
                {c.inspectionOfferSentAt && <span style={{ fontSize:10, fontWeight:700, color:"#059669", background:"#ECFDF5", padding:"2px 7px", borderRadius:6, whiteSpace:"nowrap" }}>Sent {new Date(c.inspectionOfferSentAt).toLocaleDateString("en-GB")}</span>}
                <button onClick={() => textOneInspectionOffer(c)} style={{ background:"#1E3A5F", color:"#fff", border:"none", borderRadius:6, padding:"6px 10px", fontSize:12, fontWeight:700, cursor:"pointer" }}>📱 Text</button>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

// ── Settings → Outstanding & Overdue ─────────────────────────────────────────
function SettingsBalancesView({ data, setView }) {
  const tradeCustomers = (data.customers || []).filter(c => c.custType === "Trade").sort((a,b) => (a.company||"").localeCompare(b.company||"", undefined, { sensitivity:"base" }));
  const oneMonthAgo = (() => { const d = new Date(); d.setMonth(d.getMonth()-1); return d.toISOString().split("T")[0]; })();
  // Statement emails open a Review Email box first, so a comment can be added before sending
  const [composeFor, setComposeFor] = useState(null);
  const [sendingStatement, setSendingStatement] = useState(false);
  function openStatement(customer) {
    if (!getRecipientEmail(customer, "receivesStatements")) { alert("This customer has no email address set to receive statements. Add one on their customer page first."); return; }
    setComposeFor(customer);
  }

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 12px" }}>Outstanding & Overdue</h2>
      {composeFor && (
        <ComposeEmailModal
          key={composeFor.id}
          to={getRecipientEmail(composeFor, "receivesStatements")}
          subject={`Statement of Account — ${composeFor.company || composeFor.companyContact || "Windscreen Repairs Bristol"}`}
          defaultBody={`Please find our statement attached, showing a total outstanding balance of £${buildStatementRows(data, composeFor).totalOwed.toFixed(2)}.\n\nWindscreen Repairs (Bristol)\n07946 222246`}
          sending={sendingStatement}
          onSend={async (message) => {
            setSendingStatement(true);
            try { await emailStatementToCustomer(data, composeFor, message); setComposeFor(null); alert("Statement sent."); }
            catch (e) { alert("Couldn't send the statement: " + (e?.message || e)); }
            finally { setSendingStatement(false); }
          }}
          onClose={() => setComposeFor(null)}
        />
      )}

      <div style={{ background:"#fff", border:"1px solid #FCA5A5", borderRadius:12, padding:16, marginBottom:16 }}>
        <h3 style={{ margin:"0 0 4px", fontSize:14, fontWeight:700, color:"#DC2626" }}>⚠️ Overdue (30+ Days)</h3>
        <p style={{ margin:"0 0 12px", fontSize:13, color:"#6B7280" }}>Trade customers with at least one invoice more than 30 days old and still unpaid — worth chasing. Tap Statement to view/print/email a full breakdown for that customer.</p>
        {(() => {
          const overdue = tradeCustomers
            .map(c => ({ customer: c, unpaid: getUnpaidInvoices(data, c.id) }))
            .map(x => ({ ...x, overdueInvoices: x.unpaid.filter(inv => (inv.job?.date || inv.createdAt || "") < oneMonthAgo) }))
            .filter(x => x.overdueInvoices.length > 0)
            .map(x => ({ ...x, total: x.unpaid.reduce((s,inv) => s + (parseFloat(inv.total)||0), 0) }))
            .sort((a,b) => b.total - a.total);
          if (overdue.length === 0) return <p style={{ fontSize:13, color:"#9CA3AF" }}>Nothing overdue 🎉</p>;
          return overdue.map(({ customer, unpaid, overdueInvoices, total }) => (
            <div key={customer.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"9px 10px", border:"1px solid #FEE2E2", background:"#FEF2F2", borderRadius:8, marginBottom:5 }}>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:13, fontWeight:600, color:"#111827" }}>{customer.company || customer.companyContact || "Unnamed"}</div>
                <div style={{ fontSize:11, color:"#DC2626", fontWeight:600 }}>{overdueInvoices.length} overdue · {unpaid.length} unpaid total</div>
              </div>
              <span style={{ fontSize:14, fontWeight:800, color:"#92400E" }}>£{total.toFixed(2)}</span>
              <button onClick={() => openStatement(customer)} style={{ background:"#DC2626", color:"#fff", border:"none", borderRadius:6, padding:"6px 10px", fontSize:12, fontWeight:700, cursor:"pointer" }}>✉️ Statement</button>
            </div>
          ));
        })()}
      </div>

      <div style={{ background:"#fff", border:"1px solid #F3F4F6", borderRadius:12, padding:16, marginBottom:16 }}>
        <h3 style={{ margin:"0 0 4px", fontSize:14, fontWeight:700, color:"#374151" }}>Outstanding Balances</h3>
        <p style={{ margin:"0 0 12px", fontSize:13, color:"#6B7280" }}>Trade customers with unpaid invoices — tap Statement to view/print/email a full breakdown for that customer.</p>
        {(() => {
          const withBalances = tradeCustomers
            .map(c => ({ customer: c, unpaid: getUnpaidInvoices(data, c.id) }))
            .filter(x => x.unpaid.length > 0)
            .map(x => ({ ...x, total: x.unpaid.reduce((s,inv) => s + (parseFloat(inv.total)||0), 0) }))
            .sort((a,b) => b.total - a.total);
          if (withBalances.length === 0) return <p style={{ fontSize:13, color:"#9CA3AF" }}>Nothing outstanding 🎉</p>;
          return withBalances.map(({ customer, unpaid, total }) => (
            <div key={customer.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"9px 10px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:5 }}>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:13, fontWeight:600, color:"#111827" }}>{customer.company || customer.companyContact || "Unnamed"}</div>
                <div style={{ fontSize:11, color:"#9CA3AF" }}>{unpaid.length} unpaid invoice{unpaid.length===1?"":"s"}</div>
              </div>
              <span style={{ fontSize:14, fontWeight:800, color:"#92400E" }}>£{total.toFixed(2)}</span>
              <button onClick={() => openStatement(customer)} style={{ background:"#1E3A5F", color:"#fff", border:"none", borderRadius:6, padding:"6px 10px", fontSize:12, fontWeight:700, cursor:"pointer" }}>✉️ Statement</button>
            </div>
          ));
        })()}
      </div>
    </div>
  );
}

// ── Settings → Pricing ────────────────────────────────────────────────────────
function SettingsPricingView({ data, setView }) {
  const [pricing, setPricing] = useState(getDefaultPricing(data));
  const [privatePricing, setPrivatePricing] = useState(getPrivatePricing(data));
  const tradeCustomers = (data.customers || []).filter(c => c.custType === "Trade").sort((a,b) => (a.company||"").localeCompare(b.company||"", undefined, { sensitivity:"base" }));

  async function save() {
    const existing = data.settings || [];
    const rec = { id: "app", defaultPricing: pricing, privatePricing, updatedAt: Date.now() };
    const settings = existing.some(s => s.id === "app") ? existing.map(s => s.id === "app" ? rec : s) : [...existing, rec];
    try {
      await saveAndReload({ ...data, settings });
    } catch (e) {
      alert("Save failed: " + (e?.message || e));
    }
  }

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 12px" }}>Pricing</h2>

      <div style={{ background:"#fff", border:"1px solid #F3F4F6", borderRadius:12, padding:16, marginBottom:16 }}>
        <h3 style={{ margin:"0 0 4px", fontSize:14, fontWeight:700, color:"#374151" }}>Private Customer Prices</h3>
        <p style={{ margin:"0 0 12px", fontSize:13, color:"#6B7280" }}>Used for every Private customer — picked up automatically when creating an invoice or sending repair terms. "3rd+" applies to every repair of that type from the 3rd one onwards on the same vehicle.</p>
        <PricingGrid value={privatePricing} onChange={setPrivatePricing} />
        <Btn onClick={save} style={{ width:"100%", justifyContent:"center", marginTop:10 }}>💾 Save</Btn>
      </div>

      <div style={{ background:"#fff", border:"1px solid #F3F4F6", borderRadius:12, padding:16, marginBottom:16 }}>
        <h3 style={{ margin:"0 0 4px", fontSize:14, fontWeight:700, color:"#374151" }}>Trade Default Prices</h3>
        <p style={{ margin:"0 0 12px", fontSize:13, color:"#6B7280" }}>Used for any Trade customer without their own prices set below.</p>
        <PricingGrid value={pricing} onChange={setPricing} />
        <Btn onClick={save} style={{ width:"100%", justifyContent:"center", marginTop:10 }}>💾 Save</Btn>
      </div>

      <div style={{ background:"#fff", border:"1px solid #F3F4F6", borderRadius:12, padding:16 }}>
        <h3 style={{ margin:"0 0 4px", fontSize:14, fontWeight:700, color:"#374151" }}>Trade Customer Prices</h3>
        <p style={{ margin:"0 0 12px", fontSize:13, color:"#6B7280" }}>Set custom prices per Trade customer from their customer page (Edit → Repair Prices). Anyone showing "Default" is using the Trade Default prices above.</p>
        {tradeCustomers.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No Trade customers yet</p>}
        {tradeCustomers.map(c => {
          const hasCustom = c.pricing && Object.values(c.pricing).some(t => t && Object.values(t).some(v => v));
          return (
            <div key={c.id} onClick={() => setView({ screen:"customerDetail", id:c.id })}
              style={{ display:"flex", justifyContent:"space-between", alignItems:"center", padding:"9px 4px", borderBottom:"1px solid #F9FAFB", cursor:"pointer" }}>
              <span style={{ fontSize:14, color:"#111827" }}>{c.company || c.companyContact || "Unnamed"}</span>
              <span style={{ fontSize:13, fontWeight:700, color: hasCustom ? "#1E3A5F" : "#9CA3AF" }}>{hasCustom ? "Custom prices" : "Default"}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Returns the time-off entry covering a given date (and, if the entry has specific
// hours set, overlapping the given time too), or null if that slot is free. A block
// with no hours set covers the whole day regardless of what time is passed in.
function getTimeOffFor(date, timeOff, time) {
  if (!date) return null;
  return (timeOff || []).find(t => {
    if (!t.startDate || !t.endDate || date < t.startDate || date > t.endDate) return false;
    if (!t.startTime || !t.endTime) return true; // whole-day block
    if (!time) return true; // no job time given yet — flag it as a precaution
    return time >= t.startTime && time < t.endTime;
  }) || null;
}

const EMAIL_EVENT_LABELS = {
  "email.bounced": { label: "Bounced", color: "#DC2626", bg: "#FEF2F2", icon: "⚠️" },
  "email.complained": { label: "Marked as spam", color: "#B45309", bg: "#FFFBEB", icon: "🚩" },
  "email.delivery_delayed": { label: "Delayed", color: "#6B7280", bg: "#F3F4F6", icon: "⏳" },
};
const DOC_TYPE_LABELS = { invoice: "Invoice", terms: "Terms & Conditions", statement: "Statement" };

// ── Settings → Email Delivery Issues ───────────────────────────────────────────
// Populated only by the Resend webhook (server-side) when a send genuinely fails to
// reach someone — a real answer to "did that email actually arrive?" instead of hoping.
function EmailIssuesView({ data, setView }) {
  const events = [...(data.emailEvents || [])].sort((a,b) => (b.createdAt||"").localeCompare(a.createdAt||""));

  async function dismiss(id) {
    try { await deleteRecord("email_events", id); } catch (e) { alert("Couldn't dismiss: " + (e?.message || e)); return; }
    const emailEvents = (data.emailEvents || []).filter(e => e.id !== id);
    await saveAndReload({ ...data, emailEvents });
  }

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 4px" }}>Email Delivery Issues</h2>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 16px" }}>Shows up here automatically whenever an invoice, statement, or terms email genuinely fails to reach someone — a bounce, a spam complaint, or a delay. Nothing to do unless something appears.</p>

      {events.length === 0 && (
        <div style={{ textAlign:"center", padding:"40px 20px", color:"#9CA3AF" }}>
          <div style={{ fontSize:32, marginBottom:8 }}>✅</div>
          <p style={{ fontSize:14 }}>No delivery issues — everything's been arriving fine.</p>
        </div>
      )}

      {events.map(ev => {
        const style = EMAIL_EVENT_LABELS[ev.eventType] || { label: ev.eventType, color: "#6B7280", bg: "#F3F4F6", icon: "•" };
        const customer = ev.customerId ? data.customers.find(c => c.id === ev.customerId) : null;
        return (
          <Card key={ev.id} style={{ background: style.bg, borderColor: style.color + "33" }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:8 }}>
              <div>
                <div style={{ fontWeight:700, fontSize:14, color: style.color }}>{style.icon} {style.label}</div>
                <div style={{ fontSize:13, color:"#111827", marginTop:4 }}>
                  {DOC_TYPE_LABELS[ev.docType] || ev.docType || "Email"}
                  {customer ? ` to ${customer.company || customer.companyContact || "Unknown"}` : ""}
                </div>
                <div style={{ fontSize:12, color:"#6B7280", marginTop:2 }}>{ev.recipient}</div>
                {ev.bounceMessage && <div style={{ fontSize:12, color:"#6B7280", marginTop:6, fontStyle:"italic" }}>"{ev.bounceMessage}"</div>}
                <div style={{ fontSize:11, color:"#9CA3AF", marginTop:6 }}>{ev.createdAt ? new Date(ev.createdAt).toLocaleString("en-GB") : ""}</div>
              </div>
              <button onClick={() => dismiss(ev.id)} style={{ background:"#fff", color:"#374151", border:"1px solid #E5E7EB", borderRadius:6, padding:"6px 10px", fontSize:12, fontWeight:600, cursor:"pointer", whiteSpace:"nowrap" }}>Dismiss</button>
            </div>
            {customer && (
              <Btn size="sm" variant="ghost" onClick={() => setView({ screen:"customerDetail", id:customer.id })} style={{ marginTop:10 }}>View Customer</Btn>
            )}
          </Card>
        );
      })}
    </div>
  );
}

// Reads a reply from the Sage server functions. If the reply isn't proper data (e.g. the
// Sage files aren't installed on the server yet, so the app's own page came back
// instead), stop with a clear error — never treat it as "nothing to do".
async function readSageReply(res) {
  const type = res.headers.get("content-type") || "";
  if (!type.includes("application/json")) {
    throw new Error("The app couldn't reach its Sage connection on the server — the Sage files may not be installed yet (check the api folder). Nothing was changed.");
  }
  return res.json().catch(() => { throw new Error("Unexpected reply from the server. Nothing was changed."); });
}
// ── Settings → Link Customers to Sage ───────────────────────────────────────
// Matches app customers to customers that ALREADY exist in Sage, so invoices can be
// sent to the right Sage account later. Linking never creates or changes anything in Sage.
function sageNormName(s) {
  return (s || "").toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\b(ltd|limited|plc|llp|the|and|co|company|uk)\b/g, " ")
    .replace(/\s+/g, " ").trim();
}
function sageNameScore(a, b) {
  const x = sageNormName(a), y = sageNormName(b);
  if (!x || !y) return 0;
  if (x === y || x.replace(/ /g, "") === y.replace(/ /g, "")) return 100;
  if (x.includes(y) || y.includes(x)) return 80;
  const tx = new Set(x.split(" ")), ty = new Set(y.split(" "));
  const common = [...tx].filter(t => ty.has(t)).length;
  return Math.round((common / Math.max(tx.size, ty.size)) * 70);
}
async function sageApi(path, body) {
  const session = await getSession();
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token || ""}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await readSageReply(res);
  if (!res.ok) throw new Error(json.error || `Server error (${res.status})`);
  return json;
}

function SageLinkView({ data, setView }) {
  const [contacts, setContacts] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [links, setLinks] = useState(() => { const m = {}; data.customers.forEach(c => { if (c.sageId) m[c.id] = c.sageId; }); return m; });
  const [picking, setPicking] = useState(null);   // customerId whose "choose different" list is open
  const [choice, setChoice] = useState({});       // customerId -> sageId picked manually
  const [busy, setBusy] = useState("");
  const [hidePrivate, setHidePrivate] = useState(true);
  const [showLinked, setShowLinked] = useState(false);

  useEffect(() => {
    sageApi("/api/sage?action=contacts").then(j => setContacts(j.contacts || [])).catch(e => setLoadError(e.message));
  }, []);

  const sageById = {};
  (contacts || []).forEach(s => { sageById[s.id] = s; });
  const taken = new Set(Object.values(links));
  const nameOf = c => c.company || c.companyContact || "Unnamed";
  const customers = [...data.customers]
    .filter(c => !hidePrivate || c.custType !== "Private")
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: "base" }));
  const unlinked = customers.filter(c => !links[c.id]);
  const linked = customers.filter(c => links[c.id]);
  const freeContacts = (contacts || []).filter(s => !taken.has(s.id)).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

  function bestMatch(c) {
    let best = null, bestScore = 0;
    freeContacts.forEach(s => { const sc = sageNameScore(nameOf(c), s.name); if (sc > bestScore) { best = s; bestScore = sc; } });
    return bestScore >= 50 ? { contact: best, score: bestScore } : null;
  }
  const suggestions = {};
  if (contacts) unlinked.forEach(c => { suggestions[c.id] = bestMatch(c); });

  async function doLink(customer, sageId) {
    await sageApi("/api/sage?action=link-customer", { customerId: customer.id, sageId });
    setLinks(l => ({ ...l, [customer.id]: sageId }));
    silentSave(current => ({ customers: current.customers.map(x => x.id === customer.id ? { ...x, sageId } : x) }));
  }
  async function link(customer, sageId) {
    if (!sageId) return;
    setBusy(customer.id);
    try { await doLink(customer, sageId); setPicking(null); }
    catch (e) { alert("Couldn't link: " + (e?.message || e)); }
    setBusy("");
  }
  async function unlink(customer) {
    if (!window.confirm(`Unlink "${nameOf(customer)}" from Sage? Nothing is deleted in Sage.`)) return;
    setBusy(customer.id);
    try {
      await sageApi("/api/sage?action=link-customer", { customerId: customer.id, sageId: null });
      setLinks(l => { const n = { ...l }; delete n[customer.id]; return n; });
      silentSave(current => ({ customers: current.customers.map(x => x.id === customer.id ? { ...x, sageId: "" } : x) }));
    } catch (e) { alert("Couldn't unlink: " + (e?.message || e)); }
    setBusy("");
  }

  // Exact name matches, each Sage contact used once only
  const exact = [];
  const usedInBulk = new Set();
  unlinked.forEach(c => {
    const s = suggestions[c.id];
    if (s && s.score === 100 && !usedInBulk.has(s.contact.id)) { exact.push({ customer: c, contact: s.contact }); usedInBulk.add(s.contact.id); }
  });
  async function linkAllExact() {
    if (!window.confirm(`Link ${exact.length} customer(s) whose names match Sage exactly?\n\n${exact.map(e => `• ${nameOf(e.customer)} → ${e.contact.name}`).join("\n")}`)) return;
    setBusy("bulk");
    const failed = [];
    for (const e of exact) {
      try { await doLink(e.customer, e.contact.id); }
      catch (err) { failed.push(`${nameOf(e.customer)}: ${err?.message || err}`); }
    }
    setBusy("");
    alert(failed.length ? `Done, but ${failed.length} didn't link:\n\n${failed.join("\n")}` : `✅ Linked ${exact.length} customer(s).`);
  }

  const contactLabel = s => s ? `${s.name}${s.reference ? ` (${s.reference})` : ""}` : "";

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 4px" }}>Link Customers to Sage</h2>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 14px" }}>Match each customer to the same customer in Sage. This only saves the link in the app — nothing is created or changed in Sage. If a customer isn't in Sage at all, use <b>Push to Sage</b> on their page instead.</p>

      {loadError && <p style={{ fontSize:13, color:"#DC2626", background:"#FEF2F2", border:"1px solid #FECACA", borderRadius:8, padding:"10px 12px" }}>⚠️ {loadError}</p>}
      {!contacts && !loadError && <Card><p style={{ margin:0, color:"#9CA3AF", fontSize:14, textAlign:"center" }}>Loading your Sage customers…</p></Card>}

      {contacts && (
        <>
          <div style={{ display:"flex", gap:10, marginBottom:12, flexWrap:"wrap" }}>
            <div style={{ flex:1, minWidth:90, background:"#ECFDF5", borderRadius:10, padding:12, border:"1px solid #BBF7D0" }}>
              <div style={{ fontSize:20, fontWeight:800, color:"#059669" }}>{linked.length}</div>
              <div style={{ fontSize:11, color:"#059669", fontWeight:600 }}>LINKED</div>
            </div>
            <div style={{ flex:1, minWidth:90, background:"#FFFBEB", borderRadius:10, padding:12, border:"1px solid #FDE68A" }}>
              <div style={{ fontSize:20, fontWeight:800, color:"#B45309" }}>{unlinked.length}</div>
              <div style={{ fontSize:11, color:"#B45309", fontWeight:600 }}>NOT LINKED</div>
            </div>
            <div style={{ flex:1, minWidth:90, background:"#F9FAFB", borderRadius:10, padding:12, border:"1px solid #E5E7EB" }}>
              <div style={{ fontSize:20, fontWeight:800, color:"#374151" }}>{contacts.length}</div>
              <div style={{ fontSize:11, color:"#6B7280", fontWeight:600 }}>IN SAGE</div>
            </div>
          </div>

          <button onClick={() => setHidePrivate(v => !v)}
            style={{ marginBottom:12, padding:"8px 14px", borderRadius:99, fontSize:13, fontWeight:600, cursor:"pointer", border:"none", background: hidePrivate ? "#1E3A5F" : "#F3F4F6", color: hidePrivate ? "#fff" : "#6B7280", fontFamily:"inherit" }}>
            {hidePrivate ? "✓ Trade only" : "Showing all customers"}
          </button>

          {exact.length > 0 && (
            <Btn onClick={linkAllExact} disabled={busy==="bulk"} style={{ width:"100%", justifyContent:"center", marginBottom:14 }}>
              {busy==="bulk" ? "Linking…" : `⚡ Link all ${exact.length} exact name match${exact.length===1?"":"es"}`}
            </Btn>
          )}

          {unlinked.length === 0 && <Card><p style={{ margin:0, color:"#059669", fontSize:14, textAlign:"center", fontWeight:600 }}>✅ Every customer shown is linked</p></Card>}

          {unlinked.map(c => {
            const sug = suggestions[c.id];
            const picked = choice[c.id] ? sageById[choice[c.id]] : null;
            const target = picked || sug?.contact || null;
            return (
              <Card key={c.id}>
                <div style={{ fontWeight:700, fontSize:15, color:"#111827" }}>{nameOf(c)}</div>
                <div style={{ fontSize:12, color:"#9CA3AF" }}>{[c.custType, c.town, c.postcode].filter(Boolean).join(" · ")}</div>
                {target ? (
                  <div style={{ marginTop:8, fontSize:13, color:"#374151" }}>
                    {picked ? "Chosen: " : (sug.score === 100 ? "✅ Exact match: " : "🤔 Possible match: ")}
                    <b>{contactLabel(target)}</b>
                  </div>
                ) : (
                  <div style={{ marginTop:8, fontSize:13, color:"#9CA3AF" }}>No obvious match in Sage</div>
                )}
                {picking === c.id && (
                  <select value={choice[c.id] || ""} onChange={e => setChoice(ch => ({ ...ch, [c.id]: e.target.value }))}
                    style={{ ...inputStyle, marginTop:8, appearance:"none" }}>
                    <option value="">— Choose the Sage customer —</option>
                    {freeContacts.map(s => <option key={s.id} value={s.id}>{contactLabel(s)}</option>)}
                  </select>
                )}
                <div style={{ display:"flex", gap:8, marginTop:10, flexWrap:"wrap" }}>
                  {target && <Btn size="sm" onClick={() => link(c, target.id)} disabled={busy===c.id || busy==="bulk"}>{busy===c.id ? "Linking…" : "🔗 Link"}</Btn>}
                  {picking !== c.id && <Btn size="sm" variant="ghost" onClick={() => setPicking(c.id)}>Choose different…</Btn>}
                  <Btn size="sm" variant="ghost" onClick={() => setView({ screen:"customerDetail", id:c.id })}>Open</Btn>
                </div>
              </Card>
            );
          })}

          {linked.length > 0 && (
            <div style={{ marginTop:18 }}>
              <button onClick={() => setShowLinked(v => !v)} style={{ background:"none", border:"none", color:"#1E3A5F", fontSize:14, fontWeight:700, cursor:"pointer", padding:0, fontFamily:"inherit" }}>
                {showLinked ? "▲" : "▼"} Already linked ({linked.length})
              </button>
              {showLinked && linked.map(c => (
                <Card key={c.id}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", gap:8 }}>
                    <div>
                      <div style={{ fontWeight:700, fontSize:14, color:"#111827" }}>{nameOf(c)}</div>
                      <div style={{ fontSize:12, color:"#059669" }}>🔗 {sageById[links[c.id]] ? contactLabel(sageById[links[c.id]]) : "Linked"}</div>
                    </div>
                    <button onClick={() => unlink(c)} disabled={busy===c.id} style={{ background:"#FEE2E2", color:"#DC2626", border:"none", borderRadius:6, padding:"6px 12px", fontSize:13, fontWeight:600, cursor:"pointer" }}>Unlink</button>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── Settings → Match Invoices to Sage ───────────────────────────────────────
// Links app invoices to invoices that were already made by hand in Sage, so payments
// can be recorded against the right Sage invoice later. Nothing is created in Sage.
// Several app invoices (e.g. one per job) can be linked together to ONE Sage invoice.
function SageInvoiceMatchView({ data, setView }) {
  const [results, setResults] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [done, setDone] = useState({});   // row key -> true once linked
  const [busy, setBusy] = useState("");
  const [open, setOpen] = useState({ group:true, check:true, suggested:true });

  useEffect(() => {
    sageApi("/api/sage?action=match-invoices").then(j => setResults(j.results || [])).catch(e => setLoadError(e.message));
  }, []);

  const keyOf = r => r.members.map(m => m.invoiceId).join("+");

  async function doLink(r) {
    const ids = r.members.map(m => m.invoiceId);
    const j = await sageApi("/api/sage?action=link-invoice", { invoiceIds: ids, sageInvoiceId: r.sage.id });
    setDone(d => ({ ...d, [keyOf(r)]: true }));
    const idSet = new Set(ids);
    silentSave(current => ({ invoices: current.invoices.map(i => idSet.has(i.id) ? { ...i, sageInvoiceId: j.sageInvoiceId, sageInvoiceNo: j.sageInvoiceNo } : i) }));
  }
  async function linkOne(r) {
    if (r.members.length > 1 && !window.confirm(`Link these ${r.members.length} app invoices together to Sage invoice ${r.sage.number}?`)) return;
    setBusy(keyOf(r));
    try { await doLink(r); } catch (e) { alert("Couldn't link: " + (e?.message || e)); }
    setBusy("");
  }

  const live = (results || []).filter(r => !done[keyOf(r)]);
  const group = s => live.filter(r => r.status === s);
  const safe = [...group("matched"), ...group("group")];

  async function linkAllSafe() {
    const count = safe.reduce((t, r) => t + r.members.length, 0);
    if (!window.confirm(`Link ${count} app invoice(s) to ${safe.length} Sage invoice(s) where the number AND the amounts match?`)) return;
    setBusy("bulk");
    const failed = [];
    for (const r of safe) {
      try { await doLink(r); } catch (e) { failed.push(`${r.sage.number}: ${e?.message || e}`); }
    }
    setBusy("");
    alert(failed.length ? `Done, but ${failed.length} didn't link:\n\n${failed.join("\n")}` : `✅ Linked ${count} invoice(s).`);
  }

  const gbp = n => `£${(n || 0).toFixed(2)}`;
  const Row = ({ r, children }) => {
    const k = keyOf(r);
    const many = r.members.length > 1;
    return (
      <Card>
        <div style={{ fontWeight:700, fontSize:14, color:"#111827" }}>{r.customerName}</div>
        {many ? (
          <div style={{ fontSize:12, color:"#6B7280" }}>
            App: {r.members.length} invoices, one per job · together {gbp(r.appTotal)}
            {r.members.map(m => <div key={m.invoiceId} style={{ paddingLeft:10 }}>• {fmtDate(m.date)} · {gbp(m.appTotal)}</div>)}
          </div>
        ) : (
          <div style={{ fontSize:12, color:"#6B7280" }}>App: {fmtDate(r.date)} · {gbp(r.appTotal)}{r.members[0].appNo ? ` · No. ${r.members[0].appNo}` : ""}</div>
        )}
        {r.sage && (
          <div style={{ fontSize:12, color:"#1E3A5F", marginTop:2 }}>
            Sage: {r.sage.number} · {fmtDate(r.sage.date)} · {gbp(r.sage.total)}{r.sage.contactName ? ` · ${r.sage.contactName}` : ""}
            {r.sage.alreadyLinked > 0 && <div>({gbp(r.sage.alreadyLinked)} of it already linked — {gbp(r.sage.remaining)} left)</div>}
          </div>
        )}
        {children}
        <div style={{ display:"flex", gap:8, marginTop:10, flexWrap:"wrap" }}>
          {r.sage && r.status !== "full" && (
            <Btn size="sm" onClick={() => linkOne(r)} disabled={busy===k || busy==="bulk"}>
              {busy===k ? "Linking…" : many ? `🔗 Link all ${r.members.length}` : "🔗 Link"}
            </Btn>
          )}
          <Btn size="sm" variant="ghost" onClick={() => setView({ screen:"jobDetail", id:r.members[0].jobId, from:{ screen:"sageInvoiceMatch" } })}>Open job</Btn>
        </div>
      </Card>
    );
  };
  const Section = ({ id, title, colour, items, note, render }) => items.length === 0 ? null : (
    <div style={{ marginTop:16 }}>
      <button onClick={() => setOpen(o => ({ ...o, [id]: !o[id] }))} style={{ background:"none", border:"none", padding:0, cursor:"pointer", fontFamily:"inherit", fontSize:14, fontWeight:700, color:colour }}>
        {open[id] ? "▲" : "▼"} {title} ({items.length})
      </button>
      {note && <p style={{ fontSize:12, color:"#6B7280", margin:"4px 0 8px" }}>{note}</p>}
      {open[id] && items.map(render)}
    </div>
  );

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 4px" }}>Match Invoices to Sage</h2>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 14px" }}>Links invoices you already made by hand in Sage to the same invoice in the app. Nothing is created or changed in Sage.</p>

      {loadError && <p style={{ fontSize:13, color:"#DC2626", background:"#FEF2F2", border:"1px solid #FECACA", borderRadius:8, padding:"10px 12px" }}>⚠️ {loadError}</p>}
      {!results && !loadError && <Card><p style={{ margin:0, color:"#9CA3AF", fontSize:14, textAlign:"center" }}>Comparing with Sage… (can take a few seconds)</p></Card>}

      {results && (
        <>
          {live.length === 0 && <Card><p style={{ margin:0, color:"#059669", fontSize:14, textAlign:"center", fontWeight:600 }}>✅ Every invoice is linked to Sage</p></Card>}

          {safe.length > 0 && (
            <Btn onClick={linkAllSafe} disabled={busy==="bulk"} style={{ width:"100%", justifyContent:"center" }}>
              {busy==="bulk" ? "Linking…" : `⚡ Link all ${safe.length} where number & amounts match`}
            </Btn>
          )}

          <Section id="matched" title="✅ Number and amount match" colour="#059669" items={group("matched")}
            note="Safe to link — the button above does these all at once."
            render={r => <Row key={keyOf(r)} r={r} />} />

          <Section id="group" title="✅ Several app invoices make up one Sage invoice" colour="#059669" items={group("group")}
            note="Same Sage number on each, and together they add up to the Sage total. They'll all be linked to it together."
            render={r => <Row key={keyOf(r)} r={r} />} />

          <Section id="check" title="⚠️ Number found, but something differs" colour="#B45309" items={group("check")}
            note="Check these in Sage before linking."
            render={r => <Row key={keyOf(r)} r={r}>
              <div style={{ fontSize:12, color:"#B45309", marginTop:6 }}>
                {r.sameTotal === false ? `Amounts don't add up (app ${gbp(r.appTotal)}, Sage has ${gbp(r.sage.remaining)} left to link). ` : ""}
                {r.sameCustomer === false ? "It's on a different customer in Sage." : ""}
              </div>
            </Row>} />

          <Section id="suggested" title="🤔 No number in the app — possible match" colour="#1D4ED8" items={group("suggested")}
            note="Same customer and same amount in Sage. Link it if the date looks right."
            render={r => <Row key={keyOf(r)} r={r}>
              {r.otherCandidates > 0 && <div style={{ fontSize:12, color:"#6B7280", marginTop:6 }}>{r.otherCandidates} other Sage invoice(s) also match — picked the closest date.</div>}
            </Row>} />

          <Section id="full" title="🔁 Sage invoice already fully linked" colour="#DC2626" items={group("full")}
            note="The Sage number typed on these belongs to a Sage invoice that's already fully covered by other app invoices — probably a typo or a duplicate. Open the job and check."
            render={r => <Row key={keyOf(r)} r={r} />} />

          <Section id="numberNotFound" title="❓ Number typed in, but not found in Sage" colour="#DC2626" items={group("numberNotFound")}
            note="Probably a typo — open the job, check the number under Edit invoice, then come back."
            render={r => <Row key={keyOf(r)} r={r} />} />

          <Section id="notInSage" title="➕ Not in Sage" colour="#374151" items={group("notInSage")}
            note="No matching invoice in Sage. Open the job and use Push Invoice to Sage."
            render={r => <Row key={keyOf(r)} r={r} />} />

          <Section id="customerNotLinked" title="🔒 Customer not linked to Sage" colour="#9CA3AF" items={group("customerNotLinked")}
            note="Link the customer first (Settings → Link Customers to Sage), then come back."
            render={r => <Row key={keyOf(r)} r={r} />} />
        </>
      )}
    </div>
  );
}

// ── Settings → Payments to Sage ─────────────────────────────────────────────
// Every invoice that's marked Paid in the app and linked to Sage, but whose payment
// hasn't been sent to Sage yet. Each push checks Sage first, so anything already
// recorded as paid in Sage is just ticked off — never paid twice.
function SagePaymentsView({ data, setView }) {
  const [done, setDone] = useState({});   // invoiceId -> "pushed" | "already"
  const [busy, setBusy] = useState("");
  const [errors, setErrors] = useState({});

  const custOf = inv => { const j = data.jobs.find(x => x.id === inv.jobId); return j ? data.customers.find(c => c.id === j.customerId) : null; };
  const pending = data.invoices
    .filter(i => i.paid && i.sageInvoiceId && !i.sagePaymentId)
    .sort((a, b) => (b.paidDate || "").localeCompare(a.paidDate || ""));
  const live = pending.filter(i => !done[i.id]);

  async function pushOneInvoice(inv) {
    const j = await sageApi("/api/sage?action=push-payment", { invoiceId: inv.id });
    const marker = j.alreadyPaid ? "PAID_IN_SAGE" : j.sagePaymentId;
    setDone(d => ({ ...d, [inv.id]: j.alreadyPaid ? "already" : "pushed" }));
    silentSave(current => ({ invoices: current.invoices.map(i => i.id === inv.id ? { ...i, sagePaymentId: marker } : i) }));
    alert(j.alreadyPaid
      ? `☑️ ${inv.sageInvoiceNo} was already paid in Sage — nothing added.`
      : `✅ Payment of £${(parseFloat(inv.total) || 0).toFixed(2)} recorded in Sage against ${inv.sageInvoiceNo} (bank 1200).`);
  }
  async function pushOne(inv) {
    setBusy(inv.id);
    try {
      await pushOneInvoice(inv);
      setErrors(e => { const n = { ...e }; delete n[inv.id]; return n; });
    }
    catch (e) { setErrors(er => ({ ...er, [inv.id]: e?.message || String(e) })); }
    setBusy("");
  }
  async function pushAll() {
    if (!window.confirm(`Send ${live.length} payment(s) to Sage?\n\nEach one is checked first — any invoice Sage already shows as paid is just ticked off, not paid again.`)) return;
    setBusy("bulk");
    let ok = 0, already = 0;
    const errs = {};
    for (const inv of live) {
      try {
        const j = await sageApi("/api/sage?action=push-payment", { invoiceId: inv.id });
        const marker = j.alreadyPaid ? "PAID_IN_SAGE" : j.sagePaymentId;
        j.alreadyPaid ? already++ : ok++;
        setDone(d => ({ ...d, [inv.id]: j.alreadyPaid ? "already" : "pushed" }));
        silentSave(current => ({ invoices: current.invoices.map(i => i.id === inv.id ? { ...i, sagePaymentId: marker } : i) }));
      } catch (e) { errs[inv.id] = e?.message || String(e); }
    }
    setErrors(errs);
    setBusy("");
    const failed = Object.keys(errs).length;
    alert(`✅ ${ok} payment(s) recorded in Sage.\n☑️ ${already} were already paid in Sage (nothing added).` + (failed ? `\n⚠️ ${failed} need a look — see the red notes.` : ""));
  }

  const gbp = n => `£${(parseFloat(n) || 0).toFixed(2)}`;
  const doneCount = Object.keys(done).length;

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 4px" }}>Payments to Sage</h2>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 14px" }}>Paid invoices whose payment isn't in Sage yet. Payments go into bank account 1200 and are put against that exact invoice. Anything Sage already shows as paid is just ticked off — never paid twice.</p>

      {doneCount > 0 && (
        <div style={{ fontSize:13, margin:"0 0 10px" }}>
          {Object.entries(done).map(([invId, how]) => {
            const inv = data.invoices.find(i => i.id === invId);
            return <div key={invId} style={{ color: how === "already" ? "#6B7280" : "#059669", fontWeight:600 }}>
              {how === "already" ? "☑️" : "✅"} {inv?.sageInvoiceNo || "Invoice"} — {how === "already" ? "already paid in Sage, nothing added" : "payment recorded in Sage"}
            </div>;
          })}
        </div>
      )}
      {live.length === 0 && <Card><p style={{ margin:0, color:"#059669", fontSize:14, textAlign:"center", fontWeight:600 }}>✅ All paid invoices are up to date in Sage</p></Card>}

      {live.length > 0 && (
        <Btn onClick={pushAll} disabled={busy==="bulk"} style={{ width:"100%", justifyContent:"center", marginBottom:12 }}>
          {busy==="bulk" ? "Sending to Sage…" : `💷 Send all ${live.length} to Sage`}
        </Btn>
      )}

      {live.map(inv => {
        const c = custOf(inv);
        return (
          <Card key={inv.id}>
            <div style={{ display:"flex", justifyContent:"space-between", gap:8, alignItems:"center" }}>
              <div>
                <div style={{ fontWeight:700, fontSize:14, color:"#111827" }}>{c ? (c.company || c.companyContact) : "Unknown customer"}</div>
                <div style={{ fontSize:12, color:"#6B7280" }}>{inv.sageInvoiceNo} · {gbp(inv.total)} · paid {inv.paidDate ? fmtDate(inv.paidDate) : "—"}{inv.paymentMethod ? ` · ${inv.paymentMethod}` : ""}</div>
              </div>
              <Btn size="sm" onClick={() => pushOne(inv)} disabled={busy===inv.id || busy==="bulk"}>{busy===inv.id ? "…" : "Send"}</Btn>
            </div>
            {errors[inv.id] && <div style={{ fontSize:12, color:"#DC2626", marginTop:6 }}>⚠️ {errors[inv.id]}</div>}
          </Card>
        );
      })}
    </div>
  );
}

// ── Settings → Check dates against Sage ─────────────────────────────────────
// Sage is the accounts, so its dates are the right ones. Compares every linked invoice's
// invoice date and paid date with Sage, and fixes the app to match in one tap.
// Nothing is ever changed in Sage.
function SageDatesView({ data, setView }) {
  const [sage, setSage] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [open, setOpen] = useState({});

  useEffect(() => {
    sageApi("/api/sage?action=check-dates").then(j => setSage(j.invoices || {})).catch(e => setErr(e.message));
  }, []);

  const custOf = inv => { const j = data.jobs.find(x => x.id === inv.jobId); return j ? data.customers.find(c => c.id === j.customerId) : null; };
  const name = inv => { const c = custOf(inv); return c ? (c.company || c.companyContact) : "Unknown"; };
  const d10 = v => String(v || "").slice(0, 10);

  const invDate = [], paidDate = [], paidInSage = [], jobDate = [];
  // Which jobs each Sage invoice covers (across every app invoice linked to it)
  const jobsPerSage = {};
  data.invoices.forEach(inv => { if (inv.sageInvoiceId) jobIdsForInvoice(inv).forEach(id => (jobsPerSage[inv.sageInvoiceId] ||= new Set()).add(id)); });
  if (sage) data.invoices.forEach(inv => {
    const s0 = inv.sageInvoiceId && sage[inv.sageInvoiceId];
    // Job date: only for a Sage invoice that covers ONE job — with several jobs on one
    // invoice, each job keeps the day it was actually done.
    if (s0 && s0.date && jobsPerSage[inv.sageInvoiceId]?.size === 1) {
      const job = data.jobs.find(j => j.id === jobIdsForInvoice(inv)[0]);
      if (job && d10(job.date) !== s0.date) jobDate.push({ inv, s: s0, job, app: d10(job.date), to: s0.date });
    }
  });
  if (sage) data.invoices.forEach(inv => {
    const s = inv.sageInvoiceId && sage[inv.sageInvoiceId];
    if (!s) return;
    if (s.date && d10(inv.createdAt) !== s.date) invDate.push({ inv, s, app: d10(inv.createdAt), to: s.date });
    if (inv.paid && s.paidDate && d10(inv.paidDate) !== s.paidDate) paidDate.push({ inv, s, app: d10(inv.paidDate), to: s.paidDate });
    if (!inv.paid && s.total > 0 && s.outstanding <= 0.01) paidInSage.push({ inv, s, app: "unpaid", to: s.paidDate || "" });
  });

  async function fix(kind, list) {
    const labels = { invDate: "invoice dates", paidDate: "paid dates", paidInSage: "invoices as paid", jobDate: "job dates" };
    if (!window.confirm(`Update ${list.length} ${labels[kind]} in the app to match Sage?\n\nNothing is changed in Sage.`)) return;
    setBusy(kind);
    const byId = Object.fromEntries(list.map(x => [x.inv.id, x]));
    await silentSave(current => {
      const coveredJobIds = new Set();
      const invoices = current.invoices.map(i => {
        const x = byId[i.id];
        if (!x) return i;
        if (kind === "jobDate") return i;
        if (kind === "invDate") return { ...i, createdAt: x.to };
        if (kind === "paidDate") return { ...i, paidDate: x.to };
        jobIdsForInvoice(i).forEach(id => coveredJobIds.add(id));
        return { ...i, paid: true, paidDate: x.to || todayISO(), sagePaymentId: i.sagePaymentId || "PAID_IN_SAGE" };
      });
      const jobDates = kind === "jobDate" ? Object.fromEntries(list.map(x => [x.job.id, x.to])) : {};
      const jobs = kind === "paidInSage" ? current.jobs.map(j => coveredJobIds.has(j.id) ? { ...j, status: "Paid" } : j)
        : kind === "jobDate" ? current.jobs.map(j => jobDates[j.id] ? { ...j, date: jobDates[j.id], updatedAt: Date.now() } : j)
        : current.jobs;
      return { invoices, jobs };
    });
    window.location.reload();
  }

  const Group = ({ k, title, note, list, colour, btn }) => (
    <Card>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", gap:8 }}>
        <div>
          <div style={{ fontWeight:800, fontSize:15, color: list.length ? colour : "#059669" }}>{list.length ? `${list.length} ${title}` : `✅ ${title} — all match Sage`}</div>
          <div style={{ fontSize:12, color:"#6B7280", marginTop:2 }}>{note}</div>
        </div>
      </div>
      {list.length > 0 && (
        <>
          <Btn onClick={() => fix(k, list)} disabled={!!busy} style={{ width:"100%", justifyContent:"center", marginTop:10 }}>{busy === k ? "Updating…" : btn}</Btn>
          <button onClick={() => setOpen(o => ({ ...o, [k]: !o[k] }))} style={{ background:"none", border:"none", padding:"8px 0 0", cursor:"pointer", fontFamily:"inherit", fontSize:13, fontWeight:700, color:"#1E3A5F" }}>{open[k] ? "▲ Hide list" : "▼ Show list"}</button>
          {open[k] && list.map(({ inv, s, app, to }) => (
            <div key={inv.id} style={{ display:"flex", justifyContent:"space-between", gap:8, padding:"7px 0", borderBottom:"1px solid #F3F4F6", fontSize:13 }}>
              <div style={{ minWidth:0 }}><b>{s.number}</b> · {name(inv)}</div>
              <div style={{ whiteSpace:"nowrap", color:"#374151" }}>{app === "unpaid" ? "Unpaid" : (app ? fmtDate(app) : "—")} → <b>{to ? fmtDate(to) : "Paid"}</b></div>
            </div>
          ))}
        </>
      )}
    </Card>
  );

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 4px" }}>Check Dates Against Sage</h2>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 14px" }}>Sage is your accounts, so its dates are treated as correct. This only updates the app — nothing in Sage is changed.</p>
      {err && <p style={{ fontSize:13, color:"#DC2626", background:"#FEF2F2", border:"1px solid #FECACA", borderRadius:8, padding:"10px 12px" }}>⚠️ {err}</p>}
      {!sage && !err && <Card><p style={{ margin:0, color:"#9CA3AF", fontSize:14, textAlign:"center" }}>Reading dates from Sage… (can take a few seconds)</p></Card>}
      {sage && (
        <>
          <Group k="invDate" title="invoice dates differ" colour="#B45309" list={invDate}
            note="The date on the invoice (used on invoices you email and print)." btn={`Set ${invDate.length} invoice date${invDate.length === 1 ? "" : "s"} to Sage's`} />
          <Group k="jobDate" title="job dates differ from the Sage invoice" colour="#B45309" list={jobDate}
            note="The date shown in your job and invoice lists. Only for Sage invoices with one job — jobs grouped on one invoice keep their own dates." btn={`Set ${jobDate.length} job date${jobDate.length === 1 ? "" : "s"} to Sage's`} />
          <Group k="paidDate" title="paid dates differ" colour="#B45309" list={paidDate}
            note="The date the money came in (used on the Paid list and statements)." btn={`Set ${paidDate.length} paid date${paidDate.length === 1 ? "" : "s"} to Sage's`} />
          <Group k="paidInSage" title="paid in Sage but unpaid in the app" colour="#DC2626" list={paidInSage}
            note="Sage shows these fully paid. Marks them Paid in the app with Sage's payment date." btn={`Mark ${paidInSage.length} as paid`} />
        </>
      )}
    </div>
  );
}

// ── Settings → Time Off ───────────────────────────────────────────────────────
function SettingsTimeOffView({ data, setView }) {
  const entries = [...(data.timeOff || [])].sort((a,b) => (a.startDate||"").localeCompare(b.startDate||""));
  const [startDate, setStartDate] = useState(todayISO());
  const [endDate, setEndDate] = useState(todayISO());
  const [reason, setReason] = useState("");
  const [specificHours, setSpecificHours] = useState(false);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [editingId, setEditingId] = useState(null);

  async function add() {
    if (!startDate || !endDate) return;
    if (endDate < startDate) { alert("End date can't be before the start date."); return; }
    if (specificHours && endTime <= startTime) { alert("End time must be after the start time."); return; }
    const hoursFields = specificHours ? { startTime, endTime } : { startTime: "", endTime: "" };
    let timeOff;
    if (editingId) {
      timeOff = (data.timeOff || []).map(t => t.id === editingId ? { ...t, startDate, endDate, reason, ...hoursFields } : t);
    } else {
      timeOff = [...(data.timeOff || []), { id: uid(), startDate, endDate, reason, ...hoursFields, createdAt: todayISO() }];
    }
    setStartDate(todayISO()); setEndDate(todayISO()); setReason(""); setSpecificHours(false); setStartTime("09:00"); setEndTime("10:00"); setEditingId(null);
    await saveAndReload({ ...data, timeOff });
  }
  function startEdit(t) {
    setEditingId(t.id); setStartDate(t.startDate); setEndDate(t.endDate); setReason(t.reason || "");
    setSpecificHours(!!(t.startTime && t.endTime));
    setStartTime(t.startTime || "09:00"); setEndTime(t.endTime || "10:00");
  }
  function cancelEdit() {
    setEditingId(null); setStartDate(todayISO()); setEndDate(todayISO()); setReason(""); setSpecificHours(false); setStartTime("09:00"); setEndTime("10:00");
  }
  async function remove(id) {
    if (!window.confirm("Remove this time off period?")) return;
    try { await deleteRecord("time_off", id); } catch (e) { alert("Delete failed: " + (e?.message || JSON.stringify(e))); return; }
    addTombstone(id);
    const timeOff = (data.timeOff || []).filter(t => t.id !== id);
    await saveAndReload({ ...data, timeOff });
  }

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"settings" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 4px" }}>Time Off</h2>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 16px" }}>Mark days — or just a few hours — you're not available: holiday, appointments, anything. If you try to book a job into one of these, you'll get a clear warning first.</p>

      <Card>
        <div style={{ fontSize:13, fontWeight:700, color:"#1E3A5F", marginBottom:10 }}>{editingId ? "Edit Time Off" : "Add Time Off"}</div>
        <Field label="From"><Input type="date" value={startDate} onChange={setStartDate} /></Field>
        <Field label="To"><Input type="date" value={endDate} onChange={setEndDate} /></Field>
        <label style={{ display:"flex", alignItems:"center", gap:8, cursor:"pointer", fontSize:14, color:"#374151", margin:"0 0 14px" }}>
          <input type="checkbox" checked={specificHours} onChange={e => setSpecificHours(e.target.checked)} style={{ width:16, height:16 }} />
          Just specific hours (e.g. a dentist appointment), not the whole day{startDate !== endDate ? "s" : ""}
        </label>
        {specificHours && (
          <div style={{ display:"flex", gap:10 }}>
            <div style={{ flex:1 }}><Field label="From time"><Input type="time" value={startTime} onChange={setStartTime} /></Field></div>
            <div style={{ flex:1 }}><Field label="To time"><Input type="time" value={endTime} onChange={setEndTime} /></Field></div>
          </div>
        )}
        <Field label="Reason (optional)"><Input value={reason} onChange={setReason} placeholder="e.g. Holiday, Dentist, Babysitting" /></Field>
        <div style={{ display:"flex", gap:8 }}>
          <Btn onClick={add} style={{ flex:1, justifyContent:"center" }}>{editingId ? "Save Changes" : "Add"}</Btn>
          {editingId && <Btn variant="ghost" onClick={cancelEdit} style={{ justifyContent:"center" }}>Cancel</Btn>}
        </div>
      </Card>

      <div style={{ marginTop:16 }}>
        {entries.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF" }}>No time off booked in yet</p>}
        {entries.map(t => (
          <Card key={t.id} style={t.id===editingId ? { background:"#EFF6FF", borderColor:"#BFDBFE" } : undefined}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", gap:8 }}>
              <div>
                <div style={{ fontWeight:700, fontSize:15, color:"#1E3A5F" }}>{fmtDate(t.startDate)}{t.startDate !== t.endDate ? ` – ${fmtDate(t.endDate)}` : ""}{t.startTime && t.endTime ? ` · ${t.startTime}–${t.endTime}` : ""}</div>
                {t.reason && <div style={{ fontSize:12, color:"#6B7280" }}>{t.reason}</div>}
              </div>
              <div style={{ display:"flex", gap:6 }}>
                <button onClick={() => addTimeOffToCalendar(t)} style={{ background:"#ECFDF5", color:"#059669", border:"none", borderRadius:6, padding:"6px 12px", fontSize:13, fontWeight:600, cursor:"pointer" }}>📅 Calendar</button>
                <button onClick={() => startEdit(t)} style={{ background:"#EFF6FF", color:"#1E3A5F", border:"none", borderRadius:6, padding:"6px 12px", fontSize:13, fontWeight:600, cursor:"pointer" }}>Edit</button>
                <button onClick={() => remove(t.id)} style={{ background:"#FEE2E2", color:"#DC2626", border:"none", borderRadius:6, padding:"6px 12px", fontSize:13, fontWeight:600, cursor:"pointer" }}>Delete</button>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}

const LEAD_OUTCOMES = ["Interested", "Follow Up", "Not Interested", "Converted"];
const LEAD_OUTCOME_COLORS = {
  "Interested": { color:"#1D4ED8", bg:"#EFF6FF" },
  "Follow Up": { color:"#B45309", bg:"#FFFBEB" },
  "Not Interested": { color:"#6B7280", bg:"#F3F4F6" },
  "Converted": { color:"#059669", bg:"#ECFDF5" },
};

// ── New Business Leads — log prospecting visits, track outcomes, convert to a real
// Trade customer once they agree to use the service ─────────────────────────────
function LeadsView({ data, setView }) {
  const leads = [...(data.leads || [])].sort((a,b) => (b.visitDate||"").localeCompare(a.visitDate||""));
  const [showForm, setShowForm] = useState(false);
  const [editingLead, setEditingLead] = useState(null);
  const [filter, setFilter] = useState("all");

  const total = leads.length;
  const converted = leads.filter(l => l.outcome === "Converted").length;
  const rate = total > 0 ? Math.round((converted / total) * 100) : 0;

  const filtered = filter === "all" ? leads : leads.filter(l => l.outcome === filter);

  async function saveLead(lead) {
    const existing = data.leads || [];
    const leads = existing.some(l => l.id === lead.id) ? existing.map(l => l.id === lead.id ? lead : l) : [...existing, lead];
    setShowForm(false); setEditingLead(null);
    await saveAndReload({ ...data, leads });
  }
  async function deleteLead(id) {
    if (!window.confirm("Delete this lead? This cannot be undone.")) return;
    try { await deleteRecord("leads", id); } catch (e) { alert("Delete failed: " + (e?.message || JSON.stringify(e))); return; }
    addTombstone(id);
    const leads = (data.leads || []).filter(l => l.id !== id);
    await saveAndReload({ ...data, leads });
  }
  async function convertToCustomer(lead) {
    if (!window.confirm(`Add "${lead.businessName || lead.contactName}" as a Trade customer?`)) return;
    const custId = uid();
    const customers = [...data.customers, {
      id: custId,
      company: lead.businessName || "",
      companyContact: lead.contactName || "",
      phone: lead.phone || "",
      email: lead.email || "",
      address1: lead.address || "",
      custType: "Trade",
      contacts: [],
    }];
    const leads = (data.leads || []).map(l => l.id === lead.id ? { ...l, outcome: "Converted", convertedCustomerId: custId } : l);
    try {
      await saveAndReload({ ...data, customers, leads }, { screen:"customerDetail", id:custId });
    } catch (e) {
      alert("Save failed: " + (e?.message || e));
    }
  }

  return (
    <div>
      <div style={{ marginBottom:16, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"dashboard" })}><Icon name="back" size={14} /> Back</Btn>
        <Btn size="sm" onClick={() => { setEditingLead(null); setShowForm(true); }}>+ Log Visit</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 4px" }}>New Business Leads</h2>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 16px" }}>Log the car sales & transport companies you visit, and turn them into a Trade customer the moment they agree.</p>

      {total > 0 && (
        <div style={{ display:"flex", gap:10, marginBottom:16, flexWrap:"wrap" }}>
          <div style={{ flex:1, minWidth:90, background:"#F9FAFB", borderRadius:12, padding:14, border:"1px solid #F3F4F6" }}>
            <div style={{ fontSize:22, fontWeight:800, color:"#1E3A5F" }}>{total}</div>
            <div style={{ fontSize:11, color:"#6B7280", fontWeight:600 }}>VISITED</div>
          </div>
          <div style={{ flex:1, minWidth:90, background:"#ECFDF5", borderRadius:12, padding:14, border:"1px solid #BBF7D0" }}>
            <div style={{ fontSize:22, fontWeight:800, color:"#059669" }}>{converted}</div>
            <div style={{ fontSize:11, color:"#059669", fontWeight:600 }}>CONVERTED</div>
          </div>
          <div style={{ flex:1, minWidth:90, background:"#EFF6FF", borderRadius:12, padding:14, border:"1px solid #BFDBFE" }}>
            <div style={{ fontSize:22, fontWeight:800, color:"#1D4ED8" }}>{rate}%</div>
            <div style={{ fontSize:11, color:"#1D4ED8", fontWeight:600 }}>SUCCESS RATE</div>
          </div>
        </div>
      )}

      {total > 0 && (
        <div style={{ display:"flex", gap:8, marginBottom:14, flexWrap:"wrap" }}>
          <button onClick={() => setFilter("all")} style={{ background: filter==="all"?"#1E3A5F":"#F3F4F6", color: filter==="all"?"#fff":"#374151", border:"none", borderRadius:8, padding:"6px 12px", fontSize:12, fontWeight:600, cursor:"pointer" }}>All ({total})</button>
          {LEAD_OUTCOMES.map(o => {
            const n = leads.filter(l => l.outcome === o).length;
            if (n === 0) return null;
            return <button key={o} onClick={() => setFilter(o)} style={{ background: filter===o?"#1E3A5F":"#F3F4F6", color: filter===o?"#fff":"#374151", border:"none", borderRadius:8, padding:"6px 12px", fontSize:12, fontWeight:600, cursor:"pointer" }}>{o} ({n})</button>;
          })}
        </div>
      )}

      {filtered.length === 0 && <p style={{ fontSize:13, color:"#9CA3AF", textAlign:"center", marginTop:30 }}>{total === 0 ? "No visits logged yet — tap + Log Visit to get started" : "Nothing matches this filter"}</p>}

      {filtered.map(lead => {
        const colors = LEAD_OUTCOME_COLORS[lead.outcome] || LEAD_OUTCOME_COLORS["Interested"];
        return (
          <Card key={lead.id}>
            <div onClick={() => { setEditingLead(lead); setShowForm(true); }} style={{ cursor:"pointer" }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:8 }}>
                <div>
                  <div style={{ fontWeight:700, fontSize:15, color:"#111827" }}>{lead.businessName || "Unnamed"}</div>
                  {lead.contactName && <div style={{ fontSize:13, color:"#6B7280" }}>{lead.contactName}</div>}
                  <div style={{ fontSize:12, color:"#9CA3AF", marginTop:2 }}>{fmtDate(lead.visitDate)}{lead.address ? ` · ${lead.address}` : ""}</div>
                </div>
                <span style={{ fontSize:11, fontWeight:700, color:colors.color, background:colors.bg, padding:"3px 9px", borderRadius:6, whiteSpace:"nowrap" }}>{lead.outcome}</span>
              </div>
              {lead.notes && <div style={{ fontSize:13, color:"#374151", marginTop:8 }}>{lead.notes}</div>}
            </div>
            <div style={{ display:"flex", gap:8, marginTop:10, flexWrap:"wrap" }}>
              {lead.outcome !== "Converted" && (
                <Btn size="sm" onClick={() => convertToCustomer(lead)}>✅ Convert to Trade Customer</Btn>
              )}
              {lead.convertedCustomerId && (
                <Btn size="sm" variant="ghost" onClick={() => setView({ screen:"customerDetail", id:lead.convertedCustomerId })}>View Customer</Btn>
              )}
              <Btn size="sm" variant="danger" onClick={() => deleteLead(lead.id)}><Icon name="trash" size={12} /> Delete</Btn>
            </div>
          </Card>
        );
      })}

      {showForm && <LeadFormModal editLead={editingLead} onSave={saveLead} onClose={() => { setShowForm(false); setEditingLead(null); }} />}
    </div>
  );
}

function LeadFormModal({ editLead, onSave, onClose }) {
  const [businessName, setBusinessName] = useState(editLead?.businessName || "");
  const [contactName, setContactName] = useState(editLead?.contactName || "");
  const [phone, setPhone] = useState(editLead?.phone || "");
  const [email, setEmail] = useState(editLead?.email || "");
  const [address, setAddress] = useState(editLead?.address || "");
  const [visitDate, setVisitDate] = useState(editLead?.visitDate || todayISO());
  const [outcome, setOutcome] = useState(editLead?.outcome || "Interested");
  const [notes, setNotes] = useState(editLead?.notes || "");

  function save() {
    if (!businessName.trim()) { alert("Add at least a business name."); return; }
    onSave({
      id: editLead?.id || uid(),
      businessName, contactName, phone, email, address, visitDate, outcome, notes,
      convertedCustomerId: editLead?.convertedCustomerId || null,
      createdAt: editLead?.createdAt || todayISO(),
    });
  }

  return (
    <Modal title={editLead ? "Edit Visit" : "Log a Visit"} onClose={onClose}>
      <Field label="Business Name" required><Input value={businessName} onChange={setBusinessName} placeholder="e.g. Bristol Van Sales" /></Field>
      <Field label="Contact Name"><Input value={contactName} onChange={setContactName} placeholder="Who you spoke to" /></Field>
      <Field label="Phone"><Input value={phone} onChange={setPhone} placeholder="Optional" /></Field>
      <Field label="Email"><Input value={email} onChange={setEmail} placeholder="Optional" /></Field>
      <Field label="Address"><Input value={address} onChange={setAddress} placeholder="Optional" /></Field>
      <Field label="Visit Date"><Input type="date" value={visitDate} onChange={setVisitDate} /></Field>
      <Field label="Outcome"><Select value={outcome} onChange={setOutcome} options={LEAD_OUTCOMES} /></Field>
      <Field label="Notes">
        <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3}
          style={{ width:"100%", padding:"10px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontFamily:"inherit", fontSize:14, resize:"vertical", boxSizing:"border-box" }}
          placeholder="How the conversation went, anything to follow up on…" />
      </Field>
      <Btn onClick={save} style={{ width:"100%", justifyContent:"center" }}>💾 Save</Btn>
    </Modal>
  );
}

function ReportsView({ data }) {
  const now = new Date();
  // Period mode: "rolling" (last 12 months), or a specific calendar/financial year
  const [period, setPeriod] = useState("rolling");
  // Custom date-range calculator — independent of the monthly chart above
  const [rangeFrom, setRangeFrom] = useState(() => { const d = new Date(now.getFullYear(), now.getMonth(), 1); return d.toISOString().split("T")[0]; });
  const [rangeTo, setRangeTo] = useState(todayISO());

  // Build the list of selectable years from the data
  const allDates = [
    ...(data.invoices || []).map(i => i.createdAt),
    ...(data.jobs || []).map(j => j.date),
  ].filter(Boolean);
  const yearsPresent = Array.from(new Set(allDates.map(d => parseInt(d.slice(0,4))))).filter(Boolean);
  const thisYear = now.getFullYear();
  if (!yearsPresent.includes(thisYear)) yearsPresent.push(thisYear);
  yearsPresent.sort((a,b) => b - a);

  // Work out the 12 months to show based on the selected period
  let months = [];
  if (period === "rolling") {
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({ key: `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`, label: d.toLocaleDateString("en-GB",{month:"short"}) });
    }
  } else if (period === "all") {
    // From the earliest record's month to now
    const earliest = allDates.length ? allDates.reduce((a,b) => a < b ? a : b) : `${now.getFullYear()}-01`;
    const [ey, em] = earliest.slice(0,7).split("-").map(Number);
    let d = new Date(ey, em-1, 1);
    const end = new Date(now.getFullYear(), now.getMonth(), 1);
    while (d <= end) {
      months.push({ key: `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`, label: d.toLocaleDateString("en-GB",{month:"short"}) + (d.getMonth()===0 ? " " + String(d.getFullYear()).slice(2) : "") });
      d = new Date(d.getFullYear(), d.getMonth()+1, 1);
    }
  } else if (period.startsWith("cal-")) {
    const y = parseInt(period.slice(4));
    for (let m = 0; m < 12; m++) {
      const d = new Date(y, m, 1);
      months.push({ key: `${y}-${String(m+1).padStart(2,"0")}`, label: d.toLocaleDateString("en-GB",{month:"short"}) });
    }
  } else if (period.startsWith("fin-")) {
    // Financial year April (start) to March (next year)
    const y = parseInt(period.slice(4));
    for (let m = 3; m < 12; m++) { // Apr..Dec of start year
      const d = new Date(y, m, 1);
      months.push({ key: `${y}-${String(m+1).padStart(2,"0")}`, label: d.toLocaleDateString("en-GB",{month:"short"}) });
    }
    for (let m = 0; m < 3; m++) { // Jan..Mar of next year
      const d = new Date(y+1, m, 1);
      months.push({ key: `${y+1}-${String(m+1).padStart(2,"0")}`, label: d.toLocaleDateString("en-GB",{month:"short"}) });
    }
  }

  const billed = {}, received = {}, jobCount = {}, repairCount = {};
  months.forEach(m => { billed[m.key]=0; received[m.key]=0; jobCount[m.key]=0; repairCount[m.key]=0; });

  (data.invoices || []).forEach(inv => {
    const amt = parseFloat(inv.total) || 0;
    // Bucket "billed" by the JOB date (when work was done), falling back to invoice date
    const job = (data.jobs || []).find(j => j.id === inv.jobId);
    const billedDate = job?.date || inv.createdAt;
    if (billedDate) { const k = billedDate.slice(0,7); if (k in billed) billed[k] += amt; }
    // "Received" stays bucketed by the date it was actually paid
    if (inv.paid && inv.paidDate) { const k = inv.paidDate.slice(0,7); if (k in received) received[k] += amt; }
  });
  // A job can cover several repairs (e.g. two chips in one visit) — jobCount counts
  // the visit, repairCount counts every individual repair within it.
  const repairsInJob = (j) => j.repairs?.length ? j.repairs.length : (j.damageType ? 1 : 0);
  (data.jobs || []).forEach(j => {
    if (j.date) {
      const k = j.date.slice(0,7);
      if (k in jobCount) jobCount[k] += 1;
      if (k in repairCount) repairCount[k] += repairsInJob(j);
    }
  });

  // Breakdown of every individual repair (within the selected period) by damage type
  const repairsByType = {};
  DAMAGE_TYPES.forEach(t => { repairsByType[t] = 0; });
  (data.jobs || []).forEach(j => {
    if (!j.date) return;
    const k = j.date.slice(0,7);
    if (!(k in jobCount)) return;
    const reps = j.repairs?.length ? j.repairs : (j.damageType ? [{ type: j.damageType }] : []);
    reps.forEach(r => { const t = r.type || "Chip"; repairsByType[t] = (repairsByType[t] || 0) + 1; });
  });
  const repairsTotal = months.reduce((s,m) => s + repairCount[m.key], 0);
  // Jobs grouped by how many repairs were done on the vehicle (1, 2, 3, 4+)
  const jobsBySize = { one:0, two:0, three:0, fourPlus:0 };
  (data.jobs || []).forEach(j => {
    if (!j.date || !(j.date.slice(0,7) in jobCount)) return;
    const n = repairsInJob(j);
    if (n === 1) jobsBySize.one++; else if (n === 2) jobsBySize.two++;
    else if (n === 3) jobsBySize.three++; else if (n >= 4) jobsBySize.fourPlus++;
  });
  const jobsThreePlus = jobsBySize.three + jobsBySize.fourPlus;

  const outstanding = (data.invoices || []).filter(i => !i.paid).reduce((s,i) => s+(parseFloat(i.total)||0), 0);
  const receivedTotal = months.reduce((s,m) => s + received[m.key], 0);
  const billedTotal   = months.reduce((s,m) => s + billed[m.key], 0);

  const maxRev = Math.max(1, ...months.map(m => Math.max(billed[m.key], received[m.key])));
  const maxJobs = Math.max(1, ...months.map(m => jobCount[m.key]));
  const maxRepairs = Math.max(1, ...months.map(m => repairCount[m.key]));

  const periodLabel = period === "rolling" ? "Last 12 months"
    : period === "all" ? "All time"
    : period.startsWith("cal-") ? `Year ${period.slice(4)}`
    : `FY ${period.slice(4)}/${(parseInt(period.slice(4))+1).toString().slice(2)}`;

  const Bar = ({ value, max, color }) => (
    <div style={{ flex:1, display:"flex", flexDirection:"column", justifyContent:"flex-end", alignItems:"center", height:120 }}>
      <div style={{ width:"70%", height:`${(value/max)*100}%`, background:color, borderRadius:"3px 3px 0 0", minHeight: value>0?2:0 }} />
    </div>
  );

  const rangeStats = (() => {
    let billedR = 0, receivedR = 0, jobsR = 0, repairsR = 0;
    (data.invoices || []).forEach(inv => {
      const amt = parseFloat(inv.total) || 0;
      const job = (data.jobs || []).find(j => j.id === inv.jobId);
      const billedDate = job?.date || inv.createdAt;
      if (billedDate && billedDate >= rangeFrom && billedDate <= rangeTo) billedR += amt;
      if (inv.paid && inv.paidDate && inv.paidDate >= rangeFrom && inv.paidDate <= rangeTo) receivedR += amt;
    });
    (data.jobs || []).forEach(j => {
      if (j.date && j.date >= rangeFrom && j.date <= rangeTo) { jobsR += 1; repairsR += repairsInJob(j); }
    });
    return { billedR, receivedR, jobsR, repairsR };
  })();

  return (
    <div>
      <h2 style={{ margin:"0 0 12px", fontSize:20, fontWeight:800, color:"#1E3A5F" }}>Reports</h2>

      {/* Custom date range calculator */}
      <div style={{ background:"#fff", border:"1px solid #F3F4F6", borderRadius:12, padding:16, marginBottom:20 }}>
        <h3 style={{ margin:"0 0 10px", fontSize:14, fontWeight:700, color:"#374151" }}>Earnings Between Two Dates</h3>
        <div style={{ display:"flex", gap:10, marginBottom:14 }}>
          <div style={{ flex:1 }}>
            <label style={{ display:"block", fontSize:11, fontWeight:700, color:"#9CA3AF", textTransform:"uppercase", marginBottom:4 }}>From</label>
            <input type="date" value={rangeFrom} onChange={e => setRangeFrom(e.target.value)} style={inputStyle} />
            <div style={{ fontSize:12, color:"#6B7280", marginTop:3 }}>{fmtDate(rangeFrom)}</div>
          </div>
          <div style={{ flex:1 }}>
            <label style={{ display:"block", fontSize:11, fontWeight:700, color:"#9CA3AF", textTransform:"uppercase", marginBottom:4 }}>To</label>
            <input type="date" value={rangeTo} onChange={e => setRangeTo(e.target.value)} style={inputStyle} />
            <div style={{ fontSize:12, color:"#6B7280", marginTop:3 }}>{fmtDate(rangeTo)}</div>
          </div>
        </div>
        <div style={{ display:"flex", gap:10 }}>
          <div style={{ flex:1, background:"#EFF6FF", borderRadius:10, padding:12, border:"1px solid #BFDBFE" }}>
            <div style={{ fontSize:18, fontWeight:800, color:"#1D4ED8" }}>£{rangeStats.billedR.toFixed(2)}</div>
            <div style={{ fontSize:11, color:"#1D4ED8", fontWeight:600 }}>Billed</div>
          </div>
          <div style={{ flex:1, background:"#ECFDF5", borderRadius:10, padding:12, border:"1px solid #A7F3D0" }}>
            <div style={{ fontSize:18, fontWeight:800, color:"#059669" }}>£{rangeStats.receivedR.toFixed(2)}</div>
            <div style={{ fontSize:11, color:"#059669", fontWeight:600 }}>Received</div>
          </div>
          <div style={{ flex:1, background:"#F9FAFB", borderRadius:10, padding:12, border:"1px solid #E5E7EB" }}>
            <div style={{ fontSize:18, fontWeight:800, color:"#374151" }}>{rangeStats.jobsR}</div>
            <div style={{ fontSize:11, color:"#6B7280", fontWeight:600 }}>Jobs</div>
          </div>
          <div style={{ flex:1, background:"#FFFBEB", borderRadius:10, padding:12, border:"1px solid #FDE68A" }}>
            <div style={{ fontSize:18, fontWeight:800, color:"#B45309" }}>{rangeStats.repairsR}</div>
            <div style={{ fontSize:11, color:"#B45309", fontWeight:600 }}>Repairs</div>
          </div>
        </div>
        <p style={{ fontSize:11, color:"#9CA3AF", margin:"10px 0 0" }}>"Billed" is by job date (when the work was done); "Received" is by the date each invoice was actually marked paid. "Repairs" counts every individual chip/crack fixed — a job with 2 repairs counts as 2.</p>
      </div>

      {/* Period selector */}
      <div style={{ marginBottom:16, display:"flex", gap:8 }}>
        <select value={period} onChange={e => setPeriod(e.target.value)}
          style={{ flex:1, padding:"12px 14px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:15, fontFamily:"inherit", background:"#fff", appearance:"none" }}>
          <option value="rolling">Last 12 months</option>
          <option value="all">All time</option>
          {yearsPresent.map(y => <option key={"cal"+y} value={`cal-${y}`}>Calendar year {y}</option>)}
          {yearsPresent.map(y => <option key={"fin"+y} value={`fin-${y}`}>Financial year {y}/{(y+1).toString().slice(2)} (Apr–Mar)</option>)}
        </select>
        {period.startsWith("fin-") && (
          <Btn variant="ghost" onClick={() => openFinancialYearReport(data, parseInt(period.slice(4)))}>📄 PDF</Btn>
        )}
      </div>

      <div style={{ display:"flex", gap:10, marginBottom:20, flexWrap:"wrap" }}>
        <div style={{ flex:1, minWidth:100, background:"#EFF6FF", borderRadius:12, padding:14, border:"1px solid #BFDBFE" }}>
          <div style={{ fontSize:22, fontWeight:800, color:"#1D4ED8" }}>£{billedTotal.toFixed(0)}</div>
          <div style={{ fontSize:11, color:"#1D4ED8", fontWeight:600 }}>Billed</div>
        </div>
        <div style={{ flex:1, minWidth:100, background:"#FEF2F2", borderRadius:12, padding:14, border:"1px solid #FECACA" }}>
          <div style={{ fontSize:22, fontWeight:800, color:"#DC2626" }}>£{outstanding.toFixed(0)}</div>
          <div style={{ fontSize:11, color:"#DC2626", fontWeight:600 }}>Outstanding now</div>
        </div>
      </div>

      <div style={{ background:"#fff", borderRadius:12, padding:16, border:"1px solid #F3F4F6", marginBottom:16 }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:4 }}>
          <h3 style={{ margin:0, fontSize:14, fontWeight:700, color:"#374151" }}>Revenue · {periodLabel}</h3>
          <span style={{ color:"#1D4ED8", fontWeight:600, fontSize:11 }}>■ Billed</span>
        </div>
        <div style={{ display:"flex", alignItems:"flex-end", gap:3, marginTop:10 }}>
          {months.map(m => (
            <div key={m.key} style={{ flex:1, display:"flex", flexDirection:"column", alignItems:"center" }}>
              <div style={{ fontSize:9, fontWeight:700, color:"#1D4ED8", marginBottom:2, whiteSpace:"nowrap" }}>
                {billed[m.key] > 0 ? (billed[m.key] >= 1000 ? `£${(billed[m.key]/1000).toFixed(1)}k` : `£${Math.round(billed[m.key])}`) : ""}
              </div>
              <Bar value={billed[m.key]} max={maxRev} color="#3B82F6" />
              <div style={{ fontSize:9, color:"#9CA3AF", marginTop:4 }}>{m.label}</div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ background:"#fff", borderRadius:12, padding:16, border:"1px solid #F3F4F6", marginBottom:16 }}>
        <h3 style={{ margin:"0 0 10px", fontSize:14, fontWeight:700, color:"#374151" }}>Monthly Breakdown · {periodLabel}</h3>
        <div style={{ display:"flex", fontSize:11, fontWeight:700, color:"#9CA3AF", textTransform:"uppercase", padding:"0 4px 6px", borderBottom:"1px solid #F3F4F6" }}>
          <div style={{ flex:1.2 }}>Month</div>
          <div style={{ flex:1, textAlign:"right" }}>Billed</div>
          <div style={{ flex:1, textAlign:"right" }}>Received</div>
          <div style={{ flex:0.7, textAlign:"right" }}>Jobs</div>
          <div style={{ flex:0.8, textAlign:"right" }}>Repairs</div>
        </div>
        {[...months].reverse().map(m => (
          <div key={m.key} style={{ display:"flex", fontSize:13, padding:"7px 4px", borderBottom:"1px solid #F9FAFB" }}>
            <div style={{ flex:1.2, fontWeight:600, color:"#111827" }}>{m.label}</div>
            <div style={{ flex:1, textAlign:"right", color:"#1D4ED8", fontWeight:600 }}>£{billed[m.key].toFixed(0)}</div>
            <div style={{ flex:1, textAlign:"right", color:"#059669" }}>£{received[m.key].toFixed(0)}</div>
            <div style={{ flex:0.7, textAlign:"right", color:"#6B7280" }}>{jobCount[m.key] || 0}</div>
            <div style={{ flex:0.8, textAlign:"right", color:"#B45309" }}>{repairCount[m.key] || 0}</div>
          </div>
        ))}
      </div>

      <div style={{ background:"#fff", borderRadius:12, padding:16, border:"1px solid #F3F4F6", marginBottom:16 }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10 }}>
          <h3 style={{ margin:0, fontSize:14, fontWeight:700, color:"#374151" }}>Jobs · {periodLabel}</h3>
          <span style={{ fontSize:13, fontWeight:800, color:"#F59E0B" }}>{months.reduce((s,m) => s + jobCount[m.key], 0)} total</span>
        </div>
        <div style={{ display:"flex", alignItems:"flex-end", gap:3 }}>
          {months.map(m => (
            <div key={m.key} style={{ flex:1, display:"flex", flexDirection:"column", alignItems:"center" }}>
              <div style={{ fontSize:10, fontWeight:700, color:"#6B7280", marginBottom:2 }}>{jobCount[m.key] || ""}</div>
              <div style={{ width:"60%", height:`${(jobCount[m.key]/maxJobs)*90}px`, background:"#F59E0B", borderRadius:"3px 3px 0 0", minHeight: jobCount[m.key]>0?2:0 }} />
              <div style={{ fontSize:9, color:"#9CA3AF", marginTop:4 }}>{m.label}</div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ background:"#fff", borderRadius:12, padding:16, border:"1px solid #F3F4F6", marginBottom:16 }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:4 }}>
          <h3 style={{ margin:0, fontSize:14, fontWeight:700, color:"#374151" }}>Repairs · {periodLabel}</h3>
          <span style={{ fontSize:13, fontWeight:800, color:"#B45309" }}>{repairsTotal} total</span>
        </div>
        <p style={{ fontSize:11, color:"#9CA3AF", margin:"0 0 8px" }}>Every individual chip/crack fixed — a job with 2 repairs counts as 2.</p>
        <div style={{ display:"flex", alignItems:"flex-end", gap:3 }}>
          {months.map(m => (
            <div key={m.key} style={{ flex:1, display:"flex", flexDirection:"column", alignItems:"center" }}>
              <div style={{ fontSize:10, fontWeight:700, color:"#6B7280", marginBottom:2 }}>{repairCount[m.key] || ""}</div>
              <div style={{ width:"60%", height:`${(repairCount[m.key]/maxRepairs)*90}px`, background:"#D97706", borderRadius:"3px 3px 0 0", minHeight: repairCount[m.key]>0?2:0 }} />
              <div style={{ fontSize:9, color:"#9CA3AF", marginTop:4 }}>{m.label}</div>
            </div>
          ))}
        </div>
        <div style={{ display:"flex", gap:8, marginTop:16, flexWrap:"wrap", borderTop:"1px solid #F3F4F6", paddingTop:14 }}>
          {DAMAGE_TYPES.map(type => (
            <div key={type} style={{ flex:"1 1 70px", background:"#FFFBEB", borderRadius:10, padding:"10px 8px", border:"1px solid #FDE68A", textAlign:"center" }}>
              <div style={{ fontSize:16, fontWeight:800, color:"#B45309" }}>{repairsByType[type] || 0}</div>
              <div style={{ fontSize:10, color:"#92400E", fontWeight:600 }}>{type}</div>
            </div>
          ))}
        </div>
        <div style={{ borderTop:"1px solid #F3F4F6", marginTop:14, paddingTop:14 }}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:8 }}>
            <span style={{ fontSize:13, fontWeight:700, color:"#374151" }}>Repairs per vehicle</span>
            <span style={{ fontSize:13, fontWeight:800, color:"#B91C1C" }}>{jobsThreePlus} job{jobsThreePlus===1?"":"s"} with 3+</span>
          </div>
          <div style={{ display:"flex", gap:8, flexWrap:"wrap" }}>
            {[["1 repair", jobsBySize.one], ["2 repairs", jobsBySize.two], ["3 repairs", jobsBySize.three], ["4+ repairs", jobsBySize.fourPlus]].map(([label, n], i) => (
              <div key={label} style={{ flex:"1 1 70px", background: i>=2 ? "#FEF2F2" : "#F9FAFB", borderRadius:10, padding:"10px 8px", border: i>=2 ? "1px solid #FECACA" : "1px solid #E5E7EB", textAlign:"center" }}>
                <div style={{ fontSize:16, fontWeight:800, color: i>=2 ? "#B91C1C" : "#374151" }}>{n}</div>
                <div style={{ fontSize:10, color:"#6B7280", fontWeight:600 }}>{label}</div>
              </div>
            ))}
          </div>
          <p style={{ fontSize:11, color:"#9CA3AF", margin:"8px 0 0" }}>Number of jobs (vehicles) by how many repairs were done on each.</p>
        </div>
      </div>
    </div>
  );
}

// ── Mileage Log ───────────────────────────────────────────────────────────────
// Financial year (Apr–Mar) that a given YYYY-MM-DD date falls into; returns the start year
function finYearOf(dateStr) {
  const [y, m] = dateStr.split("-").map(Number);
  return m >= 4 ? y : y - 1;
}

// Computes billed/received/outstanding/jobs/mileage totals (plus a month-by-month
// breakdown, April-to-March) for one financial year — shared by the on-screen Reports
// view and the printable Financial Year PDF.
function computeFYStats(data, fy) {
  const months = [];
  for (let m = 3; m < 12; m++) months.push({ key: `${fy}-${String(m+1).padStart(2,"0")}`, label: new Date(fy, m, 1).toLocaleDateString("en-GB",{month:"short"}) });
  for (let m = 0; m < 3; m++) months.push({ key: `${fy+1}-${String(m+1).padStart(2,"0")}`, label: new Date(fy+1, m, 1).toLocaleDateString("en-GB",{month:"short"}) });

  const billed = {}, received = {}, jobCount = {};
  months.forEach(m => { billed[m.key]=0; received[m.key]=0; jobCount[m.key]=0; });

  (data.invoices || []).forEach(inv => {
    const amt = parseFloat(inv.total) || 0;
    const job = (data.jobs || []).find(j => j.id === inv.jobId);
    const billedDate = job?.date || inv.createdAt;
    if (billedDate) { const k = billedDate.slice(0,7); if (k in billed) billed[k] += amt; }
    if (inv.paid && inv.paidDate) { const k = inv.paidDate.slice(0,7); if (k in received) received[k] += amt; }
  });
  (data.jobs || []).forEach(j => { if (j.date) { const k = j.date.slice(0,7); if (k in jobCount) jobCount[k] += 1; } });

  const billedTotal = months.reduce((s,m) => s + billed[m.key], 0);
  const receivedTotal = months.reduce((s,m) => s + received[m.key], 0);
  const jobsTotal = months.reduce((s,m) => s + jobCount[m.key], 0);
  const outstanding = (data.invoices || []).filter(i => !i.paid).reduce((s,i) => {
    const job = (data.jobs || []).find(j => j.id === i.jobId);
    const d = job?.date || i.createdAt;
    return (d && finYearOf(d) === fy) ? s + (parseFloat(i.total)||0) : s;
  }, 0);
  const mileageTotal = (data.mileage || []).filter(e => finYearOf(e.date) === fy).reduce((s,e) => s + (e.miles||0), 0);

  return { months, billed, received, jobCount, billedTotal, receivedTotal, jobsTotal, outstanding, mileageTotal };
}

// Pure, synchronous — a printable financial year summary, showing the selected year
// alongside the previous year for comparison. Includes a monthly breakdown for each.
function openFinancialYearReport(data, fy) {
  const thisYear = computeFYStats(data, fy);
  const lastYear = computeFYStats(data, fy - 1);
  const fmtD = new Date().toLocaleDateString("en-GB");

  const yearBlock = (stats, label) => `
    <div style="border:1px solid #E5E7EB;border-radius:10px;padding:16px;margin-bottom:16px;page-break-inside:avoid;">
      <div style="font-size:14px;font-weight:800;color:#1E3A5F;margin-bottom:10px;">${label}</div>
      <div style="display:flex;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
        <div style="flex:1;min-width:100px;background:#EFF6FF;border-radius:8px;padding:10px;"><div style="font-size:16px;font-weight:800;color:#1D4ED8;">£${stats.billedTotal.toFixed(2)}</div><div style="font-size:10px;color:#1D4ED8;font-weight:600;">BILLED</div></div>
        <div style="flex:1;min-width:100px;background:#ECFDF5;border-radius:8px;padding:10px;"><div style="font-size:16px;font-weight:800;color:#059669;">£${stats.receivedTotal.toFixed(2)}</div><div style="font-size:10px;color:#059669;font-weight:600;">RECEIVED</div></div>
        <div style="flex:1;min-width:100px;background:#FEF2F2;border-radius:8px;padding:10px;"><div style="font-size:16px;font-weight:800;color:#DC2626;">£${stats.outstanding.toFixed(2)}</div><div style="font-size:10px;color:#DC2626;font-weight:600;">OUTSTANDING</div></div>
        <div style="flex:1;min-width:100px;background:#F9FAFB;border-radius:8px;padding:10px;"><div style="font-size:16px;font-weight:800;color:#374151;">${stats.jobsTotal}</div><div style="font-size:10px;color:#6B7280;font-weight:600;">JOBS</div></div>
        <div style="flex:1;min-width:100px;background:#F9FAFB;border-radius:8px;padding:10px;"><div style="font-size:16px;font-weight:800;color:#374151;">${stats.mileageTotal.toLocaleString()}</div><div style="font-size:10px;color:#6B7280;font-weight:600;">MILES</div></div>
      </div>
      <table style="width:100%;border-collapse:collapse;">
        <thead><tr style="border-bottom:1px solid #E5E7EB;">
          <th style="text-align:left;padding:5px 4px;font-size:10px;color:#9CA3AF;text-transform:uppercase;">Month</th>
          <th style="text-align:right;padding:5px 4px;font-size:10px;color:#9CA3AF;text-transform:uppercase;">Billed</th>
          <th style="text-align:right;padding:5px 4px;font-size:10px;color:#9CA3AF;text-transform:uppercase;">Received</th>
          <th style="text-align:right;padding:5px 4px;font-size:10px;color:#9CA3AF;text-transform:uppercase;">Jobs</th>
        </tr></thead>
        <tbody>
          ${stats.months.map(m => `
          <tr style="border-bottom:1px solid #F9FAFB;">
            <td style="padding:5px 4px;font-size:12px;font-weight:600;color:#111827;">${m.label}</td>
            <td style="padding:5px 4px;font-size:12px;text-align:right;color:#1D4ED8;">£${stats.billed[m.key].toFixed(0)}</td>
            <td style="padding:5px 4px;font-size:12px;text-align:right;color:#059669;">£${stats.received[m.key].toFixed(0)}</td>
            <td style="padding:5px 4px;font-size:12px;text-align:right;color:#6B7280;">${stats.jobCount[m.key]}</td>
          </tr>`).join("")}
        </tbody>
      </table>
    </div>`;

  const html = `<!DOCTYPE html>
<html><head><script>try{window.opener=null;}catch(e){}</script><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Financial Year Report</title>
<style>
  body { margin:0; padding:0; background:#F8FAFC; font-family:Arial,sans-serif; }
  @media print { .no-print { display:none !important; } body { background:#fff; } }
</style></head><body>
<div class="no-print" style="position:sticky;top:0;z-index:100;background:#1E3A5F;padding:12px 16px;display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;">
  <div style="font-size:13px;color:#93C5FD;font-weight:600;width:100%;text-align:center;">Tap Save as PDF</div>
  ${PDF_SAVE_SCRIPT}<button onclick="wsSavePdf(this)" style="background:#F59E0B;color:#fff;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">💾 Save as PDF</button>
  <button onclick="window.close()" style="background:rgba(255,255,255,.15);color:#fff;border:1.5px solid rgba(255,255,255,.4);border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">✕ Close</button>
</div>
<div style="max-width:700px;margin:0 auto;padding:24px;background:#fff;">
  <div style="display:flex;align-items:center;gap:14px;border-bottom:3px solid #F59E0B;padding-bottom:14px;margin-bottom:18px;">
    <img src="${LOGO_DATA_URI}" style="width:56px;height:56px;object-fit:contain;" />
    <div>
      <div style="font-size:20px;font-weight:800;color:#1E3A5F;">Windscreen Repairs (Bristol)</div>
      <div style="font-size:12px;color:#6B7280;">${addrPrefix()}07946 222246</div>
    </div>
  </div>
  <div style="font-size:16px;font-weight:800;color:#1E3A5F;margin-bottom:4px;">Financial Year Report</div>
  <div style="font-size:12px;color:#9CA3AF;margin-bottom:18px;">Generated ${fmtD}. "Billed" is by job date; "Received" is by the date each invoice was marked paid.</div>
  ${yearBlock(thisYear, `FY ${fy}/${(fy+1).toString().slice(2)} (Apr ${fy} – Mar ${fy+1})`)}
  ${yearBlock(lastYear, `FY ${fy-1}/${fy.toString().slice(2)} (Apr ${fy-1} – Mar ${fy}) — previous year`)}
</div>
</body></html>`;
  const win = window.open("about:blank", "_blank");
  if (win) { win.document.open(); win.document.write(html); win.document.close(); }
  else { alert("Please allow pop-ups for this site, then try again."); }
}

// Pure, synchronous — a printable mileage log, oldest first within the report, showing
// whichever entries are currently in view (respects the year filter on screen) plus a total.
function openMileageReport(entries, yearLabel) {
  const fmtD = new Date().toLocaleDateString("en-GB");
  const sorted = [...entries].sort((a,b) => a.date.localeCompare(b.date));
  const total = sorted.reduce((s,e) => s + (e.miles||0), 0);

  const rows = sorted.map(e => `
    <tr>
      <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-size:13px;color:#111827;">${fmtDate(e.date)}</td>
      <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-size:13px;color:#6B7280;">${e.note||""}</td>
      <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-size:13px;color:#111827;text-align:right;font-weight:700;">${e.miles.toLocaleString()}</td>
    </tr>`).join("");

  const html = `<!DOCTYPE html>
<html><head><script>try{window.opener=null;}catch(e){}</script><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mileage Log</title>
<style>
  body { margin:0; padding:0; background:#F8FAFC; font-family:Arial,sans-serif; }
  @media print { .no-print { display:none !important; } body { background:#fff; } }
</style></head><body>
<div class="no-print" style="position:sticky;top:0;z-index:100;background:#1E3A5F;padding:12px 16px;display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;">
  <div style="font-size:13px;color:#93C5FD;font-weight:600;width:100%;text-align:center;">Tap Save as PDF</div>
  ${PDF_SAVE_SCRIPT}<button onclick="wsSavePdf(this)" style="background:#F59E0B;color:#fff;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">💾 Save as PDF</button>
  <button onclick="window.close()" style="background:rgba(255,255,255,.15);color:#fff;border:1.5px solid rgba(255,255,255,.4);border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">✕ Close</button>
</div>
<div style="max-width:700px;margin:0 auto;padding:24px;background:#fff;">
  <div style="display:flex;align-items:center;gap:14px;border-bottom:3px solid #F59E0B;padding-bottom:14px;margin-bottom:18px;">
    <img src="${LOGO_DATA_URI}" style="width:56px;height:56px;object-fit:contain;" />
    <div>
      <div style="font-size:20px;font-weight:800;color:#1E3A5F;">Windscreen Repairs (Bristol)</div>
      <div style="font-size:12px;color:#6B7280;">David Morgan trading as Windscreen Repairs (Bristol)</div>
    </div>
  </div>
  <div style="font-size:16px;font-weight:800;color:#1E3A5F;margin-bottom:4px;">Mileage Log — ${yearLabel}</div>
  <div style="font-size:12px;color:#9CA3AF;margin-bottom:18px;">Generated ${fmtD} · ${sorted.length} entr${sorted.length===1?"y":"ies"}</div>
  <table style="width:100%;border-collapse:collapse;border:1px solid #E5E7EB;">
    <thead><tr style="background:#F9FAFB;">
      <th style="padding:8px 10px;text-align:left;font-size:11px;color:#6B7280;text-transform:uppercase;">Date</th>
      <th style="padding:8px 10px;text-align:left;font-size:11px;color:#6B7280;text-transform:uppercase;">Note</th>
      <th style="padding:8px 10px;text-align:right;font-size:11px;color:#6B7280;text-transform:uppercase;">Miles</th>
    </tr></thead>
    <tbody>${rows || '<tr><td colspan="3" style="padding:14px;color:#9CA3AF;font-size:13px;">No entries</td></tr>'}</tbody>
  </table>
  <div style="display:flex;justify-content:space-between;align-items:center;background:#EFF6FF;border:1px solid #BFDBFE;border-radius:8px;padding:14px 16px;margin-top:16px;">
    <span style="font-size:14px;font-weight:700;color:#1D4ED8;">Total Miles</span>
    <span style="font-size:20px;font-weight:800;color:#1D4ED8;">${total.toLocaleString()}</span>
  </div>
</div>
</body></html>`;
  const win2 = window.open("about:blank", "_blank");
  if (win2) { win2.document.open(); win2.document.write(html); win2.document.close(); }
  else { alert("Please allow pop-ups for this site, then try again."); }
}

// Pure, synchronous — a sample Damage Report using fictional vehicles, so it can be sent
// to any customer as an example of what the real thing looks like, before any actual
// inspection has taken place. Clearly labelled as a sample throughout.
function openDemoDamageReport() {
  const logoUrl = LOGO_DATA_URI;
  const fmtD = new Date().toLocaleDateString("en-GB");
  const sample = [
    { car: "AB12 CDE · Ford Transit", damage: "Chip · Drivers Side · Top Right" },
    { car: "", damage: "Chip · Passenger Side · Centre" },
    { car: "CD34 EFG · Mercedes Sprinter", damage: "Chip · Drivers Side · Bottom Right" },
    { car: "EF56 GHI · Vauxhall Vivaro", damage: "Crack · Passenger Side · Top Left" },
  ];
  const rows = sample.map((d, i) => `
    <tr>
      <td style="padding:10px 12px;${d.car && i>0 ? 'border-top:2px solid #9CA3AF;' : ''}border-bottom:1px solid #E5E7EB;font-size:13px;color:#6B7280;">${i+1}</td>
      <td style="padding:10px 12px;${d.car && i>0 ? 'border-top:2px solid #9CA3AF;' : ''}border-bottom:1px solid #E5E7EB;font-size:13px;color:#111827;">${d.car ? `<b>${d.car}</b>` : ""}</td>
      <td style="padding:10px 12px;${d.car && i>0 ? 'border-top:2px solid #9CA3AF;' : ''}border-bottom:1px solid #E5E7EB;font-size:13px;color:#111827;">${d.damage}</td>
      <td style="padding:10px 12px;${d.car && i>0 ? 'border-top:2px solid #9CA3AF;' : ''}border-bottom:1px solid #E5E7EB;text-align:center;"><span style="display:inline-block;width:16px;height:16px;border:2px solid #374151;border-radius:3px;"></span></td>
    </tr>`).join("");

  const html = `<!DOCTYPE html>
<html><head><script>try{window.opener=null;}catch(e){}</script><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sample Damage Report</title>
<style>
  body { margin:0; padding:0; background:#F8FAFC; font-family:Arial,sans-serif; }
  @media print { .no-print { display:none !important; } body { background:#fff; } }
</style></head><body>
<div class="no-print" style="position:sticky;top:0;z-index:100;background:#1E3A5F;padding:12px 16px;display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;">
  <div style="font-size:13px;color:#93C5FD;font-weight:600;width:100%;text-align:center;">Tap Save as PDF, then attach to an email</div>
  ${PDF_SAVE_SCRIPT}<button onclick="wsSavePdf(this)" style="background:#F59E0B;color:#fff;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">💾 Save as PDF</button>
  <button onclick="window.close()" style="background:rgba(255,255,255,.15);color:#fff;border:1.5px solid rgba(255,255,255,.4);border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">✕ Close</button>
</div>
<div style="max-width:700px;margin:0 auto;padding:24px;background:#fff;">
  <div style="text-align:center;background:#FFFBEB;border:1px solid #FDE68A;border-radius:8px;padding:8px 12px;margin-bottom:16px;">
    <span style="font-size:12px;font-weight:800;color:#92400E;letter-spacing:.05em;">SAMPLE — FOR DEMONSTRATION ONLY</span>
  </div>
  <div style="display:flex;align-items:center;gap:14px;border-bottom:3px solid #F59E0B;padding-bottom:14px;margin-bottom:18px;">
    <img src="${logoUrl}" style="width:56px;height:56px;object-fit:contain;" />
    <div>
      <div style="font-size:20px;font-weight:800;color:#1E3A5F;">Windscreen Repairs (Bristol)</div>
      <div style="font-size:12px;color:#6B7280;">${addrPrefix()}07946 222246</div>
      <div style="font-size:12px;color:#6B7280;">info@windscreenrepairsbristol.co.uk</div>
    </div>
  </div>
  <div style="font-size:16px;font-weight:800;color:#1E3A5F;margin-bottom:4px;">Windscreen Damage Report</div>
  <div style="font-size:13px;color:#6B7280;margin-bottom:2px;">Prepared for: <b style="color:#111827;">Example Fleet Ltd (sample)</b></div>
  <div style="font-size:13px;color:#6B7280;margin-bottom:14px;">Date: ${fmtD}</div>
  <div style="font-size:13px;color:#374151;line-height:1.5;margin-bottom:16px;">This is an example of the report you'll receive after we inspect your vehicles — every chip or crack found is listed individually against the vehicle it's on, with a box to tick for each one you'd like repaired.</div>
  <table style="width:100%;border-collapse:collapse;border:1px solid #E5E7EB;">
    <thead><tr style="background:#F9FAFB;">
      <th style="padding:10px 12px;text-align:left;font-size:11px;color:#6B7280;text-transform:uppercase;border-bottom:1px solid #E5E7EB;">#</th>
      <th style="padding:10px 12px;text-align:left;font-size:11px;color:#6B7280;text-transform:uppercase;border-bottom:1px solid #E5E7EB;">Car</th>
      <th style="padding:10px 12px;text-align:left;font-size:11px;color:#6B7280;text-transform:uppercase;border-bottom:1px solid #E5E7EB;">Damage</th>
      <th style="padding:10px 12px;text-align:center;font-size:11px;color:#6B7280;text-transform:uppercase;border-bottom:1px solid #E5E7EB;">Please Repair</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div style="font-size:12px;color:#9CA3AF;margin:20px 0 24px;">3 vehicles, 4 damage items listed (sample data) · Windscreen Repairs (Bristol)</div>
  <div style="border-top:1px solid #E5E7EB;padding-top:16px;">
    <div style="font-size:12px;color:#6B7280;margin-bottom:14px;">On a real report, you'd tick above the damage you'd like repaired, then complete below to authorise the work.</div>
    <div style="display:flex;gap:24px;flex-wrap:wrap;margin-bottom:4px;">
      <div style="flex:1;min-width:180px;">
        <div style="font-size:11px;color:#9CA3AF;text-transform:uppercase;letter-spacing:.04em;margin-bottom:16px;">Authorised by (name)</div>
        <div style="border-bottom:1px solid #9CA3AF;height:6px;"></div>
      </div>
      <div style="flex:1;min-width:180px;">
        <div style="font-size:11px;color:#9CA3AF;text-transform:uppercase;letter-spacing:.04em;margin-bottom:16px;">Signature</div>
        <div style="border-bottom:1px solid #9CA3AF;height:6px;"></div>
      </div>
      <div style="min-width:120px;">
        <div style="font-size:11px;color:#9CA3AF;text-transform:uppercase;letter-spacing:.04em;margin-bottom:16px;">Date</div>
        <div style="border-bottom:1px solid #9CA3AF;height:6px;"></div>
      </div>
    </div>
  </div>
</div>
</body></html>`;
  const win3 = window.open("about:blank", "_blank");
  if (win3) { win3.document.open(); win3.document.write(html); win3.document.close(); }
  else { alert("Please allow pop-ups for this site, then try again."); }
}

function openShowcaseWindow(jobs) {
  const cards = jobs.map(j => {
    const beforeImgs = (j.photosBefore||[]).map(p => `<img src="${p.url||p.pending}" style="width:100%;aspect-ratio:4/3;object-fit:contain;background:#F3F4F6;border-radius:8px;" />`).join("");
    const afterImgs  = (j.photosAfter||[]).map(p => `<img src="${p.url||p.pending}" style="width:100%;aspect-ratio:4/3;object-fit:contain;background:#F3F4F6;border-radius:8px;" />`).join("");
    return `
    <div style="border:1px solid #E5E7EB;border-radius:12px;padding:16px;margin-bottom:18px;page-break-inside:avoid;">
      <div style="font-size:13px;font-weight:700;color:#1E3A5F;margin-bottom:10px;">${j.jobType || "Windscreen Repair"}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
        <div>
          <div style="font-size:10px;font-weight:700;color:#9CA3AF;text-transform:uppercase;margin-bottom:6px;">Before</div>
          <div style="display:grid;grid-template-columns:${beforeImgs.split('<img').length-1 > 1 ? '1fr 1fr' : '1fr'};gap:6px;">${beforeImgs || '<div style="color:#D1D5DB;font-size:12px;">No photo</div>'}</div>
        </div>
        <div>
          <div style="font-size:10px;font-weight:700;color:#9CA3AF;text-transform:uppercase;margin-bottom:6px;">After</div>
          <div style="display:grid;grid-template-columns:${afterImgs.split('<img').length-1 > 1 ? '1fr 1fr' : '1fr'};gap:6px;">${afterImgs || '<div style="color:#D1D5DB;font-size:12px;">No photo</div>'}</div>
        </div>
      </div>
    </div>`;
  }).join("");

  const html = `<!DOCTYPE html>
<html><head><script>try{window.opener=null;}catch(e){}</script><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Our Work</title>
<style>
  body { margin:0; padding:0; background:#F8FAFC; font-family:Arial,sans-serif; }
  @media print { .no-print { display:none !important; } body { background:#fff; } }
</style></head><body>
<div class="no-print" style="position:sticky;top:0;z-index:100;background:#1E3A5F;padding:12px 16px;display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;">
  <div style="font-size:13px;color:#93C5FD;font-weight:600;width:100%;text-align:center;">Tap Save as PDF, then attach to an email</div>
  ${PDF_SAVE_SCRIPT}<button onclick="wsSavePdf(this)" style="background:#F59E0B;color:#fff;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">💾 Save as PDF</button>
  <a href="mailto:?subject=${encodeURIComponent("Windscreen Repairs Bristol — Our Work")}" style="background:#fff;color:#1E3A5F;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;text-decoration:none;">✉️ Open Mail App</a>
  <button onclick="window.close()" style="background:rgba(255,255,255,.15);color:#fff;border:1.5px solid rgba(255,255,255,.4);border-radius:8px;padding:10px 20px;font-size:14px;font-weight:700;cursor:pointer;">✕ Close</button>
</div>
<div style="max-width:700px;margin:0 auto;padding:24px;background:#fff;">
  <div style="display:flex;align-items:center;gap:14px;border-bottom:3px solid #F59E0B;padding-bottom:14px;margin-bottom:18px;">
    <img src="${LOGO_DATA_URI}" style="width:56px;height:56px;object-fit:contain;" />
    <div>
      <div style="font-size:20px;font-weight:800;color:#1E3A5F;">Windscreen Repairs (Bristol)</div>
      <div style="font-size:12px;color:#6B7280;">${addrPrefix()}07946 222246</div>
    </div>
  </div>
  <div style="font-size:16px;font-weight:800;color:#1E3A5F;margin-bottom:4px;">Our Work</div>
  <div style="font-size:13px;color:#6B7280;margin-bottom:18px;">A few examples of the quality you can expect.</div>
  ${cards || '<p style="color:#9CA3AF;font-size:13px;">No jobs selected.</p>'}
</div>
</body></html>`;
  const win = window.open("about:blank", "_blank");
  if (win) { win.document.open(); win.document.write(html); win.document.close(); }
  else { alert("Please allow pop-ups for this site, then try again."); }
}

function PhotoShowcaseView({ data, setView }) {
  const jobsWithPhotos = data.jobs
    .filter(j => j.photosBefore?.length === 1 && j.photosAfter?.length === 1)
    .sort((a,b) => (b.date||"").localeCompare(a.date||""));

  const [selected, setSelected] = useState(() => {
    const s = {};
    jobsWithPhotos.forEach(j => { s[j.id] = true; });
    return s;
  });
  const toggle = (id) => setSelected(s => ({ ...s, [id]: !s[id] }));
  const count = Object.values(selected).filter(Boolean).length;

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"dashboard" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ fontSize:18, fontWeight:800, color:"#1E3A5F", margin:"0 0 6px" }}>Photo Showcase</h2>
      <p style={{ fontSize:13, color:"#6B7280", margin:"0 0 16px" }}>Jobs with a clean, single before and after photo — all ticked by default, untick anything that doesn't look its best.</p>

      {jobsWithPhotos.length === 0 && <Card><p style={{ margin:0, color:"#9CA3AF", fontSize:14, textAlign:"center" }}>No jobs with a single before and after photo yet</p></Card>}

      {jobsWithPhotos.map(j => {
        const vehicle = j.vehicleId ? data.vehicles.find(v => v.id === j.vehicleId) : null;
        return (
          <label key={j.id} style={{ display:"block", border:"1px solid #F3F4F6", borderRadius:10, padding:12, marginBottom:8, background: selected[j.id] ? "#EFF6FF" : "#fff", cursor:"pointer" }}>
            <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:8 }}>
              <input type="checkbox" checked={!!selected[j.id]} onChange={() => toggle(j.id)} style={{ width:18, height:18 }} />
              <div style={{ flex:1 }}>
                <div style={{ fontSize:14, fontWeight:700, color:"#111827" }}>{fmtDate(j.date)} · {j.jobType}</div>
                {vehicle && <div style={{ fontSize:12, color:"#9CA3AF" }}>{vehicle.make} {vehicle.model}</div>}
              </div>
            </div>
            <div style={{ display:"flex", gap:6 }}>
              <img src={j.photosBefore[0].url||j.photosBefore[0].pending} style={{ width:64, height:64, objectFit:"cover", borderRadius:6, border:"2px solid #DC2626" }} />
              <img src={j.photosAfter[0].url||j.photosAfter[0].pending} style={{ width:64, height:64, objectFit:"cover", borderRadius:6, border:"2px solid #059669" }} />
            </div>
          </label>
        );
      })}

      {jobsWithPhotos.length > 0 && (
        <Btn onClick={() => openShowcaseWindow(jobsWithPhotos.filter(j => selected[j.id]))} disabled={count===0} style={{ width:"100%", justifyContent:"center", marginTop:10 }}>
          📸 Generate Showcase ({count})
        </Btn>
      )}
    </div>
  );
}

function MileageView({ data, setView }) {
  const allEntries = [...(data.mileage || [])].sort((a,b) => b.date.localeCompare(a.date));
  const [date, setDate] = useState(todayISO());
  const [miles, setMiles] = useState("");
  const [note, setNote] = useState("");
  const [yearFilter, setYearFilter] = useState("all");
  const [editingId, setEditingId] = useState(null);
  const [estimateDate, setEstimateDate] = useState(todayISO());
  const [stops, setStops] = useState(null); // null | array of { postcode, jobs, customers } — ordered, reorderable
  const [routeResult, setRouteResult] = useState(null); // null | "loading" | { legs, total } | "error"

  function findStops() {
    const jobsThatDay = data.jobs.filter(j => j.date === estimateDate && j.locPostcode);
    if (jobsThatDay.length === 0) { setStops("none"); return; }

    // Group by postcode (normalised) — several vehicles at the same address on the
    // same day is one stop, not one per vehicle.
    const groups = {};
    jobsThatDay.forEach(j => {
      const key = j.locPostcode.replace(/\s+/g, "").toUpperCase();
      if (!groups[key]) groups[key] = { postcode: j.locPostcode, jobs: [] };
      groups[key].jobs.push(j);
    });
    const list = Object.values(groups).map(g => ({
      postcode: g.postcode, jobs: g.jobs,
      customers: [...new Set(g.jobs.map(j => j.customerId))].map(cid => data.customers.find(c => c.id === cid)),
      earliestTime: g.jobs.map(j => j.jobTime).filter(Boolean).sort()[0] || null,
    }));
    // Default order: by job time where set, otherwise left as found
    list.sort((a,b) => (a.earliestTime || "99:99").localeCompare(b.earliestTime || "99:99"));
    setStops(list);
    setRouteResult(null);
  }
  function moveStop(i, dir) {
    setStops(list => {
      const arr = [...list];
      const j = i + dir;
      if (j < 0 || j >= arr.length) return arr;
      [arr[i], arr[j]] = [arr[j], arr[i]];
      return arr;
    });
  }
  async function calculateRoute() {
    setRouteResult("loading");
    const result = await estimateRouteMiles(stops.map(s => s.postcode));
    setRouteResult(result || "error");
  }
  async function addRouteToLog() {
    if (!routeResult || typeof routeResult !== "object") return;
    const names = [...new Set(stops.flatMap(s => s.customers.map(c => c?.company || c?.companyContact || "Job")))].join(" → ");
    const existing = (data.mileage || []).filter(m => m.date === estimateDate);
    let mileage;
    if (existing.length > 0) {
      const existingTotal = existing.reduce((sum, m) => sum + (parseFloat(m.miles) || 0), 0);
      const ok = window.confirm(
        `You already have mileage logged for ${fmtDate(estimateDate)} (${existingTotal} miles).\n\n` +
        `Overwrite it with this route total of ${routeResult.total} miles?\n\n` +
        `Tap OK to replace, or Cancel to keep what's already there.`
      );
      if (!ok) return;
      // Replace: drop existing entries for that day, add the new one
      const existingIds = existing.map(m => m.id);
      for (const id of existingIds) { try { await deleteRecord("mileage", id); addTombstone(id); } catch {} }
      mileage = [...(data.mileage || []).filter(m => m.date !== estimateDate), { id: uid(), date: estimateDate, miles: routeResult.total, note: `${names} (estimated route from Cheddar)`, createdAt: todayISO() }];
    } else {
      mileage = [...(data.mileage || []), { id: uid(), date: estimateDate, miles: routeResult.total, note: `${names} (estimated route from Cheddar)`, createdAt: todayISO() }];
    }
    await saveAndReload({ ...data, mileage });
  }

  async function add() {
    const m = parseFloat(miles);
    if (!m || m <= 0) return;
    let mileage;
    if (editingId) {
      mileage = (data.mileage || []).map(e => e.id === editingId ? { ...e, date, miles: m, note } : e);
    } else {
      mileage = [...(data.mileage || []), { id: uid(), date, miles: m, note, createdAt: todayISO() }];
    }
    setMiles(""); setNote(""); setDate(todayISO()); setEditingId(null);
    await saveAndReload({ ...data, mileage });
  }
  function startEdit(e) {
    setEditingId(e.id); setDate(e.date); setMiles(String(e.miles)); setNote(e.note || "");
  }
  function cancelEdit() {
    setEditingId(null); setDate(todayISO()); setMiles(""); setNote("");
  }
  async function remove(id) {
    if (!window.confirm("Delete this mileage entry? This cannot be undone.")) return;
    try { await deleteRecord("mileage", id); } catch (e) { alert("Delete failed: " + (e?.message || JSON.stringify(e))); return; }
    addTombstone(id);
    const mileage = (data.mileage || []).filter(e => e.id !== id);
    await saveAndReload({ ...data, mileage });
  }

  // Totals by financial year
  const byFinYear = {};
  allEntries.forEach(e => { const fy = finYearOf(e.date); byFinYear[fy] = (byFinYear[fy] || 0) + e.miles; });
  const finYears = Object.keys(byFinYear).map(Number).sort((a,b) => b - a);
  const currentFY = finYearOf(todayISO());

  // Entries shown depend on the selected year
  const entries = yearFilter === "all" ? allEntries : allEntries.filter(e => finYearOf(e.date) === Number(yearFilter));

  return (
    <div>
      <div style={{ marginBottom:16 }}>
        <Btn variant="ghost" size="sm" onClick={() => setView({ screen:"dashboard" })}><Icon name="back" size={14} /> Back</Btn>
      </div>
      <h2 style={{ margin:"0 0 16px", fontSize:20, fontWeight:800, color:"#1E3A5F" }}>Mileage Log</h2>

      <div style={{ display:"flex", gap:10, marginBottom:18, flexWrap:"wrap" }}>
        {finYears.length === 0 && <div style={{ fontSize:14, color:"#9CA3AF" }}>No mileage logged yet.</div>}
        {finYears.map(fy => (
          <div key={fy} style={{ flex:1, minWidth:120, background: fy===currentFY ? "#EFF6FF" : "#F9FAFB", borderRadius:12, padding:14, border: fy===currentFY ? "1px solid #BFDBFE" : "1px solid #F3F4F6" }}>
            <div style={{ fontSize:22, fontWeight:800, color:"#1E3A5F" }}>{byFinYear[fy].toLocaleString()}</div>
            <div style={{ fontSize:11, color:"#6B7280", fontWeight:600 }}>miles · FY {fy}/{(fy+1).toString().slice(2)}{fy===currentFY ? " (current)" : ""}</div>
          </div>
        ))}
      </div>

      <Card style={{ marginBottom:16 }}>
        <div style={{ fontSize:13, fontWeight:700, color:"#1E3A5F", marginBottom:4 }}>📍 Estimate from a Day's Jobs</div>
        <p style={{ fontSize:12, color:"#6B7280", margin:"0 0 10px" }}>Works out mileage for the actual route — Cheddar to your first job, job to job, then back to Cheddar at the end — not a separate trip home in between each one.</p>
        <Field label="Date"><Input type="date" value={estimateDate} onChange={v => { setEstimateDate(v); setStops(null); setRouteResult(null); }} /></Field>
        {stops === null && <Btn variant="ghost" onClick={findStops} style={{ width:"100%", justifyContent:"center" }}>Find That Day's Stops</Btn>}
        {stops === "none" && <p style={{ fontSize:13, color:"#9CA3AF", textAlign:"center", margin:0 }}>No jobs with a postcode found on that date.</p>}

        {Array.isArray(stops) && (
          <>
            <div style={{ fontSize:11, fontWeight:700, color:"#6B7280", textTransform:"uppercase", marginBottom:8 }}>Stops, in order — check this matches your actual route</div>
            {stops.map((s, i) => (
              <div key={s.postcode} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 10px", border:"1px solid #F3F4F6", borderRadius:8, marginBottom:5 }}>
                <span style={{ fontSize:13, fontWeight:800, color:"#1E3A5F", width:18 }}>{i+1}</span>
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:13, color:"#111827" }}>{s.customers.map(c => c?.company || c?.companyContact || "Job").join(", ")}</div>
                  <div style={{ fontSize:11, color:"#9CA3AF" }}>{s.postcode}{s.jobs.length > 1 ? ` · ${s.jobs.length} vehicles` : ""}{s.earliestTime ? ` · ${s.earliestTime}` : ""}</div>
                </div>
                <div style={{ display:"flex", flexDirection:"column", gap:2 }}>
                  <button onClick={() => moveStop(i, -1)} disabled={i===0} style={{ background:"#F3F4F6", border:"none", borderRadius:5, width:26, height:20, fontSize:11, cursor: i===0?"default":"pointer", opacity: i===0?0.4:1 }}>▲</button>
                  <button onClick={() => moveStop(i, 1)} disabled={i===stops.length-1} style={{ background:"#F3F4F6", border:"none", borderRadius:5, width:26, height:20, fontSize:11, cursor: i===stops.length-1?"default":"pointer", opacity: i===stops.length-1?0.4:1 }}>▼</button>
                </div>
              </div>
            ))}
            <p style={{ fontSize:11, color:"#9CA3AF", margin:"4px 0 10px" }}>Defaulted to job time order where set — use ▲▼ to fix any that are wrong.</p>

            {routeResult === null && <Btn onClick={calculateRoute} style={{ width:"100%", justifyContent:"center" }}>Calculate Route</Btn>}
            {routeResult === "loading" && <p style={{ fontSize:13, color:"#9CA3AF", textAlign:"center", margin:0 }}>Working it out…</p>}
            {routeResult && typeof routeResult === "object" && (
              <>
                {routeResult.failed?.length > 0 && (
                  <p style={{ fontSize:12, color:"#DC2626", background:"#FEF2F2", border:"1px solid #FEE2E2", borderRadius:8, padding:"8px 10px", marginBottom:10 }}>
                    ⚠️ Couldn't find: {routeResult.failed.join(", ")} — check that postcode is correct on the job, or add mileage for that leg manually. {routeResult.legs.length > 0 ? "The total below only covers the rest of the route." : ""}
                  </p>
                )}
                {routeResult.legs.length > 0 && (
                  <>
                    {routeResult.legs.map((leg, i) => (
                      <div key={i} style={{ display:"flex", justifyContent:"space-between", fontSize:12, color:"#6B7280", padding:"3px 0" }}>
                        <span>{leg.from} → {leg.to}</span>
                        <span>{leg.miles} mi</span>
                      </div>
                    ))}
                    <div style={{ display:"flex", justifyContent:"space-between", fontSize:14, fontWeight:800, color:"#1E3A5F", borderTop:"1px solid #E5E7EB", marginTop:6, paddingTop:8, marginBottom:10 }}>
                      <span>Total</span><span>{routeResult.total} miles</span>
                    </div>
                    <Btn onClick={addRouteToLog} style={{ width:"100%", justifyContent:"center" }}>Add {routeResult.total} miles to Mileage Log</Btn>
                    <p style={{ fontSize:11, color:"#9CA3AF", margin:"8px 0 0", textAlign:"center" }}>Estimated from postcode data, not an exact route — a reasonable figure, not a guarantee.</p>
                  </>
                )}
              </>
            )}
          </>
        )}
      </Card>

      {editingId && (
        <Card style={{ background:"#EFF6FF", borderColor:"#BFDBFE" }}>
          <div style={{ fontSize:13, fontWeight:700, color:"#1E3A5F", marginBottom:10 }}>Edit Mileage Entry</div>
          <Field label="Date"><Input type="date" value={date} onChange={setDate} /></Field>
          <Field label="Miles"><Input type="number" value={miles} onChange={setMiles} placeholder="e.g. 24" /></Field>
          <Field label="Note (optional)"><Input value={note} onChange={setNote} placeholder="e.g. Bristol to Cheddar – job" /></Field>
          <div style={{ display:"flex", gap:8 }}>
            <Btn onClick={add} style={{ flex:1, justifyContent:"center" }} disabled={!miles}>Save Changes</Btn>
            <Btn variant="ghost" onClick={cancelEdit} style={{ justifyContent:"center" }}>Cancel</Btn>
          </div>
        </Card>
      )}

      <div style={{ marginTop:16 }}>
        {allEntries.length > 0 && (
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10, gap:8 }}>
            <h3 style={{ fontSize:14, fontWeight:700, color:"#374151", margin:0, textTransform:"uppercase", letterSpacing:"0.05em" }}>History</h3>
            <div style={{ display:"flex", gap:8 }}>
              <select value={yearFilter} onChange={e => setYearFilter(e.target.value)}
                style={{ padding:"8px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:14, fontFamily:"inherit", background:"#fff" }}>
                <option value="all">All years</option>
                {finYears.map(fy => <option key={fy} value={fy}>FY {fy}/{(fy+1).toString().slice(2)}</option>)}
              </select>
              <Btn size="sm" variant="ghost" onClick={() => openMileageReport(entries, yearFilter === "all" ? "All Years" : `FY ${yearFilter}/${(Number(yearFilter)+1).toString().slice(2)}`)}>📄 PDF</Btn>
            </div>
          </div>
        )}
        {yearFilter !== "all" && (
          <div style={{ fontSize:13, fontWeight:700, color:"#1E3A5F", marginBottom:10 }}>
            {byFinYear[Number(yearFilter)]?.toLocaleString() || 0} miles total · FY {yearFilter}/{(Number(yearFilter)+1).toString().slice(2)}
          </div>
        )}
        {entries.map(e => (
          <Card key={e.id} style={e.id===editingId ? { background:"#EFF6FF", borderColor:"#BFDBFE" } : undefined}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", gap:8 }}>
              <div>
                <div style={{ fontWeight:700, fontSize:15, color:"#1E3A5F" }}>{e.miles.toLocaleString()} miles</div>
                <div style={{ fontSize:12, color:"#6B7280" }}>{fmtDate(e.date)}{e.note ? " · " + e.note : ""}</div>
              </div>
              <div style={{ display:"flex", gap:6 }}>
                <button onClick={() => startEdit(e)} style={{ background:"#EFF6FF", color:"#1E3A5F", border:"none", borderRadius:6, padding:"6px 12px", fontSize:13, fontWeight:600, cursor:"pointer" }}>Edit</button>
                <button onClick={() => remove(e.id)} style={{ background:"#FEE2E2", color:"#DC2626", border:"none", borderRadius:6, padding:"6px 12px", fontSize:13, fontWeight:600, cursor:"pointer" }}>Delete</button>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}

function AuthenticatedApp() {
  const [data, setData]             = useState(() => { clearStorageBloat(); return loadData(); });
  const [view, setViewState]        = useState(() => {
    try {
      const stored = localStorage.getItem(RETURN_VIEW_KEY);
      if (stored) {
        localStorage.removeItem(RETURN_VIEW_KEY);
        return JSON.parse(stored);
      }
    } catch {}
    return { screen:"dashboard" };
  });
  const [tab,  setTab]              = useState("dashboard");
  const device = useDeviceType();
  const [notifStatus, setNotifStatus] = useState(
    "Notification" in window ? Notification.permission : "unsupported"
  );
  const [syncStatus, setSyncStatus] = useState("syncing"); // syncing | synced | offline

  // On first load, pull from cloud and merge with local
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const cloud = await pullFromCloud();
        retryTombstonedDeletes(cloud).catch(() => {});   // background: re-delete anything that didn't stick
        if (cancelled) return;
        const local = loadData();
        // Merge by id: whichever copy (cloud or local) has the newer updatedAt wins,
        // and anything previously synced but now missing from the cloud is treated as deleted.
        const merge = mergeRecords;
        const merged = {
          customers:   merge(cloud.customers,   local.customers || []),
          vehicles:    merge(cloud.vehicles,    local.vehicles || []),
          jobs:        merge(cloud.jobs,        local.jobs || []),
          invoices:    merge(cloud.invoices,    local.invoices || []),
          mileage:     merge(cloud.mileage,     local.mileage || []),
          inspections: merge(cloud.inspections, local.inspections || []),
          communications: merge(cloud.communications, local.communications || []),
          settings: merge(cloud.settings, local.settings || []),
          timeOff: merge(cloud.timeOff, local.timeOff || []),
          leads: merge(cloud.leads, local.leads || []),
          reminders: merge(cloud.reminders, local.reminders || []),
          emailEvents: merge(cloud.emailEvents, local.emailEvents || []),
          technicians: local.technicians || [],
        };
        // One-time migration: the old single "Call back on" field per customer is
        // replaced by proper Reminders (multiple per customer, or for someone who
        // isn't a customer at all, like a Trade account's driver). Runs once ever.
        const migrated = migrateFollowUpsToReminders(merged);
        localStorage.setItem(DB_KEY, JSON.stringify(migrated));
        setData(migrated);
        // Push only what's actually changed since last sync — NOT everything.
        // (Re-uploading the whole dataset on every single reload was the main
        // driver of excessive egress usage.)
        pushChangedOnly(migrated).catch(() => {});
        setSyncStatus("synced");
      } catch (e) {
        if (!cancelled) setSyncStatus("offline");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Live updates: when any device changes data, refresh from cloud automatically
  useEffect(() => {
    const channel = supabase
      .channel("crm-changes")
      .on("postgres_changes", { event: "*", schema: "public" }, async (payload) => {
        if (SAVING_IN_PROGRESS) return; // don't interfere with an active save
        try {
          // If this is a DELETE event, tombstone that exact id so it's removed everywhere
          if (payload?.eventType === "DELETE" && payload?.old?.id) {
            addTombstone(payload.old.id, true);
          }
          const cloud = await pullFromCloud();
          retryTombstonedDeletes(cloud).catch(() => {});   // background: re-delete anything that didn't stick
          const local = loadData();
          // Cloud is authoritative for anything it has. Local-only records are kept only
          // if genuinely new (never uploaded) — see mergeRecords for the full logic.
          const merge = mergeRecords;
          const merged = {
            customers: merge(cloud.customers, local.customers || []),
            vehicles:  merge(cloud.vehicles,  local.vehicles || []),
            jobs:      merge(cloud.jobs,      local.jobs || []),
            invoices:  merge(cloud.invoices,  local.invoices || []),
            mileage:   merge(cloud.mileage,   local.mileage || []),
            inspections: merge(cloud.inspections, local.inspections || []),
            communications: merge(cloud.communications, local.communications || []),
          settings: merge(cloud.settings, local.settings || []),
          timeOff: merge(cloud.timeOff, local.timeOff || []),
          leads: merge(cloud.leads, local.leads || []),
          reminders: merge(cloud.reminders, local.reminders || []),
          emailEvents: merge(cloud.emailEvents, local.emailEvents || []),
            technicians: local.technicians || [],
          };
          localStorage.setItem(DB_KEY, JSON.stringify(merged));
          setData(merged);
        } catch {}
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);

  // Background photo uploader: finds photos saved offline (pending) and uploads
  // them to storage when a connection is available, then swaps in the cloud URL.
  useEffect(() => {
    const uploadPending = async () => {
      if (SAVING_IN_PROGRESS) return;
      const d = loadData();
      let changed = false;
      for (const job of d.jobs || []) {
        for (const key of ["photosBefore", "photosAfter"]) {
          const arr = job[key] || [];
          for (let i = 0; i < arr.length; i++) {
            const p = arr[i];
            if (p && p.pending && !p.url) {
              try {
                const { url, path } = await uploadPhoto(p.pending, job.id);
                const { pending, ...rest } = p;   // keep notes like inspPhotoId
                arr[i] = { ...rest, url, path };
                changed = true;
              } catch {
                // still no signal — leave as pending, try again next time
              }
            }
          }
        }
      }
      // Inspection damage photos taken with no signal
      for (const insp of d.inspections || []) {
        let inspChanged = false;
        for (const v of insp.vehicles || []) {
          for (const r of v.repairs || []) {
            const arr = r.photos || [];
            for (let i = 0; i < arr.length; i++) {
              const p = arr[i];
              if (p && p.pending && !p.url) {
                try {
                  const { url, path } = await uploadPhoto(p.pending, `insp-${v.id}`);
                  arr[i] = { id: p.id, url, path };
                  inspChanged = true;
                } catch { /* still no signal — try again next time */ }
              }
            }
          }
        }
        if (inspChanged) { insp.updatedAt = Date.now(); changed = true; }
      }
      if (changed) {
        localStorage.setItem(DB_KEY, JSON.stringify(d));
        setData(d);
        pushChangedOnly(d).catch(() => {});
      }
    };
    uploadPending(); // run on load
    const interval = setInterval(uploadPending, 30000); // and every 30s
    return () => clearInterval(interval);
  }, []);

  // When the connection comes back, immediately push any pending (offline-created) records
  useEffect(() => {
    const onBackOnline = () => {
      const d = loadData();
      pushChangedOnly(d).catch(() => {});
    };
    window.addEventListener("online", onBackOnline);
    return () => window.removeEventListener("online", onBackOnline);
  }, []);

  // Polling fallback: every 20s, re-check the cloud and drop anything deleted elsewhere.
  // This catches deletes that realtime doesn't reliably broadcast.
  useEffect(() => {
    const interval = setInterval(async () => {
      if (SAVING_IN_PROGRESS) return;
      try {
        const cloud = await pullFromCloud();
        retryTombstonedDeletes(cloud).catch(() => {});   // background: re-delete anything that didn't stick
        const local = loadData();
        const merge = mergeRecords;
        const merged = {
          customers: merge(cloud.customers, local.customers || []),
          vehicles:  merge(cloud.vehicles,  local.vehicles || []),
          jobs:      merge(cloud.jobs,      local.jobs || []),
          invoices:  merge(cloud.invoices,  local.invoices || []),
          mileage:   merge(cloud.mileage,   local.mileage || []),
          inspections: merge(cloud.inspections, local.inspections || []),
          communications: merge(cloud.communications, local.communications || []),
          settings: merge(cloud.settings, local.settings || []),
          timeOff: merge(cloud.timeOff, local.timeOff || []),
          leads: merge(cloud.leads, local.leads || []),
          reminders: merge(cloud.reminders, local.reminders || []),
          emailEvents: merge(cloud.emailEvents, local.emailEvents || []),
          technicians: local.technicians || [],
        };
        const after = merged.customers.length + merged.jobs.length + merged.vehicles.length + merged.invoices.length + merged.inspections.length + merged.communications.length + merged.settings.length + merged.timeOff.length + merged.leads.length + merged.reminders.length;
        localStorage.setItem(DB_KEY, JSON.stringify(merged));
        // Push any local records that haven't been uploaded yet (e.g. created offline)
        pushChangedOnly(merged).catch(() => {});
        // Only re-render if something actually changed, to avoid disrupting typing
        setData(prev => {
          const prevCount = (prev.customers?.length||0)+(prev.jobs?.length||0)+(prev.vehicles?.length||0)+(prev.invoices?.length||0)+(prev.inspections?.length||0)+(prev.communications?.length||0)+(prev.settings?.length||0)+(prev.timeOff?.length||0)+(prev.leads?.length||0)+(prev.reminders?.length||0);
          if (prevCount !== after) return merged;
          return prev;
        });
      } catch {}
    }, 300000);
    return () => clearInterval(interval);
  }, []);

  const setView = useCallback((v) => {
    setViewState(v);
    if (["dashboard","customers","jobs","invoices","calendar"].includes(v.screen)) setTab(v.screen);
    setData(loadData());
  }, []);

  useEffect(() => { setData(loadData()); }, [tab]);

  // Schedule notifications whenever data changes
  useEffect(() => {
    if (notifStatus === "granted") scheduleNotifications(data);
  }, [data, notifStatus]);

  // Re-schedule at midnight for the new day
  useEffect(() => {
    const now = new Date();
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    const msToMidnight = midnight - now;
    const t = setTimeout(() => {
      const fresh = loadData();
      setData(fresh);
    }, msToMidnight);
    return () => clearTimeout(t);
  }, []);

  // iPhone fix: the header and bottom menu are fixed parts of the layout and only the middle
  // scrolls, so iOS can't leave the menu floating halfway up the page. iOS still slides the
  // whole app up while the keyboard is open — this puts it back once the keyboard closes.
  useEffect(() => {
    const vv = window.visualViewport;
    let timers = [];
    const settle = () => {
      const a = document.activeElement;
      const typing = a && ["INPUT","TEXTAREA","SELECT"].includes(a.tagName);
      if (typing && vv && window.innerHeight - vv.height > 120) return; // keyboard still open
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    };
    const queue = () => {
      timers.forEach(clearTimeout);
      timers = [120, 450].map(ms => setTimeout(settle, ms));
    };
    document.addEventListener("focusout", queue);
    document.addEventListener("visibilitychange", queue);
    if (vv) vv.addEventListener("resize", queue);
    return () => {
      timers.forEach(clearTimeout);
      document.removeEventListener("focusout", queue);
      document.removeEventListener("visibilitychange", queue);
      if (vv) vv.removeEventListener("resize", queue);
    };
  }, []);

  async function requestNotifications() {
    if (!("Notification" in window)) return;
    const result = await Notification.requestPermission();
    setNotifStatus(result);
    if (result === "granted") {
      scheduleNotifications(data);
      sendNotification("✅ Notifications enabled", "You'll get alerts for today's jobs");
    }
  }

  const tabs = [
    { id:"dashboard", icon:"dashboard", label:"Home" },
    { id:"jobs",      icon:"jobs",      label:"Jobs" },
    { id:"calendar",  icon:"calendar",  label:"Calendar" },
    { id:"customers", icon:"customers", label:"Customers" },
    { id:"invoices",  icon:"invoices",  label:"Invoices" },
  ];

  return (
    <div className="crm-frame" style={{ fontFamily:"'Inter',system-ui,sans-serif" }}>
      <ResponsiveStyles device={device} />
      {/* Header */}
      <div className="crm-shell" style={{ flexShrink:0, width:"100%", margin:"0 auto", background:"#1E3A5F", padding: device==="phone" ? "14px 18px" : "12px 18px", position:"sticky", top:0, zIndex:50, display:"flex", alignItems:"center", justifyContent:"space-between" }}>
        <div style={{ display:"flex", alignItems:"center", gap:12 }}>
          {!["dashboard","customers","jobs","invoices","calendar"].includes(view.screen) && (
            <button onClick={() => setView({ screen:tab })} style={{ background:"rgba(255,255,255,.15)", border:"none", borderRadius:8, padding:"8px 12px", color:"#fff", cursor:"pointer", fontSize:22 }}>‹</button>
          )}
          <img src="/logo.png" alt="Logo" style={{ height:44, width:44, objectFit:"contain", borderRadius:8, background:"#fff", padding:2 }} />
          <div>
            <div style={{ fontSize: device==="phone" ? 17 : 16, fontWeight:800, color:"#fff", letterSpacing:"-0.02em", lineHeight:1.2 }}>Windscreen Repairs Bristol</div>
            <div style={{ fontSize:11, color:"#93C5FD", fontWeight:500, letterSpacing:"0.06em", textTransform:"uppercase" }}>Job Management</div>
          </div>
        </div>
        <div style={{ display:"flex", alignItems:"center", gap:10 }}>
          <div onClick={() => { if (confirm("Check for a newer version of the app?")) updateAppNow(); }} style={{ fontSize:11, fontWeight:700, color:"#93C5FD", background:"rgba(255,255,255,.12)", padding:"4px 9px", borderRadius:6, letterSpacing:"0.02em", whiteSpace:"nowrap", cursor:"pointer" }}>{BUILD_NUMBER} ↻</div>
          <div style={{ width:10, height:10, borderRadius:"50%",
            background: syncStatus === "synced" ? "#22C55E" : syncStatus === "syncing" ? "#F59E0B" : "#9CA3AF",
            boxShadow: syncStatus === "synced" ? "0 0 6px #22C55E" : "none" }}
            title={syncStatus === "synced" ? "Synced to cloud" : syncStatus === "syncing" ? "Syncing…" : "Offline — saved locally"} />
        </div>
      </div>

      {/* Content */}
      <div className="crm-scroll">
      <div className="crm-shell" style={{ padding:"16px 16px 32px", margin:"0 auto" }}>
        <CalendarPrompt data={data} />
        <SageAutoSync data={data} />
        <PlateLaterReader />
        {view.screen==="dashboard"      && <Dashboard      data={data} setView={setView} notifStatus={notifStatus} requestNotifications={requestNotifications} />}
        {view.screen==="customers"      && <CustomersList  data={data} setView={setView} />}
        {view.screen==="customerDetail" && <CustomerDetail data={data} id={view.id} setView={setView} />}
        {view.screen==="vehicleDetail"  && <VehicleDetail  data={data} id={view.id} customerId={view.customerId} setView={setView} />}
        {view.screen==="jobs"           && <JobsList       data={data} setView={setView} initialFilter={view.filter} />}
        {view.screen==="calendar"       && <CalendarView   data={data} setView={setView} device={device} />}
        {view.screen==="reports"        && <ReportsView    data={data} />}
        {view.screen==="settings"       && <SettingsView   data={data} setView={setView} />}
        {view.screen==="settingsTerms"    && <SettingsTermsView    data={data} setView={setView} />}
        {view.screen==="settingsOffers"   && <SettingsOffersView   data={data} setView={setView} />}
        {view.screen==="settingsBalances" && <SettingsBalancesView data={data} setView={setView} />}
        {view.screen==="settingsPricing"  && <SettingsPricingView  data={data} setView={setView} />}
        {view.screen==="settingsTimeOff"  && <SettingsTimeOffView  data={data} setView={setView} />}
        {view.screen==="emailIssues"      && <EmailIssuesView      data={data} setView={setView} />}
        {view.screen==="sageLink"         && <SageLinkView         data={data} setView={setView} />}
        {view.screen==="sageInvoiceMatch" && <SageInvoiceMatchView data={data} setView={setView} />}
        {view.screen==="sagePayments"     && <SagePaymentsView     data={data} setView={setView} />}
        {view.screen==="reminders"        && <RemindersView        data={data} setView={setView} />}
        {view.screen==="sageDates"        && <SageDatesView        data={data} setView={setView} />}
        {view.screen==="tradeEmail"       && <TradeEmailView       data={data} setView={setView} />}
        {view.screen==="leads"            && <LeadsView            data={data} setView={setView} />}
        {view.screen==="mileage"        && <MileageView    data={data} setView={setView} />}
        {view.screen==="photoShowcase"  && <PhotoShowcaseView data={data} setView={setView} />}
        {view.screen==="jobDetail"      && <JobDetail      data={data} id={view.id} from={view.from} setView={setView} />}
        {view.screen==="newJob"         && <JobsList       data={data} setView={setView} />}
        {view.screen==="invoices"       && <InvoicesList   data={data} setView={setView} initialFilter={view.filter} />}
        {view.screen==="inspections"       && <InspectionsList data={data} setView={setView} />}
        {view.screen==="newInspection"     && <InspectionForm  data={data} setView={setView} prefillCustomerId={view.prefillCustomerId} prefillDate={view.prefillDate} />}
        {view.screen==="inspectionDetail"  && <InspectionDetail data={data} id={view.id} setView={setView} from={view.from} />}
      </div>
      </div>

      {view.screen==="newJob" && <JobForm data={data} prefill={view.prefill} onClose={() => setView({ screen:"jobs" })} />}

      <UpdateNotice />
      {/* Bottom Nav */}
      <div className="crm-shell" style={{ position:"relative", flexShrink:0, margin:"0 auto", width:"100%", background:"#fff", borderTop:"1px solid #E5E7EB", display:"flex", zIndex:50 }}>
        {tabs.map(t => {
          const active = tab===t.id;
          return (
            <button key={t.id} onClick={() => { setTab(t.id); setView({ screen:t.id }); }}
              style={{ flex:1, padding: device==="phone" ? "14px 0 18px" : "12px 0 14px", background:"transparent", border:"none", cursor:"pointer", display:"flex", flexDirection:"column", alignItems:"center", gap:4 }}>
              <Icon name={t.icon} size={device==="phone" ? 26 : 22} color={active?"#1E3A5F":"#9CA3AF"} />
              <span style={{ fontSize: device==="phone" ? 12 : 11, fontWeight:600, color:active?"#1E3A5F":"#9CA3AF", letterSpacing:"0.04em" }}>{t.label}</span>
              {active && <div style={{ width:18, height:2.5, borderRadius:99, background:"#F59E0B", marginTop:2 }} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── Login ────────────────────────────────────────────────────────────────────
function LoginScreen() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await signIn(email.trim(), password);
      // onAuthChange in the parent picks up the new session automatically
    } catch (err) {
      setError(err?.message === "Invalid login credentials" ? "Incorrect email or password." : (err?.message || "Sign in failed."));
    }
    setLoading(false);
  }

  return (
    <div style={{ minHeight:"100vh", display:"flex", alignItems:"center", justifyContent:"center", background:"#F8FAFC", padding:20, fontFamily:"inherit" }}>
      <form onSubmit={submit} style={{ width:"100%", maxWidth:360, background:"#fff", borderRadius:16, padding:28, boxShadow:"0 1px 3px rgba(0,0,0,0.08)" }}>
        <div style={{ textAlign:"center", marginBottom:22 }}>
          <img src="/logo.png" style={{ width:56, height:56, objectFit:"contain", margin:"0 auto 10px" }} />
          <div style={{ fontSize:19, fontWeight:800, color:"#1E3A5F" }}>Windscreen Repairs (Bristol)</div>
          <div style={{ fontSize:13, color:"#9CA3AF", marginTop:2 }}>Sign in to continue</div>
        </div>
        <label style={{ display:"block", fontSize:12, fontWeight:600, color:"#6B7280", marginBottom:6, textTransform:"uppercase", letterSpacing:"0.05em" }}>Email</label>
        <input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)}
          style={{ width:"100%", padding:"11px 14px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:16, marginBottom:14, boxSizing:"border-box", fontFamily:"inherit" }} />
        <label style={{ display:"block", fontSize:12, fontWeight:600, color:"#6B7280", marginBottom:6, textTransform:"uppercase", letterSpacing:"0.05em" }}>Password</label>
        <input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)}
          style={{ width:"100%", padding:"11px 14px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:16, marginBottom:18, boxSizing:"border-box", fontFamily:"inherit" }} />
        {error && <div style={{ background:"#FEF2F2", border:"1px solid #FECACA", color:"#DC2626", fontSize:13, borderRadius:8, padding:"9px 12px", marginBottom:14 }}>{error}</div>}
        <button type="submit" disabled={loading} style={{ width:"100%", padding:"12px", borderRadius:10, border:"none", background:"#1E3A5F", color:"#fff", fontSize:16, fontWeight:700, cursor:"pointer", fontFamily:"inherit", opacity: loading ? 0.7 : 1 }}>
          {loading ? "Signing in…" : "Sign In"}
        </button>
      </form>
    </div>
  );
}

// ── App updates ──────────────────────────────────────────────────────────────
// Fetch the newest version: save any changes first, drop the stored copy of the app
// (service worker + cached files), then load a fresh one from the website.
// Customer data and photos waiting to upload are kept — they live separately.
async function updateAppNow(setMsg) {
  try {
    setMsg && setMsg("Checking…");
    try { await Promise.race([pushChangedOnly(loadData()), new Promise(r => setTimeout(r, 6000))]); } catch {}
    setMsg && setMsg("Updating…");
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.unregister().catch(() => {})));
    }
    if (window.caches) { const keys = await caches.keys(); await Promise.all(keys.map(k => caches.delete(k).catch(() => {}))); }
  } catch { /* load the fresh copy anyway */ }
  setTimeout(() => window.location.replace("/?fresh=" + Date.now()), 300);
}
// If a part of the app that loads later has gone after an update, reload once.
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (e) => {
    try { if (sessionStorage.getItem("wscrm_chunk_reload")) return; sessionStorage.setItem("wscrm_chunk_reload", "1"); } catch { return; }
    e.preventDefault(); window.location.reload();
  });
}
// "New version available" bar — every few minutes (and whenever the app comes back to
// the front) it quietly checks the live site. If the app's code has changed, a bar appears.
function currentScriptName() {
  const sc = Array.from(document.querySelectorAll("script[type=module][src]")).map(x => x.getAttribute("src")).find(x => /\/assets\/index-.*\.js/.test(x || ""));
  return sc ? sc.split("/").pop() : "";
}
async function newVersionWaiting() {
  const mine = currentScriptName();
  if (!mine) return false; // developer preview, nothing to compare
  try {
    const r = await fetch(`/index.html?v=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return false;
    const m = (await r.text()).match(/\/assets\/(index-[^"']+\.js)/);
    return !!(m && m[1] !== mine);
  } catch { return false; }
}
function UpdateNotice() {
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState("");
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = async () => { if (alive && !document.hidden && await newVersionWaiting() && alive) setReady(true); };
    const t0 = setTimeout(check, 4000);
    const iv = setInterval(check, 5 * 60 * 1000);
    const onVis = () => { if (!document.hidden) check(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { alive = false; clearTimeout(t0); clearInterval(iv); document.removeEventListener("visibilitychange", onVis); };
  }, []);
  if (!ready || hidden) return null;
  return (
    <div style={{ position:"fixed", left:12, right:12, bottom:"calc(env(safe-area-inset-bottom, 0px) + 92px)", zIndex:9000, maxWidth:520, margin:"0 auto", background:"#1E3A5F", color:"#fff", borderRadius:14, padding:"11px 12px 11px 16px", display:"flex", alignItems:"center", gap:10, boxShadow:"0 8px 24px rgba(0,0,0,.25)" }}>
      <div style={{ flex:1, fontSize:14, fontWeight:700 }}>✨ A new version of the app is ready</div>
      <button type="button" onClick={() => updateAppNow(setBusy)} disabled={!!busy} style={{ background:"#F59E0B", color:"#fff", border:"none", borderRadius:10, padding:"9px 14px", fontWeight:800, fontSize:14, cursor:"pointer" }}>{busy || "Update"}</button>
      <button type="button" onClick={() => setHidden(true)} aria-label="Later" style={{ background:"none", border:"none", color:"#93C5FD", fontSize:20, lineHeight:1, cursor:"pointer", padding:"0 2px" }}>×</button>
    </div>
  );
}

// ── Auth gate — nothing else in the app renders until this passes ──────────
// Auth gate — nothing else in the app renders until this passes.
export default function App() {
  const [session, setSession] = useState(undefined); // undefined = checking, null = signed out

  useEffect(() => {
    getSession().then(setSession).catch(() => setSession(null));
    const unsubscribe = onAuthChange(setSession);
    return unsubscribe;
  }, []);

  if (session === undefined) {
    return <div style={{ minHeight:"100vh", display:"flex", alignItems:"center", justifyContent:"center", background:"#F8FAFC" }}>
      <div style={{ color:"#9CA3AF", fontSize:14 }}>Loading…</div>
    </div>;
  }
  if (!session) return <LoginScreen />;
  return <AuthenticatedApp />;
}
