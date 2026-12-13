/* Free, official Sofia Traffic GTFS-Realtime configuration. */
window.GTSOFIA_LIVEMAP_CONFIG = {
  sources: {
    gtfs: {
      label: 'ЦГМ · официален GTFS-Realtime',
      // Official public vehicle-positions feed (Protocol Buffers / GTFS-RT).
      url: 'https://gtfs.sofiatraffic.bg/api/v1/vehicle-positions',
      tripUpdatesUrl: 'https://gtfs.sofiatraffic.bg/api/v1/trip-updates',
      tripUpdatesPollIntervalMs: 20_000,
      pollIntervalMs: 5_000,
      requestTimeoutMs: 12_000,
      maxRetryDelayMs: 60_000
    }
  },
  // The reference route metadata is refreshed online, with local catalog as fallback.
  routeCatalogUrl: 'https://raw.githubusercontent.com/Dimitar5555/sofiatraffic-schedules/master/data/routes.json',
  minActiveSpeed: 3,
  refreshStaleAfterMs: 120_000,
  reconnectDelayMs: 3_000,
  mapCenter: [42.6977, 23.3219],
  mapZoom: 15
};
