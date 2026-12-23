// -----------------------------------------------------------------------------
// The SDK handlers, wired to the app. Shared by index.js and the tests, so the
// tests run the exact wiring of the container.
// -----------------------------------------------------------------------------

import { ACTIONS } from './constants.js';

export function registerHandlers(gladys, app, logger) {
  // From the last answer of the server: no new reading.
  gladys.onScanRequest(() => app.publishDiscovery({ always: true }));

  gladys.onSetValue((device, feature, value) => app.setValue(feature, value));

  gladys.onAction(ACTIONS.TEST, () => app.testConnection());
  gladys.onAction(ACTIONS.REQUEST_ACCESS, () => app.requestAccess());
  gladys.onAction(ACTIONS.SAME_BOAT, () => app.sameBoat());

  gladys.onDeviceCreated((device) => app.deviceCreated(device));

  gladys.onConfigUpdated((config) => {
    logger?.info('Configuration updated');
    return app.configUpdated(config);
  });

  // Every connection to Gladys: configuration read again (retried without end),
  // everything shown again from the last answer. The server goes on being read
  // at its pace while Gladys is away.
  gladys.on('connected', async () => {
    try {
      await app.startFromGladys();
    } catch (err) {
      logger?.error('Start failed', err);
    }
  });
}
