"""Build data/places.json, the offline town list used to name photo locations.

Source: GeoNames (https://www.geonames.org), licensed CC BY 4.0.
  cities15000.txt    towns and cities with 15,000+ people
  admin1CodesASCII.txt  region names (states, provinces, counties...)
  countryInfo.txt    country names

Usage:
  python3 -I tools/build_places.py <folder with the three GeoNames files>

The app looks up the nearest town on the device, so photo coordinates are
never sent anywhere.
"""
import json, pathlib, sys, datetime

src = pathlib.Path(sys.argv[1])
out = pathlib.Path(__file__).resolve().parent.parent / "data" / "places.json"

# Neighborhoods, historical, abandoned and destroyed places are left out:
# we want towns, not street-level detail or places that no longer exist.
SKIP_CODES = {"PPLX", "PPLH", "PPLQ", "PPLW", "PPLCH"}

countries = {}
for line in (src / "countryInfo.txt").read_text(encoding="utf-8").splitlines():
    if line.startswith("#") or not line.strip():
        continue
    cols = line.split("\t")
    countries[cols[0]] = cols[4]

regions = {}
for line in (src / "admin1CodesASCII.txt").read_text(encoding="utf-8").splitlines():
    cols = line.split("\t")
    if len(cols) >= 2:
        regions[cols[0]] = cols[1]

country_list, country_index = [], {}
region_list, region_index = [], {}
places = []

def index_of(value, items, lookup):
    if value not in lookup:
        lookup[value] = len(items)
        items.append(value)
    return lookup[value]

for line in (src / "cities15000.txt").read_text(encoding="utf-8").splitlines():
    cols = line.split("\t")
    name, lat, lon, code, cc, admin1 = cols[1], cols[4], cols[5], cols[7], cols[8], cols[10]
    if code in SKIP_CODES or cc not in countries:
        continue
    c = index_of(countries[cc], country_list, country_index)
    region = regions.get(f"{cc}.{admin1}")
    r = index_of(region, region_list, region_index) if region else -1
    # 3 decimals is about 100 m: plenty to find the nearest town.
    places.append([name, r, c, round(float(lat) * 1000), round(float(lon) * 1000)])

data = {
    "source": "GeoNames cities15000 (https://www.geonames.org), CC BY 4.0",
    "built": datetime.date.today().isoformat(),
    "countries": country_list,
    "regions": region_list,
    "places": places,
}
out.parent.mkdir(exist_ok=True)
out.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(f"{len(places)} places, {len(region_list)} regions, {len(country_list)} countries "
      f"-> {out} ({out.stat().st_size // 1024} KB)")
