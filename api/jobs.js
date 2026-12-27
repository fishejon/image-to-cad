/* Vercel: /api/jobs — job starter / status relay for the photo→cutlist worker.
   Does NOT run build123d. Set WORKER_JOBS_URL to proxy to the Docker/local worker. */
const { relayJobs } = require('./_jobsRelay');

module.exports = async (req, res) => {
  const workerPath = new URL(req.url || '/api/jobs', 'http://local').searchParams.get('workerPath');
  if (workerPath && (!/^[A-Za-z0-9_-]+(?:\/(?:frames|run|resume|artifacts(?:\/[A-Za-z0-9._ -]+)?))?$/.test(workerPath) || workerPath.includes('..'))) {
    return res.status(400).json({ error: { message: 'Invalid worker path' } });
  }
  return relayJobs(req, res, workerPath);
};
