// Keep shutdown ordered, but never let a failed assertion strand a later resource.
exports.cleanup = async (...steps) => {
  let failures = 0;
  for (const step of steps) {
    try {
      await step();
    } catch {
      failures++;
    }
  }
  if (failures) throw new Error('Provider qualification cleanup failed');
};

exports.listen = server => new Promise((resolve, reject) => {
  const failed = () => reject(new Error('Provider listener failed'));
  server.once('error', failed);
  server.listen(0, '127.0.0.1', () => {
    server.off('error', failed);
    resolve();
  });
});

exports.closeServer = server => {
  if (!server.listening) return;
  return new Promise((resolve, reject) => server.close(error => {
    if (error) reject(new Error('Provider listener shutdown failed'));
    else resolve();
  }));
};
