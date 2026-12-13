/*
 * Where each site sits on the Map view (WGS84, decimal degrees).
 *
 * Edit this file to correct a position: open the site in Google Maps,
 * right-click the exact building or tower, copy the "lat, lon" pair and
 * paste it here. Set exact: true once a position is surveyed; the map then
 * stops marking it as approximate.
 *
 * Radar sites were placed from their Suez Canal kilometre (Suez Canal
 * Authority current-buoy list in the Rules of Navigation) on the bank shown.
 * Offices were placed in the right town only. None of these are surveyed.
 *
 *   radar: true  draws a radar tower
 *   km           canal kilometre used for the estimate (for reference)
 */
window.VTS_GEO_SITES = {
  "DC-PORTSAID": {
    lat: 31.2585,
    lon: 32.2985,
    town: "Port Said",
    exact: false,
  },
  "DC-ISMAILIA": { lat: 30.6035, lon: 32.2585, town: "Ismailia", exact: false },
  "DC-SUEZ": { lat: 29.9685, lon: 32.5455, town: "Suez", exact: false },
  "CC-ISMAILIA": { lat: 30.5955, lon: 32.3005, town: "Ismailia", exact: false },
  "BR-MARINA": { lat: 30.5915, lon: 32.247, town: "Ismailia", exact: false },
  "BR-GOV": { lat: 30.6205, lon: 32.2785, town: "Ismailia", exact: false },
  "X-T6": { lat: 30.601, lon: 32.233, town: "Ismailia", exact: false },

  "BR-PORT-FOUAD": {
    lat: 31.2545,
    lon: 32.3245,
    km: 1,
    bank: "E",
    radar: true,
    exact: false,
  },
  "BR-RAS-ELESH": {
    lat: 31.1374,
    lon: 32.3175,
    km: 13.5,
    bank: "E",
    radar: true,
    exact: false,
  },
  "BR-KAP": {
    lat: 30.9439,
    lon: 32.3239,
    km: 35.4,
    bank: "E",
    radar: true,
    exact: false,
  },
  "BR-KANTARA01": {
    lat: 30.8581,
    lon: 32.3267,
    km: 45.1,
    bank: "E",
    radar: true,
    exact: false,
  },
  "BR-BALLAH": {
    lat: 30.7765,
    lon: 32.3414,
    km: 54.8,
    bank: "E",
    radar: true,
    exact: false,
  },
  "BR-FERDAN01": {
    lat: 30.6851,
    lon: 32.35,
    km: 64.9,
    bank: "E",
    radar: true,
    exact: false,
  },
  "BR-KOBA": {
    lat: 30.6337,
    lon: 32.3392,
    km: 70.5,
    bank: "E",
    radar: true,
    exact: false,
  },
  "BR-IRSAL": {
    lat: 30.6019,
    lon: 32.2853,
    km: 76.1,
    bank: "W",
    radar: true,
    exact: false,
  },
  "BR-TOSSON": {
    lat: 30.5129,
    lon: 32.3444,
    km: 86.8,
    bank: "E",
    radar: true,
    exact: false,
  },
  "BR-FANARA": {
    lat: 30.2925,
    lon: 32.338,
    km: 108,
    bank: "W",
    radar: true,
    exact: false,
  },
  "BR-GENIVA": {
    lat: 30.1753,
    lon: 32.5509,
    km: 134,
    bank: "W",
    radar: true,
    exact: false,
  },
  "BR-SOUTH-GENIVA": {
    lat: 30.1225,
    lon: 32.5562,
    km: 140,
    bank: "W",
    radar: true,
    exact: false,
  },
  "BR-SHALOFA": {
    lat: 30.0687,
    lon: 32.5615,
    km: 146.1,
    bank: "W",
    radar: true,
    exact: false,
  },
  "BR-SOUTH-SHALOFA": {
    lat: 30.0168,
    lon: 32.5667,
    km: 152,
    bank: "W",
    radar: true,
    exact: false,
  },
  "BR-PORT-TAWFIK": {
    lat: 29.9464,
    lon: 32.5578,
    km: 160.3,
    bank: "W",
    radar: true,
    exact: false,
  },
};

/* Place names drawn on the map for orientation. */
window.VTS_GEO_PLACES = [
  { name: "Mediterranean Sea", lat: 31.62, lon: 32.55, water: true },
  { name: "Lake Manzala", lat: 31.2, lon: 32.02, water: true },
  { name: "Lake Bardawil", lat: 31.13, lon: 33.15, water: true },
  { name: "Lake Timsah", lat: 30.556, lon: 32.285, water: true, small: true },
  {
    name: "Great Bitter Lake",
    lat: 30.33,
    lon: 32.39,
    water: true,
    small: true,
  },
  { name: "Gulf of Suez", lat: 29.72, lon: 32.5, water: true },
  { name: "Port Said", lat: 31.262, lon: 32.27 },
  { name: "Ismailia", lat: 30.62, lon: 32.235 },
  { name: "Suez", lat: 29.985, lon: 32.515 },
  { name: "Cairo", lat: 30.052, lon: 31.248 },
  { name: "Zagazig", lat: 30.583, lon: 31.517 },
  { name: "Damietta", lat: 31.42, lon: 31.82 },
  { name: "El Mansura", lat: 31.05, lon: 31.38 },
  { name: "El Arish", lat: 31.125, lon: 33.801 },
  { name: "Port Fouad", lat: 31.248, lon: 32.345, minor: true },
  { name: "El Qantara", lat: 30.86, lon: 32.29, minor: true },
  { name: "Fayed", lat: 30.32, lon: 32.29, minor: true },
  { name: "10th of Ramadan", lat: 30.3, lon: 31.75, minor: true },
  { name: "Ain Sokhna", lat: 29.6, lon: 32.33, minor: true },
  { name: "S I N A I", lat: 30.45, lon: 33.45, region: true },
  { name: "N I L E   D E L T A", lat: 30.85, lon: 31.25, region: true },
];
