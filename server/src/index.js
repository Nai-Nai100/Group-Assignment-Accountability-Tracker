const { loadConfig } = require('./config');
const { createApp } = require('./app');
const { connectDb } = require('./db');
const { scheduleDeadlineJob } = require('./notifications');

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

connectDb(config.mongodbUri)
  .then(() => {
    createApp(config).listen(config.port, () => console.log(`API listening on port ${config.port}`));
    scheduleDeadlineJob(); // daily deadline notifications, run by the server alone (RC-11)
  })
  .catch((err) => {
    console.error(`Could not connect to MongoDB: ${err.message}`);
    process.exit(1);
  });
