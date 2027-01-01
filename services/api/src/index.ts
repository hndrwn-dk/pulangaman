import http from 'node:http';
import { createApp } from './app.js';
import { config } from './config.js';
import { initFirebase } from './firebase/admin.js';
import { attachWebSocketServer } from './ws/server.js';
import { startLocationPurgeJob } from './jobs/purgeLocations.js';
import { startUsageTelemetryPurgeJob } from './jobs/purgeUsageTelemetry.js';
import { startHomeByCheckJob } from './jobs/homeByCheck.js';
import { startWeeklyDigestJob } from './jobs/weeklyDigest.js';

// A failed background task must not take the API down with it.
process.on('unhandledRejection', (error) => {
  console.error('unhandled_rejection', error);
});

initFirebase();

const app = createApp();
const server = http.createServer(app);
attachWebSocketServer(server);
startLocationPurgeJob();
startUsageTelemetryPurgeJob();
startHomeByCheckJob();
startWeeklyDigestJob();

server.listen(config.PORT, () => {
  console.log(`PulangAman API listening on :${config.PORT}`);
});
