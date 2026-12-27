// ============================================================
// OFFLINE PLACE NAMES
// Finds the nearest town to a photo's GPS position using a town
// list that ships with the app (data/places.json, from GeoNames,
// CC BY 4.0). Coordinates never leave the device.
// ============================================================

// Close enough to say "near <town>".
export const TOWN_KM = 40;
// Further out (countryside, small islands): region and country only.
export const REGION_KM = 120;

const EARTH_KM = 6371;
const rad = deg => (deg * Math.PI) / 180;

export function distanceKm(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

// data: the parsed places.json. Returns the nearest entry or null.
export function nearestPlace(data, lat, lon) {
  if (!data?.places?.length || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  // Quick flat-map distance to find the best candidate, then the
  // exact great-circle distance for it. Fine for ~32,000 towns.
  const cosLat = Math.cos(rad(lat));
  let best = null;
  let bestScore = Infinity;
  for (const entry of data.places) {
    const pLat = entry[3] / 1000;
    let dLon = Math.abs(entry[4] / 1000 - lon);
    if (dLon > 180) dLon = 360 - dLon; // across the date line
    const dLat = pLat - lat;
    const score = dLat * dLat + (dLon * cosLat) ** 2;
    if (score < bestScore) {
      bestScore = score;
      best = entry;
    }
  }
  if (!best) return null;

  return {
    town: best[0],
    region: best[1] >= 0 ? data.regions[best[1]] : null,
    country: data.countries[best[2]],
    km: distanceKm(lat, lon, best[3] / 1000, best[4] / 1000)
  };
}

// Town-level description for saving, or null when nothing is close.
export function describePlace(data, lat, lon) {
  const near = nearestPlace(data, lat, lon);
  if (!near) return null;
  if (near.km <= TOWN_KM) {
    return { place_name: near.town, region: near.region, country: near.country };
  }
  if (near.km <= REGION_KM) {
    return { place_name: null, region: near.region, country: near.country };
  }
  return null;
}

let loading = null;

// Loads the town list once, only when a photo actually has GPS.
export function loadPlaces() {
  loading ??= fetch(new URL("../../data/places.json", import.meta.url))
    .then(response => {
      if (!response.ok) throw new Error(`Town list didn't load (${response.status})`);
      return response.json();
    })
    .catch(error => {
      loading = null; // try again next time
      throw error;
    });
  return loading;
}
