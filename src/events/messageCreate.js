// Lets people use "!command" as an alternative to "/command".
// All the logic lives in src/prefix/ - this file just hands messages over.

const { handlePrefixMessage } = require('../prefix/handler');

module.exports = {
  name: 'messageCreate',
  once: false,
  async execute(message) {
    try {
      await handlePrefixMessage(message);
    } catch (err) {
      console.error('Prefix command error:', err);
    }
  },
};
