/* Official Sofia Traffic GTFS-Realtime configuration. */
window.GTSOFIA_LIVEMAP_CONFIG = {
  sources: {
    gtfs: {
      label: 'ЦГМ · официален GTFS-RT',
      vehiclePositionsUrl: 'https://gtfs.sofiatraffic.bg/api/v1/vehicle-positions',
      tripUpdatesUrl: 'https://gtfs.sofiatraffic.bg/api/v1/trip-updates'
    }
  },
  // The reference route metadata is refreshed online, with data/route-catalog.json as fallback.
  routeCatalogUrl: 'https://raw.githubusercontent.com/Dimitar5555/sofiatraffic-schedules/master/data/routes.json',
  minActiveSpeed: 3,
  refreshStaleAfterMs: 120_000,
  pollIntervalMs: 10_000,
  requestTimeoutMs: 12_000,
  reconnectDelayMs: 2_500,
  maxReconnectDelayMs: 60_000,
  mapCenter: [42.6977, 23.3219],
  mapZoom: 15
};
